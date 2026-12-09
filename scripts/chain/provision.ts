/**
 * Headless Concordium testnet identity + account provisioning (no browser, no human).
 * Random seed -> identity request to the testnet identity provider -> identity object -> account credentials
 * deployed from that identity -> CCD from the wallet-proxy testnet drop.
 * Approach adapted from PugarHuda/kuasa scripts/lib/identity.ts.
 * Identity state (seed, identity object) lives in keys/ (gitignored); account keys are written to .env.
 * Run: pnpm provision
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, chmodSync } from 'node:fs';
import * as sdk from '@concordium/web-sdk';
import type { ConcordiumGRPCClient } from '@concordium/web-sdk';
import { connect, ROOT } from './lib.ts';

const WP = 'https://wallet-proxy.testnet.concordium.com';
const IP_INDEX = 0;
const KEYS = new URL('keys/', ROOT);
const ENV = new URL('.env', ROOT);

type Attributes = { dob: string; countryOfResidence: string; nationality: string; firstName: string; lastName: string };
type Profile = { name: string; seed: string; attributes: Attributes; idObject?: any; accounts: { credNumber: number; credId: string; address: string; key: string; credTx?: string }[] };

const pfile = (n: string) => new URL(`${n}.json`, KEYS);
const save = (p: Profile) => { mkdirSync(KEYS, { recursive: true }); writeFileSync(pfile(p.name), JSON.stringify(p, null, 2)); chmodSync(pfile(p.name), 0o600); };
const log = (...a: unknown[]) => console.log('[provision]', ...a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function ipAndArs(grpc: ConcordiumGRPCClient) {
  const provs: any[] = await (await fetch(`${WP}/v1/ip_info`)).json() as any;
  const ip = provs.find((x: any) => x.ipInfo?.ipIdentity === IP_INDEX);
  const ars: any[] = [];
  for await (const a of grpc.getAnonymityRevokers()) ars.push(a);
  return { ip, arsInfos: Object.fromEntries(ars.map((a) => [String(a.arIdentity), a])), arThreshold: ars.length, gp: await grpc.getCryptographicParameters() };
}

async function issueIdentity(grpc: ConcordiumGRPCClient, p: Profile) {
  const { ip, arsInfos, arThreshold, gp } = await ipAndArs(grpc);
  const req = sdk.createIdentityRequest({ ipInfo: ip.ipInfo, globalContext: gp, arsInfos, arThreshold, seed: p.seed, net: 'Testnet', identityIndex: 0 } as any);
  let url = `${ip.metadata.issuanceStart}?${new URLSearchParams({ scope: 'identity', response_type: 'code', redirect_uri: 'http://localhost/surety', state: JSON.stringify({ idObjectRequest: req }) })}`;
  let page = '';
  for (let hop = 0; hop < 6; hop++) {
    const r = await fetch(url, { redirect: 'manual' });
    if (r.status === 200) { page = await r.text(); break; }
    const loc = r.headers.get('location');
    if (!loc) throw new Error(`identity provider: unexpected ${r.status}`);
    url = new URL(loc, url).toString();
  }
  const fields: Record<string, string> = {};
  for (const m of page.matchAll(/<input[^>]*>/gi)) {
    const name = /name="([^"]+)"/.exec(m[0])?.[1];
    if (name && name !== 'fail') fields[name] = /value="([^"]*)"/.exec(m[0])?.[1] ?? '';
  }
  Object.assign(fields, { expiry: '2030-12' }, p.attributes);
  const action = new URL(/action="([^"]+)"/.exec(page)![1], url).toString();
  let next = (await fetch(action, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) })).headers.get('location');
  let codeUri: string | undefined;
  for (let hop = 0; hop < 6 && next && !codeUri; hop++) {
    codeUri = decodeURIComponent(next).match(/code_uri=(https?:\/\/[^\s&#]+)/)?.[1];
    if (!codeUri) next = (await fetch(new URL(next, action), { redirect: 'manual' })).headers.get('location');
  }
  if (!codeUri) throw new Error('identity provider did not return a code_uri');
  for (let i = 0; i < 40; i++) {
    const s: any = await (await fetch(codeUri)).json().catch(() => ({ status: 'pending' }));
    if (s.status === 'done') { p.idObject = s.token.identityObject; save(p); log(p.name, 'identity issued'); return; }
    if (s.status === 'error') throw new Error(`identity issuance failed: ${JSON.stringify(s)}`);
    await sleep(3000);
  }
  throw new Error('identity not issued in time');
}

async function deployAccount(grpc: ConcordiumGRPCClient, p: Profile, credNumber: number) {
  const { ip, arsInfos, gp } = await ipAndArs(grpc);
  const wallet = sdk.ConcordiumHdWallet.fromHex(p.seed, 'Testnet');
  const key = wallet.getAccountSigningKey(IP_INDEX, 0, credNumber).toString('hex');
  const expiry = sdk.TransactionExpiry.fromDate(new Date(Date.now() + 30 * 60_000));
  const cdt = sdk.createCredentialPayload({
    ipInfo: { ...ip.ipInfo, ipRealName: ip.ipInfo.ipDescription?.name ?? 'Concordium testnet IP' },
    globalContext: gp, arsInfos, idObject: p.idObject.value ?? p.idObject, revealedAttributes: [],
    credNumber, seedAsHex: p.seed, net: 'Testnet', identityIndex: 0,
  } as any, expiry);
  const sig = await sdk.signCredentialTransaction(cdt, key);
  const credId: string = (cdt.unsignedCdi as any).values?.credId ?? (cdt.unsignedCdi as any).credId;
  const address = sdk.AccountAddress.toBase58(sdk.getAccountAddress(credId));
  const acc = { credNumber, credId, address, key, credTx: undefined as string | undefined };
  p.accounts.push(acc); save(p);
  const hash = await grpc.sendCredentialDeploymentTransaction(sdk.serializeCredentialDeploymentPayload([sig], cdt), expiry);
  acc.credTx = sdk.TransactionHash.toHexString(hash); save(p);
  await grpc.waitForTransactionFinalization(hash);
  log(p.name, `account #${credNumber}`, address, 'tx', acc.credTx);
}

async function balance(grpc: ConcordiumGRPCClient, address: string): Promise<bigint> {
  const info = await grpc.getAccountInfo(sdk.AccountAddress.fromBase58(address)).catch(() => null);
  return info ? BigInt(info.accountAmount.microCcdAmount) : 0n;
}

async function drip(grpc: ConcordiumGRPCClient, address: string) {
  if ((await balance(grpc, address)) > 0n) return;
  const r: any = await (await fetch(`${WP}/v0/testnetGTUDrop/${address}`, { method: 'PUT' })).json().catch(() => ({}));
  if (!r.submissionId) { log('drop refused for', address, JSON.stringify(r)); return; }
  await grpc.waitForTransactionFinalization(sdk.TransactionHash.fromHexString(r.submissionId));
  log('funded', address, Number(await balance(grpc, address)) / 1e6, 'CCD', 'tx', r.submissionId);
}

async function provision(grpc: ConcordiumGRPCClient, name: string, attributes: Attributes, accountCount: number): Promise<Profile> {
  const p: Profile = existsSync(pfile(name)) ? JSON.parse(readFileSync(pfile(name), 'utf8'))
    : { name, seed: Buffer.from(crypto.getRandomValues(new Uint8Array(64))).toString('hex'), attributes, accounts: [] };
  save(p);
  if (!p.idObject) await issueIdentity(grpc, p);
  for (let n = 0; n < accountCount; n++) {
    if (!p.accounts.find((a) => a.credNumber === n)) await deployAccount(grpc, p, n);
    const a = p.accounts.find((x) => x.credNumber === n)!;
    if (a.credTx && (await balance(grpc, a.address)) === 0n) await grpc.waitForTransactionFinalization(sdk.TransactionHash.fromHexString(a.credTx)).catch(() => undefined);
    await drip(grpc, a.address);
  }
  return p;
}

const grpc = connect();
const cast: [string, Attributes, number][] = [
  ['buyer', { firstName: 'Surety', lastName: 'Buyer', dob: '19900415', countryOfResidence: 'DK', nationality: 'DK' }, 1],
  ['seller', { firstName: 'Surety', lastName: 'Seller', dob: '19880612', countryOfResidence: 'NL', nationality: 'NL' }, 1],
  ['operator', { firstName: 'Surety', lastName: 'Operator', dob: '19800101', countryOfResidence: 'DE', nationality: 'DE' }, 2], // #0 arbiter, #1 sponsor
];
const roles: Record<string, string> = { 'buyer:0': 'BUYER', 'seller:0': 'SELLER', 'operator:0': 'ARBITER', 'operator:1': 'SPONSOR' };
const env = existsSync(ENV) ? readFileSync(ENV, 'utf8') : '';
const lines: string[] = [];
for (const [name, attrs, count] of cast) {
  const p = await provision(grpc, name, attrs, count);
  for (const a of p.accounts) {
    const role = roles[`${name}:${a.credNumber}`];
    if (!role) continue;
    if (!env.includes(`SURETY_${role}_ADDRESS=`)) lines.push(`SURETY_${role}_ADDRESS=${a.address}`, `SURETY_${role}_KEY=${a.key}`);
    console.log(role, a.address, Number(await balance(grpc, a.address)) / 1e6, 'CCD');
  }
}
if (lines.length) { appendFileSync(ENV, (env && !env.endsWith('\n') ? '\n' : '') + lines.join('\n') + '\n'); }
chmodSync(ENV, 0o600);
process.exit(0);
