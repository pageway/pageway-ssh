import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import './style.css';
import { applyAppearance, initAppearance, isDark, preferences, savePreferences, t, type MessageKey } from './settings';
import { hostKeyFingerprint, inspectHostKey, isHostKey, saveHostKey, trustId, type HostKey, type TrustResult } from './host-trust';
import { shortcutError, shortcutFromEvent, shortcutLabel, type ShortcutAction, type Shortcuts } from './shortcuts';

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const login = element('login-view');
const session = element('session-view');
const terminalElement = element('terminal');
const trustDialog = element<HTMLDialogElement>('trust-dialog');
const challengeDialog = element<HTMLDialogElement>('challenge-dialog');
const clipboardDialog = element<HTMLDialogElement>('clipboard-dialog');
const settingsDialog = element<HTMLDialogElement>('settings-dialog');
const forgetDialog = element<HTMLDialogElement>('forget-dialog');
const terminal = new Terminal({
  fontFamily: '"Cascadia Mono", "Noto Sans Mono", Consolas, "DejaVu Sans Mono", monospace',
  fontSize: preferences.fontSize, cursorBlink: true, scrollback: 10000, disableStdin: true,
  allowProposedApi: false,
  overviewRuler: { width: 10 },
});
const fit = new FitAddon();
terminal.loadAddon(fit);
terminal.open(terminalElement);
terminal.parser.registerOscHandler(52, () => true);
let worker: Worker | undefined;
let generation = 0;
let active = false;
let connected = false;
let statusKey: MessageKey = 'statusReady';
let messageKey: MessageKey | undefined;
let messageDetail = '';
let loginError: MessageKey | undefined;
let loginStatusKey: MessageKey | undefined;
let endpoint: { host: string; port: number } | undefined;
let hostName = location.hostname;
let sessionUser = '';
let pendingUser = '';
let identity = '';
let pendingHostKey: HostKey | undefined;
let trustResult: TrustResult | undefined;
let inputQueue: Uint8Array[] = [];
let inputBytes = 0;
let pendingInputLength = 0;
let resizeTimer: ReturnType<typeof setTimeout> | undefined;

