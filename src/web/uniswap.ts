// Take payment in a token the payer holds and deliver an exact amount of USDC, through Uniswap v4.
// Standalone on purpose: it needs only viem and a JSON-RPC function, so any app can reuse it
// together with contracts/src/VellumSettlementUniswap.sol.
import { decodeFunctionResult, encodeFunctionData, getAddress, parseAbi, zeroAddress, type Hex } from "viem";

/** `token` is the settlement token (USDC). `input` is what the payer spends: the zero address is ETH. */
export interface SwapNet { token: string; input: string; quoter: string; pools: { fee: number; tickSpacing: number }[] }
export interface PoolKey { currency0: Hex; currency1: Hex; fee: number; tickSpacing: number; hooks: Hex }
export interface Quote { key: PoolKey; amountIn: bigint }
export type Rpc = (method: string, params: unknown[]) => Promise<any>;

const QUOTER = parseAbi([
  "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }",
  "struct Exact { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }",
  "function quoteExactOutputSingle(Exact params) returns (uint256 amountIn, uint256 gasEstimate)",
]);
export const SWAP_PAY_ABI = parseAbi([
  "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }",
  "function payWithSwap(bytes32 invoiceId, address payee, uint128 amount, string walrusBlobId, PoolKey key, uint128 maxAmountIn, uint256 deadline) payable returns (uint256 amountIn)",
]);

/** Uniswap orders a pool's two tokens by address. Only pools without hooks are used. */
export function poolKey(n: SwapNet, p: { fee: number; tickSpacing: number }): PoolKey {
  const [a, b] = [getAddress(n.input), getAddress(n.token)];
  const [currency0, currency1] = a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a];
  return { currency0, currency1, ...p, hooks: zeroAddress };
}

/** What it costs to deliver exactly `amount`, from the cheapest pool that can fill all of it. */
export async function quoteExactOutput(rpc: Rpc, n: SwapNet, amount: bigint): Promise<Quote> {
  const quotes = await Promise.all(n.pools.map(async (p): Promise<Quote | null> => {
    const key = poolKey(n, p);
    const data = encodeFunctionData({ abi: QUOTER, functionName: "quoteExactOutputSingle", args: [{ poolKey: key, zeroForOne: key.currency1 === getAddress(n.token), exactAmount: amount, hookData: "0x" }] });
    try {
      const [amountIn] = decodeFunctionResult({ abi: QUOTER, functionName: "quoteExactOutputSingle", data: await rpc("eth_call", [{ to: n.quoter, data }, "latest"]) });
      return amountIn > 0n ? { key, amountIn } : null;
    } catch { return null; } // no such pool, or not enough in it
  }));
  const best = quotes.filter((q) => q !== null).sort((a, b) => (a.amountIn < b.amountIn ? -1 : 1))[0];
  if (!best) throw new Error("Uniswap has no pool that can fill this payment right now");
  return best;
}

/** The most the payer can spend: the quote plus a margin for price moves. What isn't used comes back. */
export const withMargin = (amountIn: bigint, bps = 100n) => (amountIn * (10_000n + bps) + 9_999n) / 10_000n;

/** The one transaction to send. Paying in a token (not ETH) needs an approval for `max` first. */
export function swapPayment(o: { contract: string; invoiceId: Hex; payee: string; blobId: string; amount: bigint; quote: Quote; max: bigint; deadline: bigint }) {
  const eth = o.quote.key.currency0 === zeroAddress;
  return {
    to: getAddress(o.contract),
    value: eth ? o.max : 0n,
    data: encodeFunctionData({ abi: SWAP_PAY_ABI, functionName: "payWithSwap", args: [o.invoiceId, getAddress(o.payee), o.amount, o.blobId, o.quote.key, o.max, o.deadline] }),
  };
}
