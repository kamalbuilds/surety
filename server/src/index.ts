import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { PORT, ROOT, loadDeployments, roleAddress, type Role } from './env.ts';
import { grpc, plain, requireDeployments, sponsorSubmit, schemaOf, escrowAddress, readRegistryAgent, contractUrl, accountUrl, txUrl } from './chain.ts';
import { listJobs, getJob, getReputation, getConfig } from './escrow.ts';
import { jobs, briefs } from './store.ts';
import { sellerCard, sellerAcceptQuote, sellerTick, validateSpec, arbiterDecide, startRun, runs, type Fault } from './agents.ts';
import { buildSellerPaywall, QUOTE_ROUTE } from './x402.ts';
import { canonical, hashOf } from './canon.ts';

const ALLOWED = new Set(['open_job', 'deliver', 'approve', 'contest', 'release', 'refund_undelivered', 'decide']);
const WEB = ROOT + 'web/dist';
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json', '.txt': 'text/plain' };

class HttpError extends Error { status: number; constructor(status: number, msg: string) { super(msg); this.status = status; } }

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) { n += (c as Buffer).length; if (n > 256_000) throw new HttpError(413, 'body too large'); chunks.push(c as Buffer); }
  return Buffer.concat(chunks).toString('utf8');
}
const parseJson = (s: string) => { try { return s ? JSON.parse(s) : {}; } catch { throw new HttpError(400, 'invalid JSON body'); } };

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const isStr = typeof body === 'string';
  res.writeHead(status, { 'content-type': isStr ? 'text/plain; charset=utf-8' : 'application/json', 'access-control-allow-origin': '*', 'access-control-expose-headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE', ...headers });
  res.end(isStr ? body : JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
}

/** The sponsor pays fees only for the escrow contract's own entrypoints, from the three agent accounts. */
async function sponsorPolicy(tx: any) {
  const d = requireDeployments();
  const { contractName } = await schemaOf(escrowAddress().index, escrowAddress().subindex);
  if (tx?.version !== 1) throw new HttpError(400, 'only V1 sponsored transactions');
  const agents = (['buyer', 'seller', 'arbiter'] as Role[]).map((r) => roleAddress(r));
  if (!agents.includes(tx.header?.sender)) throw new HttpError(403, 'sender is not a Surety agent account');
  const sponsor = tx.header?.sponsor?.account ?? tx.header?.sponsor?.address;
  if (sponsor !== roleAddress('sponsor')) throw new HttpError(403, 'transaction does not name the Surety sponsor');
  const p = tx.payload;
  if (p?.type !== 'update' && p?.type !== 'updateContract') throw new HttpError(403, 'only contract updates are sponsored');
  if (String(p.address?.index) !== String(d.contract.index) || String(p.address?.subindex) !== String(d.contract.subindex)) throw new HttpError(403, 'not the Surety escrow contract');
  const ep = String(p.receiveName ?? '').split('.');
  if (ep[0] !== contractName || !ALLOWED.has(ep[1])) throw new HttpError(403, `entrypoint ${p.receiveName} is not sponsored`);
  if (Number(tx.header?.executionEnergyAmount) > 100_000) throw new HttpError(403, 'energy limit too high');
  if (Number(tx.header?.expiry) > Math.floor(Date.now() / 1000) + 900) throw new HttpError(403, 'expiry too far');
}

let paywall: Awaited<ReturnType<typeof buildSellerPaywall>> | null = null;
const getPaywall = async () => (paywall ??= await buildSellerPaywall());

async function handleQuote(req: IncomingMessage, res: ServerResponse, url: URL) {
  const spec = validateSpec(parseJson(await readBody(req)));
  const pw = await getPaywall();
  const h = (n: string) => { const v = req.headers[n.toLowerCase()]; return Array.isArray(v) ? v[0] : v; };
  const adapter = {
    getHeader: h, getMethod: () => 'POST', getPath: () => url.pathname, getUrl: () => `${url.origin}${url.pathname}`,
    getAcceptHeader: () => h('accept') ?? '', getUserAgent: () => h('user-agent') ?? '', getBody: () => spec,
  };
  const result = await pw.processHTTPRequest({ adapter, path: url.pathname, method: 'POST', paymentHeader: h('payment-signature') ?? h('x-payment') });
  const out = (r: any) => send(res, r.status, r.body ?? '', r.headers ?? {});
  if (result.type === 'payment-error') return out(result.response);
  if (result.type === 'no-payment-required') throw new HttpError(500, 'quote route is not priced');
  const settled = await pw.processSettlement(result.paymentPayload, result.paymentRequirements, result.declaredExtensions);
  if (!settled.success) return out((settled as any).response);
  const terms = await sellerAcceptQuote(spec, { tx: settled.transaction, url: txUrl(settled.transaction), payer: settled.payer ?? null });
  send(res, 200, terms, settled.headers);
}

