// Typed against server/src (index.ts, escrow.ts, store.ts, verify.ts, agents.ts).
export const API = (import.meta.env.VITE_API as string | undefined) ?? '';
export const EXPLORER = 'https://ccdexplorer.io/testnet';

export class ApiError extends Error {
  constructor(public url: string, public status: number, public body: string) {
    super(status ? `${status} from ${url}` : `cannot reach ${url}`);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const url = API + path;
  let res: Response;
  try { res = await fetch(url, { ...init, headers: { 'content-type': 'application/json' } }); }
  catch (e) { throw new ApiError(url, 0, String(e)); }
  const text = await res.text();
  let msg = text.slice(0, 600);
  try { const j = JSON.parse(text); if (!res.ok) msg = j.error ?? msg; else return j as T; } catch { if (res.ok) throw new ApiError(url, res.status, 'non-JSON body: ' + msg); }
  throw new ApiError(url, res.status, msg);
}
export const get = <T,>(p: string) => call<T>(p);
export const post = <T,>(p: string, body: unknown) => call<T>(p, { method: 'POST', body: JSON.stringify(body) });

export type JobStatus = 'Open' | 'Delivered' | 'Contested' | 'Approved' | 'Released' | 'RefundedUndelivered' | 'DecidedRelease' | 'DecidedRefund';
export interface Job {
  job_id: number; buyer_agent_id: number; seller_agent_id: number; buyer: string; seller: string; amount_micro_ccd: string;
  spec_hash: string; opened_at: string; deliver_by: string; status: JobStatus; delivery_hash: string | null; delivered_at: string | null;
  evidence_hash: string | null; ruling_hash: string | null; settled_at: string | null; scenario?: string | null;
}
export interface Reputation { completed: number; contested: number; disputes_lost: number; disputes_won: number; undelivered: number }
export interface Check { id: string; ok: boolean; expected: unknown; actual: unknown; note: string }
export interface Report { ok: boolean; checks: Check[]; spec_hash: string; brief_hash: string; delivery_hash_onchain: string | null }
export interface TimelineEntry { step: string; actor: string; tx: string | null; url: string | null; block: string | null; at: string; detail?: unknown }
export interface JobDetail {
  job: Job; chain_url: string; spec: unknown; spec_hash: string; brief: unknown; brief_hash: string | null;
  verification: Report | null; evidence_hash: string | null; ruling: { outcome: string; note: string; mode: string; decided_at: string } | null;
  timeline: TimelineEntry[]; seller_reputation: Reputation;
}
export interface Health { ok: boolean; network: string; block_height: number; deployed: boolean; contract: { index: number | string; subindex: number | string } | null; contract_url: string | null }
export interface RunStep { at: string; label: string; detail?: unknown }
export interface Run { run_id: string; scenario: string; status: 'running' | 'done' | 'failed'; steps: RunStep[]; job_id: number | null; error: string | null }

export type Phase = 'open' | 'delivered' | 'contested' | 'released' | 'refunded';
export const phaseOf = (s: JobStatus): Phase =>
  s === 'Open' ? 'open' : s === 'Delivered' ? 'delivered' : s === 'Contested' ? 'contested'
  : s === 'DecidedRefund' || s === 'RefundedUndelivered' ? 'refunded' : 'released';

export const ccd = (micro: string) => (Number(micro) / 1e6).toLocaleString(undefined, { maximumFractionDigits: 6 });
export const short = (s: string, a = 10, b = 8) => (s.length > a + b + 1 ? `${s.slice(0, a)}…${s.slice(-b)}` : s);
export const fmt = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
