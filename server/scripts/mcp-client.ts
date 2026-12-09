/**
 * An outside agent buying through Surety's MCP endpoint, end to end on testnet.
 *   node --experimental-strip-types scripts/mcp-client.ts [http://127.0.0.1:8787/mcp] [approve|contest]
 * The client signs every transaction itself with the SDK; the server only ever receives signed JSON.
 * Keys come from the repo .env (the registered buyer agent plays the outside agent).
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as sdk from '@concordium/web-sdk';
import { buildBuyerClient } from '../src/x402.ts';
import { roleKey, roleAddress, loadDeployments } from '../src/env.ts';

const url = process.argv[2] ?? 'http://127.0.0.1:8787/mcp';
const mode = (process.argv[3] ?? 'approve') as 'approve' | 'contest';
const me = roleAddress('buyer')!;
const agentId = Number(loadDeployments()!.agents.buyer_agent_id);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const jsonSafe = (v: unknown): unknown => {
  if (typeof v === 'bigint') return v > BigInt(Number.MAX_SAFE_INTEGER) ? v.toString() : Number(v);
  if (Array.isArray(v)) return v.map(jsonSafe);
  if (v && typeof v === 'object' && !(v instanceof Uint8Array)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, jsonSafe(x)]));
  return v;
};

const client = new Client({ name: 'outside-agent', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(url)));
const call = async (name: string, args: Record<string, unknown>): Promise<any> => {
  const r: any = await client.callTool({ name, arguments: args });
  const text = r.content?.[0]?.text ?? '';
  if (r.isError) throw new Error(`${name}: ${text}`);
  return JSON.parse(text);
};
const log = (label: string, v?: unknown) => console.log(label, v === undefined ? '' : JSON.stringify(v));
const sign = async (unsigned: unknown) => {
  const signable = sdk.Transaction.signableFromJSON(unsigned as any);
  return jsonSafe(sdk.Transaction.toJSON(await sdk.Transaction.sign(signable, sdk.buildBasicAccountSigner(roleKey('buyer')))));
};

const tools = (await client.listTools()).tools.map((t) => t.name);
log('tools', tools);

// 1. quote: first call returns the x402 requirement, pay it with our own x402 client, call again with the payment signature
const args = { subject_agent_id: 1565, price_micro_ccd: '1000000' };
const first = await call('surety_quote', args);
if (first.status !== 'payment_required') throw new Error('expected a payment requirement, got ' + first.status);
log('quote.requirement', { amount: first.x402_requirement.accepts[0].amount, payTo: first.x402_requirement.accepts[0].payTo, spec_hash: first.spec_hash });
const x402 = buildBuyerClient('buyer');
const payload = await x402.createPaymentPayload(first.x402_requirement);
const paid = await call('surety_quote', { ...args, min_block_height: first.spec.min_block_height, payment_signature: x402.encodePaymentSignatureHeader(payload)['PAYMENT-SIGNATURE'] });
if (paid.status !== 'quoted') throw new Error('quote not issued');
log('quote.paid', { quote_payment_tx: paid.quote_payment.tx, spec_hash: paid.spec_hash, escrow_amount: paid.escrow.amount_micro_ccd });

// 2. open_job: unsigned in, signed by us, submitted
const open = await call('surety_open_job', { spec_hash: paid.spec_hash, buyer_account: me, buyer_agent_id: agentId });
const opened = await call('surety_submit_signed', { signed_transaction: await sign(open.unsigned_transaction), agent_id: agentId });
log('open_job', { job_id: opened.job_id, tx: opened.hash, finalized: opened.finalized });
const jobId: number = opened.job_id;

// 3. wait for the seller's delivery on chain
let st: any;
for (let i = 0; i < 60; i++) { st = await call('surety_job_status', { job_id: jobId }); if (st.job.status !== 'Open') break; await sleep(4000); }
log('status', { status: st.job.status, delivery_hash: st.job.delivery_hash, next: st.next });
if (st.job.status !== 'Delivered') throw new Error('job did not reach Delivered');

// 4. verify
const v = await call('surety_verify_delivery', { job_id: jobId });
log('verify', { ok: v.ok, checks: v.report.checks.map((c: any) => c.id + ':' + c.ok), evidence_hash: v.evidence_hash, recommendation: v.recommendation });

// 5. must-fail: contesting a delivery that verifies is refused
try { await call('surety_contest', { job_id: jobId, buyer_account: me }); throw new Error('contest of a verified delivery was not refused'); } catch (e: any) { log('contest.refused', e.message); }
// a wallet that is not the buyer cannot get an approve transaction
try { await call('surety_approve', { job_id: jobId, buyer_account: roleAddress('seller')! }); throw new Error('approve for a non-buyer was not refused'); } catch (e: any) { log('approve.refused_non_buyer', e.message); }

// 6. settle
const step = mode === 'approve'
  ? await call('surety_approve', { job_id: jobId, buyer_account: me })
  : await call('surety_contest', { job_id: jobId, buyer_account: me, force: true });
const settled = await call('surety_submit_signed', { signed_transaction: await sign(step.unsigned_transaction), agent_id: agentId });
log(mode, { tx: settled.hash, url: settled.url });
const end = await call('surety_job_status', { job_id: jobId });
log('final', { job_id: jobId, status: end.job.status, next: end.next, seller_reputation: end.seller_reputation, timeline: end.timeline.map((t: any) => t.step) });
await client.close();
