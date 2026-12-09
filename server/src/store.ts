import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from 'node:fs';
import { SERVER_DIR } from './env.ts';
import type { Spec, Brief } from './brief.ts';
import type { Report } from './verify.ts';

export type TimelineEntry = { step: string; actor: string; tx: string | null; url: string | null; block: string | null; at: string; detail?: unknown };
export type Quote = { spec: Spec; spec_hash: string; deliver_by: string; created_at: string; payment_tx: string | null; payment_url: string | null; payer: string | null; job_id: number | null };
export type JobMeta = {
  job_id: number; scenario: string | null; spec: Spec; spec_hash: string; brief: Brief | null; brief_hash: string | null;
  report: Report | null; evidence_hash: string | null; ruling: unknown | null; ruling_hash: string | null;
  quote_payment: { tx: string | null; url: string | null } | null; timeline: TimelineEntry[];
};
type State = { quotes: Record<string, Quote>; briefs: Record<string, Brief>; jobs: Record<string, JobMeta> };

const DIR = SERVER_DIR + 'data/';
const FILE = DIR + 'state.json';
/** A host with an ephemeral disk starts from the committed snapshot of earlier jobs. */
const SEED = SERVER_DIR + 'seed/state.json';
const start = existsSync(FILE) ? FILE : existsSync(SEED) ? SEED : null;
let state: State = start ? JSON.parse(readFileSync(start, 'utf8')) : { quotes: {}, briefs: {}, jobs: {} };

function save() {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(FILE + '.tmp', JSON.stringify(state, null, 1));
  renameSync(FILE + '.tmp', FILE);
}

export const quotes = {
  get: (h: string) => state.quotes[h],
  put: (q: Quote) => { state.quotes[q.spec_hash] = q; save(); },
};
export const briefs = {
  get: (h: string) => state.briefs[h],
  put: (h: string, b: Brief) => { state.briefs[h] = b; save(); },
};
export const jobs = {
  get: (id: number) => state.jobs[String(id)],
  all: () => Object.values(state.jobs),
  upsert(id: number, init: () => JobMeta, patch: (j: JobMeta) => void) {
    const j = state.jobs[String(id)] ?? (state.jobs[String(id)] = init());
    patch(j);
    save();
    return j;
  },
};
