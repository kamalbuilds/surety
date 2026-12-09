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
| `POST /api/seller/quote` | spec body; answers HTTP 402 (x402 exact, sponsored CCD fee) then the escrow terms |
| `GET /api/seller/briefs/:sha256` | delivered brief by content hash |
| `POST /api/sponsor` | sponsor service: pays fees for escrow entrypoints signed by the agent accounts |
| `GET /api/jobs`, `GET /api/jobs/:id` | live from the contract plus timeline with tx hashes and explorer links |
| `POST /api/jobs/:id/decide` | arbiter ruling `{outcome: "Release"|"Refund", note}` on a contested job |
| `GET /api/agents/:id/reputation` | contract reputation plus registry entry |
| `POST /api/run` | `{scenario: "clean"|"bad", fault?: "wrong_subject"|"stale", arbiter?: "auto"|"manual"}`, returns 202 and `run_id`; `?wait=1` blocks until done |
| `GET /api/runs/:id` | step log of a run |

## Payment flow

The quote fee is a real x402 `exact` payment (`@x402/concordium`): the buyer signs a V1 sponsored CCD transfer, the sponsor account adds its signature, pays the fee and submits. The escrow itself is a sponsored `open_job` contract update (the x402 exact scheme settles transfers only), signed by the buyer and submitted through the sponsor service.
