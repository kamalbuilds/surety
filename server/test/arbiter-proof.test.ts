import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkRulingBinding, assertPresentationBinding, rulingResourceId } from '../src/arbiter-proof.ts';

/** A real ruling: job 22 on testnet contract <13367,0>, decided with a Verify and Access V1 proof from the arbiter's identity. */
const fx = JSON.parse(readFileSync(new URL('./fixtures/ruling-job22.json', import.meta.url), 'utf8'));
const clone = () => structuredClone(fx.ruling);
const failing = (ruling: any, onchain: string | null = fx.ruling_hash_onchain) => checkRulingBinding(ruling, onchain).filter((c) => !c.ok).map((c) => c.id);

test('a real ruling passes every binding check', () => {
  assert.deepEqual(failing(clone()), []);
});

test('the proof digest ignores the proof and covers every other field', () => {
  const r = clone();
  const d = rulingResourceId(r);
  const { proof: _p, ...bare } = r;
  assert.equal(rulingResourceId(bare), d);
  for (const [k, v] of [['outcome', 'Release'], ['note', 'edited'], ['decided_at', '2026-01-01T00:00:00.000Z'], ['evidence_hash', '00'], ['verification_ok', true]] as const)
    assert.notEqual(rulingResourceId({ ...r, [k]: v }), d, k);
});

test('flipping the outcome breaks the proof binding and the on-chain hash', () => {
  const r = clone(); r.outcome = r.outcome === 'Refund' ? 'Release' : 'Refund';
  const bad = failing(r);
  assert.ok(bad.includes('resource_id_is_ruling_digest'));
  assert.ok(bad.includes('ruling_hash_on_chain'));
});

test('editing the note after the fact is caught', () => {
  const r = clone(); r.note += ' (amended)';
  assert.ok(failing(r).includes('resource_id_is_ruling_digest'));
});

test('a presentation for another ruling is not bound to this one', () => {
  const r = clone();
  r.proof.presentation.presentationContext.given.find((g: any) => g.label === 'ResourceID').context = 'ab'.repeat(32);
  assert.ok(failing(r).includes('presentation_bound_to_digest'));
});

test('a proof swapped onto an unproven ruling is caught, and a missing proof is reported', () => {
  const r = clone(); delete r.proof;
  assert.deepEqual(failing(r), ['proof_present']);
  assert.deepEqual(checkRulingBinding(null, null).map((c) => c.id), ['proof_present']);
});

test('the contract hash must match the ruling document', () => {
  assert.ok(failing(clone(), '00'.repeat(32)).includes('ruling_hash_on_chain'));
  assert.ok(failing(clone(), null).includes('ruling_hash_on_chain'));
});

test('assertPresentationBinding accepts the real presentation and rejects other digests, other requests and non-credentials', () => {
  const p = clone().proof;
  assert.ok(assertPresentationBinding(p.presentation, p.connection_id, p.resource_id));
  assert.throws(() => assertPresentationBinding(p.presentation, p.connection_id, 'cd'.repeat(32)), /ResourceID/);
  assert.throws(() => assertPresentationBinding(p.presentation, 'another-request', p.resource_id), /ConnectionID/);
  const noCred = structuredClone(p.presentation); noCred.verifiableCredential = [];
  assert.throws(() => assertPresentationBinding(noCred, p.connection_id, p.resource_id), /no Concordium account or identity credential/);
});
