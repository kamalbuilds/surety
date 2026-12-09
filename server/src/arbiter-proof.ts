import { randomBytes, randomUUID } from 'node:crypto';
import * as sdk from '@concordium/web-sdk';
import { env, roleAddress, roleKey } from './env.ts';
import { grpc, txUrl } from './chain.ts';
import { getJob } from './escrow.ts';
import { jobs } from './store.ts';
import { hashOf } from './canon.ts';
import { HttpError, Limiter } from './guard.ts';
import { arbiterDecide, type Ruling } from './agents.ts';

/**
 * The human arbiter is a Concordium ID verified person. Before the server submits `decide`, the arbiter presents a
 * Verify and Access V1 proof (age 18 or over, from a Concordium identity provider) whose ResourceID is
 * sha256(canonical ruling without the proof). The proof, the anchored request and the audit record are embedded in
 * the ruling document, so the ruling_hash the contract stores commits to "this ruling was made by a verified person".
 */
const { VerificationRequestV1, VerifiablePresentationV1, VerificationAuditRecordV1, IdentityProviderDID } = sdk;

/** Re-verification runs zero knowledge verification and node reads: a per-address budget keeps the public endpoint cheap. */
export const proofReadLimiter = new Limiter(30, 3_600_000);
export const PROOF_SCHEME = 'concordium-verify-and-access-v1';
const PENDING_TTL_MS = 15 * 60_000;
export const WC_CHAIN_ID = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';

export type RulingDraft = Omit<Ruling, 'proof'>;
export type RulingProof = {
  scheme: typeof PROOF_SCHEME;
  resource_id: string; connection_id: string;
  vra_tx: string; vaa_tx: string | null;
  credential_id: string; credential_type: 'account' | 'identity'; issuer: string;
  statement: string; verified_at: string;
  request: unknown; presentation: unknown;
};

