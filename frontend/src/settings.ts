import { defaultShortcuts, shortcutError, type Shortcuts } from './shortcuts';

const messages = {
  zh: {
    loginTitle: 'Linux 登录', username: '用户名', password: '密码', method: '认证方式',
    usernamePlaceholder: 'Linux 用户名', passwordPlaceholder: 'Linux 密码',
    methodPassword: '密码', methodKey: '私钥', methodInteractive: '交互式认证', keyFile: '私钥文件',
    passphrase: '私钥口令（如有）', connect: '连接', loginHint: '使用这台电脑的 Linux 账户',
    interactiveHint: '连接后按服务器提示输入密码或验证码。', endpoint: 'SSH 服务地址',
    language: '语言', theme: '外观', system: '跟随系统', light: '浅色', dark: '深色',
    textClipboard: '剪贴板', copyShortcut: '备用复制快捷键', pasteShortcut: '备用粘贴快捷键', settings: '设置', fullscreen: '全屏', disconnect: '断开',
    reconnect: '重新连接', close: '关闭',
    statusReady: '未连接', statusConnecting: '正在连接…', statusTrust: '等待主机密钥确认',
    statusAuth: '正在认证…', statusChallenge: '等待认证输入', statusConnected: '已连接', statusEnded: '会话已结束',
    statusError: '连接失败', noResume: '旧输出会保留；重新连接将创建新的 Shell，不恢复原有进程。', reconnecting: '正在重新连接…',
    newShell: '──── 已重新连接，以下是新的 Shell ────',
    disconnectedMarker: '──── 连接已断开，请点击“重新连接”继续 ────',
    gatewayError: '无法检测这台电脑的 SSH 服务地址，请确认网关已启动后重试。', authError: '认证失败，请检查账户及认证信息。',
    authExpired: '本次页面的认证状态已失效，请重新登录。',
    loginConnectionError: '连接失败，请检查网络、SSH 服务和认证信息后重试。', loginTimeoutError: '连接或密钥交换超时，请重试。',
    connectionError: 'SSH 会话中断，旧输出已保留；可重新连接。', timeoutError: '连接或密钥交换超时，旧输出已保留；可重新连接。',
    keyError: '请选择有效的私钥文件（不超过 1 MiB）。', inputFull: '输入过长或发送缓冲区已满，请稍后重试。',
    fullscreenError: '当前浏览器不允许进入全屏。',
    clipboardError: '浏览器未允许读取剪贴板，请手动粘贴。', copied: '已复制选中的内容。', noSelection: '请先选择要复制的终端内容。',
    clipboardHint: '在此粘贴本地文本并发送到终端，或复制选中的终端内容。多行发送前请核对。',
    multilinePasteTitle: '多行粘贴确认', multilinePasteHint: '内容包含换行，发送到终端后可能执行多条命令。请核对后再发送。',
    clipboardInput: '文本内容', send: '发送到终端', copySelected: '复制选中内容', cancel: '取消',
    trustTitle: '是否信任这台电脑的 SSH 主机密钥？', trustHint: '请通过可信渠道核对指纹。HTTPS 证书信任不等于 SSH 主机密钥信任。',
    secureConnection: '安全连接', limitedMode: '受限模式：部分自动剪贴板能力和全屏组合键不可用',
    changedTitle: 'SSH 主机密钥已改变，连接已暂停', changedHint: '可能是系统重装，也可能是连接遭到劫持。核对新指纹之前请勿继续。',
    corruptTitle: '无法读取已保存的 SSH 信任记录', corruptHint: '不会自动忽略旧记录。请核对新指纹后显式更新，或取消连接。',
    algorithm: '算法', fingerprint: '新指纹', oldFingerprint: '已保存的指纹',
    permanent: '永久信任并连接', once: '仅本次信任', reject: '取消连接', updateTrust: '更新信任并连接',
    verified: '我已通过其他可信渠道核对新指纹', trustStoreError: '无法保存信任记录，请检查浏览器存储权限。',
    invalidHostKey: '主机密钥信息无效，已阻止连接。', unavailable: '无法读取',
    challengeTitle: 'SSH 交互式认证', continueAuth: '继续认证',
    fontSize: '终端字号', shortcuts: '快捷键', shortcutHint: '点击输入框后按组合键；按退格清空。已知浏览器和系统保留键不可用，扩展或系统自定义键仍可能冲突。',
    copyHint: '固定快捷键：Ctrl+C 在有选区时复制，否则向终端发送中断；Ctrl+V 粘贴，多行先确认。下方可设置额外的备用组合键，默认 Ctrl+Insert / Shift+Insert。不使用 Keyboard Lock。',
    shortcutConflict: '快捷键重复或与浏览器、系统保留键冲突：', save: '保存', saved: '设置已保存。', storageError: '浏览器不允许保存设置。',
    forgetTrust: '撤销当前主机的永久信任', forgetTitle: '撤销当前主机的永久信任？',
    forgetHint: '不影响已建立的连接，下次连接将重新核对主机密钥。', forget: '撤销信任', forgotten: '已撤销当前主机的永久信任。',
    terminalLabel: 'SSH 终端', terminalTools: '终端工具',
  },
  en: {
    loginTitle: 'Linux sign-in', username: 'Username', password: 'Password', method: 'Authentication',
    usernamePlaceholder: 'Linux username', passwordPlaceholder: 'Linux password',
    methodPassword: 'Password', methodKey: 'Private key', methodInteractive: 'Interactive', keyFile: 'Private key file',
    passphrase: 'Key passphrase (if any)', connect: 'Connect', loginHint: 'Use this computer’s Linux account',
    interactiveHint: 'Enter a password or verification code when prompted by the server.', endpoint: 'SSH service address',
    language: 'Language', theme: 'Appearance', system: 'System', light: 'Light', dark: 'Dark',
    textClipboard: 'Clipboard', copyShortcut: 'Additional copy shortcut', pasteShortcut: 'Additional paste shortcut', settings: 'Settings', fullscreen: 'Full screen', disconnect: 'Disconnect',
    reconnect: 'Reconnect', close: 'Close',
    statusReady: 'Not connected', statusConnecting: 'Connecting…', statusTrust: 'Waiting for host key confirmation',
    statusAuth: 'Authenticating…', statusChallenge: 'Waiting for authentication input', statusConnected: 'Connected', statusEnded: 'Session ended',
    statusError: 'Connection failed', noResume: 'Previous output is retained. Reconnecting creates a new shell without resuming the previous process.', reconnecting: 'Reconnecting…',
    newShell: '──── Reconnected; the following output is from a new shell ────',
    disconnectedMarker: '──── Disconnected; select “Reconnect” to continue ────',
    gatewayError: 'Cannot detect this PC’s SSH service address. Check that the gateway is running and try again.', authError: 'Authentication failed. Check the account and credentials.',
    authExpired: 'The authentication state for this page has expired. Sign in again.',
    loginConnectionError: 'Connection failed. Check the network, SSH service and credentials, then try again.', loginTimeoutError: 'Connection or key exchange timed out. Try again.',
    connectionError: 'The SSH session was interrupted. Previous output is retained; reconnect to continue.', timeoutError: 'Connection or key exchange timed out. Previous output is retained; reconnect to continue.',
    keyError: 'Select a valid private key file (up to 1 MiB).', inputFull: 'Input is too large or the send buffer is full. Try again later.',
    fullscreenError: 'Full screen is unavailable in this browser.',
    clipboardError: 'The browser did not allow clipboard reading. Paste the text manually.', copied: 'Selection copied.', noSelection: 'Select terminal text to copy first.',
    clipboardHint: 'Paste local text to send to the terminal, or copy the current terminal selection. Review multiple lines before sending.',
    multilinePasteTitle: 'Confirm multiline paste', multilinePasteHint: 'This text contains line breaks and may run multiple commands in the terminal. Review it before sending.',
    clipboardInput: 'Text content', send: 'Send to terminal', copySelected: 'Copy selection', cancel: 'Cancel',
    trustTitle: 'Trust this PC’s SSH host key?', trustHint: 'Verify the fingerprint through a trusted channel. HTTPS certificate trust does not imply SSH host key trust.',
    secureConnection: 'Secure connection', limitedMode: 'Limited mode: some automatic clipboard features and fullscreen shortcuts are unavailable',
    changedTitle: 'SSH host key changed. Connection paused.', changedHint: 'The system may have been reinstalled, or the connection may be intercepted. Do not continue until you have verified the new fingerprint.',
    corruptTitle: 'Saved SSH trust record cannot be read', corruptHint: 'The old record will not be silently ignored. Verify the new fingerprint and explicitly update trust, or cancel.',
    algorithm: 'Algorithm', fingerprint: 'New fingerprint', oldFingerprint: 'Saved fingerprint',
    permanent: 'Trust permanently and connect', once: 'Trust this time only', reject: 'Cancel connection', updateTrust: 'Update trust and connect',
    verified: 'I verified the new fingerprint through another trusted channel', trustStoreError: 'Cannot save trust. Check browser storage permissions.',
    invalidHostKey: 'Invalid host key information. Connection blocked.', unavailable: 'Unavailable',
    challengeTitle: 'SSH interactive authentication', continueAuth: 'Continue authentication',
    fontSize: 'Terminal font size', shortcuts: 'Keyboard shortcuts', shortcutHint: 'Focus a field and press a combination; Backspace clears it. Known browser and system reserved keys are rejected. Extensions and customized OS shortcuts may still conflict.',
    copyHint: 'Fixed shortcuts: Ctrl+C copies a selection or sends interrupt without one; Ctrl+V pastes, with confirmation for multiple lines. Add optional shortcuts below; the defaults are Ctrl+Insert / Shift+Insert. Keyboard Lock is not used.',
    shortcutConflict: 'Duplicate, browser or system reserved shortcut: ', save: 'Save', saved: 'Settings saved.', storageError: 'Browser settings storage is unavailable.',
    forgetTrust: 'Forget this host’s permanent trust', forgetTitle: 'Forget this host’s permanent trust?',
    forgetHint: 'The current connection is unaffected. You will verify the host key again on the next connection.', forget: 'Forget trust', forgotten: 'Permanent trust for this host was removed.',
    terminalLabel: 'SSH terminal', terminalTools: 'Terminal tools',
  },
};
export type MessageKey = keyof typeof messages.zh;
export type Language = 'zh' | 'en';
export type Theme = 'system' | 'light' | 'dark';
export interface Preferences { language: Language; theme: Theme; fontSize: number; shortcuts: Shortcuts }
const storageKey = 'pageway.ssh.preferences';
const media = window.matchMedia('(prefers-color-scheme: dark)');
export const preferences: Preferences = { language: 'zh', theme: 'system', fontSize: 14, shortcuts: { ...defaultShortcuts } };
try {
  const value = JSON.parse(localStorage.getItem(storageKey) || '{}');
  if (value.language === 'en') preferences.language = 'en';
  if (['system', 'light', 'dark'].includes(value.theme)) preferences.theme = value.theme;
  if (Number.isInteger(value.fontSize) && value.fontSize >= 12 && value.fontSize <= 24) preferences.fontSize = value.fontSize;
  if (value.shortcuts && ['copy', 'paste'].every(key => typeof value.shortcuts[key] === 'string')) {
    const shortcuts = { copy: value.shortcuts.copy, paste: value.shortcuts.paste };
    if (!shortcutError(shortcuts)) preferences.shortcuts = shortcuts;
  }
} catch {}

