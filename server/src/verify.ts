import { hashOf, canonical, sha256Hex } from './canon.ts';
import { pick, type Brief, type Spec } from './brief.ts';

export type Check = { id: string; ok: boolean; expected: unknown; actual: unknown; note: string };
export type Report = { ok: boolean; checks: Check[]; spec_hash: string; brief_hash: string; delivery_hash_onchain: string | null };

/** Facts the buyer re-reads from the chain at the brief's own block, independent of the seller. */
export type Observed = { owner: string | null; status: string | null; card_hash: string | null; balance_micro_ccd: string | null };

const le = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b.toString('hex'); };

/** Mechanical verification of a delivered brief against its spec. No judgement, every check can fail on its own. */
export function verifyBrief(spec: Spec, brief: Brief, deliveryHashOnchain: string | null, observed?: Observed): Report {
  const checks: Check[] = [];
  const add = (id: string, ok: boolean, expected: unknown, actual: unknown, note: string) => checks.push({ id, ok, expected, actual, note });

  add('subject_matches', brief.subject_agent_id === spec.subject_agent_id && brief.agent?.token_id === le(spec.subject_agent_id),
    { subject_agent_id: spec.subject_agent_id, token_id: le(spec.subject_agent_id) }, { subject_agent_id: brief.subject_agent_id, token_id: brief.agent?.token_id ?? null },
    'brief must describe the agent the spec names');
  add('block_height_fresh', Number.isInteger(brief.block?.height) && brief.block.height >= spec.min_block_height,
    `>= ${spec.min_block_height}`, brief.block?.height ?? null, 'brief must be read at or after the spec minimum height');
  const missing = spec.required_fields.filter((f) => pick(brief, f) === undefined || pick(brief, f) === null);
  add('required_fields_present', missing.length === 0, spec.required_fields, missing.length ? { missing } : 'all present', 'every required field resolves to a value');
  const briefHash = hashOf(brief);
  add('delivery_hash_matches', deliveryHashOnchain !== null && deliveryHashOnchain === briefHash, deliveryHashOnchain, briefHash, 'sha256(canonical brief) equals the hash anchored on chain');
  if (observed) {
    add('claims_match_chain', observed.owner === brief.agent?.owner && observed.status === brief.agent?.status && observed.card_hash === brief.agent?.card_hash && observed.balance_micro_ccd === brief.account?.balance_micro_ccd,
      observed, { owner: brief.agent?.owner, status: brief.agent?.status, card_hash: brief.agent?.card_hash, balance_micro_ccd: brief.account?.balance_micro_ccd },
      'owner, status, card hash and balance re-read from the registry and node at the brief block');
  }
  return { ok: checks.every((c) => c.ok), checks, spec_hash: hashOf(spec), brief_hash: briefHash, delivery_hash_onchain: deliveryHashOnchain };
}

/** evidence_hash for a contest: sha256 of the canonical verification report. */
export const reportHash = (r: Report) => sha256Hex(canonical(r));
