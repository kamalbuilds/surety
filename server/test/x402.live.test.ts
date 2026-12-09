import assert from 'node:assert/strict';
import { buildSellerPaywall, buildBuyerClient, NETWORK, QUOTE_ASSET, QUOTE_FEE } from '../src/x402.ts';
import { roleAddress } from '../src/env.ts';
import { liveTest } from './live.ts';

const mkCtx = (header?: string) => {
  const h = (n: string) => (n.toLowerCase() === 'payment-signature' ? header : undefined);
  const adapter: any = { getHeader: h, getMethod: () => 'POST', getPath: () => '/api/seller/quote', getUrl: () => 'http://x/api/seller/quote', getAcceptHeader: () => '', getUserAgent: () => '', getBody: () => ({}) };
  return { adapter, path: '/api/seller/quote', method: 'POST', paymentHeader: header };
};
const decode = (h: string) => JSON.parse(Buffer.from(h, 'base64').toString('utf8'));

liveTest('quote route answers 402 with sponsored exact EUDemo PLT requirements; a payment to the wrong payee or amount is refused', async () => {
  const pw = await buildSellerPaywall();
  const unpaid: any = await pw.processHTTPRequest(mkCtx());
  assert.equal(unpaid.type, 'payment-error');
  assert.equal(unpaid.response.status, 402);
  const required = decode(unpaid.response.headers['PAYMENT-REQUIRED']);
  const a = required.accepts[0];
  assert.equal(a.scheme, 'exact');
  assert.equal(a.network, NETWORK);
  assert.equal(a.asset, QUOTE_ASSET);
  assert.equal(a.amount, QUOTE_FEE);
  assert.equal(a.payTo, roleAddress('seller'));
  assert.equal(a.extra.feePayer, roleAddress('sponsor'));

  const client = buildBuyerClient('buyer');
  // Must-fail cases: the buyer signs a real transfer, but not the one the seller asked for. Nothing is submitted: verify() rejects first.
  for (const [label, tweak] of [['wrong payee', { payTo: roleAddress('arbiter') }], ['wrong amount', { amount: '9999' }]] as const) {
    const bad = { ...required, accepts: [{ ...a, ...tweak }] };
    const payload = await client.createPaymentPayload(bad);
    const header = client.encodePaymentSignatureHeader({ ...payload, accepted: a })['PAYMENT-SIGNATURE'];
    const r: any = await pw.processHTTPRequest(mkCtx(header));
    assert.equal(r.type, 'payment-error', label);
    assert.equal(r.response.status, 402, label);
  }
  // Positive control: the exact requirements verify (verify only; nothing is settled, no CCD moves).
  const good = await client.createPaymentPayload(required);
  const ok: any = await pw.processHTTPRequest(mkCtx(client.encodePaymentSignatureHeader(good)['PAYMENT-SIGNATURE']));
  assert.equal(ok.type, 'payment-verified');
});