export function t(key: MessageKey): string { return messages[preferences.language][key]; }
export function isDark(): boolean { return preferences.theme === 'dark' || preferences.theme === 'system' && media.matches; }
export function applyAppearance(): void {
  document.documentElement.lang = preferences.language === 'zh' ? 'zh-CN' : 'en';
  document.documentElement.dataset.theme = isDark() ? 'dark' : 'light';
  for (const node of document.querySelectorAll<HTMLElement>('[data-i18n]')) node.textContent = t(node.dataset.i18n as MessageKey);
  for (const node of document.querySelectorAll<HTMLElement>('[data-i18n-aria]')) node.setAttribute('aria-label', t(node.dataset.i18nAria as MessageKey));
  for (const node of document.querySelectorAll<HTMLElement>('[data-i18n-title]')) node.title = t(node.dataset.i18nTitle as MessageKey);
  for (const node of document.querySelectorAll<HTMLInputElement>('[data-i18n-placeholder]')) node.placeholder = t(node.dataset.i18nPlaceholder as MessageKey);
  for (const node of document.querySelectorAll<HTMLSelectElement>('[data-appearance]')) node.value = preferences[node.dataset.appearance as 'language' | 'theme'];
  document.dispatchEvent(new Event('pageway:appearance'));
}
export function savePreferences(): void { localStorage.setItem(storageKey, JSON.stringify(preferences)); }
export function initAppearance(): void {
  for (const node of document.querySelectorAll<HTMLSelectElement>('[data-appearance]')) node.onchange = () => {
    if (node.dataset.appearance === 'language') preferences.language = node.value as Language;
    else preferences.theme = node.value as Theme;
    applyAppearance();
    try { savePreferences(); } catch {}
  };
  media.addEventListener('change', applyAppearance);
  applyAppearance();
}
