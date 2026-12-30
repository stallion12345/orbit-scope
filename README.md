# OrbitScope

OrbitScope shows which Stellar agent payments can and cannot be proven from the ledger alone, and reconciles the rest against merchant receipts.

| What you see on-chain | Can the ledger alone identify it? | What OrbitScope reports |
|---|---|---|
| Plain SAC transfer | No marker | transfer, unclassified |
| MPP charge (pull, push or sponsored) | No. It's identical to a plain transfer | Unclassified until a merchant receipt matches, then a confirmed MPP charge |
| x402 settlement via a known facilitator | Probably: fee bump by known facilitator accounts, payer only in the auth entry | x402, probable, then confirmed with a receipt |
| MPP session open and close | Structurally: known channel wasm and open/close events | Channel open and close; per-request amounts are invisible |

## Quickstart

```
git clone https://github.com/stallion12345/orbit-scope.git
cd orbit-scope && npm install
npm start
```

Then open http://127.0.0.1:3000/. No keys and no network access are needed after `npm install`: the demo loads committed real Stellar Testnet data (recorded spike transactions plus the synthetic run with its fault-injection cases). On Windows PowerShell 5, run `cd orbit-scope` and `npm install` as separate commands.

To see in plain words what OrbitScope knows about any stored transaction, run `npm run explain -- <transaction-hash>` (add `--json` for JSON); it works offline on the demo, for example with a hash from the evidence table below.

![Offline demo (npm start), Overview, dark theme](docs/screenshots/desktop-dark.png)

Stellar Testnet only. No fiat values are shown anywhere; amounts are in the asset's own units (XLM, USDC) with 7 decimals.

Mainnet: not enabled; see [docs/MAINNET.md](docs/MAINNET.md).

## Stellar evidence (contract IDs / transaction hashes)

All on testnet; view at `https://stellar.expert/explorer/testnet/tx/<hash>`.

Every transaction below is in the offline demo: the recorded ones from `docs/spike-raw/` (origin `recorded`), the synthetic run from `docs/synthetic-raw/` (origin `synthetic`).

Recorded spike transactions (analysed in [docs/FINDINGS.md](docs/FINDINGS.md)):

| What | Transaction hash |
|---|---|
| MPP charge, pull | `029398dc4dfcfd622d5c48e0e3cdc7e1451a27a5412cf9192850b843716acd04` |
| MPP charge, push | `be6f151d7a01f458a7fcde67e22ea8014a581cdc16cb0d0d9d90de90cd3788ac` |
| MPP session open (channel `CDH63CA3AZ3APIOWVOTPXAMZN4YX2Q5KZCYJQ4VJSJ7AQPGPRXAFBEC2`) | `079443ea17f4b7d8ee11aae7a4ad6a75f538b6fd59ba8ad9ccf115fa85ba12e4` |
| MPP session close | `81beaf459264203d469027be9470fbe2ba494d901d2e672fbf7bfe7f18343537` |
| x402 via x402.org facilitator | `2846dc930bc679933c759fed5b086293ab1397d4361c6d776508e596b4167761` |

Synthetic traffic run on 2026-12-24 (`npm run traffic`):

| What | Transaction hash | Reconciliation |
|---|---|---|
| Channel open (`CCZXV4X2MPQMQL3ZHRYLHG3L72GDN4TFFZTANLJ7L2IEC2WGHRU72TFH`) | `eaa438eba3a2592d0cf2a360a6db90705a979df4df28ddd520d84df16355b3ff` | |
| MPP charge, pull | `c6e66eaaee005ec20b91aa77c6d86fd1a518b77ccec54f6c4e3ea845c4787f7d` | matched, confirmed |
| MPP charge, push | `c56195e4dad3f0299c0b02620ae004b32c0f7593276b91ffd7e7b0b7770e8aab` | matched, confirmed |
| MPP charge with misreported receipt | `6e360748686821916b81991d3a7634413641f334ce0130fc4ff1cb1540e015c4` | amount_mismatch |
| Channel close (4 requests, 0.4 XLM) | `c366fb604e8eac97d47a1a8c960a7a14a2716291b8baebbfea9bb90e57b2ddf5` | session_settled |
| x402 | `d424d16bcfaf168a71c7ca204488b726848254cc28f4bfa8f6b8a68a962beaa8` | matched, confirmed |
| Receipt for a nonexistent hash | (none) | not_found |
| Duplicate claim on the pull charge | (none) | duplicate_reference |

