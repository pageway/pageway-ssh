let worker;
let decoder = new TextDecoder();
const byId = id => document.getElementById(id);
const log = text => byId('events').textContent += text + '\n';
byId('connect').onclick = async () => {
  const keyFile = byId('key-file').files[0];
  const privateKey = keyFile ? await keyFile.text() : '';
  worker?.terminate();
  decoder = new TextDecoder();
  byId('terminal').textContent = '';
  byId('events').textContent = '';
  byId('trust').hidden = true;
  byId('status').textContent = '连接中';
  worker = new Worker('/worker.js', { type: 'module' });
  worker.onmessage = ({ data: { kind, value } }) => {
    if (kind === 'output') {
      byId('terminal').textContent += decoder.decode(value, { stream: true });
      worker.postMessage({ kind: 'ack' });
    } else if (kind === 'hostkey') {
      byId('fingerprint').textContent = value.algorithm + ' ' + value.fingerprint;
      byId('trust').hidden = false;
      log('主机验证');
    } else {
      log(kind + (typeof value === 'string' || typeof value === 'number' ? ': ' + value : ''));
      if (kind === 'connected') byId('status').textContent = '已连接';
      if (kind === 'error' || kind === 'closed') { byId('status').textContent = kind === 'error' ? '连接失败：' + value : '会话结束'; byId('trust').hidden = true; byId('key-file').value = ''; worker.terminate(); }
    }
  };
  worker.postMessage({ kind: 'start', value: { username: byId('username').value, password: byId('password').value, private_key: privateKey, method: privateKey ? 'key' : 'password', cols: 80, rows: 24 } });
  byId('password').value = '';
};
for (const id of ['accept', 'reject']) byId(id).onclick = () => {
  byId('trust').hidden = true;
  worker.postMessage({ kind: 'trust', value: id === 'accept' });
};
byId('send').onclick = () => worker.postMessage({ kind: 'input', value: new TextEncoder().encode(byId('command').value + '\r') });
byId('resize').onclick = () => worker.postMessage({ kind: 'resize', value: { cols: 100, rows: 30 } });
byId('rekey').onclick = () => worker.postMessage({ kind: 'rekey' });
byId('disconnect').onclick = () => { worker?.terminate(); byId('trust').hidden = true; byId('key-file').value = ''; byId('status').textContent = '会话结束'; };
