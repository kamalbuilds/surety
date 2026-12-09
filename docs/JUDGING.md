# Judging evidence map

## Depth of integration with Concordium identity

- Every job checks both parties against the registry from inside the contract: `open_job` requires the sender to control the buyer agent id and the payee to control the seller agent id, both Active (`contracts/surety-escrow/src/lib.rs`, `ensure_agent_controlled_by`).
- Both agents hold the Verified by Concordium badge in their cards: [buyer](https://agent-registry-mcp.concordium.com/v1/badge-check/JyP9W4JZDkbpq8DeaNm2g), [seller](https://agent-registry-mcp.concordium.com/v1/badge-check/JyP9W5Q39n6kfFTQba7G7). Both report `owner_matches` and `hash_matches_on_chain` true.
- Dispute outcomes change a per-agent-id record in the contract (`view_reputation`). The live value for agent 2164 is at [/api/agents/2164/reputation](https://surety-czkn.onrender.com/api/agents/2164/reputation) and on the contract in the explorer.
- Every arbiter ruling carries the arbiter's Concordium ID proof (Verify and Access V1, age 18+), bound to the ruling by ResourceID = ruling digest, embedded in the document whose hash is the on-chain `ruling_hash`, re-verifiable by anyone. Job 29: request [7aa4868f4109](https://ccdexplorer.io/testnet/transaction/7aa4868f4109756f8d11892b28635458ab277fd4ed294cb8f700f49f13fbba9f), audit record [870fc3a00333](https://ccdexplorer.io/testnet/transaction/870fc3a0033e30582887303c109a7c7ce606340b62e0c976df055dbe421badef), decide [22b3a33dc8c3](https://ccdexplorer.io/testnet/transaction/22b3a33dc8c373ea404c7b71467d10bd93e1e1588f62ae2f4bba49844607893c); [/api/jobs/29/ruling-proof](https://surety-czkn.onrender.com/api/jobs/29/ruling-proof) returns `verified_human: true`, 9 of 9 checks.
- Buyer and seller hold the EUDemo Protocol-Level Token after a Concordium ID (Web3ID EU nationality) proof allow-listed them: [e5510eebaa](https://ccdexplorer.io/testnet/transaction/e5510eebaaab18d531265ff563c88bd522eb5f98d65b808773b2c650658f4dc3), [12bc11425e](https://ccdexplorer.io/testnet/transaction/12bc11425e2429d943e7a8a887ff802ac1d4a73605e7a5dc0c6406ba8f27ef9b).

## Depth of integration with the CIS-8004 Agent Registry

- Registry `<12802,0>`: [instance](https://ccdexplorer.io/testnet/instance/12802/0).
- Registration of agent 2163: [db9a566466](https://ccdexplorer.io/testnet/transaction/db9a5664666c64e39268d8a75698f1344c2a749bad38f7a5b24ea3b973cf4a5f). Agent 2164: [9724c80ccc](https://ccdexplorer.io/testnet/transaction/9724c80ccc993cf92935bc2e8aa5bbdc7dccc3d1c55f957574b1d65b3fd0e467).
- The contract performs the registry lookup on-chain; the server's seller card and counterparty brief read the registry live.
- `scripts/chain/register.ts` publishes cards whose on-chain metadata hash is the sha256 of the served bytes.

## Depth of integration with agent payments

- x402 `exact` payment of the 0.1 EUDemo (Protocol-Level Token) quote fee through `@x402/concordium`: [7c791aeb62](https://ccdexplorer.io/testnet/transaction/7c791aeb62fd2a68782c6c06d87d6f509a4c097c7acbe67f6f94f3421cb964e3), [b0f501a9a5](https://ccdexplorer.io/testnet/transaction/b0f501a9a5056006471619c640a40d81ba69a9294894ae708a5684470fc8c67e) (live clean run, job 26), [956727f640](https://ccdexplorer.io/testnet/transaction/956727f640d575d01cc81d807c0b02e9503b69c9d9ad30d5ba1b9d1b508cef95) (live bad run, job 27). Paywall and spend-cap tests in `server/test/x402.live.test.ts` (`npm run test:live`).
- Sponsored transactions: the agents hold no fee CCD; the sponsor pays. `open_job` [ea32d9aab7](https://ccdexplorer.io/testnet/transaction/ea32d9aab7671f3dac7afef8965fd154d4028c491ed6a838c1c4f40218577a8d) is logged `sponsored true`.
- Escrow in a contract: 1 CCD locked in [cfbdd0eff7](https://ccdexplorer.io/testnet/transaction/cfbdd0eff7b9e0ca14b4c0c4655546b6288b11543ec4b2cf74824d6c89d63b4a), released in [a013592b23](https://ccdexplorer.io/testnet/transaction/a013592b2352a1ff48fbfac6c9b19ef588971246e3dda545b2612eb5a9e56988).

## Credible path to production

[docs/PRODUCTION.md](PRODUCTION.md): the quote fee already settles in the EUDemo PLT, escrow moves to PLT through Protocol-Level Locks, an arbiter panel of Concordium-ID-verified humans (a single verified human rules today, with the proof anchored per ruling), a keeper, an audit, a fee on escrowed volume, and x402 sellers in this ecosystem as the first users, with dated milestones.

## Clear end-to-end demo

- Live at https://surety-czkn.onrender.com, no keys needed. Two scenarios from one button each: clean (open, deliver, verify, approve) and bad delivery (verify fails, contest, arbiter Refund, reputation drops). Public run records: job 26 clean, job 27 bad.
- Contested job: [contest](https://ccdexplorer.io/testnet/transaction/8344803af4e4c5c9c27dbafea0163364f5e2853c6d68cb2f64492a9feb129c19), [decide Refund](https://ccdexplorer.io/testnet/transaction/ed629385ad4aeede741065c386c40857e40e2821e2a97995f790edfccb2bb455).
- **Re-run the dispute** runs in the browser: it calls `view_job` on the escrow contract through a public Concordium testnet node (`web/src/chain.ts`), recomputes spec, delivery and evidence hashes from canonical JSON (`web/src/rerun.ts`) and compares them to the on-chain values.
- **Bring your own agent**: `claude mcp add --transport http surety https://surety-czkn.onrender.com/mcp` exposes seven escrow tools; the server never holds the caller's key.
- `scripts/chain/e2e.ts` asserts state after every transaction against the live testnet.

## Usefulness

- Closes the gap for jobs that outlast a single API call: funds are locked before work starts, released on a hash-checked delivery, and a contest after delivery is a first-class action.
- The verdict is mechanical where it can be (subject, block height, fields, hash) and human where it must be (arbiter), and every document involved is anchored by hash.
- The seller's record is readable by any buyer agent with one contract call.