Sponsored MPP charge (Task 10, recorded; see [docs/FINDINGS.md](docs/FINDINGS.md#sponsored-mpp-charge-task-10-2026-12-24)):

| What | Transaction hash | Result |
|---|---|---|
| MPP charge with server `feePayer` (fee bump by spare, inner source = merchant) | `f9be4c245d411d0e28f687fed72b7dfafd51330d717ad3dd3576724794349185` | `transfer`/unclassified on-chain (not mislabelled as x402); confirmed `mpp_charge` with its receipt |

Channel contract IDs (all one-way channels deployed by this project from wasm `f9b7fdf8…8c484b`):

| Channel contract | Open tx | Close tx | Notes |
|---|---|---|---|
| `CDH63CA3AZ3APIOWVOTPXAMZN4YX2Q5KZCYJQ4VJSJ7AQPGPRXAFBEC2` | `079443ea17f4b7d8ee11aae7a4ad6a75f538b6fd59ba8ad9ccf115fa85ba12e4` | `81beaf459264203d469027be9470fbe2ba494d901d2e672fbf7bfe7f18343537` | spike session, 3 requests |
| `CCZXV4X2MPQMQL3ZHRYLHG3L72GDN4TFFZTANLJ7L2IEC2WGHRU72TFH` | `eaa438eba3a2592d0cf2a360a6db90705a979df4df28ddd520d84df16355b3ff` | `c366fb604e8eac97d47a1a8c960a7a14a2716291b8baebbfea9bb90e57b2ddf5` | synthetic traffic, 4 requests |
| `CA63LVEI6JSHSPX5KB7H726PCL7KFFRQZTDIKS56CLWWW37VD45S4RLK` | `4424f9234c0ab87d08abdcc82723c6e949d23a843b56d129acd3feeec6e5ba34` | not closed | orphaned by a failed spike run; 1 XLM still locked; not ingested into the demo data |
| `CDDKER5546UAYXOAFHBWBND6GBPJ75S4I4ERA7SLWHQNGTWSHN3I6A5U` | `1f0d4fb31414dbaa0dfe83fc83764e947c90fc113afeba1b21ab7bb18758173a` | not closed | orphaned by a failed spike run; 1 XLM still locked; not ingested into the demo data |

Other: channel contract code (wasm) `f9b7fdf860ce427097226f45f72b336763ca55d46c967076a94eb9682d8c484b`, TTL extended in `815d9be6a960187a5143edf4d3df1303a8ae29d8fa043f85307a579262d48820` (live until ledger 6917673). Token: native XLM via its SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`.

Deliberately **not** listed as evidence: the `npm run check:stellar` smoke-test payments (plain classic XLM payments that only prove the environment works) and Friendbot funding transactions.

## Why this matters

What we verified on Stellar testnet:

- An MPP charge is indistinguishable on-chain from a plain token transfer (hashes in the [evidence table](#stellar-evidence-contract-ids--transaction-hashes)).
- MPP sessions are visible only as channel open/close; per-request amounts are off-chain.
- x402 payments via a known facilitator are probable, never certain, from the ledger alone.

What follows: a payment tracker that only reads the ledger cannot count MPP charges correctly, and a merchant's own logs cannot see transfers that never reached the server. OrbitScope cross-checks both and states what each source can prove.

## Architecture and testing

- **Pure, versioned classification rules** (`src/classify.js`, rule version shown on every payment): the classifier never returns "confirmed"; only a receipt that matches the transaction hash, asset contract, recipient and amount in stroops can confirm a payment. The reconciler (`src/reconcile.js`) is pure and versioned too.
- **Raw-first, idempotent storage** (`src/db.js`, built-in `node:sqlite`, STRICT tables): raw RPC records are stored unchanged and everything else is derived from them, so re-running ingestion, derivation or reconciliation gives the same rows. Amounts are integer base units stored as text, never floats.
- **Tests**: 168 tests with `node:test` (`npm test`), including the five spike fixtures, negative classification cases, the reconciler statuses, the API, WCAG contrast of both themes, and a check that the offline demo contains the `amount_mismatch`, `not_found` and `duplicate_reference` exceptions.
- **Strict Content-Security-Policy**: the dashboard loads only its own files (no CDN, no web fonts, no inline scripts or styles), and all API data is inserted as text.
- **Secret scan**: `npm run scan:secrets` checks every tracked file and the whole git history for Stellar secret seeds, API keys and private-key headers, and checks that `.env` is git-ignored.
- **Offline demo from committed fixtures**: `npm start` needs no keys and no network; it seeds `docs/spike-raw/` and `docs/synthetic-raw/` into `data/demo.db`. Live ingestion is a separate mode (see "Live mode").

## What it does

OrbitScope watches the Stellar testnet ledger, stores raw transactions, classifies them, and checks merchant-reported receipts against what actually happened on-chain.

- **Ingestion** (`npm run ingest`): polls the Stellar RPC for transfers to watched merchants, deployments and events of one-way payment channels, and transactions submitted by known x402 facilitators. Raw RPC records are stored first; everything else is derived from them and can be recomputed.
- **Classification** (pure, versioned rules in `src/classify.js`): every transaction gets a class, a tier and the reasons it was chosen.
- **Receipts** (`POST /api/receipts`): merchants report what they were paid. A small reporting helper (`src/middleware/report.js`) does this from a merchant server.
- **Reconciliation** (pure, in `src/reconcile.js`): each receipt is compared with the ledger (matched, not_found, failed_on_chain, amount/recipient/asset/payer mismatch, duplicate_reference); unreported transfers and session totals are checked too.
- **JSON API** (Express): payments, channels, receipts, reconciliation results and a per-asset summary.
- **Dashboard** (plain HTML/CSS/JS in `public/`, served by the same Express server, no build step, no CDN, system fonts only): Overview, Payments, Channels, Reconciliation and Methodology pages, dark theme by default with a light option.

### Dashboard

| Screenshot | What it shows |
|---|---|
| [`docs/screenshots/desktop-dark.png`](docs/screenshots/desktop-dark.png) | Overview of the offline demo (`npm start`, recorded + synthetic fixtures), dark theme |
| [`docs/screenshots/desktop-light.png`](docs/screenshots/desktop-light.png) | The same page, light theme |
| [`docs/screenshots/live-dark.png`](docs/screenshots/live-dark.png) | Overview in live mode (`npm run api`): Network card with the latest ledger and protocol from the RPC |
| [`docs/screenshots/reconciliation-dark.png`](docs/screenshots/reconciliation-dark.png) | Reconciliation page: the three fault-injection cases as exceptions, per-asset summary |
| [`docs/screenshots/methodology-light.png`](docs/screenshots/methodology-light.png) | Methodology page |
| [`docs/screenshots/evidence-dialog.png`](docs/screenshots/evidence-dialog.png) | Evidence dialog for the recorded x402 settlement |
| [`docs/screenshots/phone.png`](docs/screenshots/phone.png), [`phone-evidence.png`](docs/screenshots/phone-evidence.png) | 390 px phone width, no horizontal page overflow |

- **Sidebar**: brand, the five pages, a **Network card** (Stellar Testnet; in live mode the latest ledger and protocol version from the RPC, in recorded mode "recorded data, ledgers X to Y") and a theme toggle (remembered in `localStorage` when available).
- **Header** on every page: the page title and subtitle ("Observability for x402 and MPP payments on Stellar"), a **data provenance chip** ("N recorded, M synthetic, K live", with a tooltip defining each origin), a **time range** (All, 24h, 7d; it filters through the API's `since` parameter), a **refresh** selector (Off, 30 s; shown only in live mode) and **Export** (CSV of payments or of reconciliation results; both include the `origin` column).
- **Overview**: KPI cards with icon chips, computed only from stored data: settled volume (one card per asset, never added together), transactions indexed, unique payers, and reconciliation, which keeps payment receipts (MPP charge and x402, each referencing one transaction) apart from session receipts (MPP session, referencing a channel): "6 of 9 payment receipts matched (67%)", "7 of 7 session receipts settled" and the open exception count in the demo (`/api/overview` returns `kpis.receipts.payment` and `kpis.receipts.session`; the combined `kpis.reconciliation` is kept). A sparkline appears only when the series has at least 6 real buckets; a change-vs-previous figure appears only when a 24h or 7d range is selected and the previous period of the same length has at least 5 payments. Otherwise nothing is drawn. The committed demo data meets neither rule, so the screenshots show no sparklines or deltas. Charts are inline SVG with gradient fills: settled volume over time with asset (XLM/USDC) and bucket (hour/day) selectors, drawn only when the asset has at least 8 settled payments in at least 3 buckets (otherwise an empty state with the reason; empty buckets are zero, nothing is interpolated or smoothed); activity by class as a donut with the transaction count in the centre (never an amount summed across assets); Top payers as ranked bars per asset. Recent payments and Recent activity (a Live pill appears only in live mode while the poller's cursor was updated in the last 2 minutes).
- **Network card**: recorded mode never calls the RPC and shows "recorded data, ledgers X to Y". Live mode shows the latest ledger and protocol; if the RPC fails it shows "RPC unreachable (status code), showing last indexed ledger N" from the database.
- **Palette**: midnight `#020817`, deep navy `#071426`, electric blue `#2563EB`, purple `#7C3AED`, cyan `#06B6D4`, emerald `#10B981`, amber `#F59E0B`, red `#EF4444` and off-white `#F1F5F9`, with darker variants for the light theme. The bright tokens are used for fills, borders, icons and chart marks only; text uses tokens that meet WCAG AA, which `test/contrast.test.js` checks for both themes. Tiers: confirmed = emerald, probable = amber, structural = cyan, unclassified = slate; exceptions = red. Every badge also carries text.
- **Footer**: data sources and the version from `package.json` ("OrbitScope v0.1.0").
- **Payments**: filters for asset, origin and tier; time (in the offline demo an absolute `YYYY-MM-DD HH:mm UTC` stamp everywhere, because recorded data is old by design; in live mode the UTC time plus a relative "10 minutes ago"), class, tier, reconciliation status, amount and asset, payer and payee (short address with a copy button), origin and transaction link. Clicking a row, or its Evidence button, opens the evidence dialog: every reason the classifier used, the rule version, and the receipts that reference the transaction hash. Deep link: `/#tx=<hash>`.
- **Channels**: deposit, withdrawn, refunded, status (`closing` is tagged as inferred), reported session total vs amount settled at close.
- **Reconciliation**: Exceptions first (amount, payer, recipient and asset mismatches, `not_found`, `failed_on_chain`, `duplicate_reference`, `session_total_mismatch`, refundable and stale channels), each with evidence and a link; then the per-asset summary. The summary lists payments by effective tier, with each tier split into settled and not-settled rows. Structural becomes "channel closes: settled (withdrawn to the payee)" and "channel opens: deposited (locked in the channel)". A Settled total row sums the settled rows and equals the Settled volume KPI on the Overview with time range All (`test/tier-recon.test.js` checks this on the demo data).
- **Methodology**: tier definitions, rule versions, classification limits, what each protocol does and does not put on-chain, and the data origin definitions.
- Labels come only from `effectiveClass`: a SAC transfer without a matching receipt is shown as "SAC transfer (no protocol marker)", never as an MPP or agent payment.
- **Local labels** (optional): copy `config/labels.example.json` to `config/labels.json` and map Stellar addresses to your own labels. They appear in Top payers as "label (local config)". Invalid entries are skipped.
- Accessibility: WCAG AA contrast in both themes (checked by `test/contrast.test.js` from the CSS variables), badges always carry text, visible keyboard focus, native `<dialog>`, labelled filters, focusable scroll regions for wide tables, `prefers-reduced-motion` respected, and a phone layout down to 390 px.
- Security: all API data is inserted with `textContent`/`setAttribute` (receipts are untrusted input), a strict Content-Security-Policy allows only the app's own files, and CSV cells are protected against spreadsheet formula injection.

Regenerate the screenshots with `npm run screenshots` while the offline demo runs on port 3200 (`PORT=3200 npm start`) and the live dashboard on port 3201 (`PORT=3201 npm run api`). The script drives a locally installed Edge or Chrome through the DevTools protocol (Playwright is not installed) and reports any horizontal page overflow.

### Limits: what can and cannot be known (stated plainly)

| Payment type | What the ledger shows | Best possible tier |
|---|---|---|
| MPP charge (pull or push) | An ordinary SAC `transfer` from the payer. **Identical on-chain to any plain transfer.** | `unclassified` from the ledger; `confirmed` **only via a matching merchant receipt** |
| x402 (facilitator-settled) | A fee bump whose fee source and inner source are facilitator accounts; the payer signs only a Soroban auth entry | `probable`; `confirmed` only via a matching receipt |
| MPP session: open / close | Deployment of a known one-way-channel wasm; `withdraw` / `close` / `refund` events at close | `structural` (proves a channel, not that MPP was used on top of it) |
| MPP session: individual paid requests | **Nothing. Session requests are invisible on-chain**; only the cumulative total appears at close | known only from merchant receipts |

More detail: the spike findings in [docs/FINDINGS.md](docs/FINDINGS.md).

- **"Probable x402" covers only the facilitators listed in `config/facilitators.json`.** That file is a cached copy of each facilitator's own `GET /supported` signer list (currently only `https://x402.org/facilitator`). Facilitators can rotate or add signer accounts at any time; a settlement from an unlisted account is classified as a plain `transfer`. Run `npm run refresh:facilitators` before a live session, whenever x402 settlements show up as plain transfers, and at least daily while polling.
- A **sponsored MPP charge** (server with `feePayer`) has the same on-chain structure as an x402 settlement: a fee bump, a server inner source, and the payer only in an auth entry. Tested once: it is classified as a plain `transfer` (not x402) because its accounts are not known facilitators, and it is confirmed only by a receipt. If a facilitator's own accounts sponsored MPP charges, they would show as `probable` x402.
- Channel status **`closing` is inferred**: it is derived from a `close` event whose effective ledger is in the future (per the contract README). `close_start` has **not** been observed on a real transaction. The API marks it with `statusInferred: true`.
- The facilitator scan is off for large backfills (see "Ingestion details"), so a backfill may miss x402 settlements to merchants you do not watch.

## Who it is for

- **Merchants and API providers** selling through x402 or MPP (charge or sessions) who want to check the receipts they report against what the ledger shows: which payments really settled, which receipts do not match, and which channels still hold funds.
- **Platforms and facilitators** that host many merchants and want one place to see which of their merchants' receipts match the ledger and which do not.
- **Ecosystem analysts and tracker builders** who want honest counts of what the ledger can and cannot prove: plain transfers, probable x402 settlements, channel opens and closes, and payments confirmed by a matching receipt.

## Integrate in 5 minutes

For a merchant that already takes x402 or MPP payments on Stellar Testnet. After each paid request your server posts a receipt to `POST /api/receipts`, and OrbitScope compares it with the ledger.

1. Start the OrbitScope API with `npm run api` (it uses the live database `data/orbitscope.db`). Do not post to `npm start`: that would add rows to `data/demo.db` and change the demo's numbers.
2. Set these environment variables in your merchant server:

   | Variable | Meaning |
   |---|---|
   | `ORBITSCOPE_API_URL` | Where the OrbitScope API listens, for example `http://127.0.0.1:3000` |
   | `MERCHANT_PUBLIC` | The `G...` account you are paid at |
   | `RECEIPT_TOKEN` | Only if the OrbitScope API was started with `RECEIPT_TOKEN` set; sent as `Authorization: Bearer <token>` |

3. Copy `src/middleware/report.js` into your project (it has no dependencies) and wire it in. This is `examples/merchant-report.js`, and `test/integrate.test.js` checks that this code matches the file and works against a real OrbitScope API:

```js
// A merchant server that reports a receipt to OrbitScope after every paid request. Stellar testnet only.
// Env: ORBITSCOPE_API_URL (e.g. http://127.0.0.1:3000), MERCHANT_PUBLIC (the G... account you are paid at),
//      RECEIPT_TOKEN (only if the OrbitScope API was started with RECEIPT_TOKEN set).
import express from 'express';
import { XLM_SAC_TESTNET } from '@stellar/mpp';
import { createReporter, reportOnSuccess } from '../src/middleware/report.js';

const PRICE = '1000000'; // base units as a string: 1000000 = 0.1 XLM (7 decimals)

export function createMerchantApp({ paymentMiddleware, env = process.env }) {
  const report = createReporter({
    apiUrl: env.ORBITSCOPE_API_URL,
    merchant: env.MERCHANT_PUBLIC,
    asset: { chain: 'stellar', network: 'testnet', assetId: XLM_SAC_TESTNET },
    token: env.RECEIPT_TOKEN,
  });
  const app = express();
  app.get('/weather',
    // 1. After a 2xx response, post the receipt. Returning a falsy value skips reporting.
    reportOnSuccess(report, (req, res) => res.locals.settle?.success && {
      protocol: 'x402', // or 'mpp-charge'
      amount: PRICE,
      reference: res.locals.settle.transaction, // the settlement transaction hash, 64 lowercase hex characters
      resource: req.path,
      payer: res.locals.settle.payer, // optional
    }),
    // 2. Your payment code: verify and settle, then leave the result in res.locals.settle.
    paymentMiddleware,
    // 3. The paid resource.
    (_req, res) => res.json({ forecast: 'sunny' }));
  return app;
}
```

4. Check it: `GET /api/receipts` lists your receipts with their reconciliation status, and the Reconciliation page shows exceptions. A receipt reads `not_found` until OrbitScope has indexed the transaction it names; run `npm run ingest` with your `MERCHANT_PUBLIC` set, or `npm run reconcile`, which fetches missing transactions.

Notes:
- `res.locals.settle` is whatever your payment code stores. `src/demo/merchant.js` sets it from the x402 `settlePayment()` result (`success`, `transaction`, `payer`). For an MPP charge, `reference` is the transaction hash in the mppx receipt (`payment-receipt` header), as the same file shows; for an MPP session it is the channel contract ID (`C...`) and the protocol is `mpp-session`.
- `amount` is what you charged, in base units. A receipt that disagrees with the ledger shows up as an exception such as `amount_mismatch`; that is the point.
- Reporting never breaks the paid request: if OrbitScope is unreachable or rejects a receipt, the reporter logs a warning and your response is unchanged.

## How to run

Requirements: Node.js 22.13 or later (built-in `node:sqlite`), npm, git. No keys and no network are needed for the demo once dependencies are installed.

### Offline demo (one command after install)

```
npm install
npm start
```

`npm start` (same as `npm run demo`) creates `data/demo.db`, loads the committed real testnet transactions and receipts from `docs/spike-raw/` (origin `recorded`) and `docs/synthetic-raw/` (origin `synthetic`, the `npm run traffic` run with its fault-injection cases), derives, reconciles and serves the dashboard on **http://127.0.0.1:3000/** and the API under `/api`:

- http://127.0.0.1:3000/ (dashboard)
- http://127.0.0.1:3000/api (endpoint list)
- http://127.0.0.1:3000/api/health
- http://127.0.0.1:3000/api/meta (tier and status explanations, rule versions, thresholds)
- http://127.0.0.1:3000/api/network (Network card: recorded ledger range, or latest ledger and protocol from the RPC in live mode)
- http://127.0.0.1:3000/api/overview (KPIs, chart data, recent activity, top payers)
- http://127.0.0.1:3000/api/export/payments.csv and /api/export/reconciliation.csv
- `/api/health` includes `mode` (`recorded` for `npm start`, `live` for `npm run api`) and the poller status
- http://127.0.0.1:3000/api/reconciliation (`?attention=1` for exceptions only)
- http://127.0.0.1:3000/api/payments (filters: `?asset=all|XLM|USDC`, `?origin=live|recorded|synthetic`)
- http://127.0.0.1:3000/api/channels
- http://127.0.0.1:3000/api/receipts
- http://127.0.0.1:3000/api/reconciliation/summary (per asset; `?asset=XLM`)

Other offline commands:

```
npm test                  # unit tests (node:test)
npm run doctor            # environment checks and next steps
npm run seed:fixtures     # load docs/spike-raw/ and docs/synthetic-raw/ into data/orbitscope.db (no RPC, no keys)
npm run scan:secrets      # fail if a secret pattern is in any tracked file or in git history
```

### Live mode (testnet, needs network and, for traffic, funded keys)

1. `npm run doctor`
2. Copy `.env.example` to `.env`. Fill in testnet keys, or let `npm run check:stellar` create and fund merchant and agent accounts with Friendbot. `.env` is git-ignored; never commit it.
3. `npm run refresh:facilitators`   (update `config/facilitators.json` from the facilitator's `/supported` endpoint)
4. `npm run ensure:wasm`            (keep the channel contract code alive on testnet; prints the new expiry ledger)
5. `npm run ingest`                 (poll from the saved cursor; default mode, Ctrl+C to stop)
6. `npm run api`                    (serve the live database `data/orbitscope.db`)

Other live commands:

```
npm run ingest -- --hash <txhash>            # fetch and store one transaction
npm run ingest -- --from <ledger> --to <ledger>   # backfill (end exclusive)
npm run ingest -- --once                     # one pass to the chain tip
npm run reconcile                            # ingest txs referenced by receipts, then reconcile
npm run derive                               # re-derive everything and print the classification table
npm run traffic                              # synthetic testnet payments and faults (see below)
npm run check:stellar                        # smoke test: 1 XLM agent -> merchant
```

Channel statuses in reconciliation (open channels):

- `refundable_channel`: derived from the **contract's own** `refund_waiting_period`: the latest ledger is past the open ledger plus that period, so the funder could reclaim the locked funds.
- `stale_channel`: a **configured threshold**, not a protocol rule: open longer than `CHANNEL_STALE_AFTER_SECONDS` (default 3600 = 1 hour), measured from the open transaction's close time. It takes precedence over refundable; the evidence says when both apply.
- `session_open`: neither.

Optional settings: `CHANNEL_STALE_AFTER_SECONDS` (default 3600), `ORBITSCOPE_DB` (database path), `PORT`/`HOST` (API, default 127.0.0.1:3000), `RECEIPT_TOKEN` (if set, `POST /api/receipts` requires `Authorization: Bearer <token>`), `WATCH_MERCHANTS` (extra comma-separated merchant accounts), `TRAFFIC_BUDGET_XLM` (default 3).

### Ingestion details (Stellar RPC methods and limits)

Endpoint: `https://soroban-testnet.stellar.org` (from the `@stellar/mpp` `SOROBAN_RPC_URLS` export). From the [RPC method docs](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods):

- **Retention**: an RPC node keeps a bounded window of recent ledgers, `history-retention-window`, default 120960 ledgers (about 7 days). `getHealth` reports `oldestLedger` and `latestLedger`; OrbitScope refuses ranges older than `oldestLedger`. Older history needs an archive source (Galexie/Hubble), which OrbitScope does not support.
- **`getEvents`**: start ledger inclusive, end ledger exclusive; at most 5 filters per request, 5 contract IDs and 5 topic filters per filter, topic filters of 1-4 segments (`*` = one segment, trailing `**` = any); limit 1-10000 (default 100); events must be de-duplicated by `id`. Used for: SAC `transfer` events of registered assets to watched merchants, `open` events (kept only if the transaction deploys a known channel wasm), and all events of known channels.
- **`getTransactions`**: limit 1-200 (default 50). Used for the facilitator scan: every transaction in the window is checked for a facilitator source or fee-bump fee source.
- **Facilitator scan limit**: testnet carries about 46 transactions per ledger, so the scan runs automatically only for windows of **at most 120 ledgers** (about 10 minutes; about 5,500 transactions / 28 requests). Polling (the default) uses 120-ledger windows, so the scan is on. Backfills use 500-ledger windows with the scan off; force it with `--facilitator-scan` (windows shrink to 120) or disable it with `--no-facilitator-scan`.
- `getTransaction` fetches single transactions; `getLedgerEntries` checks the channel wasm's TTL.

### Synthetic data disclosure

`npm run traffic` makes **real** testnet payments between the configured merchant and agent accounts, run by a demo merchant server in the same process: two MPP charges, one MPP charge whose receipt **deliberately misreports** the amount, one MPP session (channel open, 4 paid requests, close) and one x402 payment through the public x402.org facilitator. It also injects receipt faults: a receipt for a **nonexistent** transaction hash and a **duplicate** claim on a real charge. Everything it creates is tagged `origin: "synthetic"`. It refuses to start if the planned outflow (1.6 XLM gross, most of the 1 XLM channel deposit is refunded at close) exceeds `TRAFFIC_BUDGET_XLM` (default 3) or if the agent would drop below a 2 XLM reserve. Re-running makes new payments with new receipts. Receipts with a fixed id (the nonexistent-hash fault) are not stored twice: a re-sent receipt carries a new `reportedAt`, so the API answers 409 and keeps the first one.

The synthetic run of 2026-12-24 is committed in `docs/synthetic-raw/`: its 6 raw transactions and 10 receipts (including the three fault-injection receipts) were exported unchanged from the database by `scripts/export-synthetic.js`, with each receipt's original received time, so the offline demo reproduces the same reconciliation results. Nothing in it was edited or generated afterwards.

Origins in the data: `recorded` = real historical spike transactions from `docs/spike-raw/`; `synthetic` = created by `npm run traffic` (committed in `docs/synthetic-raw/`); `live` = anything else picked up by ingestion. The offline demo contains recorded and synthetic data only. A label is never downgraded (synthetic > recorded > live).

The recorded receipts in `docs/spike-raw/recorded-receipts.json` were rebuilt from the real mppx receipts saved by the spike plus the spike's fixed price and merchant (the sources are listed in that file). No x402 receipt was recorded, because the spike's x402 server did not report receipts, so the recorded x402 settlement shows as `probable` and `unreported`.

## What is mocked or unfinished

- The dashboard has no live auto-refresh; reload the page to see new data. Charts use only stored counts and amounts.
- The offline demo shows **committed historical** testnet data (recorded spike transactions and the synthetic run of 2026-12-24), not a live feed. The recorded receipts were rebuilt from the spike's saved mppx receipts plus the spike's fixed price (see above); the synthetic receipts are exactly what the demo merchant reported.
- Only Stellar **testnet**; mainnet entries in the asset registry are intentionally empty; other chains are future work.
- Only USDC and XLM SACs are registered assets; transfers of other tokens are classified `other` and never guessed.
- Facilitator detection relies on a cached signer list from one facilitator (x402.org); signers can rotate (see Limits).
- The `closing` channel status is inferred and untested on real data; `top_up` is not exercised (the contract emits no top-up event).
- Sponsored MPP charges: one configuration was tested (merchant envelope signer + separate fee-bump signer). It needed a spike-only shim because `@stellar/mpp` 0.7.1 with SDK 15.1.0 cannot decode the Protocol 30 testnet ledger header in the sponsored client path (details in FINDINGS). The traffic generator does not make sponsored charges.
- Receipts are trusted as the merchant's claim; the API is meant to run on localhost (bind 127.0.0.1, optional bearer token). There is no multi-tenant auth.
- `node:sqlite` is still marked experimental by Node; npm scripts hide that one warning.
- `src/index.js` is an unused placeholder from the initial scaffold; `npm start` runs the demo.

## Known npm audit findings

`npm audit` (2026-12-24) reports 8 findings: 7 high, 1 moderate. None is fixed, because no upgrade satisfies all peer requirements of `@stellar/mpp@0.7.1`.

| Package | Direct or transitive | Severity | Cause |
|---|---|---|---|
| `axios` | transitive (via `@stellar/stellar-sdk`) | high | prototype pollution, proxy bypass and DoS advisories, fixed in newer axios |
| `toml` | transitive (via `@stellar/stellar-sdk`) | high | recursion, prototype pollution and DoS advisories |
| `ws` | transitive (via `viem`) | high | memory-exhaustion DoS |
| `@stellar/stellar-sdk` | direct | high | pulls in `axios` and `toml` |
| `@stellar/mpp` | direct | high | pulls in `@stellar/stellar-sdk` and `mppx` |
| `@x402/stellar` | direct | high | pulls in `@stellar/stellar-sdk` |
| `viem` | direct | high | pulls in `ws`; the fixed version conflicts with `mppx@0.6.31` |
| `mppx` | direct | moderate | gas-draining advisories (EVM side), fixed in 0.8.2, which `@stellar/mpp@0.7.1` does not allow |

Version notes: `@stellar/stellar-sdk` is pinned to 15.1.0 because `@stellar/mpp@0.7.1` requires `^15.1.0`; SDK 17.4.0 is installed as the alias `stellar-sdk-v17` only to decode Protocol 30 XDR; `express` 5.3.0 adds no findings.

## Troubleshooting (corporate TLS)

The first `npm ci` or `npm install` can take several minutes. One run took 7 minutes behind antivirus on a slow network. A long silent wait at that step does not by itself mean it is stuck.

On networks that intercept TLS, Node calls to npm, Friendbot, Horizon or RPC can fail with `UNABLE_TO_VERIFY_LEAF_SIGNATURE`. Tell Node to use the operating system certificate store.

PowerShell:

    $env:NODE_OPTIONS = "--use-system-ca"

The Stellar CLI (a Rust program) cannot reach Friendbot on such networks. Fund testnet accounts from Node instead (`npm run check:stellar` does this). `npm run doctor` detects this case and prints the same hint.

If an old database is refused ("uses schema 1"), delete `data/orbitscope.db` (it is a rebuildable cache) and run `npm run seed:fixtures` or re-ingest.

## Glossary

| Term | Meaning in OrbitScope |
|---|---|
| **SAC** | Stellar Asset Contract: the built-in Soroban token contract for a classic Stellar asset. XLM and USDC payments here are `transfer(from, to, amount)` calls on their SAC contract IDs, which emit a `transfer` event. |
| **Stroop** | The smallest unit of XLM: 1 XLM = 10,000,000 stroops. OrbitScope stores every amount as an integer in base units (stroops for XLM; USDC also uses 7 decimals). |
| **Facilitator** | An x402 service that verifies a client's signed payment and submits the settlement transaction. OrbitScope only knows the facilitator accounts listed in `config/facilitators.json`, taken from the facilitator's own `GET /supported` response. |
| **Fee bump** | A transaction that wraps another one so that a different account (the fee source) pays the fee. x402 facilitators and sponsored MPP servers use it, so the payer pays no fee. |
| **Auth entry** | A Soroban authorization entry. The payer signs one to approve a specific contract call (here, the SAC transfer) without being the transaction source. Its credential type (`address`, `address_v2`, `source_account`) is shown in the evidence. |
| **Channel** | A one-way payment channel contract (stellar-experimental/one-way-channel). The funder deposits tokens at open; the recipient later closes it with the latest commitment, receives the committed total, and the rest is refunded. |
| **Commitment** | An off-chain ed25519 signature by the channel's commitment key over a cumulative amount. Each paid MPP session request raises the committed total; commitments never appear on-chain, only the final total at close. |
| **Tier** | How much the ledger alone proves about a transaction: `unclassified`, `probable`, `structural`, or `confirmed` (only via a matching receipt). Definitions are on the Methodology page and in `src/views.js`. |
| **Origin** | Where a row came from: `recorded` (committed historical testnet files), `synthetic` (created by `npm run traffic`, including fault-injection cases) or `live` (indexed by the poller). |

## Tools used

- Kiro (coding assistant)
- Stellar JS SDK, `@stellar/mpp`, `mppx`, `@x402/*`, Express, Node's built-in `node:sqlite` and `node:test`


