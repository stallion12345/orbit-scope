# Mainnet

**Status: not enabled.** OrbitScope reads Stellar Testnet only. Nothing in `src/` reads mainnet, and the asset registry has no mainnet entries (`STELLAR_MAINNET_ASSETS` in `src/assets.js` is empty on purpose).

This page records what a read-only feasibility spike found on **2026-12-29 (UTC)**, and what would have to be built before mainnet could be supported. The spike changed no code, created no account or API key, and used no keys or funds. Every number below was measured on that day and may have changed since.

## Findings

Ledger numbers are the Stellar ledger sequence at the time of each measurement. Mainnet closes a ledger about every 5.0 seconds.

### 1. The x402 facilitator needs an API key and publishes no signer accounts

- The mainnet x402 facilitator named by Stellar's docs is the OpenZeppelin Channels service at `https://channels.openzeppelin.com/x402`. A mainnet API key comes from `https://channels.openzeppelin.com/gen`, which requires GitHub OAuth. Without a key the endpoint answers 401. Sources: [Built on Stellar x402 Facilitator](https://developers.stellar.org/docs/build/agentic-payments/x402/built-on-stellar), [Stellar x402 skill](https://skills.stellar.org/skills/agentic-payments/x402.md).
- None of these pages lists a fee-source or inner-source account: the two pages above, the [OpenZeppelin x402 facilitator guide](https://docs.openzeppelin.com/relayer/1.10.x/guides/stellar-x402-facilitator-guide) and the [x402 facilitators list](https://docs.x402.org/dev-tools/facilitators). The accounts are visible only in the facilitator's own `/supported` response, which needs the key.
- Checked on 2026-12-29 with one unauthenticated HTTP GET each (not tied to a ledger): `channels.openzeppelin.com/x402/supported` returned 401, `mainnet.agentsmith.xyz/facilitator/supported` returned 401, and `x402.org/facilitator/supported` returned 200 listing `stellar:testnet` and no pubnet entry.
- Consequence: our classifier's x402 rule (R3) needs a list of facilitator accounts, and for mainnet we have none. `config/facilitators.json` holds testnet accounts only.

### 2. The MPP channel is deployed per merchant; there is no published mainnet wasm hash

- A session channel is a contract each merchant deploys from the one-way-channel wasm. There is no single shared channel contract. The SDK tells you to build the wasm yourself, and the Stellar playbook describes deploying and funding a channel contract per deployment. Sources: [stellar-mpp-sdk](https://github.com/stellar/stellar-mpp-sdk), [Stellar MPP skill](https://skills.stellar.org/skills/agentic-payments/mpp.md). The contract is published as experimental ([stellar-experimental/one-way-channel](https://github.com/stellar-experimental/one-way-channel)).
- No source I found lists a mainnet wasm hash.
- Our trusted testnet hash (`f9b7fdf860ce427097226f45f72b336763ca55d46c967076a94eb9682d8c484b`, see `src/config.js`) is **not on mainnet**: `getLedgerEntries` for its contract-code entry on `https://mainnet.sorobanrpc.com` returned no entry at about ledger 66,248,976 on 2026-12-29. This call returns live entries only, so an archived entry would not show.
- Consequence: with that hash, the classifier would find no channels on mainnet.

### 3. Mainnet USDC issuer and SAC (verified)

| Item | Value | Source |
|---|---|---|
| Classic issuer | `GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN` | [Circle: USDC contract addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses), Stellar row (`USDC-GA5Z...`) |
| SAC | `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75` | derived offline from the issuer and the public network passphrase; equals `USDC_SAC_MAINNET` in the stellar-mpp-sdk and `USDC_PUBNET_ADDRESS` in the [Stellar agentic-payments skill](https://skills.stellar.org/skills/agentic-payments/SKILL.md) |

On-chain check at ledger 66,248,976 on 2026-12-29: the contract instance exists, its executable is a Stellar Asset contract, and its metadata reads name `USDC:GA5Z...` (the issuer above), symbol `USDC`, 7 decimals.

The mainnet XLM SAC is `CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA` (`XLM_SAC_MAINNET` in the stellar-mpp-sdk). It was taken from that constant and not checked separately on-chain.

### 4. Public mainnet RPC: about 7 days of history, limits mostly unpublished

Endpoints come from Stellar's [RPC providers page](https://developers.stellar.org/docs/data/apis/rpc/providers) (last modified 2026-12-15). SDF itself lists no public mainnet RPC. I skipped the Liquify URL because the docs embed an API key in it. Measured with one `getHealth` call each at ledgers 66,248,945 to 66,248,947 (the first call closed at 2026-12-29 09:23:41 UTC):

| Endpoint | Retention window (ledgers) | Oldest retained ledger | Rate limit seen |
|---|---|---|---|
| `mainnet.sorobanrpc.com` | 130,000 | 66,110,002 (closed 2026-12-21 08:23 UTC, about 8 days) | none visible |
| `rpc.lightsail.network` | 130,000 | 66,110,002 | none visible |
| `stellar.api.onfinality.io/public` | 120,960 (7.0 days) | 66,127,987 | 60 per minute, 1 per second (response headers) |
| `soroban-rpc.mainnet.stellar.gateway.fm` | 120,960 | 66,127,986 | per-IP and global counters in headers (29 left after one call); window not published |
| `stellar-mainnet-soroban.gateway.tatum.io` | 120,960 | 66,127,988 | 5 per minute without a key (Stellar's docs) |
| `rpc.ankr.com/stellar_soroban` | 120,960 | 66,127,988 | none visible |
| `stellar-soroban-public.nodies.app` | not measured | not measured | the root path returned 404 |

120,960 ledgers at 5 seconds each is exactly 7 days. Anything older than that needs an archive RPC; the providers page says archive access currently covers only `getLedgers`.

### 5. Sample results: 0 of 150 sampled USDC transactions were x402-shaped (small sample)

All run offline on public data with our unchanged decoder and classifier, with the mainnet USDC SAC supplied through an in-memory asset registry. Counts only; no addresses are recorded. "x402-shaped" means: the transaction succeeded, it is a fee bump, it holds one USDC `transfer()` call, and the payer signed only an auth entry (not the envelope).

| Sample | Ledgers | Transactions | Result |
|---|---|---|---|
| All transactions, consecutive ledgers | 66,245,055 to 66,245,066 (12 ledgers) | 2,726 | 0 decode failures; 1,022 fee bumps; 547 failed; 1 single-op USDC or XLM transfer; 0 x402-shaped; 0 probable |
| Transactions behind USDC SAC `transfer` events (capped at 150) | 66,246,088 to 66,246,487 (about 35 minutes) | 150 | 3 single-op USDC transfers, 147 multi-step or other; 0 x402-shaped; classifier: 147 `other/unclassified`, 3 `transfer/unclassified`, 0 probable |

The classifier result was identical with the shipped testnet facilitator accounts, with an empty list, and with an account set inferred from the data (which was empty).

**This is a small sample and not evidence that x402 is absent on mainnet.** It covers about 35 minutes, the facilitator accounts are unknown, and the classifier only recognises a single USDC transfer per transaction. Nearly all USDC activity in the sample was other contract activity that moves USDC as part of a larger call.

Volume, from two 120-ledger windows (66,246,143 to 66,246,262 and 66,197,303 to 66,197,422): about 4.3 to 5.8 USDC transfer events and 2.8 to 3.8 transactions per ledger. Extrapolated to a day (17,277 ledgers) that is roughly 87,000 events and 57,000 transactions, a rough figure from 20 minutes of data. All transactions would be about 227 per ledger, roughly 3.9 million per day, at about 11 KB per raw record.

## What a one-day mainnet snapshot would contain

Any 24 hours inside the retention window can be fetched now.

- **Not everything.** All transactions would be about 44 GB of raw records. A snapshot would have to be limited to transactions that touch the mainnet USDC SAC, found through `getEvents` first: roughly 57,000 transactions, about 650 MB raw, and about 57,000 `getTransaction` calls (around 4 hours at 4 calls per second on an endpoint without a published limit).
- **Mostly unclassified.** About 98% of those would be `other/unclassified` (USDC moving inside larger contract calls). About 2% (3 of 150 in the sample) would be plain transfers, which the ledger alone cannot distinguish from MPP charges.
- **No x402 and no MPP counts.** There would be 0 probable x402 transactions until we have a facilitator account list, and no channels. With no receipts, nothing could be confirmed and the reconciliation page would be empty.
- What it could honestly show: USDC activity on mainnet, and how often the structures we classify appear.

## What would be needed to support mainnet

1. **A decision to lift the testnet-only rule.** The project rules say testnet only, never use mainnet addresses, never ask for real funds. That is an owner decision, not a code change.
2. **A source for the mainnet facilitator accounts.** Either a mainnet OpenZeppelin key (GitHub OAuth) to read `/supported`, or another published list. Store them in a separate mainnet file, never mixed into the testnet one.
3. **A source for a mainnet channel wasm hash**, or an explicit decision to leave MPP sessions out of mainnet.
4. **Mainnet assets in the registry**: USDC (and XLM) with the verified issuer and SAC from this page, each with a test, kept apart from the testnet entries.
5. **Network plumbing.** These currently assume testnet:
   - `src/decode.js` hardcodes the testnet network passphrase and explorer URL, so an inner transaction hash and explorer links would be wrong.
   - `src/rpc.js` defaults to the testnet RPC URL.
   - `src/views.js` and `src/api.js` have testnet literals (explorer base, network name, channel asset lookup).
   - `src/watch.js` loads only testnet assets.
   - Testnet and mainnet data must live in separate database files so they can never mix.
6. **An ingestion strategy that fits the volume**: events-first on the USDC SAC rather than scanning all transactions; the choice of RPC endpoint and its limits; continuous polling or a backfill inside the 7-day window; an archive RPC for anything older.
7. **A decision on classifying aggregator and multi-step USDC flows.** Rule R3 handles a single transfer only, so most mainnet USDC activity would stay `other`.
8. **A policy for committed fixtures.** Mainnet transactions contain third-party addresses. Decide what, if anything, may be committed.
9. **README and screenshots** updated to state plainly what mainnet mode shows and does not show, and the Network card and copy changed from "Stellar Testnet" where mainnet data is in use.
