import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';

import { fileURLToPath } from 'node:url';
import { StringDecoder } from 'node:string_decoder';
import ssh2 from 'ssh2';
const { Server } = ssh2;
import { WebSocketServer, WebSocket } from 'ws';

const root = path.dirname(fileURLToPath(import.meta.url));
const hostKey = ssh2.utils.generateKeyPairSync('ed25519').private;
const metrics = { connections: 0, authentication: 0, pty: [], resize: [], rekey: 0 };
const ssh = new Server({ hostKeys: [hostKey] }, client => {
  metrics.connections++;
  client.on('error', () => {});
  client.on('authentication', context => {
    metrics.authentication++;
    if (context.username === 'proof' && context.method === 'password' && context.password === 'proof-only') {
      context.accept();
    } else {
      context.reject(['password', 'keyboard-interactive']);
    }
  });
  client.on('rekey', () => metrics.rekey++);
  client.on('ready', () => client.on('session', accept => {
    const session = accept();
    session.on('pty', (acceptPty, _reject, info) => {
      metrics.pty.push({ cols: info.cols, rows: info.rows, term: info.term });
      acceptPty?.();
    });
    session.on('window-change', (acceptResize, _reject, info) => {
      metrics.resize.push({ cols: info.cols, rows: info.rows });
      acceptResize?.();
    });
    session.on('shell', acceptShell => {
      const stream = acceptShell();
      stream.write('\x1b[32mPageway SSH isolated protocol fixture\x1b[0m\r\nproof> ');
      let line = '';
      stream.on('data', bytes => {
        for (const char of bytes.toString('utf8')) {
          if (char === '\r' || char === '\n') {
            if (line === 'exit') { stream.exit(0); stream.end(); return; }
            if (line === 'drop') { client.end(); return; }
            if (line === 'large') { stream.write('output\r\n'.repeat(32768)); }
            else { stream.write(`\r\nreceived: ${line}\r\nproof> `); }
            line = '';
          } else if (char === '\x03') {
            line = '';
            stream.write('^C\r\nproof> ');
          } else { line += char; stream.write(char); }
        }
      });
    });
  }));
});
await new Promise(resolve => ssh.listen(22273, '127.0.0.1', resolve));
const httpServer = http.createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://127.0.0.1:5173').pathname;
  if (pathname === '/metrics') {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(metrics));
    return;
  }
  const base = pathname.startsWith('/pkg/')
    ? path.resolve(root, '../../crates/browser-ssh/pkg') : root;
  const relative = pathname.startsWith('/pkg/') ? pathname.slice(5) : pathname === '/' ? 'index.html' : pathname.slice(1);
  const filename = path.resolve(base, relative);
  if (!filename.startsWith(base + path.sep)) { response.writeHead(403).end(); return; }
  try {
    const data = await fs.readFile(filename);
    response.setHeader('Content-Type', filename.endsWith('.wasm') ? 'application/wasm' : filename.endsWith('.js') || filename.endsWith('.mjs') ? 'text/javascript' : 'text/html; charset=utf-8');
    response.end(data);
  } catch { response.writeHead(404).end(); }
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 65536 });
httpServer.on('upgrade', (request, socket, head) => {
  if (request.url !== '/ssh' || request.headers.origin !== 'http://127.0.0.1:5173') {
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    return;
  }
  wss.handleUpgrade(request, socket, head, ws => {
    const tcp = net.connect(22273, '127.0.0.1');
    tcp.on('error', () => ws.close());
    tcp.on('close', () => ws.close());
    ws.on('error', () => tcp.destroy());
    ws.on('close', () => tcp.destroy());
    ws.on('message', (data, binary) => {
      if (!binary || !tcp.write(data)) {
        if (!binary) ws.close(1003);
        else ws.pause();
      }
    });
    tcp.on('drain', () => ws.resume());
    tcp.on('data', data => {
      if (ws.readyState !== WebSocket.OPEN) return;
      tcp.pause();
      ws.send(data, () => tcp.resume());
    });
  });
});
await new Promise(resolve => httpServer.listen(5173, '127.0.0.1', resolve));
console.log('隔离协议验证服务：http://127.0.0.1:5173；不是系统 OpenSSH。');
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  for (const client of wss.clients) client.terminate();
  wss.close();
  httpServer.close();
  ssh.close();
});
