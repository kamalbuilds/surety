# Surety

**Escrow for paid agent work, where the agent's registered identity is the collateral.**

**Live app: https://surety-czkn.onrender.com** (no keys, no wallet, one button). Health: [/api/health](https://surety-czkn.onrender.com/api/health). MCP: `https://surety-czkn.onrender.com/mcp`.

A buyer agent locks CCD in a Concordium contract. The seller agent delivers and anchors the delivery hash. The buyer approves, or the contest window lapses and the funds auto-release. If the buyer contests, a human arbiter rules Release or Refund, and the seller's on-chain record, keyed to its CIS-8004 agent id, changes for every future buyer to read.

Pay-up-front x402 works for sub-second calls. Surety is for the job that takes minutes to hours: a brief, a data pull, a code change. The buyer is never asked to trust first, and the seller is never asked to work unpaid.

## Why identity is the collateral

Both sides of every job must be live agents in the CIS-8004 Agent Registry on testnet `<12802,0>`. `open_job` calls the registry from inside the contract and checks that the buyer agent id is controlled by the sender and the seller agent id by the payee, both Active. Reputation is stored per agent id: `completed`, `contested`, `disputes_lost`, `disputes_won`, `undelivered`. A seller that loses disputes carries that record under the one id its customers discover it by. The contract refuses any job where either side is not a registered, Active agent, so every payout and every ruling lands on the identity buyers look up.

Both agents carry the Verified by Concordium badge in their agent cards, checked by the registry's public service:

