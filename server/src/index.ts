import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { PORT, ROOT, loadDeployments, roleAddress, type Role } from './env.ts';
import { grpc, plain, requireDeployments, readRegistryAgent, contractUrl, accountUrl, txUrl } from './chain.ts';
import { listJobs, getJob, getReputation, getConfig } from './escrow.ts';
import { jobs, briefs } from './store.ts';
import { sellerCard, sellerAcceptQuote, sellerTick, validateSpec, arbiterDecide, startRun, runs, type Fault } from './agents.ts';
import { buildSellerPaywall, QUOTE_ROUTE } from './x402.ts';
import { canonical, hashOf } from './canon.ts';
import { HttpError, requireArbiter, arbiterAuthorized, admitRun, clientIp } from './guard.ts';
import { sponsorSigned } from './sponsor.ts';
import { startKeeper } from './keeper.ts';
import { handleMcp } from './mcp.ts';
import { openRulingRequest, decideWithProof, verifyStoredRuling, arbiterProofConfig, proofReadLimiter } from './arbiter-proof.ts';
const WEB = ROOT + 'web/dist';
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json', '.txt': 'text/plain' };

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
  if (m === 'OPTIONS') return send(res, 204, '', { 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type, authorization, payment-signature, x-payment, mcp-session-id, mcp-protocol-version, accept' });

  if (m === 'GET' && p === '/api/health') {
    const d = loadDeployments();
    const bi = await grpc.getBlockInfo();
    const out: any = { ok: true, uptime_s: Math.round(process.uptime()), state_store: process.env.DATABASE_URL ? 'postgres' : 'file', network: 'concordium-testnet', block_height: Number(bi.blockHeight), deployed: !!d, contract: d?.contract ?? null, contract_url: d ? contractUrl(d.contract.index, d.contract.subindex) : null, registry: '12802,0', x402_quote_route: QUOTE_ROUTE };
    if (d) {
      out.agents = d.agents;
      const sponsor = roleAddress('sponsor');
      if (sponsor) out.sponsor = { address: sponsor, url: accountUrl(sponsor), balance_micro_ccd: (await grpc.getAccountInfo(sdkAddr(sponsor))).accountAmount.microCcdAmount.toString() };
    }
    return send(res, 200, out);
  }
  if (m === 'GET' && p === '/api/seller/card') return send(res, 200, await sellerCard());
  if (m === 'POST' && p === '/api/seller/quote') return handleQuote(req, res, url);
  if (p === '/mcp') return handleMcp(req, res, m, m === 'POST' ? parseJson(await readBody(req)) : undefined);
  let mm: RegExpExecArray | null;
  if (m === 'GET' && (mm = /^\/api\/seller\/briefs\/([0-9a-f]{64})$/.exec(p))) {
    const b = briefs.get(mm[1]);
    return b ? send(res, 200, b) : send(res, 404, { error: 'no brief with that hash' });
  }
  if (m === 'POST' && p === '/api/sponsor') {
    const { signed, agent_id } = parseJson(await readBody(req));
    return send(res, 200, await sponsorSigned(signed, agent_id));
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
    requireArbiter(req);
    const b = parseJson(await readBody(req));
    if (typeof b.request_id !== 'string' || !b.presentation) throw new HttpError(400, 'decide needs request_id and presentation: a Concordium ID proof of the ruling (POST /api/jobs/:id/ruling-request first)');
    try { return send(res, 200, await decideWithProof(Number(mm[1]), b.request_id, b.presentation)); }
    catch (e: any) { throw e.status ? new HttpError(e.status, e.message) : new HttpError(422, e.message); }
  }
  if (m === 'POST' && (mm = /^\/api\/jobs\/(\d+)\/ruling-request$/.exec(p))) {
    requireArbiter(req);
    const b = parseJson(await readBody(req));
    if (b.outcome !== 'Release' && b.outcome !== 'Refund') throw new HttpError(400, "outcome must be 'Release' or 'Refund'");
    try { return send(res, 200, await openRulingRequest(Number(mm[1]), b.outcome, String(b.note ?? ''))); }
    catch (e: any) { throw e.status ? new HttpError(e.status, e.message) : new HttpError(422, e.message); }
  }
  if (m === 'GET' && (mm = /^\/api\/jobs\/(\d+)\/ruling-proof$/.exec(p))) {
    const wait = proofReadLimiter.take(clientIp(req));
    if (wait) throw new HttpError(429, 'ruling re-verification budget spent (30/hour per address)', { 'retry-after': String(wait) });
    return send(res, 200, await verifyStoredRuling(Number(mm[1])));
  }
  if (m === 'GET' && p === '/api/arbiter/config') return send(res, 200, arbiterProofConfig());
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
    if (b.settle !== undefined && b.settle !== 'approve' && b.settle !== 'keeper') throw new HttpError(400, "settle must be 'approve' or 'keeper'");
    if (b.price_micro_ccd !== undefined && !(typeof b.price_micro_ccd === 'string' && /^[1-9]\d{0,6}$/.test(b.price_micro_ccd) && Number(b.price_micro_ccd) <= 5_000_000)) throw new HttpError(400, 'price_micro_ccd must be a string of at most 5000000');
    if (b.subject_agent_id !== undefined && !Number.isSafeInteger(b.subject_agent_id)) throw new HttpError(400, 'subject_agent_id must be an integer');
    admitRun(clientIp(req), [...runs.values()].find((r) => r.status === 'running'));
    const run = startRun({ settle: b.settle === 'keeper' ? 'keeper' : 'approve', scenario: b.scenario, fault: b.fault as Fault, arbiter: b.arbiter === 'manual' && arbiterAuthorized(req) ? 'manual' : 'auto', subject_agent_id: b.subject_agent_id, price_micro_ccd: b.price_micro_ccd });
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
    if (!res.headersSent) send(res, status, { error: e.message }, e instanceof HttpError ? e.headers : {});
  });
});
server.listen(PORT, () => {
  console.log(`surety server on http://127.0.0.1:${PORT} (web/dist ${existsSync(WEB) ? 'served' : 'absent'}, deployments ${loadDeployments() ? 'loaded' : 'absent'})`);
  setInterval(() => { void sellerTick(); }, 6000);
  startKeeper();
});
