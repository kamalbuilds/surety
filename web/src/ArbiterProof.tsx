import { useEffect, useState } from 'react';
import { detectConcordiumProvider } from '@concordium/browser-wallet-api-helpers';
import { VerificationRequestV1 } from '@concordium/web-sdk';
import SignClient from '@walletconnect/sign-client';
import QRCode from 'qrcode';
import { API, EXPLORER, short, type JobDetail } from './api';
import { hashOf } from './rerun';
import './ArbiterProof.css';

type Outcome = 'Release' | 'Refund';
interface ProofCfg { claim: string; browser_wallet: boolean; walletconnect: { projectId: string; chainId: string } | null; identity_providers: number[] }
interface RulingRequest { request_id: string; request: unknown; resource_id: string; consent: string; vra_tx: string; vra_url: string; ruling_draft: { job_id: number; outcome: Outcome; note: string; decided_at: string } }
interface ProofCheck { id: string; ok: boolean; note: string }
interface ProofReport { present: boolean; verified_human: boolean; checks: ProofCheck[]; credential_id?: string; issuer?: string; vra_url?: string; vaa_url?: string | null; resource_id?: string }

const TOKEN_KEY = 'surety_arbiter_token';
async function api<T>(path: string, init?: RequestInit & { token?: string }): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (init?.token) headers.authorization = 'Bearer ' + init.token;
  const res = await fetch(API + path, { ...init, headers });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? res.status + ' from ' + path);
  return body as T;
}
const IDP: Record<string, string> = { '0': 'Concordium testnet IP', '1': 'Notabene', '3': 'Digital Trust Solutions', '4': 'Global FinReg', '5': 'Dataspike' };
const idpName = (issuer?: string) => { const m = /idp:(\d+)/.exec(issuer ?? ''); return m ? IDP[m[1]] ?? 'identity provider ' + m[1] : 'unknown identity provider'; };
const within = <X,>(p: Promise<X>, ms: number, msg: string) => Promise.race([p, new Promise<X>((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);
const idAppLink = (uri: string) => /android/i.test(navigator.userAgent)
  ? 'intent://wc?uri=' + encodeURIComponent(uri) + '#Intent;scheme=concordiumidapp;package=com.idwallet.app;end'
  : 'concordiumidapp://wc?uri=' + encodeURIComponent(uri);
const isMobile = () => /iPad|iPhone|iPod|android/i.test(navigator.userAgent);

/** The ruling as stored by the server: the draft fields plus the embedded Concordium ID proof. */
type StoredRuling = { outcome: string; mode: string; proof?: { resource_id: string; connection_id: string; credential_id: string; credential_type: string; issuer: string; vra_tx: string; vaa_tx: string | null; presentation: any } } & Record<string, unknown>;

/** Arbiter panel: draft the ruling, anchor a Verify and Access request bound to its digest, collect the arbiter's proof, then decide. */
export function ArbiterPanel({ id, done }: { id: number; done: () => void }) {
  const [cfg, setCfg] = useState<ProofCfg | null>(null);
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN_KEY) ?? '');
  const [outcome, setOutcome] = useState<Outcome>('Refund');
  const [note, setNote] = useState('');
  const [req, setReq] = useState<RulingRequest | null>(null);
  const [qr, setQr] = useState<{ img: string; link: string } | null>(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api<ProofCfg>('/api/arbiter/config').then(setCfg).catch((e) => setErr(e.message)); }, []);
  const remember = (t: string) => { setToken(t); sessionStorage.setItem(TOKEN_KEY, t); };

  async function guard(fn: () => Promise<void>) {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) { const m = e instanceof Error ? e.message : String(e ?? ''); setErr(/reject|declin|denied|cancel/i.test(m) ? 'The wallet request was declined.' : m); setQr(null); }
    setBusy(false);
  }
  const open = () => guard(async () => {
    setStatus('Anchoring the Verify and Access request on Concordium…');
    setReq(await api<RulingRequest>('/api/jobs/' + id + '/ruling-request', { method: 'POST', token, body: JSON.stringify({ outcome, note }) }));
    setStatus('');
  });
  const submit = async (presentation: unknown) => {
    setStatus('Verifying the presentation against the anchored request, then submitting decide…');
    await api('/api/jobs/' + id + '/decide', { method: 'POST', token, body: JSON.stringify({ request_id: req!.request_id, presentation }) });
    setReq(null); setStatus(''); done();
  };
  const withBrowserWallet = () => guard(async () => {
    setStatus('Opening the Concordium wallet…');
    const provider = await detectConcordiumProvider().catch(() => { throw new Error('Concordium Browser Wallet not found. Install it, switch it to Testnet and reload.'); });
    await provider.connect?.();
    const pres: any = await provider.requestVerifiablePresentationV1(VerificationRequestV1.fromJSON(req!.request as never));
    await submit(typeof pres?.toJSON === 'function' ? pres.toJSON() : pres);
  });
  const withIdApp = () => guard(async () => {
    const wc = cfg?.walletconnect;
    if (!wc) throw new Error('WalletConnect is not configured on this server (SURETY_WALLETCONNECT_PROJECT_ID).');
    setStatus('Creating a WalletConnect session…');
    const client: any = await within(SignClient.init({ projectId: wc.projectId, metadata: { name: 'Surety arbiter', description: 'Prove you are a verified person to rule on a Surety job', url: location.origin, icons: [] } }), 15_000, 'Could not reach WalletConnect.');
    let topic: string | undefined;
    try {
      const { uri, approval } = await within<any>(client.connect({ requiredNamespaces: { ccd: {
        methods: ['sign_and_send_transaction', 'sign_message', 'request_verifiable_presentation_v1', 'request_verifiable_presentation'],
        chains: [wc.chainId], events: ['session_ping', 'chain_changed', 'accounts_changed', 'account_disconnected', 'session_event'] } } }), 15_000, 'Could not reach WalletConnect.');
      if (!uri) throw new Error('WalletConnect returned no pairing URI.');
      setQr({ img: await QRCode.toDataURL(uri, { width: 260, margin: 1 }), link: isMobile() ? idAppLink(uri) : '' });
      setStatus('Open the Concordium ID App (Testnet) and scan the code.');
      const session = await approval();
      topic = session.topic; setQr(null);
      setStatus('Connected. Approve the request in the ID App…');
      const result = await client.request({ topic, chainId: wc.chainId, request: { method: 'request_verifiable_presentation_v1', params: VerificationRequestV1.fromJSON(req!.request as never) } });
      const vp = result?.verifiablePresentationJson ?? result;
      await submit(typeof vp === 'string' ? JSON.parse(vp) : vp);
    } finally { if (topic) client.disconnect({ topic, reason: { code: 6000, message: 'done' } }).catch(() => undefined); }
  });

  return (
    <section className="arb">
      <h2 className="lbl">Arbiter <span>ruled by a Concordium ID verified person</span></h2>
      <p>The seal breaks only by ruling, and the ruling is signed off by a verified human: {cfg?.claim ?? 'a person aged 18 or over, from a Concordium identity provider'}. The proof is bound to the exact ruling text and recorded in the ruling hash the contract stores.</p>
      {!req && (
        <div className="arbform">
          <label>Arbiter credential<input type="password" value={token} onChange={(e) => remember(e.target.value)} autoComplete="off" /></label>
          <label>Ruling<select value={outcome} onChange={(e) => setOutcome(e.target.value as Outcome)}><option value="Refund">Refund to buyer</option><option value="Release">Release to seller</option></select></label>
          <label className="wide">Reason<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="shown in the ruling document" /></label>
          <button className={'btn ' + (outcome === 'Refund' ? 'danger' : 'primary')} disabled={busy || !token} onClick={open}>{busy ? 'Anchoring…' : 'Draft ruling and request proof'}</button>
        </div>
      )}
      {req && (
        <div className="arbreq">
          <p className="consent">{req.consent}</p>
          <p className="src">ruling digest (ResourceID) <span className="mono">{req.resource_id}</span><br />request anchored in <a href={req.vra_url} target="_blank" rel="noreferrer">{short(req.vra_tx)} ↗</a>. The wallet does not display the ruling, so read it here: <b>{req.ruling_draft.outcome}</b>{req.ruling_draft.note ? ', ' + req.ruling_draft.note : ''}.</p>
          <div className="arbbtn">
            <button className="btn primary" disabled={busy || !cfg?.browser_wallet} onClick={withBrowserWallet}>Prove with Concordium wallet</button>
            {cfg?.walletconnect && <button className="btn primary" disabled={busy} onClick={withIdApp}>Prove with Concordium ID App</button>}
            <button className="btn ghost" disabled={busy} onClick={() => { setReq(null); setQr(null); setStatus(''); }}>Cancel</button>
          </div>
        </div>
      )}
      {qr && <div className="qrbox"><img src={qr.img} alt="WalletConnect pairing code for the Concordium ID App" width={260} height={260} />{qr.link && <a className="btn primary" href={qr.link}>Open Concordium ID App</a>}</div>}
      {status && <p className="src">{status}</p>}
      {err && <div className="err" role="alert"><strong>Ruling not submitted</strong><span className="mono">{err}</span></div>}
    </section>
  );
}

