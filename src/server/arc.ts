// Chain reads for every settlement network: payment detection and verification for Vellum invoices.
import { decodeEventLog, keccak256, toHex, parseAbiItem, formatUnits, getAddress, type Hex } from "viem";

export type NetworkId = "arc-testnet" | "arc-mainnet" | "avalanche-fuji" | "unichain-sepolia" | "goat-testnet3";
/** USDC as an ERC-20 token. Absent on Arc, where USDC is the native currency (18 decimals). */
/** `permit: false` marks a token without EIP-2612, where people approve first. */
export interface Token { address: string; decimals: number; name: string; version: string; permit?: false }
/** Networks where AI agents can pay over x402, and the fee (in hundredths of a percent) taken from those payments only. */
export interface Agents { feeBps: number }
/** Uniswap v4 pools that can turn the payer's ETH into the exact USDC owed. */
export interface Swap { input: string; symbol: string; decimals: number; quoter: string; pools: { fee: number; tickSpacing: number }[] }
export interface Net { id: NetworkId; name: string; chainId: number; rpc: string[]; explorer: string; testnet: boolean; native: { name: string; symbol: string; decimals: number }; token?: Token; swap?: Swap; agents?: Agents; faucet?: string; logRange: bigint }

const USDC_NATIVE = { name: "USDC", symbol: "USDC", decimals: 18 };

export const NETWORKS: Record<NetworkId, Net> = {
  "arc-testnet": {
    id: "arc-testnet", name: "Arc Testnet", chainId: 5042002, testnet: true, native: USDC_NATIVE, logRange: 9999n,
    rpc: ["https://rpc.testnet.arc.io", "https://rpc.drpc.testnet.arc.io", "https://rpc.blockdaemon.testnet.arc.io"],
    explorer: "https://explorer.testnet.arc.io",
  },
  "arc-mainnet": {
    id: "arc-mainnet", name: "Arc Mainnet", chainId: 5042, testnet: false, native: USDC_NATIVE, logRange: 9999n,
    rpc: ["https://rpc.mainnet.arc.io", "https://rpc.drpc.mainnet.arc.io", "https://rpc.blockdaemon.mainnet.arc.io", "https://rpc.quicknode.mainnet.arc.io"],
    explorer: "https://explorer.arc.io",
  },
  "avalanche-fuji": {
    id: "avalanche-fuji", name: "Avalanche Fuji", chainId: 43113, testnet: true,
    native: { name: "Avalanche", symbol: "AVAX", decimals: 18 }, logRange: 2000n,
    token: { address: "0x5425890298aed601595a70AB815c96711a31Bc65", decimals: 6, name: "USD Coin", version: "2" },
    rpc: ["https://api.avax-test.network/ext/bc/C/rpc", "https://avalanche-fuji-c-chain-rpc.publicnode.com"],
    explorer: "https://build.avax.network/explorer/fuji/c-chain",
  },
  "unichain-sepolia": {
    id: "unichain-sepolia", name: "Unichain Sepolia", chainId: 1301, testnet: true,
    native: { name: "Ether", symbol: "ETH", decimals: 18 }, logRange: 2000n,
    token: { address: "0x31d0220469e10c4E71834a79b1f276d740d3768F", decimals: 6, name: "USDC", version: "2" },
    swap: {
      input: "0x0000000000000000000000000000000000000000", symbol: "ETH", decimals: 18,
      quoter: "0x56DCD40A3F2d466F48e7F48bDBE5Cc9B92Ae4472",
      pools: [{ fee: 100, tickSpacing: 1 }, { fee: 500, tickSpacing: 10 }, { fee: 3000, tickSpacing: 60 }, { fee: 10000, tickSpacing: 200 }],
    },
    faucet: "https://developers.uniswap.org/docs/unichain/tools/faucets",
    rpc: ["https://sepolia.unichain.org", "https://unichain-sepolia-rpc.publicnode.com"],
    explorer: "https://sepolia.uniscan.xyz",
  },
  "goat-testnet3": {
    id: "goat-testnet3", name: "GOAT Testnet3", chainId: 48816, testnet: true,
    native: { name: "Bitcoin", symbol: "BTC", decimals: 18 }, logRange: 1000n,
    token: { address: "0x29D1Ee93e9ecf6E50F309f498e40a6b42D352Fa1", decimals: 6, name: "USD Coin", version: "1", permit: false },
    agents: { feeBps: 50 },
    faucet: "https://bridge.testnet3.goat.network/faucet",
    rpc: ["https://rpc.testnet3.goat.network", "https://rpc.ankr.com/goat_testnet"],
    explorer: "https://explorer.testnet3.goat.network",
  },
};
export const netOf = (id?: string): Net => NETWORKS[(id as NetworkId)] || NETWORKS["arc-testnet"];

export const INVOICE_PAID = parseAbiItem(
  "event InvoicePaid(bytes32 indexed invoiceId, address indexed payer, address indexed payee, uint256 amount, string walrusBlobId)",
);
/** VellumSettlementToken also names the token it settled in. */
export const INVOICE_PAID_TOKEN = parseAbiItem(
  "event InvoicePaid(bytes32 indexed invoiceId, address indexed payer, address indexed payee, uint256 amount, string walrusBlobId, address token)",
);
/** Logged next to InvoicePaid when an agent payment carried a fee. */
export const AGENT_FEE_PAID = parseAbiItem("event AgentFeePaid(bytes32 indexed invoiceId, address indexed payer, address indexed recipient, uint256 fee)");
const AGENT_FEE_TOPIC = keccak256(toHex("AgentFeePaid(bytes32,address,address,uint256)"));
export const paidEvent = (net: Net) => (net.token ? "InvoicePaid(bytes32,address,address,uint256,string,address)" : "InvoicePaid(bytes32,address,address,uint256,string)");
export const payMethod = (net: Net) => (net.agents ? "VellumSettlementAgent.pay(bytes32,address,uint256,string)" : net.swap ? "VellumSettlementUniswap.pay(bytes32,address,uint256,string)" : net.token ? "VellumSettlementToken.pay(bytes32,address,uint256,string)" : "VellumSettlement.pay(bytes32,address,string)");
export const paidTopic = (net: Net) => keccak256(toHex(paidEvent(net)));

