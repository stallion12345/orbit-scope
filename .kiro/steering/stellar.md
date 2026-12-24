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

Reference docs:
- https://skills.stellar.org/skills/agentic-payments/SKILL.md
- https://developers.stellar.org/llms.txt
