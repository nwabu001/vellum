# Arc + Walrus Challenge: submission draft for Vellum

**Project name:** Vellum

**One-liner:** Invoices and payment links settled in USDC on Arc, with every invoice, receipt and void kept on Walrus through Morse.

**Live app:** https://getvellum.pages.dev
**Source code:** https://github.com/Solking-crpto/vellum
**Demo video:** https://youtu.be/DPVGKP1Vu2I
**Paid example (open it, then click Verify):** https://getvellum.pages.dev/i/VLM-1AQW-E186
**Open invoice judges can pay themselves:** https://getvellum.pages.dev/i/VLM-HXFS-EVFZ
**Paid from a browser wallet (MetaMask):** https://getvellum.pages.dev/i/VLM-RP5P-RCZM

**Note on MetaMask warnings:** MetaMask currently flags all pages.dev sites, so it may show a "Malicious site" alert here.
A removal request has been filed with MetaMask. The site is testnet-only and its settlement contract is verified on the Arc explorer.

## How it moves USDC on Arc
A client pays an invoice with one transaction to `VellumSettlement.pay(invoiceId, payee, walrusBlobId)` on Arc testnet
(`0x9040e113520C65628d15eC271155eA0895F4b23c`). USDC is Arc's native currency, so no approval is needed. The contract forwards
the full amount to the issuer in the same call and emits `InvoicePaid`, which carries the Walrus blob ID of the invoice it pays.
Partial payments and reusable payment links are supported. Example settlement tx:
https://explorer.testnet.arc.io/tx/0x495bc4bb2511dda0bd78a0e24c25ddced59ab686d6c2863399324789faa4b471

## How it stores content on Walrus via Morse
Each invoice document is uploaded to Walrus and recorded as an entry in Vellum's Morse publication "Vellum Ledger"
(`0xf49bfa3dd1ed701281ff222d108501b34e48ee0f49d8025b990105dcfcbcb1cd`, collection `invoices`) with the Morse SDK's `addEntry`.
Every confirmed payment produces a receipt that is appended as a new revision with `publishDirect`, and so does every void.
History is append-only, and each receipt references the Arc transaction that paid it.

## What makes it different
- Arc and Walrus reference each other: the payment names the document, and the receipt names the payment.
- An independent verifier (/verify/<code>) re-reads the Morse entry on Sui, downloads and hashes every revision from Walrus,
  and re-checks every payment on Arc.
- The server picks up payments even when the payer closes the tab, by scanning Arc logs.
- It's a complete product: wallet sign-in, dashboard, CSV export, invoice editor with live preview, QR/email sharing, print to PDF.
