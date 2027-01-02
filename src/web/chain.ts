// API client, session, and EIP-1193 wallet handling for every settlement network.
import { encodeFunctionData, parseAbi, parseSignature, parseUnits, formatUnits, getAddress, type Hex } from "viem";
import { quoteExactOutput, swapPayment, withMargin, type SwapNet } from "./uniswap";

export interface Storage { sui: "testnet" | "mainnet"; aggregator: string; suiscan: string; publication: string; epochs: number }
export interface Token { address: string; decimals: number; name: string; version: string; permit?: false }
export interface Net { id: string; native: { name: string; symbol: string; decimals: number }; token?: Token; agents?: { feeBps: number }; swap?: Omit<SwapNet, "token"> & { symbol: string; decimals: number }; faucet?: string; name: string; chainId: number; rpc: string; explorer: string; contract: string; testnet: boolean; storage: Storage }
export interface Config { networks: Record<string, Net>; defaultNetwork: string; aggregator: string; suiscan: string; publication: string; signer: string; epochs: number }
/** The network an invoice settles on (records made before mainnet support are testnet). */
export const netFor = (c: Config, id?: string): Net => c.networks[id || "arc-testnet"] || c.networks["arc-testnet"];
let _config: Config | null = null;

// ---------------------------------------------------------------- API
export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  const s = session();
  if (s) headers.authorization = `Bearer ${s.token}`;
  const res = await fetch(path, { method: opts.method || "GET", headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data: any = await res.json().catch(() => ({}));
  if (res.status === 401 && s) { clearSession(); }
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status });
  return data as T;
}
export async function config(): Promise<Config> {
  if (!_config) _config = await api<Config>("/api/config");
  return _config;
}

// ---------------------------------------------------------------- session
export interface Session { token: string; address: string; expires: number }
export function session(): Session | null {
  try {
    const s = JSON.parse(localStorage.getItem("vellum.session") || "null");
    if (s && s.expires > Date.now()) return s;
  } catch {}
  return null;
}
export function clearSession() { localStorage.removeItem("vellum.session"); }

// ---------------------------------------------------------------- wallets (EIP-6963 + fallback)
interface Detail { info: { uuid: string; name: string; icon: string; rdns: string }; provider: any }
const discovered = new Map<string, Detail>();
window.addEventListener("eip6963:announceProvider", (e: any) => { discovered.set(e.detail.info.uuid, e.detail); });
window.dispatchEvent(new Event("eip6963:requestProvider"));

export function wallets(): Detail[] {
  const list = [...discovered.values()];
  const eth = (window as any).ethereum;
  if (!list.length && eth) list.push({ info: { uuid: "injected", name: eth.isMetaMask ? "MetaMask" : "Browser wallet", icon: "", rdns: "injected" }, provider: eth });
  return list;
}

let active: any = null;
let activeAddress: string | null = null;
export const connected = () => activeAddress;

export async function connectWith(d: Detail): Promise<string> {
  const accounts: string[] = await d.provider.request({ method: "eth_requestAccounts" });
  if (!accounts?.length) throw new Error("No account was shared by the wallet");
  active = d.provider;
  activeAddress = getAddress(accounts[0]);
  localStorage.setItem("vellum.wallet", d.info.rdns);
  d.provider.on?.("accountsChanged", (a: string[]) => { activeAddress = a?.[0] ? getAddress(a[0]) : null; window.dispatchEvent(new Event("vellum:account")); });
  return activeAddress;
}

/** Pick a wallet: uses the remembered/only one, otherwise resolves via the chooser callback. */
export async function connect(choose: (list: Detail[]) => Promise<Detail | null>): Promise<string> {
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  await new Promise((r) => setTimeout(r, 120));
  const list = wallets();
  if (!list.length) throw Object.assign(new Error("No wallet found. Install MetaMask, Rabby or another EVM wallet to continue."), { code: "NO_WALLET" });
  const remembered = localStorage.getItem("vellum.wallet");
  let pick = list.length === 1 ? list[0] : list.find((w) => w.info.rdns === remembered) || null;
  if (!pick) pick = await choose(list);
  if (!pick) throw Object.assign(new Error("Cancelled"), { code: "CANCELLED" });
  return connectWith(pick);
}

