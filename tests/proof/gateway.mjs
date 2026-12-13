import assert from 'node:assert/strict';
import { WebSocket } from 'ws';

const origin = new URL(process.env.PAGEWAY_PROOF_ORIGIN);
assert.equal(origin.protocol, 'https:');
assert(!['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname));
const insecure = new URL(origin);
insecure.protocol = 'http:';
const socketUrl = new URL('/ssh', origin);
socketUrl.protocol = 'wss:';

for (const path of ['/index.html', '/worker.js', '/pageway/endpoint', '/ssh']) {
  const response = await fetch(new URL(path, insecure));
  assert.equal(response.status, 426, path);
  await response.arrayBuffer();
}
console.log('通过：远程 HTTP 不提供登录页面、终端脚本、端点或 SSH WebSocket。');

const endpointResponse = await fetch(new URL('/pageway/endpoint', origin));
assert.equal(endpointResponse.status, 200);
const endpoint = await endpointResponse.json();
assert(['127.0.0.1', '::1'].includes(endpoint.host));
assert.equal(endpoint.port, Number(process.env.PAGEWAY_PROOF_SSH_PORT));
assert(endpointResponse.headers.get('content-security-policy').includes("worker-src 'self'"));
assert.equal(endpointResponse.headers.get('x-content-type-options'), 'nosniff');
console.log('通过：HTTPS 提供启动检测端点和必要的浏览器安全头。');

async function refused(originHeader, expectedStatus = 403) {
  await new Promise((resolve, reject) => {
    const socket = new WebSocket(socketUrl, originHeader === undefined ? {} : { origin: originHeader });
    const timer = setTimeout(() => { socket.terminate(); reject(new Error('拒绝 Origin 测试超时')); }, 5000);
    socket.on('error', reject);
    socket.on('open', () => { socket.terminate(); reject(new Error('错误 Origin 被接受')); });
    socket.on('unexpected-response', (_request, response) => {
      clearTimeout(timer);
      response.resume();
      try { assert.equal(response.statusCode, expectedStatus); resolve(); } catch (error) { reject(error); }
      socket.terminate();
    });
    socket.on('close', () => clearTimeout(timer));
  });
}
for (const header of [undefined, '', 'null', 'https://example.invalid', origin.origin + '/path']) await refused(header);
console.log('通过：缺失、空、null、跨站与非根路径的 Origin 均被拒绝。');
if (process.env.PAGEWAY_PROOF_LISTENER_DOWN === '1') {
  await refused(origin.origin, 502);
  await refused(insecure.origin, 502);
  await refused(origin.origin + '/', 502);
  console.log('通过：同主机和有效端口的 HTTP/HTTPS Origin 及根路径尾斜杠均可通过校验；所选 SSH 端口失效后返回 502。');
  process.exit(0);
}

async function connection(send, originHeader = origin.origin) {
  return await new Promise((resolve, reject) => {
    const socket = new WebSocket(socketUrl, { origin: originHeader });
    let banner = '';
    const timer = setTimeout(() => { socket.terminate(); reject(new Error('字节转发测试超时')); }, 5000);
    socket.on('error', reject);
    socket.on('open', () => { if (send) socket.send(send); });
    socket.on('message', data => {
      banner += data.toString();
      if (!send && banner.includes('\n')) socket.close();
    });
    socket.on('close', code => { clearTimeout(timer); resolve({ code, banner }); });
  });
}
const normal = await connection();
assert.match(normal.banner, /^SSH-2\.0-OpenSSH_/);
const crossScheme = await connection(undefined, insecure.origin);
assert.match(crossScheme.banner, /^SSH-2\.0-OpenSSH_/);
const rootPath = await connection(undefined, origin.origin + '/');
assert.match(rootPath.banner, /^SSH-2\.0-OpenSSH_/);
await connection('invalid-proof-text-frame');
await connection(Buffer.alloc(65537));
console.log('通过：同主机和有效端口的跨协议 Origin 及根路径尾斜杠可连接；合法二进制连接转发真实 OpenSSH；文本和超限帧会结束连接。');
