import * as sdk from '@concordium/web-sdk';
import { roleAddress, type Role } from './env.ts';
import { grpc, requireDeployments, schemaOf, escrowAddress, sponsorSubmit, readRegistryAgent, type Settled } from './chain.ts';
import { sponsorPolicy, Limiter, HttpError } from './guard.ts';

const SENDER_LIMIT = new Limiter(30, 3_600_000);

/** Sponsor service entry: policy, per-sender budget for outside agents, then the sponsor signs, pays and waits for finalization. */
export async function sponsorSigned(signed: any, agentId?: unknown): Promise<Settled & { sender: string }> {
  const d = requireDeployments();
  const addr = escrowAddress();
  const { contractName } = await schemaOf(addr.index, addr.subindex);
  const { sender, service } = await sponsorPolicy(signed, agentId, {
    contractName, contract: d.contract, sponsor: roleAddress('sponsor')!,
    serviceAccounts: (['buyer', 'seller', 'arbiter'] as Role[]).map((r) => roleAddress(r)!),
    isRegisteredAgentWallet: async (account, id) => {
      const a = await readRegistryAgent(id, (await grpc.getBlockInfo()).blockHash);
      return !!a && a.status === 'Active' && (a.owner_account === account || a.agent_wallet === account);
    },
  });
  if (!service) {
    const wait = SENDER_LIMIT.take(sender);
    if (wait) throw new HttpError(429, 'sponsored transaction budget for this wallet is spent (30/hour)', { 'retry-after': String(wait) });
  }
  try { return { ...(await sponsorSubmit(signed)), sender }; } catch (e: any) { throw new HttpError(422, e.message); }
}
export { sdk };
