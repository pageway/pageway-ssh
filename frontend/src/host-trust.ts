import { sha256 } from '@noble/hashes/sha2.js';

export interface HostKey {
  algorithm: string;
  fingerprint: string;
  key: string;
}

type TrustStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type TrustResult = { state: 'first' | 'match' | 'changed' | 'corrupt'; previous?: HostKey };

export function isHostKey(value: unknown): value is HostKey {
  if (!value || typeof value !== 'object') return false;
  const key = value as Partial<HostKey>;
  return typeof key.algorithm === 'string' && key.algorithm.length <= 128
    && typeof key.fingerprint === 'string' && /^SHA256:[A-Za-z0-9+/]{43}$/.test(key.fingerprint)
    && key.fingerprint.length === 50
    && typeof key.key === 'string' && key.key.length <= 16384 && key.key.trim() === key.key
    && key.key.startsWith(key.algorithm + ' ')
    && /^[\w@.-]+ [A-Za-z0-9+/]+={0,2}$/.test(key.key);
}

export function hostKeyFingerprint(key: HostKey): string {
  const bytes = Uint8Array.from(atob(key.key.slice(key.algorithm.length + 1)), char => char.charCodeAt(0));
  let binary = '';
  for (const byte of sha256(bytes)) binary += String.fromCharCode(byte);
  return 'SHA256:' + btoa(binary).replace(/=+$/, '');
}

export function trustId(origin: string, host: string, port: number): string {
  return 'pageway.ssh.hostkey.' + encodeURIComponent(JSON.stringify([origin, host, port]));
}

export function inspectHostKey(storage: TrustStorage, id: string, key: HostKey): TrustResult {
  try {
    const saved = storage.getItem(id);
    if (saved === null) return { state: 'first' };
    const previous: unknown = JSON.parse(saved);
    if (!isHostKey(previous)) return { state: 'corrupt' };
    return { state: previous.key === key.key && previous.fingerprint === key.fingerprint ? 'match' : 'changed', previous };
  } catch {
    return { state: 'corrupt' };
  }
}

export function saveHostKey(storage: TrustStorage, id: string, key: HostKey): void {
  if (!isHostKey(key)) throw new Error('invalid-host-key');
  storage.setItem(id, JSON.stringify(key));
}
