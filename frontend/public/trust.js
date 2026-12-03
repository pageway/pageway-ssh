const zh = !navigator.language.toLowerCase().startsWith('en');
for (const node of document.querySelectorAll('[data-zh]')) node.textContent = zh ? node.dataset.zh : node.dataset.en;
document.documentElement.lang = zh ? 'zh-CN' : 'en';
const secureUrl = new URL('/', location.href);
secureUrl.protocol = 'https:';
let pollTimer;
let polling = false;
function show(id) { for (const view of ['checking', 'identity', 'waiting']) document.getElementById(view).hidden = view !== id; }
async function check() {
  try {
    await fetch(new URL('/pageway/ping', secureUrl), { cache: 'no-store', mode: 'no-cors', signal: AbortSignal.timeout(4000) });
    location.replace(secureUrl.href);
    return true;
  } catch { return false; }
}
const ua = navigator.userAgent;
const firefox = Number(/Firefox\/(\d+)/.exec(ua)?.[1] || 0);
const os = /iPhone|iPad/.test(ua) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1 ? 'ios' : /Android/.test(ua) ? 'android' : /Mac OS X/.test(ua) ? 'mac' : /Windows/.test(ua) ? 'windows' : 'linux';
const platform = ((os === 'windows' || os === 'mac') && firefox && firefox < 120 || os === 'linux' && firefox) ? 'firefox' : os;
const content = {
  windows: { download: '/pageway/ca.cmd', steps: zh ? ['运行下载的 Pageway SSH 信任脚本；如浏览器拦截下载，请核对来源后选择“保留”。', '在 Windows 安全警告中核对指纹并点“是”，无需管理员权限。', '完成后本页自动进入。Firefox 120 以前的版本需要在 Firefox 中单独导入。'] : ['Run the downloaded Pageway SSH trust script. Verify the source before choosing Keep if the browser blocks it.', 'Verify the fingerprint and select Yes in the Windows security warning. Administrator rights are not required.', 'This page will connect automatically. Firefox versions before 120 require a separate import.'] },
  firefox: { download: '/pageway/ca.der', steps: zh ? ['打开 Firefox 设置 > 隐私与安全 > 证书 > 查看证书。', '在“证书机构”中导入 ca.der，并勾选“信任此 CA 标识网站”。', '完成后本页自动进入。'] : ['Open Firefox Settings > Privacy & Security > Certificates > View Certificates.', 'Import ca.der under Authorities and select Trust this CA to identify websites.', 'This page will connect automatically.'] },
  linux: { download: '/pageway/ca.cer', steps: zh ? ['打开 chrome://certificate-manager。', '在本地证书中导入 ca.cer，设为受信任的证书机构。', '完成后本页自动进入。'] : ['Open chrome://certificate-manager.', 'Import ca.cer under local certificates and trust it as a certificate authority.', 'This page will connect automatically.'] },
  mac: { download: '/pageway/ca.mobileconfig', steps: zh ? ['打开下载的描述文件。', '在系统设置中安装；如仍提示不受信任，在钥匙串访问中将此证书设为“始终信任”。', '完成后本页自动进入。'] : ['Open the downloaded profile.', 'Install it in System Settings. If it is still untrusted, set the certificate to Always Trust in Keychain Access.', 'This page will connect automatically.'] },
  ios: { download: '/pageway/ca.mobileconfig', steps: zh ? ['在系统设置中安装下载的描述文件。', '打开“设置 > 通用 > 关于本机 > 证书信任设置”。', '启用 Pageway SSH 根证书的完全信任，完成后本页自动进入。'] : ['Install the downloaded profile in Settings.', 'Open Settings > General > About > Certificate Trust Settings.', 'Enable full trust for the Pageway SSH root certificate. This page will connect automatically.'] },
  android: { download: '/pageway/ca.cer', steps: zh ? ['打开系统设置中的“安全 > 加密与凭据 > 安装证书 > CA 证书”；不同系统的菜单名称可能不同。', '选择 ca.cer，并确认安装。', '完成后本页自动进入。'] : ['Open Security > Encryption & credentials > Install a certificate > CA certificate in Settings. Menu names vary by device.', 'Select ca.cer and confirm the installation.', 'This page will connect automatically.'] },
};
const selected = content[platform];
document.getElementById('host').textContent = location.hostname;
document.getElementById('address').textContent = location.host;
document.getElementById('waiting-text').textContent = zh ? '请按下面的步骤安装并信任证书。' : 'Follow the steps below to install and trust the certificate.';
document.getElementById('waiting-steps').replaceChildren(...selected.steps.map(step => { const node = document.createElement('li'); node.textContent = step; return node; }));
fetch('/pageway/trust.json', { signal: AbortSignal.timeout(4000) }).then(response => response.json()).then(info => {
  if (typeof info.host === 'string') document.getElementById('host').textContent = info.host;
  if (typeof info.fingerprint === 'string') document.getElementById('fingerprint').textContent = info.fingerprint;
}).catch(() => {});
async function poll() { if (!polling) return; if (await check()) { polling = false; return; } if (polling) pollTimer = setTimeout(poll, 1500); }
document.getElementById('trust').onclick = () => {
  const link = document.createElement('a'); link.href = selected.download; link.download = ''; document.body.appendChild(link); link.click(); link.remove();
  show('waiting'); clearTimeout(pollTimer); polling = true; void poll();
};
document.getElementById('once').onclick = () => { location.href = secureUrl.href; };
document.getElementById('back').onclick = () => { polling = false; clearTimeout(pollTimer); show('identity'); };
void check().then(ok => { if (!ok) show('identity'); });
