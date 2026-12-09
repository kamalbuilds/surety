import { createHash } from 'node:crypto';

/** Canonical JSON: keys sorted recursively, no whitespace. Hash input for specs, briefs, reports. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return '{' + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canonical(o[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}
export const sha256Hex = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');
export const hashOf = (v: unknown) => sha256Hex(canonical(v));
export const hexToBytes = (h: string) => Array.from(Buffer.from(h, 'hex'));
