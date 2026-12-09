/** Deploy the module, init the escrow against the CIS-8004 registry, write deployments.json. Idempotent. */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import * as sdk from '@concordium/web-sdk';
import { Transaction } from '@concordium/web-sdk/transactions';
import { connect, wallet, submit, loadSchema, DEPLOYMENTS, REGISTRY, CONTRACT_NAME, txLink, contractLink, type Deployments } from './lib.ts';

const CONTEST_WINDOW_MS = 300_000;
const grpc = connect();
const arbiter = wallet('arbiter');
const sponsor = wallet('sponsor');
const buyer = wallet('buyer');
const seller = wallet('seller');
const source = new Uint8Array(readFileSync(new URL('../../contracts/surety-escrow/release/module.wasm.v1', import.meta.url)));

const prior: Partial<Deployments> & { txs?: Record<string, string> } = existsSync(DEPLOYMENTS) ? JSON.parse(readFileSync(DEPLOYMENTS, 'utf8')) : {};
const txs = prior.txs ?? {};
const save = (d: any) => writeFileSync(DEPLOYMENTS, JSON.stringify(d, (_k, v) => typeof v === 'bigint' ? Number(v) : v, 2) + '\n');

let moduleRef = prior.moduleRef;
if (!moduleRef) {
  const r = await submit(grpc, Transaction.deployModule({ source }) as Transaction.Builder, arbiter, sponsor);
  const s: any = r.summary.summary;
  moduleRef = String(s.moduleDeployed?.contents ?? s.moduleDeployed);
  txs.deployModule = r.hash;
  console.log('module', moduleRef, txLink(r.hash));
}
let contract = prior.contract;
if (!contract && txs.init) {
  const st: any = await grpc.getBlockItemStatus(sdk.TransactionHash.fromHexString(txs.init));
  const addr = st.outcome.summary.contractInitialized.address;
  contract = { index: Number(addr.index), subindex: Number(addr.subindex) };
}
if (!contract) {
  const param = sdk.serializeInitContractParameters(sdk.ContractName.fromStringUnchecked(CONTRACT_NAME), {
    registry: { index: Number(REGISTRY.index), subindex: Number(REGISTRY.subindex) },
    arbiter: arbiter.base58,
    contest_window_ms: CONTEST_WINDOW_MS,
  }, loadSchema());
  const tx = Transaction.initContract({ amount: sdk.CcdAmount.zero(), moduleRef: sdk.ModuleReference.fromHexString(moduleRef), initName: sdk.InitName.fromStringUnchecked(CONTRACT_NAME), param }, sdk.Energy.create(30_000)) as Transaction.Builder;
  const r = await submit(grpc, tx, arbiter, sponsor);
  const s: any = r.summary.summary;
  const addr = s.contractInitialized.address;
  contract = { index: Number(addr.index), subindex: Number(addr.subindex) };
  txs.init = r.hash;
  console.log('contract', contract, txLink(r.hash), contractLink(contract.index, contract.subindex));
}
save({
  network: 'testnet',
  contract,
  moduleRef,
  registry: { index: Number(REGISTRY.index), subindex: Number(REGISTRY.subindex) },
  accounts: { buyer: buyer.base58, seller: seller.base58, arbiter: arbiter.base58, sponsor: sponsor.base58 },
  agents: prior.agents ?? { buyer_agent_id: null, seller_agent_id: null },
  contestWindowMs: CONTEST_WINDOW_MS,
  explorer: { contract: contractLink(contract.index, contract.subindex), registry: contractLink(Number(REGISTRY.index), 0) },
  txs,
});
console.log('deployments.json written');
process.exit(0);
