# Spike findings: how agent payments appear on the Stellar testnet ledger

Date: 2026-12-24. Network: Stellar **testnet** only. Token: native XLM through its SAC token contract, `XLM_SAC_TESTNET` = `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` (taken from the `@stellar/mpp` export).

Accounts used:

| Role | Address |
|---|---|
| merchant (payee, channel recipient) | `GBWYBOKYYCUZB64KUGOKLTMKUV5FYZSTAVP43HZXRHMPBGQIJ3455U6I` |
| agent (payer, channel funder) | `GBGJ2AOGHQR6OHV7TIYVD45OYR5UDPCWTJSLT6JGNX45UZLFLX3PNG4F` |
| x402.org facilitator signer (inner tx source) | `GC6CSXBV4C6RL3HEDTW57KXYXSSXKAWKGYDEOSATXM3XNKXSR2VRYN3K` |
| x402.org facilitator signer (fee-bump fee source) | `GC5OLUZ4WANPN6VT7YGTK2SRMZG762KOVKJXHWIO4K57UBASO2FMNRET` |

Both facilitator addresses are listed as `stellar:*` signers in the facilitator's own `GET https://x402.org/facilitator/supported` response, fetched on 2026-12-24.

Every hash below was produced by the spike scripts in `scripts/spike/` and decoded by `scripts/spike/fetch-tx.js` from the Soroban RPC `getTransaction` response. The raw RPC responses (`*.rpc.json`) and decoded records (`*.analysis.json`) are in `docs/spike-raw/`.

## Results