export function invoiceIdOf(code: string): Hex {
  return keccak256(toHex(code));
}

const rpcIdx: Record<string, number> = {};
export async function rpc<T = any>(net: Net, method: string, params: unknown[]): Promise<T> {
  let lastErr: unknown;
  const start = rpcIdx[net.id] || 0;
  for (let i = 0; i < net.rpc.length; i++) {
    const url = net.rpc[(start + i) % net.rpc.length];
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      const j: any = await res.json();
      if (j.error) throw new Error(`${method}: ${j.error.message}`);
      return j.result as T;
    } catch (e) {
      lastErr = e;
      rpcIdx[net.id] = (start + i + 1) % net.rpc.length;
    }
  }
  throw lastErr;
}

export async function blockNumber(net: Net): Promise<bigint> {
  return BigInt(await rpc<string>(net, "eth_blockNumber", []));
}

export interface Payment {
  txHash: string;
  blockNumber: number;
  payer: string;
  payee: string;
  amount: string; // decimal USDC string
  amountWei: string; // always 18 decimals, whatever the chain uses, so totals compare across networks
  amountUnits?: string; // on token networks: the amount exactly as the event has it
  token?: string;
  agentFee?: string; // agent payments: decimal USDC taken from what the payee received
  walrusBlobId: string;
  timestamp?: number;
}

function toPayment(net: Net, log: any): Payment | null {
  try {
    const d: any = decodeEventLog({ abi: [net.token ? INVOICE_PAID_TOKEN : INVOICE_PAID], data: log.data, topics: log.topics });
    if (net.token && d.args.token.toLowerCase() !== net.token.address.toLowerCase()) return null;
    const amount: bigint = d.args.amount;
    const wei = net.token ? amount * 10n ** BigInt(18 - net.token.decimals) : amount;
    return {
      txHash: log.transactionHash,
      blockNumber: Number(BigInt(log.blockNumber)),
      payer: getAddress(d.args.payer),
      payee: getAddress(d.args.payee),
      amountWei: wei.toString(),
      amount: formatUnits(wei, 18),
      walrusBlobId: d.args.walrusBlobId,
      ...(net.token ? { amountUnits: amount.toString(), token: getAddress(d.args.token) } : {}),
    };
  } catch {
    return null;
  }
}

/** Payments to `payee` for `invoiceId` contained in a specific transaction. */
export async function paymentsInTx(net: Net, contract: string, txHash: string, invoiceId: Hex, payee: string): Promise<Payment[]> {
  const receipt: any = await rpc(net, "eth_getTransactionReceipt", [txHash]);
  if (!receipt) return [];
  if (receipt.status !== "0x1") throw new Error("Transaction reverted on " + net.name);
  const out: Payment[] = [];
  for (const log of receipt.logs || []) {
    if (log.address.toLowerCase() !== contract.toLowerCase()) continue;
    if (log.topics?.[0]?.toLowerCase() !== paidTopic(net)) continue;
    const p = toPayment(net, log);
    if (p && log.topics[1].toLowerCase() === invoiceId.toLowerCase() && p.payee.toLowerCase() === payee.toLowerCase()) out.push(p);
  }
  // One agent payment per transaction is what the contract call makes; anything else is left unlabelled.
  if (net.agents && out.length === 1) {
    const fees = (receipt.logs || []).filter((l: any) => l.address.toLowerCase() === contract.toLowerCase() && l.topics?.[0]?.toLowerCase() === AGENT_FEE_TOPIC && l.topics[1].toLowerCase() === invoiceId.toLowerCase());
    if (fees.length === 1) out[0].agentFee = formatUnits(BigInt(fees[0].data), net.token!.decimals);
  }
  return out;
}

/** Scan logs in ranges (each network caps how many blocks one getLogs may cover). Returns payments and the last scanned block. */
export async function scanPayments(net: Net, contract: string, invoiceId: Hex, payee: string, from: bigint, maxChunks = 8) {
  const latest = await blockNumber(net);
  const payeeTopic = ("0x" + payee.toLowerCase().replace(/^0x/, "").padStart(64, "0")) as Hex;
  const payments: Payment[] = [];
  let cursor = from;
  let chunks = 0;
  while (cursor <= latest && chunks < maxChunks) {
    const to = cursor + net.logRange - 1n > latest ? latest : cursor + net.logRange - 1n;
    const logs: any[] = await rpc(net, "eth_getLogs", [
      { address: contract, fromBlock: toHex(cursor), toBlock: toHex(to), topics: [paidTopic(net), invoiceId, null, payeeTopic] },
    ]);
    for (const l of logs) {
      const p = toPayment(net, l);
      if (p) payments.push(p);
    }
    cursor = to + 1n;
    chunks++;
  }
  return { payments, scannedTo: cursor - 1n, caughtUp: cursor > latest };
}

export async function blockTimestamp(net: Net, n: number): Promise<number> {
  const b: any = await rpc(net, "eth_getBlockByNumber", [toHex(n), false]);
  return Number(BigInt(b.timestamp));
}
