// Trustless read of the escrow job straight from a public Concordium testnet node (grpc-web), decoded in the browser with the contract's own schema.
import * as sdk from '@concordium/web-sdk';
const { ConcordiumGRPCWebClient } = sdk;
import deployments from '../../deployments.json';

export const NODE_URL = (import.meta.env.VITE_CCD_NODE as string | undefined) ?? 'https://grpc.testnet.concordium.com';
export const NODE_PORT = Number(import.meta.env.VITE_CCD_NODE_PORT ?? 20000);
const client = new ConcordiumGRPCWebClient(NODE_URL, NODE_PORT, { timeout: 30_000 });
const contract = sdk.ContractAddress.create(BigInt(deployments.contract.index), BigInt(deployments.contract.subindex));

export interface ChainJob { spec_hash: string; delivery_hash: string | null; evidence_hash: string | null; status: string }
export interface ChainRead { job: ChainJob; block_hash: string; block_height: number; node: string; contract: string }

const hex = (a: unknown) => (Array.isArray(a) ? a.map((n) => Number(n).toString(16).padStart(2, '0')).join('') : '');
const some = (v: any) => (v && typeof v === 'object' && 'Some' in v ? v.Some[0] : null);
const optHex = (v: any) => { const x = some(v); return x ? hex(x) : null; };
const plain = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x instanceof Uint8Array ? Array.from(x) : x)));

let schemaP: Promise<{ buffer: ArrayBuffer; name: string }> | null = null;
function schema() {
  return (schemaP ??= (async () => {
    const info = await client.getInstanceInfo(contract);
    const raw = await client.getEmbeddedSchema(info.sourceModule);
    return { buffer: (raw as unknown as { buffer: ArrayBuffer }).buffer, name: info.name.value.replace(/^init_/, '') };
  })().catch((e) => { schemaP = null; throw e; }));
}

/** view_job(job_id) at the last finalized block, read from the node. */
export async function readJobFromNode(jobId: number): Promise<ChainRead> {
  const { buffer, name } = await schema();
  const cn = sdk.ContractName.fromString(name);
  const ep = sdk.EntrypointName.fromString('view_job');
  const ci = await client.getConsensusStatus();
  const block = ci.lastFinalizedBlock;
  const bi = await client.getBlockInfo(block);
  const parameter = sdk.serializeUpdateContractParameters(cn, ep, jobId, buffer);
  const res = await client.invokeContract({ contract, method: sdk.ReceiveName.create(cn, ep), parameter }, block);
  if (res.tag !== 'success') throw new Error('view_job rejected by the contract: ' + JSON.stringify(plain((res as any).reason)));
  if (!res.returnValue) throw new Error('view_job returned nothing');
  const raw = plain(sdk.deserializeReceiveReturnValue(sdk.ReturnValue.toBuffer(res.returnValue).slice().buffer as ArrayBuffer, buffer, cn, ep));
  const j = some(raw);
  if (!j) throw new Error('job ' + jobId + ' does not exist on chain');
  return {
    job: { spec_hash: hex(j.spec_hash), delivery_hash: optHex(j.delivery_hash), evidence_hash: optHex(j.evidence_hash), status: Object.keys(j.status)[0] },
    block_hash: block.toString(), block_height: Number(bi.blockHeight), node: NODE_URL + ':' + NODE_PORT, contract: contract.index + ',' + contract.subindex,
  };
}
