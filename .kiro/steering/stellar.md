# Stellar rules for OrbitScope

- Testnet only. Never use mainnet addresses and never ask for real funds.
- Never print, log or commit secret keys, seed phrases or API keys. They live only in the git-ignored `.env` or the Stellar CLI identity store. Check `git status` before every commit.
- Do not guess Stellar APIs, package names, contract IDs or endpoints. Stellar changed a lot in 2026. Check the current docs, Stellar Skills (https://skills.stellar.org/), https://developers.stellar.org/llms.txt, or the Raven MCP server first. Take constants from the packages' own exports. If unsure, say so instead of inventing a name.
- Money is an integer in the smallest unit. Stellar amounts have 7 decimal places (1 XLM = 10,000,000 stroops). Never use floating point for money.
- Verify the asset issuer address as well as the asset code before treating a payment as valid.
- Never label a transaction as an agent, x402 or MPP payment on a guess. Always record how it was classified and with what confidence.
- Keep decisions (statuses, matching, classification, validation) in plain tested code. Use AI only to interpret text or draft wording.
- Every feature gets a test. Run `npm test` after each change and show the result. Do not mark work done on the basis of "it should work".
- Make small, frequent git commits with clear messages. Do not rewrite or delete existing working code without asking. Do not push to any remote.
- Be honest in the README. Anything mocked or unfinished must be stated plainly. Judges treat claims they cannot confirm as not done.
- Judges clone and run the repo, so the project must run from a clean clone using only the README instructions.
- Windows note: on corporate networks with TLS interception, set `NODE_OPTIONS=--use-system-ca` for Node network calls.

## UI currency rules

- Store every amount as integer base units (BigInt or a decimal-digit string). Never use floats, and never pass a JS number for money.
- Display amounts only through `formatAmount(baseUnits, decimals, { symbol, trim })` in `src/amount.js`. Read `decimals` from the asset record, never hardcode it at the call site. XLM and USDC on Stellar use 7. The default shows full precision; `trim` removes trailing zeros only and never rounds.
- Every payment row shows an Asset column: the symbol, with a shortened contract ID on hover.
- Provide an asset filter: All, XLM, USDC.
- Compute totals and charts per asset. Never sum across assets. When "All" is selected, show one total per asset.
- Label the network clearly with the persistent Network card ("Stellar Testnet", latest ledger and protocol, or the recorded ledger range). Never show fiat or USD values.

Reference docs:
- https://skills.stellar.org/skills/agentic-payments/SKILL.md
- https://developers.stellar.org/llms.txt
