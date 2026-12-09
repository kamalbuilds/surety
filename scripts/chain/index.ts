/**
 * Surety chain API for the agents lane. Import from here:
 *   import { openJob, deliver, approve, contest, release, refundUndelivered, decide, viewJob, viewJobs, viewReputation, viewConfig, wallet } from '../scripts/chain/index.ts';
 * Every write dry-runs first (a guard failure throws a readable error and costs no fee), is signed by its sender, co-signed and paid
 * by the sponsor account (Protocol 10 sponsored transaction) unless { sponsored: false }, polled to finalization, and returns
 * { hash, blockHash, explorer, events }. Hashes are 64-char lowercase hex strings.
 */
import { Escrow, wallet, txLink, bytesToHex, hexToBytes, sha256Hex, loadDeployments, connect, type Wallet, type Role, type DecodedEvent } from './lib.ts';

export { wallet, sha256Hex, loadDeployments, connect, txLink, Escrow, type Wallet, type Role, type DecodedEvent };

let _escrow: Escrow | undefined;
const escrow = () => (_escrow ??= new Escrow());

export type TxResult = { hash: string; blockHash: string; explorer: string; sponsored: boolean; events: DecodedEvent[] };
export type WriteOpts = { sponsored?: boolean };

const STATUS = ['Open', 'Delivered', 'Contested', 'Approved', 'Released', 'RefundedUndelivered', 'DecidedRelease', 'DecidedRefund'] as const;
export type JobStatus = (typeof STATUS)[number];

export type Job = {
  job_id: number;
  buyer_agent_id: number; seller_agent_id: number; buyer: string; seller: string;
  amount_micro: string; spec_hash: string; opened_at_ms: number; deliver_by_ms: number; status: JobStatus;
  delivery_hash: string | null; delivered_at_ms: number | null; evidence_hash: string | null; ruling_hash: string | null; settled_at_ms: number | null;
};
export type Reputation = { completed: number; contested: number; disputes_lost: number; disputes_won: number; undelivered: number };

const opt = <T>(v: any, f: (x: any) => T): T | null => (v && 'Some' in v ? f(v.Some[0]) : null);
const ms = (iso: string) => Date.parse(iso);
const toHash = (a: (number | bigint)[]) => bytesToHex(a.map(Number));
const statusName = (s: any): JobStatus => Object.keys(s)[0] as JobStatus;

function normJob(id: number | bigint | string, j: any): Job {
  return {
    job_id: Number(id), buyer_agent_id: Number(j.buyer_agent_id), seller_agent_id: Number(j.seller_agent_id), buyer: j.buyer, seller: j.seller,
    amount_micro: String(j.amount), spec_hash: toHash(j.spec_hash), opened_at_ms: ms(j.opened_at), deliver_by_ms: ms(j.deliver_by), status: statusName(j.status),
    delivery_hash: opt(j.delivery_hash, toHash), delivered_at_ms: opt(j.delivered_at, ms), evidence_hash: opt(j.evidence_hash, toHash),
    ruling_hash: opt(j.ruling_hash, toHash), settled_at_ms: opt(j.settled_at, ms),
  };
}

async function write(entry: string, param: unknown, from: Wallet, opts: WriteOpts & { amountMicro?: bigint } = {}): Promise<TxResult> {
  const sponsor = opts.sponsored === false ? undefined : wallet('sponsor');
  const r = await escrow().call(entry, param, from, { sponsor, amountMicro: opts.amountMicro });
  return { hash: r.hash, blockHash: r.blockHash, explorer: txLink(r.hash), sponsored: r.sponsored, events: r.events };
}

/** Buyer locks `amountMicro` for a job. Returns the new job id read from the JobOpened event. */
export async function openJob(p: { buyerAgentId: number; sellerAgentId: number; seller: string; specHash: string; deliverByMs: number; amountMicro: bigint }, opts: WriteOpts = {}): Promise<TxResult & { jobId: number }> {
  const r = await write('open_job', {
    buyer_agent_id: p.buyerAgentId, seller_agent_id: p.sellerAgentId, seller: p.seller, spec_hash: hexToBytes(p.specHash), deliver_by: new Date(p.deliverByMs).toISOString(),
  }, wallet('buyer'), { ...opts, amountMicro: p.amountMicro });
  const e = r.events.find((x) => x.type === 'JobOpened');
  if (!e) throw new Error(`open_job ${r.hash} finalized without a JobOpened event`);
  return { ...r, jobId: Number(e.job_id) };
}
export const deliver = (jobId: number, deliveryHash: string, opts: WriteOpts = {}) => write('deliver', { job_id: jobId, delivery_hash: hexToBytes(deliveryHash) }, wallet('seller'), opts);
export const approve = (jobId: number, opts: WriteOpts = {}) => write('approve', jobId, wallet('buyer'), opts);
export const contest = (jobId: number, evidenceHash: string, opts: WriteOpts = {}) => write('contest', { job_id: jobId, evidence_hash: hexToBytes(evidenceHash) }, wallet('buyer'), opts);
/** Anyone may release after the contest window; defaults to the sponsor account as caller. */
export const release = (jobId: number, opts: WriteOpts & { as?: Role } = {}) => write('release', jobId, wallet(opts.as ?? 'sponsor'), opts);
export const refundUndelivered = (jobId: number, opts: WriteOpts = {}) => write('refund_undelivered', jobId, wallet('buyer'), opts);
export const decide = (jobId: number, outcome: 'Release' | 'Refund', rulingHash: string, opts: WriteOpts = {}) =>
  write('decide', { job_id: jobId, outcome: { [outcome]: [] }, ruling_hash: hexToBytes(rulingHash) }, wallet('arbiter'), opts);

export async function viewJob(jobId: number): Promise<Job | null> {
  const r = await escrow().view('view_job', jobId);
  return 'Some' in r ? normJob(jobId, r.Some[0]) : null;
}
export async function viewJobs(): Promise<Job[]> {
  const r: any[] = await escrow().view('view_jobs');
  return r.map((e) => normJob(e.job_id, e.job)).sort((a, b) => a.job_id - b.job_id);
}
export async function viewReputation(agentId: number): Promise<Reputation> {
  const r = await escrow().view('view_reputation', agentId);
  return { completed: Number(r.completed), contested: Number(r.contested), disputes_lost: Number(r.disputes_lost), disputes_won: Number(r.disputes_won), undelivered: Number(r.undelivered) };
}
export async function viewConfig() {
  const r = await escrow().view('view_config');
  return { registry: { index: Number(r.registry.index), subindex: Number(r.registry.subindex) }, arbiter: r.arbiter as string, contest_window_ms: Number(r.contest_window_ms) };
}
/** Balance in microCCD of any account (for post-condition checks). */
export async function balanceMicro(addr: string): Promise<bigint> {
  const sdk = await import('@concordium/web-sdk');
  const i = await escrow().grpc.getAccountInfo(sdk.AccountAddress.fromBase58(addr));
  return i.accountAmount.microCcdAmount;
}
