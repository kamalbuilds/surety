# Judging evidence map

## Depth of integration with Concordium identity

- Every job checks both parties against the registry from inside the contract: `open_job` requires the sender to control the buyer agent id and the payee to control the seller agent id, both Active (`contracts/surety-escrow/src/lib.rs`, `ensure_agent_controlled_by`).
- Both agents hold the Verified by Concordium badge in their cards: [buyer](https://agent-registry-mcp.concordium.com/v1/badge-check/JyP9W4JZDkbpq8DeaNm2g), [seller](https://agent-registry-mcp.concordium.com/v1/badge-check/JyP9W5Q39n6kfFTQba7G7). Both report `owner_matches` and `hash_matches_on_chain` true.
- Dispute outcomes change a per-agent-id record in the contract (`view_reputation`). The e2e log ends with `completed 6, contested 3, disputes_lost 3` for agent 2164.

## Depth of integration with the CIS-8004 Agent Registry

- Registry `<12802,0>`: [instance](https://ccdexplorer.io/testnet/instance/12802/0).
- Registration of agent 2163: [db9a566466](https://ccdexplorer.io/testnet/transaction/db9a5664666c64e39268d8a75698f1344c2a749bad38f7a5b24ea3b973cf4a5f). Agent 2164: [9724c80ccc](https://ccdexplorer.io/testnet/transaction/9724c80ccc993cf92935bc2e8aa5bbdc7dccc3d1c55f957574b1d65b3fd0e467).
- The contract performs the registry lookup on-chain; the server's seller card and counterparty brief read the registry live.
- `scripts/chain/register.ts` publishes cards whose on-chain metadata hash is the sha256 of the served bytes.

## Depth of integration with agent payments

- x402 `exact` payment for the quote fee through `@x402/concordium`: [7794261246](https://ccdexplorer.io/testnet/transaction/7794261246c18948dff8b5e722e597f7ad9fa24cdb1a25ae3315dc8327e1c37a) (clean run), [04aea2f45a](https://ccdexplorer.io/testnet/transaction/04aea2f45a1fc680f86280436991e1b112dfe1bf6767f89ec0ea70d9a4b2f2b9) (bad run). Spend-cap and paywall tests in `server/test/x402.test.ts`.
- Sponsored transactions: the agents hold no fee CCD; the sponsor pays. `open_job` [ea32d9aab7](https://ccdexplorer.io/testnet/transaction/ea32d9aab7671f3dac7afef8965fd154d4028c491ed6a838c1c4f40218577a8d) is logged `sponsored true`.
- Escrow in a contract: 1 CCD locked in [cfbdd0eff7](https://ccdexplorer.io/testnet/transaction/cfbdd0eff7b9e0ca14b4c0c4655546b6288b11543ec4b2cf74824d6c89d63b4a), released in [a013592b23](https://ccdexplorer.io/testnet/transaction/a013592b2352a1ff48fbfac6c9b19ef588971246e3dda545b2612eb5a9e56988).

## Credible path to production

[docs/PRODUCTION.md](PRODUCTION.md): PLT escrow through Protocol-Level Locks, an arbiter panel of Concordium-ID-verified humans, a keeper, an audit, a fee on escrowed volume, and x402 sellers in this ecosystem as the first users, with dated milestones.

## Clear end-to-end demo

- Two scenarios from one button each: clean (open, deliver, verify, approve) and bad delivery (verify fails, contest, arbiter Refund, reputation drops). Run records: job 6 clean, job 8 bad.
- Contested job: [contest](https://ccdexplorer.io/testnet/transaction/8344803af4e4c5c9c27dbafea0163364f5e2853c6d68cb2f64492a9feb129c19), [decide Refund](https://ccdexplorer.io/testnet/transaction/ed629385ad4aeede741065c386c40857e40e2821e2a97995f790edfccb2bb455).
- **Re-run the dispute** in the browser recomputes spec, delivery and evidence hashes from canonical JSON and compares them to the contract (`web/src/rerun.ts`).
- `scripts/chain/e2e.ts` asserts state after every transaction against the live testnet.

## Usefulness

- Closes the gap for jobs that outlast a single API call: funds are locked before work starts, released on a hash-checked delivery, and a contest after delivery is a first-class action.
- The verdict is mechanical where it can be (subject, block height, fields, hash) and human where it must be (arbiter), and every document involved is anchored by hash.
- The seller's record is readable by any buyer agent with one contract call.
