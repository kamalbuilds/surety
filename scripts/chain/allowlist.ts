/**
 * Puts the Surety buyer and seller accounts on the EUDemo allow list, the way Concordium's allowlist dApp does with a
 * browser wallet: prove EU nationality (Web3Id V0 account-credential proof from the account's own identity), have
 * Concordium's web3id verifier check it, then ask the distribution backend to allow-list the account and send test EUDemo.
 * Approach adapted from PugarHuda/kuasa scripts/allowlist.ts. Idempotent: skips accounts that already hold the token.
 * Run: pnpm exec tsx allowlist.ts [buyer|seller ...]
 */
import { readFileSync } from 'node:fs';
import * as sdk from '@concordium/web-sdk';
import { getVerifiablePresentation } from '@concordium/web-sdk/wasm';
import { connect, ROOT, txLink } from './lib.ts';

const VERIFIER = 'https://web3id-verifier.testnet.concordium.com';
const BACKEND = 'https://allowlistapi.testnet.concordium.com';
export const TOKEN = 'EUDemo';
const EU = ['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK'];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const grpc = connect();

export async function tokenBalance(address: string, token = TOKEN) {
  const info: any = await grpc.getAccountInfo(sdk.AccountAddress.fromBase58(address));
  const t = info.accountTokens?.find((x: any) => String(x.id) === token);
  return t ? BigInt(String(t.state.balance.value)) : 0n;
}

async function allowList(name: string) {
  const p = JSON.parse(readFileSync(new URL(`keys/${name}.json`, ROOT), 'utf8'));
  const acc = p.accounts[0];
  if ((await tokenBalance(acc.address)) > 0n) { console.log(name, acc.address, 'already holds', TOKEN); return; }
  const values: Record<string, string> = (p.idObject.value ?? p.idObject).attributeList.chosenAttributes;
  const hd = sdk.ConcordiumHdWallet.fromHex(p.seed, 'Testnet');
  const randomness = Object.fromEntries(Object.keys(values).map((k) => [k, hd.getAttributeCommitmentRandomness(0, 0, acc.credNumber, sdk.AttributesKeys[k as keyof typeof sdk.AttributesKeys]).toString('hex')]));
  const presentation = getVerifiablePresentation({
    request: {
      challenge: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex'),
      credentialStatements: [{ id: sdk.createAccountDID('Testnet', acc.credId), statement: [{ type: sdk.StatementTypes.AttributeInSet, attributeTag: 'nationality', set: EU }] as any }],
    },
    globalContext: await grpc.getCryptographicParameters(),
    commitmentInputs: [{ type: 'account', issuer: 0, values, randomness }],
  });
  const v = await fetch(`${VERIFIER}/v0/verify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: presentation.toString() });
  if (!v.ok) throw new Error(`${name}: verifier rejected the proof: ${v.status} ${await v.text()}`);
  console.log(name, 'EU nationality proof verified');
  const start = await fetch(`${BACKEND}/token-distribution/distribute`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userAccount: acc.address, tokenId: TOKEN }) });
  if (!start.ok) throw new Error(`${name}: distribution refused: ${start.status} ${await start.text()}`);
  const { processId } = (await start.json()) as { processId: string };
  for (let i = 0; i < 60; i++) {
    const s: any = await (await fetch(`${BACKEND}/token-distribution/status/${processId}`)).json();
    if (s.status === 'completed') { const h = s.result?.transactionHash; console.log(name, 'allow-listed + funded', h ? txLink(h) : '', 'balance', String(await tokenBalance(acc.address))); return; }
    if (s.status === 'failed') throw new Error(`${name}: distribution failed: ${s.error}`);
    await sleep(5000);
  }
  throw new Error(`${name}: distribution still pending after 5 minutes`);
}

for (const name of process.argv.slice(2).length ? process.argv.slice(2) : ['buyer', 'seller']) await allowList(name);
process.exit(0);
