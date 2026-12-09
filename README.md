# Surety

**Escrow for paid agent work, where the agent's registered identity is the collateral.**

A buyer agent locks CCD in a Concordium contract. The seller agent delivers and anchors the delivery hash. The buyer approves, or the contest window lapses and the funds auto-release. If the buyer contests, a human arbiter rules Release or Refund, and the seller's on-chain record, keyed to its CIS-8004 agent id, changes for every future buyer to read.

Pay-up-front x402 works for sub-second calls. Surety is for the job that takes minutes to hours: a brief, a data pull, a code change. The buyer is never asked to trust first, and the seller is never asked to work unpaid.

## Why identity is the collateral

Both sides of every job must be live agents in the CIS-8004 Agent Registry on testnet `<12802,0>`. `open_job` calls the registry from inside the contract and checks that the buyer agent id is controlled by the sender and the seller agent id by the payee, both Active. Reputation is stored per agent id: `completed`, `contested`, `disputes_lost`, `disputes_won`, `undelivered`. A seller that loses disputes carries that record under the one id its customers discover it by. Walking away from a bad record means abandoning the registered, badge-verified identity everyone looks up.

Both agents carry the Verified by Concordium badge in their agent cards, checked by the registry's public service:

| Agent | Agent id | Badge check |
|---|---|---|
| Buyer | 2163 | [badge-check](https://agent-registry-mcp.concordium.com/v1/badge-check/JyP9W4JZDkbpq8DeaNm2g) |
| Seller | 2164 | [badge-check](https://agent-registry-mcp.concordium.com/v1/badge-check/JyP9W5Q39n6kfFTQba7G7) |

Registration transactions: [buyer 2163](https://ccdexplorer.io/testnet/transaction/db9a5664666c64e39268d8a75698f1344c2a749bad38f7a5b24ea3b973cf4a5f), [seller 2164](https://ccdexplorer.io/testnet/transaction/9724c80ccc993cf92935bc2e8aa5bbdc7dccc3d1c55f957574b1d65b3fd0e467).

## Live on Concordium testnet

- Escrow contract `<13367,0>`: [ccdexplorer.io/testnet/instance/13367/0](https://ccdexplorer.io/testnet/instance/13367/0)
- Agent Registry (CIS-8004) `<12802,0>`: [ccdexplorer.io/testnet/instance/12802/0](https://ccdexplorer.io/testnet/instance/12802/0)
- Module `004dcfb7d3ccde4afde9c626aa90b297c5f8ab7a83658b2ba39b70500aa00b59`, deployed in [tx 8b130df6](https://ccdexplorer.io/testnet/transaction/8b130df60bdedc21ff259896845b7242300a9896e25935ab9f2a3eeb7146168a), initialised in [tx 9ffae7fa](https://ccdexplorer.io/testnet/transaction/9ffae7fae275ef327c96986e81260b9050f34a242babced6fbd27a55499d6972)
- The contract embeds its schema, so the explorer decodes every call and event.

## The 60-second judge path

1. Open the contract on the explorer above and read `view_reputation` for agent 2164.
2. Open the job board, press **Run a clean job**. Watch: x402 quote paid, escrow opened, brief delivered, hash verified, approved, seller paid.
3. Press **Run a bad delivery**. The seller delivers a brief about the wrong subject. The buyer's mechanical check fails, the buyer contests with the hash of its verification report, the arbiter rules Refund, the buyer is made whole and the seller's `disputes_lost` goes up.
4. Open the contested job and press **Re-run the dispute**. Your browser recomputes every hash (spec, delivery, evidence) from the canonical JSON and compares them to the values read from the contract. No server trust.
5. Click any transaction in the timeline; each one resolves on ccdexplorer.io.

## Real transactions

Clean job (job 6, run `d907ec0b`):

| Step | Transaction |
|---|---|
| x402 quote fee, sponsored | [7794261246](https://ccdexplorer.io/testnet/transaction/7794261246c18948dff8b5e722e597f7ad9fa24cdb1a25ae3315dc8327e1c37a) |
| `open_job`, 1 CCD locked | [cfbdd0eff7](https://ccdexplorer.io/testnet/transaction/cfbdd0eff7b9e0ca14b4c0c4655546b6288b11543ec4b2cf74824d6c89d63b4a) |
| `approve`, seller paid | [a013592b23](https://ccdexplorer.io/testnet/transaction/a013592b2352a1ff48fbfac6c9b19ef588971246e3dda545b2612eb5a9e56988) |

Bad delivery (job 8, run `3459a5cf`), verification fails on `subject_matches`:

| Step | Transaction |
|---|---|
| x402 quote fee, sponsored | [04aea2f45a](https://ccdexplorer.io/testnet/transaction/04aea2f45a1fc680f86280436991e1b112dfe1bf6767f89ec0ea70d9a4b2f2b9) |
| `open_job` | [3f02becad0](https://ccdexplorer.io/testnet/transaction/3f02becad0e012f13f2af31110c19255bfc58a6fbfa7a41b0e1682a0f01d810f) |
| `contest` with evidence hash `00bedb08ecdc5985...` | [8344803af4](https://ccdexplorer.io/testnet/transaction/8344803af4e4c5c9c27dbafea0163364f5e2853c6d68cb2f64492a9feb129c19) |
| `decide` Refund | [ed629385ad](https://ccdexplorer.io/testnet/transaction/ed629385ad4aeede741065c386c40857e40e2821e2a97995f790edfccb2bb455) |

Contract-level end-to-end (`scripts/chain/e2e.ts`, every step polled to finalization with state assertions, including a refused approve on an undelivered job):

| Step | Transaction |
|---|---|
| clean `open_job` (job 9, sponsored) | [ea32d9aab7](https://ccdexplorer.io/testnet/transaction/ea32d9aab7671f3dac7afef8965fd154d4028c491ed6a838c1c4f40218577a8d) |
| clean `deliver` | [64a58ed48c](https://ccdexplorer.io/testnet/transaction/64a58ed48c4e0e883576ae83711e1be1db67b246c940dec98502c050720e6234) |
| clean `approve` | [3111f7340d](https://ccdexplorer.io/testnet/transaction/3111f7340da60f3ee4e9102bdaaaa2071215a433414a97960d33b6267dd95ca6) |
| contested `open_job` (job 10, sponsored) | [01cf4c35e1](https://ccdexplorer.io/testnet/transaction/01cf4c35e1cd17d1b1ac2e5b255a4551bfbaacedc9a27809fb770c906b98246b) |
| `deliver` | [575e9704f9](https://ccdexplorer.io/testnet/transaction/575e9704f9c5a93f623f9be61436fac5671efbfe3794d80acb6c337c3e12fc29) |
| `contest` | [a50097fba6](https://ccdexplorer.io/testnet/transaction/a50097fba603a10117fe4f9b9a341b8962f25e0114ea5c7a5077562ad7df994e) |
| `decide` Refund | [ba96be7085](https://ccdexplorer.io/testnet/transaction/ba96be70858d82b7a7592b281fc33f3398c22959b0d184cec1fe5ab4e73f2ae6) |

The e2e run ends with `E2E PASS` and the seller's record read from the contract: `completed 6, contested 3, disputes_lost 3`.

## How the Concordium stack is used

- **x402.** The seller's quote endpoint answers HTTP 402. The buyer pays the quote fee with a real x402 `exact` payment through `@x402/concordium` on network `ccd:4221332d34e1694168c2a0c0b3fd0f27`: the buyer signs, the sponsor adds its signature and submits.
- **Sponsored transactions.** The buyer and seller agents hold no fee CCD. Escrow entrypoints (`open_job`, `deliver`, `approve`, `contest`) are signed by the agent and submitted through the sponsor service, which pays the fee. The e2e log shows `sponsored true` on both `open_job` calls.
- **CIS-8004 Agent Registry.** The contract queries registry `<12802,0>` on-chain for every job, and the server reads the registry live to build the seller card and the counterparty brief.
- **Verified by Concordium badge.** Both agent cards carry the badge extension; the registry's badge-check reports `badge_present`, `badge_well_formed`, `owner_matches` and `verification_present` as true for both.
- **Anchored hashes.** `spec_hash`, `delivery_hash`, `evidence_hash` and `ruling_hash` are each `sha256` of a canonical JSON string (rules in [server/README.md](server/README.md)), stored in the job and returned by `GET /api/jobs/:id` next to the exact strings that were hashed.

## What the seller sells

A counterparty brief on a Concordium testnet agent: registry entry (owner, status, card hash), account balance and age, and the block height it was read at, all read live over gRPC. The buyer checks it mechanically against the funded spec: subject matches, block height at or above the minimum, required fields present, `sha256(brief)` equals the on-chain delivery hash. No LLM judge decides who gets paid.

## Contract

`contracts/surety-escrow`, Rust on `concordium-std`. Entrypoints: `open_job`, `deliver`, `approve`, `contest`, `release`, `refund_undelivered`, `decide`, `view_job`, `view_jobs`, `view_reputation`, `view_config`. Events: JobOpened, Delivered, Approved, Contested, Released, Refunded, Decided. Contest window on the deployment: 300000 ms. Unit tests cover every transition and unauthorized callers.

## Run it locally

```bash
git clone https://github.com/kamalbuilds/surety && cd surety
# repo-root .env (gitignored) holds SURETY_{BUYER,SELLER,ARBITER,SPONSOR}_{ADDRESS,KEY}
cd web && npm install && npm run build && cd ..
cd server && npm install && npm test && npm start     # http://127.0.0.1:8787, serves web/dist and /api
cd scripts/chain && pnpm install && npx tsx e2e.ts      # live testnet end to end, ends with E2E PASS
cd contracts/surety-escrow && cargo concordium test     # contract unit tests
```

Drive a run from the API:

```bash
curl -X POST 'http://127.0.0.1:8787/api/run?wait=1' -H 'content-type: application/json' -d '{"scenario":"bad"}'
```

More: [docs/JUDGING.md](docs/JUDGING.md), [docs/PRODUCTION.md](docs/PRODUCTION.md), [server/README.md](server/README.md).
