import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { Terminal } from '../node_modules/@xterm/xterm/lib/xterm.mjs';
import { hostKeyFingerprint, inspectHostKey, isHostKey, saveHostKey, trustId } from '../src/host-trust.ts';
import { defaultShortcuts, shortcutError, shortcutFromEvent } from '../src/shortcuts.ts';

const key = { algorithm: 'ssh-ed25519', key: 'ssh-ed25519 QUJD', fingerprint: 'SHA256:' + 'A'.repeat(43) };
const changed = { ...key, key: 'ssh-ed25519 REVG', fingerprint: 'SHA256:' + 'B'.repeat(43) };
function storage() {
  const data = new Map();
  return { getItem: id => data.get(id) ?? null, setItem: (id, value) => data.set(id, value), removeItem: id => data.delete(id) };
}

test('first host key requires confirmation and is not saved implicitly', () => {
  const store = storage();
  assert.equal(inspectHostKey(store, 'host', key).state, 'first');
  assert.equal(store.getItem('host'), null);
});
test('permanent trust matches the exact key and fingerprint', () => {
  const store = storage();
  saveHostKey(store, 'host', key);
  assert.equal(inspectHostKey(store, 'host', key).state, 'match');
  assert.equal(inspectHostKey(store, 'host', changed).state, 'changed');
  assert.equal(inspectHostKey(store, 'host', { ...key, fingerprint: changed.fingerprint }).state, 'changed');
  assert.equal(JSON.parse(store.getItem('host')).key, key.key);
});
test('trust is isolated by origin, loopback endpoint and port', () => {
  const id = trustId('https://pc:7173', '127.0.0.1', 22);
  for (const other of [trustId('https://other:7173', '127.0.0.1', 22), trustId('http://pc:7173', '127.0.0.1', 22), trustId('https://pc:7173', '127.0.0.1', 2222), trustId('https://pc:7173', '::1', 22)]) assert.notEqual(id, other);
});
test('corrupt or unavailable trust storage never silently becomes first trust', () => {
  const store = storage();
  for (const saved of ['{', 'null', '{}', JSON.stringify({ ...key, key: '<script>' })]) {
    store.setItem('host', saved);
    assert.equal(inspectHostKey(store, 'host', key).state, 'corrupt');
  }
  assert.equal(inspectHostKey({ getItem() { throw new Error('disabled'); } }, 'host', key).state, 'corrupt');
  assert.throws(() => saveHostKey({ setItem() { throw new Error('quota'); } }, 'host', key));
});
test('invalid host key payload cannot be saved', () => {
  assert.equal(isHostKey({ ...key, fingerprint: 'unverified' }), false);
  assert.equal(isHostKey({ ...key, key: key.key + '\n' }), false);
  assert.throws(() => saveHostKey(storage(), 'host', { ...key, key: '' }));
});
test('host key fingerprint verification works without Web Crypto', () => {
  const real = { algorithm: 'ssh-ed25519', key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILagOJFgwaMNhBWQINinKOXmqS4Gh5NgxgriXwdOoINJ', fingerprint: 'SHA256:ldyiXa1JQakitNU5tErauu8DvWQ1dZ7aXu+rm7KQuog' };
  assert.equal(isHostKey(real), true);
  assert.equal(hostKeyFingerprint(real), real.fingerprint);
  assert.notEqual(hostKeyFingerprint({ ...real, key: key.key }), real.fingerprint);
});
test('default shortcuts are non-conflicting and duplicates are rejected', () => {
  assert.equal(shortcutError(defaultShortcuts), null);
  assert.equal(shortcutError({ ...defaultShortcuts, paste: defaultShortcuts.copy }), 'Control+Insert');
  assert.equal(shortcutError({ ...defaultShortcuts, paste: 'Control+Shift+X' }), null);
});
test('known browser, OS and fixed copy/paste combinations are rejected', () => {
  for (const combo of ['Control+L', 'Control+T', 'Control+W', 'Control+R', 'Control+Shift+C', 'Control+Shift+I', 'Control+C', 'Control+V', 'Alt+F4', 'Meta+T', 'Shift+A', 'Control+F5', 'Control+Control+Insert']) assert.equal(shortcutError({ ...defaultShortcuts, paste: combo }), combo);
});
test('keyboard event uses physical key codes consistently', () => {
  assert.equal(shortcutFromEvent({ key: 'x', code: 'KeyX', ctrlKey: true, shiftKey: true, altKey: false, metaKey: false }), 'Control+Shift+X');
  assert.equal(shortcutFromEvent({ key: 'Shift', code: 'ShiftLeft', ctrlKey: false, shiftKey: true, altKey: false, metaKey: false }), '');
});

test('login page uses the RDP card layout with SSH terminal and Linux account identity', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const login = html.match(/<main id="login-view"[\s\S]*?<\/main>/)?.[0] || '';
  assert.ok(login);
  assert.ok(login.indexOf('class="login-actions"') < login.indexOf('id="login-form"'));
  assert.match(login, /<form id="login-form" class="login-card"/);
  assert.match(login, /<span class="brand-name">pageway<\/span><span class="brand-tag">SSH<\/span>/);
  assert.match(login, /<p class="tagline">Everything is a page away<\/p>/);
  assert.match(login, /class="signin-symbol" aria-hidden="true"><svg[^>]*><rect[^>]*><path d="m23 26 6 6-6 6M32 38h10"/);
  assert.match(login, /id="login-title" data-i18n="loginTitle">Linux 登录/);
  assert.match(login, /id="login-hint" data-i18n="loginHint"/);
  assert.match(login, /data-i18n="username">用户名<\/span>/);
  assert.match(login, /id="username"[^>]*data-i18n-placeholder="usernamePlaceholder" placeholder="Linux 用户名"/);
  assert.match(login, /id="password"[^>]*data-i18n-placeholder="passwordPlaceholder" placeholder="Linux 密码"/);
  assert.match(login, /id="connect"[^>]*>[\s\S]*?<p id="login-status" class="hint" role="status" hidden/);
  assert.equal((login.match(/id="login-status"/g) || []).length, 1);
  assert.equal(login.includes('id="login-error"'), false);
  assert.equal(login.includes('credential-hint'), false);
  assert.equal(login.includes('data-appearance="theme"'), false);
  assert.equal(login.includes('class="advanced"'), false);
  assert.equal(login.includes('class="login-heading"'), false);
  for (const id of ['username', 'method', 'password-fields', 'key-fields', 'private-key', 'passphrase', 'interactive-hint']) assert.ok(login.includes(`id="${id}"`), id);
  const settings = readFileSync(new URL('../src/settings.ts', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.signin-symbol svg\{width:64px;height:64px;stroke:var\(--muted\)\}/);
  assert.match(settings, /loginTitle: 'Linux 登录'/);
  assert.match(settings, /loginHint: '使用这台电脑的 Linux 账户'/);
  assert.match(settings, /usernamePlaceholder: 'Linux 用户名', passwordPlaceholder: 'Linux 密码'/);
  assert.match(settings, /usernamePlaceholder: 'Linux username', passwordPlaceholder: 'Linux password'/);
  assert.doesNotMatch(settings, /credentialHint|connectingHint/);
  assert.match(settings, /loginTitle: 'Linux sign-in'/);
  assert.match(settings, /loginHint: 'Use this computer’s Linux account'/);
});

test('session toolbar has one manual clipboard entry and one RDP-style dialog', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const obsolete of ['search-toggle', 'search-bar', 'shortcut-search', 'session-footer', 'geometry', 'endpoint-line', 'copy', 'paste', 'copy-dialog', 'copy-input']) assert.equal(html.includes(`id="${obsolete}"`), false, obsolete);
  for (const id of ['send-escape', 'send-tab']) assert.ok(html.includes(`id="${id}" class="tool requires-connection"`), id);
  assert.ok(html.indexOf('id="session-message"') < html.indexOf('id="terminal"'));
  assert.equal((html.match(/class="clipboard-dialog"/g) || []).length, 1);
  assert.equal((html.match(/class="clipboard-actions"/g) || []).length, 1);
  assert.match(html, /id="clipboard-open" class="tool"[^>]*data-i18n-aria="textClipboard"[^>]*data-i18n-title="textClipboard"[^>]*hidden/);
  const identity = html.match(/<div class="session-identity">[\s\S]*?<\/div>/)?.[0] || '';
  assert.ok(identity.indexOf('id="secure-icon"') < identity.indexOf('id="session-name"'));
  assert.ok(identity.indexOf('id="limited-icon"') < identity.indexOf('id="session-name"'));
  assert.doesNotMatch(identity, /brand-tag|>SSH</);
  const toolbar = html.match(/<nav class="tools"[\s\S]*?<\/nav>/)?.[0] || '';
  assert.equal((toolbar.match(/class="tool-separator"/g) || []).length, 1);
  const clipboard = toolbar.indexOf('id="clipboard-open"');
  const separator = toolbar.indexOf('class="tool-separator"');
  const settingsButton = toolbar.indexOf('class="tool open-settings"');
  assert.ok(toolbar.indexOf('id="send-escape"') < toolbar.indexOf('id="send-tab"'));
  assert.ok(toolbar.indexOf('id="send-tab"') < clipboard);
  assert.ok(clipboard < separator && separator < settingsButton);
  assert.ok(settingsButton < toolbar.indexOf('id="fullscreen"'));
  assert.ok(toolbar.indexOf('id="fullscreen"') < toolbar.indexOf('id="disconnect"'));
  for (const id of ['fullscreen', 'disconnect', 'reconnect']) assert.match(html, new RegExp(`id="${id}"[^>]*data-i18n-title=`), id);
  assert.match(html, /id="clipboard-send" class="button primary requires-connection"[^>]*data-i18n="send"/);
  assert.match(html, /id="clipboard-copy" class="button" type="button" data-i18n="copySelected"/);
  assert.match(html, /id="clipboard-close" class="button" type="button" data-i18n="close"/);
  assert.match(html, /id="disconnect" class="tool danger-hover"[^>]*data-i18n-aria="disconnect"[^>]*><svg[^>]*>[\s\S]*?<\/svg><span data-i18n="disconnect">/);
  assert.doesNotMatch(html, /id="disconnect"[^>]*data-i18n="disconnect"/);
  assert.match(html, /id="reconnect" class="tool danger-hover"[^>]*><svg[^>]*>[\s\S]*?<\/svg><span data-i18n="reconnect">重新连接<\/span>/);
  assert.doesNotMatch(html, /id="reconnect" class="button primary"/);
  assert.equal(html.includes('id="host-name"'), false);
  assert.match(html, /data-i18n="copyShortcut"/);
  assert.match(html, /data-i18n="pasteShortcut"/);
  const settings = readFileSync(new URL('../src/settings.ts', import.meta.url), 'utf8');
  assert.match(settings, /固定快捷键：Ctrl\+C 在有选区时复制，否则向终端发送中断；Ctrl\+V 粘贴/);
  assert.match(settings, /默认 Ctrl\+Insert \/ Shift\+Insert/);
  assert.match(settings, /Fixed shortcuts: Ctrl\+C.*Ctrl\+V pastes/);
  assert.match(settings, /reconnect: '重新连接'/);
  assert.match(settings, /disconnectedMarker: '──── 连接已断开，请点击“重新连接”继续 ────'/);
  assert.match(settings, /disconnectedMarker: '──── Disconnected; select “Reconnect” to continue ────'/);
  assert.match(settings, /noResume: '旧输出会保留；重新连接将创建新的 Shell，不恢复原有进程。'/);
  assert.match(settings, /multilinePasteTitle: '多行粘贴确认'/);
  assert.match(settings, /secureConnection: '安全连接', limitedMode: '受限模式：部分自动剪贴板能力和全屏组合键不可用'/);
  assert.match(settings, /secureConnection: 'Secure connection', limitedMode: 'Limited mode: some automatic clipboard features and fullscreen shortcuts are unavailable'/);
  assert.match(html, /id="send-escape"[^>]*title="Esc"/);
  assert.match(html, /id="send-tab"[^>]*title="Tab"/);
});

