# AGENTS.md

Instructions for coding agents working in this repository. Project rules are in `.kiro/steering/stellar.md` (testnet only; never print or commit secrets; do not guess Stellar APIs; integer base units, no floats; every feature gets a test).

## Run steps

Offline (no keys, no network after install):

```
npm install
npm test
npm start                 # = npm run demo: seed recorded fixtures into data/demo.db and serve the API on 127.0.0.1:3000
npm run explain -- <hash> # plain-text explanation of one stored transaction (--json for JSON); read-only, works on the demo
npm run doctor
npm run scan:secrets      # must print PASS before every commit
```

Live testnet mode (network; funded keys in a git-ignored .env for traffic):

```
npm run doctor
npm run check:stellar           # creates and funds merchant/agent keys if .env has none
npm run refresh:facilitators
npm run ensure:wasm
npm run ingest                  # poll (default); or --hash <h>, --from <l> --to <l>, --once
npm run api
npm run traffic                 # real synthetic testnet payments + injected faults, budget TRAFFIC_BUDGET_XLM (default 3)
npm run reconcile
```

On networks with TLS interception (Windows PowerShell): `$env:NODE_OPTIONS = "--use-system-ca"`.
Windows PowerShell 5: run commands one at a time; do not chain with `&&`; do not write files with `>`.

## Code map

- `src/decode.js` raw RPC record -> decoded tx (uses the `stellar-sdk-v17` alias for Protocol 30 XDR)
- `src/classify.js` pure classifier, `RULE_VERSION`; never returns "confirmed"
- `src/derive.js` raw_tx -> payment and channel rows (idempotent, order-independent)
- `src/poller.js`, `src/ingest.js`, `src/rpc.js` ingestion
- `src/receipts.js` strict receipt validation; `src/reconcile.js` pure reconciler, `RECON_VERSION`
- `src/api.js`, `src/views.js` JSON API (`effectiveTier` = confirmed only via a matching receipt; tier/status help texts, attention rules)
- `src/overview.js` pure Overview numbers (settled volume per asset, charts data with the >= 8 payments / >= 3 buckets rule, top payers); `src/network-info.js` Network card; `src/labels.js` optional config/labels.json
- `public/` dashboard (plain HTML/CSS/JS, no build, no CDN, system fonts; insert data with textContent/setAttribute only; strict CSP: no inline scripts or styles; colours as hex CSS variables checked by test/contrast.test.js)
- `scripts/screenshots.js` dashboard screenshots via a local Edge/Chrome (DevTools protocol), `npm run screenshots`
- `src/db.js` node:sqlite schema (STRICT tables, TEXT base-unit amounts)
- `src/assets.js` asset registry; `src/networks.js` network-name mapping; `src/config.js` known channel wasm
- `docs/spike-raw/` committed real testnet fixtures (origin recorded); `docs/synthetic-raw/` the traffic run exported unchanged by `scripts/export-synthetic.js` (origin synthetic); both are the offline demo data; `docs/FINDINGS.md` spike results