/** Verified-human status on the job page: a chip in the hero, nothing when there is no ruling. */
export function RulingChip({ ruling }: { ruling: JobDetail['ruling'] }) {
  const r = ruling as StoredRuling | null;
  if (!r) return null;
  return r.proof
    ? <p className="parties mono human">ruled by a Concordium ID verified person · {idpName(r.proof.issuer)}</p>
    : <p className="parties mono">ruled by the automatic arbiter agent, no human proof</p>;
}

/** Re-run panel for the ruling: hash binding recomputed in this browser, then the chain-side checks read live by the server. */
export function RulingProof({ d }: { d: JobDetail }) {
  const r = d.ruling as StoredRuling | null;
  const [local, setLocal] = useState<ProofCheck[] | null>(null);
  const [live, setLive] = useState<ProofReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setLocal(null); setLive(null); setErr(null); }, [d.job.job_id]);
  if (!r) return null;
  const proof = r.proof;
  async function run() {
    if (!proof) return;
    setBusy(true); setErr(null);
    try {
      const { proof: _p, ...rest } = r as StoredRuling;
      const digest = await hashOf(rest);
      const full = await hashOf(r);
      const given = (l: any[] | undefined, k: string) => (l ?? []).find((g) => g.label === k)?.context;
      setLocal([
        { id: 'resource_id_is_ruling_digest', ok: proof.resource_id === digest, note: 'sha256 of the ruling without its proof: ' + digest },
        { id: 'presentation_bound_to_digest', ok: given(proof.presentation?.presentationContext?.given, 'ResourceID') === digest, note: 'ResourceID inside the presentation' },
        { id: 'ruling_hash_on_chain', ok: d.job.ruling_hash === full, note: 'sha256 of the whole ruling ' + full + ' against the contract value ' + (d.job.ruling_hash ?? 'none') },
      ]);
      setLive(await api<ProofReport>('/api/jobs/' + d.job.job_id + '/ruling-proof'));
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  }
  const all = [...(local ?? []), ...(live?.checks.filter((c) => !['resource_id_is_ruling_digest', 'presentation_bound_to_digest', 'ruling_hash_on_chain', 'proof_present'].includes(c.id)) ?? [])];
  const bad = all.filter((c) => !c.ok).length;
  return (
    <section className="rerun rproof">
      <h2 className="lbl">Who ruled <span>{proof ? 'verified human' : 'automatic arbiter'}</span></h2>
      {!proof && <p>This ruling was made by the arbiter agent from the mechanical verification report. No person's Concordium ID is attached.</p>}
      {proof && (
        <>
          <p>A person holding a Concordium ID credential from {idpName(proof.issuer)} presented a Verify and Access proof of age 18 or over. Its ResourceID is the sha256 of this ruling, and the proof sits inside the ruling document the contract hashes.</p>
          <p className="src">credential <span className="mono">{short(proof.credential_id, 28, 8)}</span> · request <a href={EXPLORER + '/transaction/' + proof.vra_tx} target="_blank" rel="noreferrer">{short(proof.vra_tx)} ↗</a>{proof.vaa_tx && <> · audit record <a href={EXPLORER + '/transaction/' + proof.vaa_tx} target="_blank" rel="noreferrer">{short(proof.vaa_tx)} ↗</a></>}</p>
          <button className="btn primary" disabled={busy} onClick={run}>{busy ? 'Verifying…' : 'Re-verify the human'}</button>
          {err && <div className="err" role="alert"><strong>Verification failed to run</strong><span className="mono">{err}</span></div>}
          {local && live && <p className={'verdict ' + (bad || !live.present ? 'badtxt' : 'oktxt')}>{bad ? bad + ' of ' + all.length + ' checks fail' : 'Verified person confirmed: all ' + all.length + ' checks pass'}</p>}
          {all.map((c) => (
            <div key={c.id} className={'hrow ' + (c.ok ? 'pass' : 'fail')}>
              <span className="cname">{c.ok ? 'pass' : 'FAIL'} · {c.id.replace(/_/g, ' ')}</span>
              <code className="wide2">{c.note}</code>
            </div>
          ))}
        </>
      )}
    </section>
  );
}
