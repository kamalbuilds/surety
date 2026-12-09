import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { env } from './env.ts';

export class HttpError extends Error {
  status: number; headers: Record<string, string>;
  constructor(status: number, msg: string, headers: Record<string, string> = {}) { super(msg); this.status = status; this.headers = headers; }
}

const digest = (s: string) => createHash('sha256').update(s).digest();

/** Constant-time check of an `Authorization: Bearer <secret>` header. Fails closed when no secret is configured. */
export function bearerOk(header: string | undefined, secret: string | undefined): boolean {
  if (!secret) return false;
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  const got = digest(m?.[1] ?? '');
  const want = digest(secret);
  return timingSafeEqual(got, want) && !!m;
}

/** True when the request carries the arbiter credential. Public callers asking for a manual ruling are downgraded to the automatic arbiter. */
export function arbiterAuthorized(req: IncomingMessage): boolean {
  const h = req.headers.authorization;
  return bearerOk(Array.isArray(h) ? h[0] : h, env('SURETY_ARBITER_TOKEN'));
}

/** Gate for the arbiter endpoints: SURETY_ARBITER_TOKEN, sent as `Authorization: Bearer <token>`. */
export function requireArbiter(req: IncomingMessage) {
  const secret = env('SURETY_ARBITER_TOKEN');
  if (!secret) throw new HttpError(503, 'arbiter endpoint disabled: SURETY_ARBITER_TOKEN is not configured');
  const h = req.headers.authorization;
  if (!bearerOk(Array.isArray(h) ? h[0] : h, secret)) throw new HttpError(401, 'arbiter credential required', { 'www-authenticate': 'Bearer realm="surety-arbiter"' });
}

/** Sliding-window limiter, in memory. */
export class Limiter {
  private hits = new Map<string, number[]>();
  readonly max: number; readonly windowMs: number; private now: () => number;
  constructor(max: number, windowMs: number, now: () => number = Date.now) { this.max = max; this.windowMs = windowMs; this.now = now; }
  /** Records a hit and returns 0, or the seconds until the oldest hit leaves the window when the budget is spent. */
  take(key: string): number {
    const t = this.now();
    const live = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    if (live.length >= this.max) { this.hits.set(key, live); return Math.max(1, Math.ceil((live[0] + this.windowMs - t) / 1000)); }
    live.push(t);
    this.hits.set(key, live);
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (!v.some((x) => t - x < this.windowMs)) this.hits.delete(k);
    return 0;
  }
}

/** Client address as the nearest trusted proxy saw it. SURETY_TRUST_PROXY = number of proxy hops that append to X-Forwarded-For (default 1). */
export function clientIp(req: IncomingMessage): string {
  const hops = Number(env('SURETY_TRUST_PROXY') ?? 1);
  const xff = req.headers['x-forwarded-for'];
  const parts = (Array.isArray(xff) ? xff.join(',') : xff ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (hops > 0 && parts.length >= hops) return parts[parts.length - hops];
  return req.socket.remoteAddress ?? 'unknown';
}

export const runLimiter = new Limiter(Number(env('SURETY_RUNS_PER_HOUR_PER_IP') ?? 20), 3_600_000);
export const runGlobalLimiter = new Limiter(Number(env('SURETY_RUNS_PER_HOUR') ?? 60), 3_600_000);

/** POST /api/run spends sponsor CCD: one run at a time, a per-IP budget and a global budget. */
export function admitRun(ip: string, active: { run_id: string } | undefined) {
  if (active) throw new HttpError(429, `a run is already in progress (${active.run_id}); one run at a time`, { 'retry-after': '30' });
  const ipWait = runLimiter.take(ip);
  if (ipWait) throw new HttpError(429, `run limit reached for this address (${runLimiter.max}/hour)`, { 'retry-after': String(ipWait) });
  const globalWait = runGlobalLimiter.take('*');
  if (globalWait) throw new HttpError(429, `the public demo is at its hourly run budget (${runGlobalLimiter.max}/hour)`, { 'retry-after': String(globalWait) });
}

// ---------------------------------------------------------------- sponsor policy

export const ALLOWED_ENTRYPOINTS = new Set(['open_job', 'deliver', 'approve', 'contest', 'release', 'refund_undelivered', 'decide']);
export const MAX_SPONSORED_ENERGY = 100_000;
export const MAX_SPONSORED_EXPIRY_S = 900;

export type SponsorContext = {
  contractName: string;
  contract: { index: number | string | bigint; subindex: number | string | bigint };
  sponsor: string;
  /** Accounts operated by this service (buyer, seller, arbiter). */
  serviceAccounts: string[];
  /** True when `account` is the owner or wallet of an active CIS-8004 agent with this id. */
  isRegisteredAgentWallet: (account: string, agentId: number) => Promise<boolean>;
  nowSeconds?: number;
};

/**
 * The sponsor pays fees only for escrow-contract updates, on the allowed entrypoints, bounded in energy and lifetime,
 * and only for senders that are a service account or the wallet of an active registered agent. Returns the sender.
 */
export async function sponsorPolicy(tx: any, agentId: unknown, ctx: SponsorContext): Promise<{ sender: string; service: boolean }> {
  if (tx?.version !== 1) throw new HttpError(400, 'only V1 sponsored transactions');
  const sender = tx.header?.sender;
  if (typeof sender !== 'string') throw new HttpError(400, 'transaction has no sender');
  const sponsor = tx.header?.sponsor?.account ?? tx.header?.sponsor?.address;
  if (sponsor !== ctx.sponsor) throw new HttpError(403, 'transaction does not name the Surety sponsor');
  const p = tx.payload;
  if (p?.type !== 'update' && p?.type !== 'updateContract') throw new HttpError(403, 'only contract updates are sponsored');
  if (String(p.address?.index) !== String(ctx.contract.index) || String(p.address?.subindex) !== String(ctx.contract.subindex)) throw new HttpError(403, 'not the Surety escrow contract');
  const ep = String(p.receiveName ?? '').split('.');
  if (ep[0] !== ctx.contractName || ep.length !== 2 || !ALLOWED_ENTRYPOINTS.has(ep[1])) throw new HttpError(403, `entrypoint ${p.receiveName} is not sponsored`);
  if (!(Number(tx.header?.executionEnergyAmount) <= MAX_SPONSORED_ENERGY)) throw new HttpError(403, 'energy limit too high');
  if (!(Number(tx.header?.expiry) <= (ctx.nowSeconds ?? Math.floor(Date.now() / 1000)) + MAX_SPONSORED_EXPIRY_S)) throw new HttpError(403, 'expiry too far');
  const service = ctx.serviceAccounts.includes(sender);
  if (!service) {
    if (!Number.isSafeInteger(agentId) || (agentId as number) < 0) throw new HttpError(403, 'sender is not a Surety account: send agent_id of the registered agent this wallet belongs to');
    if (!(await ctx.isRegisteredAgentWallet(sender, agentId as number))) throw new HttpError(403, `sender is not the wallet of active registered agent ${agentId}`);
  }
  return { sender, service };
}
