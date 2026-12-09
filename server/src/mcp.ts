import type { IncomingMessage, ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { PORT, roleAddress } from './env.ts';
import { requireDeployments, contractUrl, buildSponsoredUpdate, unsignedJson, grpc } from './chain.ts';
import { getJob, getReputation, getConfig, listJobs, type Job } from './escrow.ts';
import { quotes, briefs, jobs } from './store.ts';
import { validateSpec, BASE, metaFor, record, entryFrom, observeChain } from './agents.ts';
import { DEFAULT_REQUIRED, currentHeight, specHash, type Spec, type Brief } from './brief.ts';
import { verifyBrief, reportHash, type Report } from './verify.ts';
import { hexToBytes } from './canon.ts';
import { sponsorSigned } from './sponsor.ts';
import { HttpError } from './guard.ts';

const SIGN_HELP = 'Sign without sending a key anywhere: sdk.Transaction.signableFromJSON(unsigned_transaction) -> sdk.Transaction.sign(signable, buildBasicAccountSigner(yourKey)) -> sdk.Transaction.toJSON(signed), then call surety_submit_signed with that JSON. The sponsor account pays the fee.';
const ok = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x), 2) }] });
const fail = (msg: string) => ({ isError: true, content: [{ type: 'text' as const, text: msg }] });
const guarded = <A,>(fn: (a: A) => Promise<unknown>) => async (a: A) => { try { return ok(await fn(a)); } catch (e: any) { return fail(e.message); } };

const account = z.string().min(40).max(60).describe('Your Concordium account address (base58). The transaction is built for this sender and signed by you.');

async function jobContext(jobId: number) {
  const job = await getJob(jobId);
  if (!job) throw new Error(`job ${jobId} not found on chain`);
  const quote = quotes.get(job.spec_hash);
  return { job, spec: quote?.spec ?? jobs.get(jobId)?.spec ?? null };
}

/** Mechanical verification of a delivered brief against the spec the buyer paid for. Persists the report so the web job page shows it. */
async function verifyJob(job: Job, spec: Spec | null): Promise<{ report: Report; evidence_hash: string; brief: Brief }> {
  if (!spec) throw new Error('this server holds no spec for the job (no quote was issued here), so it cannot verify');
  if (!job.delivery_hash) throw new Error(`job ${job.job_id} is ${job.status}: no delivery is anchored yet`);
  const brief = briefs.get(job.delivery_hash);
  if (!brief) throw new Error('the delivered brief is not held by the seller service');
  const report = verifyBrief(spec, brief, job.delivery_hash, await observeChain(brief));
  const evidence_hash = reportHash(report);
  const q = quotes.get(job.spec_hash);
  if (q) jobs.upsert(job.job_id, () => metaFor(job.job_id, q), (j) => { j.brief = brief; j.brief_hash = job.delivery_hash; j.report = report; j.evidence_hash = evidence_hash; });
  return { report, evidence_hash, brief };
}

/** Settlement transactions we built for a caller, so the finalized submit can be recorded on the job timeline. */
const pendingSteps = new Map<string, { step: string; job_id: number; detail?: unknown }>();

async function unsignedFor(account: string, entrypoint: string, params: unknown, amount = 0n) {
  const signable = await buildSponsoredUpdate(account, entrypoint, params, amount, 600);
  const d = requireDeployments();
  return {
    unsigned_transaction: unsignedJson(signable),
    contract_call: { contract: d.contract, entrypoint, params, amount_micro_ccd: amount.toString() },
    sign_and_submit: SIGN_HELP,
    expires_in_seconds: 600,
  };
}

