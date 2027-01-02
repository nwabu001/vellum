// Counts Vellum payments from the chain and proves that none are missing.
//   bun scripts/payment-stats.ts [--json] [mainnetTxHash ...]
//
// Public Arc nodes rate-limit long log scans, so this doesn't sweep every block. It:
//   1. collects the known payment transactions and reads each InvoicePaid event from its on-chain receipt;
//   2. rebuilds the contract's storage root from those events (settled, payments and the lock);
//   3. compares it with the live root from eth_getProof.
// Every payment changes storage for good, so equal roots mean the list is complete. Otherwise the run fails.
import { decodeEventLog, encodeAbiParameters, formatUnits, hexToBytes, keccak256, toHex, toRlp, type Hex } from "viem";
import { NETWORKS, INVOICE_PAID, INVOICE_PAID_TOPIC, type Net } from "../src/server/arc";

const CONTRACT = "0x9040e113520C65628d15eC271155eA0895F4b23c";
// The mainnet explorer has no open API: add new mainnet payment transactions here or on the command line.
const MAINNET_TXS = [
  "0xd182c4527a419579771af7ec49da13a3a399bbd1f2aac4ab8f1032a95f60ef65",
  "0xbd1c6122c21199cacfbde2c4a9ea57b053b263f5b7cbcd8df7e19d2988bdec01",
];

async function call(net: Net, method: string, params: unknown[]): Promise<any> {
  let err: unknown;
  for (let i = 0; i < 12; i++) {
    try {
      const res = await fetch(net.rpc[i % net.rpc.length]!, {
        method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(8_000),
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      const j: any = await res.json();
      if (j.error || !j.result) throw new Error(j.error?.message || `HTTP ${res.status}, empty result`);
      return j.result;
    } catch (e) { err = e; await Bun.sleep(150 * (i + 1)); }
  }
  throw new Error(`${net.name} ${method}: ${err}`);
}

// ---- Merkle Patricia trie root, as Ethereum computes storageHash
type Item = { key: number[]; value: Hex };
const nibbles = (h: Hex) => [...h.slice(2)].map((c) => parseInt(c, 16));
function pathOf(n: number[], leaf: boolean): Hex {
  const flag = (leaf ? 2 : 0) + (n.length % 2);
  const all = n.length % 2 ? [flag, ...n] : [flag, 0, ...n];
  return `0x${all.map((x) => x.toString(16)).join("")}`;
}
function node(items: Item[], depth: number): any {
  const first = items[0]!;
  if (items.length === 1) return [pathOf(first.key.slice(depth), true), first.value];
  let end = depth;
  while (items.every((i) => i.key[end] === first.key[end])) end++;
  if (end > depth) return [pathOf(first.key.slice(depth, end), false), ref(node(items, end))];
  const branch: any[] = Array.from({ length: 16 }, (_, n) => {
    const sub = items.filter((i) => i.key[depth] === n);
    return sub.length ? ref(node(sub, depth + 1)) : "0x";
  });
  return [...branch, "0x"];
}
const ref = (n: any) => { const r = toRlp(n); return hexToBytes(r).length < 32 ? n : keccak256(r); };
function storageRoot(slots: Map<Hex, bigint>): Hex {
  const items = [...slots].map(([slot, v]) => ({ key: nibbles(keccak256(slot)), value: toRlp(toHex(v)) }));
  return keccak256(toRlp(node(items, 0)));
}
const word = (n: bigint) => toHex(n, { size: 32 });
const mapSlot = (key: Hex, slot: bigint) => keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [key, slot]));

// ---- counting
async function testnetTxs(): Promise<string[]> {
  const hashes: string[] = [];
  let next: any = {};
  while (next) {
    const r = await fetch(`https://explorer.testnet.arc.io/api/v2/addresses/${CONTRACT}/logs?${new URLSearchParams(next)}`, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`Testnet explorer: HTTP ${r.status}`);
    const j: any = await r.json();
    hashes.push(...j.items.map((i: any) => i.transaction_hash));
    next = j.next_page_params;
  }
  return hashes;
}

async function stats(net: Net, txs: string[]) {
  const receipts = await Promise.all([...new Set(txs.map((t) => t.toLowerCase()))].map((t) => call(net, "eth_getTransactionReceipt", [t])));
  const paid = receipts.flatMap((r: any) => r.logs
    .filter((l: any) => l.address.toLowerCase() === CONTRACT.toLowerCase() && l.topics[0] === INVOICE_PAID_TOPIC)
    .map((l: any) => ({ ...(decodeEventLog({ abi: [INVOICE_PAID], data: l.data, topics: l.topics }) as any).args, tx: r.transactionHash, block: Number(r.blockNumber) })))
    .sort((a: any, b: any) => a.block - b.block);

  const slots = new Map<Hex, bigint>([[word(2n), 1n]]); // _lock
  const add = (s: Hex, v: bigint) => slots.set(s, (slots.get(s) || 0n) + v);
  for (const p of paid) { add(mapSlot(p.invoiceId, 0n), p.amount); add(mapSlot(p.invoiceId, 1n), 1n); }
  const expected = storageRoot(slots);
  const live = (await call(net, "eth_getProof", [CONTRACT, [], "latest"])).storageHash;
  if (expected !== live) throw new Error(`${net.name}: the ${paid.length} known payments do not account for all contract storage (rebuilt ${expected}, live ${live}). A payment is missing.`);

  const uniq = (k: string) => [...new Set(paid.map((p: any) => p[k]))];
  return {
    network: net.name, complete: true, storageRoot: live, payments: paid.length, invoicesPaid: uniq("invoiceId").length,
    usdc: formatUnits(paid.reduce((s: bigint, p: any) => s + p.amount, 0n), 18), payers: uniq("payer"), payees: uniq("payee"),
    transactions: paid.map((p: any) => ({ usdc: formatUnits(p.amount, 18), payer: p.payer, payee: p.payee, link: `${net.explorer}/tx/${p.tx}` })),
  };
}

const extra = process.argv.filter((a) => /^0x[0-9a-f]{64}$/i.test(a));
const out = await Promise.all([
  stats(NETWORKS["arc-mainnet"], [...MAINNET_TXS, ...extra]),
  testnetTxs().then((t) => stats(NETWORKS["arc-testnet"], t)),
]);
if (process.argv.includes("--json")) console.log(JSON.stringify(out, null, 2));
else for (const s of out) {
  console.log(`\n${s.network}: ${s.payments} payments, ${s.invoicesPaid} invoices, ${s.usdc} USDC, ${s.payers.length} payers, ${s.payees.length} payees`);
  console.log(`  complete: rebuilt storage root matches live ${s.storageRoot}`);
  for (const t of s.transactions) console.log(`  ${t.usdc} USDC  ${t.payer} -> ${t.payee}  ${t.link}`);
}