test('terminal has a six pixel inset and a narrow right-aligned scrollbar slider', () => {
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.terminal-container\{[^}]*margin:6px/);
  assert.match(css, /\.scrollbar\.vertical>\.slider\{left:0!important;left:auto!important;right:0;width:6px!important\}/);
});

test('language selector has a compact chevron, hover feedback and a thin focus state', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.match(html, /class="language-control"><select class="login-language"[^>]*>[\s\S]*?<\/select><svg[^>]*><path d="m7 10 5 5 5-5"/);
  assert.match(css, /\.language-control>svg\{position:absolute;right:7px;width:14px;height:14px;pointer-events:none\}/);
  assert.match(css, /\.login-language\{appearance:none;[^}]*padding:5px 25px 5px 8px;[^}]*cursor:pointer\}/);
  assert.match(css, /\.login-language:hover\{border-color:var\(--border\);background:var\(--input\);color:var\(--text\)\}/);
  assert.match(css, /\.login-language:focus-visible\{outline:none;border-color:var\(--text\);background:var\(--surface\);color:var\(--text\)\}/);
});

test('selects share hover feedback and danger actions turn red only while hovered', () => {
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.match(css, /button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible\{outline:none\}/);
  assert.match(css, /input:focus-visible,select:focus-visible,textarea:focus-visible\{border-color:var\(--text\)\}/);
  assert.match(css, /select\{cursor:pointer\}select:hover\{border-color:var\(--text\);background:var\(--surface\)\}/);
  assert.match(css, /\.tool\.danger-hover:hover:not\(:disabled\)\{background:#c42b1c;color:#fff\}/);
  assert.doesNotMatch(css, /\.tool\.danger\{/);
});

test('login is one static page without a re-login dialog or movable login card', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  assert.equal((html.match(/id="login-form"/g) || []).length, 1);
  assert.match(html, /<form id="login-form" class="login-card"/);
  for (const obsolete of ['login-card-mount', 'relogin-dialog', 'relogin-cancel']) {
    assert.equal(html.includes(`id="${obsolete}"`), false, obsolete);
  }
  assert.doesNotMatch(css, /\.relogin-/);
  assert.doesNotMatch(main, /login-card|LoginCardDialog|setLoginCardBusy/);
  assert.equal(existsSync(new URL('../src/login-card.ts', import.meta.url)), false);
});

const mainSource = stripTypeScriptTypes(readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8'));
function mainFunction(name, context) {
  const declaration = mainSource.match(new RegExp(`(?:async )?function ${name}\\([^]*?\\n\\}`))?.[0];
  assert.ok(declaration, name);
  return runInNewContext(`(${declaration})`, context);
}
test('terminal colors are fixed dark colors without automatic contrast adjustment', () => {
  const declaration = mainSource.match(/const terminal = new Terminal\([^]*?\n\}\);/)?.[0];
  assert.ok(declaration);
  let options;
  runInNewContext(declaration, {
    Terminal: class { constructor(value) { options = value; } },
    preferences: { fontSize: 14, theme: 'light' },
  });
  assert.equal(options.minimumContrastRatio, 1);
  assert.equal(options.theme.background, '#1b1b1d');
  assert.equal(options.theme.foreground, '#f2f2f3');
  assert.equal(options.theme.red, '#ff8686');
  assert.equal(options.theme.brightWhite, '#ffffff');
  assert.equal(options.theme.extendedAnsi, undefined);
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.equal((css.match(/--terminal:/g) || []).length, 1);
  assert.match(css, /--terminal:#1b1b1d/);
  assert.match(css, /\.terminal-container\{[^}]*color-scheme:dark;--text:#f2f2f3;--selection:#454c60/);
});
test('page appearance changes update font and layout without overwriting OSC colors', () => {
  const listener = mainSource.match(/document\.addEventListener\('pageway:appearance', \(\) => \{[^]*?\n\}\);/)?.[0];
  assert.ok(listener);
  let callback, fits = 0;
  const theme = { background: '#010203' };
  const terminal = { options: { fontSize: 14, theme } };
  runInNewContext(listener, {
    document: { addEventListener(name, value) { callback = value; } },
    terminal, terminalElement: { querySelector() {} }, preferences: { fontSize: 18 },
    fitTerminal() { ++fits; }, status() {}, message() {}, loginFailure() {}, loginProgress() {},
    renderHostIdentity() {}, renderTrust() {}, statusKey: '', messageKey: undefined, messageDetail: '',
    loginError: undefined, loginStatusKey: undefined, t: value => value,
  });
  callback();
  assert.equal(terminal.options.fontSize, 18);
  assert.equal(terminal.options.theme, theme);
  assert.equal(fits, 1);
});
test('host identity shows the RDP security icon for the current HTTPS context', () => {
  for (const secure of [true, false]) {
    const nodes = Object.fromEntries(['login-hint', 'secure-icon', 'limited-icon', 'session-name'].map(id => [id, {
      textContent: '', title: '', attributes: new Set(id === 'limited-icon' ? ['hidden'] : []),
      toggleAttribute(name, force) { if (force) this.attributes.add(name); else this.attributes.delete(name); },
      hasAttribute(name) { return this.attributes.has(name); },
    }]));
    const render = mainFunction('renderHostIdentity', {
      window: { isSecureContext: secure }, sessionUser: 'root', hostLabel: () => 'debian.local', t: value => value,
      element(id) { return nodes[id]; },
    });
    render();
    assert.equal(nodes['session-name'].textContent, 'root@debian.local');
    assert.equal(nodes['session-name'].title, secure ? 'secureConnection' : 'limitedMode');
    assert.equal(nodes['secure-icon'].hasAttribute('hidden'), !secure);
    assert.equal(nodes['limited-icon'].hasAttribute('hidden'), secure);
  }
});
test('login progress and errors replace each other in one status region below the button', () => {
  const node = {
    hidden: true, textContent: '', className: 'hint', role: 'status',
    setAttribute(name, value) { this[name] = value; },
  };
  const context = {
    loginError: undefined, loginStatusKey: undefined,
    element(id) { assert.equal(id, 'login-status'); return node; },
    t: value => value,
  };
  context.renderLoginStatus = mainFunction('renderLoginStatus', context);
  const progress = mainFunction('loginProgress', context);
  const failure = mainFunction('loginFailure', context);
  progress('statusConnecting');
  assert.equal(node.hidden, false);
  assert.equal(node.textContent, 'statusConnecting');
  assert.equal(node.className, 'hint');
  assert.equal(node.role, 'status');
  failure('authError');
  assert.equal(node.textContent, 'authError');
  assert.equal(node.className, 'error');
  assert.equal(node.role, 'alert');
  progress('statusConnecting');
  assert.equal(node.textContent, 'authError');
  assert.equal(node.className, 'error');
  failure();
  assert.equal(node.textContent, 'statusConnecting');
  assert.equal(node.className, 'hint');
  progress();
  assert.equal(node.hidden, true);
  assert.equal(node.textContent, '');
});
test('passive shell exit disables input but retains the worker for in-page reconnect', () => {
  let terminations = 0;
  let credentialClears = 0;
  const messages = [];
  let markers = 0;
  const terminal = { options: { disableStdin: false } };
  const end = mainFunction('end', {
    generation: 3, active: true, connected: true, login: { hidden: true },
    worker: { terminate() { ++terminations; } }, clearTimeout() {}, resizeTimer: undefined,
    inputQueue: [new Uint8Array([1])], inputBytes: 1, pendingInputLength: 1, terminal,
    trustDialog: { open: false }, challengeDialog: { open: false }, clipboardDialog: { open: false },
    pendingHostKey: {}, trustResult: {}, pendingUser: 'root', clearCredentials() { ++credentialClears; },
    status() {}, message(value) { messages.push(value); }, buttons() {},
    markDisconnected() { ++markers; },
  });
  end();
  assert.equal(terminations, 0);
  assert.equal(credentialClears, 1);
  assert.equal(terminal.options.disableStdin, true);
  assert.deepEqual(messages, ['noResume']);
  assert.equal(markers, 1);
  end();
  assert.equal(markers, 1);
});
test('disconnected marker matches the new-shell divider and scrolls the retained terminal to the bottom', () => {
  const writes = [];
  let scrolls = 0;
  const mark = mainFunction('markDisconnected', {
    terminal: { write(value) { writes.push(value); }, scrollToBottom() { ++scrolls; } },
    t: value => value,
  });
  mark();
  assert.equal(writes.length, 1);
  assert.equal(writes[0], '\r\n\x1b[2mdisconnectedMarker\x1b[0m\r\n');
  assert.equal(scrolls, 1);
});
test('explicit disconnect destroys retained authentication and returns to the login view', () => {
  assert.match(mainSource, /element\('disconnect'\)\.onclick = disconnect;/);
  const states = [];
  const connect = { disabled: true };
  const login = { hidden: true };
  const session = { hidden: false };
  const disconnect = mainFunction('disconnect', {
    end(error, showDisconnected) { states.push(error, showDisconnected); },
    worker: { terminate() { states.push('terminate'); } },
    login, session, sessionUser: 'root',
    status(value) { states.push(value); }, message(value) { states.push(value); },
    loginFailure(value) { states.push(value); }, loginProgress(value) { states.push(value); },
    element(id) { assert.equal(id, 'connect'); return connect; },
  });
  disconnect();
  assert.equal(login.hidden, false);
  assert.equal(session.hidden, true);
  assert.equal(connect.disabled, false);
  assert.deepEqual(states, [undefined, false, 'terminate', 'statusReady', undefined, undefined, undefined]);
});
test('authentication failure stays in the login card without changing terminal history status', () => {
  const failures = [], terminalMessages = [], progress = [];
  const connect = { disabled: true };
  const end = mainFunction('end', {
    generation: 3, active: true, connected: false, login: { hidden: false },
    worker: { terminate() {} }, clearTimeout() {}, resizeTimer: undefined,
    inputQueue: [], inputBytes: 0, pendingInputLength: 0,
    terminal: { options: { disableStdin: false }, reset() { assert.fail('must not reset retained output'); } },
    trustDialog: { open: false }, challengeDialog: { open: false }, clipboardDialog: { open: false },
    pendingHostKey: {}, trustResult: {}, pendingUser: 'root', clearCredentials() {}, setLoginCardBusy() {},
    loginProgress(value) { progress.push(value); }, loginFailure(value) { failures.push(value); },
    element(id) { assert.equal(id, 'connect'); return connect; },
    status() { assert.fail('authentication failure belongs in the login card'); },
    message(value) { terminalMessages.push(value); }, buttons() {},
  });
  end('authError');
  assert.deepEqual(failures, ['authError']);
  assert.deepEqual(progress, [undefined]);
  assert.deepEqual(terminalMessages, []);
  assert.equal(connect.disabled, false);
});
test('reconnect reuses the retained worker and never resets output before the replacement shell connects', () => {
  const posted = [], states = [];
  const context = {
    active: false, connected: false, generation: 4, sessionUser: 'root', pendingUser: '',
    worker: { postMessage(value) { posted.push(JSON.parse(JSON.stringify(value))); } },
    terminal: { cols: 100, rows: 30, reset() { assert.fail('history must survive until connected'); } },
    status(value) { states.push(value); }, message(value) { states.push(value); }, buttons() { states.push('buttons'); },
    login: { hidden: true }, session: { hidden: false },
  };
  const reconnect = mainFunction('reconnect', context);
  reconnect();
  assert.equal(context.active, true);
  assert.equal(context.pendingUser, 'root');
  assert.deepEqual(posted, [{ kind: 'reconnect', value: { cols: 100, rows: 30 } }]);
  assert.deepEqual(states, ['statusConnecting', 'reconnecting', 'buttons']);
  assert.equal(context.login.hidden, true);
  assert.equal(context.session.hidden, false);
});
test('expired retained authentication destroys the worker and returns to the single login page', () => {
  const failures = [];
  let terminations = 0;
  const login = { hidden: true }, session = { hidden: false };
  const connect = { disabled: true };
  const end = mainFunction('end', {
    generation: 3, active: true, connected: false, login, session, sessionUser: 'root',
    worker: { terminate() { ++terminations; } }, clearTimeout() {}, resizeTimer: undefined,
    inputQueue: [], inputBytes: 0, pendingInputLength: 0,
    terminal: { options: { disableStdin: false }, reset() { assert.fail('must not reset retained output'); } },
    trustDialog: { open: false }, challengeDialog: { open: false }, clipboardDialog: { open: false },
    pendingHostKey: {}, trustResult: {}, pendingUser: 'root', clearCredentials() {},
    loginProgress() {}, loginFailure(value) { failures.push(value); },
    element(id) { assert.equal(id, 'connect'); return connect; },
    status() {}, message() {}, buttons() {},
  });
  end('authExpired');
  assert.equal(terminations, 1);
  assert.equal(login.hidden, false);
  assert.equal(session.hidden, true);
  assert.equal(connect.disabled, false);
  assert.deepEqual(failures, ['authExpired']);
});
test('rejected credentials during reconnect are mapped to authentication expiry', async () => {
  for (const [hidden, expected] of [[false, 'authError'], [true, 'authExpired']]) {
    const errors = [];
    const onSessionEvent = mainFunction('onSessionEvent', {
      login: { hidden }, end(error) { errors.push(error); },
    });
    await onSessionEvent({ kind: 'error', value: 'authentication-failed' }, 1);
    assert.deepEqual(errors, [expected]);
  }
});
test('login view changes only after the replacement shell is connected', () => {
  const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const start = source.indexOf("element<HTMLFormElement>('login-form').onsubmit");
  const connected = source.indexOf("case 'connected':", start);
  const beforeConnected = source.slice(start, connected);
  const connectedBranch = source.slice(connected, source.indexOf("case 'output':", connected));
  assert.match(beforeConnected, /loginProgress\('statusConnecting'\)/);
  assert.doesNotMatch(beforeConnected, /LoginCardDialog|login\.hidden\s*=|session\.hidden\s*=|terminal\.reset/);
  assert.match(connectedBranch, /login\.hidden = true/);
  assert.match(connectedBranch, /session\.hidden = false/);
  assert.match(connectedBranch, /terminal\.reset\(\)/);
});
test('entering from the login view resets output only after the replacement shell connects', async () => {
  let resets = 0, fits = 0, disposed = 0;
  let render, parsed;
  const posted = [];
  const terminal = {
    options: { disableStdin: true }, cols: 80, rows: 24,
    write(value, callback) { parsed = callback; },
    reset() { ++resets; }, focus() {},
    onRender(callback) { render = callback; return { dispose() { ++disposed; } }; },
  };
  const onSessionEvent = mainFunction('onSessionEvent', {
    generation: 1, connected: false, terminal, status() {}, message() {}, buttons() {}, fitTerminal() { ++fits; },
    closeLoginCardDialog() {}, login: { hidden: false }, session: { hidden: true },
    pendingUser: 'root', sessionUser: '', renderHostIdentity() {}, loginFailure() {}, loginProgress() {},
    markNewShell() { assert.fail('entering from login must clear old output'); },
    worker: { postMessage(value) { posted.push(JSON.parse(JSON.stringify(value))); } },
  });
  assert.equal((mainSource.match(/terminal\.reset\(\)/g) || []).length, 1);
  assert.equal(resets, 0);
  await onSessionEvent({ kind: 'connected', value: null }, 1);
  assert.equal(resets, 0);
  assert.equal(terminal.options.disableStdin, true);
  parsed();
  assert.equal(resets, 1);
  assert.equal(terminal.options.disableStdin, false);
  assert.deepEqual(posted, [{ kind: 'resize', value: { cols: 80, rows: 24 } }]);
  assert.equal(fits, 1);
  render();
  assert.equal(fits, 2);
  assert.equal(disposed, 1);
});
test('in-page reconnect restores colors in order without clearing history or enabling early replies', async () => {
  const writes = [];
  let resets = 0, scrolls = 0, parsed;
  const terminal = {
    options: { disableStdin: true }, cols: 80, rows: 24,
    reset() { ++resets; }, focus() {},
    write(value, callback) { writes.push(value); if (callback) parsed = callback; },
    scrollToBottom() { ++scrolls; }, onRender() { return { dispose() {} }; },
  };
  const context = {
    generation: 1, connected: false, terminal, status() {}, message() {}, buttons() {}, fitTerminal() {},
    login: { hidden: true }, session: { hidden: false }, t: value => value,
    pendingUser: 'root', sessionUser: 'root', renderHostIdentity() {}, loginFailure() {}, loginProgress() {},
    worker: { postMessage() {} },
  };
  context.markNewShell = mainFunction('markNewShell', context);
  const onSessionEvent = mainFunction('onSessionEvent', context);
  await onSessionEvent({ kind: 'connected', value: null }, 1);
  assert.equal(resets, 0);
  assert.equal(scrolls, 1);
  assert.equal(writes.length, 2);
  assert.equal(writes[0], '\x18\x1b[0m\x1b]104\x1b\\\x1b]110\x1b\\\x1b]111\x1b\\\x1b]112\x1b\\');
  assert.match(writes[1], /newShell/);
  assert.match(writes[1], /\x1b\[2m/);
  assert.equal(context.connected, false);
  assert.equal(terminal.options.disableStdin, true);
  parsed();
  assert.equal(context.connected, true);
  assert.equal(terminal.options.disableStdin, false);
});
test('cancelled color restoration never revives a disconnected session', async () => {
  let parsed;
  const context = {
    generation: 1, connected: false, terminal: {
      options: { disableStdin: true }, write(value, callback) { parsed = callback; },
      reset() { assert.fail('cancelled session must not reset history'); },
    },
    login: { hidden: true }, session: { hidden: false }, pendingUser: 'root',
    renderHostIdentity() {}, markNewShell() {},
  };
  const onSessionEvent = mainFunction('onSessionEvent', context);
  await onSessionEvent({ kind: 'connected', value: null }, 1);
  context.generation = 2;
  parsed();
  assert.equal(context.connected, false);
  assert.equal(context.terminal.options.disableStdin, true);
});
test('real parser drains old output and cancels incomplete OSC and CSI at new-shell boundaries', async () => {
  for (const retainHistory of [true, false]) for (const incomplete of ['\x1b]11;#0102', '\x1b[38;2;12']) {
    const terminal = new Terminal({ cols: 80, rows: 24, disableStdin: true });
    try {
      const context = {
        generation: 1, connected: false, terminal, status() {}, message() {}, buttons() {}, fitTerminal() {},
        login: { hidden: retainHistory }, session: { hidden: !retainHistory }, t: value => value,
        pendingUser: 'root', renderHostIdentity() {}, loginFailure() {}, loginProgress() {},
        worker: { postMessage() {} },
      };
      context.markNewShell = mainFunction('markNewShell', context);
      const onSessionEvent = mainFunction('onSessionEvent', context);
      terminal.write('OLD-HISTORY\r\n\x1b[7;38;2;255;255;0m' + incomplete);
      await onSessionEvent({ kind: 'connected', value: null }, 1);
      await new Promise(resolve => terminal.write('NEW-SHELL', resolve));
      const lines = Array.from({ length: terminal.buffer.active.length }, (_, i) => terminal.buffer.active.getLine(i));
      const history = lines.map(line => line.translateToString(true)).join('\n');
      assert.equal(history.includes('OLD-HISTORY'), retainHistory);
      assert.equal(history.includes('newShell'), retainHistory);
      const line = lines.find(line => line.translateToString(true).includes('NEW-SHELL'));
      assert.ok(line);
      const cell = line.getCell(line.translateToString(true).indexOf('NEW-SHELL'));
      assert.equal(cell.getFgColorMode(), 0);
      assert.equal(cell.getBgColorMode(), 0);
      assert.equal(cell.isInverse(), 0);
      assert.equal(context.connected, true);
      assert.equal(terminal.options.disableStdin, false);
    } finally { terminal.dispose(); }
  }
});
test('new-shell marker is used only while the terminal view remains visible', () => {
  const source = mainSource.slice(mainSource.indexOf("case 'connected':"), mainSource.indexOf("case 'output':"));
  assert.match(source, /const retainHistory = !session\.hidden/);
  assert.match(source, /if \(!retainHistory\) terminal\.reset\(\);/);
  assert.match(source, /if \(retainHistory\) markNewShell\(\);/);
});
function createWorkerHarness() {
  const source = stripTypeScriptTypes(readFileSync(new URL('../src/worker.ts', import.meta.url), 'utf8'))
    .replace(/import init, \{ SshClient \}[^\n]*\n/, 'const init = globalThis.__init; const SshClient = globalThis.__SshClient;\n');
  assert.doesNotMatch(source, /localStorage|sessionStorage/);
  const messages = [], sockets = [], clients = [];
  let closes = 0;
  const scope = {
    location: { href: 'https://ssh.example.test/' },
    postMessage(message) { messages.push(JSON.parse(JSON.stringify(message))); },
    close() { ++closes; },
  };
  class FakeClient {
    constructor(callback) { this.callback = callback; this.runs = []; this.trusts = []; this.disconnects = 0; clients.push(this); }
    run(options) { this.runs.push(options); this.callback('connected', null); return new Promise(resolve => { this.resolve = resolve; }); }
    trust(value) { this.trusts.push(value); }
    disconnect() { ++this.disconnects; }
    acknowledge_output() {}
    acknowledge_wire() {}
    input() {}
    resize() {}
    rekey() {}
  }
  class FakeWebSocket {
    static OPEN = 1;
    constructor(url) { this.url = String(url); this.readyState = 0; this.listeners = {}; sockets.push(this); }
    addEventListener(kind, callback) { this.listeners[kind] = callback; }
    send() {}
    close() { this.readyState = 3; }
  }
  runInNewContext(source, {
    __init: async () => {}, __SshClient: FakeClient, self: scope,
    WebSocket: FakeWebSocket, URL, Uint8Array, ArrayBuffer, Error,
    setTimeout: callback => ({ callback }), clearTimeout() {},
    setInterval: callback => ({ callback }), clearInterval() {},
  });
  return { scope, messages, sockets, clients, closes: () => closes };
}
async function openWorkerSocket(harness, index) {
  for (let attempt = 0; attempt < 10 && harness.sockets.length <= index; ++attempt) await new Promise(resolve => setImmediate(resolve));
  const socket = harness.sockets[index];
  assert.ok(socket, `socket ${index}`);
  socket.readyState = FakeOpen;
  socket.onopen();
  for (let attempt = 0; attempt < 10 && harness.clients.length <= index; ++attempt) await new Promise(resolve => setImmediate(resolve));
  for (let attempt = 0; attempt < 10 && !harness.clients[index]?.runs.length; ++attempt) await new Promise(resolve => setImmediate(resolve));
  assert.ok(harness.clients[index]?.runs.length, `client run ${index}`);
}
const FakeOpen = 1;
test('worker creates a fresh authenticated transport for every password or key reconnect', async () => {
  const harness = createWorkerHarness();
  const start = {
    username: 'root', method: 'password', password: 'synthetic-test-password', private_key: '', passphrase: '', cols: 80, rows: 24,
  };
  harness.scope.onmessage({ data: { kind: 'start', value: start } });
  assert.equal(start.password, '');
  await openWorkerSocket(harness, 0);
  const first = harness.clients[0];
  assert.equal(first.runs[0].password, 'synthetic-test-password');
  first.callback('hostkey', key);
  harness.scope.onmessage({ data: { kind: 'trust', value: true } });
  assert.deepEqual(first.trusts, [true]);
  first.callback('closed', null);
  assert.equal(harness.closes(), 0);
  harness.scope.onmessage({ data: { kind: 'reconnect', value: { cols: 100, rows: 30 } } });
  await openWorkerSocket(harness, 1);
  const second = harness.clients[1];
  assert.equal(first.disconnects, 1);
  assert.equal(second.runs[0].password, 'synthetic-test-password');
  assert.equal(harness.sockets.length, 2);
  second.callback('hostkey', key);
  assert.deepEqual(second.trusts, [true]);
  assert.equal(harness.messages.filter(message => message.kind === 'hostkey').length, 1);

  harness.sockets[1].onclose();
  assert.equal(harness.closes(), 0);
  harness.scope.onmessage({ data: { kind: 'reconnect', value: { cols: 100, rows: 30 } } });
  await openWorkerSocket(harness, 2);
  const third = harness.clients[2];
  assert.equal(third.runs[0].password, 'synthetic-test-password');
  third.callback('hostkey', key);
  assert.deepEqual(third.trusts, [true]);
  assert.equal(harness.messages.filter(message => message.kind === 'hostkey').length, 1);
  harness.scope.onmessage({ data: { kind: 'disconnect' } });
  assert.equal(harness.closes(), 1);
});
test('worker does not replay interactive authentication after a transport loss', async () => {
  const harness = createWorkerHarness();
  harness.scope.onmessage({ data: { kind: 'start', value: {
    username: 'root', method: 'interactive', password: '', private_key: '', passphrase: '', cols: 80, rows: 24,
  } } });
  await openWorkerSocket(harness, 0);
  harness.sockets[0].onclose();
  harness.scope.onmessage({ data: { kind: 'reconnect', value: { cols: 80, rows: 24 } } });
  assert.equal(harness.sockets.length, 1);
  assert.equal(harness.messages.at(-1).kind, 'auth-expired');
});
test('host identity combines the gateway hostname with the browser address without duplication', () => {
  for (const [hostName, address, expected] of [
    ['well', '192.168.10.127', 'well (192.168.10.127)'],
    ['well', 'ssh.example.com', 'well (ssh.example.com)'],
    ['well', 'well', 'well'],
    ['well', 'WELL', 'well'],
  ]) assert.equal(mainFunction('hostLabel', { hostName, location: { hostname: address } })(), expected);
});
test('fractional terminal row space is absorbed without misaligning the scrollbar or overview ruler', () => {
  const options = { lineHeight: 1 };
  let screenHeight = 624;
  const screen = { style: {}, getBoundingClientRect: () => ({ height: screenHeight }) };
  const scrollable = { style: {} };
  const ruler = { style: {} };
  const nodes = new Map([
    ['.xterm-screen', screen],
    ['.xterm-scrollable-element', scrollable],
    ['.xterm-decoration-overview-ruler', ruler],
  ]);
  let fits = 0;
  const resizes = [];
  const terminal = { options, cols: 80, rows: 39, resize(cols, rows) { resizes.push([cols, rows]); } };
  const fitTerminal = mainFunction('fitTerminal', {
    session: { hidden: false },
    terminal,
    fit: { fit() { ++fits; screenHeight = 624 * options.lineHeight; } },
    terminalElement: { querySelector: selector => nodes.get(selector) || null, getBoundingClientRect: () => ({ height: 635.8 }) },
    requestAnimationFrame(callback) { callback(); },
  });
  fitTerminal();
  assert.equal(fits, 2);
  assert.deepEqual(resizes, [[80, 40], [80, 39]]);
  assert.ok(options.lineHeight > 1 && options.lineHeight < 1.02);
  assert.equal(screen.style.top, undefined);
  for (const node of [scrollable, ruler]) assert.ok(Math.abs(Number.parseFloat(node.style.top) - 0.005) < 0.000001);
});

test('terminal line height calibration leaves unusually large row remainders centered', () => {
  const options = { lineHeight: 1 };
  const screen = { style: {}, getBoundingClientRect: () => ({ height: 624 }) };
  const scrollable = { style: {} };
  const nodes = new Map([['.xterm-screen', screen], ['.xterm-scrollable-element', scrollable]]);
  let fits = 0;
  const fitTerminal = mainFunction('fitTerminal', {
    session: { hidden: false },
    terminal: { options },
    fit: { fit() { ++fits; } },
    terminalElement: { querySelector: selector => nodes.get(selector) || null, getBoundingClientRect: () => ({ height: 660 }) },
    requestAnimationFrame(callback) { callback(); },
  });
  fitTerminal();
  assert.equal(fits, 1);
  assert.equal(options.lineHeight, 1);
  assert.equal(scrollable.style.top, '18px');
});
test('terminal alignment uses the rendered screen height instead of a stale reset-size frame', () => {
  let screenHeight = 384;
  let align;
  const screen = { getBoundingClientRect: () => ({ height: screenHeight }) };
  const scrollable = { style: {} };
  const ruler = { style: {} };
  const nodes = new Map([
    ['.xterm-screen', screen],
    ['.xterm-scrollable-element', scrollable],
    ['.xterm-decoration-overview-ruler', ruler],
  ]);
  const fitTerminal = mainFunction('fitTerminal', {
    session: { hidden: false },
    terminal: { options: { lineHeight: 1 } },
    fit: { fit() {} },
    terminalElement: { querySelector: selector => nodes.get(selector) || null, getBoundingClientRect: () => ({ height: 647.8046875 }) },
    requestAnimationFrame(callback) { align = callback; },
  });
  fitTerminal();
  assert.equal(scrollable.style.top, '131.90234375px');
  screenHeight = 640;
  align();
  assert.equal(scrollable.style.top, '3.90234375px');
  assert.equal(ruler.style.top, scrollable.style.top);
});

function challengeFixture() {
  const messages = [], states = [], failures = [], nodes = new Map();
  const createNode = () => ({ children: [], append(...children) { this.children.push(...children); }, replaceChildren(...children) { this.children = children; }, querySelector() { return null; } });
  const dialog = { open: false, showModal() { this.open = true; } };
  const handler = mainFunction('onSessionEvent', {
    worker: { postMessage(value) { messages.push(JSON.parse(JSON.stringify(value))); } },
    status(value) { states.push(value); }, loginProgress() {}, end(value) { failures.push(value); },
    challengeDialog: dialog,
    element(id) { if (!nodes.has(id)) nodes.set(id, createNode()); return nodes.get(id); },
    document: { createElement: createNode },
  });
  return { messages, states, failures, nodes, dialog, challenge: value => handler({ kind: 'challenge', value }, 1) };
}

test('empty PAM round is answered without opening an empty dialog', async () => {
  const fixture = challengeFixture();
  await fixture.challenge({ name: '', instructions: '', prompts: [] });
  assert.deepEqual(fixture.messages, [{ kind: 'answer', value: [] }]);
  assert.deepEqual(fixture.states, ['statusAuth']);
  assert.equal(fixture.dialog.open, false);
  assert.equal(fixture.nodes.size, 0);
});
test('zero-prompt rounds with server notices still require acknowledgement', async () => {
  for (const value of [{ name: 'Notice', instructions: '', prompts: [] }, { name: '', instructions: 'Account notice', prompts: [] }]) {
    const fixture = challengeFixture();
    await fixture.challenge(value);
    assert.deepEqual(fixture.messages, []);
    assert.deepEqual(fixture.states, ['statusChallenge']);
    assert.equal(fixture.dialog.open, true);
    assert.equal(fixture.nodes.get('challenge-name').textContent, value.name);
    assert.equal(fixture.nodes.get('challenge-instructions').textContent, value.instructions);
  }
});
test('interactive prompts preserve echo policy and invalid rounds are not answered', async () => {
  const fixture = challengeFixture();
  await fixture.challenge({ name: '', instructions: '', prompts: [{ prompt: 'Password:', echo: false }, { prompt: 'Account:', echo: true }] });
  assert.equal(fixture.dialog.open, true);
  assert.deepEqual(fixture.nodes.get('challenge-fields').children.map(node => node.children[1].type), ['password', 'text']);
  assert.deepEqual(fixture.messages, []);
  for (const value of [{ name: '', instructions: '', prompts: 'invalid' }, { name: 42, instructions: '', prompts: [] }, { name: '', instructions: '', prompts: Array(33).fill({ prompt: '', echo: false }) }]) {
    const invalid = challengeFixture();
    await invalid.challenge(value);
    assert.deepEqual(invalid.failures, ['connectionError']);
    assert.deepEqual(invalid.messages, []);
    assert.equal(invalid.dialog.open, false);
  }
});
test('automatic clipboard hides the manual entry and permission changes update it', async () => {
  const read = { state: 'prompt', onchange: null };
  const write = { state: 'granted', onchange: null };
  const button = { hidden: false };
  const queries = [];
  const initialize = mainFunction('initializeClipboard', {
    window: { isSecureContext: true },
    navigator: {
      clipboard: { readText() {}, writeText() {} },
      permissions: { async query({ name }) { queries.push(name); return name === 'clipboard-read' ? read : write; } },
    },
    element(id) { assert.equal(id, 'clipboard-open'); return button; },
  });
  await initialize();
  assert.deepEqual(queries, ['clipboard-read', 'clipboard-write']);
  assert.equal(button.hidden, true);
  read.state = 'denied';
  read.onchange();
  assert.equal(button.hidden, false);
  read.state = 'granted';
  read.onchange();
  assert.equal(button.hidden, true);
});

test('HTTP desktop hides the manual entry when fixed shortcuts have compatibility copy', async () => {
  for (const item of [
    { fine: true, copy: true, hidden: true },
    { fine: false, copy: true, hidden: false },
    { fine: true, copy: false, hidden: false },
  ]) {
    const button = { hidden: false };
    const initialize = mainFunction('initializeClipboard', {
      window: {
        isSecureContext: false,
        matchMedia(query) { assert.equal(query, '(pointer: fine)'); return { matches: item.fine }; },
      },
      document: { queryCommandSupported(command) { assert.equal(command, 'copy'); return item.copy; } },
      navigator: { clipboard: undefined },
      element(id) { assert.equal(id, 'clipboard-open'); return button; },
    });
    await initialize();
    assert.equal(button.hidden, item.hidden);
  }
});

test('fixed shortcuts keep the manual entry hidden when asynchronous permissions are denied', async () => {
  const button = { hidden: false };
  const denied = { state: 'denied', onchange: null };
  const initialize = mainFunction('initializeClipboard', {
    window: { isSecureContext: true, matchMedia: () => ({ matches: true }) },
    document: { queryCommandSupported: () => true },
    navigator: {
      clipboard: { readText() {}, writeText() {} },
      permissions: { async query() { return denied; } },
    },
    element(id) { assert.equal(id, 'clipboard-open'); return button; },
  });
  await initialize();
  assert.equal(button.hidden, true);
});

test('manual clipboard remains available without secure APIs or permission', async () => {
  for (const item of [
    { secure: false, apis: true, read: 'granted', write: 'granted', queries: 0 },
    { secure: true, apis: false, read: 'granted', write: 'granted', queries: 0 },
    { secure: true, apis: true, read: 'denied', write: 'granted', queries: 2 },
    { secure: true, apis: true, read: 'granted', write: 'denied', queries: 2 },
    { secure: true, apis: true, read: 'granted', write: 'granted', reject: true, queries: 2 },
  ]) {
    const button = { hidden: true };
    const queries = [];
    const initialize = mainFunction('initializeClipboard', {
      window: { isSecureContext: item.secure },
      navigator: {
        clipboard: item.apis ? { readText() {}, writeText() {} } : { writeText() {} },
        permissions: { async query({ name }) { queries.push(name); if (item.reject) throw new Error('unsupported'); return { state: name === 'clipboard-read' ? item.read : item.write, onchange: null }; } },
      },
      element(id) { assert.equal(id, 'clipboard-open'); return button; },
    });
    await initialize();
    assert.equal(button.hidden, false);
    assert.equal(queries.length, item.queries);
  }
});

test('direct copy uses the system clipboard, then compatibility copy, and only then reports failure', async () => {
  const written = [], compatibility = [], warnings = [];
  const copy = mainFunction('copyText', {
    navigator: { clipboard: { async writeText(text) { written.push(text); } } },
    copyWithExecCommand(text) { compatibility.push(text); return true; },
    console: { warn(...args) { warnings.push(args); } },
  });
  assert.equal(await copy('直接复制'), true);
  assert.deepEqual(written, ['直接复制']);
  assert.deepEqual(compatibility, []);
  assert.deepEqual(warnings, []);

  written.length = 0;
  const denied = mainFunction('copyText', {
    navigator: { clipboard: { async writeText() { throw new Error('denied'); } } },
    copyWithExecCommand(text) { compatibility.push(text); return true; },
    console: { warn(...args) { warnings.push(args); } },
  });
  assert.equal(await denied('兼容复制'), true);
  assert.deepEqual(compatibility, ['兼容复制']);
  assert.equal(warnings.length, 1);
  assert.equal(JSON.stringify(warnings).includes('兼容复制'), false);

  const failed = mainFunction('copyText', {
    navigator: { clipboard: { async writeText() { throw new Error('denied'); } } },
    copyWithExecCommand() { return false; },
    console: { warn() {} },
  });
  assert.equal(await failed('手动复制'), false);
});

test('selection copy opens the manual dialog only after both direct methods fail', async () => {
  for (const allowed of [true, false]) {
    const notices = [];
    const input = { value: '', focused: false, selected: false, focus() { this.focused = true; }, select() { this.selected = true; } };
    const button = { hidden: true };
    const clipboardDialog = { open: false, showModal() { this.open = true; } };
    const title = { dataset: {}, textContent: '' }, hint = { dataset: {}, textContent: '' };
    const showManualClipboard = mainFunction('showManualClipboard', { element(id) { assert.equal(id, 'clipboard-open'); return button; } });
    const openClipboardDialog = mainFunction('openClipboardDialog', {
      element(id) { return { 'clipboard-input': input, 'clipboard-title': title, 'clipboard-hint': hint }[id]; }, clipboardDialog,
      t: value => value,
    });
    const copy = mainFunction('copySelection', {
      terminal: { hasSelection: () => true, getSelection: () => 'echo 手动复制' },
      async copyText(text) { assert.equal(text, 'echo 手动复制'); return allowed; },
      message(value) { notices.push(value); }, showManualClipboard, openClipboardDialog,
    });
    await copy();
    assert.deepEqual(notices, allowed ? [undefined, 'copied'] : [undefined]);
    assert.equal(button.hidden, allowed);
    assert.equal(clipboardDialog.open, !allowed);
    assert.equal(input.value, allowed ? '' : 'echo 手动复制');
    assert.equal(input.focused && input.selected, !allowed);
    if (!allowed) {
      assert.equal(title.dataset.i18n, 'textClipboard');
      assert.equal(hint.dataset.i18n, 'clipboardHint');
    }
  }
});

test('manual copy action tries direct copy before selecting the terminal selection without requiring a connection', async () => {
  for (const allowed of [true, false]) {
    const notices = [];
    const input = { value: '', selected: false, focus() {}, select() { this.selected = true; } };
    const copy = mainFunction('copySelectionManually', {
      terminal: { hasSelection: () => true, getSelection: () => '只读历史' },
      async copyText(text) { assert.equal(text, '只读历史'); return allowed; },
      element(id) { assert.equal(id, 'clipboard-input'); return input; },
      message(value) { notices.push(value); },
    });
    await copy();
    assert.deepEqual(notices, allowed ? [undefined, 'copied'] : [undefined]);
    assert.equal(input.value, allowed ? '' : '只读历史');
    assert.equal(input.selected, !allowed);
  }
});

test('clipboard read failure reveals the manual entry and empty paste editor', async () => {
  const button = { hidden: true };
  const notices = [];
  let openings = 0;
  const showManualClipboard = mainFunction('showManualClipboard', { element(id) { assert.equal(id, 'clipboard-open'); return button; } });
  const read = mainFunction('readClipboard', {
    connected: true, generation: 4,
    navigator: { clipboard: { async readText() { throw new Error('denied'); } } },
    showManualClipboard, message(value) { notices.push(value); },
    openClipboardDialog(text = '') { assert.equal(text, ''); ++openings; },
    previewPaste() { assert.fail('failed reads must not paste'); },
  });
  await read();
  assert.equal(button.hidden, false);
  assert.deepEqual(notices, ['clipboardError']);
  assert.equal(openings, 1);
});

test('multiline paste uses an explicit review dialog without forcing the manual entry visible', () => {
  let reviewed = '';
  const preview = mainFunction('previewPaste', {
    connected: true, inputBytes: 0, TextEncoder,
    message() {}, pasteReviewed() { assert.fail('multiline input needs review'); },
    openClipboardDialog(text, select, multiline) {
      reviewed = text;
      assert.equal(select, false);
      assert.equal(multiline, true);
    },
  });
  preview('echo one\necho two');
  assert.equal(reviewed, 'echo one\necho two');

  const input = { value: '', focus() {}, select() {} };
  const title = { dataset: {}, textContent: '' }, hint = { dataset: {}, textContent: '' };
  const open = mainFunction('openClipboardDialog', {
    clipboardDialog: { open: false, showModal() { this.open = true; } },
    element(id) { return { 'clipboard-input': input, 'clipboard-title': title, 'clipboard-hint': hint }[id]; },
    t: value => value,
  });
  open('echo one\necho two', false, true);
  assert.equal(title.dataset.i18n, 'multilinePasteTitle');
  assert.equal(title.textContent, 'multilinePasteTitle');
  assert.equal(hint.dataset.i18n, 'multilinePasteHint');
  assert.equal(hint.textContent, 'multilinePasteHint');
});

test('paste review ignores empty lines but not whitespace-only or additional content lines', () => {
  const direct = [], reviewed = [];
  const preview = mainFunction('previewPaste', {
    connected: true, inputBytes: 0, TextEncoder,
    message() {}, pasteReviewed(text) { direct.push(text); },
    openClipboardDialog(text, select, multiline) {
      assert.equal(select, false);
      assert.equal(multiline, true);
      reviewed.push(text);
    },
  });
  for (const text of ['echo one', 'echo one\n', '\r\necho one\r\n\r\n', '\n\n']) preview(text);
  for (const text of ['echo one\necho two', 'echo one\n \n', 'echo one\n\t\n']) preview(text);
  assert.deepEqual(direct, ['echo one', 'echo one\n', '\r\necho one\r\n\r\n', '\n\n']);
  assert.deepEqual(reviewed, ['echo one\necho two', 'echo one\n \n', 'echo one\n\t\n']);
});

test('disconnected terminal blocks paste preview, clipboard reads and direct input', async () => {
  let calls = 0;
  const preview = mainFunction('previewPaste', {
    connected: false, TextEncoder,
    message() { ++calls; }, pasteReviewed() { ++calls; }, openClipboardDialog() { ++calls; },
  });
  preview('echo blocked');
  const read = mainFunction('readClipboard', {
    connected: false,
    navigator: { clipboard: { async readText() { ++calls; return 'echo blocked'; } } },
  });
  await read();
  const send = mainFunction('sendInput', {
    connected: false, inputBytes: 0, inputQueue: [],
    message() { ++calls; }, drainInput() { ++calls; },
  });
  send(new Uint8Array([1]));
  assert.equal(calls, 0);
});

test('successful reviewed paste clears stale errors but full or disconnected input does not', () => {
  for (const [connected, inputBytes, expected] of [[true, 0, ''], [true, 262144, 'inputFull'], [false, 0, 'clipboardError']]) {
    const pasted = [];
    let notice = 'clipboardError';
    const paste = mainFunction('pasteReviewed', { connected, inputBytes, TextEncoder, terminal: { paste(text) { pasted.push(text); }, focus() {} }, message(value = '') { notice = value; } });
    paste('echo test\n');
    assert.equal(notice, expected);
    assert.equal(pasted.length, connected && inputBytes === 0 ? 1 : 0);
  }
});
