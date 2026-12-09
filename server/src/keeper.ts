import { roleAddress } from './env.ts';
import { loadDeployments } from './env.ts';
import { signSponsoredUpdate, sponsorSubmit } from './chain.ts';
import { listJobs, getConfig, type Job } from './escrow.ts';
import { jobs } from './store.ts';
import { record, entryFrom } from './agents.ts';

/** Seconds past the contract's window before the keeper calls release: slot time must be strictly after delivered_at + window. */
const SKEW_MS = 20_000;
const RETRY_MS = 90_000;
const lastTry = new Map<string, number>();
let busy = false;

export type KeeperAction = { job_id: number; action: 'release' | 'refund_undelivered'; tx: string; url: string; block: string };

/** What the keeper may do for this job right now, from chain state alone. */
export function keeperAction(job: Job, contestWindowMs: number, buyer: string | undefined, now = Date.now()): 'release' | 'refund_undelivered' | null {
  if (job.status === 'Delivered' && job.delivered_at && now > Date.parse(job.delivered_at) + contestWindowMs + SKEW_MS) return 'release';
  // refund_undelivered is buyer-only in the contract: the keeper can sign it for the buyer account this service operates.
  if (job.status === 'Open' && job.buyer === buyer && now > Date.parse(job.deliver_by) + SKEW_MS) return 'refund_undelivered';
  return null;
}

/** One pass: release delivered, uncontested jobs past the window; refund undelivered jobs past their deadline. */
export async function keeperTick(): Promise<KeeperAction[]> {
  if (busy || !loadDeployments()) return [];
  busy = true;
  const done: KeeperAction[] = [];
  try {
    const window = (await getConfig()).contest_window_ms;
    for (const job of await listJobs()) {
      const action = keeperAction(job, window, roleAddress('buyer'));
      const key = `${job.job_id}:${action}`;
      if (!action || Date.now() - (lastTry.get(key) ?? 0) < RETRY_MS) continue;
      lastTry.set(key, Date.now());
      try {
        // release is open to any caller, the keeper signs as the arbiter account; refund is signed as the buyer.
        const signed = await signSponsoredUpdate(action === 'release' ? 'arbiter' : 'buyer', action, job.job_id);
        const s = await sponsorSubmit(signed.json);
        if (jobs.get(job.job_id)) record(job.job_id, entryFrom(action === 'release' ? 'released' : 'refunded_undelivered', 'keeper', s));
        console.log(`keeper: ${action} job ${job.job_id} ${s.hash}`);
        done.push({ job_id: job.job_id, action, tx: s.hash, url: s.url, block: s.block });
      } catch (e: any) { console.error(`keeper: ${action} job ${job.job_id} failed: ${e.message}`); }
    }
  } catch (e: any) { console.error('keeper tick:', e.message); } finally { busy = false; }
  return done;
}

export function startKeeper() {
  if (process.env.SURETY_KEEPER === 'off') return;
  setInterval(() => { void keeperTick(); }, 15_000);
}
