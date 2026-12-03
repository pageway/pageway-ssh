/// <reference lib="webworker" />
import init, { SshClient } from '../../crates/browser-ssh/pkg/pageway_ssh_web.js';

const scope = self as unknown as DedicatedWorkerGlobalScope;
let client: SshClient | undefined;
let socket: WebSocket | undefined;
let credentials: Record<string, unknown> | undefined;
let trustedHostKey = '';
let pendingHostKey = '';
let timer: ReturnType<typeof setTimeout> | undefined;
let rekeyTimer: ReturnType<typeof setTimeout> | undefined;
let rekeyInterval: ReturnType<typeof setInterval> | undefined;
let wireTimer: ReturnType<typeof setTimeout> | undefined;
let attempt = 0;
let disposed = false;
let started = false;

function clearTransport(): void {
  clearTimeout(timer);
  clearTimeout(rekeyTimer);
  clearTimeout(wireTimer);
  clearInterval(rekeyInterval);
  rekeyInterval = undefined;
  pendingHostKey = '';
  const previousClient = client;
  const previous = socket;
  socket = undefined;
  client = undefined;
  try { previousClient?.disconnect(); } catch {}
  if (previous) {
    previous.onclose = previous.onerror = previous.onmessage = null;
    previous.close();
  }
}

function end(kind: 'error' | 'closed', value: unknown): void {
  if (disposed) return;
  ++attempt;
  clearTransport();
  scope.postMessage({ kind, value });
}

function deadline(): void {
  clearTimeout(timer);
  timer = setTimeout(() => end('error', 'connection-timeout'), 30000);
}

function rekey(): void {
  if (disposed || !client || rekeyTimer) return;
  rekeyTimer = setTimeout(() => end('error', 'rekey-timeout'), 30000);
  try { client.rekey(); } catch { end('error', 'protocol-error'); }
}

function acknowledgeWire(): void {
  if (disposed) return;
  if (socket?.readyState !== WebSocket.OPEN) { end('error', 'transport-closed'); return; }
  if (socket.bufferedAmount > 262144) { wireTimer = setTimeout(acknowledgeWire, 5); return; }
  try { client?.acknowledge_wire(); } catch { end('error', 'protocol-error'); }
}

async function connect(): Promise<void> {
  if (!credentials) { scope.postMessage({ kind: 'auth-expired', value: null }); return; }
  const current = ++attempt;
  clearTransport();
  try {
    deadline();
    await init();
    if (disposed || current !== attempt || !credentials) return;
    const activeClient = new SshClient((kind: string, value: unknown) => {
      if (disposed || current !== attempt) return;
      if (kind === 'wire') {
        try { socket!.send(value as Uint8Array<ArrayBuffer>); acknowledgeWire(); }
        catch { end('error', 'transport-error'); }
        return;
      }
      if (kind === 'hostkey') {
        clearTimeout(timer);
        const key = (value as { key?: unknown }).key;
        if (typeof key === 'string' && key === trustedHostKey) {
          deadline();
          activeClient.trust(true);
          return;
        }
        pendingHostKey = typeof key === 'string' ? key : '';
        scope.postMessage({ kind, value });
        return;
      }
      if (['challenge', 'connected', 'closed'].includes(kind)) clearTimeout(timer);
      if (kind === 'kex') { clearTimeout(rekeyTimer); rekeyTimer = undefined; }
      if (kind === 'connected') {
        clearInterval(rekeyInterval);
        rekeyInterval = setInterval(rekey, 3600000);
      }
      if (kind === 'closed') {
        clearTimeout(rekeyTimer);
        clearInterval(rekeyInterval);
        rekeyTimer = rekeyInterval = undefined;
      }
      scope.postMessage({ kind, value }, kind === 'output' ? [(value as Uint8Array).buffer as ArrayBuffer] : []);
    });
    client = activeClient;
    const url = new URL('/ssh', scope.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const activeSocket = new WebSocket(url);
    socket = activeSocket;
    activeSocket.binaryType = 'arraybuffer';
    activeSocket.onerror = () => { if (current === attempt) end('error', 'transport-error'); };
    activeSocket.onclose = () => { if (current === attempt) end('error', 'transport-closed'); };
    activeSocket.onmessage = event => {
      if (current !== attempt) return;
      try {
        if (!(event.data instanceof ArrayBuffer)) throw new Error('binary-frame-required');
        activeClient.receive(new Uint8Array(event.data));
      } catch { end('error', 'protocol-error'); }
    };
    await new Promise<void>((resolve, reject) => {
      activeSocket.onopen = () => resolve();
      activeSocket.addEventListener('error', () => reject(new Error('transport-error')), { once: true });
      activeSocket.addEventListener('close', () => reject(new Error('transport-closed')), { once: true });
    });
    if (disposed || current !== attempt || !credentials) return;
    await activeClient.run({ ...credentials });
    if (current === attempt) end('error', 'transport-closed');
  } catch (error) {
    if (current === attempt) end('error', error instanceof Error ? error.message : String(error));
  }
}

function clearCredentials(): void {
  if (credentials) for (const key of ['password', 'private_key', 'passphrase']) credentials[key] = '';
  credentials = undefined;
  trustedHostKey = pendingHostKey = '';
}

scope.onmessage = ({ data }) => {
  if (disposed) return;
  try {
    switch (data.kind) {
      case 'start': {
        if (started) throw new Error('already-started');
        started = true;
        credentials = { ...data.value };
        for (const key of ['password', 'private_key', 'passphrase']) data.value[key] = '';
        void connect();
        break;
      }
      case 'reconnect': {
        if (!credentials) { scope.postMessage({ kind: 'auth-expired', value: null }); break; }
        if (credentials.method === 'interactive') {
          scope.postMessage({ kind: 'auth-expired', value: null });
        } else {
          void connect();
        }
        break;
      }
      case 'trust':
        deadline();
        if (data.value && pendingHostKey) trustedHostKey = pendingHostKey;
        pendingHostKey = '';
        client?.trust(data.value);
        break;
      case 'answer': deadline(); client?.answer(data.value); break;
      case 'ack': client?.acknowledge_output(); break;
      case 'input': client?.input(data.value); break;
      case 'resize': client?.resize(data.value.cols, data.value.rows); break;
      case 'rekey': rekey(); break;
      case 'disconnect':
        disposed = true;
        ++attempt;
        clearTransport();
        clearCredentials();
        scope.close();
        break;
    }
  } catch { end('error', 'protocol-error'); }
};
