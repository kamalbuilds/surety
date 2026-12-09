/**
 * Chain client for Surety: env + wallets, sponsored submit-and-finalize, schema-driven contract calls.
 * The sponsored-submit shape (sender signs, sponsor co-signs and pays) follows PugarHuda/kuasa packages/chain.
 */
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as sdk from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';
import { Transaction } from '@concordium/web-sdk/transactions';
import type { ConcordiumGRPCClient } from '@concordium/web-sdk';

export const ROOT = new URL('../../', import.meta.url);
export const TESTNET = {
  caip2: 'ccd:4221332d34e1694168c2a0c0b3fd0f27',
  grpc: { host: 'grpc.testnet.concordium.com', port: 20000 },
  explorer: 'https://ccdexplorer.io/testnet',
} as const;
export const REGISTRY = { index: 12802n, subindex: 0n };
export const CONTRACT_NAME = 'surety_escrow';
export const txLink = (hash: string) => `${TESTNET.explorer}/transaction/${hash}`;
export const contractLink = (index: bigint | number | string, sub: bigint | number | string = 0) => `${TESTNET.explorer}/instance/${index}/${sub}`;

export function connect(): ConcordiumGRPCClient {
  return new ConcordiumGRPCNodeClient(TESTNET.grpc.host, TESTNET.grpc.port, credentials.createSsl(), { timeout: 30_000 });
}

export function loadEnv(): Record<string, string> {
  const f = new URL('.env', ROOT);
  const out: Record<string, string> = {};
  if (existsSync(f)) for (const l of readFileSync(f, 'utf8').split('\n')) { const m = /^\s*([A-Z0-9_]+)=(.*)$/.exec(l); if (m) out[m[1]] = m[2].trim(); }
  return { ...out, ...(process.env as Record<string, string>) };
}

export type Role = 'buyer' | 'seller' | 'arbiter' | 'sponsor';
export type Wallet = { role: Role; address: sdk.AccountAddress.Type; base58: string; signer: sdk.AccountSigner };

export function wallet(role: Role): Wallet {
  const env = loadEnv();
  const R = role.toUpperCase();
  const base58 = env[`SURETY_${R}_ADDRESS`], key = env[`SURETY_${R}_KEY`];
  if (!base58 || !key) throw new Error(`SURETY_${R}_ADDRESS / _KEY missing from .env`);
  return { role, address: sdk.AccountAddress.fromBase58(base58), base58, signer: sdk.buildBasicAccountSigner(key) };
}

export type Deployments = {
  network: 'testnet';
  contract: { index: number; subindex: number };
  moduleRef: string;
  registry: { index: number; subindex: number };
  accounts: { buyer: string; seller: string; arbiter: string; sponsor: string };
  agents: { buyer_agent_id: number | null; seller_agent_id: number | null };
  [k: string]: unknown;
};
export const DEPLOYMENTS = new URL('deployments.json', ROOT);
export const loadDeployments = (): Deployments => JSON.parse(readFileSync(DEPLOYMENTS, 'utf8'));
export const SCHEMA = new URL('contracts/surety-escrow/schema/schema.bin', ROOT);
export const loadSchema = (): ArrayBuffer => { const b = readFileSync(SCHEMA); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };

export const sha256Hex = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
export const hexToBytes = (h: string): number[] => { const c = h.replace(/^0x/, ''); if (!/^[0-9a-f]{64}$/i.test(c)) throw new Error('expected 32-byte hex'); return [...Buffer.from(c, 'hex')]; };
export const bytesToHex = (b: number[]) => Buffer.from(b).toString('hex');

export type Submitted = { hash: string; summary: sdk.BlockItemSummaryInBlock; blockHash: string; sponsored: boolean };

/** Sign (sender, plus optional sponsor co-signing and paying the fee), submit, poll to finalization, throw if the tx did not succeed. */
export async function submit(grpc: ConcordiumGRPCClient, tx: Transaction.Builder, from: Wallet, sponsor?: Wallet): Promise<Submitted> {
  let hash: sdk.TransactionHash.Type;
  const header = { ...tx.header };
  for (let attempt = 0; ; attempt++) {
    const { nonce } = await grpc.getNextAccountNonce(from.address);
    const configured = new Transaction.Builder({ ...header }, tx.payload).addMetadata({ sender: from.address, nonce, expiry: sdk.TransactionExpiry.futureMinutes(10) });
    const signable = sponsor
      ? await Transaction.sponsor(await Transaction.sign(configured.addSponsor(sponsor.address).build(), from.signer) as Parameters<typeof Transaction.sponsor>[0], sponsor.signer)
      : await Transaction.sign(configured.build(), from.signer);
    try { hash = await grpc.sendTransaction(Transaction.finalize(signable)); break; } catch (e) {
      if (attempt >= 4 || !/duplicate nonce|nonce/i.test((e as Error).message)) throw e;
      await new Promise((r) => setTimeout(r, 1500 + Math.random() * 1500));
    }
  }
  const summary = await waitFinal(grpc, hash);
  const s = summary.summary as any;
  if (s.type !== 'accountTransaction' || s.transactionType === 'failed') throw new Error(`tx ${sdk.TransactionHash.toHexString(hash)} rejected: ${JSON.stringify(s.rejectReason ?? s, (_k, v) => typeof v === 'bigint' ? v.toString() : v)}`);
  return { hash: sdk.TransactionHash.toHexString(hash), summary, blockHash: sdk.BlockHash.toHexString(summary.blockHash), sponsored: !!sponsor };
}