| Payment type | Tx hash | Explorer | Ledger | Source account | Fee bump? (fee source) | Operation | Events emitted | What identifies it |
|---|---|---|---|---|---|---|---|---|
| MPP charge, pull (unsponsored) | `029398dc4dfcfd622d5c48e0e3cdc7e1451a27a5412cf9192850b843716acd04` | [link](https://stellar.expert/explorer/testnet/tx/029398dc4dfcfd622d5c48e0e3cdc7e1451a27a5412cf9192850b843716acd04) | 6417000 | agent | No | `invokeHostFunction` → XLM SAC `transfer(agent, merchant, 1000000)`; auth `source_account` | XLM SAC `transfer` [agent, merchant, "native"] = 1000000 | **Nothing on-chain.** No memo and no MPP-specific field. Identical to a plain SAC transfer. Only the merchant's MPP receipt (`reference` = tx hash) links it to MPP. |
| MPP charge, push | `be6f151d7a01f458a7fcde67e22ea8014a581cdc16cb0d0d9d90de90cd3788ac` | [link](https://stellar.expert/explorer/testnet/tx/be6f151d7a01f458a7fcde67e22ea8014a581cdc16cb0d0d9d90de90cd3788ac) | 6417004 | agent | No | Same as pull | Same as pull | **Nothing on-chain.** Byte-for-byte the same shape as pull (same fee of 11817 stroops, same auth type). Pull and push cannot be told apart on-chain. Only the merchant receipt links it to MPP. |
| MPP session: open | `079443ea17f4b7d8ee11aae7a4ad6a75f538b6fd59ba8ad9ccf115fa85ba12e4` | [link](https://stellar.expert/explorer/testnet/tx/079443ea17f4b7d8ee11aae7a4ad6a75f538b6fd59ba8ad9ccf115fa85ba12e4) | 6417205 | agent | No | `invokeHostFunction` → `create_contract_v2` with wasm hash `f9b7fdf8…8c484b`; constructor(token, from, commitment_key, to, amount=10000000, refund_waiting_period=5) | 1. XLM SAC `transfer` [agent, channel, "native"] = 10000000. 2. Channel `open` {from, to, token, commitment_key, amount, refund_waiting_period} | The deployed **wasm hash** of the one-way-channel contract, plus the `open` event from the new contract. This identifies a one-way-channel deployment. It does not prove MPP is used on top of it. |
| MPP session: 3 paid requests | none (off-chain) | n/a | n/a | n/a | n/a | No on-chain transaction. Each request was paid by an ed25519-signed cumulative commitment (1000000, 2000000, 3000000 stroops) that the server verified by simulating `prepare_commitment`. | None | **Invisible on-chain.** The request count and per-request amounts exist only in the merchant's records. MPP session receipts reference a UUID, not a tx hash. |
| MPP session: close | `81beaf459264203d469027be9470fbe2ba494d901d2e672fbf7bfe7f18343537` | [link](https://stellar.expert/explorer/testnet/tx/81beaf459264203d469027be9470fbe2ba494d901d2e672fbf7bfe7f18343537) | 6417207 | merchant | No | `invokeHostFunction` → channel `close(amount=3000000, sig)` | 1. XLM SAC `transfer` [channel, merchant] = 3000000. 2. Channel `withdraw` {to: merchant, amount: 3000000}. 3. Channel `close` {effective_at_ledger: 6417207}. 4. XLM SAC `transfer` [channel, agent] = 7000000. 5. Channel `refund` {from: agent, amount: 7000000} | A call to `close` on a contract already known (from its open) to be a channel. The `withdraw` amount is the cumulative total paid over the session, not the per-request detail. |
| x402 `exact` (x402.org facilitator) | `2846dc930bc679933c759fed5b086293ab1397d4361c6d776508e596b4167761` | [link](https://stellar.expert/explorer/testnet/tx/2846dc930bc679933c759fed5b086293ab1397d4361c6d776508e596b4167761) | 6417324 | facilitator `GC6CSXBV…YN3K` (inner tx; inner hash `4fb38ee3…bdcd8f`) | **Yes**, fee source facilitator `GC5OLUZ4…MNRET` (outer fee 15562 stroops) | `invokeHostFunction` → XLM SAC `transfer(agent, merchant, 1000000)`; auth `address_v2` signed by the agent, signature expires at ledger 6417382 | XLM SAC `transfer` [agent, merchant, "native"] = 1000000 | **Who submitted it.** The payer did not send the transaction. A known facilitator account is the inner source and a second one pays the fee bump. The payer appears only in an `address_v2` auth entry. The facilitator addresses come from its `/supported` endpoint. |

Channel contract ID for the session above: `CDH63CA3AZ3APIOWVOTPXAMZN4YX2Q5KZCYJQ4VJSJ7AQPGPRXAFBEC2`.

Channel events that were observed: `open`, `withdraw`, `close` and `refund`. `top_up` was not called. The deployed wasm's contract spec (read with `scripts/spike/inspect-wasm.js`) declares only four events: `Open`, `Close`, `Refund` and `Withdraw`. It defines no `top_up` event, so a top-up would most likely show up only as a SAC `transfer` into the channel contract. This is inferred from the spec and was not tested.

## Can we classify reliably?

Short answer: only partly. The ledger alone cannot confirm most agent payments.

**MPP charge (pull and push, unsponsored): not identifiable on-chain.** Both modes produced an ordinary SAC `transfer` sent and signed by the payer, with `source_account` auth, no memo, and nothing that mentions MPP. They are identical on-chain to any plain SAC transfer from one account to another. Confirming them requires **merchant-reported receipts**: the MPP charge receipt's `reference` field equals the transaction hash, so a receipt can be matched to a ledger transaction exactly. Without a receipt, the best possible label is "SAC transfer to a known merchant address", with low confidence that it was MPP.

**Sponsored MPP charge (tested on 2026-12-24, see the section below).** With `feePayer` configured, the MPP charge has the same structure as the x402 settlement: a fee bump, a server-chosen inner source, the payer appearing only in a Soroban auth entry, and one SAC `transfer`. The structure cannot tell them apart; only the submitting accounts can. The classifier labels it a plain `transfer` / `unclassified`, and does not call it x402, because the sponsor accounts are not known facilitators.

**MPP session: the open and close are identifiable, the payments are not.** The open is a `create_contract_v2` with a known wasm hash (`f9b7fdf8…8c484b`) plus an `open` event. The close is a `close` call on that contract with `withdraw` / `close` / `refund` events. Matching on the `open` topic alone would be weak, because any contract can emit a symbol called `open`. The classifier must check the contract's wasm hash, which means keeping a list of known channel wasm hashes. Other builds or a factory deployment would have different hashes. Even then, a match proves "one-way-channel contract", not "MPP". The individual paid requests never touch the ledger. The close shows only the cumulative total (3000000 stroops here), so request counts and per-request amounts need **merchant-reported receipts**.

**x402 via a facilitator: identifiable by submitter, with medium confidence.** The transaction is a fee bump whose fee source (`GC5OLUZ4…MNRET`) and inner source (`GC6CSXBV…YN3K`) are both facilitator signers published at `x402.org/facilitator/supported`. The payer appears only in an `address_v2` auth entry. A classifier can match "fee bump + inner source in a known facilitator signer list + SAC `transfer` authorized by a different address". This depends on keeping each facilitator's signer list current. It also cannot rule out the same accounts submitting non-x402 transactions, and it cannot rule out a sponsored MPP server with similar shape (see above). Nothing in the transaction names x402. The resource URL and price are known only to the merchant and facilitator.

**Accounts the facilitator used:** `GC6CSXBV4C6RL3HEDTW57KXYXSSXKAWKGYDEOSATXM3XNKXSR2VRYN3K` as the inner transaction source and `GC5OLUZ4WANPN6VT7YGTK2SRMZG762KOVKJXHWIO4K57UBASO2FMNRET` as the fee-bump fee source. This is one transaction. A different settlement might swap the roles, which was not tested.

**What needs merchant-reported receipts:**
- every MPP charge, to tell it apart from a plain transfer;
- every off-chain MPP session payment (count, amount, timing);
- the resource or description paid for, for any protocol;
- the per-request link for x402, unless it can be inferred from the facilitator settle response (`transaction` = tx hash), which the merchant also has.

Any classifier built on this must record *how* each transaction was classified (which rule matched) and *with what confidence*. It should never label a transaction MPP or x402 on a guess.

## What I could not do and why

- **Raven MCP (A3):** skipped on your instruction. A permission rule blocks writes to `.kiro/settings/`.
- **MPP session `top_up`:** not exercised. It wasn't required for open → 3 requests → close, and the wasm defines no top-up event (see above).
- **Sponsored MPP charge (`feePayer` / `feeBumpSigner`):** tested later on 2026-12-24 with one configuration only (envelope signer = merchant, fee-bump signer = spare). Other configurations, such as no fee bump or a separate sponsor account as envelope signer, were not tested.
- **Coinbase CDP facilitator API:** not used. I used `https://x402.org/facilitator`, which is the default URL in `@x402/core` and needs no account or key. Coinbase's seller quickstart describes it as the signup-free option. The Stellar docs link "Coinbase's x402 facilitator" to the CDP network-support page, but that page timed out when I fetched it, so I couldn't confirm whether the CDP-hosted API would need a key for Stellar testnet.
- **x402 with USDC:** not tested. I used XLM SAC, which the facilitator accepted. USDC would need trustlines and the Circle faucet.
- **Where the wasm hash came from:** The one-way-channel README publishes no deployed factory and no wasm hash, and the repo has no releases. The wasm hash `f9b7fdf8…8c484b` comes from the official `stellar/stellar-mpp-sdk` repo's `demo/channel-e2e-output.txt`. I verified on testnet that the code entry exists and that sha256(code) equals the hash, then read its contract spec.
- **Wasm expiry:** When checked, the code entry was live until ledger **6438455**, roughly 21,000 ledgers (about 1.2 days) after the check. After that, `scripts/spike/mpp-session.js` will fail unless someone extends the entry's TTL or uploads the wasm again. That affects judges re-running the spike later.
- **Two orphaned channels:** Two earlier session runs failed partway, and each left a channel holding 1 XLM of testnet funds:
  - `CA63LVEI6JSHSPX5KB7H726PCL7KFFRQZTDIKS56CLWWW37VD45S4RLK` (open tx `4424f9234c0ab87d08abdcc82723c6e949d23a843b56d129acd3feeec6e5ba34`, no payments)
  - `CDDKER5546UAYXOAFHBWBND6GBPJ75S4I4ERA7SLWHQNGTWSHN3I6A5U` (open tx `1f0d4fb31414dbaa0dfe83fc83764e947c90fc113afeba1b21ab7bb18758173a`, one off-chain commitment)

  They were not closed. Their per-run commitment keys existed only in memory, so the merchant cannot close them. The agent (funder) could recover the funds with `close_start` followed by `refund`.
- **Intermittent RPC simulation failure:** In one session run, the client's `prepare_commitment` simulation failed with a transport error. The same call succeeded when run on its own. The script now retries up to 3 times, and the run recorded above needed no retries.

## Sponsored MPP charge (Task 10, 2026-12-24)

One real MPP charge on testnet with a server `feePayer` (`scripts/spike/mpp-charge-sponsored.js`): `envelopeSigner` = the merchant's own account, `feeBumpSigner` = the spare account. The agent paid 0.1 XLM in pull mode (required with `feePayer`). Raw RPC record and decoded analysis: `docs/spike-raw/mpp-charge-sponsored.rpc.json` / `.analysis.json`.

| Field | Sponsored MPP charge | x402 settlement (x402.org) |
|---|---|---|
| Tx hash | [`f9be4c245d411d0e28f687fed72b7dfafd51330d717ad3dd3576724794349185`](https://stellar.expert/explorer/testnet/tx/f9be4c245d411d0e28f687fed72b7dfafd51330d717ad3dd3576724794349185) | [`2846dc93…167761`](https://stellar.expert/explorer/testnet/tx/2846dc930bc679933c759fed5b086293ab1397d4361c6d776508e596b4167761) |
| Ledger | 6418962 | 6417324 |
| Fee bump | yes; fee source `GASOZGJHFK5P53X7DBXGD77UQI25NPTJDJZZYT4TLX6BSS3MMHCX3E7B` (spare) | yes; fee source facilitator `GC5OLUZ4…MNRET` |
| Inner source | `GBWYBOKYYCUZB64KUGOKLTMKUV5FYZSTAVP43HZXRHMPBGQIJ3455U6I`: **the merchant, i.e. the payee itself** | facilitator `GC6CSXBV…YN3K` |
| Payer auth | Soroban `address` credential (agent `GBGJ…NG4F`) | Soroban `address_v2` credential (same agent) |
| Operation | `invoke_contract` XLM SAC `transfer(agent, merchant, 1000000)` | identical |
| Events | one XLM SAC `transfer` [agent, merchant, "native"] = 1000000 | identical |
| Outer fee | 324602 stroops | 15562 stroops |
| Classifier (rules .2) | `transfer` / `unclassified`, evidence "SAC transfer submitted by a sponsor" | `x402` / `probable` |
| With a receipt | `confirmed`, effective class `mpp_charge` (recorded receipt in `recorded-receipts.json`) | stays `probable` (no receipt recorded) |

**Does it look different from x402?** The structure is the same: a fee bump, a server-chosen inner source, the payer only in an auth entry, and the same operation and events. The differences observed here are not reliable markers:
- **Accounts:** the submitting accounts are not in the facilitator's `/supported` signer list.
- **Inner source:** in this configuration it is the payee. A server could use any account.
- **Credential type:** `address` here versus `address_v2` for x402. This most likely reflects the client library version (SDK 15 for `@stellar/mpp`, SDK 17 for `@x402/stellar`), not the protocol. I'm inferring that and have not verified it.
- **Fee:** the fee differs a lot, but fees depend on configuration and network load.

**Does the classifier mislabel it?** No. Rule R3 (x402) requires both the inner source and the fee source to be known facilitator accounts, so this transaction is not called x402. It is classified `transfer` / `unclassified`, which is correct without a receipt. With its receipt it becomes `confirmed` `mpp_charge`. The earlier evidence text said "plain SAC transfer", which was incomplete. Rule version `rules-2026-12-24.2` now describes the sponsored submission (fee-bump payer, inner source, credential type) in the evidence. Class and tier are unchanged.

**Limit, captured as a test:** if the sponsor's two accounts were in the facilitator list, the classifier would label the same transaction `x402` / `probable`. The label depends entirely on which accounts are known facilitators, so the facilitator list must contain only accounts taken from facilitators' own `/supported` responses.

**Library issue found:** in the sponsored path, `@stellar/mpp` 0.7.1's charge client calls `getLatestLedger()`, and `@stellar/stellar-sdk` 15.1.0 (which `@stellar/mpp` requires) cannot decode the current Protocol 30 testnet ledger header (`unknown StellarValueType member for value 3`). The spike works around this with a spike-only shim that reads `sequence` from the raw JSON-RPC result. The unsponsored pull and push paths do not call this method and work unchanged. Without the shim, a sponsored MPP charge server or client on this package combination fails today.
