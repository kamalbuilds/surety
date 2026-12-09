// Mirrors server/src/canon.ts: keys sorted recursively, no whitespace, undefined dropped.
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return '{' + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canonical(o[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}
export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export const hashOf = (v: unknown) => sha256Hex(canonical(v));

import type { ChainRead } from './chain';

export interface HashRow { label: string; what: string; computed: string; claimed: string | null; source: string; match: boolean; relayed?: string | null }
export interface Rerun { rows: HashRow[]; chain: ChainRead }
export async function rerun(d: { spec: unknown; brief: unknown; verification: { brief_hash: string; spec_hash: string } | null; job: { job_id: number; spec_hash: string; delivery_hash: string | null; evidence_hash: string | null } }): Promise<Rerun> {
  const chain = await (await import('./chain')).readJobFromNode(d.job.job_id);
  const onchain = chain.job;
  const rows: HashRow[] = [];
  const add = (label: string, what: string, computed: string, claimed: string | null, source: string, relayed?: string | null) =>
    rows.push({ label, what, computed, claimed, source, relayed, match: claimed !== null && claimed === computed });
  if (d.spec) add('spec_hash', 'sha256 of the canonical spec', await hashOf(d.spec), onchain.spec_hash, 'job.spec_hash read from the node', d.job.spec_hash);
  if (d.brief) add('delivery_hash', 'sha256 of the canonical delivered brief', await hashOf(d.brief), onchain.delivery_hash, 'job.delivery_hash read from the node', d.job.delivery_hash);
  if (d.verification) {
    add('evidence_hash', 'sha256 of the canonical verification report', await hashOf(d.verification), onchain.evidence_hash, 'job.evidence_hash read from the node', d.job.evidence_hash);
    if (d.brief) add('report.brief_hash', 'the brief the report judged is the brief anchored', await hashOf(d.brief), d.verification.brief_hash, 'brief_hash inside the signed report');
    if (d.spec) add('report.spec_hash', 'the spec the report judged is the spec funded', await hashOf(d.spec), d.verification.spec_hash, 'spec_hash inside the signed report');
  }
  return { rows, chain };
}
