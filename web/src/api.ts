// Typed against SPEC.md read API. Field names are read through pick() so the
// server may use snake_case or camelCase; absent fields render as absent, never invented.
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
  try {
    res = await fetch(url, { ...init, headers: { 'content-type': 'application/json', ...init?.headers } });
  } catch (e) {
    throw new ApiError(url, 0, String(e));
  }
  const text = await res.text();
  if (!res.ok) throw new ApiError(url, res.status, text.slice(0, 600));
  try { return JSON.parse(text) as T; } catch { throw new ApiError(url, res.status, 'non-JSON body: ' + text.slice(0, 300)); }
}

export const get = <T,>(p: string) => call<T>(p);
export const post = <T,>(p: string, body: unknown) => call<T>(p, { method: 'POST', body: JSON.stringify(body) });

export type Obj = Record<string, any>;
export function pick(o: Obj | undefined, ...keys: string[]): any {
  if (!o) return undefined;
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
}

export type Phase = 'open' | 'delivered' | 'contested' | 'released' | 'refunded' | 'unknown';
export function phaseOf(job: Obj): Phase {
  const s = String(pick(job, 'state', 'status', 'phase') ?? '').toLowerCase();
  if (/refund/.test(s)) return 'refunded';
  if (/releas|approv|settled|complete/.test(s)) return 'released';
  if (/contest|dispute/.test(s)) return 'contested';
  if (/deliver/.test(s)) return 'delivered';
  if (/open|fund|lock|escrow|created/.test(s)) return 'open';
  return 'unknown';
}

export const jobId = (j: Obj): string => String(pick(j, 'id', 'job_id', 'jobId') ?? '');
export const sellerAgent = (j: Obj) => pick(j, 'seller_agent_id', 'sellerAgentId', 'seller_agent');
export const buyerAgent = (j: Obj) => pick(j, 'buyer_agent_id', 'buyerAgentId', 'buyer_agent');

export function ccd(j: Obj): string | undefined {
  const micro = pick(j, 'amount_micro_ccd', 'amountMicroCcd', 'micro_ccd', 'amount_ccd_micro');
  if (micro !== undefined) return (Number(micro) / 1e6).toLocaleString(undefined, { maximumFractionDigits: 6 });
  const v = pick(j, 'amount_ccd', 'amountCcd', 'amount', 'price', 'escrow');
  if (v === undefined) return undefined;
  if (typeof v === 'object') return ccd(v);
  return String(v);
}

export interface Step { event: string; tx?: string; url?: string; at?: string; detail?: string }
export function stepsOf(j: Obj): Step[] {
  const raw = pick(j, 'timeline', 'events', 'steps') as Obj[] | undefined;
  if (!Array.isArray(raw)) return [];
  return raw.map((e) => {
    const tx = pick(e, 'tx', 'tx_hash', 'txHash', 'transaction', 'hash');
    return {
      event: String(pick(e, 'event', 'type', 'name', 'label', 'step') ?? '?'),
      tx,
      url: pick(e, 'url', 'explorer', 'explorer_url', 'explorerUrl', 'link') ?? (tx ? `${EXPLORER}/transaction/${tx}` : undefined),
      at: pick(e, 'at', 'time', 'timestamp', 'block_time'),
      detail: pick(e, 'detail', 'note', 'message'),
    };
  });
}

export interface Check { name: string; ok: boolean; expected?: unknown; actual?: unknown }
export function checksOf(j: Obj): { checks: Check[]; ok?: boolean; hash?: string } | undefined {
  const v = pick(j, 'verification', 'verification_report', 'verificationReport', 'report') as Obj | undefined;
  if (!v) return undefined;
  const raw = pick(v, 'checks', 'results', 'items');
  const checks: Check[] = Array.isArray(raw)
    ? raw.map((c: Obj) => ({
        name: String(pick(c, 'name', 'check', 'field', 'id') ?? '?'),
        ok: Boolean(pick(c, 'ok', 'pass', 'passed', 'success')),
        expected: pick(c, 'expected', 'want', 'spec'),
        actual: pick(c, 'actual', 'got', 'found', 'brief'),
      }))
    : [];
  return { checks, ok: pick(v, 'ok', 'passed', 'pass', 'valid'), hash: pick(v, 'hash', 'report_hash', 'evidence_hash') };
}

export const short = (s: string, a = 8, b = 6) => (s.length > a + b + 1 ? `${s.slice(0, a)}…${s.slice(-b)}` : s);
export const fmt = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
