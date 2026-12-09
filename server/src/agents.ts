import { randomUUID } from 'node:crypto';
import { PORT, roleAddress, loadDeployments } from './env.ts';
import { requireDeployments, requireAgents, signSponsoredUpdate, readRegistryAgent, grpc, txUrl, type Settled } from './chain.ts';
import { makeBrief, currentHeight, specHash, DEFAULT_REQUIRED, type Spec, type Brief } from './brief.ts';
import { verifyBrief, reportHash, type Report, type Observed } from './verify.ts';
import { hashOf, hexToBytes } from './canon.ts';
import { getJob, listJobs, waitForJob, getConfig, getReputation, type Job } from './escrow.ts';
import { quotes, briefs, jobs, type JobMeta, type TimelineEntry, type Quote } from './store.ts';
import { buildBuyerClient, fetchWithPayment, QUOTE_ASSET, QUOTE_FEE } from './x402.ts';
import * as sdk from '@concordium/web-sdk';

/** Public origin, shown in terms and links. */
export const BASE = () => process.env.SURETY_PUBLIC_URL ?? process.env.RENDER_EXTERNAL_URL ?? `http://127.0.0.1:${PORT}`;
/** The agents call this process directly, never through the public proxy. */
const LOCAL = () => `http://127.0.0.1:${PORT}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DELIVER_WINDOW_MS = 20 * 60_000;

export type Fault = 'wrong_subject' | 'stale' | null;
/** Scenario injection: which spec_hash the seller agent should deliver badly. Honest by default. */
export const sellerFaults = new Map<string, Fault>();

export function record(jobId: number, e: Omit<TimelineEntry, 'at'> & { at?: string }) {
  jobs.upsert(jobId, () => { throw new Error(`no meta for job ${jobId}`); }, (j) => { j.timeline.push({ at: new Date().toISOString(), ...e }); });
}
export const entryFrom = (step: string, actor: string, s: Settled, detail?: unknown) => ({ step, actor, tx: s.hash, url: s.url, block: s.block, detail });

/** Every agent transaction goes to the sponsor service: the agent signs, the sponsor pays the fee. */
export async function submitViaSponsor(signed: { json: unknown }): Promise<Settled> {
  const r = await fetch(`${LOCAL()}/api/sponsor`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ signed: signed.json }) });
  const body: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`sponsor refused (${r.status}): ${body.error ?? 'unknown'}`);
  return body as Settled;
}

// ---------------------------------------------------------------- seller agent

export async function sellerCard() {
  const { d, seller: agentId } = requireAgents();
  const block = await grpc.getBlockInfo();
  const reg = await readRegistryAgent(agentId, block.blockHash);
  const cfg = await getConfig();
  return {
    agent_id: agentId, account: roleAddress('seller'), registry: '12802,0', registry_entry: reg, registry_block_height: Number(block.blockHeight),
    product: 'counterparty brief on a Concordium testnet agent (registry entry, owner account balance and age)',
    quote_endpoint: `${BASE()}/api/seller/quote`, quote_fee: { asset: QUOTE_ASSET, amount: QUOTE_FEE }, settlement: 'x402 exact in the EUDemo Protocol-Level Token, sponsored (network fee paid by the sponsor account)',
    escrow: { contract: d.contract, arbiter: cfg.arbiter, contest_window_ms: cfg.contest_window_ms },
  };
}

export function validateSpec(s: any): Spec {
  if (!s || typeof s !== 'object') throw new Error('spec must be an object');
  if (!Number.isSafeInteger(s.subject_agent_id) || s.subject_agent_id < 0) throw new Error('subject_agent_id must be a non-negative integer');
  if (!Array.isArray(s.required_fields) || s.required_fields.length === 0 || !s.required_fields.every((f: unknown) => typeof f === 'string')) throw new Error('required_fields must be a non-empty string array');
  if (!Number.isSafeInteger(s.min_block_height) || s.min_block_height < 0) throw new Error('min_block_height must be a non-negative integer');
  if (typeof s.price !== 'string' || !/^[1-9]\d{0,15}$/.test(s.price)) throw new Error('price must be a positive integer string of microCCD');
  return { subject_agent_id: s.subject_agent_id, required_fields: s.required_fields, min_block_height: s.min_block_height, price: s.price };
}

/** Called after the x402 quote fee settled: the seller checks the subject on chain and returns the escrow terms it will accept. */
export async function sellerAcceptQuote(spec: Spec, payment: { tx: string | null; url: string | null; payer: string | null }) {
  const block = await grpc.getBlockInfo();
  const subject = await readRegistryAgent(spec.subject_agent_id, block.blockHash);
  if (!subject) throw Object.assign(new Error(`agent ${spec.subject_agent_id} is not in registry <12802,0>`), { status: 422 });
  const d = requireDeployments();
  const cfg = await getConfig();
  const hash = specHash(spec);
  const quote: Quote = { spec, spec_hash: hash, deliver_by: new Date(Date.now() + DELIVER_WINDOW_MS).toISOString(), created_at: new Date().toISOString(), payment_tx: payment.tx, payment_url: payment.url, payer: payment.payer, job_id: null };
  quotes.put(quote);
  return {
    spec, spec_hash: hash,
    escrow: {
      contract: d.contract, entrypoint: 'open_job', amount_micro_ccd: spec.price, seller: roleAddress('seller'), seller_agent_id: Number(d.agents.seller_agent_id),
      spec_hash: hash, deliver_by: quote.deliver_by, arbiter: cfg.arbiter, contest_window_ms: cfg.contest_window_ms, registry: '12802,0',
    },
    quote_payment: payment,
  };
}

let watcherBusy = false;
const delivering = new Set<number>();
/** The seller agent's loop: reads the contract for open jobs addressed to it whose spec it quoted, does the work, anchors the hash. */
export async function sellerTick() {
  if (watcherBusy || !loadDeployments()) return;
  watcherBusy = true;
  try {
    const me = roleAddress('seller');
    for (const job of await listJobs()) {
      if (job.status !== 'Open' || job.seller !== me || delivering.has(job.job_id)) continue;
      const q = quotes.get(job.spec_hash);
      if (!q || Date.now() > Date.parse(job.deliver_by)) continue;
      delivering.add(job.job_id);
      sellerDeliver(job, q).catch((e) => { console.error(`seller: job ${job.job_id} delivery failed: ${e.message}`); }).finally(() => delivering.delete(job.job_id));
    }
  } catch (e: any) { console.error('seller tick:', e.message); } finally { watcherBusy = false; }
}

async function sellerDeliver(job: Job, q: Quote) {
  const fault = sellerFaults.get(q.spec_hash) ?? null;
  let brief: Brief;
  if (fault === 'wrong_subject') {
    const other = [q.spec.subject_agent_id + 1, q.spec.subject_agent_id - 1].find((n) => n >= 0)!;
    brief = await makeBrief(other);
  } else if (fault === 'stale') {
    brief = await makeBrief(q.spec.subject_agent_id, { atHeight: BigInt(Math.max(1, q.spec.min_block_height - 5000)) });
  } else brief = await makeBrief(q.spec.subject_agent_id);
  const bh = hashOf(brief);
  briefs.put(bh, brief);
  jobs.upsert(job.job_id, () => metaFor(job.job_id, q), (j) => { j.brief = brief; j.brief_hash = bh; });
  const signed = await signSponsoredUpdate('seller', 'deliver', { job_id: job.job_id, delivery_hash: hexToBytes(bh) });
  const s = await submitViaSponsor(signed);
  record(job.job_id, entryFrom('delivered', 'seller', s, { delivery_hash: bh, brief_block: brief.block.height }));
}

export function metaFor(jobId: number, q: Quote, scenario: string | null = null): JobMeta {
  return {
    job_id: jobId, scenario, spec: q.spec, spec_hash: q.spec_hash, brief: null, brief_hash: null, report: null, evidence_hash: null, ruling: null, ruling_hash: null,
    quote_payment: { tx: q.payment_tx, url: q.payment_url },
    timeline: q.payment_tx ? [{ step: 'quote_paid_x402', actor: 'buyer', tx: q.payment_tx, url: q.payment_url, block: null, at: q.created_at, detail: { asset: QUOTE_ASSET, amount: QUOTE_FEE } }] : [],
  };
}

// ---------------------------------------------------------------- arbiter

export type Ruling = { job_id: number; outcome: 'Release' | 'Refund'; note: string; mode: 'auto' | 'manual'; evidence_hash: string | null; verification_ok: boolean | null; decided_at: string; proof?: unknown };

/** A manual ruling is only submitted with a Concordium ID proof bound to its draft (server/src/arbiter-proof.ts). */
export async function arbiterDecide(jobId: number, outcome: 'Release' | 'Refund', note: string, mode: 'auto' | 'manual', human?: { draft: Ruling; proof: unknown }) {
  if (mode === 'manual' && !human) throw Object.assign(new Error('a manual ruling needs a Concordium ID verified-human proof bound to the ruling'), { status: 403 });
  const job = await getJob(jobId);
  if (!job) throw Object.assign(new Error(`job ${jobId} not found`), { status: 404 });
  if (job.status !== 'Contested') throw Object.assign(new Error(`job ${jobId} is ${job.status}, only Contested jobs can be decided`), { status: 409 });
  const meta = jobs.get(jobId);
  const ruling: Ruling = human ? { ...human.draft, proof: human.proof } : { job_id: jobId, outcome, note, mode, evidence_hash: job.evidence_hash, verification_ok: meta?.report?.ok ?? null, decided_at: new Date().toISOString() };
  const rh = hashOf(ruling);
  const signed = await signSponsoredUpdate('arbiter', 'decide', { job_id: jobId, outcome: { [outcome]: [] }, ruling_hash: hexToBytes(rh) });
  const s = await submitViaSponsor(signed);
  const q = quotes.get(job.spec_hash);
  if (meta || q) {
    jobs.upsert(jobId, () => metaFor(jobId, q!), (j) => { j.ruling = ruling; j.ruling_hash = rh; });
    record(jobId, entryFrom('decided', 'arbiter', s, { outcome, ruling_hash: rh, mode }));
  }
  return { ruling, ruling_hash: rh, settled: s, job: await getJob(jobId) };
}

// ---------------------------------------------------------------- buyer agent

export type RunStep = { at: string; label: string; detail?: unknown };
export type Run = { run_id: string; scenario: string; status: 'running' | 'done' | 'failed'; started_at: string; finished_at: string | null; steps: RunStep[]; job_id: number | null; result: unknown | null; error: string | null };
export const runs = new Map<string, Run>();

export type RunOptions = { settle?: 'approve' | 'keeper'; scenario: 'clean' | 'bad'; subject_agent_id?: number; fault?: Fault; arbiter?: 'auto' | 'manual'; price_micro_ccd?: string };

export function startRun(opts: RunOptions): Run {
  const run: Run = { run_id: randomUUID(), scenario: opts.scenario, status: 'running', started_at: new Date().toISOString(), finished_at: null, steps: [], job_id: null, result: null, error: null };
  runs.set(run.run_id, run);
  const step = (label: string, detail?: unknown) => { run.steps.push({ at: new Date().toISOString(), label, detail }); };
  buyerRun(opts, run, step)
    .then((r) => { run.result = r; run.status = 'done'; })
    .catch((e) => { run.error = e.message; run.status = 'failed'; step('failed', e.message); console.error(`run ${run.run_id} failed: ${e.stack ?? e.message}`); })
    .finally(() => { run.finished_at = new Date().toISOString(); });
  return run;
}

export async function observeChain(brief: Brief): Promise<Observed> {
  const h = sdk.BlockHash.fromHexString(brief.block.hash);
  const agent = await readRegistryAgent(brief.subject_agent_id, h);
  const acct: any = agent ? await grpc.getAccountInfo(sdk.AccountAddress.fromBase58(agent.owner_account), h) : null;
  return { owner: agent?.owner_account ?? null, status: agent?.status ?? null, card_hash: agent?.metadata_hash ?? null, balance_micro_ccd: acct ? acct.accountAmount.microCcdAmount.toString() : null };
}

async function buyerRun(opts: RunOptions, run: Run, step: (l: string, d?: unknown) => void) {
  const { d, buyer: buyerAgent } = requireAgents();
  const fault: Fault = opts.scenario === 'bad' ? (opts.fault ?? 'wrong_subject') : null;

  const card: any = await (await fetch(`${LOCAL()}/api/seller/card`)).json();
  step('seller_discovered', { agent_id: card.agent_id, account: card.account, registry_status: card.registry_entry?.status });

  const spec: Spec = { subject_agent_id: opts.subject_agent_id ?? 1565, required_fields: DEFAULT_REQUIRED, min_block_height: await currentHeight(), price: opts.price_micro_ccd ?? '1000000' };
  const sh = specHash(spec);
  step('spec_built', { spec, spec_hash: sh });
  if (fault) sellerFaults.set(sh, fault);

  const client = buildBuyerClient('buyer');
  const { res, payment, required } = await fetchWithPayment(client, `${LOCAL()}/api/seller/quote`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(spec) });
  if (!payment) throw new Error(`quote not paid: HTTP ${res.status} ${await res.text()}`);
  step('x402_402_received', { accepts: (required as any)?.accepts?.map((a: any) => ({ scheme: a.scheme, network: a.network, amount: a.amount, payTo: a.payTo, feePayer: a.extra?.feePayer })) });
  step('x402_quote_paid', payment);
  const terms: any = await res.json();
  if (terms.spec_hash !== sh || terms.escrow.spec_hash !== sh) throw new Error('seller quoted a different spec hash');
  if (terms.escrow.amount_micro_ccd !== spec.price) throw new Error('seller quoted a different price');

  const before = new Set((await listJobs()).map((j) => j.job_id));
  const open = await signSponsoredUpdate('buyer', 'open_job', {
    buyer_agent_id: buyerAgent, seller_agent_id: terms.escrow.seller_agent_id, seller: terms.escrow.seller, spec_hash: hexToBytes(sh), deliver_by: terms.escrow.deliver_by,
  }, BigInt(spec.price));
  const opened = await submitViaSponsor(open);
  const job = (await listJobs()).find((j) => !before.has(j.job_id) && j.spec_hash === sh && j.buyer === roleAddress('buyer'));
  if (!job) throw new Error('open_job finalized but no new job with this spec hash is visible on chain');
  run.job_id = job.job_id;
  const q = quotes.get(sh)!;
  quotes.put({ ...q, job_id: job.job_id });
  jobs.upsert(job.job_id, () => metaFor(job.job_id, q, opts.scenario), (j) => { j.scenario = opts.scenario; });
  record(job.job_id, entryFrom('job_opened', 'buyer', opened, { amount_micro_ccd: spec.price, buyer_agent_id: buyerAgent, seller_agent_id: terms.escrow.seller_agent_id }));
  step('job_opened', { job_id: job.job_id, tx: opened.hash, url: opened.url });

  const delivered = await waitForJob(job.job_id, (j) => j.status !== 'Open', 180_000);
  if (delivered.status !== 'Delivered' || !delivered.delivery_hash) throw new Error(`job ${job.job_id} ended ${delivered.status} without a delivery`);
  step('delivery_seen_on_chain', { delivery_hash: delivered.delivery_hash });

  const brief: Brief = await (await fetch(`${LOCAL()}/api/seller/briefs/${delivered.delivery_hash}`)).json();
  const report: Report = verifyBrief(spec, brief, delivered.delivery_hash, await observeChain(brief));
  const evidence = reportHash(report);
  jobs.upsert(job.job_id, () => metaFor(job.job_id, q, opts.scenario), (j) => { j.brief = brief; j.brief_hash = delivered.delivery_hash; j.report = report; j.evidence_hash = evidence; });
  step('verified', { ok: report.ok, failed: report.checks.filter((c) => !c.ok).map((c) => c.id), evidence_hash: evidence });

  if (report.ok && opts.settle === 'keeper') {
    // No approve: the keeper releases once the contest window lapses.
    step('awaiting_keeper_release', { contest_window_ms: (await getConfig()).contest_window_ms, delivered_at: delivered.delivered_at });
  } else if (report.ok) {
    const s = await submitViaSponsor(await signSponsoredUpdate('buyer', 'approve', job.job_id));
    record(job.job_id, entryFrom('approved', 'buyer', s));
    step('approved', { tx: s.hash, url: s.url });
  } else {
    const s = await submitViaSponsor(await signSponsoredUpdate('buyer', 'contest', { job_id: job.job_id, evidence_hash: hexToBytes(evidence) }));
    record(job.job_id, entryFrom('contested', 'buyer', s, { evidence_hash: evidence, failed_checks: report.checks.filter((c) => !c.ok).map((c) => c.id) }));
    step('contested', { tx: s.hash, url: s.url });
    if ((opts.arbiter ?? 'auto') === 'auto') {
      // The arbiter agent re-runs the same mechanical report: a failed report refunds the buyer.
      const out = await arbiterDecide(job.job_id, 'Refund', `mechanical verification failed: ${report.checks.filter((c) => !c.ok).map((c) => c.id).join(', ')}`, 'auto');
      step('arbiter_decided', { outcome: out.ruling.outcome, tx: out.settled.hash, url: out.settled.url });
    } else step('awaiting_arbiter', { decide: `POST /api/jobs/${job.job_id}/decide` });
  }
  const finalJob = await getJob(job.job_id);
  const rep = await getReputation(terms.escrow.seller_agent_id);
  step('reputation', { seller_agent_id: terms.escrow.seller_agent_id, ...rep });
  return { job: finalJob, seller_reputation: rep, timeline: jobs.get(job.job_id)?.timeline ?? [] };
}

export const explorerTx = txUrl;
export { sleep };
