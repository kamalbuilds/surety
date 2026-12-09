import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, Obj, Phase, buyerAgent, ccd, checksOf, fmt, get, jobId, phaseOf, pick, post, sellerAgent, short, stepsOf } from './api';
import { Seal } from './Seal';

const WORDS: Record<Phase, [string, string]> = {
  open: ['Sealed', 'CCD is locked in the contract. Waiting for the seller to deliver.'],
  delivered: ['Delivered', 'Delivery hash anchored. The buyer may approve or contest before the window lapses.'],
  contested: ['Contested', 'Buyer filed evidence. Only the arbiter can break the seal.'],
  released: ['Released', 'Escrow paid out to the seller.'],
  refunded: ['Refunded', 'Escrow returned to the buyer.'],
  unknown: ['Unknown', 'The server returned a state this page does not recognise.'],
};

function useErr() {
  const [err, setErr] = useState<ApiError | Error | null>(null);
  return [err, setErr] as const;
}

export function App() {
  const [health, setHealth] = useState<Obj | null>(null);
  const [jobs, setJobs] = useState<Obj[] | null>(null);
  const [err, setErr] = useErr();
  const [sel, setSel] = useState<string | null>(null);
  const [running, setRunning] = useState<null | { scenario: string; before: Set<string>; error?: string }>(null);
  const [detail, setDetail] = useState<Obj | null>(null);
  const [detailErr, setDetailErr] = useErr();

  const loadJobs = useCallback(async () => {
    try {
      const r = await get<Obj[] | Obj>('/api/jobs');
      const list = Array.isArray(r) ? r : (pick(r, 'jobs', 'items') as Obj[]);
      if (!Array.isArray(list)) throw new Error('GET /api/jobs: expected an array or {jobs: []}');
      setJobs(list); setErr(null);
    } catch (e) { setErr(e as Error); }
  }, []);
  const loadHealth = useCallback(async () => {
    try { setHealth(await get<Obj>('/api/health')); } catch { setHealth(null); }
  }, []);

  useEffect(() => {
    loadJobs(); loadHealth();
    const t = setInterval(() => { loadJobs(); loadHealth(); }, running ? 1500 : 5000);
    return () => clearInterval(t);
  }, [loadJobs, loadHealth, running]);

  const loadDetail = useCallback(async (id: string) => {
    try { setDetail(await get<Obj>('/api/jobs/' + encodeURIComponent(id))); setDetailErr(null); }
    catch (e) { setDetailErr(e as Error); }
  }, []);
  useEffect(() => {
    if (!sel) { setDetail(null); return; }
    loadDetail(sel);
    const t = setInterval(() => loadDetail(sel), running ? 1500 : 5000);
    return () => clearInterval(t);
  }, [sel, loadDetail, running]);

  // default selection: newest job
  useEffect(() => { if (!sel && jobs?.length) setSel(jobId(jobs[jobs.length - 1])); }, [jobs, sel]);

  // during a run, follow the newest job that did not exist before
  useEffect(() => {
    if (!running || !jobs) return;
    const fresh = jobs.find((j) => !running.before.has(jobId(j)));
    if (fresh) setSel(jobId(fresh));
  }, [jobs, running]);

  async function run(scenario: 'clean' | 'bad') {
    if (running) return;
    setRunning({ scenario, before: new Set((jobs ?? []).map(jobId)) });
    try {
      const r = await post<Obj>('/api/run', { scenario });
      const id = pick(r, 'job_id', 'jobId', 'id') ?? pick(pick(r, 'job'), 'id', 'job_id');
      await loadJobs();
      if (id !== undefined) setSel(String(id));
      setRunning(null);
    } catch (e) {
      setRunning((r) => (r ? { ...r, error: (e as Error).message + (e instanceof ApiError ? ' · ' + e.body : '') } : r));
    }
  }

  const sorted = jobs ? [...jobs].reverse() : null;
  const seller = detail ? sellerAgent(detail) : jobs?.length ? sellerAgent(jobs[0]) : undefined;

  return (
    <div className="shell">
      <header className="top">
        <div className="mark"><Seal phase="open" size={34} /><span>Surety</span></div>
        <p className="tag">Escrow for paid agent work on Concordium</p>
        <div className="actions">
          <span className={'health ' + (health ? 'up' : 'down')}>
            {health ? 'server up' + (pick(health, 'block', 'height', 'block_height') ? ' · block ' + pick(health, 'block', 'height', 'block_height') : '') : 'server unreachable'}
          </span>
          <button className="btn primary" disabled={!!running} onClick={() => run('clean')}>Run a clean job</button>
          <button className="btn ghost" disabled={!!running} onClick={() => run('bad')}>Run a bad delivery</button>
        </div>
      </header>

      {running && <RunBanner running={running} job={detail} onDismiss={() => setRunning(null)} />}
      {err && <ErrorBox title="Job board unavailable" err={err} />}

      <main className="grid">
        <aside className="ledger" aria-label="Job board">
          <h2 className="lbl">Ledger <span>{sorted ? sorted.length + ' jobs' : ''}</span></h2>
          {!sorted && !err && <p className="muted">Reading the contract…</p>}
          {sorted?.length === 0 && <p className="muted">No jobs on chain yet. Run one with the buttons above.</p>}
          <ul>
            {sorted?.map((j) => {
              const id = jobId(j), ph = phaseOf(j);
              return (
                <li key={id}>
                  <button className={'row ' + (id === sel ? 'on' : '')} onClick={() => setSel(id)}>
                    <span className="rid">#{id}</span>
                    <span className="rwho">agent {fmt(buyerAgent(j) ?? '?')} <i>→</i> {fmt(sellerAgent(j) ?? '?')}</span>
                    <span className="ramt">{ccd(j) ?? '—'}<small> CCD</small></span>
                    <span className={'chip ' + ph}>{WORDS[ph][0]}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <Reputation agent={seller} refreshKey={detail ? phaseOf(detail) + jobId(detail) : ''} />
        </aside>

        <section className="desk">
          {!sel && <p className="muted pad">Select a job.</p>}
          {detailErr && <ErrorBox title={'Job ' + sel + ' unavailable'} err={detailErr} />}
          {detail && <JobView job={detail} reload={() => { loadDetail(sel!); loadJobs(); }} />}
        </section>
      </main>
    </div>
  );
}

function RunBanner({ running, job, onDismiss }: { running: { scenario: string; error?: string }; job: Obj | null; onDismiss: () => void }) {
  const steps = job ? stepsOf(job) : [];
  return (
    <div className={'run ' + (running.error ? 'bad' : '')} role="status">
      <strong>{running.error ? 'Run failed' : `Running ${running.scenario === 'clean' ? 'a clean job' : 'a bad delivery'}`}</strong>
      {running.error ? (
        <><span className="mono">{running.error}</span><button className="btn ghost sm" onClick={onDismiss}>Dismiss</button></>
      ) : (
        <ol className="live">
          {steps.length === 0 && <li>waiting for the first on-chain event…</li>}
          {steps.map((s, i) => <li key={i} className={i === steps.length - 1 ? 'now' : ''}>{s.event}</li>)}
          <li className="pulse">next</li>
        </ol>
      )}
    </div>
  );
}

function ErrorBox({ title, err }: { title: string; err: Error }) {
  return (
    <div className="err" role="alert">
      <strong>{title}</strong>
      <span className="mono">{err.message}</span>
      {err instanceof ApiError && err.body && <pre>{err.body}</pre>}
    </div>
  );
}

function Reputation({ agent, refreshKey }: { agent: unknown; refreshKey: string }) {
  const [rep, setRep] = useState<Obj | null>(null);
  const [err, setErr] = useErr();
  const last = useRef('');
  useEffect(() => {
    if (agent === undefined) return;
    const k = agent + refreshKey;
    if (last.current === k) return;
    last.current = k;
    get<Obj>('/api/agents/' + agent + '/reputation').then((r) => { setRep(r); setErr(null); }).catch((e) => setErr(e));
  }, [agent, refreshKey]);
  const cells: [string, string, string][] = [
    ['completed', 'Completed', 'ok'], ['contested', 'Contested', 'warn'], ['disputes_lost', 'Disputes lost', 'bad'],
    ['disputes_won', 'Disputes won', 'ok'], ['undelivered', 'Undelivered', 'bad'],
  ];
  return (
    <div className="rep">
      <h2 className="lbl">Seller record <span>{agent !== undefined ? 'CIS-8004 agent ' + agent : ''}</span></h2>
      {agent === undefined && <p className="muted">No seller yet.</p>}
      {err && <ErrorBox title="Reputation unavailable" err={err} />}
      {rep && (
        <dl>
          {cells.map(([k, label, tone]) => (
            <div key={k} className={tone}><dt>{label}</dt><dd>{String(pick(rep, k, k.replace(/_(.)/g, (_, c) => c.toUpperCase())) ?? '—')}</dd></div>
          ))}
        </dl>
      )}
      <p className="src">read from the escrow contract, view_reputation</p>
    </div>
  );
}

function JobView({ job, reload }: { job: Obj; reload: () => void }) {
  const ph = phaseOf(job), [word, line] = WORDS[ph];
  const steps = stepsOf(job), ver = checksOf(job);
  const id = jobId(job);
  const spec = pick(job, 'spec'), brief = pick(job, 'brief');
  return (
    <article>
      <div className="hero">
        <Seal phase={ph} />
        <div>
          <p className="lbl">Job #{id}</p>
          <h1>{word}</h1>
          <p className="lede">{line}</p>
          <p className="amt">{ccd(job) ?? '—'} <small>CCD in escrow</small></p>
          <p className="parties mono">buyer agent {fmt(buyerAgent(job) ?? '?')} → seller agent {fmt(sellerAgent(job) ?? '?')}</p>
        </div>
      </div>

      <h2 className="lbl">Timeline <span>{steps.length} events</span></h2>
      {steps.length === 0 && <p className="muted">The server returned no timeline for this job.</p>}
      <ol className="tl">
        {steps.map((s, i) => (
          <li key={i}>
            <span className="dot" />
            <span className="ev">{s.event}</span>
            {s.at && <time>{String(s.at)}</time>}
            {s.detail && <span className="muted">{s.detail}</span>}
            {s.tx && <a className="tx mono" href={s.url} target="_blank" rel="noreferrer">{short(String(s.tx), 10, 8)} ↗</a>}
          </li>
        ))}
      </ol>

      {ver && <Diff ver={ver} />}
      {ph === 'contested' && <Arbiter id={id} done={reload} />}

      {(spec !== undefined || brief !== undefined) && (
        <details className="raw">
          <summary>Spec and delivered brief</summary>
          {spec !== undefined && <><h3 className="lbl">Spec</h3><pre>{JSON.stringify(spec, null, 2)}</pre></>}
          {brief !== undefined && <><h3 className="lbl">Brief</h3><pre>{JSON.stringify(brief, null, 2)}</pre></>}
        </details>
      )}
    </article>
  );
}

function Diff({ ver }: { ver: NonNullable<ReturnType<typeof checksOf>> }) {
  const failed = ver.checks.filter((c) => !c.ok).length;
  return (
    <section className="diff">
      <h2 className="lbl">Verification <span className={failed || ver.ok === false ? 'badtxt' : 'oktxt'}>{failed || ver.ok === false ? failed + ' failed' : 'all checks passed'}</span></h2>
      <div className="dgrid head"><span /><span>Spec required</span><span>Seller delivered</span></div>
      {ver.checks.map((c, i) => (
        <div key={i} className={'dgrid ' + (c.ok ? 'pass' : 'fail')}>
          <span className="cname">{c.ok ? 'matches' : 'mismatch'} · {c.name}</span>
          <code className="want">{c.expected === undefined ? '—' : fmt(c.expected)}</code>
          <code className="got">{c.actual === undefined ? '—' : fmt(c.actual)}</code>
        </div>
      ))}
      {ver.hash && <p className="src">evidence hash <span className="mono">{ver.hash}</span></p>}
    </section>
  );
}

function Arbiter({ id, done }: { id: string; done: () => void }) {
  const [armed, setArmed] = useState<'Release' | 'Refund' | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useErr();
  async function go(outcome: 'Release' | 'Refund') {
    setBusy(true);
    try { await post('/api/jobs/' + encodeURIComponent(id) + '/decide', { outcome }); setErr(null); done(); }
    catch (e) { setErr(e as Error); }
    setBusy(false); setArmed(null);
  }
  return (
    <section className="arb">
      <h2 className="lbl">Arbiter</h2>
      <p>The seal breaks only by ruling. Each button submits a <span className="mono">decide</span> transaction.</p>
      <div className="arbbtn">
        {(['Release', 'Refund'] as const).map((o) =>
          armed === o ? (
            <button key={o} className={'btn ' + (o === 'Refund' ? 'danger' : 'primary')} disabled={busy} onClick={() => go(o)}>{busy ? 'Submitting…' : 'Confirm ' + o}</button>
          ) : (
            <button key={o} className="btn ghost" disabled={busy} onClick={() => setArmed(o)}>{o === 'Release' ? 'Release to seller' : 'Refund to buyer'}</button>
          ),
        )}
      </div>
      {err && <ErrorBox title="Decision failed" err={err} />}
    </section>
  );
}