export async function signIn(choose: (list: Detail[]) => Promise<Detail | null>): Promise<Session> {
  const address = activeAddress || (await connect(choose));
  const { message } = await api<{ message: string }>("/api/auth/nonce", { method: "POST", body: { address } });
  const hex = "0x" + [...new TextEncoder().encode(message)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const signature = await active.request({ method: "personal_sign", params: [hex, address] });
  const s = await api<Session>("/api/auth/verify", { method: "POST", body: { address, message, signature } });
  localStorage.setItem("vellum.session", JSON.stringify(s));
  return s;
}

export async function ensureNetwork(c: Net) {
  const hexId = "0x" + c.chainId.toString(16);
  const current = await active.request({ method: "eth_chainId" });
  if (parseInt(current, 16) === c.chainId) return;
  try {
    await active.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hexId }] });
  } catch (e: any) {
    if (e?.code === 4902 || /unrecognized|not added|unknown chain/i.test(e?.message || "")) {
      await active.request({
        method: "wallet_addEthereumChain",
        params: [{ chainId: hexId, chainName: c.name, nativeCurrency: c.native || { name: "USDC", symbol: "USDC", decimals: 18 }, rpcUrls: [c.rpc], blockExplorerUrls: [c.explorer] }],
      });
    } else throw e;
  }
}

async function rpc(c: Net, method: string, params: unknown[]) {
  const res = await fetch(c.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await res.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}

export async function usdcBalance(c: Net, addr: string): Promise<string> {
  if (c.token) {
    const data = encodeFunctionData({ abi: TOKEN_ABI, functionName: "balanceOf", args: [getAddress(addr)] });
    return formatUnits(BigInt(await rpc(c, "eth_call", [{ to: c.token.address, data }, "latest"])), c.token.decimals);
  }
  return formatUnits(BigInt(await rpc(c, "eth_getBalance", [addr, "latest"])), 18);
}

/** False when fees are paid in another coin (AVAX, for example) and this wallet has none. */
export async function canPayFees(c: Net, addr: string): Promise<boolean> {
  return !c.token || BigInt(await rpc(c, "eth_getBalance", [addr, "latest"])) > 0n;
}

const TOKEN_ABI = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function nonces(address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
]);
const TOKEN_PAY_ABI = parseAbi([
  "function pay(bytes32 invoiceId, address payee, uint256 amount, string walrusBlobId)",
  "function payWithPermit(bytes32 invoiceId, address payee, uint256 amount, string walrusBlobId, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
]);
const PAY_ABI = [{ type: "function", name: "pay", stateMutability: "payable", inputs: [{ name: "invoiceId", type: "bytes32" }, { name: "payee", type: "address" }, { name: "walrusBlobId", type: "string" }], outputs: [] }] as const;

type Bill = { invoiceId: Hex; payee: string; blobId: string; amount: string };

/**
 * USDC as a token: the payer signs a permit for exactly this amount, then sends one transaction.
 * Wallets that can't sign a permit (smart accounts, some hardware wallets) approve first instead.
 */
async function payWithToken(c: Net, t: Token, inv: Bill): Promise<Hex> {
  const from = getAddress(activeAddress!), contract = getAddress(c.contract), payee = getAddress(inv.payee);
  const amount = parseUnits(inv.amount, t.decimals);
  const read = async (functionName: "allowance" | "nonces", args: any) =>
    BigInt(await rpc(c, "eth_call", [{ to: t.address, data: encodeFunctionData({ abi: TOKEN_ABI, functionName, args }) }, "latest"]));
  const send = (to: string, data: Hex): Promise<Hex> => active.request({ method: "eth_sendTransaction", params: [{ from, to, data }] });
  const pay = () => send(contract, encodeFunctionData({ abi: TOKEN_PAY_ABI, functionName: "pay", args: [inv.invoiceId, payee, amount, inv.blobId] }));

  if ((await read("allowance", [from, contract])) >= amount) return pay();
  const approveAndPay = async () => {
    await waitForReceipt(c, await send(t.address, encodeFunctionData({ abi: TOKEN_ABI, functionName: "approve", args: [contract, amount] })));
    return pay();
  };
  if (t.permit === false) return approveAndPay();
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 30 * 60);
  const typed = {
    domain: { name: t.name, version: t.version, chainId: c.chainId, verifyingContract: getAddress(t.address) },
    primaryType: "Permit",
    types: {
      EIP712Domain: [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" }],
      Permit: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }, { name: "value", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }],
    },
    message: { owner: from, spender: contract, value: amount.toString(), nonce: (await read("nonces", [from])).toString(), deadline: deadline.toString() },
  };
  let sig: Hex | null = null;
  try {
    sig = await active.request({ method: "eth_signTypedData_v4", params: [from, JSON.stringify(typed)] });
  } catch (e: any) {
    if (e?.code === 4001) throw e; // the payer said no
  }
  if (sig && sig.length === 132) {
    const { r, s, yParity } = parseSignature(sig);
    return send(contract, encodeFunctionData({ abi: TOKEN_PAY_ABI, functionName: "payWithPermit", args: [inv.invoiceId, payee, amount, inv.blobId, deadline, 27 + yParity, r, s] }));
  }
  return approveAndPay();
}

