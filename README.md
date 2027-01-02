<p align="center"><img src="public/logo.svg" width="72" height="72" alt="Vellum"></p>

<h1 align="center">Vellum</h1>
<p align="center"><b>Get paid in USDC. Keep the paper trail for good.</b><br>
Invoices and payment links settled in one transaction on <b>Arc</b>, with every invoice, receipt and void stored on <b>Walrus</b> through <b>Morse</b>.</p>

<p align="center"><a href="https://getvellum.pages.dev">Live app</a> · <a href="https://getvellum.pages.dev/verify">Verifier</a> · Built for the Arc + Walrus Challenge</p>

![Vellum](public/og.png)

---

## Why

Freelancers, studios and small businesses that bill in stablecoins still run their paperwork on PDFs and screenshots. A client pays, the invoice lives in someone's inbox, and months later nobody can prove which document a payment was for, or that the invoice wasn't changed afterwards.

Vellum connects the two halves:

* **The money** moves on **Arc**, where USDC is the native currency. Paying an invoice is one transaction: no token approval, sub-second finality, and the funds go straight to the issuer.
* **The paperwork** lives on **Walrus**, recorded in a **Morse** publication on Sui. Each invoice is an entry, and its receipts and voids are append-only revisions of that entry. Nothing is overwritten.

Each side references the other. The Arc payment event carries the Walrus blob ID of the invoice it pays. The Walrus receipt carries the Arc transaction hash that paid it.

## What it does