function status(key: MessageKey): void { statusKey = key; element('status').textContent = t(key); }
function message(key?: MessageKey, detail = ''): void {
  messageKey = key;
  messageDetail = detail;
  element('session-message').textContent = key ? t(key) + detail : '';
}
function renderLoginStatus(): void {
  const key = loginError || loginStatusKey;
  const status = element('login-status');
  status.hidden = !key;
  status.textContent = key ? t(key) : '';
  status.className = loginError ? 'error' : 'hint';
  status.setAttribute('role', loginError ? 'alert' : 'status');
}
function loginFailure(key?: MessageKey): void {
  loginError = key;
  renderLoginStatus();
}
function loginProgress(key?: MessageKey): void {
  loginStatusKey = key;
  renderLoginStatus();
}
function clearCredentials(): void {
  for (const id of ['password', 'passphrase', 'private-key']) element<HTMLInputElement>(id).value = '';
  for (const input of element('challenge-fields').querySelectorAll('input')) input.value = '';
  element('challenge-fields').replaceChildren();
  element<HTMLTextAreaElement>('clipboard-input').value = '';
}
function buttons(): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>('.requires-connection')) button.disabled = !connected;
  element('disconnect').hidden = !active;
  element('reconnect').hidden = active;
  element<HTMLButtonElement>('forget-trust').disabled = !identity;
}
function end(error?: MessageKey, showDisconnected = true): void {
  const signingIn = active && !connected && !login.hidden;
  const expired = error === 'authExpired';
  const interrupted = showDisconnected && active && login.hidden && !expired;
  ++generation;
  active = connected = false;
  if (signingIn || expired) {
    worker?.terminate();
    worker = undefined;
  }
  clearTimeout(resizeTimer);
  inputQueue = [];
  inputBytes = pendingInputLength = 0;
  terminal.options.disableStdin = true;
  for (const dialog of [trustDialog, challengeDialog, clipboardDialog]) if (dialog.open) dialog.close();
  pendingHostKey = undefined;
  trustResult = undefined;
  pendingUser = '';
  clearCredentials();
  if (expired) {
    login.hidden = false;
    session.hidden = true;
    sessionUser = '';
    status('statusReady');
    message();
    loginProgress();
    loginFailure('authExpired');
    element<HTMLButtonElement>('connect').disabled = false;
  } else if (signingIn) {
    loginProgress();
    loginFailure(error === 'connectionError' ? 'loginConnectionError' : error === 'timeoutError' ? 'loginTimeoutError' : error);
    element<HTMLButtonElement>('connect').disabled = false;
  } else {
    status(error ? 'statusError' : 'statusEnded');
    message(error || 'noResume');
    if (interrupted) markDisconnected();
  }
  buttons();
}
function disconnect(): void {
  end(undefined, false);
  worker?.terminate();
  worker = undefined;
  login.hidden = false;
  session.hidden = true;
  sessionUser = '';
  status('statusReady');
  message();
  loginFailure();
  loginProgress();
  element<HTMLButtonElement>('connect').disabled = false;
}
function reconnect(): void {
  if (active) return;
  if (!worker) { end('authExpired'); return; }
  active = true;
  pendingUser = sessionUser;
  ++generation;
  status('statusConnecting');
  message('reconnecting');
  buttons();
  try { worker.postMessage({ kind: 'reconnect', value: { cols: terminal.cols, rows: terminal.rows } }); }
  catch { end('connectionError'); }
}
function drainInput(): void {
  if (!connected || pendingInputLength || !inputQueue.length) return;
  const bytes = inputQueue.shift()!;
  pendingInputLength = bytes.length;
  worker!.postMessage({ kind: 'input', value: bytes }, [bytes.buffer]);
}
function sendInput(bytes: Uint8Array): void {
  if (!connected || !bytes.length) return;
  if (bytes.length + inputBytes > 262144) { message('inputFull'); return; }
  inputBytes += bytes.length;
  for (let offset = 0; offset < bytes.length; offset += 32768) inputQueue.push(bytes.slice(offset, offset + 32768));
  drainInput();
}
terminal.onData(value => sendInput(new TextEncoder().encode(value)));
terminal.onBinary(value => sendInput(Uint8Array.from(value, char => char.charCodeAt(0))));
function fitTerminal(): void {
  if (session.hidden) return;
  terminal.options.lineHeight = 1;
  fit.fit();
  const screen = terminalElement.querySelector<HTMLElement>('.xterm-screen');
  const scrollable = terminalElement.querySelector<HTMLElement>('.xterm-scrollable-element');
  const ruler = terminalElement.querySelector<HTMLElement>('.xterm-decoration-overview-ruler');
  if (!screen || !scrollable) return;
  const availableHeight = terminalElement.getBoundingClientRect().height;
  const screenHeight = screen.getBoundingClientRect().height;
  const calibratedLineHeight = (availableHeight - 0.01) / screenHeight;
  if (calibratedLineHeight > 1 && calibratedLineHeight <= 1.05) {
    terminal.options.lineHeight = calibratedLineHeight;
    fit.fit();
    // xterm's viewport observes buffer resizes but not lineHeight-only changes.
    const { cols, rows } = terminal;
    terminal.resize(cols, rows + 1);
    terminal.resize(cols, rows);
  }
  const align = () => {
    if (session.hidden) return;
    const currentScreen = terminalElement.querySelector<HTMLElement>('.xterm-screen');
    if (!currentScreen) return;
    const top = `${Math.max(0, availableHeight - currentScreen.getBoundingClientRect().height) / 2}px`;
    scrollable.style.top = top;
    if (ruler) ruler.style.top = top;
  };
  align();
  requestAnimationFrame(align);
}
terminal.onResize(({ cols, rows }) => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (connected) worker?.postMessage({ kind: 'resize', value: { cols, rows } }); }, 80);
});
new ResizeObserver(fitTerminal).observe(terminalElement);

