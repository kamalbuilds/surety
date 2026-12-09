import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifyRulingDocument, verifyRulingPresentation, anchorDraft, type RulingDraft } from '../src/arbiter-proof.ts';
import { getJob } from '../src/escrow.ts';
import { provePresentation } from '../scripts/arbiter-prove.ts';
import { grpc } from '../src/chain.ts';
import * as sdk from '@concordium/web-sdk';

const fx = JSON.parse(readFileSync(new URL('./fixtures/ruling-job22.json', import.meta.url), 'utf8'));

test('job 22 on testnet holds the ruling hash of the fixture', async () => {
  const job = await getJob(22);
  assert.equal(job?.status, 'DecidedRefund');
  assert.equal(job?.ruling_hash, fx.ruling_hash_onchain);
});

test('the stored ruling verifies end to end: anchored request, zero knowledge proofs, binding, contract hash', async () => {
  const rep = await verifyRulingDocument(22, structuredClone(fx.ruling), fx.ruling_hash_onchain);
  assert.equal(rep.verified_human, true, JSON.stringify(rep.checks.filter((c) => !c.ok)));
  for (const id of ['request_anchored_on_chain', 'zero_knowledge_proofs_valid', 'ruling_hash_on_chain']) assert.ok(rep.checks.find((c) => c.id === id && c.ok), id);
});

test('a tampered ruling is not a verified human', async () => {
  const r = structuredClone(fx.ruling); r.outcome = 'Release';
  const rep = await verifyRulingDocument(22, r, fx.ruling_hash_onchain);
  assert.equal(rep.verified_human, false);
  assert.ok(rep.checks.find((c) => c.id === 'resource_id_is_ruling_digest' && !c.ok));
});

test('zero knowledge proofs fail when the proof bytes are altered', async () => {
  const r = structuredClone(fx.ruling);
  const pv: string = r.proof.presentation.verifiableCredential[0].proof.proofValue;
  const i = pv.length - 10;
  r.proof.presentation.verifiableCredential[0].proof.proofValue = pv.slice(0, i) + (pv[i] === '0' ? '1' : '0') + pv.slice(i + 1);
  const rep = await verifyRulingDocument(22, r, fx.ruling_hash_onchain);
  assert.equal(rep.verified_human, false);
  assert.ok(rep.checks.find((c) => !c.ok && ['zero_knowledge_proofs_valid', 'chain_verification'].includes(c.id)), JSON.stringify(rep.checks));
});

test('a presentation whose context was edited is refused before the SDK runs', async () => {
  const r = structuredClone(fx.ruling);
  r.proof.presentation.presentationContext.given.find((g: any) => g.label === 'ContextString').context += ' x';
  const rep = await verifyRulingDocument(22, r, fx.ruling_hash_onchain);
  assert.equal(rep.verified_human, false);
  assert.ok(rep.checks.find((c) => c.id === 'chain_verification' && /context differs/.test(c.note)), JSON.stringify(rep.checks));
});

test('a presentation anchored to the wrong block is refused', async () => {
  const r = structuredClone(fx.ruling);
  r.proof.presentation.presentationContext.requested.find((g: any) => g.label === 'BlockHash').context = 'ab'.repeat(32);
  const rep = await verifyRulingDocument(22, r, fx.ruling_hash_onchain);
  assert.equal(rep.verified_human, false);
  assert.ok(rep.checks.find((c) => c.id === 'chain_verification' && /BlockHash/.test(c.note)), JSON.stringify(rep.checks));
});

test('a real proof for one ruling cannot authorise another, and junk is refused', async () => {
  const draft: RulingDraft = { job_id: 22, outcome: 'Release', note: 'live test, never submitted', mode: 'manual', evidence_hash: fx.ruling.evidence_hash, verification_ok: false, decided_at: new Date().toISOString() };
  const a = await anchorDraft(draft);
  const b = await anchorDraft({ ...draft, outcome: 'Refund' });
  const forA = await provePresentation(a.request.toJSON());
  await assert.rejects(verifyRulingPresentation(b, forA), /ResourceID|ConnectionID/);
  await assert.rejects(verifyRulingPresentation(a, { not: 'a presentation' }), /not a Verify and Access V1 presentation/);
  const ok = await verifyRulingPresentation(a, forA);
  assert.equal(ok.resource_id, a.resource_id);
  assert.equal(ok.credential_type, 'account');
  const anchored = await sdk.VerificationRequestV1.verifyAnchor(a.request, grpc, sdk.TransactionStatusEnum.Finalized);
  assert.equal((anchored.summary as any).hash.toString(), a.vra_tx);
});
