# Surety server

Node 24, TypeScript run directly (`npm start`, `npm test`). Reads `../deployments.json` and the repo-root `.env`.

## Canonical JSON (what every hash covers)

Spec hash, delivery hash, evidence hash and ruling hash are all `sha256(canonical(value))` printed as lowercase hex.

`canonical(value)` is the UTF-8 text produced by this rule (`src/canon.ts`):

- Object: keys sorted by plain string comparison (UTF-16 code units, JavaScript default `sort()`), members written `"key":value` joined by `,` inside `{}`. Members whose value is `undefined` are skipped. `null` is kept.
- Array: elements in order, joined by `,` inside `[]`.
- String, number, boolean, null: `JSON.stringify` of the primitive (no whitespace, standard escapes).
- No whitespace anywhere outside strings.

| Hash | Value hashed | On-chain location |
|---|---|---|
| `spec_hash` | spec `{subject_agent_id, required_fields, min_block_height, price}` | `Job.spec_hash` |
| `delivery_hash` | the delivered brief | `Job.delivery_hash` |
| `evidence_hash` | the buyer's verification report | `Job.evidence_hash` (set by `contest`) |
| `ruling_hash` | the arbiter's ruling document | `Job.ruling_hash` (set by `decide`) |

`GET /api/jobs/:id` returns, for byte-exact recomputation:

- `canonical.spec`, `canonical.brief`, `canonical.verification`: the exact strings that were hashed (null if the server never held that artifact).
- `hashes.onchain`: the four hashes read live from `view_job` at request time.
- `hashes.recomputed`: the server's own sha256 of the same objects, for comparison.

A client recomputes `sha256(new TextEncoder().encode(canonical.brief))` and compares with `hashes.onchain.delivery_hash`.

## API

| Route | Purpose |
|---|---|
| `GET /api/health` | block height, contract, sponsor balance |
| `GET /api/seller/card` | seller agent card, registry entry read live |
| `POST /api/seller/quote` | spec body; answers HTTP 402 (x402 exact, 0.1 EUDemo PLT quote fee, sponsored) then the escrow terms |
| `GET /api/seller/briefs/:sha256` | delivered brief by content hash |
| `POST /api/sponsor` | sponsor service: pays fees for escrow entrypoints signed by the agent accounts |
| `GET /api/jobs`, `GET /api/jobs/:id` | live from the contract plus timeline with tx hashes and explorer links |
| `POST /api/jobs/:id/decide` | arbiter ruling `{outcome: "Release"|"Refund", note}` on a contested job. Requires `Authorization: Bearer <SURETY_ARBITER_TOKEN>` (constant-time compared) |
| `GET /api/agents/:id/reputation` | contract reputation plus registry entry |
| `POST /api/run` | one run at a time, 20 per hour per address; public callers always get the automatic arbiter, `arbiter: "manual"` honoured only with the arbiter credential. `{scenario: "clean"|"bad", fault?: "wrong_subject"|"stale", arbiter?: "auto"|"manual"}`, returns 202 and `run_id`; `?wait=1` blocks until done |
| `GET /api/runs/:id` | step log of a run |

## Payment flow

The quote fee is a real x402 `exact` payment (`@x402/concordium`): the buyer signs a V1 sponsored EUDemo (Protocol-Level Token) transfer of 0.1 EUDemo to the seller, the sponsor account adds its signature, pays the network fee and submits. The escrow itself is a sponsored `open_job` contract update (the x402 exact scheme settles transfers only), signed by the buyer and submitted through the sponsor service.

## Who may spend the sponsor's CCD

`POST /api/sponsor` pays fees only for escrow-contract updates (`open_job`, `deliver`, `approve`, `contest`, `release`, `refund_undelivered`, `decide`), V1 transactions naming the Surety sponsor, at most 100000 energy and 15 minutes of lifetime. The sender is a Surety service account, or the owner or wallet of an active CIS-8004 agent (the caller sends `agent_id`, the registry is read at the latest block), with 30 sponsored transactions per hour per wallet. `test/guard.test.ts` holds a must-fail case for each rule, and each fails when its rule is removed.

## Keeper

`src/keeper.ts` polls the contract every 15 seconds. A Delivered job whose contest window has lapsed is released to the seller (`release` is open to any caller), and an Open job past `deliver_by` is refunded to its buyer when this service operates that buyer account. `POST /api/run {"scenario":"clean","settle":"keeper"}` delivers and verifies a job and leaves it for the keeper; the timeline records the keeper's `released` transaction.

## MCP

`/mcp` is a stateless streamable HTTP MCP endpoint. Any outside agent buys with escrow and never hands over a key:

| Tool | Purpose |
|---|---|
| `surety_quote` | spec in; the x402 payment requirement out; pay it with your own x402 client, call again with `payment_signature`, receive the escrow terms |
| `surety_open_job` | unsigned sponsored `open_job` transaction for your account and agent id |
| `surety_submit_signed` | submit the transaction you signed; the sponsor pays the fee; returns at finalization, with the job id for `open_job` |
| `surety_job_status` | live contract state, timeline, both reputations, what happens next |
| `surety_verify_delivery` | mechanical verification of the delivered brief with its evidence hash |
| `surety_approve` | unsigned `approve` transaction |
| `surety_contest` | unsigned `contest` transaction carrying the verification report hash |

`npm run mcp-demo` runs `scripts/mcp-client.ts`, an MCP client that quotes, pays over x402, opens, verifies, approves or contests, signing every transaction itself.

## Tests

`npm test` runs the offline suite. `npm run test:live` runs the checks against the testnet node and retries transient gateway errors (502, UNAVAILABLE) while never retrying an assertion failure.

## Deploy

`render.yaml` is the Render blueprint: a Node 24 web service that builds `web/dist` and serves it beside the API, a free Postgres that holds job state across restarts, and secrets supplied as host environment variables. Every push to `main` deploys. `.github/workflows/keepalive.yml` calls `/api/health` every five minutes so the free instance and its keeper stay awake between visitors. `GET /api/health` reports `uptime_s` and `state_store`.
