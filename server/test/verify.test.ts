import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBrief, specHash, currentHeight, DEFAULT_REQUIRED, ageMonths, pick, type Spec } from '../src/brief.ts';
import { verifyBrief } from '../src/verify.ts';
import { hashOf, canonical } from '../src/canon.ts';

const SUBJECT = 1565; // registered agent on testnet registry <12802,0>

test('canonical json is order independent', () => {
  assert.equal(canonical({ b: 1, a: [2, { d: 1, c: 2 }] }), '{"a":[2,{"c":2,"d":1}],"b":1}');
  assert.equal(hashOf({ a: 1, b: 2 }), hashOf({ b: 2, a: 1 }));
});

test('ageMonths from credential stamp', () => {
  assert.equal(ageMonths('202508', new Date('2026-12-09T00:00:00Z')), 16);
  assert.equal(ageMonths(null, new Date()), null);
});

test('live brief on a registered agent passes mechanical verification; every defect fails its own check', async () => {
  const h = await currentHeight();
  const spec: Spec = { subject_agent_id: SUBJECT, required_fields: DEFAULT_REQUIRED, min_block_height: h - 100, price: '1000000' };
  const brief = await makeBrief(SUBJECT);
  assert.equal(brief.agent.status, 'Active');
  assert.ok(brief.block.height >= spec.min_block_height);
  assert.match(brief.agent.owner, /^[1-9A-HJ-NP-Za-km-z]{50}$/);
  const onchain = hashOf(brief);
  const observed = { owner: brief.agent.owner, status: brief.agent.status, card_hash: brief.agent.card_hash, balance_micro_ccd: brief.account.balance_micro_ccd };

  const good = verifyBrief(spec, brief, onchain, observed);
  assert.ok(good.ok, JSON.stringify(good.checks.filter((c) => !c.ok)));
  assert.equal(good.spec_hash, specHash(spec));

  const failed = (r: ReturnType<typeof verifyBrief>) => r.checks.filter((c) => !c.ok).map((c) => c.id);
  // wrong subject
  const other = await makeBrief(SUBJECT + 1).catch(() => null);
  if (other) assert.deepEqual(failed(verifyBrief(spec, other, hashOf(other))), ['subject_matches']);
  // stale: min height above the brief block
  assert.deepEqual(failed(verifyBrief({ ...spec, min_block_height: brief.block.height + 1 }, brief, onchain)), ['block_height_fresh']);
  // missing field
  assert.deepEqual(failed(verifyBrief(spec, { ...brief, agent: { ...brief.agent, card_hash: null } }, hashOf({ ...brief, agent: { ...brief.agent, card_hash: null } }))), ['required_fields_present']);
  // tampered after anchoring
  assert.deepEqual(failed(verifyBrief(spec, { ...brief, account: { ...brief.account, balance_ccd: '999' } }, onchain)), ['delivery_hash_matches']);
  // lie that survives a self-consistent hash is caught by the chain cross-check
  const lie = { ...brief, agent: { ...brief.agent, owner: '3kBx2h5Y2veb4hZvAE2c1Zr6DYJwWbPr9xQJJBPWyFnXHF9UuN' } };
  assert.deepEqual(failed(verifyBrief(spec, lie, hashOf(lie), observed)), ['claims_match_chain']);
  assert.equal(pick(brief, 'account.age_months') !== undefined, true);
});
