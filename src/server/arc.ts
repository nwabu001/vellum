// Arc reads (testnet and mainnet): settlement verification for Vellum invoices.
import { decodeEventLog, keccak256, toHex, parseAbiItem, formatUnits, getAddress, type Hex } from "viem";

export type NetworkId = "arc-testnet" | "arc-mainnet";
export interface Net { id: NetworkId; name: string; chainId: number; rpc: string[]; explorer: string; testnet: boolean }

export const NETWORKS: Record<NetworkId, Net> = {
  "arc-testnet": {
    id: "arc-testnet", name: "Arc Testnet", chainId: 5042002, testnet: true,
    rpc: ["https://rpc.testnet.arc.io", "https://rpc.drpc.testnet.arc.io", "https://rpc.blockdaemon.testnet.arc.io"],
    explorer: "https://explorer.testnet.arc.io",
  },
  "arc-mainnet": {
    id: "arc-mainnet", name: "Arc Mainnet", chainId: 5042, testnet: false,
    rpc: ["https://rpc.mainnet.arc.io", "https://rpc.drpc.mainnet.arc.io", "https://rpc.blockdaemon.mainnet.arc.io", "https://rpc.quicknode.mainnet.arc.io"],
    explorer: "https://explorer.arc.io",
  },
};
export const netOf = (id?: string): Net => NETWORKS[(id as NetworkId)] || NETWORKS["arc-testnet"];
const MAX_LOG_RANGE = 9999n;

export const INVOICE_PAID = parseAbiItem(
  "event InvoicePaid(bytes32 indexed invoiceId, address indexed payer, address indexed payee, uint256 amount, string walrusBlobId)",
);
export const INVOICE_PAID_TOPIC = keccak256(toHex("InvoicePaid(bytes32,address,address,uint256,string)"));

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
  amountWei: string; // 18-dec native
  walrusBlobId: string;
  timestamp?: number;
}

function toPayment(log: any): Payment | null {
  try {
    const d: any = decodeEventLog({ abi: [INVOICE_PAID], data: log.data, topics: log.topics });
    return {
      txHash: log.transactionHash,
      blockNumber: Number(BigInt(log.blockNumber)),
      payer: getAddress(d.args.payer),
      payee: getAddress(d.args.payee),
      amountWei: d.args.amount.toString(),
      amount: formatUnits(d.args.amount, 18),
      walrusBlobId: d.args.walrusBlobId,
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
    if (log.topics?.[0]?.toLowerCase() !== INVOICE_PAID_TOPIC.toLowerCase()) continue;
    const p = toPayment(log);
    if (p && log.topics[1].toLowerCase() === invoiceId.toLowerCase() && p.payee.toLowerCase() === payee.toLowerCase()) out.push(p);
  }
  return out;
}

/** Scan logs in ranges (Arc caps getLogs at 10k blocks). Returns payments and the last scanned block. */
export async function scanPayments(net: Net, contract: string, invoiceId: Hex, payee: string, from: bigint, maxChunks = 8) {
  const latest = await blockNumber(net);
  const payeeTopic = ("0x" + payee.toLowerCase().replace(/^0x/, "").padStart(64, "0")) as Hex;
  const payments: Payment[] = [];
  let cursor = from;
  let chunks = 0;
  while (cursor <= latest && chunks < maxChunks) {
    const to = cursor + MAX_LOG_RANGE - 1n > latest ? latest : cursor + MAX_LOG_RANGE - 1n;
    const logs: any[] = await rpc(net, "eth_getLogs", [
      { address: contract, fromBlock: toHex(cursor), toBlock: toHex(to), topics: [INVOICE_PAID_TOPIC, invoiceId, null, payeeTopic] },
    ]);
    for (const l of logs) {
      const p = toPayment(l);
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
