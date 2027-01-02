// Creates an invoice on Unichain Sepolia through the API, pays part in ETH through Uniswap and the
// rest in USDC with the real front-end payment code, settles it and runs the verifier. Uses only test funds ("fujiKey" in .secrets.json).
//   bun scripts/unichain-e2e.ts
// BASE points at another deployment, RPC at a local fork of Unichain Sepolia.
// CODE finishes an invoice whose first payment is already in.
import { createPublicClient, createWalletClient, formatEther, http, keccak256, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { unichainSepolia } from "viem/chains";
import { NETWORKS } from "../src/server/arc";

const BASE = process.env.BASE || "https://getvellum.pages.dev";
const net = NETWORKS["unichain-sepolia"];
const RPC = process.env.RPC || net.rpc[0]!;
const payer = privateKeyToAccount((await Bun.file(new URL("../.secrets.json", import.meta.url)).json()).fujiKey as Hex);
const transport = http(RPC), pub = createPublicClient({ chain: unichainSepolia, transport });
if ((await pub.getChainId()) !== net.chainId) throw new Error("Not Unichain Sepolia");
const wallet = createWalletClient({ account: payer, chain: unichainSepolia, transport });

const store = new Map<string, string>();
const provider = { request: async ({ method, params }: any) => {
  if (method === "eth_requestAccounts") return [payer.address];
  if (method === "eth_chainId") return toHex(net.chainId);
  if (method === "eth_signTypedData_v4") { const t = JSON.parse(params[1]); delete t.types.EIP712Domain; return payer.signTypedData(t); }
  if (method === "eth_sendTransaction") return wallet.sendTransaction({ to: params[0].to, data: params[0].data, value: BigInt(params[0].value || 0) });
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
check("Unichain Sepolia is switched on", !!cfg?.contract && cfg.swap?.pools.length === 4 && cfg.token?.decimals === 6, cfg);
const { message } = await api("/api/auth/nonce", { address: payer.address });
const { token } = await api("/api/auth/verify", { address: payer.address, message, signature: await payer.signMessage({ message }) });
const bad = await api("/api/invoices", { network: "nope" }, token).catch((e) => String(e));
check("an unknown network is refused", /Unknown network/.test(bad), bad);
const inv = process.env.CODE ? await api(`/api/invoices/${process.env.CODE}`) : await api("/api/invoices", {
  network: net.id, kind: "invoice", title: "Unichain Sepolia test invoice",
  issuer: { name: "Nsol Studio" }, client: { name: "Test payment (own wallet)" },
  items: [{ description: "End-to-end test, test USDC only", quantity: "1", unitPrice: "1" }],
}, token);
console.log(`Invoice ${inv.code}  ${BASE}/i/${inv.code}`);
check("the sealed document names Unichain Sepolia, the contract and the token", inv.doc.settlement.chainId === 1301 && inv.doc.settlement.contract === cfg.contract && inv.doc.settlement.token === net.token!.address, inv.doc.settlement);

await web.connect(async (l) => l[0]!);
let status = "open", paid = "0";
for (const swap of process.env.CODE ? [false] : [true, false]) {
  // The wallet pays itself, so the USDC bought in the first payment funds the second.
  const amount = "0.50", before = swap ? await pub.getBalance({ address: payer.address }) : 0n;
  const hash = await (swap ? web.payWithSwap : web.payInvoice)({ ...cfg, rpc: RPC }, { invoiceId: inv.invoiceId, payee: inv.payee, blobId: inv.revisions[0].blob.blobId, amount });
  await web.waitForReceipt({ ...cfg, rpc: RPC }, hash);
  if (swap) {
    const r = await pub.getTransactionReceipt({ hash }), tx = await pub.getTransaction({ hash });
    const log = r.logs.find((l) => l.topics[0] === keccak256(toHex("InvoiceSwapped(bytes32,address,uint256,uint256)")))!;
    const spent = BigInt(log.data.slice(0, 66)), got = BigInt("0x" + log.data.slice(66));
    check(`the payee got exactly 0.50 USDC for ${formatEther(spent)} ETH`, got === 500000n && spent > 0n && spent <= tx.value, [spent, got].map(String));
    const fee = r.gasUsed * r.effectiveGasPrice + BigInt((r as any).l1Fee ?? 0);
    const after = () => pub.getBalance({ address: payer.address, blockNumber: r.blockNumber });
    // The public RPC is several servers, and some lag a new block by a few seconds.
    let left: bigint | undefined;
    for (let i = 0; left === undefined; i++) left = await after().catch(async (e) => { if (i >= 10) throw e; await Bun.sleep(1500); return undefined; });
    const gone = before - left;
    check("the ETH not needed came straight back", gone >= spent + fee && gone < tx.value + fee, [gone, spent, fee, tx.value].map(String));
  }
  ({ status, paid } = await api(`/api/invoices/${inv.code}/settle`, { txHash: hash }));
  console.log(`Paid ${amount} USDC${swap ? " with ETH" : ""}  ${net.explorer}/tx/${hash}`);
  if (swap) check("first payment leaves it part paid", status === "partial" && paid === "0.50", { status, paid });
}
check("second payment closes it", status === "paid" && Number(paid) === 1, { status, paid });

// A local back end has no funded Sui key, so its records stay pending there.
let v: any;
for (let i = 0; i < 12; i++) { v = await api(`/api/verify/${inv.code}`); if (v.verdict === "verified" || process.env.RPC) break; await Bun.sleep(4000); }
for (const c of v.checks) console.log(`    ${c.ok === true ? "pass" : c.ok === false ? "FAIL" : "wait"}  ${c.label}`);
console.log(`Verifier: ${v.verdict}  ${BASE}/verify/${inv.code}`);
const payments = v.checks.filter((c: any) => c.id.startsWith("pay-"));
check("both payments check out on Unichain Sepolia", payments.length === 2 && payments.every((c: any) => c.ok), payments);
if (!process.env.RPC) check("the whole record is verified", v.verdict === "verified", v.verdict);
