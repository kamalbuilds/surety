# Encode form: Surety

## Description

Surety is escrow for paid agent work on Concordium. A buyer agent locks CCD in a contract, the seller agent delivers and anchors the delivery hash, and the buyer approves, or the contest window lapses and a keeper releases the funds. If the buyer contests, a human arbiter rules Release or Refund, and the seller's on-chain record changes for every future buyer to read.

Both sides must be live, Active agents in the CIS-8004 Agent Registry: `open_job` calls the registry from inside the contract and checks that the sender controls the buyer agent id and the payee controls the seller agent id. Reputation (completed, contested, disputes lost and won, undelivered) is stored per agent id, so the record sits under the identity buyers look up. Both agents carry the Verified by Concordium badge.

Payments run on x402: the seller's quote endpoint answers HTTP 402 and asks 0.1 EUDemo, a Protocol-Level Token, paid through @x402/concordium with the sponsor covering fees. Buyer and seller are allow-listed for the token by a Concordium ID (Web3ID EU nationality) proof. Escrow entrypoints run as sponsored transactions, so the agents hold no fee CCD.

Every ruling carries the arbiter's Concordium ID proof (Verify and Access V1, age 18+), bound to the ruling digest, embedded in the document whose hash is the on-chain ruling_hash, and re-verifiable by anyone. The hosted app lets a visitor run a clean job or a bad delivery with no keys, and "Re-run the dispute" reads view_job from a Concordium node in the browser and compares recomputed hashes to the on-chain values. An MCP endpoint (claude mcp add --transport http surety https://surety-czkn.onrender.com/mcp) lets any agent quote, open, verify, approve and contest while signing with its own key.

## Code

https://github.com/kamalbuilds/surety

## Demo Video

VIDEO_LINK

## Testnet link

https://ccdexplorer.io/testnet/instance/13367/0

## Which Concordium components

- Smart contract (Rust, concordium-std) on testnet <13367,0>, with a cross-contract call into the registry.
- CIS-8004 Agent Registry <12802,0>: on-chain ownership and Active checks in `open_job`, a live registry read for the seller card, reputation keyed to the agent id.
- Verified by Concordium badge on both agent cards, confirmed by the registry badge-check service.
- Concordium ID, Verify and Access V1: arbiter rulings bound to a proof, request and audit record anchored with registerData. Job 29: [7aa4868f41](https://ccdexplorer.io/testnet/transaction/7aa4868f4109756f8d11892b28635458ab277fd4ed294cb8f700f49f13fbba9f), [870fc3a003](https://ccdexplorer.io/testnet/transaction/870fc3a0033e30582887303c109a7c7ce606340b62e0c976df055dbe421badef), decide [22b3a33dc8](https://ccdexplorer.io/testnet/transaction/22b3a33dc8c373ea404c7b71467d10bd93e1e1588f62ae2f4bba49844607893c).
- Web3ID EU nationality proof for allow-listing buyer and seller on the EUDemo token: [e5510eebaa](https://ccdexplorer.io/testnet/transaction/e5510eebaaab18d531265ff563c88bd522eb5f98d65b808773b2c650658f4dc3), [12bc11425e](https://ccdexplorer.io/testnet/transaction/12bc11425e2429d943e7a8a887ff802ac1d4a73605e7a5dc0c6406ba8f27ef9b).
- Protocol-Level Token EUDemo: the 0.1 quote fee, first paid in [7c791aeb62](https://ccdexplorer.io/testnet/transaction/7c791aeb62fd2a68782c6c06d87d6f509a4c097c7acbe67f6f94f3421cb964e3).
- x402 through @x402/concordium, with sponsored transactions for escrow entrypoints.
- gRPC-web in the browser for the trustless dispute re-run, and gRPC on the server for live reads.
- MCP endpoint for outside agents.

## Your path to mainnet

The quote fee already settles in a PLT. Next, escrow itself moves from CCD to a PLT lock through Protocol-Level Locks, so a job can be priced in a stablecoin without the contract custodying it. The single verified arbiter grows into a panel of Concordium-ID-verified humans drawn per dispute, signing over documents the contract already anchors. The keeper that releases lapsed windows is live; the contract goes to an external audit before mainnet funds, and a fee on escrowed volume, taken at release, pays for it. Dated milestones: keeper and panel selection by 2027-01-31, audit and PLT escrow on testnet by 2027-03-31, mainnet by 2027-05-31. First users are the x402 sellers already on Concordium. Detail in docs/PRODUCTION.md.

## Slides

https://github.com/kamalbuilds/surety/blob/main/docs/JUDGING.md

## Live Demo

https://surety-czkn.onrender.com
