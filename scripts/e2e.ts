// End-to-end API exercise: sign in with the test EVM key, create invoice(s), optionally pay on Arc.
import { privateKeyToAccount } from "viem/accounts";
import { createWalletClient, createPublicClient, http, parseUnits, defineChain } from "viem";
import { arcTestnet } from "viem/chains";
const arcMainnet = defineChain({ id: 5042, name: "Arc Mainnet", nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 }, rpcUrls: { default: { http: ["https://rpc.mainnet.arc.io"] } } });
const NETWORK = process.env.NETWORK || "arc-testnet";
const BASE = process.env.BASE || "https://getvellum.pages.dev";
const s = await Bun.file(".secrets.json").json();
const acct = privateKeyToAccount(process.env.SIGNER === "2" ? s.evmKey2 : s.evmKey);
const payer = privateKeyToAccount(s.evmKey);
const j = async (p: string, o: any = {}) => { const r = await fetch(BASE + p, { method: o.method || "GET", headers: { "content-type": "application/json", ...(o.token ? { authorization: "Bearer " + o.token } : {}) }, body: o.body ? JSON.stringify(o.body) : undefined }); const d = await r.json(); if (!r.ok) throw new Error(p + " " + r.status + " " + JSON.stringify(d)); return d; };
const { message } = await j("/api/auth/nonce", { method: "POST", body: { address: acct.address } });
const signature = await acct.signMessage({ message });
const sess = await j("/api/auth/verify", { method: "POST", body: { address: acct.address, message, signature } });
console.log("TOKEN", JSON.stringify(sess));
const cmd = process.argv[2] || "create";
if (cmd === "create") {
  const inv = await j("/api/invoices", { method: "POST", token: sess.token, body: { network: NETWORK, ...(JSON.parse(process.argv[3] || "null") || {
    kind: "invoice", title: "Smart contract audit, phase 1", number: "2026-001",
    issuer: { name: "Nsol Studio", email: "billing@nsol.studio", address: "Lagos, Nigeria" },
    client: { name: "Halden & Co.", email: "ap@halden.co", address: "Oslo, Norway" },
    items: [{ description: "Audit of settlement contracts", quantity: "1", unitPrice: "0.75" }, { description: "Remediation review (hours)", quantity: "2", unitPrice: "0.10" }],
    taxPct: "5", dueDate: "2026-12-20", notes: "Thank you for your business.", terms: "Due within 14 days.",
  }) } });
  console.log("CREATED", inv.code, inv.total, inv.revisions[0].blob.blobId, inv.morse);
}
if (cmd === "pay") {
  const code = process.argv[3];
  const inv = await j(`/api/invoices/${code}?sync=0`);
  const chain = inv.network === "arc-mainnet" ? arcMainnet : arcTestnet;
  const wc = createWalletClient({ account: payer, chain, transport: http() });
  const pc = createPublicClient({ chain, transport: http() });
  const amount = process.argv[4] || (Number(inv.total) - Number(inv.paid)).toFixed(6);
  const hash = await wc.writeContract({ address: inv.doc.settlement.contract, abi: [{ type: "function", name: "pay", stateMutability: "payable", inputs: [{ name: "invoiceId", type: "bytes32" }, { name: "payee", type: "address" }, { name: "walrusBlobId", type: "string" }], outputs: [] }], functionName: "pay", args: [inv.invoiceId, inv.payee, inv.revisions[0].blob.blobId], value: parseUnits(amount, 18) });
  console.log("TX", hash);
  await pc.waitForTransactionReceipt({ hash });
  if (process.env.NOSETTLE) { console.log("NOT SETTLED (left for log scan)"); process.exit(0); }
  const r = await j(`/api/invoices/${code}/settle`, { method: "POST", body: { txHash: hash } });
  console.log("SETTLED", r.status, r.paid, r.revisions.map((x: any) => x.kind + ":" + x.blob.blobId));
}
if (cmd === "void") {
  const r = await j(`/api/invoices/${process.argv[3]}/void`, { method: "POST", token: sess.token, body: { reason: process.argv[4] || "Issued in error" } });
  console.log("VOIDED", r.status, r.revisions.map((x: any) => x.kind));
}
if (cmd === "profile") {
  await j("/api/me", { method: "PUT", token: sess.token, body: JSON.parse(process.argv[3]) });
  console.log("PROFILE SET");
}