| | |
|---|---|
| **Invoices** | Parties, line items, quantities, discount, tax, due date, notes and terms. Totals are computed server-side in integer micro-USDC. |
| **Payment links** | One-off or **reusable** links (products, tickets, deposits, donations). Each payment gets its own receipt revision. |
| **One-transaction settlement** | `VellumSettlement.pay(invoiceId, payee, walrusBlobId)` takes native USDC and forwards it to the payee in the same call. |
| **Token settlement (Avalanche Fuji)** | `VellumSettlementToken` does the same job where USDC is an ERC-20 token. The payer signs a permit for the exact amount and sends one transaction. |
| **Partial payments** | Balance tracking. The invoice closes automatically when it is paid in full. |
| **Receipts on Walrus** | Every confirmed payment produces a receipt JSON. It is uploaded to Walrus and appended as a Morse revision. |
| **Voids that don't erase** | Voiding appends a void notice, and the original stays on record. |
| **Independent verifier** | `/verify/<code>` re-reads the Morse entry from Sui, downloads every revision from Walrus, checks its SHA-256 and blob object against Morse, and re-checks every payment on Arc. |
| **Payment detection without the client** | If a payer closes the tab, the server finds the payment by scanning `InvoicePaid` logs on Arc (chunked under Arc's 10k-block log range). |
| **Wallet sign-in** | EIP-4361-style message signing, EIP-6963 multi-wallet discovery, automatic Arc Mainnet / Arc Testnet network add/switch. |
| **Dashboard** | Outstanding and collected totals, filters, search, CSV export, share links with QR code and email. |
| **Print / PDF** | Print styles render a clean A4 document. |

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[Vellum SPA]
    W[EVM wallet]
  end
  subgraph Cloudflare
    API[Worker API]
    DO[(Ledger Durable Object<br/>SQLite index + serialized Sui writer)]
  end
  subgraph Walrus mainnet + testnet
    PUB[Publishers]
    AGG[Aggregator]
  end
  subgraph Sui mainnet + testnet
    MORSE[Morse publication<br/>collection: invoices]
  end
  subgraph Arc mainnet + testnet
    SET[VellumSettlement]
  end

  UI -- create / settle / verify --> API --> DO
  DO -- invoice / receipt / void JSON --> PUB
  DO -- addEntry / publishDirect (Morse SDK) --> MORSE
  W -- pay(invoiceId, payee, blobId) + USDC --> SET
  SET -- forwards USDC --> Payee((Issuer wallet))
  DO -- getTransactionReceipt / getLogs --> SET
  DO -- verify bytes --> AGG
```

### Lifecycle of an invoice

1. **Issue.** The issuer signs in with their wallet and submits the form. The Worker validates it, computes totals, builds a `vellum.invoice/1` JSON document and uploads it to Walrus through a publisher, with failover across operators. It records the blob ID and SHA-256.
2. **Anchor.** A Durable Object alarm calls Morse's `addEntry` with Vellum's storage signer. This creates entry `#n` named after the invoice code (`VLM-XXXX-XXXX`) in the `invoices` collection, at revision 0. Sui writes are serialized through the DO to avoid gas-coin conflicts, and retried with backoff.
3. **Pay.** The client opens `/i/<code>`, connects any EVM wallet, and sends one transaction to `VellumSettlement.pay` with the amount as native USDC. The contract forwards the funds to the payee and emits `InvoicePaid(invoiceId, payer, payee, amount, walrusBlobId)`.
4. **Confirm.** The Worker reads the receipt from Arc and accepts only `InvoicePaid` logs from the settlement contract whose `invoiceId` and `payee` match. It updates the balance, uploads a `vellum.receipt/1` document to Walrus and appends it to the Morse entry with `publishDirect`.
5. **Verify.** Anyone can open `/verify/<code>`. The checks run against Sui, Walrus and Arc directly.

### Data formats

* `vellum.invoice/1`: issuer, client, items, totals, settlement (`chainId`, contract, payee), storage (Morse publication and collection).
* `vellum.receipt/1`: invoice code, ID, blob ID and hash, payments (tx hash, payer, amount, block, timestamp, explorer link), status.
* `vellum.void/1`: invoice reference, reason, voider, timestamp.

`invoiceId = keccak256(code)`. Amounts are USDC with 6 decimals in documents and 18 decimals on Arc's native layer.

## Deployed

| | |
|---|---|
| App | https://getvellum.pages.dev (Cloudflare Pages; `/api/*` goes to the Worker through a service binding) |
| VellumSettlement (Arc Mainnet, chain 5042, source verified) | [`0x9040e113520C65628d15eC271155eA0895F4b23c`](https://explorer.arc.io/address/0x9040e113520C65628d15eC271155eA0895F4b23c) |
| VellumSettlement (Arc Testnet, chain 5042002, source verified) | [`0x9040e113520C65628d15eC271155eA0895F4b23c`](https://explorer.testnet.arc.io/address/0x9040e113520C65628d15eC271155eA0895F4b23c) |
| VellumSettlementToken (Avalanche Fuji testnet, chain 43113, source verified) | [`0xd1CA98f5708B0ec649F80F1A5Ce2a340B6F2254d`](https://build.avax.network/explorer/fuji/c-chain/address/0xd1CA98f5708B0ec649F80F1A5Ce2a340B6F2254d) |
| First Avalanche Fuji invoice (test USDC, paid in two parts, verified) | [VLM-0F5H-PX61](https://getvellum.pages.dev/verify/VLM-0F5H-PX61) |
| VellumSettlementUniswap (Unichain Sepolia testnet, chain 1301, source verified on [Sourcify](https://repo.sourcify.dev/1301/0xd1CA98f5708B0ec649F80F1A5Ce2a340B6F2254d)) | [`0xd1CA98f5708B0ec649F80F1A5Ce2a340B6F2254d`](https://sepolia.uniscan.xyz/address/0xd1CA98f5708B0ec649F80F1A5Ce2a340B6F2254d) (same address as on Fuji: same deployer, same nonce) |
| First Unichain Sepolia invoice (half paid in test ETH through Uniswap v4, half in test USDC, verified) | [VLM-YHVX-0WXA](https://getvellum.pages.dev/verify/VLM-YHVX-0WXA), [swap tx](https://sepolia.uniscan.xyz/tx/0x46c402b6af6d5b5ee16c583b94130f9f28cffd8d3fc8d724c5fd1a0ef35f148a) |
| VellumSettlementAgent (GOAT Testnet3, chain 48816) | [`0xd1CA98f5708B0ec649F80F1A5Ce2a340B6F2254d`](https://explorer.testnet3.goat.network/address/0xd1CA98f5708B0ec649F80F1A5Ce2a340B6F2254d) (same address as on Fuji: same deployer, same nonce) |
| First payment by an agent (test USDC) | [tx](https://explorer.testnet3.goat.network/tx/0xd8ca86563ed0953d943c6c904f3aba70ee59ce9c6a37f54cbe48c8963ef548cb) |
| First mainnet invoice (paid, verified) | [VLM-ABMV-FW78](https://getvellum.pages.dev/i/VLM-ABMV-FW78), [tx](https://explorer.arc.io/tx/0xd182c4527a419579771af7ec49da13a3a399bbd1f2aac4ab8f1032a95f60ef65) |
| Morse publication "Vellum Ledger" (Sui mainnet, for Arc Mainnet invoices) | [`0x27249cc0…6dc2d9`](https://suiscan.xyz/mainnet/object/0x27249cc091b09d3e704f47bbeb044319ac07bb95f770f7ce14ae0ee2836dc2d9), collection `invoices` |
| Morse publication "Vellum Ledger" (Sui testnet) | [`0xf49bfa3d…bcb1cd`](https://suiscan.xyz/testnet/object/0xf49bfa3dd1ed701281ff222d108501b34e48ee0f49d8025b990105dcfcbcb1cd), collection `invoices` |
| Walrus mainnet | uploads through Mysten's upload relay (paid in WAL, 13 epochs ≈ 6 months); read via https://aggregator.walrus-mainnet.walrus.space |
| Walrus testnet | public publishers; read via https://aggregator.walrus-testnet.walrus.space |
| Fully mainnet invoice (Arc + Walrus + Sui mainnet, verified) | [VLM-ATTQ-60BY](https://getvellum.pages.dev/i/VLM-ATTQ-60BY), [tx](https://explorer.arc.io/tx/0xbd1c6122c21199cacfbde2c4a9ea57b053b263f5b7cbcd8df7e19d2988bdec01) |

## Repository

```
contracts/            Foundry project: VellumSettlement.sol (Arc), VellumSettlementToken.sol (ERC-20 USDC), VellumSettlementUniswap.sol (Uniswap v4), VellumSettlementAgent.sol (x402) + tests
src/server/worker.ts  Worker entry + Ledger Durable Object (API, index, anchoring queue, verifier)
src/server/morse.ts   Morse SDK + Walrus publisher integration
src/server/arc.ts     Networks and their RPC: receipts, chunked log scans, event decoding
src/web/              Front end (TypeScript, no framework): router, wallet, documents, pages
public/               HTML shell, styles, logo, social image
pages/                Cloudflare Pages site: serves the front end, forwards /api/* to the Worker
agent/                The paying agent: its rules, its reader and a local model bridge
scripts/              build, contract deploy, Morse setup, end-to-end test, payment counts
```

## Run it yourself

Requirements: Bun ≥ 1.2, Foundry, Wrangler 4, a Sui testnet key with SUI, and an EVM key with Arc testnet USDC from [faucet.circle.com](https://faucet.circle.com).

```bash
bun install
bun scripts/genkeys.ts > .secrets.json        # Sui storage signer + EVM deployer
cd contracts && forge test && cd ..           # contract tests
bash scripts/deploy-contract.sh               # deploy VellumSettlement to Arc testnet (RPC=https://rpc.mainnet.arc.io for mainnet)
bun scripts/setup-morse.ts                    # create Morse publication + "invoices" collection
# put the contract and Morse IDs in wrangler.toml [vars], then:
wrangler secret put SUI_PRIVATE_KEY
wrangler secret put SESSION_SECRET
bash scripts/build.sh && wrangler deploy
rm -rf pages/dist && cp -r dist pages/dist && (cd pages && wrangler pages deploy --branch main)
bun scripts/e2e.ts create                     # sign in + create an invoice against the API
bun scripts/e2e.ts pay VLM-XXXX-XXXX          # pay it on Arc and settle
bun scripts/deploy-fuji.ts                    # deploy VellumSettlementToken to Avalanche Fuji (key: "fujiKey" in .secrets.json)
bun scripts/fuji-e2e.ts                       # create, pay and verify an invoice on Avalanche Fuji
bun scripts/deploy-unichain.ts                # deploy VellumSettlementUniswap to Unichain Sepolia (same key, needs test ETH)
bun scripts/payment-stats.ts                  # count every Arc payment on both networks, with a completeness proof
```

## Security notes

* The settlement contract never holds funds. It forwards `msg.value` in the same call, has a reentrancy lock, and reverts if the payee rejects the transfer.
* The token contract moves USDC from payer to payee directly and never holds a balance. Permits cover the exact amount, and only the payer who signed one can spend it.
* Settlement is counted only from `InvoicePaid` events emitted by the configured contract, filtered by `invoiceId` and `payee`. Payments sent to any other address do not count towards an invoice.
* Sessions are HMAC-signed and come from a one-time nonce message signed by the wallet.
* Invoices are immutable once sealed. Changes are new revisions.

### Pay in ETH, get exact USDC (Uniswap v4, testnet)

On Unichain Sepolia a client can pay an invoice in ETH. Uniswap v4 swaps it, the payee receives the exact USDC on the invoice, and any ETH not needed goes back to the payer, all in one transaction. The contract keeps nothing.

The two pieces are written so other apps can reuse them:

* [`contracts/src/VellumSettlementUniswap.sol`](contracts/src/VellumSettlementUniswap.sol): `payWithSwap` takes ETH or an ERC-20, asks a v4 pool for an exact output, and sends it from the pool straight to the payee. It reverts if the pool can't fill the whole amount or the cost passes the payer's limit. Only pools without hooks are accepted.
* [`src/web/uniswap.ts`](src/web/uniswap.ts): finds the cheapest pool with Uniswap's quoter and builds the transaction. It needs only [viem](https://viem.sh) and a JSON-RPC function.

Limits today: one pool per payment (no multi-hop routes), ETH only in Vellum's own pay page, and no outside review yet.

```sh
cd contracts && UNICHAIN_RPC=https://sepolia.unichain.org forge test   # against the real Uniswap v4 contracts
bun test src                                                           # the TypeScript part
bun scripts/unichain-e2e.ts                                            # a whole invoice, with test funds
```

### Paid by an AI agent (x402, GOAT testnet)

An agent can pay a Vellum invoice over [x402](https://www.x402.org) version 2, and it needs no gas: it signs, and Vellum's server sends the transaction.

```
GET /api/x402/invoices/VLM-XXXX-XXXX                          402, with the payment request and the invoice
GET /api/x402/invoices/VLM-XXXX-XXXX   PAYMENT-SIGNATURE: …   200, paid and recorded
```

* **The contract**, [`VellumSettlementAgent.sol`](contracts/src/VellumSettlementAgent.sol), uses EIP-3009. The signed nonce commits to the invoice, payee and document, so Vellum can't send the money anywhere else. It has no owner and keeps no balance.
* **The fee** is 0.5%, taken from what the payee receives and fixed when the contract is deployed (the code allows 1% at most). People who pay from their own wallet pay no fee.
* **The payment method is our own.** It is x402's `exact` scheme with `assetTransferMethod: "eip3009-invoice"`. A standard x402 client doesn't know it and will skip it, so use [`src/server/x402.ts`](src/server/x402.ts). It calls the contract directly and doesn't use GOAT's hosted payment service.

[`agent/`](agent) is an agent that does this for a small business:

1. It reads the invoice. An open model compares each line with what the owner ordered from that supplier.
2. Plain code checks the supplier's wallet, the limits per invoice and per day, what is left on the order, and that the payment request matches the invoice.
3. It pays only if both agree. Otherwise it writes down why and leaves the invoice for a person.

The model can stop a payment. It can't approve a supplier, raise a limit or change an amount.

```sh
bun test src agent                                             # rules, signatures, bad input
cd contracts && GOAT_RPC=https://rpc.testnet3.goat.network forge test   # against GOAT's test USDC
wrangler dev -c agent/model/wrangler.toml                      # the model, on this computer (uses your Workers AI allowance)
ROUNDS=4 bun scripts/agent-eval.ts                             # 30 invented invoices, nothing paid
bun scripts/goat-e2e.ts                                        # the whole flow, with test funds
```

The server needs `SETTLEMENT_CONTRACT_GOAT_TESTNET3` and the secret `AGENT_RELAYER_KEY`, a wallet that holds only gas money. Without the key, agent payments stay off.

In four rounds of 30 invented invoices (January 2, 2027, Llama 3.3 70B), the model was right 117 times out of 120. The three misses held back a good invoice; none cleared a bad one.

Limits today: testnet only, no outside review yet, and a small set of invented invoices. The model's answers vary between runs and it can misread an invoice, which is why the limits are not its to change.

### Adding a network

Add it to `NETWORKS` in `src/server/arc.ts` and its display name in `src/web/doc.ts`, deploy the matching contract, and map its address in `contractOn` in `src/server/worker.ts`. A network with no contract address stays switched off. `scripts/token-flow.ts` runs the whole payment path against a local copy of Avalanche Fuji.

## License

MIT
