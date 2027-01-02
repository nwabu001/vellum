import { expect, test } from "bun:test";
import { privateKeyToAccount } from "viem/accounts";
import { METHOD, PaymentError, b64, checkPayment, invoiceNonce, signPayment, unb64, type Requirements } from "./x402";

// A well-known public test key. Never holds funds.
const agent = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const now = 1_800_000_000;
const want: Requirements = {
  scheme: "exact", network: "eip155:48816", amount: "10000000", asset: "0x29D1Ee93e9ecf6E50F309f498e40a6b42D352Fa1", payTo: "0x1111111111111111111111111111111111111111", maxTimeoutSeconds: 300,
  extra: { assetTransferMethod: METHOD, paymentFlow: "upfront", name: "USD Coin", version: "1", invoiceId: `0x${"ab".repeat(32)}`, payee: "0x2222222222222222222222222222222222222222", documentBlobId: "blob-é", feeBps: 50 },
};
const sign = (r = want) => signPayment(r, agent.address, (t) => agent.signTypedData(t), now);
const reason = async (header: string, w = want, at = now) => checkPayment(header, w, at).then(() => "accepted", (e) => { if (!(e instanceof PaymentError)) throw e; return e.message; });
const edit = async (f: (p: any) => void) => { const p = unb64(await sign()); f(p); return b64(p); };

test("accepts a payment signed for exactly this invoice", async () => {
  const p = await checkPayment(await sign(), want, now);
  expect(p.payer).toBe(agent.address);
  expect(p.args[3].amount).toBe(10_000_000n);
  expect([27, 28]).toContain(p.args[3].v);
});
test("refuses a payment signed for a different payee, invoice, document, amount, contract or token", async () => {
  const other = "0x3333333333333333333333333333333333333333";
  expect(await reason(await sign({ ...want, extra: { ...want.extra, payee: other } }))).toMatch(/not tied/);
  expect(await reason(await sign({ ...want, extra: { ...want.extra, invoiceId: `0x${"cd".repeat(32)}` } }))).toMatch(/not tied/);
  expect(await reason(await sign({ ...want, extra: { ...want.extra, documentBlobId: "x" } }))).toMatch(/not tied/);
  expect(await reason(await sign({ ...want, amount: "1" }))).toMatch(/amount due/);
  expect(await reason(await sign({ ...want, payTo: other }))).toMatch(/different contract/);
  expect(await reason(await sign({ ...want, asset: other }))).toMatch(/does not match the payer/);
});
test("refuses edited, late, early and overlong payments", async () => {
  expect(await reason(await edit((p) => { p.payload.authorization.from = want.extra.payee; }))).toMatch(/does not match the payer/);
  expect(await reason(await sign(), want, now + 290)).toMatch(/expired/);
  expect(await reason(await edit((p) => { p.payload.authorization.validAfter = String(now + 5); }))).toMatch(/not valid yet/);
  expect(await reason(await edit((p) => { p.payload.authorization.validBefore = String(now + 9999); }))).toMatch(/within 300/);
});
test("refuses malformed input without crashing", async () => {
  for (const h of ["", "%%%", b64(null), b64({}), b64({ x402Version: 2 }), b64({ x402Version: 1 }), "a".repeat(9000)]) expect(await reason(h)).not.toBe("accepted");
  expect(await reason(await edit((p) => { p.accepted.extra.assetTransferMethod = "eip3009"; }))).toMatch(METHOD);
  expect(await reason(await edit((p) => { p.accepted.network = "eip155:5042"; }))).toMatch(/48816/);
  expect(await reason(await edit((p) => { p.payload.signature = "0x12"; }))).toMatch(/incomplete/);
});
test("the nonce matches the contract's authorizationNonce()", () => {
  // Value printed by `cast` for the same inputs.
  expect(invoiceNonce(want.extra.invoiceId, want.extra.payee, "blob-1", `0x${"07".padStart(64, "0")}`)).toBe("0xd5f6e5e95295ecedd3b2828dea51720438282cb355136937e86d45a426285868");
});