/** What the wallet is asked to prove: one person, adult, from a testnet identity provider. */
export const idpIndexes = () => (env('SURETY_ARBITER_IDPS') ?? '0,1,3,4,5').split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n >= 0);
const credentialAllowlist = () => (env('SURETY_ARBITER_CREDENTIALS') ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** The digest a proof is bound to: sha256 over the canonical ruling with the proof field removed. */
export const rulingResourceId = (ruling: RulingDraft | Ruling) => { const { proof: _p, ...rest } = ruling as Ruling; return hashOf(rest); };

export function consentText(d: RulingDraft, resourceId: string) {
  return `Surety arbiter ruling on job ${d.job_id}: ${d.outcome} (${d.mode}). Ruling digest ${resourceId.slice(0, 16)}. Evidence hash ${(d.evidence_hash ?? 'none').slice(0, 16)}.`;
}

export async function buildDraft(jobId: number, outcome: 'Release' | 'Refund', note: string): Promise<RulingDraft> {
  const job = await getJob(jobId);
  if (!job) throw new HttpError(404, `job ${jobId} not found`);
  if (job.status !== 'Contested') throw new HttpError(409, `job ${jobId} is ${job.status}, only Contested jobs can be decided`);
  const meta = jobs.get(jobId);
  return { job_id: jobId, outcome, note, mode: 'manual', evidence_hash: job.evidence_hash, verification_ok: meta?.report?.ok ?? null, decided_at: new Date().toISOString() };
}

// ---- the chain side, serialised so two anchors never race for the sponsor nonce ----
let chainQueue: Promise<unknown> = Promise.resolve();
const serial = <T>(fn: () => Promise<T>): Promise<T> => { const p = chainQueue.then(fn, fn); chainQueue = p.catch(() => undefined); return p; };
const anchorSender = () => { const a = roleAddress('sponsor'); if (!a) throw new Error('no sponsor address'); return { sender: sdk.AccountAddress.fromBase58(a), signer: sdk.buildBasicAccountSigner(roleKey('sponsor')) }; };

export type Pending = { request_id: string; job_id: number; draft: RulingDraft; resource_id: string; request: sdk.VerificationRequestV1.Type; vra_tx: string; expires_at: number; busy: boolean };
const pendings = new Map<string, Pending>();
const sweep = () => { const t = Date.now(); for (const [k, p] of pendings) if (p.expires_at < t) pendings.delete(k); };

export function arbiterProofConfig() {
  const projectId = env('SURETY_WALLETCONNECT_PROJECT_ID');
  return {
    scheme: PROOF_SCHEME, claim: 'a person aged 18 or over, from a Concordium identity provider',
    identity_providers: idpIndexes(), allowlisted_credentials: credentialAllowlist().length,
    browser_wallet: true, walletconnect: projectId ? { projectId, chainId: WC_CHAIN_ID } : null,
  };
}

/** Step 1: draft the ruling, bind a Verify and Access request to its digest and anchor the request on chain. */
export async function openRulingRequest(jobId: number, outcome: 'Release' | 'Refund', note: string) {
  const p = await anchorDraft(await buildDraft(jobId, outcome, note));
  return { request_id: p.request_id, job_id: jobId, request: p.request.toJSON(), ruling_draft: p.draft, resource_id: p.resource_id, consent: consentText(p.draft, p.resource_id), vra_tx: p.vra_tx, vra_url: txUrl(p.vra_tx), expires_at: new Date(p.expires_at).toISOString() };
}

/** Binds a Verify and Access request to the digest of a drafted ruling and anchors it on chain. */
export async function anchorDraft(draft: RulingDraft): Promise<Pending> {
  sweep();
  const resource_id = rulingResourceId(draft);
  const request_id = randomUUID();
  const ctx = VerificationRequestV1.createSimpleContext(randomBytes(32), request_id, resource_id, consentText(draft, resource_id));
  const { type: _t, ...context } = ctx;
  const idps = idpIndexes().map((i) => new IdentityProviderDID('Testnet', i));
  const claims = VerificationRequestV1.claimsBuilder().addAccountOrIdentityClaims(idps, (b: any) => { b.addMinimumAge(18); }).getClaims();
  const request = await serial(() => VerificationRequestV1.createAndAnchor(grpc, anchorSender(), context, claims, { surety: 'arbiter-ruling' }));
  const vra_tx = request.transactionRef.toString();
  await settle(request.transactionRef, 'request anchor');
  const pending: Pending = { request_id, job_id: draft.job_id, draft, resource_id, request, vra_tx, expires_at: Date.now() + PENDING_TTL_MS, busy: false };
  pendings.set(request_id, pending);
  return pending;
}

const givenIn = (list: any, label: string): string | undefined => (Array.isArray(list) ? list : []).find((g: any) => g?.label === label)?.context;
/**
 * Wait for a transaction to be finalized and fail loudly if it was rejected on chain. createAndAnchor and registerAnchor
 * return once the node accepted the transaction, and a wallet or verifier that looks too early finds no anchor.
 */
async function settle(hash: sdk.TransactionHash.Type, what: string): Promise<string> {
  await grpc.waitForTransactionFinalization(hash, 120_000);
  const st: any = await grpc.getBlockItemStatus(hash);
  if (st.status !== 'finalized') throw new Error(`${what} ${hash.toString()} reached ${st.status}, not finalized`);
  if (st.outcome.summary.transactionType === 'failed') throw new Error(`${what} ${hash.toString()} was rejected on chain`);
  return st.outcome.blockHash.toString();
}

/**
 * The context checks the SDK's createChecked starts but does not await (its compareContexts rejection is dropped and
 * surfaces as an unhandled rejection that would end the process): the presentation answers exactly this request's given
 * and requested context, and its BlockHash is the block that finalized the request anchor.
 */
export async function assertContextMatches(requestJson: any, presJson: any, vraTx: string) {
  const rg: { label: string; context: string }[] = requestJson?.context?.given ?? [];
  const pg: { label: string; context: string }[] = presJson?.presentationContext?.given ?? [];
  if (rg.length !== pg.length || !rg.every((r) => pg.some((p) => p.label === r.label && p.context === r.context))) throw new HttpError(422, 'presentation context differs from the request it claims to answer');
  const rr: string[] = requestJson?.context?.requested ?? [];
  const pr: { label: string; context: string }[] = presJson?.presentationContext?.requested ?? [];
  if (rr.length !== pr.length || !rr.every((l) => pr.some((p) => p.label === l))) throw new HttpError(422, 'presentation requested context differs from the request');
  const bh = pr.find((p) => p.label === 'BlockHash')?.context;
  if (bh !== undefined) {
    const st: any = await grpc.getBlockItemStatus(sdk.TransactionHash.fromHexString(vraTx));
    if (st.status !== 'finalized') throw new HttpError(422, 'the request anchor is not finalized');
    if (st.outcome.blockHash.toString() !== bh) throw new HttpError(422, 'the presentation BlockHash is not the block of the request anchor');
  }
}

const given = (pres: any, label: string): string | undefined => givenIn(pres?.presentationContext?.given, label);
const credOf = (pres: any) => pres?.verifiableCredential?.[0];
const credKind = (cred: any): 'account' | 'identity' | null => {
  const t: string[] = cred?.type ?? [];
  return t.includes('ConcordiumAccountBasedCredential') ? 'account' : t.includes('ConcordiumIdBasedCredential') ? 'identity' : null;
};

/** Pure binding checks on a presentation: it answers this request id and this ruling digest. Throws HttpError(422). */
export function assertPresentationBinding(presentationJson: any, requestId: string, resourceId: string) {
  if (given(presentationJson, 'ResourceID') !== resourceId) throw new HttpError(422, 'presentation is not bound to this ruling: its ResourceID differs from the ruling digest');
  if (given(presentationJson, 'ConnectionID') !== requestId) throw new HttpError(422, 'presentation answers a different request: its ConnectionID differs');
  const cred = credOf(presentationJson);
  if (!credKind(cred)) throw new HttpError(422, 'presentation carries no Concordium account or identity credential');
  return cred;
}

/** Step 2a: verify a presentation against the anchored request (ZK proofs checked against chain state) and anchor an audit record. */
export async function verifyRulingPresentation(pending: Pending, presentationJson: unknown): Promise<RulingProof> {
  const requestId = pending.request_id;
  let pres: sdk.VerifiablePresentationV1.Type;
  try { pres = VerifiablePresentationV1.fromJSON(presentationJson as any); } catch (e: any) { throw new HttpError(422, 'not a Verify and Access V1 presentation: ' + e.message); }
  const pj = JSON.parse(JSON.stringify(pres.toJSON()));
  const cred = assertPresentationBinding(pj, requestId, pending.resource_id);
  const kind = credKind(cred)!;
  const allow = credentialAllowlist();
  if (allow.length && !(kind === 'account' && allow.includes(String(cred.credentialSubject?.id)))) throw new HttpError(403, 'this credential is not an authorised arbiter');
  await assertContextMatches(pending.request.toJSON(), pj, pending.vra_tx);
  const checked = await VerificationAuditRecordV1.createChecked(requestId, pending.request, pres, grpc, 'Testnet');
  if (checked.type !== 'success') throw new HttpError(422, 'presentation failed verification: ' + String((checked as any).error?.message ?? (checked as any).error));
  let vaa_tx: string | null = null;
  try {
    const h = await serial(() => VerificationAuditRecordV1.registerAnchor(checked.result, grpc, anchorSender(), { surety: 'arbiter-ruling' }));
    await settle(h, 'audit record anchor');
    vaa_tx = h.toString();
  } catch (e: any) { console.error('arbiter-proof: audit anchor failed:', e.message); }
  const proof: RulingProof = {
    scheme: PROOF_SCHEME, resource_id: pending.resource_id, connection_id: requestId, vra_tx: pending.vra_tx, vaa_tx,
    credential_id: String(cred.credentialSubject?.id ?? ''), credential_type: kind, issuer: String(cred.issuer ?? ''),
    statement: 'age 18 or over', verified_at: new Date().toISOString(),
    request: JSON.parse(JSON.stringify(pending.request.toJSON())), presentation: pj,
  };
  return proof;
}

/** Step 2: verify the presentation for an open request, then submit `decide` with the proof embedded in the ruling. */
export async function decideWithProof(jobId: number, requestId: string, presentationJson: unknown) {
  sweep();
  const pending = pendings.get(requestId);
  if (!pending || pending.job_id !== jobId) throw new HttpError(404, 'no open ruling request with that id for this job (requests last 15 minutes and are single use)');
  if (pending.busy) throw new HttpError(409, 'this ruling request is already being submitted');
  pending.busy = true;
  try {
    const job = await getJob(jobId);
    if (!job) throw new HttpError(404, `job ${jobId} not found`);
    if (job.status !== 'Contested') throw new HttpError(409, `job ${jobId} is ${job.status}, only Contested jobs can be decided`);
    if (job.evidence_hash !== pending.draft.evidence_hash) throw new HttpError(409, 'the contested evidence changed since the ruling was drafted');
    const proof = await verifyRulingPresentation(pending, presentationJson);
    const out = await arbiterDecide(jobId, pending.draft.outcome, pending.draft.note, 'manual', { draft: pending.draft as Ruling, proof });
    pendings.delete(requestId);
    return out;
  } finally { pending.busy = false; }
}

// ---- offline and live re-verification of a stored ruling ----

export type ProofCheck = { id: string; ok: boolean; note: string };
export type ProofReport = { job_id: number; present: boolean; verified_human: boolean; checks: ProofCheck[]; credential_id?: string; issuer?: string; vra_tx?: string; vra_url?: string; vaa_tx?: string | null; vaa_url?: string | null; resource_id?: string };

/** Checks that need no network: the proof binds exactly this ruling, and the ruling is what the contract stores. */
export function checkRulingBinding(ruling: Ruling | null, onchainRulingHash: string | null): ProofCheck[] {
  const proof = ruling?.proof as RulingProof | undefined;
  if (!ruling || !proof) return [{ id: 'proof_present', ok: false, note: 'this ruling carries no Concordium ID proof' }];
  const digest = rulingResourceId(ruling);
  const pres: any = proof.presentation;
  return [
    { id: 'proof_present', ok: proof.scheme === PROOF_SCHEME, note: proof.scheme },
    { id: 'resource_id_is_ruling_digest', ok: proof.resource_id === digest, note: `sha256(canonical ruling without proof) = ${digest}` },
    { id: 'presentation_bound_to_digest', ok: given(pres, 'ResourceID') === digest, note: 'the presentation context ResourceID equals the digest' },
    { id: 'presentation_answers_request', ok: given(pres, 'ConnectionID') === proof.connection_id, note: 'the presentation context ConnectionID equals the request id' },
    { id: 'request_bound_to_digest', ok: givenIn((proof.request as any)?.context?.given, 'ResourceID') === digest, note: 'the anchored request names the same digest' },
    { id: 'ruling_hash_on_chain', ok: onchainRulingHash !== null && hashOf(ruling) === onchainRulingHash, note: `sha256(canonical ruling with proof) = ${hashOf(ruling)} vs contract ruling_hash ${onchainRulingHash ?? 'none'}` },
  ];
}

/** Full re-verification: binding checks plus the anchored request on chain and the ZK proofs, read from a node now. */
export async function verifyStoredRuling(jobId: number): Promise<ProofReport> {
  const job = await getJob(jobId);
  if (!job) throw new HttpError(404, `job ${jobId} not found on chain`);
  return verifyRulingDocument(jobId, (jobs.get(jobId)?.ruling ?? null) as Ruling | null, job.ruling_hash);
}

export async function verifyRulingDocument(jobId: number, ruling: Ruling | null, onchainRulingHash: string | null): Promise<ProofReport> {
  const proof = ruling?.proof as RulingProof | undefined;
  const checks = checkRulingBinding(ruling, onchainRulingHash);
  const out: ProofReport = { job_id: jobId, present: !!proof, verified_human: false, checks };
  if (!proof) return out;
  Object.assign(out, { credential_id: proof.credential_id, issuer: proof.issuer, vra_tx: proof.vra_tx, vra_url: txUrl(proof.vra_tx), vaa_tx: proof.vaa_tx, vaa_url: proof.vaa_tx ? txUrl(proof.vaa_tx) : null, resource_id: proof.resource_id });
  try {
    const request = VerificationRequestV1.fromJSON(proof.request as any);
    await VerificationRequestV1.verifyAnchor(request, grpc, sdk.TransactionStatusEnum.Finalized);
    checks.push({ id: 'request_anchored_on_chain', ok: true, note: `request hash found in finalized registerData ${proof.vra_tx}` });
    await assertContextMatches(proof.request, proof.presentation, proof.vra_tx);
    checks.push({ id: 'context_matches_request', ok: true, note: 'same Nonce, ConnectionID, ResourceID and ContextString; BlockHash is the block of the request anchor' });
    const pres = VerifiablePresentationV1.fromJSON(proof.presentation as any);
    const res = await VerificationAuditRecordV1.createChecked(proof.connection_id, request, pres, grpc, 'Testnet');
    checks.push({ id: 'zero_knowledge_proofs_valid', ok: res.type === 'success', note: res.type === 'success' ? 'presentation verified against the anchored request and chain state' : String((res as any).error?.message ?? (res as any).error) });
  } catch (e: any) {
    checks.push({ id: 'chain_verification', ok: false, note: e.message });
  }
  out.verified_human = checks.every((c) => c.ok);
  return out;
}