function updateTerminalTheme(): void {
  const dark = isDark();
  terminal.options.fontSize = preferences.fontSize;
  terminal.options.theme = {
    foreground: dark ? '#f2f2f3' : '#202022', background: dark ? '#1b1b1d' : '#ffffff',
    cursor: dark ? '#f2f2f3' : '#202022', cursorAccent: dark ? '#1b1b1d' : '#ffffff',
    selectionBackground: dark ? '#454c60' : '#d4d9e5',
    scrollbarSliderBackground: dark ? 'rgba(242, 242, 243, 0.25)' : 'rgba(32, 32, 34, 0.22)',
    scrollbarSliderHoverBackground: dark ? 'rgba(242, 242, 243, 0.45)' : 'rgba(32, 32, 34, 0.4)',
    scrollbarSliderActiveBackground: dark ? 'rgba(242, 242, 243, 0.6)' : 'rgba(32, 32, 34, 0.55)',
    overviewRulerBorder: dark ? '#1b1b1d' : '#ffffff',
    black: dark ? '#43434b' : '#202022', red: dark ? '#ff8686' : '#a52020',
    green: dark ? '#94ce84' : '#296522', yellow: dark ? '#e4c979' : '#795c0b',
    blue: dark ? '#8eaff5' : '#2455ad', magenta: dark ? '#cea0e6' : '#8c339f',
    cyan: dark ? '#79cfd4' : '#176871', white: dark ? '#d8d8df' : '#66666f',
    brightBlack: dark ? '#92929c' : '#5e5e68', brightRed: dark ? '#ffa3a3' : '#be2424',
    brightGreen: dark ? '#b0e39c' : '#3a762d', brightYellow: dark ? '#f4d989' : '#85650b',
    brightBlue: dark ? '#abc5ff' : '#2f65c3', brightMagenta: dark ? '#e3b5f8' : '#a345b5',
    brightCyan: dark ? '#9de0e5' : '#247c85', brightWhite: dark ? '#ffffff' : '#202022',
  };
  fitTerminal();
}
function hostLabel(): string {
  const address = location.hostname;
  return hostName.toLowerCase() === address.toLowerCase() ? hostName : `${hostName} (${address})`;
}
function renderHostIdentity(): void {
  const host = hostLabel();
  const secure = window.isSecureContext;
  element('login-hint').textContent = t('loginHint');
  element('secure-icon').toggleAttribute('hidden', !secure);
  element('limited-icon').toggleAttribute('hidden', secure);
  element('session-name').title = t(secure ? 'secureConnection' : 'limitedMode');
  if (sessionUser) element('session-name').textContent = `${sessionUser}@${host}`;
}
function renderTrust(): void {
  if (!trustResult || !pendingHostKey) return;
  const changed = trustResult.state === 'changed' || trustResult.state === 'corrupt';
  element('trust-title').textContent = t(trustResult.state === 'changed' ? 'changedTitle' : trustResult.state === 'corrupt' ? 'corruptTitle' : 'trustTitle');
  element('trust-hint').textContent = t(trustResult.state === 'changed' ? 'changedHint' : trustResult.state === 'corrupt' ? 'corruptHint' : 'trustHint');
  element('trust-endpoint').textContent = `${hostLabel()} · ${endpoint!.host}:${endpoint!.port}`;
  element('trust-algorithm').textContent = pendingHostKey.algorithm;
  element('trust-fingerprint').textContent = pendingHostKey.fingerprint;
  element('old-fingerprint-label').hidden = element('old-fingerprint').hidden = !changed;
  element('old-fingerprint').textContent = trustResult.previous?.fingerprint || t('unavailable');
  element('verified-label').hidden = element('trust-update').hidden = !changed;
  element('trust-permanent').hidden = element('trust-once').hidden = changed;
}
document.addEventListener('pageway:appearance', () => {
  updateTerminalTheme();
  status(statusKey);
  message(messageKey, messageDetail);
  loginFailure(loginError);
  loginProgress(loginStatusKey);
  renderHostIdentity();
  renderTrust();
  terminalElement.querySelector('textarea')?.setAttribute('aria-label', t('terminalLabel'));
});
initAppearance();
buttons();
void initializeClipboard();