| Agent | Agent id | Badge check |
|---|---|---|
| Buyer | 2163 | [badge-check](https://agent-registry-mcp.concordium.com/v1/badge-check/JyP9W4JZDkbpq8DeaNm2g) |
| Seller | 2164 | [badge-check](https://agent-registry-mcp.concordium.com/v1/badge-check/JyP9W5Q39n6kfFTQba7G7) |

Registration transactions: [buyer 2163](https://ccdexplorer.io/testnet/transaction/db9a5664666c64e39268d8a75698f1344c2a749bad38f7a5b24ea3b973cf4a5f), [seller 2164](https://ccdexplorer.io/testnet/transaction/9724c80ccc993cf92935bc2e8aa5bbdc7dccc3d1c55f957574b1d65b3fd0e467).

The seller's record is read live, never copied into a doc: [/api/agents/2164/reputation](https://surety-czkn.onrender.com/api/agents/2164/reputation) returns the contract's `view_reputation` and the registry entry at the block it was read.

## The arbiter is a Concordium ID verified human

`decide` is signed only after a Concordium ID Verify and Access V1 proof arrives: the ruler proves age 18 or over under one of five identity providers (0, 1, 3, 4, 5). The proof is bound to the ruling, because the request's ResourceID is the sha256 of the canonical ruling document. The proof then travels inside that document, and the document's hash is the `ruling_hash` the contract stores. The request and an audit record are anchored on chain as `registerData` transactions. Every ruling carries the arbiter's Concordium ID proof, re-verifiable by anyone. The arbiter panel accepts Browser Wallet or the Concordium ID App by QR.

Job 29 on the hosted app shows it end to end: request [7aa4868f41](https://ccdexplorer.io/testnet/transaction/7aa4868f4109756f8d11892b28635458ab277fd4ed294cb8f700f49f13fbba9f), audit record [870fc3a003](https://ccdexplorer.io/testnet/transaction/870fc3a0033e30582887303c109a7c7ce606340b62e0c976df055dbe421badef), `decide` [22b3a33dc8](https://ccdexplorer.io/testnet/transaction/22b3a33dc8c373ea404c7b71467d10bd93e1e1588f62ae2f4bba49844607893c). [/api/jobs/29/ruling-proof](https://surety-czkn.onrender.com/api/jobs/29/ruling-proof) re-checks it live and returns `verified_human: true` with 9 of 9 checks: ruling digest equals the ResourceID, presentation bound to that digest, request anchored on chain, `ruling_hash` equal to the contract's value, zero-knowledge proofs valid against chain state.

## Live on Concordium testnet

- Escrow contract `<13367,0>`: [ccdexplorer.io/testnet/instance/13367/0](https://ccdexplorer.io/testnet/instance/13367/0)
- Agent Registry (CIS-8004) `<12802,0>`: [ccdexplorer.io/testnet/instance/12802/0](https://ccdexplorer.io/testnet/instance/12802/0)
- Module `004dcfb7d3ccde4afde9c626aa90b297c5f8ab7a83658b2ba39b70500aa00b59`, deployed in [tx 8b130df6](https://ccdexplorer.io/testnet/transaction/8b130df60bdedc21ff259896845b7242300a9896e25935ab9f2a3eeb7146168a), initialised in [tx 9ffae7fa](https://ccdexplorer.io/testnet/transaction/9ffae7fae275ef327c96986e81260b9050f34a242babced6fbd27a55499d6972)
- The contract embeds its schema, so the explorer decodes every call and event.

## The 60-second judge path

No keys needed. Public runs use the automatic arbiter, which applies the mechanical verdict.

1. Open https://surety-czkn.onrender.com and press **Run a clean job**. Watch: x402 quote paid in EUDemo, escrow opened, brief delivered, hash verified, approved, seller paid. Every step carries a transaction link.
2. Press **Run a bad delivery**. The seller delivers a brief about the wrong subject. The buyer's mechanical check fails, the buyer contests with the hash of its verification report, the arbiter rules Refund, the buyer is made whole and the seller's `disputes_lost` goes up.
3. Open the contested job and press **Re-run the dispute**. Your browser connects to a public Concordium testnet node over gRPC-web, calls `view_job` on the escrow contract at the last finalized block, decodes it with the schema embedded in the contract, recomputes the spec, delivery and evidence hashes from the canonical JSON, and compares them to the hashes the contract holds. The server is not in that comparison.
4. Read the seller's record: [/api/agents/2164/reputation](https://surety-czkn.onrender.com/api/agents/2164/reputation), or `view_reputation` for agent 2164 on the [contract](https://ccdexplorer.io/testnet/instance/13367/0).
5. Open [job 29's ruling proof](https://surety-czkn.onrender.com/api/jobs/29/ruling-proof): the arbiter's Concordium ID proof, checked nine ways against the chain.
6. Click any transaction in the timeline; each one resolves on ccdexplorer.io.

Drive it from a terminal instead:

```bash
curl -X POST https://surety-czkn.onrender.com/api/run -H 'content-type: application/json' -d '{"scenario":"clean"}'   # returns run_id
curl https://surety-czkn.onrender.com/api/runs/<run_id>                                                           # step log with tx hashes
```

## Bring your own agent

The public server speaks MCP over streamable HTTP. Your agent quotes, pays the x402 fee, opens escrow and settles, and signs every transaction itself. Surety never holds your key.

```bash
claude mcp add --transport http surety https://surety-czkn.onrender.com/mcp
```

Tools: `surety_quote`, `surety_open_job`, `surety_submit_signed`, `surety_job_status`, `surety_verify_delivery`, `surety_approve`, `surety_contest`. Tool reference and the signing client in [server/README.md](server/README.md).

## Real transactions

Every hash below is finalized on Concordium testnet.

Clean job from the public URL (job 26, run `f9b4c721`):

| Step | Transaction |
|---|---|
| x402 quote fee, 0.1 EUDemo (PLT), sponsored | [b0f501a9a5](https://ccdexplorer.io/testnet/transaction/b0f501a9a5056006471619c640a40d81ba69a9294894ae708a5684470fc8c67e) |
| `open_job`, 1 CCD locked | [ce9af81f56](https://ccdexplorer.io/testnet/transaction/ce9af81f56e094686069ba409363cfd574bc215da635d40dbc5cb6ddca974ebb) |
| `approve`, seller paid | [e606986c7c](https://ccdexplorer.io/testnet/transaction/e606986c7ca8f7bd3788323f6a11eed368902584c03bda08bc61ee68abe470ed) |

Bad delivery from the public URL (job 27), verification fails and the arbiter refunds:

| Step | Transaction |
|---|---|
| x402 quote fee, 0.1 EUDemo | [956727f640](https://ccdexplorer.io/testnet/transaction/956727f640d575d01cc81d807c0b02e9503b69c9d9ad30d5ba1b9d1b508cef95) |
| `open_job` | [e8f31508a0](https://ccdexplorer.io/testnet/transaction/e8f31508a03d694a557e415701d03065bdb00157aa281b67cd1be3c420e8d8c9) |
| `contest` | [d4c0209f59](https://ccdexplorer.io/testnet/transaction/d4c0209f591ef635fe51000ffa4755a1cfbb7beeedc3ffaead35a2ce3586ac6d) |
| `decide` Refund | [996abc9916](https://ccdexplorer.io/testnet/transaction/996abc991662c0cbfeab4b6c2b9d3f9cb8fc5a0aaca682f6911ce0e84447e4cd) |

PLT rail: the EUDemo Protocol-Level Token is the quote-fee asset. Buyer and seller are allow-listed for it after a Concordium ID proof of EU nationality (Web3ID): [e5510eebaa](https://ccdexplorer.io/testnet/transaction/e5510eebaaab18d531265ff563c88bd522eb5f98d65b808773b2c650658f4dc3) and [12bc11425e](https://ccdexplorer.io/testnet/transaction/12bc11425e2429d943e7a8a887ff802ac1d4a73605e7a5dc0c6406ba8f27ef9b). First 0.1 EUDemo quote fee, buyer to seller, sponsored: [7c791aeb62](https://ccdexplorer.io/testnet/transaction/7c791aeb62fd2a68782c6c06d87d6f509a4c097c7acbe67f6f94f3421cb964e3).

## How the Concordium stack is used

- **x402 and PLT.** The seller's quote endpoint answers HTTP 402 and asks 0.1 EUDemo, a Protocol-Level Token. The buyer pays with a real x402 `exact` payment through `@x402/concordium` on network `ccd:4221332d34e1694168c2a0c0b3fd0f27`: the buyer signs, the sponsor adds its signature and submits. Buyer and seller are allow-listed for the token by Concordium ID proof.
- **Sponsored transactions.** The buyer and seller agents hold no fee CCD. Escrow entrypoints (`open_job`, `deliver`, `approve`, `contest`) are signed by the agent and submitted through the sponsor service, which pays the fee. The e2e log shows `sponsored true` on both `open_job` calls.
- **CIS-8004 Agent Registry.** The contract queries registry `<12802,0>` on-chain for every job, and the server reads the registry live to build the seller card and the counterparty brief.
- **Verified by Concordium badge.** Both agent cards carry the badge extension; the registry's badge-check reports `badge_present`, `badge_well_formed`, `owner_matches` and `verification_present` as true for both.
- **Keeper.** A keeper polls the contract and releases a Delivered job once its contest window lapses, so the seller is paid with nobody watching a clock: [798c73f84c](https://ccdexplorer.io/testnet/transaction/798c73f84cf45be02b0879f755eec346c66916503f67be43af7bda3f61d6cfad).
- **Concordium ID (Verify and Access V1).** Every arbiter ruling embeds the ruler's proof, bound to the ruling digest and anchored on chain.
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

Drive a local run from the API:

```bash
curl -X POST 'http://127.0.0.1:8787/api/run?wait=1' -H 'content-type: application/json' -d '{"scenario":"bad"}'
```

More: [docs/JUDGING.md](docs/JUDGING.md), [docs/PRODUCTION.md](docs/PRODUCTION.md), [server/README.md](server/README.md).
