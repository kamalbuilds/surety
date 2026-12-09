import { viewEscrow, plain } from './chain.ts';

export type JobStatus = 'Open' | 'Delivered' | 'Contested' | 'Approved' | 'Released' | 'RefundedUndelivered' | 'DecidedRelease' | 'DecidedRefund';
export type Job = {
  job_id: number; buyer_agent_id: number; seller_agent_id: number; buyer: string; seller: string; amount_micro_ccd: string;
  spec_hash: string; opened_at: string; deliver_by: string; status: JobStatus; delivery_hash: string | null; delivered_at: string | null;
  evidence_hash: string | null; ruling_hash: string | null; settled_at: string | null;
};
export type Reputation = { completed: number; contested: number; disputes_lost: number; disputes_won: number; undelivered: number };

const some = <T>(v: any): T | null => (v && typeof v === 'object' && 'Some' in v ? v.Some[0] : null);
const hex = (a: any) => { const x = some<number[]>(a); return x ? Buffer.from(x.map(Number)).toString('hex') : null; };
const ts = (a: any) => some<string>(a);

export function normalizeJob(job_id: number, j: any): Job {
  return {
    job_id, buyer_agent_id: Number(j.buyer_agent_id), seller_agent_id: Number(j.seller_agent_id), buyer: j.buyer, seller: j.seller,
    amount_micro_ccd: String(j.amount), spec_hash: Buffer.from(j.spec_hash.map(Number)).toString('hex'), opened_at: j.opened_at, deliver_by: j.deliver_by,
    status: Object.keys(j.status)[0] as JobStatus, delivery_hash: hex(j.delivery_hash), delivered_at: ts(j.delivered_at),
    evidence_hash: hex(j.evidence_hash), ruling_hash: hex(j.ruling_hash), settled_at: ts(j.settled_at),
  };
}

export async function getJob(id: number): Promise<Job | null> {
  const raw = await viewEscrow('view_job', id);
  const j = some<any>(raw);
  return j ? normalizeJob(id, j) : null;
}

export async function listJobs(): Promise<Job[]> {
  const raw: any[] = await viewEscrow('view_jobs');
  return raw.map((e) => normalizeJob(Number(e.job_id), e.job)).sort((a, b) => b.job_id - a.job_id);
}

export async function getReputation(agentId: number): Promise<Reputation> {
  const r: any = await viewEscrow('view_reputation', agentId);
  return { completed: Number(r.completed), contested: Number(r.contested), disputes_lost: Number(r.disputes_lost), disputes_won: Number(r.disputes_won), undelivered: Number(r.undelivered) };
}

export async function getConfig() {
  const c: any = await viewEscrow('view_config');
  return { registry: plain(c.registry) as { index: string; subindex: string }, arbiter: c.arbiter as string, contest_window_ms: Number(c.contest_window_ms) };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Polls the contract (never a cache) until the job satisfies `done`, or throws on timeout. */
export async function waitForJob(id: number, done: (j: Job) => boolean, timeoutMs = 120_000, everyMs = 4000): Promise<Job> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const j = await getJob(id);
    if (j && done(j)) return j;
    if (Date.now() > end) throw new Error(`job ${id} did not reach the expected state in ${timeoutMs}ms (now ${j?.status ?? 'missing'})`);
    await sleep(everyMs);
  }
}