async function fetchEndpoint(): Promise<{ host: string; port: number }> {
  const response = await fetch('/pageway/endpoint', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('endpoint-unavailable');
  const value = await response.json();
  if (typeof value.host !== 'string' || !(value.host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(value.host) && value.host.split('.').every((octet: string) => Number(octet) <= 255)) || !Number.isInteger(value.port) || value.port < 1 || value.port > 65535) throw new Error('invalid-endpoint');
  return { host: value.host, port: value.port };
}
async function refreshEndpoint(): Promise<void> {
  element<HTMLButtonElement>('connect').disabled = true;
  try {
    endpoint = await fetchEndpoint();
    identity = trustId(location.origin, endpoint.host, endpoint.port);
    loginFailure();
  } catch {
    endpoint = undefined;
    identity = '';
    loginFailure('gatewayError');
  }
  element<HTMLButtonElement>('connect').disabled = false;
  buttons();
}
void refreshEndpoint();
fetch('/pageway/trust.json', { cache: 'no-store', signal: AbortSignal.timeout(5000) })
  .then(response => response.ok ? response.json() : undefined)
  .then(info => {
    if (typeof info?.host === 'string' && info.host.length <= 256) {
      hostName = info.host;
      renderHostIdentity();
      renderTrust();
    }
  }).catch(() => {});

element<HTMLSelectElement>('method').onchange = () => {
  const method = element<HTMLSelectElement>('method').value;
  element('password-fields').hidden = method !== 'password';
  element('key-fields').hidden = method !== 'key';
  element('interactive-hint').hidden = method !== 'interactive';
  clearCredentials();
  loginFailure();
};
element<HTMLFormElement>('login-form').onsubmit = async event => {
  event.preventDefault();
  if (active) return;
  const username = element<HTMLInputElement>('username').value;
  const method = element<HTMLSelectElement>('method').value;
  const file = element<HTMLInputElement>('private-key').files?.[0];
  if (method === 'key' && (!file || !file.size || file.size > 1048576)) { loginFailure('keyError'); return; }
  const options: Record<string, unknown> = { username, method, password: element<HTMLInputElement>('password').value, passphrase: element<HTMLInputElement>('passphrase').value, private_key: '' };
  clearCredentials();
  loginFailure();
  loginProgress('statusConnecting');
  active = true;
  pendingUser = username;
  const current = ++generation;
  element<HTMLButtonElement>('connect').disabled = true;
  buttons();
  try {
    endpoint = await fetchEndpoint();
    if (current !== generation) return;
    identity = trustId(location.origin, endpoint.host, endpoint.port);
    options.cols = terminal.cols;
    options.rows = terminal.rows;
    if (file) options.private_key = await file.text();
    if (current !== generation) return;
    const created = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker = created;
    created.onmessage = ({ data }) => { if (worker === created) void onSessionEvent(data, generation); };
    created.onerror = () => {
      if (worker !== created) return;
      created.terminate();
      worker = undefined;
      end(login.hidden ? 'authExpired' : 'connectionError');
    };
    created.postMessage({ kind: 'start', value: options });
    buttons();
  } catch { if (current === generation) end('connectionError'); }
  finally { options.password = options.private_key = options.passphrase = ''; }
};

function markDisconnected(): void {
  terminal.write(`\r\n\x1b[2m${t('disconnectedMarker')}\x1b[0m\r\n`);
  terminal.scrollToBottom();
}

function markNewShell(): void {
  terminal.write(`\r\n\x1b[2m${t('newShell')}\x1b[0m\r\n`);
  terminal.scrollToBottom();
}

async function onSessionEvent(data: { kind: string; value: unknown }, current: number): Promise<void> {
  switch (data.kind) {
    case 'hostkey': {
      if (!isHostKey(data.value)) { end('invalidHostKey'); return; }
      const key = data.value;
      try {
        if (hostKeyFingerprint(key) !== key.fingerprint) { end('invalidHostKey'); return; }
      } catch { if (current === generation) end('invalidHostKey'); return; }
      pendingHostKey = key;
      try { trustResult = inspectHostKey(localStorage, identity, key); } catch { trustResult = { state: 'corrupt' }; }
      if (trustResult.state === 'match') { worker!.postMessage({ kind: 'trust', value: true }); status('statusAuth'); loginProgress('statusAuth'); return; }
      status('statusTrust');
      loginProgress('statusTrust');
      element<HTMLInputElement>('verified').checked = false;
      element<HTMLButtonElement>('trust-update').disabled = true;
      element('trust-error').hidden = true;
      renderTrust();
      trustDialog.showModal();
      break;
    }
    case 'challenge': {
      const value = data.value as { name: string; instructions: string; prompts: { prompt: string; echo: boolean }[] };
      if (!value || typeof value.name !== 'string' || typeof value.instructions !== 'string' || !Array.isArray(value.prompts) || value.prompts.length > 32 || value.name.length > 4096 || value.instructions.length > 16384 || value.prompts.some(prompt => typeof prompt.prompt !== 'string' || prompt.prompt.length > 4096 || typeof prompt.echo !== 'boolean')) { end('connectionError'); return; }
      if (!value.prompts.length && !value.name && !value.instructions) {
        worker!.postMessage({ kind: 'answer', value: [] });
        status('statusAuth'); loginProgress('statusAuth');
        break;
      }
      element('challenge-name').textContent = value.name;
      element('challenge-instructions').textContent = value.instructions;
      element('challenge-fields').replaceChildren(...value.prompts.map((prompt, index) => {
        const wrapper = document.createElement('div');
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.id = label.htmlFor = `challenge-${index}`;
        label.textContent = prompt.prompt;
        input.type = prompt.echo ? 'text' : 'password';
        input.autocomplete = 'off';
        input.maxLength = 65536;
        wrapper.append(label, input);
        return wrapper;
      }));
      status('statusChallenge');
      loginProgress('statusChallenge');
      challengeDialog.showModal();
      element('challenge-fields').querySelector('input')?.focus();
      break;
    }
    case 'connected': {
      const retainHistory = !session.hidden;
      login.hidden = true;
      session.hidden = false;
      sessionUser = pendingUser;
      pendingUser = '';
      renderHostIdentity();
      if (retainHistory) markNewShell();
      else terminal.reset();
      connected = true;
      terminal.options.disableStdin = false;
      loginFailure();
      loginProgress();
      status('statusConnected');
      message();
      buttons();
      const initialRender = terminal.onRender(() => {
        initialRender.dispose();
        fitTerminal();
      });
      fitTerminal();
      worker!.postMessage({ kind: 'resize', value: { cols: terminal.cols, rows: terminal.rows } });
      terminal.focus();
      break;
    }
    case 'output':
      terminal.write(data.value as Uint8Array, () => { if (current === generation) worker?.postMessage({ kind: 'ack' }); });
      break;
    case 'input-ready':
      inputBytes -= pendingInputLength;
      pendingInputLength = 0;
      drainInput();
      break;
    case 'error': {
      const reason = String(data.value);
      const authentication = reason.includes('authentication-failed') || reason.includes('invalid-private-key-or-passphrase');
      end(authentication ? login.hidden ? 'authExpired' : 'authError' : reason.includes('timeout') ? 'timeoutError' : 'connectionError');
      break;
    }
    case 'auth-expired': end('authExpired'); break;
    case 'closed': end(); break;
  }
}

function acceptTrust(permanent: boolean): void {
  if (!active || !pendingHostKey) return;
  if (permanent) {
    try { saveHostKey(localStorage, identity, pendingHostKey); }
    catch { element('trust-error').textContent = t('trustStoreError'); element('trust-error').hidden = false; return; }
  }
  worker!.postMessage({ kind: 'trust', value: true });
  trustDialog.close();
  pendingHostKey = undefined;
  status('statusAuth'); loginProgress('statusAuth');
}
element('trust-permanent').onclick = () => acceptTrust(true);
element('trust-once').onclick = () => acceptTrust(false);
element('trust-update').onclick = () => { if (element<HTMLInputElement>('verified').checked) acceptTrust(true); };
element<HTMLInputElement>('verified').onchange = event => { element<HTMLButtonElement>('trust-update').disabled = !(event.target as HTMLInputElement).checked; };
element('trust-reject').onclick = () => end();
trustDialog.oncancel = event => { event.preventDefault(); end(); };
challengeDialog.oncancel = event => { event.preventDefault(); end(); };
element('challenge-cancel').onclick = () => end();
element<HTMLFormElement>('challenge-form').onsubmit = event => {
  event.preventDefault();
  if (!active) return;
  const answers = [...element('challenge-fields').querySelectorAll('input')].map(input => input.value);
  worker!.postMessage({ kind: 'answer', value: answers });
  answers.fill('');
  for (const input of element('challenge-fields').querySelectorAll('input')) input.value = '';
  element('challenge-fields').replaceChildren();
  challengeDialog.close();
  status('statusAuth'); loginProgress('statusAuth');
};
element('disconnect').onclick = disconnect;
element('reconnect').onclick = reconnect;
window.addEventListener('beforeunload', event => { if (active) { event.preventDefault(); event.returnValue = ''; } });

async function initializeClipboard(): Promise<void> {
  const fixedShortcuts = window.matchMedia?.('(pointer: fine)').matches === true && document.queryCommandSupported?.('copy') === true;
  const available = window.isSecureContext && typeof navigator.clipboard?.readText === 'function' && typeof navigator.clipboard?.writeText === 'function';
  if (available) {
    try {
      const permissions = await Promise.all(['clipboard-read', 'clipboard-write'].map(name => navigator.permissions.query({ name: name as unknown as PermissionName })));
      const update = () => { element('clipboard-open').hidden = fixedShortcuts || permissions.every(permission => permission.state !== 'denied'); };
      for (const permission of permissions) permission.onchange = update;
      update();
      return;
    } catch {}
  }
  element('clipboard-open').hidden = fixedShortcuts;
}
function showManualClipboard(): void {
  element('clipboard-open').hidden = false;
}
function openClipboardDialog(text = '', select = false, multiline = false): void {
  const titleKey = multiline ? 'multilinePasteTitle' : 'textClipboard';
  const hintKey = multiline ? 'multilinePasteHint' : 'clipboardHint';
  const title = element('clipboard-title');
  title.dataset.i18n = titleKey;
  title.textContent = t(titleKey);
  const hint = element('clipboard-hint');
  hint.dataset.i18n = hintKey;
  hint.textContent = t(hintKey);
  const input = element<HTMLTextAreaElement>('clipboard-input');
  input.value = text;
  if (!clipboardDialog.open) clipboardDialog.showModal();
  input.focus();
  if (select) input.select();
}
function copyWithExecCommand(text: string): boolean {
  const previousFocus = document.activeElement as HTMLElement | null;
  const input = document.createElement('textarea');
  input.value = text;
  input.readOnly = true;
  input.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
  document.body.append(input);
  input.select();
  try { return document.execCommand('copy'); }
  catch { return false; }
  finally { input.remove(); previousFocus?.focus(); }
}
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (error) {
    console.warn('System clipboard write failed; trying compatibility copy.', error);
    return copyWithExecCommand(text);
  }
}
async function copySelectionManually(): Promise<void> {
  if (!terminal.hasSelection()) { message('noSelection'); return; }
  const text = terminal.getSelection();
  message();
  if (await copyText(text)) { message('copied'); return; }
  const input = element<HTMLTextAreaElement>('clipboard-input');
  input.value = text;
  input.focus();
  input.select();
}
async function copySelection(): Promise<void> {
  if (!terminal.hasSelection()) { message('noSelection'); return; }
  const text = terminal.getSelection();
  message();
  if (await copyText(text)) message('copied');
  else { showManualClipboard(); openClipboardDialog(text, true); }
}
function pasteReviewed(text: string): void {
  if (!connected) return;
  if (new TextEncoder().encode(text).length + inputBytes + 12 > 262144) { message('inputFull'); return; }
  terminal.paste(text);
  message();
  terminal.focus();
}
function previewPaste(text: string): void {
  if (!connected) return;
  if (new TextEncoder().encode(text).length + 12 > 262144) { message('inputFull'); return; }
  if (text.split(/\r\n?|\n/).filter(line => line.length > 0).length <= 1) { pasteReviewed(text); return; }
  openClipboardDialog(text, false, true);
}
async function readClipboard(): Promise<void> {
  if (!connected) return;
  const current = generation;
  try {
    const text = await navigator.clipboard.readText();
    if (current === generation) previewPaste(text);
  } catch { if (current === generation) { showManualClipboard(); message('clipboardError'); openClipboardDialog(); } }
}
element('clipboard-open').onclick = () => openClipboardDialog();
element('clipboard-copy').onclick = copySelectionManually;
terminalElement.addEventListener('paste', event => {
  event.preventDefault();
  event.stopImmediatePropagation();
  previewPaste(event.clipboardData?.getData('text/plain') || '');
}, true);
element<HTMLFormElement>('clipboard-form').onsubmit = event => {
  event.preventDefault();
  pasteReviewed(element<HTMLTextAreaElement>('clipboard-input').value);
  clipboardDialog.close();
};
clipboardDialog.onclose = () => { element<HTMLTextAreaElement>('clipboard-input').value = ''; if (connected) terminal.focus(); };
element('clipboard-close').onclick = () => clipboardDialog.close();
for (const button of document.querySelectorAll<HTMLElement>('[data-input]')) button.onclick = () => sendInput(new TextEncoder().encode(button.dataset.input === '\\t' ? '\t' : '\x1b'));

