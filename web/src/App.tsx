import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, Health, Job, JobDetail, Phase, Reputation, Report, Run, ccd, fmt, get, phaseOf, post, short } from './api';
import { Seal } from './Seal';
import { Rerun as RerunResult, rerun } from './rerun';

const WORDS: Record<Phase, [string, string]> = {
  open: ['Sealed', 'CCD is locked in the contract. Waiting for the seller to deliver.'],
  delivered: ['Delivered', 'Delivery hash anchored. The buyer may approve or contest before the window lapses.'],
  contested: ['Contested', 'Buyer filed evidence. Only the arbiter can break the seal.'],
  released: ['Released', 'Escrow paid out to the seller.'],
  refunded: ['Refunded', 'Escrow returned to the buyer.'],
};

function useErr() {
  const [err, setErr] = useState<Error | null>(null);
  return [err, setErr] as const;
}

export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [healthErr, setHealthErr] = useErr();
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [err, setErr] = useErr();
  const [sel, setSel] = useState<number | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [runErr, setRunErr] = useErr();
  const [manual, setManual] = useState(false);
  const [detail, setDetail] = useState<JobDetail | null>(null);
  const [detailErr, setDetailErr] = useErr();
  const live = run?.status === 'running';

  const loadAll = useCallback(async () => {
    get<Health>('/api/health').then((h) => { setHealth(h); setHealthErr(null); }).catch((e) => { setHealth(null); setHealthErr(e); });
    get<{ jobs: Job[] }>('/api/jobs').then((r) => { setJobs(r.jobs); setErr(null); }).catch((e) => { setJobs(null); setErr(e); });
  }, []);
  useEffect(() => { loadAll(); const t = setInterval(loadAll, live ? 2000 : 6000); return () => clearInterval(t); }, [loadAll, live]);

  const loadDetail = useCallback(async (id: number) => {
    try { setDetail(await get<JobDetail>('/api/jobs/' + id)); setDetailErr(null); } catch (e) { setDetailErr(e as Error); }
  }, []);
  useEffect(() => {
    if (sel === null) { setDetail(null); return; }
    loadDetail(sel);
    const t = setInterval(() => loadDetail(sel), live ? 2000 : 6000);
    return () => clearInterval(t);
  }, [sel, loadDetail, live]);
  useEffect(() => { if (sel === null && jobs?.length) setSel(jobs[jobs.length - 1].job_id); }, [jobs, sel]);

  // poll the active run to a terminal state
  useEffect(() => {
    if (!run || run.status !== 'running') return;
    const t = setInterval(async () => {
      try {
        const r = await get<Run>('/api/runs/' + run.run_id);
        setRun(r);
        if (r.job_id !== null) setSel(r.job_id);
        if (r.status !== 'running') loadAll();
      } catch (e) { setRunErr(e as Error); }
    }, 1000);
    return () => clearInterval(t);
  }, [run?.run_id, run?.status, loadAll]);

  async function start(scenario: 'clean' | 'bad') {
    if (live) return;
    setRunErr(null); setRun(null);
    try { setRun(await post<Run>('/api/run', { scenario, arbiter: scenario === 'bad' && manual ? 'manual' : 'auto' })); }
    catch (e) { setRunErr(e as Error); }
  }

  const sorted = jobs ? [...jobs].reverse() : null;
  const seller = detail?.job.seller_agent_id ?? jobs?.[0]?.seller_agent_id;

  return (
    <div className="shell">
      <header className="top">
        <div className="mark"><Seal phase="open" size={34} /><span>Surety</span></div>
        <p className="tag">Escrow for paid agent work on Concordium</p>
        <div className="actions">
          <span className={'health ' + (health ? 'up' : 'down')}>
            {health ? `testnet · block ${health.block_height}` : 'server unreachable'}
          </span>
          <button className="btn primary" disabled={live} onClick={() => start('clean')}>Run a clean job</button>
          <button className="btn ghost" disabled={live} onClick={() => start('bad')}>Run a bad delivery</button>
          <label className="manual"><input type="checkbox" checked={manual} onChange={(e) => setManual(e.target.checked)} /> I rule as arbiter</label>
        </div>
      </header>

      {healthErr && <ErrorBox title="Server unreachable" err={healthErr} />}
      {health && !health.deployed && <div className="err" role="alert"><strong>Escrow address missing</strong><span className="mono">Point the server at a deployments.json to load the job board.</span></div>}
      {health?.contract_url && <p className="src">escrow contract <a className="mono" href={health.contract_url} target="_blank" rel="noreferrer">&lt;{health.contract!.index},{health.contract!.subindex}&gt; ↗</a></p>}
      {(run || runErr) && <RunBanner run={run} err={runErr} onDismiss={() => { setRun(null); setRunErr(null); }} />}
      {err && health?.deployed !== false && <ErrorBox title="Job board unavailable" err={err} />}

      <main className="grid">
        <aside className="ledger" aria-label="Job board">
          <h2 className="lbl">Ledger <span>{sorted ? sorted.length + ' jobs' : ''}</span></h2>
          {!sorted && !err && <p className="muted">Reading the contract…</p>}
          {sorted?.length === 0 && <p className="muted">No jobs on chain yet. Run one with the buttons above.</p>}
          <ul>
            {sorted?.map((j) => {
              const ph = phaseOf(j.status);
              return (
                <li key={j.job_id}>
                  <button className={'row ' + (j.job_id === sel ? 'on' : '')} onClick={() => setSel(j.job_id)}>
                    <span className="rid">#{j.job_id}</span>
                    <span className="rwho">agent {j.buyer_agent_id} <i>→</i> {j.seller_agent_id}</span>
                    <span className="ramt">{ccd(j.amount_micro_ccd)}<small> CCD</small></span>
                    <span className={'chip ' + ph}>{j.status.replace(/([a-z])([A-Z])/g, '$1 $2')}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <RepCard agent={seller} />
        </aside>

        <section className="desk">
          {sel === null && <p className="muted pad">Select a job.</p>}
          {detailErr && <ErrorBox title={'Job ' + sel + ' unavailable'} err={detailErr} />}
          {detail && <JobView d={detail} reload={() => { loadDetail(detail.job.job_id); loadAll(); }} />}
        </section>
      </main>
    </div>
  );
}

function RunBanner({ run, err, onDismiss }: { run: Run | null; err: Error | null; onDismiss: () => void }) {
  const bad = !!err || run?.status === 'failed';
  return (
    <div className={'run ' + (bad ? 'bad' : '')} role="status">
      <strong>{bad ? 'Run failed' : run?.status === 'done' ? 'Run finished' : 'Running ' + (run?.scenario === 'clean' ? 'a clean job' : 'a bad delivery')}</strong>
      {err && <span className="mono">{err.message}{err instanceof ApiError && err.body ? ' · ' + err.body : ''}</span>}
      {run?.error && <span className="mono">{run.error}</span>}
      <ol className="live">
        {run?.steps.map((s, i, a) => <li key={i} className={run.status === 'running' && i === a.length - 1 ? 'now' : ''}>{s.label}</li>)}
        {run?.status === 'running' && <li className="pulse">next</li>}
      </ol>
      {run?.status !== 'running' && <button className="btn ghost sm" onClick={onDismiss}>Dismiss</button>}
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

const REP: [keyof Reputation, string, string][] = [
  ['completed', 'Completed', 'ok'], ['contested', 'Contested', 'warn'], ['disputes_lost', 'Disputes lost', 'bad'],
  ['disputes_won', 'Disputes won', 'ok'], ['undelivered', 'Undelivered', 'bad'],
];
function RepCard({ agent }: { agent: number | undefined }) {
  const [rep, setRep] = useState<{ reputation: Reputation; read_at_block: number } | null>(null);
  const [err, setErr] = useErr();
  const live = useRef(0);
  useEffect(() => {
    if (agent === undefined) return;
    const load = () => get<typeof rep & object>('/api/agents/' + agent + '/reputation').then((r) => { setRep(r); setErr(null); }).catch(setErr);
    load(); const t = setInterval(load, 8000); live.current++;
    return () => clearInterval(t);
  }, [agent]);
  return (
    <div className="rep">
      <h2 className="lbl">Seller record <span>{agent !== undefined ? 'CIS-8004 agent ' + agent : ''}</span></h2>
      {agent === undefined && <p className="muted">No seller yet.</p>}
      {err && <ErrorBox title="Reputation unavailable" err={err} />}
      {rep && (
        <dl>{REP.map(([k, label, tone]) => <div key={k} className={tone}><dt>{label}</dt><dd>{rep.reputation[k]}</dd></div>)}</dl>
      )}
      {rep && <p className="src">escrow contract view_reputation, block {rep.read_at_block}</p>}
    </div>
  );
}

function JobView({ d, reload }: { d: JobDetail; reload: () => void }) {
  const j = d.job, ph = phaseOf(j.status), [word, line] = WORDS[ph];
  return (
    <article>
      <div className="hero">
        <Seal phase={ph} />
        <div>
          <p className="lbl">Job #{j.job_id} <span>{j.status}</span></p>
          <h1>{word}</h1>
          <p className="lede">{line}</p>
          <p className="amt">{ccd(j.amount_micro_ccd)} <small>CCD in escrow</small></p>
          <p className="parties mono">buyer agent {j.buyer_agent_id} → seller agent {j.seller_agent_id}</p>
          {d.ruling && <p className="parties mono">ruling: {d.ruling.outcome} ({d.ruling.mode})</p>}
        </div>
      </div>

      <h2 className="lbl">Timeline <span>{d.timeline.length} events</span></h2>
      {d.timeline.length === 0 && <p className="muted">No off-chain timeline recorded for this job.</p>}
      <ol className="tl">
        {d.timeline.map((s, i) => (
          <li key={i}>
            <span className="dot" />
            <span className="ev">{s.step.replace(/_/g, ' ')}</span>
            <span className="muted mono">{s.actor}</span>
            <time>{s.at.replace('T', ' ').slice(0, 19)}</time>
            {s.tx && s.url && <a className="tx mono" href={s.url} target="_blank" rel="noreferrer">{short(s.tx)} ↗</a>}
          </li>
        ))}
      </ol>

      {d.verification && <Diff r={d.verification} evidence={d.evidence_hash} />}
      {(ph === 'contested' || d.verification) && <Rerun d={d} />}
      {ph === 'contested' && <Arbiter id={j.job_id} done={reload} />}

      <details className="raw">
        <summary>Spec and delivered brief</summary>
        <h3 className="lbl">Spec <span>{short(d.spec_hash)}</span></h3><pre>{JSON.stringify(d.spec, null, 2)}</pre>
        <h3 className="lbl">Brief <span>{d.brief_hash ? short(d.brief_hash) : ''}</span></h3><pre>{JSON.stringify(d.brief, null, 2)}</pre>
      </details>
    </article>
  );
}

function Diff({ r, evidence }: { r: Report; evidence: string | null }) {
  const failed = r.checks.filter((c) => !c.ok).length;
  return (
    <section className="diff">
      <h2 className="lbl">Verification <span className={failed ? 'badtxt' : 'oktxt'}>{failed ? failed + ' failed' : 'all checks passed'}</span></h2>
      <div className="dgrid head"><span /><span>Spec required</span><span>Seller delivered</span></div>
      {r.checks.map((c) => (
        <div key={c.id} className={'dgrid ' + (c.ok ? 'pass' : 'fail')}>
          <span className="cname">{c.ok ? 'matches' : 'mismatch'} · {c.id.replace(/_/g, ' ')}<br /><em>{c.note}</em></span>
          <code className="want">{fmt(c.expected)}</code>
          <code className="got">{fmt(c.actual)}</code>
        </div>
      ))}
      {evidence && <p className="src">evidence hash on chain <span className="mono">{evidence}</span></p>}
    </section>
  );
}

function Arbiter({ id, done }: { id: number; done: () => void }) {
  const [armed, setArmed] = useState<'Release' | 'Refund' | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useErr();
  async function go(outcome: 'Release' | 'Refund') {
    setBusy(true);
    try { await post('/api/jobs/' + id + '/decide', { outcome }); setErr(null); done(); }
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

function Rerun({ d }: { d: JobDetail }) {
  const [res, setRes] = useState<RerunResult | null>(null);
  const [busy, setBusy] = useState(false);
  const rows = res?.rows ?? null;
  const [err, setErr] = useErr();
  useEffect(() => { setRes(null); setErr(null); }, [d.job.job_id]);
  const go = () => { setBusy(true); setErr(null); rerun(d).then(setRes).catch(setErr).finally(() => setBusy(false)); };
  const bad = rows?.filter((r) => !r.match).length ?? 0;
  return (
    <section className="rerun">
      <h2 className="lbl">Re-run the dispute <span>in this browser, no server trust</span></h2>
      <p>Hash the spec, brief and verification report with WebCrypto, then compare each to the value read from a Concordium node in this browser. The server's copy is not consulted.</p>
      <button className="btn primary" disabled={busy} onClick={go}>{busy ? 'Reading the node…' : 'Re-run the dispute'}</button>
      {err && <ErrorBox title="Recompute failed" err={err} />}
      {res && rows && (
        <>
          <p className="src">read from node {res.chain.node} at block {res.chain.block_height} <code>{res.chain.block_hash}</code>, contract &lt;{res.chain.contract}&gt;, job status {res.chain.job.status}</p>
          <p className={'verdict ' + (bad ? 'badtxt' : 'oktxt')}>{bad ? bad + ' of ' + rows.length + ' hashes do not match' : 'All ' + rows.length + ' hashes match the chain'}</p>
          {rows.map((r) => (
            <div key={r.label} className={'hrow ' + (r.match ? 'pass' : 'fail')}>
              <span className="cname">{r.match ? 'match' : 'MISMATCH'} · {r.label}<br /><em>{r.what}</em></span>
              <code>computed {r.computed}</code>
              <code>{r.claimed ? r.claimed : 'not on chain'}<br /><em>{r.source}</em>{r.relayed !== undefined && r.relayed !== r.claimed && <><br /><strong className="badtxt">server relayed {r.relayed ?? 'nothing'}</strong></>}</code>
            </div>
          ))}
        </>
      )}
    </section>
  );
}