/** Poll to finalization, riding out transient node errors (the public node answers INTERNAL / UNAVAILABLE now and then). */
export async function waitFinal(grpc: ConcordiumGRPCClient, hash: sdk.TransactionHash.Type, timeoutMs = 240_000): Promise<sdk.BlockItemSummaryInBlock> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      const st = await grpc.getBlockItemStatus(hash);
      if (st.status === 'finalized') return st.outcome;
    } catch (e) { if (Date.now() > end) throw e; }
    if (Date.now() > end) throw new Error(`tx ${sdk.TransactionHash.toHexString(hash)} not finalized in ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

export class Escrow {
  readonly grpc: ConcordiumGRPCClient;
  readonly address: sdk.ContractAddress.Type;
  readonly schema = loadSchema();
  constructor(grpc: ConcordiumGRPCClient = connect(), d: Deployments = loadDeployments()) {
    this.grpc = grpc;
    this.address = sdk.ContractAddress.create(BigInt(d.contract.index), BigInt(d.contract.subindex));
  }

  private param(entry: string, value: unknown) {
    return sdk.serializeUpdateContractParameters(sdk.ContractName.fromStringUnchecked(CONTRACT_NAME), sdk.EntrypointName.fromStringUnchecked(entry), value, this.schema);
  }

  /** Read-only call (dry run against the last finalized block): returns the decoded return value. */
  async view(entry: string, value?: unknown): Promise<any> {
    const r = await this.grpc.invokeContract({
      contract: this.address,
      method: sdk.ReceiveName.fromString(`${CONTRACT_NAME}.${entry}`),
      parameter: value === undefined ? undefined : this.param(entry, value),
    });
    if (r.tag !== 'success' || !r.returnValue) throw new Error(`${entry} failed: ${JSON.stringify(r, (_k, v) => typeof v === 'bigint' ? v.toString() : v)}`);
    return sdk.deserializeReceiveReturnValue(sdk.ReturnValue.toBuffer(r.returnValue) as unknown as ArrayBuffer, this.schema, sdk.ContractName.fromStringUnchecked(CONTRACT_NAME), sdk.EntrypointName.fromStringUnchecked(entry));
  }

  /** Dry-run an update from `from` first so a guard failure surfaces as a readable error before any fee is spent. */
  async call(entry: string, value: unknown, from: Wallet, opts: { sponsor?: Wallet; amountMicro?: bigint } = {}): Promise<Submitted & { events: any[] }> {
    const parameter = this.param(entry, value);
    const amount = sdk.CcdAmount.fromMicroCcd(opts.amountMicro ?? 0n);
    const method = sdk.ReceiveName.fromString(`${CONTRACT_NAME}.${entry}`);
    const dry = await this.grpc.invokeContract({ contract: this.address, method, parameter, amount, invoker: from.address });
    if (dry.tag !== 'success') throw new Error(`${entry} would be rejected: ${JSON.stringify(dry, (_k, v) => typeof v === 'bigint' ? v.toString() : v)}`);
    const energy = sdk.Energy.create(dry.usedEnergy.value + 2_000n);
    const tx = Transaction.updateContract({ amount, address: this.address, receiveName: method, message: parameter }, energy) as Transaction.Builder;
    const r = await submit(this.grpc, tx, from, opts.sponsor);
    return { ...r, events: this.events(r.summary) };
  }

  events(summary: sdk.BlockItemSummaryInBlock): any[] {
    const s = summary.summary as any;
    const out: any[] = [];
    for (const ev of s.events ?? []) {
      if (ev.tag !== 'Updated') continue;
      if (ev.address.index !== this.address.index) continue;
      for (const e of ev.events ?? []) out.push(sdk.deserializeContractEvent(e, this.schema, sdk.ContractName.fromStringUnchecked(CONTRACT_NAME)));
    }
    return out;
  }
}

export const sponsorOf = (): Wallet => wallet('sponsor');