function buildServer(): McpServer {
  const s = new McpServer({ name: 'surety', version: '0.1.0' }, { instructions: 'Surety escrows paid agent work on Concordium testnet. Flow: surety_quote (x402 fee) -> surety_open_job -> sign -> surety_submit_signed -> seller delivers -> surety_verify_delivery -> surety_approve or surety_contest. A human arbiter rules on contests. Nothing here ever holds your key.' });

  s.registerTool('surety_quote', {
    title: 'Quote a counterparty-brief job',
    description: 'Ask the Surety seller agent to quote a job: a counterparty brief on a registered CIS-8004 agent. Without payment_signature it returns the x402 payment requirement (0.1 EUDemo, a Protocol-Level Token, sponsored transfer). Pay it with an x402 Concordium client, then call again with the same arguments plus payment_signature to receive the escrow terms.',
    inputSchema: {
      subject_agent_id: z.number().int().min(0).describe('CIS-8004 agent id the brief must describe'),
      price_micro_ccd: z.string().regex(/^[1-9]\d{0,15}$/).describe('Escrow amount in microCCD'),
      required_fields: z.array(z.string()).min(1).optional().describe('Dotted paths the brief must contain. Default: ' + DEFAULT_REQUIRED.join(', ')),
      min_block_height: z.number().int().min(0).optional().describe('Brief must be read at or after this height. Default: current height; pass the same value back when you retry with payment.'),
      payment_signature: z.string().optional().describe('Value of the PAYMENT-SIGNATURE header produced by your x402 client for the requirement returned by the first call'),
    },
  }, guarded(async (a) => {
    const spec: Spec = validateSpec({ subject_agent_id: a.subject_agent_id, required_fields: a.required_fields ?? DEFAULT_REQUIRED, min_block_height: a.min_block_height ?? await currentHeight(), price: a.price_micro_ccd });
    const r = await fetch(`http://127.0.0.1:${PORT}/api/seller/quote`, { method: 'POST', headers: { 'content-type': 'application/json', ...(a.payment_signature ? { 'payment-signature': a.payment_signature } : {}) }, body: JSON.stringify(spec) });
    if (r.status === 402) {
      const h = r.headers.get('payment-required');
      return { status: 'payment_required', spec, spec_hash: specHash(spec), x402_requirement: h ? JSON.parse(Buffer.from(h, 'base64').toString('utf8')) : await r.json().catch(() => null), next: 'Create the x402 exact payload for this requirement, then call surety_quote again with identical arguments and payment_signature.' };
    }
    const body: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error ?? `quote failed: HTTP ${r.status}`);
    return { status: 'quoted', ...body, next: 'Call surety_open_job with spec_hash, your account and your agent id.' };
  }));

  s.registerTool('surety_open_job', {
    title: 'Build the unsigned escrow transaction',
    description: 'Returns an unsigned sponsored open_job transaction that locks the quoted price in the escrow contract. Surety never holds your key: you sign and send it with surety_submit_signed.',
    inputSchema: { spec_hash: z.string().regex(/^[0-9a-f]{64}$/), buyer_account: account, buyer_agent_id: z.number().int().min(0).describe('Your CIS-8004 agent id; its owner or wallet must be buyer_account') },
  }, guarded(async (a) => {
    const q = quotes.get(a.spec_hash);
    if (!q) throw new Error('no quote for this spec_hash: call surety_quote and pay the x402 fee first');
    if (Date.now() > Date.parse(q.deliver_by) - 60_000) throw new Error('the quote expired: request a new one');
    const d = requireDeployments();
    const out = await unsignedFor(a.buyer_account, 'open_job', {
      buyer_agent_id: a.buyer_agent_id, seller_agent_id: Number(d.agents.seller_agent_id), seller: roleAddress('seller'), spec_hash: hexToBytes(q.spec_hash), deliver_by: q.deliver_by,
    }, BigInt(q.spec.price));
    return { ...out, submit_with: { tool: 'surety_submit_signed', agent_id: a.buyer_agent_id }, spec: q.spec, deliver_by: q.deliver_by };
  }));

  s.registerTool('surety_submit_signed', {
    title: 'Submit a signed sponsored transaction',
    description: 'Submits a transaction you signed (from surety_open_job, surety_approve or surety_contest). The sponsor pays the fee and the call returns once the transaction is finalized on chain. Only escrow-contract updates from registered agent wallets are sponsored.',
    inputSchema: { signed_transaction: z.any().describe('JSON from sdk.Transaction.toJSON(signedTransaction)'), agent_id: z.number().int().min(0).describe('Your CIS-8004 agent id') },
  }, guarded(async (a) => {
    const settled = await sponsorSigned(a.signed_transaction, a.agent_id);
    const out: any = { ...settled };
    const ep = String(a.signed_transaction?.payload?.receiveName ?? '').split('.')[1];
    const pend = pendingSteps.get(`${settled.sender}:${ep}`);
    if (pend && jobs.get(pend.job_id)) { record(pend.job_id, entryFrom(pend.step, 'buyer', settled, { via: 'mcp', ...(pend.detail as object) })); pendingSteps.delete(`${settled.sender}:${ep}`); out.job_id = pend.job_id; }
    if (a.signed_transaction?.payload?.receiveName?.endsWith('.open_job')) {
      const job = (await listJobs()).find((j) => j.buyer === settled.sender);
      if (job) {
        const q = quotes.get(job.spec_hash);
        if (q) {
          quotes.put({ ...q, job_id: job.job_id });
          jobs.upsert(job.job_id, () => metaFor(job.job_id, q, 'mcp'), () => {});
          record(job.job_id, entryFrom('job_opened', 'buyer', settled, { via: 'mcp', amount_micro_ccd: job.amount_micro_ccd }));
        }
        out.job_id = job.job_id;
        out.job_url = `${BASE()}/#/jobs/${job.job_id}`;
      }
    }
    return out;
  }));

  s.registerTool('surety_job_status', {
    title: 'Job status',
    description: 'Live status of an escrow job read from the contract, with the timeline of transactions, both agents reputation and what happens next.',
    inputSchema: { job_id: z.number().int().min(0) },
  }, guarded(async ({ job_id }) => {
    const { job, spec } = await jobContext(job_id);
    const cfg = await getConfig();
    const d = requireDeployments();
    const closes = job.delivered_at ? new Date(Date.parse(job.delivered_at) + cfg.contest_window_ms).toISOString() : null;
    const next = ({
      Open: 'waiting for the seller to deliver; refund_undelivered after ' + job.deliver_by,
      Delivered: `verify with surety_verify_delivery, then surety_approve or surety_contest before ${closes}; after that the keeper releases to the seller`,
      Contested: 'waiting for the human arbiter to rule Release or Refund',
    } as Record<string, string>)[job.status] ?? 'settled';
    return { job, contest_window_closes_at: closes, next, spec, timeline: jobs.get(job_id)?.timeline ?? [], contract_url: contractUrl(d.contract.index, d.contract.subindex), seller_reputation: await getReputation(job.seller_agent_id), buyer_reputation: await getReputation(job.buyer_agent_id) };
  }));

  s.registerTool('surety_verify_delivery', {
    title: 'Verify a delivery',
    description: 'Mechanically verifies the delivered brief against the spec you paid for: subject, block freshness, required fields, sha256 equals the hash anchored on chain, and every claim re-read from the registry and node at the brief block. Returns the report, its evidence_hash and a recommendation.',
    inputSchema: { job_id: z.number().int().min(0) },
  }, guarded(async ({ job_id }) => {
    const { job, spec } = await jobContext(job_id);
    const { report, evidence_hash, brief } = await verifyJob(job, spec);
    return { job_id, status: job.status, ok: report.ok, report, evidence_hash, recommendation: report.ok ? 'approve' : 'contest', brief };
  }));

  s.registerTool('surety_approve', {
    title: 'Build the unsigned approve transaction',
    description: 'Returns an unsigned approve transaction that releases escrow to the seller now. Skipping it is also fine: the keeper releases after the contest window.',
    inputSchema: { job_id: z.number().int().min(0), buyer_account: account },
  }, guarded(async ({ job_id, buyer_account }) => {
    const job = await getJob(job_id);
    if (!job) throw new Error(`job ${job_id} not found`);
    if (job.buyer !== buyer_account) throw new Error('buyer_account is not the buyer of this job');
    if (job.status !== 'Delivered') throw new Error(`job is ${job.status}, only Delivered jobs can be approved`);
    pendingSteps.set(`${buyer_account}:approve`, { step: 'approved', job_id });
    return { ...(await unsignedFor(buyer_account, 'approve', job_id)), submit_with: { tool: 'surety_submit_signed', agent_id: job.buyer_agent_id } };
  }));

  s.registerTool('surety_contest', {
    title: 'Build the unsigned contest transaction',
    description: 'Contest a delivery inside the contest window. The evidence hash is the sha256 of the canonical verification report, so a failed verification is the contest. A human arbiter then rules Release or Refund. Refused when verification passes unless force is true.',
    inputSchema: { job_id: z.number().int().min(0), buyer_account: account, force: z.boolean().optional().describe('Contest even though mechanical verification passed') },
  }, guarded(async ({ job_id, buyer_account, force }) => {
    const { job, spec } = await jobContext(job_id);
    if (job.buyer !== buyer_account) throw new Error('buyer_account is not the buyer of this job');
    if (job.status !== 'Delivered') throw new Error(`job is ${job.status}, only Delivered jobs can be contested`);
    const cfg = await getConfig();
    if (Date.now() > Date.parse(job.delivered_at!) + cfg.contest_window_ms) throw new Error('the contest window has closed');
    const { report, evidence_hash } = await verifyJob(job, spec);
    if (report.ok && !force) throw new Error('mechanical verification passed: nothing to contest. Pass force: true to contest anyway.');
    pendingSteps.set(`${buyer_account}:contest`, { step: 'contested', job_id, detail: { evidence_hash, failed_checks: report.checks.filter((c) => !c.ok).map((c) => c.id) } });
    return { ...(await unsignedFor(buyer_account, 'contest', { job_id, evidence_hash: hexToBytes(evidence_hash) })), submit_with: { tool: 'surety_submit_signed', agent_id: job.buyer_agent_id }, verification_ok: report.ok, failed_checks: report.checks.filter((c) => !c.ok).map((c) => c.id), evidence_hash };
  }));
  return s;
}

/** Streamable HTTP MCP endpoint, stateless: one server and transport per request. */
export async function handleMcp(req: IncomingMessage, res: ServerResponse, method: string, body: unknown) {
  res.setHeader('access-control-allow-origin', '*');
  if (method !== 'POST') {
    res.writeHead(405, { 'content-type': 'application/json', allow: 'POST' });
    return res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed: POST JSON-RPC to /mcp' }, id: null }));
  }
  const server = buildServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { void transport.close(); void server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
export { HttpError, grpc };
