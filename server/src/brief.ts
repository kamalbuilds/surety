import * as sdk from '@concordium/web-sdk';
import { grpc, readRegistryAgent, readAccount, agentTokenId } from './chain.ts';
import { hashOf } from './canon.ts';

export type Spec = { subject_agent_id: number; required_fields: string[]; min_block_height: number; price: string };
export type Brief = {
  subject_agent_id: number;
  block: { height: number; hash: string; time: string };
  registry: string;
  agent: { token_id: string; owner: string; wallet: string | null; agent_uri: string | null; card_hash: string | null; status: string; has_external_reference: boolean };
  account: { address: string; balance_micro_ccd: string; balance_ccd: string; nonce: number; credential_created_at: string | null; age_months: number | null };
  generated_at: string;
};

export const DEFAULT_REQUIRED = ['agent.owner', 'agent.status', 'agent.card_hash', 'account.balance_ccd', 'account.age_months', 'block.height'];

export const specHash = (s: Spec) => hashOf(s);

/** Dotted-path lookup. A field is present only if it resolves to a non-null value. */
export function pick(o: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined), o);
}

const ccd = (micro: bigint) => { const w = micro / 1_000_000n; const f = (micro % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, ''); return f ? `${w}.${f}` : `${w}`; };

/** Months between a credential's YYYYMM creation stamp and a block time. */
export function ageMonths(createdAt: string | null, at: Date): number | null {
  if (!createdAt || !/^\d{6}$/.test(createdAt)) return null;
  return (at.getUTCFullYear() - Number(createdAt.slice(0, 4))) * 12 + (at.getUTCMonth() + 1 - Number(createdAt.slice(4)));
}

/** The seller's work product: a counterparty brief on a registered agent, read live from testnet at one block. */
export async function makeBrief(subjectAgentId: number, opts: { atHeight?: bigint } = {}): Promise<Brief> {
  const bi = opts.atHeight !== undefined ? (await grpc.getBlocksAtHeight(opts.atHeight))[0] : undefined;
  const block = await grpc.getBlockInfo(bi);
  const agent = await readRegistryAgent(subjectAgentId, block.blockHash);
  if (!agent) throw new Error(`agent ${subjectAgentId} is not in registry <12802,0> at block ${block.blockHeight}`);
  const acct = await readAccount(agent.owner_account, block.blockHash);
  const at = block.blockSlotTime;
  return {
    subject_agent_id: subjectAgentId,
    block: { height: Number(block.blockHeight), hash: block.blockHash.toString(), time: at.toISOString() },
    registry: '12802,0',
    agent: { token_id: agent.token_id, owner: agent.owner_account, wallet: agent.agent_wallet, agent_uri: agent.agent_uri, card_hash: agent.metadata_hash, status: agent.status, has_external_reference: agent.has_external_reference },
    account: { address: acct.address, balance_micro_ccd: acct.balance_micro_ccd, balance_ccd: ccd(BigInt(acct.balance_micro_ccd)), nonce: acct.nonce, credential_created_at: acct.credential_created_at, age_months: ageMonths(acct.credential_created_at, at) },
    generated_at: new Date().toISOString(),
  };
}

export const currentHeight = async () => Number((await grpc.getBlockInfo()).blockHeight);
export { agentTokenId, sdk };
