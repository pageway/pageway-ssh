import init, { SshClient } from '/pkg/pageway_ssh_web.js';
let client;
let socket;
let timer;
let rekeyTimer;
let rekeyInterval;
let ended = false;
const fail = error => {
  if (ended) return;
  ended = true;
  clearTimeout(timer);
  clearTimeout(rekeyTimer);
  clearInterval(rekeyInterval);
  socket?.close();
  postMessage({ kind: 'error', value: String(error) });
  self.close();
};
const deadline = () => { clearTimeout(timer); timer = setTimeout(() => fail('connection-timeout'), 30000); };
const rekey = () => {
  if (rekeyTimer) return;
  rekeyTimer = setTimeout(() => fail('rekey-timeout'), 30000);
  try { client.rekey(); } catch (error) { fail(error); }
};
const acknowledgeWire = () => {
  if (ended) return;
  if (socket.readyState !== WebSocket.OPEN) { fail('transport-closed'); return; }
  if (socket.bufferedAmount > 262144) { setTimeout(acknowledgeWire, 5); return; }
  try { client.acknowledge_wire(); } catch (error) { fail(error); }
};
async function start(options) {
  try {
    deadline();
    await init();
    client = new SshClient((kind, value) => {
      if (kind === 'wire') {
        try { socket.send(value); acknowledgeWire(); } catch (error) { fail(error); }
      } else {
        if (kind === 'hostkey' || kind === 'challenge' || kind === 'connected') clearTimeout(timer);
        if (kind === 'kex') { clearTimeout(rekeyTimer); rekeyTimer = undefined; }
        if (kind === 'connected') rekeyInterval = setInterval(rekey, 3600000);
        postMessage({ kind, value }, kind === 'output' ? [value.buffer] : []);
      }
    });
    const socketUrl = new URL('/ssh', self.location.href);
    socketUrl.protocol = socketUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    socket = new WebSocket(socketUrl);
    socket.binaryType = 'arraybuffer';
    socket.onerror = () => fail('transport-error');
    socket.onclose = () => fail('transport-closed');
    socket.onmessage = event => {
      try { if (!(event.data instanceof ArrayBuffer)) throw new Error('binary-frame-required'); client.receive(new Uint8Array(event.data)); }
      catch (error) { fail(error); }
    };
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.addEventListener('error', reject, { once: true });
    });
    await client.run(options);
    if (!ended) {
      ended = true;
      clearTimeout(timer);
      clearTimeout(rekeyTimer);
      clearInterval(rekeyInterval);
      socket.close();
      postMessage({ kind: 'closed', value: null });
      self.close();
    }
  } catch (error) { fail(error); }
}
self.onmessage = ({ data }) => {
  try {
    switch (data.kind) {
      case 'start': start(data.value); break;
      case 'trust': deadline(); client.trust(data.value); break;
      case 'answer': deadline(); client.answer(data.value); break;
      case 'ack': client.acknowledge_output(); break;
      case 'input': client.input(data.value); break;
      case 'resize': client.resize(data.value.cols, data.value.rows); break;
      case 'rekey': rekey(); break;
      case 'disconnect':
        ended = true;
        clearTimeout(timer);
        clearTimeout(rekeyTimer);
        clearInterval(rekeyInterval);
        socket?.close();
        postMessage({ kind: 'closed', value: null });
        self.close();
        break;
    }
  } catch (error) { fail(error); }
};