terminal.attachCustomKeyEventHandler(event => {
  if (event.type !== 'keydown' || event.isComposing || event.keyCode === 229) return true;
  const combo = shortcutFromEvent(event);
  if (combo === 'Control+C') {
    if (!terminal.hasSelection()) return true;
    event.preventDefault(); void copySelection(); return false;
  }
  if (combo === 'Control+V') return false;
  for (const action of ['copy', 'paste'] as const) if (preferences.shortcuts[action] && combo === preferences.shortcuts[action]) {
    event.preventDefault();
    if (action === 'copy') void copySelection();
    else void readClipboard();
    return false;
  }
  return true;
});
element('fullscreen').onclick = async () => {
  try { if (document.fullscreenElement) await document.exitFullscreen(); else await session.requestFullscreen(); }
  catch { message('fullscreenError'); }
};
document.addEventListener('fullscreenchange', () => { element('fullscreen').setAttribute('aria-pressed', String(!!document.fullscreenElement)); fitTerminal(); });

for (const button of document.querySelectorAll<HTMLElement>('.open-settings')) button.onclick = () => {
  element<HTMLInputElement>('font-size').value = String(preferences.fontSize);
  for (const input of document.querySelectorAll<HTMLInputElement>('[data-shortcut]')) {
    const combo = preferences.shortcuts[input.dataset.shortcut as ShortcutAction];
    input.value = shortcutLabel(combo);
    input.dataset.combo = combo;
  }
  element('settings-error').hidden = true;
  settingsDialog.showModal();
};
for (const input of document.querySelectorAll<HTMLInputElement>('[data-shortcut]')) input.onkeydown = event => {
  if (event.key === 'Tab' || event.key === 'Escape') return;
  event.preventDefault();
  const combo = ['Backspace', 'Delete'].includes(event.key) && !event.ctrlKey && !event.altKey && !event.metaKey ? '' : shortcutFromEvent(event);
  if (!combo && !['Backspace', 'Delete'].includes(event.key)) return;
  input.dataset.combo = combo;
  input.value = shortcutLabel(combo);
};
element<HTMLFormElement>('settings-form').onsubmit = event => {
  event.preventDefault();
  const shortcuts = Object.fromEntries([...document.querySelectorAll<HTMLInputElement>('[data-shortcut]')].map(input => [input.dataset.shortcut!, input.dataset.combo || ''])) as Shortcuts;
  const conflict = shortcutError(shortcuts);
  const fontSize = element<HTMLInputElement>('font-size').valueAsNumber;
  if (conflict || !Number.isInteger(fontSize) || fontSize < 12 || fontSize > 24) {
    element('settings-error').textContent = t('shortcutConflict') + shortcutLabel(conflict || '');
    element('settings-error').hidden = false;
    return;
  }
  const previous = { fontSize: preferences.fontSize, shortcuts: preferences.shortcuts };
  preferences.fontSize = fontSize;
  preferences.shortcuts = shortcuts;
  try { savePreferences(); }
  catch {
    Object.assign(preferences, previous);
    element('settings-error').textContent = t('storageError');
    element('settings-error').hidden = false;
    return;
  }
  applyAppearance();
  settingsDialog.close();
  message('saved');
};
element('settings-close').onclick = () => settingsDialog.close();
settingsDialog.onclose = () => { if (connected) terminal.focus(); };
element('forget-trust').onclick = () => forgetDialog.showModal();
element('forget-cancel').onclick = () => forgetDialog.close();
element('forget-confirm').onclick = () => {
  try { localStorage.removeItem(identity); forgetDialog.close(); settingsDialog.close(); message('forgotten'); }
  catch { element('settings-error').textContent = t('trustStoreError'); element('settings-error').hidden = false; forgetDialog.close(); }
};
