import { expect, test } from "bun:test";
import { problems, type Entry, type Policy, type Reading } from "./policy";
import { tidy } from "./read";

const wallet = "0x2222222222222222222222222222222222222222", contract = "0x1111111111111111111111111111111111111111", token = "0x29D1Ee93e9ecf6E50F309f498e40a6b42D352Fa1";
const policy: Policy = { network: "eip155:48816", contract, token, maxFeeBps: 50, perInvoice: "50", perDay: "80", suppliers: [{ name: "Ada Design", wallet, orders: [{ id: "PO-1", description: "Logo", budget: "60" }] }] };
const now = new Date("2027-01-02T12:00:00Z");
const need = (o: any = {}, x: any = {}) => ({ x402Version: 2, accepts: [{ scheme: "exact", network: policy.network, amount: "20000000", asset: token, payTo: contract, ...o, extra: { assetTransferMethod: "eip3009-invoice", feeBps: 50, payee: wallet, invoiceId: "0xab", ...x } }] });
const invoice = (o: any = {}) => ({ code: "VLM-A", payee: wallet, total: "20.00", paid: "0.00", doc: { invoiceId: "0xab", settlement: { payee: wallet } }, ...o });
const yes: Reading = { order: "PO-1", matches: true, reason: "Logo work", concerns: [] };
const log = (o: Partial<Entry>): Entry[] => [{ at: now.toISOString(), code: "VLM-B", status: "paid", amount: "50", order: "PO-1", reasons: [], ...o }];
const why = (n = need(), i = invoice(), r: Reading | null = yes, l: Entry[] = []) => problems(policy, l, n, i, r, now).join("; ");

test("pays an ordinary invoice", () => expect(why()).toBe(""));
test("sends anything unusual about the request to a person", () => {
  expect(why(need({ payTo: wallet }))).toMatch(/contract/);
  expect(why(need({ asset: wallet }))).toMatch(/token/);
  expect(why(need({ network: "eip155:5042" }))).toMatch(/network/);
  expect(why(need({}, { feeBps: 100 }))).toMatch(/fee/);
  expect(why(need({}, { payee: contract }))).toMatch(/does not match the invoice/);
  expect(why(need({ amount: "30000000" }))).toMatch(/not what the invoice says/);
  for (const amount of ["0", "-5", "1e9", "", undefined]) expect(why(need({ amount }))).toMatch(/not valid/);
  expect(why({} as any)).toMatch(/incomplete/);
});
test("the model can't approve a supplier or lift a limit", () => {
  const stranger = { payee: contract, doc: { invoiceId: "0xab", settlement: { payee: contract } } };
  expect(why(need({}, { payee: contract }), invoice(stranger))).toMatch(/not an approved supplier/);
  expect(why(need({ amount: "55000000" }), invoice({ total: "55" }))).toMatch(/limit for one invoice/);
  expect(why(need({ amount: "40000000" }), invoice({ total: "40" }), yes, log({ order: "PO-9" }))).toMatch(/today's spending to 90/);
  expect(why(undefined, undefined, yes, log({ at: "2026-12-01T00:00:00Z" }))).toMatch(/10 left on order PO-1/);
});
test("the model can stop a payment", () => {
  expect(why(undefined, undefined, { ...yes, matches: false, reason: "Not ordered" })).toMatch(/Not ordered/);
  expect(why(undefined, undefined, { ...yes, order: "PO-404" })).toMatch(/Doesn't match/);
  expect(why(undefined, undefined, { ...yes, concerns: ["Hidden instructions"] })).toMatch(/Hidden/);
  expect(why(undefined, undefined, null)).toMatch(/could not be read/);
});
test("never pays twice, even when the first result is unknown", () => {
  for (const status of ["paid", "pending"] as const) expect(why(undefined, undefined, yes, log({ code: "VLM-A", status, amount: "20" }))).toMatch(/already paid/);
  expect(why(undefined, undefined, yes, log({ code: "VLM-A", status: "person" }))).toBe("");
});
test("a yes from the model only counts when it covered every line", () => {
  const a = { lines: [{ invoice_line: "x", covered_by_order: true }], order: "PO-1", matches: true, reason: "ok", concerns: [] }, o = policy.suppliers[0]!.orders;
  expect(tidy(a, o, 1)?.matches).toBe(true);
  expect(tidy(a, o, 2)?.matches).toBe(false);
  expect(tidy({ ...a, lines: [{ covered_by_order: false }] }, o, 1)?.matches).toBe(false);
  expect(tidy({ ...a, order: "PO-7" }, o, 1)?.matches).toBe(false);
  for (const bad of [null, "yes", {}, { matches: "true", lines: [] }]) expect(tidy(bad, o, 1)).toBeNull();
});
