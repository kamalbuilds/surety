import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';
import * as sdk from '@concordium/web-sdk';
import { GRPC, EXPLORER, REGISTRY, loadDeployments, roleKey, roleAddress, type Role } from './env.ts';

export const grpc = new ConcordiumGRPCNodeClient(GRPC.host, GRPC.port, credentials.createSsl(), { timeout: 30_000 });

/** JSON-safe copy: bigint -> decimal string, Uint8Array -> number[]. */
export function plain<T>(v: T): unknown {
  return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x instanceof Uint8Array ? Array.from(x) : x)));
}

export const txUrl = (hash: string) => `${EXPLORER}/transaction/${hash}`;
export const accountUrl = (a: string) => `${EXPLORER}/account/${a}`;
export const contractUrl = (i: string | number | bigint, s: string | number | bigint = 0) => `${EXPLORER}/instance/${i}/${s}`;

export function requireDeployments() {
  const d = loadDeployments();
  if (!d) throw new Error('deployments.json not found: the escrow contract is not deployed yet');
  return d;
}
/** Agent ids from deployments.json; throws until the chain lane has registered both agents. */
export function requireAgents() {
  const d = requireDeployments();
  if (d.agents.buyer_agent_id == null || d.agents.seller_agent_id == null) throw new Error('buyer and seller agents are not registered in the CIS-8004 registry yet (deployments.json agents)');
  return { buyer: Number(d.agents.buyer_agent_id), seller: Number(d.agents.seller_agent_id), d };
}

const schemaCache = new Map<string, Promise<{ buffer: ArrayBuffer; contractName: string }>>();
/** Embedded module schema + contract name for a deployed instance, read from the chain. */
export function schemaOf(index: bigint, subindex: bigint) {
  const k = `${index},${subindex}`;
  let p = schemaCache.get(k);
  if (!p) {
    p = (async () => {
      const info = await grpc.getInstanceInfo(sdk.ContractAddress.create(index, subindex));
      const raw = await grpc.getEmbeddedSchema(info.sourceModule);
      return { buffer: (raw as unknown as { buffer: ArrayBuffer }).buffer, contractName: info.name.value.replace(/^init_/, '') };
    })();
    p.catch(() => schemaCache.delete(k));
    schemaCache.set(k, p);
  }
  return p;
}

export const escrowAddress = () => {
  const d = requireDeployments();
  return sdk.ContractAddress.create(BigInt(d.contract.index), BigInt(d.contract.subindex));
};

/** Read-only call against the escrow contract, decoded with its embedded schema. */
export async function viewEscrow(entrypoint: string, params?: unknown, blockHash?: sdk.BlockHash.Type): Promise<any> {
  const addr = escrowAddress();
  const { buffer, contractName } = await schemaOf(addr.index, addr.subindex);
  const cn = sdk.ContractName.fromString(contractName);
  const ep = sdk.EntrypointName.fromString(entrypoint);
  const parameter = params === undefined ? undefined : sdk.serializeUpdateContractParameters(cn, ep, params, buffer);
  const res = await grpc.invokeContract({ contract: addr, method: sdk.ReceiveName.create(cn, ep), parameter }, blockHash);
  if (res.tag !== 'success') throw new Error(`${entrypoint} rejected: ${JSON.stringify(plain((res as any).reason))}`);
  if (!res.returnValue) return null;
  return plain(sdk.deserializeReceiveReturnValue(sdk.ReturnValue.toBuffer(res.returnValue).slice().buffer as ArrayBuffer, buffer, cn, ep));
}

// ---- CIS-8004 registry reads (real, at an explicit block) ----

const u64Hex = (n: number | bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b.toString('hex'); };
export const agentTokenId = u64Hex;

export type RegistryAgent = {
  token_id: string; owner_account: string; agent_uri: string | null; agent_wallet: string | null;
  metadata_hash: string | null; has_external_reference: boolean; status: string;
};
const some = <T>(v: any): T | null => (v && typeof v === 'object' && 'Some' in v ? v.Some[0] : null);
const hex = (a: number[] | string[] | null) => (a ? Buffer.from(a.map(Number)).toString('hex') : null);

export async function readRegistryAgent(agentId: number | bigint, block: sdk.BlockHash.Type): Promise<RegistryAgent | null> {
  const addr = sdk.ContractAddress.create(REGISTRY.index, REGISTRY.subindex);
  const { buffer } = await schemaOf(REGISTRY.index, REGISTRY.subindex);
  const t = Buffer.from(u64Hex(agentId), 'hex');
  const res = await grpc.invokeContract(
    { contract: addr, method: sdk.ReceiveName.fromString('CIS-8004.agentOf'), parameter: sdk.Parameter.fromBuffer(new Uint8Array([t.length, ...t]).buffer as ArrayBuffer) },
    block,
  );
  if (res.tag !== 'success' || !res.returnValue) throw new Error(`registry agentOf(${agentId}) failed`);
  const v: any = plain(sdk.deserializeReceiveReturnValue(sdk.ReturnValue.toBuffer(res.returnValue).slice().buffer as ArrayBuffer, buffer, sdk.ContractName.fromString('CIS-8004'), sdk.EntrypointName.fromString('agentOf')));
  const a = some<any>(v);
  if (!a) return null;
  return {
    token_id: a.token_id ?? u64Hex(agentId), owner_account: a.owner_account,
    agent_uri: some<string>(a.agent_uri), agent_wallet: some<string>(a.agent_wallet),
    metadata_hash: hex(some<string[]>(a.metadata_hash)), has_external_reference: some(a.external_reference) !== null,
    status: typeof a.status === 'object' ? Object.keys(a.status)[0] : String(a.status),
  };
}

