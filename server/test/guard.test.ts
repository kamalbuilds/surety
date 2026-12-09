import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bearerOk, Limiter, admitRun, sponsorPolicy, HttpError, runLimiter, runGlobalLimiter, type SponsorContext } from '../src/guard.ts';
import { keeperAction } from '../src/keeper.ts';
import type { Job } from '../src/escrow.ts';

test('arbiter bearer: only the exact secret passes, a missing secret fails closed', () => {
  assert.equal(bearerOk('Bearer s3cret', 's3cret'), true);
  for (const bad of [undefined, '', 'Bearer', 'Bearer wrong', 's3cret', 'Basic s3cret', 'Bearer s3cret extra', 'Bearer s3cre']) assert.equal(bearerOk(bad, 's3cret'), false, String(bad));
  assert.equal(bearerOk('Bearer ', undefined), false);
  assert.equal(bearerOk('Bearer x', ''), false);
});

test('limiter: budget per key, window slides', () => {
  let t = 0;
  const l = new Limiter(2, 1000, () => t);
  assert.equal(l.take('a'), 0); assert.equal(l.take('a'), 0);
  assert.ok(l.take('a') > 0);
  assert.equal(l.take('b'), 0);
  t = 1001;
  assert.equal(l.take('a'), 0);
});

test('run admission: one at a time, 20 per hour per address', () => {
  const wait = () => assert.throws(() => admitRun('9.9.9.9', { run_id: 'r1' }), (e: any) => e instanceof HttpError && e.status === 429 && /in progress/.test(e.message));
  wait();
  let n = 0;
  for (; n < runLimiter.max; n++) admitRun('1.1.1.1', undefined);
  assert.throws(() => admitRun('1.1.1.1', undefined), (e: any) => e.status === 429 && /20\/hour/.test(e.message) && Number(e.headers['retry-after']) > 0);
  admitRun('2.2.2.2', undefined); // another address still has budget
  assert.ok(runGlobalLimiter.max >= 1);
});

const CONTRACT = { index: 13367, subindex: 0 };
const BUYER = 'buyer-acct', SELLER = 'seller-acct', ARB = 'arb-acct', SPONSOR = 'sponsor-acct', OUTSIDER = 'outsider-acct';
const now = 1_800_000_000;
const ctx = (registered: Record<string, number> = {}): SponsorContext => ({
  contractName: 'surety_escrow', contract: CONTRACT, sponsor: SPONSOR, serviceAccounts: [BUYER, SELLER, ARB], nowSeconds: now,
  isRegisteredAgentWallet: async (acct, id) => registered[acct] === id,
});
const tx = (over: any = {}) => ({
  version: 1,
  header: { sender: BUYER, sponsor: { account: SPONSOR }, executionEnergyAmount: 30_000, expiry: now + 240, ...(over.header ?? {}) },
  payload: { type: 'update', address: CONTRACT, receiveName: 'surety_escrow.open_job', ...(over.payload ?? {}) },
  ...(over.top ?? {}),
});
const refuses = async (t: any, status: number, re: RegExp, agent: unknown = undefined, c = ctx()) => {
  await assert.rejects(sponsorPolicy(t, agent, c), (e: any) => e instanceof HttpError && e.status === status && re.test(e.message));
};

test('sponsor policy accepts only escrow updates (positive control)', async () => {
  assert.deepEqual(await sponsorPolicy(tx(), undefined, ctx()), { sender: BUYER, service: true });
  assert.deepEqual(await sponsorPolicy(tx({ header: { sender: OUTSIDER } }), 77, ctx({ [OUTSIDER]: 77 })), { sender: OUTSIDER, service: false });
});

test('sponsor policy must-fail: a plain transfer', async () => refuses(tx({ payload: { type: 'transfer' } }), 403, /only contract updates/));
test('sponsor policy must-fail: another contract', async () => refuses(tx({ payload: { address: { index: 1, subindex: 0 } } }), 403, /not the Surety escrow/));
test('sponsor policy must-fail: another module with the same entrypoint name', async () => refuses(tx({ payload: { receiveName: 'other.open_job' } }), 403, /not sponsored/));
test('sponsor policy must-fail: unlisted entrypoint', async () => refuses(tx({ payload: { receiveName: 'surety_escrow.upgrade' } }), 403, /not sponsored/));
test('sponsor policy must-fail: transaction names a different sponsor', async () => refuses(tx({ header: { sponsor: { account: OUTSIDER } } }), 403, /sponsor/));
test('sponsor policy must-fail: no sponsor', async () => refuses(tx({ header: { sponsor: undefined } }), 403, /sponsor/));
test('sponsor policy must-fail: energy above the cap', async () => refuses(tx({ header: { executionEnergyAmount: 100_001 } }), 403, /energy/));
test('sponsor policy must-fail: energy missing', async () => refuses(tx({ header: { executionEnergyAmount: undefined } }), 403, /energy/));
test('sponsor policy must-fail: expiry too far', async () => refuses(tx({ header: { expiry: now + 901 } }), 403, /expiry/));
test('sponsor policy must-fail: legacy transaction version', async () => refuses(tx({ top: { version: 0 } }), 400, /V1/));
test('sponsor policy must-fail: unregistered wallet without an agent id', async () => refuses(tx({ header: { sender: OUTSIDER } }), 403, /agent_id/));
test('sponsor policy must-fail: wallet that is not the named agent', async () => refuses(tx({ header: { sender: OUTSIDER } }), 403, /not the wallet/, 78, ctx({ [OUTSIDER]: 77 })));

const job = (over: Partial<Job>): Job => ({ job_id: 1, buyer_agent_id: 1, seller_agent_id: 2, buyer: BUYER, seller: SELLER, amount_micro_ccd: '1', spec_hash: '', opened_at: '', deliver_by: new Date(0).toISOString(), status: 'Open', delivery_hash: null, delivered_at: null, evidence_hash: null, ruling_hash: null, settled_at: null, ...over } as Job);
test('keeper: releases only Delivered jobs past the window; refunds only undelivered jobs of its own buyer', () => {
  const t0 = Date.parse('2026-12-09T12:00:00Z');
  const delivered = (over: Partial<Job> = {}) => job({ status: 'Delivered', delivered_at: new Date(t0).toISOString(), deliver_by: new Date(t0 + 3_600_000).toISOString(), ...over });
  assert.equal(keeperAction(delivered(), 300_000, BUYER, t0 + 100_000), null);
  assert.equal(keeperAction(delivered(), 300_000, BUYER, t0 + 300_000 + 1_000), null, 'inside the skew margin');
  assert.equal(keeperAction(delivered(), 300_000, BUYER, t0 + 400_000), 'release');
  assert.equal(keeperAction(delivered({ status: 'Contested' }), 300_000, BUYER, t0 + 9e9), null, 'contested jobs are the arbiter\'s');
  assert.equal(keeperAction(delivered({ status: 'Approved' }), 300_000, BUYER, t0 + 9e9), null);
  assert.equal(keeperAction(job({ deliver_by: new Date(t0).toISOString() }), 300_000, BUYER, t0 + 10_000), null);
  assert.equal(keeperAction(job({ deliver_by: new Date(t0).toISOString() }), 300_000, BUYER, t0 + 100_000_000), 'refund_undelivered');
  assert.equal(keeperAction(job({ buyer: OUTSIDER, deliver_by: new Date(t0).toISOString() }), 300_000, BUYER, t0 + 100_000_000), null, 'refund is buyer-only on chain');
});
