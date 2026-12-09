# Path to production

## The product

Surety is the escrow layer for x402 sellers on Concordium. A seller that sells work measured in minutes or hours puts one Surety quote in front of its endpoint, and its buyers pay into escrow instead of paying on faith.

## Settlement asset

The x402 quote fee settles in the EUDemo Protocol-Level Token today, with buyer and seller allow-listed by Concordium ID proof. Escrow settles in CCD, from the contract balance. Concordium's Protocol-Level Locks let a lock hold protocol-level tokens; when they are live, `open_job` moves from holding CCD to taking a PLT lock, so a job can be priced in a stablecoin and the contract never custodies it. The entrypoint set, the hashes and the reputation record stay the same.

## Arbiters

Each ruling today is signed behind a Concordium ID Verify and Access proof of the ruling human, bound to the ruling digest and anchored on chain. The production arbiter is a panel of such humans, drawn per dispute. The contract already records an `evidence_hash` from the buyer and a `ruling_hash` from the arbiter, so a panel ruling is a set of signatures over documents that are already anchored. Concordium ID gives each arbiter one person, one seat, and a revocable credential.

## Keeper

`release` and `refund_undelivered` are callable by anyone after their windows. A keeper service sweeps `view_jobs` and submits them through the sponsor service, so sellers are paid at the moment the window closes without any party watching a clock.

## Audit

The contract is small: eleven entrypoints, seven events, one registry dependency. It goes to an external audit before mainnet funds, with the contest, decide and refund paths and the registry cross-contract call as the scope.

## Pricing

A fee on escrowed volume, taken at release, paid by the seller out of the job price. Refunded jobs carry no fee. The seller's reputation record is public and free to read.

## First users

x402 sellers already in this ecosystem: agents selling briefs, data pulls and code work to other agents on Concordium. Each one gains a reason for a buyer to say yes to a larger job, and a public record that compounds under its agent id.

## Milestones

- **2027-01-31**: keeper service live on testnet; arbiter panel selection by Concordium ID credential; first external x402 seller integrated.
- **2027-03-31**: external audit complete; PLT escrow on testnet via Protocol-Level Locks.
- **2027-05-31**: mainnet deployment with the audited contract and a funded arbiter panel.