async function route(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const m = req.method ?? 'GET';
  const p = url.pathname;
  if (m === 'OPTIONS') return send(res, 204, '', { 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type, payment-signature, x-payment' });

  if (m === 'GET' && p === '/api/health') {
    const d = loadDeployments();
    const bi = await grpc.getBlockInfo();
    const out: any = { ok: true, network: 'concordium-testnet', block_height: Number(bi.blockHeight), deployed: !!d, contract: d?.contract ?? null, contract_url: d ? contractUrl(d.contract.index, d.contract.subindex) : null, registry: '12802,0', x402_quote_route: QUOTE_ROUTE };
    if (d) {
      out.agents = d.agents;
      const sponsor = roleAddress('sponsor');
      if (sponsor) out.sponsor = { address: sponsor, url: accountUrl(sponsor), balance_micro_ccd: (await grpc.getAccountInfo(sdkAddr(sponsor))).accountAmount.microCcdAmount.toString() };
    }
    return send(res, 200, out);
  }
  if (m === 'GET' && p === '/api/seller/card') return send(res, 200, await sellerCard());
  if (m === 'POST' && p === '/api/seller/quote') return handleQuote(req, res, url);
  let mm: RegExpExecArray | null;
  if (m === 'GET' && (mm = /^\/api\/seller\/briefs\/([0-9a-f]{64})$/.exec(p))) {
    const b = briefs.get(mm[1]);
    return b ? send(res, 200, b) : send(res, 404, { error: 'no brief with that hash' });
  }
  if (m === 'POST' && p === '/api/sponsor') {
    const { signed } = parseJson(await readBody(req));
    await sponsorPolicy(signed);
    try { return send(res, 200, await sponsorSubmit(signed)); } catch (e: any) { throw new HttpError(422, e.message); }
  }
  if (m === 'GET' && p === '/api/jobs') {
    const list = await listJobs();
    return send(res, 200, { contract: requireDeployments().contract, jobs: list.map((j) => ({ ...j, scenario: jobs.get(j.job_id)?.scenario ?? null, explorer: contractUrl(requireDeployments().contract.index, requireDeployments().contract.subindex) })) });
  }
  if (m === 'GET' && (mm = /^\/api\/jobs\/(\d+)$/.exec(p))) {
    const id = Number(mm[1]);
    const job = await getJob(id);
    if (!job) throw new HttpError(404, `job ${id} not found on chain`);
    const meta = jobs.get(id);
    return send(res, 200, {
      job, chain_url: contractUrl(requireDeployments().contract.index, requireDeployments().contract.subindex),
      spec: meta?.spec ?? null, spec_hash: job.spec_hash, brief: meta?.brief ?? null, brief_hash: meta?.brief_hash ?? null,
      canonical: {
        rule: 'see server/README.md: sha256 over the UTF-8 bytes of these exact strings',
        spec: meta?.spec ? canonical(meta.spec) : null,
        brief: meta?.brief ? canonical(meta.brief) : null,
        verification: meta?.report ? canonical(meta.report) : null,
      },
      hashes: {
        onchain: { spec_hash: job.spec_hash, delivery_hash: job.delivery_hash, evidence_hash: job.evidence_hash, ruling_hash: job.ruling_hash },
        recomputed: {
          spec_hash: meta?.spec ? hashOf(meta.spec) : null, delivery_hash: meta?.brief ? hashOf(meta.brief) : null,
          evidence_hash: meta?.report ? hashOf(meta.report) : null, ruling_hash: meta?.ruling ? hashOf(meta.ruling) : null,
        },
        read_live_from: `escrow contract <${requireDeployments().contract.index},${requireDeployments().contract.subindex}> view_job`,
      },
      verification: meta?.report ?? null, evidence_hash: job.evidence_hash, ruling: meta?.ruling ?? null, ruling_hash: job.ruling_hash,
      timeline: meta?.timeline ?? [], seller_reputation: await getReputation(job.seller_agent_id), buyer_reputation: await getReputation(job.buyer_agent_id),
    });
  }
  if (m === 'POST' && (mm = /^\/api\/jobs\/(\d+)\/decide$/.exec(p))) {
    const b = parseJson(await readBody(req));
    if (b.outcome !== 'Release' && b.outcome !== 'Refund') throw new HttpError(400, "outcome must be 'Release' or 'Refund'");
    try { return send(res, 200, await arbiterDecide(Number(mm[1]), b.outcome, String(b.note ?? ''), 'manual')); }
    catch (e: any) { throw e.status ? new HttpError(e.status, e.message) : new HttpError(422, e.message); }
  }
  if (m === 'GET' && (mm = /^\/api\/agents\/(\d+)\/reputation$/.exec(p))) {
    const id = Number(mm[1]);
    const bi = await grpc.getBlockInfo();
    const [reputation, registry] = await Promise.all([getReputation(id), readRegistryAgent(id, bi.blockHash)]);
    return send(res, 200, { agent_id: id, reputation, registry, contract: requireDeployments().contract, read_at_block: Number(bi.blockHeight), config: await getConfig() });
  }
  if (m === 'POST' && p === '/api/run') {
    const b = parseJson(await readBody(req));
    if (b.scenario !== 'clean' && b.scenario !== 'bad') throw new HttpError(400, "scenario must be 'clean' or 'bad'");
    if (b.fault !== undefined && b.fault !== 'wrong_subject' && b.fault !== 'stale') throw new HttpError(400, "fault must be 'wrong_subject' or 'stale'");
    requireDeployments();
    const run = startRun({ scenario: b.scenario, fault: b.fault as Fault, arbiter: b.arbiter === 'manual' ? 'manual' : 'auto', subject_agent_id: b.subject_agent_id, price_micro_ccd: b.price_micro_ccd });
    if (url.searchParams.get('wait') === '1') {
      while (run.status === 'running') await new Promise((r) => setTimeout(r, 1000));
      return send(res, run.status === 'done' ? 200 : 500, run);
    }
    return send(res, 202, run, { location: `/api/runs/${run.run_id}` });
  }
  if (m === 'GET' && (mm = /^\/api\/runs\/([0-9a-f-]{36})$/.exec(p))) {
    const r = runs.get(mm[1]);
    return r ? send(res, 200, r) : send(res, 404, { error: 'unknown run' });
  }
  if (m === 'GET' && p === '/api/runs') return send(res, 200, { runs: [...runs.values()].reverse() });
  if (p.startsWith('/api/')) throw new HttpError(404, 'no such endpoint');
  if (m === 'GET') return serveStatic(res, p);
  throw new HttpError(405, 'method not allowed');
}

import * as sdk from '@concordium/web-sdk';
const sdkAddr = (a: string) => sdk.AccountAddress.fromBase58(a);

function serveStatic(res: ServerResponse, p: string) {
  if (!existsSync(WEB)) return send(res, 404, { error: 'web/dist is not built', hint: 'API is under /api' });
  let file = normalize(join(WEB, decodeURIComponent(p)));
  if (!file.startsWith(WEB)) return send(res, 403, 'forbidden');
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(WEB, 'index.html');
  const body = readFileSync(file);
  res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
  res.end(body);
}

const server = createServer((req, res) => {
  route(req, res).catch((e: any) => {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(`${req.method} ${req.url}: ${e.stack ?? e}`);
    if (!res.headersSent) send(res, status, { error: e.message });
  });
});
server.listen(PORT, () => {
  console.log(`surety server on http://127.0.0.1:${PORT} (web/dist ${existsSync(WEB) ? 'served' : 'absent'}, deployments ${loadDeployments() ? 'loaded' : 'absent'})`);
  setInterval(() => { void sellerTick(); }, 6000);
});
