import { afterEach, expect, test } from "bun:test";
import { checkInput, num, readBill, toDraft } from "./reader";

const bill = (over: object = {}) => ({
  is_bill: true, client_name: "Halden & Co.", client_email: "ap@halden.example", client_address: "1 Quay\nOslo", number: "INV-7", title: "Design work", currency: "USD", due_date: "2031-05-01",
  items: [{ description: "Design", quantity: "3", unit_price: "100", amount: "300" }, { description: "Hosting", quantity: "1", unit_price: "50.50", amount: "50.50" }],
  discount_percent: "", discount_amount: "", tax_percent: "10", tax_amount: "35.05", total: "385.55", notes: "Thank you", ...over,
});
const day = "2031-04-01";

test("a clean bill fills every field with no warnings", () => {
  const r = toDraft(bill(), day);
  expect(r.warnings).toEqual([]);
  expect(r.draft).toEqual({ client: { name: "Halden & Co.", email: "ap@halden.example", address: "1 Quay, Oslo" }, number: "INV-7", title: "Design work", items: [{ description: "Design", quantity: "3", unitPrice: "100" }, { description: "Hosting", quantity: "1", unitPrice: "50.5" }], discountPct: "", taxPct: "10", dueDate: "2031-05-01", notes: "Thank you" });
});
test("prices in another currency are never carried over as USDC", () => {
  const r = toDraft(bill({ currency: "NGN" }), day);
  expect(r.draft.items.every((i) => i.unitPrice === "")).toBe(true);
  expect(r.warnings[0]).toContain("NGN");
  expect(toDraft(bill({ currency: "" }), day).draft.items[0]!.unitPrice).toBe("");
});
test("payment details in the notes are dropped", () => {
  for (const notes of ["Pay to 0x2222222222222222222222222222222222222222", "IBAN GB33BUKB20201555555555", "Bank: First, Account number 123"]) {
    const r = toDraft(bill({ notes }), day);
    expect(r.draft.notes).toBe("");
    expect(r.warnings.join()).toContain("payment details");
  }
});
test("a total that doesn't match the lines is flagged", () => expect(toDraft(bill({ total: "999" }), day).warnings.join()).toContain("don't add up"));
test("a misread line is flagged", () => expect(toDraft(bill({ items: [{ description: "x", quantity: "2", unit_price: "10", amount: "300" }], total: "22" }), day).warnings.join()).toContain("misread"));
test("a tax percentage is worked out from the amount only when it fits", () => {
  expect(toDraft(bill({ tax_percent: "" }), day).draft.taxPct).toBe("10");
  expect(toDraft(bill({ tax_percent: "", tax_amount: "", discount_amount: "70.10", total: "280.40" }), day).draft).toMatchObject({ discountPct: "20", taxPct: "" });
});
test("a rounded tax amount gives the round percentage", () => {
  expect(toDraft(bill({ items: [{ description: "Posts", quantity: "1", unit_price: "96.50", amount: "96.50" }], tax_percent: "", tax_amount: "4.83", total: "101.33" }), day)).toMatchObject({ draft: { taxPct: "5" }, warnings: [] });
});
test("past and impossible due dates are left blank", () => {
  expect(toDraft(bill({ due_date: "2031-03-01" }), day).draft.dueDate).toBe("");
  expect(toDraft(bill({ due_date: "2031-02-31" }), day).draft.dueDate).toBe("");
});
test("things that aren't bills are refused", () => {
  expect(() => toDraft(bill({ is_bill: false }))).toThrow("doesn't look like a bill");
  expect(() => toDraft(bill({ items: [] }))).toThrow("No line items");
  expect(() => toDraft(null)).toThrow();
});
test("numbers", () => {
  expect([num("1,234.50", 6), num("$20", 2), num("0.10", 2), num("-5", 2), num("abc", 2), num("1.239", 2), num("12,50", 2)]).toEqual(["1234.5", "20", "0.1", "", "", "", ""]);
});
test("only images and text of a sane size get through", () => {
  expect(() => checkInput(null)).toThrow();
  expect(() => checkInput({ images: ["https://example.com/a.jpg"] })).toThrow("JPEG");
  expect(() => checkInput({ images: ["data:image/svg+xml;base64,AAAA"] })).toThrow();
  expect(() => checkInput({ images: Array(5).fill("data:image/png;base64,AAAA") })).toThrow("Too many");
  expect(() => checkInput({ text: "a".repeat(20001) })).toThrow("too long");
  expect(checkInput({ text: " hi " })).toEqual({ images: [], text: "hi" });
});

let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => void server?.stop(true));
const serve = (chat: (b: any, n: number) => Response) => {
  let n = 0;
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (r) => r.url.endsWith("/models") ? Response.json({ data: [{ id: "stand-in" }] }) : chat(await r.json(), ++n) });
  return { READER_URL: `http://127.0.0.1:${server.port}/v1` };
};
const say = (content: string) => Response.json({ choices: [{ message: { content } }], usage: { prompt_tokens: 5, completion_tokens: 7 } });

test("asks the running model, and sends the page as an image", async () => {
  let seen: any;
  const r = await readBill(serve((b) => { seen = b; return say(`<think>hmm {</think>\`\`\`json\n${JSON.stringify(bill())}\n\`\`\``); }), { images: ["data:image/png;base64,AAAA"] });
  expect(seen.model).toBe("stand-in");
  expect(seen.messages[1].content[0].image_url.url).toBe("data:image/png;base64,AAAA");
  expect(r).toMatchObject({ model: "stand-in", printedTotal: "385.55", tokens: { prompt: 5, completion: 7 } });
});
test("falls back when the server rejects the optional settings", async () => {
  const r = await readBill(serve((b, n) => (n === 1 ? new Response("no", { status: 400 }) : b.response_format ? new Response("", { status: 500 }) : say(JSON.stringify(bill())))), { text: "bill" });
  expect(r.draft.number).toBe("INV-7");
});
test("failures give a plain message", async () => {
  await expect(readBill(serve(() => new Response("x", { status: 500 })), { text: "a" })).rejects.toThrow("having trouble");
  await expect(readBill(serve(() => say("sorry")), { text: "a" })).rejects.toThrow("couldn't use");
  await expect(readBill({ READER_URL: "http://127.0.0.1:9/v1" }, { text: "a" })).rejects.toThrow("offline");
  await expect(readBill({}, { text: "a" })).rejects.toThrow("not switched on");
});
