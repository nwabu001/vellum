// Creates an invoice on Avalanche Fuji through the API, pays it with the real front-end payment
// code, settles it and runs the verifier. Uses only test funds ("fujiKey" in .secrets.json).
//   bun scripts/fuji-e2e.ts
// BASE points at another deployment, RPC at a local fork of Fuji.
import { createPublicClient, createWalletClient, http, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { avalancheFuji } from "viem/chains";
import { NETWORKS } from "../src/server/arc";

const BASE = process.env.BASE || "https://getvellum.pages.dev";
const net = NETWORKS["avalanche-fuji"];
const RPC = process.env.RPC || net.rpc[0]!;
const payer = privateKeyToAccount((await Bun.file(new URL("../.secrets.json", import.meta.url)).json()).fujiKey as Hex);
const transport = http(RPC);
if ((await createPublicClient({ transport }).getChainId()) !== net.chainId) throw new Error("Not Avalanche Fuji");
const wallet = createWalletClient({ account: payer, chain: avalancheFuji, transport });

const store = new Map<string, string>();
const provider = { request: async ({ method, params }: any) => {
  if (method === "eth_requestAccounts") return [payer.address];
  if (method === "eth_chainId") return toHex(net.chainId);
  if (method === "eth_signTypedData_v4") { const t = JSON.parse(params[1]); delete t.types.EIP712Domain; return payer.signTypedData(t); }
  if (method === "eth_sendTransaction") return wallet.sendTransaction({ to: params[0].to, data: params[0].data });
  throw new Error("Unexpected wallet call " + method);
} };
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
  window: Object.assign(new EventTarget(), { ethereum: provider }),
});
const web = await import("../src/web/chain");

async function api(path: string, body?: unknown, token?: string): Promise<any> {
  const r = await fetch(BASE + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const d: any = await r.json();
  if (!r.ok) throw new Error(`${path} ${r.status} ${JSON.stringify(d)}`);
  return d;
}
const check = (name: string, ok: boolean, got?: unknown) => { if (!ok) throw new Error(`FAILED: ${name} (got ${JSON.stringify(got)})`); console.log("ok  " + name); };

const cfg = (await api("/api/config")).networks[net.id];
check("Fuji is switched on", !!cfg?.contract && cfg.token?.decimals === 6, cfg);
const { message } = await api("/api/auth/nonce", { address: payer.address });
const { token } = await api("/api/auth/verify", { address: payer.address, message, signature: await payer.signMessage({ message }) });
const bad = await api("/api/invoices", { network: "nope" }, token).catch((e) => String(e));
check("an unknown network is refused", /Unknown network/.test(bad), bad);
const inv = await api("/api/invoices", {
  network: net.id, kind: "invoice", title: "Avalanche Fuji test invoice",
  issuer: { name: "Nsol Studio" }, client: { name: "Test payment (own wallet)" },
  items: [{ description: "End-to-end test, test USDC only", quantity: "1", unitPrice: "1.25" }],
}, token);
console.log(`Invoice ${inv.code}  ${BASE}/i/${inv.code}`);
check("the sealed document names Fuji, the contract and the token", inv.doc.settlement.chainId === 43113 && inv.doc.settlement.contract === cfg.contract && inv.doc.settlement.token === net.token!.address, inv.doc.settlement);

await web.connect(async (l) => l[0]!);
let status = "open", paid = "0";
for (const amount of ["0.50", "0.75"]) {
  const hash = await web.payInvoice({ ...cfg, rpc: RPC }, { invoiceId: inv.invoiceId, payee: inv.payee, blobId: inv.revisions[0].blob.blobId, amount });
  await web.waitForReceipt({ ...cfg, rpc: RPC }, hash);
  ({ status, paid } = await api(`/api/invoices/${inv.code}/settle`, { txHash: hash }));
  console.log(`Paid ${amount} USDC  ${net.explorer}/tx/${hash}`);
  if (amount === "0.50") check("first payment leaves it part paid", status === "partial" && paid === "0.50", { status, paid });
}
check("second payment closes it", status === "paid" && paid === "1.25", { status, paid });

// A local back end has no funded Sui key, so its records stay pending there.
let v: any;
for (let i = 0; i < 12; i++) { v = await api(`/api/verify/${inv.code}`); if (v.verdict === "verified" || process.env.RPC) break; await Bun.sleep(4000); }
for (const c of v.checks) console.log(`    ${c.ok === true ? "pass" : c.ok === false ? "FAIL" : "wait"}  ${c.label}`);
console.log(`Verifier: ${v.verdict}  ${BASE}/verify/${inv.code}`);
const payments = v.checks.filter((c: any) => c.id.startsWith("pay-"));
check("both payments check out on Fuji", payments.length === 2 && payments.every((c: any) => c.ok), payments);
if (!process.env.RPC) check("the whole record is verified", v.verdict === "verified", v.verdict);
