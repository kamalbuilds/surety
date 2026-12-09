# SURETY: build spec (lead-owned, peers read, do not edit without lead)

Deadline: Encode Concordium Trusted Agents Hackathon, submissions close 2026-12-09 23:59 UTC. Judging Dec 10-11.
Judging (verbatim intent): depth of integration with Concordium identity, the CIS-8004 Agent Registry and agent payments;
credible path to production; clear end-to-end demo; usefulness.

## Product, one line
Escrow for paid agent work. A buyer agent locks CCD in a Concordium contract for a job, the seller agent delivers,
the delivery hash is anchored, the buyer approves or a contest window lapses and it auto-releases. If the buyer contests,
a human arbiter rules Release or Refund, and the seller agent's on-chain record (keyed to its CIS-8004 agent id) changes.
Both sides must be registered agents in the CIS-8004 Agent Registry on testnet <12802,0>; identity is the collateral.

## Why it is not a copy (rivals read on GitHub 2026-12-09)
- predgeAI/predge-concordium: seller bond, refund per API call on a Predge-signed verdict. Surety: buyer-funded escrow for a
  whole job (hours of work), delivery anchored, contest window, auto-release, human arbiter, reputation per registry agent id.
- PugarHuda/kuasa: insurance pool claims. Different product.
- HarshAnand1900/accountable-report-inbox (MIT): escrow for bug reports only. We adapt its registry check (clone at /tmp/rivals/accountable-report-inbox).
- OpenTab: "a buyer cannot yet contest an answer it has already acknowledged". Surety is the contest.

## Contract: contracts/surety-escrow (Rust, concordium-std, wasm32v1-none, embedded schema so CCDExplorer decodes)
State: jobs map, reputation map keyed by seller agent id, config {registry ContractAddress, arbiter AccountAddress, contest_window_ms}.
Entrypoints:
- init {registry, arbiter, contest_window_ms}
- open_job (payable CCD) {buyer_agent_id: u64, seller_agent_id: u64, seller: AccountAddress, spec_hash: [u8;32], deliver_by: Timestamp} -> job_id.
  Checks in the registry that buyer_agent_id's wallet/owner is the sender and seller_agent_id's wallet/owner is `seller`, both active.
- deliver {job_id, delivery_hash: [u8;32]}  seller only, before deliver_by.
- approve {job_id}  buyer only -> transfer to seller.
- contest {job_id, evidence_hash: [u8;32]}  buyer only, within contest window after delivery.
- release {job_id}  anyone, after window, delivered, not contested -> transfer to seller.
- refund_undelivered {job_id}  buyer, after deliver_by with no delivery -> refund.
- decide {job_id, outcome: Release|Refund, ruling_hash: [u8;32]}  arbiter only, contested jobs only.
- view_job {job_id}, view_jobs, view_reputation {agent_id} -> {completed, contested, disputes_lost, disputes_won, undelivered}.
Events: JobOpened, Delivered, Approved, Contested, Released, Refunded, Decided. Unit tests for every transition and every unauthorized caller.

## Off-chain: server/ (Node 24, TypeScript)
- Seller agent: real work, no LLM key needed. Sells a "counterparty brief" on a Concordium testnet agent/account: registry entry
  (agent id, owner, wallet, card hash, status, badge), account balance and age, recent tx count, read live over gRPC at a block height.
- Job spec = canonical JSON {subject_agent_id, required_fields[], min_block_height, price}. spec_hash = sha256 of it.
- Buyer agent: discovers seller, receives the x402 402 with surety terms, funds open_job, waits for delivery, verifies the brief
  against the spec mechanically (subject matches, block height >= min, required fields present, sha256(brief) == on-chain delivery_hash),
  then approve or contest with evidence_hash = sha256(verification report).
- x402: use @x402/concordium (read its source in node_modules). Fees sponsored (Protocol 10 sponsored transactions); agents hold no fee CCD.
  Prefer: seller's endpoint answers 402 with an escrow requirement; buyer's payment is the sponsored open_job call. If the library
  cannot express that, use x402 exact for the quote fee and a sponsored contract update for escrow, and say so in docs.
- Scenarios: POST /api/run {scenario: "clean"|"bad"}. clean: open, deliver, verify ok, approve. bad: seller delivers a brief on the wrong
  subject or a stale block, buyer verification fails, contest, arbiter rules Refund via POST /api/jobs/:id/decide, reputation drops.
- Read API (live from chain, never cached fiction): GET /api/jobs, GET /api/jobs/:id (timeline with tx hashes + ccdexplorer.io/testnet links,
  spec, brief, verification report), GET /api/agents/:id/reputation, GET /api/health.

## web/ (single page app, served by the server or standalone)
Live job board, job timeline with explorer links, verification diff on a contested job, arbiter panel (Release/Refund), seller reputation card
pulled from the contract, buttons "Run a clean job" and "Run a bad delivery". No mock data: if the API is down, say so.

## Chain facts
- Testnet Agent Registry (CIS-8004): <12802,0>. Explorer: https://ccdexplorer.io/testnet/...
- Contracts cannot hold PLTs today; escrow is CCD. Mainnet path: Protocol-Level Locks for PLT escrow (Concordium docs say coming soon).
- Keys: repo .env only (gitignored, chmod 600). Never print a full private key. Never commit keys.

## Lanes (one owner per path; never edit another lane's files, ask the lead)
- chain: contracts/, scripts/chain/, deployments.json, .env (accounts, faucet, deploy, init, registry registration of buyer + seller agents).
- agents: server/ (seller, buyer, arbiter, x402, API).
- web: web/.
- lead: SPEC.md, README.md, docs/, gtm/.
Interface between lanes: deployments.json {network, contract: {index, subindex}, moduleRef, registry, accounts: {buyer, seller, arbiter, sponsor addresses}, agents: {buyer_agent_id, seller_agent_id}}
and the contract schema (contracts/surety-escrow/schema). Coordinate through these files.

## Rules (owner's global rules)
Production code only: no mocks, stubs, placeholders, fake data, TODOs. Verified, not written: a tx hash is an accepted request; poll to finalization and
assert state. A check that cannot fail is worse than none. No em dashes in any text. No prize amounts. Commit after every solid step with
`git -c user.name=kamalbuilds -c user.email=geniusamansingh@gmail.com commit` (only your own lane's paths; git add explicit paths).
