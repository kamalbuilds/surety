/** Live testnet end-to-end: a clean job and a contested job, every step polled to finalization with state assertions. */
import { openJob, deliver, approve, contest, decide, viewJob, viewReputation, viewConfig, balanceMicro, loadDeployments, sha256Hex } from './index.ts';
import assert from 'node:assert/strict';

const d = loadDeployments();
const { buyer_agent_id: B, seller_agent_id: S } = d.agents as { buyer_agent_id: number; seller_agent_id: number };
const PRICE = 2_000_000n;
const bal = (a: string) => balanceMicro(a);
const log = (...a: unknown[]) => console.log(...a);

async function newJob(tag: string) {
  const spec = sha256Hex(`surety e2e spec ${tag} ${Date.now()}`);
  const o = await openJob({ buyerAgentId: B, sellerAgentId: S, seller: d.accounts.seller, specHash: spec, deliverByMs: Date.now() + 3_600_000, amountMicro: PRICE });
  const j = await viewJob(o.jobId);
  assert.equal(j?.status, 'Open'); assert.equal(j?.spec_hash, spec); assert.equal(j?.amount_micro, String(PRICE));
  log(tag, 'open_job', o.jobId, o.explorer, 'sponsored', o.sponsored);
  return { id: o.jobId };
}

log('config', JSON.stringify(await viewConfig()));
const rep0 = await viewReputation(S);

// unauthorized caller must fail
{
  const { id } = await newJob('clean');
  try { await approve(id, {}); assert.fail('buyer approved an undelivered job'); } catch (e) { assert.match(String((e as Error).message), /would be rejected/, 'approve on an undelivered job is refused'); log('guard ok: approve before delivery refused'); }
  const del = sha256Hex('counterparty brief clean');
  const t = await deliver(id, del); log('clean deliver', t.explorer);
  assert.equal((await viewJob(id))?.delivery_hash, del);
  const a = await approve(id); log('clean approve', a.explorer);
  const ap = a.events.find((x) => x.type === 'Approved');
  assert.deepEqual([ap?.to, ap?.amount_micro], [d.accounts.seller, PRICE], 'Approved event pays the seller the full price');
  const j = await viewJob(id);
  assert.equal(j?.status, 'Approved');
}
const rep1 = await viewReputation(S);
assert.ok(rep1.completed >= rep0.completed + 1, `completed ${rep0.completed} -> ${rep1.completed}`); // >=: the agents lane shares this contract

{
  const { id } = await newJob('bad');
  const t = await deliver(id, sha256Hex('wrong subject brief')); log('bad deliver', t.explorer);
  const ev = sha256Hex('verification report: subject mismatch');
  const c = await contest(id, ev); log('bad contest', c.explorer);
  assert.equal((await viewJob(id))?.status, 'Contested'); assert.equal((await viewJob(id))?.evidence_hash, ev);
  const rul = sha256Hex('ruling: refund, wrong subject');
  const dc = await decide(id, 'Refund', rul); log('bad decide Refund', dc.explorer);
  const j = await viewJob(id);
  assert.equal(j?.status, 'DecidedRefund'); assert.equal(j?.ruling_hash, rul);
  const de = dc.events.find((x) => x.type === 'Decided');
  assert.deepEqual([de?.outcome, de?.to, de?.amount_micro], ['Refund', d.accounts.buyer, PRICE], 'Decided event refunds the buyer the full price');
}
const rep2 = await viewReputation(S);
assert.ok(rep2.contested >= rep1.contested + 1 && rep2.disputes_lost >= rep1.disputes_lost + 1, `${JSON.stringify(rep1)} -> ${JSON.stringify(rep2)}`);
log('seller reputation', JSON.stringify(rep2));
log('E2E PASS');
process.exit(0);
