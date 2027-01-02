import { expect, test } from "bun:test";
import { decodeFunctionData, encodeAbiParameters, zeroAddress } from "viem";
import { poolKey, quoteExactOutput, swapPayment, withMargin, SWAP_PAY_ABI, type SwapNet } from "./uniswap";

const usdc = "0x31d0220469e10c4E71834a79b1f276d740d3768F", low = "0x1111111111111111111111111111111111111111", high = "0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF";
const pools = [{ fee: 100, tickSpacing: 1 }, { fee: 500, tickSpacing: 10 }, { fee: 3000, tickSpacing: 60 }];
const net = (input: string): SwapNet => ({ token: usdc, input, quoter: low, pools });
const reply = (n: bigint) => encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [n, 1n]);

test("a pool's tokens are ordered by address", () => {
  expect(poolKey(net(zeroAddress), pools[0]!)).toMatchObject({ currency0: zeroAddress, currency1: usdc, hooks: zeroAddress });
  expect(poolKey(net(low), pools[0]!).currency0).toBe(low);
  expect(poolKey(net(high), pools[0]!).currency1).toBe(high);
});
test("the cheapest pool wins, and pools that can't fill it are skipped", async () => {
  let i = 0;
  const q = await quoteExactOutput(async () => { const n = i++; if (n === 0) throw new Error("reverted"); return reply(n === 1 ? 70n : 60n); }, net(zeroAddress), 5n);
  expect([q.amountIn, q.key.fee]).toEqual([60n, 3000]);
  await expect(quoteExactOutput(async () => { throw new Error("x"); }, net(zeroAddress), 5n)).rejects.toThrow("no pool");
});
test("the margin rounds up", () => expect([withMargin(100n), withMargin(1n), withMargin(1000n, 0n)]).toEqual([101n, 2n, 1000n]));
test("ETH is sent as value, tokens are not", () => {
  const o = { contract: low, invoiceId: `0x${"ab".repeat(32)}` as const, payee: high, blobId: "blob", amount: 5n, max: 9n, deadline: 7n };
  const eth = swapPayment({ ...o, quote: { key: poolKey(net(zeroAddress), pools[0]!), amountIn: 8n } });
  expect(eth.value).toBe(9n);
  expect(decodeFunctionData({ abi: SWAP_PAY_ABI, data: eth.data }).args.slice(2, 4)).toEqual([5n, "blob"]);
  expect(swapPayment({ ...o, quote: { key: poolKey(net(low), pools[0]!), amountIn: 8n } }).value).toBe(0n);
});
