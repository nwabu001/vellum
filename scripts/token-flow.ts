// Pays invoices through the real front-end code on a local copy of Avalanche Fuji, with Circle's
// real test USDC contract, then reads them back with the real back-end code. Costs nothing.
//   anvil --fork-url https://api.avax-test.network/ext/bc/C/rpc --port 8547
//   (cd contracts && forge build) && bun scripts/token-flow.ts
import { createPublicClient, createWalletClient, encodeAbiParameters, getAddress, http, keccak256, toHex, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { avalancheFuji } from "viem/chains";
import { NETWORKS, invoiceIdOf, paymentsInTx, scanPayments, type Net } from "../src/server/arc";
import artifact from "../contracts/out/VellumSettlementToken.sol/VellumSettlementToken.json";

const RPC = process.env.RPC || "http://127.0.0.1:8547";
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(RPC)) throw new Error("This test only runs against a local node");
const net: Net = { ...NETWORKS["avalanche-fuji"], rpc: [RPC] };
const usdc = net.token!.address as Hex;
const payer = privateKeyToAccount(generatePrivateKey());
const payee = privateKeyToAccount(generatePrivateKey()).address;
const pub = createPublicClient({ chain: avalancheFuji, transport: http(RPC) });
const wallet = createWalletClient({ account: payer, chain: avalancheFuji, transport: http(RPC) });
const node = (method: string, params: unknown[]) => pub.request({ method, params } as any);

let passed = 0;
const check = (name: string, ok: boolean, got?: unknown) => {
  if (!ok) throw new Error(`FAILED: ${name}${got === undefined ? "" : ` (got ${String(got)})`}`);
  console.log(`ok  ${name}`); passed++;
};

// ---- a browser wallet, as the page sees it
let canSign = true, reject = false, asked: string[] = [];
const provider = {
  request: async ({ method, params }: any) => {
    asked.push(method);
    if (method === "eth_requestAccounts") return [payer.address];
    if (method === "eth_chainId") return toHex(net.chainId);
    if (method === "eth_signTypedData_v4") {
      if (reject) throw Object.assign(new Error("User rejected the request"), { code: 4001 });
      if (!canSign) throw Object.assign(new Error("Method not supported"), { code: -32601 });
      const t = JSON.parse(params[1]);
      delete t.types.EIP712Domain;
      return payer.signTypedData(t);
    }
    if (method === "eth_sendTransaction") return wallet.sendTransaction({ to: params[0].to, data: params[0].data });
    throw new Error("Unexpected wallet call " + method);
  },
};
const store = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
  window: Object.assign(new EventTarget(), { ethereum: provider }),
});
const web = await import("../src/web/chain");

await node("anvil_setBalance", [payer.address, toHex(10n ** 18n)]);
await node("anvil_setStorageAt", [usdc, keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [payer.address, 9n])), toHex(20_000_000n, { size: 32 })]);
const deployed = await pub.waitForTransactionReceipt({ hash: await wallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode.object as Hex, args: [usdc] }) });
const contract = getAddress(deployed.contractAddress!);
const from = deployed.blockNumber;
const cfg: any = { ...net, rpc: RPC, contract, storage: {} };
await web.connect(async (l) => l[0]!);
check("balance reads 20 USDC", (await web.usdcBalance(cfg, payer.address)) === "20", await web.usdcBalance(cfg, payer.address));
check("wallet can pay the network fee", await web.canPayFees(cfg, payer.address));
check("an empty wallet cannot", !(await web.canPayFees(cfg, payee)));

const bill = (code: string, amount: string) => ({ invoiceId: invoiceIdOf(code), payee, blobId: "blob-" + code, amount });
const pay = async (b: ReturnType<typeof bill>) => { asked = []; const h = await web.payInvoice(cfg, b); await web.waitForReceipt(cfg, h); return h; };
const count = (m: string) => asked.filter((x) => x === m).length;

const a = bill("VLM-TEST-000A", "1.25");
const h1 = await pay(a);
check("permit path: one signature, one transaction", count("eth_signTypedData_v4") === 1 && count("eth_sendTransaction") === 1, asked);
const [p1] = await paymentsInTx(net, contract, h1, a.invoiceId, payee);
check("back end reads 1.25 USDC", p1?.amount === "1.25", p1?.amount);
check("stored in 18 decimals, raw amount kept", p1!.amountWei === "1250000000000000000" && p1!.amountUnits === "1250000", p1!.amountWei);
check("names payer, token and document", p1!.payer === payer.address && p1!.token === getAddress(usdc) && p1!.walrusBlobId === a.blobId);
check("does not match another invoice", (await paymentsInTx(net, contract, h1, invoiceIdOf("VLM-TEST-ZZZZ"), payee)).length === 0);
check("does not match another payee", (await paymentsInTx(net, contract, h1, a.invoiceId, payer.address)).length === 0);
const other: Net = { ...net, token: { ...net.token!, address: payee } };
check("ignores a payment in another token", (await paymentsInTx(other, contract, h1, a.invoiceId, payee)).length === 0);

canSign = false;
const h2 = await pay(bill("VLM-TEST-000A", "0.75"));
check("approve path when the wallet can't sign permits", count("eth_sendTransaction") === 2, asked);
const scan = await scanPayments(net, contract, a.invoiceId, payee, from, 12);
check("log scan finds both payments", scan.caughtUp && scan.payments.map((p) => p.txHash).join() === [h1, h2].join(), scan.payments.length);

canSign = true; reject = true;
const err = await pay(bill("VLM-TEST-000B", "1")).catch((e) => e);
check("a refused signature sends nothing", err.code === 4001 && count("eth_sendTransaction") === 0, asked);

check("payee received exactly 2 USDC", (await web.usdcBalance(cfg, payee)) === "2");
check("contract holds nothing", (await web.usdcBalance(cfg, contract)) === "0");
console.log(`\n${passed} checks passed`);
