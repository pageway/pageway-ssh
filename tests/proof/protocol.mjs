import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { WebSocket } from 'ws';
const pkg = new URL('../../crates/browser-ssh/pkg/', import.meta.url);
const source = await fs.readFile(new URL('pageway_ssh_web.js', pkg), 'utf8');
const wasm = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
await wasm.default({ module_or_path: await fs.readFile(new URL('pageway_ssh_web_bg.wasm', pkg)) });
const identity = JSON.parse(await fs.readFile(new URL('../../.tools/proof-identity.json', import.meta.url), 'utf8'));
const options = { username: identity.username, method: 'password', password: identity.password, cols: 80, rows: 24 };
const origin = new URL(process.env.PAGEWAY_PROOF_ORIGIN ?? 'http://127.0.0.1:5173').origin;
const socketUrl = new URL('/ssh', origin);
socketUrl.protocol = socketUrl.protocol === 'https:' ? 'wss:' : 'ws:';
async function scenario({ accept = true, password = identity.password, method = 'password', keyVariant = 'plain', passphrase, commands = [] } = {}) {
  const socket = new WebSocket(socketUrl, { origin });
  const events = [];
  let output = '';
  let fingerprint;
  let client;
  let nextCommand = 0;
  const sendNext = () => {
    if (nextCommand < commands.length) client.input(new TextEncoder().encode(commands[nextCommand++] + '\r'));
  };
  const decoder = new TextDecoder();
  client = new wasm.SshClient((kind, value) => {
    events.push(kind);
    if (kind === 'wire') {
      socket.send(value, () => client.acknowledge_wire());
    } else if (kind === 'hostkey') {
      fingerprint = value.fingerprint;
      client.trust(accept);
    } else if (kind === 'output') {
      output += decoder.decode(value, { stream: true });
      client.acknowledge_output();
      if (nextCommand === 0 && output.includes('$ ')) sendNext();
      else if (output.includes('PROOF_COMMAND_COMPLETE') && nextCommand === 1) sendNext();
    } else if (kind === 'connected') {
      client.resize(100, 30);
      client.rekey();
    } else if (kind === 'challenge') {
      assert(value.prompts.length <= 1 && value.prompts.every(prompt => !prompt.echo));
      client.answer(value.prompts.map(() => password));
    }
  });
  socket.on('message', bytes => client.receive(bytes));
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  let result;
  const timeout = setTimeout(() => { console.error('协议测试超时'); process.exit(1); }, 15000);
  const privateKey = keyVariant === 'encrypted' ? identity.encrypted.private : keyVariant === 'rsa' ? identity.rsa.private : identity.private_key;
  const login = { ...options, password, method, private_key: method === 'key' ? privateKey : '', passphrase: passphrase ?? (keyVariant === 'encrypted' ? identity.passphrase : '') };
  try { await client.run(login); result = 'success'; }
  catch (error) { result = String(error); }
  finally { clearTimeout(timeout); socket.close(); }
  assert(login.password === '');
  assert(login.private_key === '');
  assert(login.passphrase === '');
  return { result, output, events, fingerprint };
}
const refused = await scenario({ accept: false });
assert.notEqual(refused.result, 'success');
assert(!refused.events.includes('connected'));
console.log('通过：拒绝主机密钥时没有进入认证或终端。');
const wrong = await scenario({ password: 'wrong-fixture-password' });
assert.equal(wrong.result, 'authentication-failed');
assert(!wrong.events.includes('connected'));
console.log('通过：错误密码不进入终端。');
for (const method of ['password', 'key']) {
  const connected = await scenario({ method, commands: ["printf '\\n你好，Pageway\\nPROOF_COMMAND_COMPLETE\\n'; stty size", 'exit'] });
  assert.equal(connected.result, 'success');
  assert(connected.events.includes('connected'));
  assert(connected.events.filter(kind => kind === 'kex').length >= 2);
  assert(connected.output.includes('PROOF_COMMAND_COMPLETE'));
  assert(connected.output.includes('你好，Pageway'));
  assert(connected.output.includes('30 100'));
  assert.match(connected.fingerprint, /^SHA256:/);
  console.log(`通过：真实 OpenSSH ${method} 认证、PTY、输入输出、尺寸调整、重新协商、正常退出。`);
}
for (const keyVariant of ['encrypted', 'rsa']) {
  const result = await scenario({ method: 'key', keyVariant, commands: ["printf '\\nPROOF_COMMAND_COMPLETE\\n'", 'exit'] });
  assert.equal(result.result, 'success');
  console.log(`通过：真实 OpenSSH ${keyVariant} 私钥认证。`);
}
const invalidKey = await scenario({ method: 'key', keyVariant: 'encrypted', passphrase: 'wrong-passphrase' });
assert.equal(invalidKey.result, 'invalid-private-key-or-passphrase');
const large = await scenario({ method: 'key', commands: ["python3 -c \"print('X'*1048576); print('PROOF_COMMAND_COMPLETE')\"; stty size", 'exit'] });
assert.equal(large.result, 'success');
assert(large.output.length > 1048576);
console.log('通过：错误私钥口令拒绝、1 MiB 持续输出及正常退出。');
if (process.env.PAGEWAY_PROOF_INTERACTIVE === '1') {
  const interactive = await scenario({ method: 'interactive', commands: ["printf '\\nPROOF_COMMAND_COMPLETE\\n'", 'exit'] });
  assert.equal(interactive.result, 'success');
  assert(interactive.events.includes('challenge'));
  console.log('通过：真实 OpenSSH keyboard-interactive/PAM 认证及正常退出。');
}
console.log('该结果为 Node 运行 WASM 连接真实 Debian OpenSSH，不代替浏览器验收。');
process.exit(0);