export type AccountFacts = { address: string; balance_micro_ccd: string; nonce: number; credential_created_at: string | null; account_index: string };
export async function readAccount(address: string, block: sdk.BlockHash.Type): Promise<AccountFacts> {
  const info: any = await grpc.getAccountInfo(sdk.AccountAddress.fromBase58(address), block);
  const cred: any = Object.values(info.accountCredentials ?? {})[0];
  const createdAt = cred?.value?.contents?.policy?.createdAt ?? null;
  return {
    address, balance_micro_ccd: info.accountAmount.microCcdAmount.toString(), nonce: Number(info.accountNonce.nonce ?? info.accountNonce),
    credential_created_at: createdAt, account_index: String(info.accountIndex),
  };
}

// ---- sponsored transactions (Protocol 10 V1): sender signs, sponsor pays fee ----

export const signerOf = (role: Role) => sdk.buildBasicAccountSigner(roleKey(role));
const addressOf = (role: Role) => { const a = roleAddress(role); if (!a) throw new Error(`no address for ${role}`); return sdk.AccountAddress.fromBase58(a); };
export const roleAddr = (role: Role) => addressOf(role).address;

function jsonSafe(v: unknown): unknown {
  if (typeof v === 'bigint') return v > BigInt(Number.MAX_SAFE_INTEGER) ? v.toString() : Number(v);
  if (Array.isArray(v)) return v.map(jsonSafe);
  if (v && typeof v === 'object' && !(v instanceof Uint8Array)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, jsonSafe(x)]));
  return v;
}

/** Dry-run a contract update to size its energy; adds 25% headroom. */
async function estimateEnergy(sender: sdk.AccountAddress.Type, address: sdk.ContractAddress.Type, receiveName: sdk.ReceiveName.Type, parameter: sdk.Parameter.Type, amount: sdk.CcdAmount.Type) {
  const res = await grpc.invokeContract({ contract: address, method: receiveName, parameter, amount, invoker: sender });
  if (res.tag !== 'success') throw new Error(`${receiveName.value} would be rejected: ${JSON.stringify(plain((res as any).reason))}`);
  return sdk.Energy.create(((res.usedEnergy.value * 125n) / 100n) + 500n);
}

export type SignedUpdate = { json: any; entrypoint: string; sender: string };

/** Builds an unsigned sponsored V1 contract update (sponsor named, sponsor signature slot empty) for any sender account. */
export async function buildSponsoredUpdate(senderBase58: string, entrypoint: string, params: unknown, amountMicroCcd = 0n, expirySeconds = 240, target: sdk.ContractAddress.Type = escrowAddress()) {
  const addr = target;
  const { buffer, contractName } = await schemaOf(addr.index, addr.subindex);
  const cn = sdk.ContractName.fromString(contractName);
  const ep = sdk.EntrypointName.fromString(entrypoint);
  const message = sdk.serializeUpdateContractParameters(cn, ep, params, buffer);
  const sender = sdk.AccountAddress.fromBase58(senderBase58);
  const receiveName = sdk.ReceiveName.create(cn, ep);
  const amount = sdk.CcdAmount.fromMicroCcd(amountMicroCcd);
  const energy = await estimateEnergy(sender, addr, receiveName, message, amount);
  const nonce = await grpc.getNextAccountNonce(sender);
  return sdk.Transaction.updateContract({ amount, address: addr, receiveName, message } as any, energy)
    .addMetadata({ sender, nonce: nonce.nonce, expiry: sdk.TransactionExpiry.fromEpochSeconds(Math.floor(Date.now() / 1000) + expirySeconds) })
    .addSponsor(addressOf('sponsor'))
    .build();
}

/** Builds and sender-signs a sponsored V1 contract update. The sponsor signature slot stays empty. */
export async function signSponsoredUpdate(role: Role, entrypoint: string, params: unknown, amountMicroCcd = 0n, expirySeconds = 240, target: sdk.ContractAddress.Type = escrowAddress()): Promise<SignedUpdate> {
  const signable = await buildSponsoredUpdate(addressOf(role).address, entrypoint, params, amountMicroCcd, expirySeconds, target);
  const signed = await sdk.Transaction.sign(signable, signerOf(role));
  return { json: jsonSafe(sdk.Transaction.toJSON(signed)), entrypoint, sender: addressOf(role).address };
}

/** Unsigned transaction as JSON, for an outside signer: sdk.Transaction.signableFromJSON -> sign -> toJSON. */
export const unsignedJson = (signable: unknown) => jsonSafe(sdk.Transaction.toJSON(signable as any));

export type Settled = { hash: string; url: string; block: string; finalized: boolean; energy: string; events: unknown[] };

/** Sponsor signs, submits, and polls to finalization. Throws with the contract's reject reason on failure. */
export async function sponsorSubmit(signedJson: any, timeoutMs = 90_000): Promise<Settled> {
  const signable = sdk.Transaction.signableFromJSON(signedJson);
  const sponsored = await sdk.Transaction.sponsor(signable as any, signerOf('sponsor'));
  const hash = await grpc.sendTransaction(sdk.Transaction.finalize(sponsored as any));
  await grpc.waitForTransactionFinalization(hash, timeoutMs);
  const st: any = await grpc.getBlockItemStatus(hash);
  if (st.status !== 'finalized') throw new Error(`tx ${hash.toString()} reached ${st.status}, not finalized`);
  const s = st.outcome.summary;
  if (s.transactionType === 'failed') throw new Error(`tx ${hash.toString()} rejected on chain: ${JSON.stringify(plain(s.rejectReason))}`);
  return {
    hash: hash.toString(), url: txUrl(hash.toString()), block: st.outcome.blockHash.toString(), finalized: true,
    energy: String(s.energyCost), events: plain(s.events ?? []) as unknown[],
  };
}
