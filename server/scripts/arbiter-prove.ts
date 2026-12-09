/**
 * Produces a Verify and Access V1 presentation for a ruling request from the testnet identity behind the arbiter account
 * (keys/operator.json: a seed and an identity object issued by testnet identity provider 0), and optionally submits the ruling.
 * It exercises the exact server path a person's wallet or the Concordium ID App uses, without a phone. A person with the
 * ID App uses the arbiter panel on the job page instead.
 *
 *   node --experimental-strip-types scripts/arbiter-prove.ts <job_id> <Release|Refund> "<note>"
 *   SURETY_URL=https://host  (default http://127.0.0.1:8787)   SURETY_ARBITER_TOKEN from the repo .env
 */
import { readFileSync } from 'node:fs';
import * as sdk from '@concordium/web-sdk';
import { ROOT, env, need } from '../src/env.ts';
import { grpc } from '../src/chain.ts';

const { VerificationRequestV1, VerifiablePresentationV1 } = sdk;

/** A real presentation answering an anchored request, proven from the identity in keys/<profile>.json (account credential number 0). */
export async function provePresentation(requestJson: unknown, profile = 'operator') {
  const p = JSON.parse(readFileSync(ROOT + `keys/${profile}.json`, 'utf8'));
  const acc = p.accounts[0];
  const values: Record<string, string> = (p.idObject.value ?? p.idObject).attributeList.chosenAttributes;
  const hd = sdk.ConcordiumHdWallet.fromHex(p.seed, 'Testnet');
  const randomness = Object.fromEntries(Object.keys(values).map((k) => [k, hd.getAttributeCommitmentRandomness(0, 0, acc.credNumber, sdk.AttributesKeys[k as keyof typeof sdk.AttributesKeys]).toString('hex')]));
  const request = VerificationRequestV1.fromJSON(requestJson as never);
  const claims = request.subjectClaims.map((c: any) => VerifiablePresentationV1.createAccountClaims('Testnet', sdk.CredentialRegistrationId.fromHexString(acc.credId), 0, VerifiablePresentationV1.noRevealRequestedStatements(c.statements)));
  const pres = await VerifiablePresentationV1.createFromAnchor(grpc, request, claims, [{ type: 'account', issuer: 0, values, randomness }], []);
  return JSON.parse(JSON.stringify(pres.toJSON()));
}

async function call(path: string, body: unknown) {
  const res = await fetch((process.env.SURETY_URL ?? 'http://127.0.0.1:8787') + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + need('SURETY_ARBITER_TOKEN') }, body: JSON.stringify(body) });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path}: ${res.status} ${j.error ?? ''}`);
  return j;
}

if (import.meta.main) {
  const [job, outcome, note] = process.argv.slice(2);
  if (!job || (outcome !== 'Release' && outcome !== 'Refund')) { console.error('usage: arbiter-prove.ts <job_id> <Release|Refund> "<note>"'); process.exit(2); }
  const r = await call(`/api/jobs/${job}/ruling-request`, { outcome, note: note ?? '' });
  console.log('request anchored', r.vra_url, 'digest', r.resource_id);
  const presentation = await provePresentation(r.request);
  console.log('presentation built, submitting');
  const out = await call(`/api/jobs/${job}/decide`, { request_id: r.request_id, presentation });
  const { proof, ...ruling } = out.ruling;
  console.log(JSON.stringify({ ruling, ruling_hash: out.ruling_hash, decide_tx: out.settled.hash, vra_tx: proof.vra_tx, vaa_tx: proof.vaa_tx, credential: proof.credential_id, job_status: out.job.status }, null, 1));
}
