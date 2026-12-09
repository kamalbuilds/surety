/**
 * Register the buyer and seller agents in the CIS-8004 Agent Registry <12802,0> with a card that carries the
 * Verified by Concordium badge extension, then check the badge with the registry's public badge-check service.
 * Cards are published as public GitHub gists (raw URL); the on-chain metadata_hash is sha256 of the served bytes.
 * Idempotent: an agent id already in deployments.json is not registered again.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as sdk from '@concordium/web-sdk';
import { Transaction } from '@concordium/web-sdk/transactions';
import { connect, wallet, submit, loadDeployments, DEPLOYMENTS, REGISTRY, TESTNET, sha256Hex, hexToBytes, txLink, type Role, type Wallet } from './lib.ts';

const grpc = connect();
const sponsor = wallet('sponsor');
const registry = sdk.ContractAddress.create(REGISTRY.index, REGISTRY.subindex);
const CCD = TESTNET.caip2;
const CARDS = new URL('../../agent-cards/', import.meta.url);

const info = await grpc.getInstanceInfo(registry);
const regSchema = ((await grpc.getEmbeddedSchema(info.sourceModule)) as any).buffer as ArrayBuffer;
const CN = sdk.ContractName.fromStringUnchecked('CIS-8004');
const regParam = (entry: string, v: unknown) => sdk.serializeTypeValue(v, sdk.getUpdateContractParameterSchema(regSchema, CN, sdk.EntrypointName.fromStringUnchecked(entry)).buffer as ArrayBuffer);

const tokenB58 = (idHex: string) => sdk.tokenAddressToBase58({ contract: registry, id: idHex });
// must-fail guard: the encoding reproduces the badge service's id for agent 1565 (a live Verified agent)
if (tokenB58('1d06000000000000') !== 'JyP9USAeM9wq5pCT1iDJi') throw new Error('token address encoding does not match the registry badge service');

type Spec = { role: Role; name: string; description: string; skills: string[] };
const specs: Spec[] = [
  { role: 'buyer', name: 'Surety Buyer Agent', description: 'Buyer agent: hires paid agent work through the Surety escrow, verifies each delivery against the job spec and the on-chain delivery hash, then approves or contests. Concordium testnet.', skills: ['escrow-buyer', 'delivery-verification'] },
  { role: 'seller', name: 'Surety Counterparty Brief Seller', description: 'Seller agent: sells a counterparty brief on a Concordium testnet agent or account (registry entry, balance and age, recent transactions, read live over gRPC at a block height) and anchors its sha256 on-chain as the delivery hash. Concordium testnet.', skills: ['counterparty-brief', 'escrow-seller'] },
];

const d: any = loadDeployments();
const ccdAcct = (b58: string) => `${CCD}:${b58}`;
const fetchText = async (url: string) => { const r = await fetch(url, { cache: 'no-store' }); if (!r.ok) throw new Error(`GET ${url} -> ${r.status}`); return Buffer.from(await r.arrayBuffer()); };

async function registerOne(s: Spec, w: Wallet) {
  const key = `${s.role}_agent_id`;
  if (d.agents[key] != null) { console.log(s.role, 'already registered as', d.agents[key]); return; }
  // 1. dry-run to learn the token id this registration will get
  const probe = regParam('register', { agent_uri: { None: [] }, metadata_hash: { None: [] }, external_reference: { None: [] }, initial_metadata: [] });
  const dry = await grpc.invokeContract({ contract: registry, method: sdk.ReceiveName.fromString('CIS-8004.register'), parameter: probe, invoker: w.address });
  if (dry.tag !== 'success' || !dry.returnValue) throw new Error('register dry-run failed');
  const ret = new Uint8Array(sdk.ReturnValue.toBuffer(dry.returnValue));
  const tokenHex = Buffer.from(ret.subarray(1, 1 + ret[0])).toString('hex');
  const agentId = Number(Buffer.from(tokenHex, 'hex').readBigUInt64LE(0));
  // 2. card with the badge extension, published at a public URL; the hash is of the bytes as served
  const card = {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: s.name,
    description: s.description,
    version: '1.0.0',
    active: true,
    skills: s.skills,
    services: [{ name: 'surety-escrow', endpoint: `${CCD}:${d.contract.index}.${d.contract.subindex}`, version: '1' }],
    capabilities: {
      extensions: [{
        uri: 'https://docs.concordium.com/a2a-extensions/concordium-badge/v1',
        description: 'Verified by Concordium badge: on-chain agent identity in a CIS-8004 registry',
        required: false,
        params: {
          tokenAddress: `${CCD}/cis-2:${tokenB58(tokenHex)}`,
          owner: { account: ccdAcct(w.base58) },
          agentWallet: ccdAcct(w.base58),
          contracts: { cis8004: `${CCD}:${REGISTRY.index}.${REGISTRY.subindex}`, cis8: `${CCD}:12801.0` },
          verify: 'Resolve tokenAddress via CIS-8004 agent_of; confirm owner + status=Active + card SHA-256 == metadata_hash.',
          verification: {
            service: 'Concordium Agent Registry',
            verifyUrl: `https://agent-registry-mcp.concordium.com/v1/badge-check/${tokenB58(tokenHex)}`,
            mcp: 'https://agent-registry-mcp.concordium.com/mcp',
            docs: 'https://docs.concordium.com/en/mainnet/technical-reference/agent-registry/concordium-badge.html',
          },
        },
      }],
    },
    registrations: [{ agentId, agentRegistry: `${CCD}:${REGISTRY.index}.${REGISTRY.subindex}` }],
  };
  const body = JSON.stringify(card, null, 2) + '\n';
  mkdirSync(CARDS, { recursive: true });
  const local = new URL(`${s.role}.json`, CARDS);
  writeFileSync(local, body);
  const gist = execFileSync('gh', ['gist', 'create', '--public', '--desc', `Surety ${s.role} agent card (CIS-8004 #${agentId})`, local.pathname], { encoding: 'utf8' }).trim().split('\n').pop()!;
  const gistId = gist.split('/').pop()!;
  const rawUrl = `https://gist.githubusercontent.com/kamalbuilds/${gistId}/raw/${s.role}.json`;
  const served = await fetchText(rawUrl);
  const cardHash = sha256Hex(served);
  if (cardHash !== sha256Hex(body)) throw new Error(`served card differs from local card at ${rawUrl}`);
  // 3. register with uri + sha256 (sender = the agent's owner, the sponsor pays the fee)
  const param = regParam('register', { agent_uri: { Some: [rawUrl] }, metadata_hash: { Some: [hexToBytes(cardHash)] }, external_reference: { None: [] }, initial_metadata: [] });
  const dry2 = await grpc.invokeContract({ contract: registry, method: sdk.ReceiveName.fromString('CIS-8004.register'), parameter: param, invoker: w.address });
  if (dry2.tag !== 'success') throw new Error('register dry-run (with card) failed');
  const tx = Transaction.updateContract({ amount: sdk.CcdAmount.zero(), address: registry, receiveName: sdk.ReceiveName.fromString('CIS-8004.register'), message: param }, sdk.Energy.create(dry2.usedEnergy.value + 3_000n)) as Transaction.Builder;
  const r = await submit(grpc, tx, w, sponsor);
  // 4. post-condition: the registry now answers for the agent with this owner, status Active and our hash
  const after: any = await (await fetch(`https://agent-registry-mcp.concordium.com/v1/badge-check/${tokenB58(tokenHex)}`)).json();
  console.log(s.role, 'agent', agentId, 'token', tokenB58(tokenHex), 'tx', r.hash, txLink(r.hash));
  console.log('  badge-check:', JSON.stringify({ badge_valid: after.badge_valid, issues: after.issues, on_chain: after.on_chain, card_sha256: after.card_sha256 }));
  if (!after.badge_valid || after.on_chain?.owner_account !== w.base58 || after.on_chain?.status !== 'Active' || after.card_sha256 !== cardHash) throw new Error(`badge check failed for ${s.role}: ${JSON.stringify(after)}`);
  d.agents[key] = agentId;
  d.agentCards = { ...(d.agentCards ?? {}), [s.role]: { url: rawUrl, sha256: cardHash, token: tokenB58(tokenHex), registerTx: r.hash, badgeCheck: `https://agent-registry-mcp.concordium.com/v1/badge-check/${tokenB58(tokenHex)}` } };
  writeFileSync(DEPLOYMENTS, JSON.stringify(d, null, 2) + '\n');
}

for (const s of specs) await registerOne(s, wallet(s.role));
process.exit(0);
