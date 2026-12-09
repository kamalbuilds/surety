import { x402Facilitator } from '@x402/core/facilitator';
import { x402ResourceServer, x402HTTPResourceServer, type FacilitatorClient } from '@x402/core/server';
import { x402Client, x402HTTPClient } from '@x402/core/client';
import { ExactConcordiumScheme as FacilitatorScheme } from '@x402/concordium/exact/facilitator';
import { ExactConcordiumScheme as ServerScheme } from '@x402/concordium/exact/server';
import { ExactConcordiumScheme as ClientScheme } from '@x402/concordium/exact/client';
import { toConcordiumFacilitatorSigner, CONCORDIUM_TESTNET_CAIP2, getExplorerTxUrl } from '@x402/concordium';
import * as sdk from '@concordium/web-sdk';
import { GRPC, roleKey, roleAddress, type Role } from './env.ts';

export const NETWORK = CONCORDIUM_TESTNET_CAIP2;
/** The quote fee is paid in EUDemo, a Protocol-Level Token (euro test stablecoin, 6 decimals) on Concordium testnet. Escrow itself stays in CCD. */
export const QUOTE_ASSET = 'EUDemo';
/** 0.1 EUDemo in atomic units, paid over x402 exact (sponsored PLT transfer buyer to seller). */
export const QUOTE_FEE = '100000';
export const QUOTE_ROUTE = 'POST /api/seller/quote';

/** In-process x402 facilitator: verifies the buyer-signed V1 transfer, the sponsor account adds its signature and pays the fee. */
function buildFacilitator() {
  const sponsor = roleAddress('sponsor');
  if (!sponsor) throw new Error('SURETY_SPONSOR_ADDRESS missing');
  const signer = toConcordiumFacilitatorSigner(sponsor, roleKey('sponsor'), { host: GRPC.host, port: GRPC.port, useTls: true, network: NETWORK } as any);
  const fac = new x402Facilitator().register(NETWORK, new FacilitatorScheme({ signer, requireFinalization: true, finalizationTimeoutMs: 90_000, maxExpiryOffsetSeconds: 300 }));
  const client: FacilitatorClient = {
    verify: (p, r) => fac.verify(p, r),
    settle: (p, r) => fac.settle(p, r),
    getSupported: async () => fac.getSupported() as any,
  };
  return client;
}

/** The seller's HTTP resource server: the quote route answers 402 until a sponsored x402 payment settles. */
export async function buildSellerPaywall() {
  const seller = roleAddress('seller');
  if (!seller) throw new Error('SURETY_SELLER_ADDRESS missing');
  const server = new x402ResourceServer(buildFacilitator()).register(NETWORK, new ServerScheme());
  const http = new x402HTTPResourceServer(server, {
    [QUOTE_ROUTE]: {
      accepts: { scheme: 'exact', network: NETWORK, payTo: seller, price: { amount: QUOTE_FEE, asset: QUOTE_ASSET }, maxTimeoutSeconds: 120 },
      description: 'Surety counterparty-brief quote: spec acceptance and escrow terms from the seller agent',
      mimeType: 'application/json',
    },
  });
  await http.initialize();
  return http;
}

/** An x402 buying client for one agent role. Never broadcasts: the sponsor facilitator submits. */
export function buildBuyerClient(role: Role) {
  const addr = roleAddress(role);
  if (!addr) throw new Error(`address for ${role} missing`);
  const scheme = new ClientScheme(
    { accountAddress: sdk.AccountAddress.fromBase58(addr), signer: sdk.buildBasicAccountSigner(roleKey(role)) },
    { grpcUrl: `${GRPC.host}:${GRPC.port}`, useTls: true },
  );
  // The PLT is not a default asset: allow it explicitly, capped at five quote fees per payment.
  const client = new x402Client().register('ccd:*', scheme).setSpendControls({ allowedAssets: [{ network: NETWORK, asset: QUOTE_ASSET, maxAmountPerPayment: String(BigInt(QUOTE_FEE) * 5n) }] });
  return new x402HTTPClient(client);
}

/** GET/POST with automatic 402 handling. Returns the final response plus the settled payment, if any. */
export async function fetchWithPayment(client: x402HTTPClient, url: string, init: { method: string; body?: string; headers?: Record<string, string> }) {
  const first = await fetch(url, init);
  if (first.status !== 402) return { res: first, payment: null as null | { tx: string; url?: string; payer?: string } };
  const body = await first.json().catch(() => undefined);
  const required = client.getPaymentRequiredResponse((h) => first.headers.get(h), body);
  const payload = await client.createPaymentPayload(required);
  const second = await fetch(url, { ...init, headers: { ...init.headers, ...client.encodePaymentSignatureHeader(payload) } });
  const settle = second.ok ? client.getPaymentSettleResponse((h) => second.headers.get(h)) : null;
  return { res: second, payment: settle ? { tx: settle.transaction, url: getExplorerTxUrl(NETWORK, settle.transaction), payer: settle.payer } : null, required };
}