export async function payInvoice(c: Net, inv: Bill): Promise<Hex> {
  await ensureNetwork(c);
  if (c.token) return payWithToken(c, c.token, inv);
  const data = encodeFunctionData({ abi: PAY_ABI, functionName: "pay", args: [inv.invoiceId, getAddress(inv.payee), inv.blobId] });
  const value = parseUnits(inv.amount, 18);
  const gasPrice = BigInt(await rpc(c, "eth_gasPrice", []));
  const floor = 25_000_000_000n; // Arc drops txs under the 20 gwei base fee floor
  const maxFee = gasPrice * 2n > floor ? gasPrice * 2n : floor;
  let gas: bigint;
  try {
    gas = (BigInt(await rpc(c, "eth_estimateGas", [{ from: activeAddress, to: c.contract, data, value: "0x" + value.toString(16) }])) * 13n) / 10n;
  } catch { gas = 160_000n; }
  const send = () => active.request({
    method: "eth_sendTransaction",
    params: [{ from: activeAddress!.toLowerCase(), to: c.contract.toLowerCase(), data, value: "0x" + value.toString(16), gas: "0x" + gas.toString(16), maxFeePerGas: "0x" + maxFee.toString(16), maxPriorityFeePerGas: "0x" + (1_000_000_000n).toString(16) }],
  });
  try {
    return await send();
  } catch (e: any) {
    // Wallets with per-network permissions (MetaMask) reject with 4100 when the site was
    // connected before Arc was added. Re-request the account on Arc, then retry once.
    if (e?.code !== 4100 && !/not been authorized/i.test(e?.message || "")) throw e;
    // Stale per-network permission: drop this site's grant and connect again, which
    // makes the wallet issue a fresh permission that includes Arc.
    try { await active.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] }); } catch {}
    const accounts: string[] = await active.request({ method: "eth_requestAccounts" });
    if (accounts?.[0]) activeAddress = getAddress(accounts[0]);
    return send();
  }
}

/** The price of paying `amount` USDC in ETH through Uniswap, and the most it can cost after price moves. */
export async function quoteSwap(c: Net, amount: string) {
  const quote = await quoteExactOutput((m, p) => rpc(c, m, p), { ...c.swap!, token: c.token!.address }, parseUnits(amount, c.token!.decimals));
  const max = withMargin(quote.amountIn);
  return { quote, max, cost: formatUnits(quote.amountIn, c.swap!.decimals), maxCost: formatUnits(max, c.swap!.decimals) };
}

/** Pay in ETH: Uniswap delivers exact USDC to the payee and the unused ETH returns, in one transaction. */
export async function payWithSwap(c: Net, inv: Bill): Promise<Hex> {
  await ensureNetwork(c);
  const from = getAddress(activeAddress!);
  const { quote, max, maxCost } = await quoteSwap(c, inv.amount);
  const balance = BigInt(await rpc(c, "eth_getBalance", [from, "latest"]));
  if (balance <= max) throw new Error(`This wallet needs about ${Number(Number(maxCost).toPrecision(3))} ${c.swap!.symbol} plus the network fee on ${c.name}`);
  const tx = swapPayment({ contract: c.contract, invoiceId: inv.invoiceId, payee: inv.payee, blobId: inv.blobId, amount: parseUnits(inv.amount, c.token!.decimals), quote, max, deadline: BigInt(Math.floor(Date.now() / 1000) + 20 * 60) });
  return active.request({ method: "eth_sendTransaction", params: [{ from, to: tx.to, data: tx.data, value: "0x" + tx.value.toString(16) }] });
}

export async function waitForReceipt(c: Net, hash: string, timeoutMs = 90_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const r = await rpc(c, "eth_getTransactionReceipt", [hash]).catch(() => null);
    if (r) {
      if (r.status !== "0x1") throw new Error("The payment transaction reverted on " + c.name);
      return r;
    }
    await new Promise((res) => setTimeout(res, 900));
  }
  throw new Error("Timed out waiting for " + c.name + " to confirm the payment");
}
