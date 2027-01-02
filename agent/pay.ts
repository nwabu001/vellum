// Vellum's paying agent. Reads an invoice, checks it against its owner's orders and limits, then pays
// it over x402 or leaves it for a person.
//   bun agent/pay.ts VLM-XXXX-XXXX            (add --dry to decide without paying)
// Settings: agent/policy.json. Key: "agentKey" in .secrets.json, a wallet that holds only what it may spend.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { signPayment, unb64, type PaymentRequired, type Settlement } from "../src/server/x402";
import { problems, supplierOf, type Entry, type Policy } from "./policy";
import { readInvoice, type Model } from "./read";

export interface Options { base: string; policy: Policy; log: string; model: Model; key: Hex; dry?: boolean; say?: (line: string) => void }
export type Result = { status: "paid" | "person" | "pending" | "already-paid" | "would-pay"; reasons: string[]; tx?: string };

const load = (f: string): Entry[] => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : []);
const save = (f: string, l: Entry[]) => { writeFileSync(f + ".tmp", JSON.stringify(l, null, 2)); renameSync(f + ".tmp", f); };

export async function payInvoice(code: string, o: Options): Promise<Result> {
  const say = o.say || console.log;
  const url = `${o.base.replace(/\/$/, "")}/api/x402/invoices/${code}`;
  const ask = await fetch(url);
  const body: any = await ask.json().catch(() => ({}));
  if (ask.status === 200) { say("This invoice is already paid."); return { status: "already-paid", reasons: [] }; }
  if (ask.status !== 402) return { status: "person", reasons: [body.error || `The server answered ${ask.status}`] };
  const need = unb64<PaymentRequired>(ask.headers.get("payment-required") || b64Empty), invoice = body.invoice;
  const amount = usdc(need.accepts?.[0]?.amount);
  say(`Invoice ${code} from ${invoice?.doc?.issuer?.name}: ${amount} USDC due`);
  for (const i of invoice?.doc?.items || []) say(`  - ${i.description} (${i.amount})`);

  const log = load(o.log), supplier = supplierOf(o.policy, invoice?.payee);
  say(supplier ? `Approved supplier: ${supplier.name}` : "Not an approved supplier, so there is nothing to match it to");
  const reading = supplier ? await readInvoice(o.model, supplier.orders, invoice.doc) : null;
  if (reading) say(`The model says: ${reading.matches ? `matches order ${reading.order}` : "no match"}. ${reading.reason}`);

  const reasons = problems(o.policy, log, need, invoice, reading);
  const entry = { at: new Date().toISOString(), code, amount, supplier: supplier?.name, order: reading?.order || undefined };
  if (reasons.length) {
    say("Left for a person:"); for (const r of reasons) say(`  - ${r}`);
    if (!o.dry) save(o.log, [...log, { ...entry, status: "person", reasons }]);
    return { status: "person", reasons };
  }
  if (o.dry) { say(`Would pay ${amount} USDC.`); return { status: "would-pay", reasons }; }

  // Written down before the money moves: after a crash the invoice counts as spent until someone looks.
  save(o.log, [...log, { ...entry, status: "pending", reasons: [] }]);
  const mark = (e: Partial<Entry>) => { const l = load(o.log); Object.assign(l.findLast((x) => x.code === code)!, e); save(o.log, l); };
  const account = privateKeyToAccount(o.key);
  const header = await signPayment(need.accepts[0]!, account.address, (t) => account.signTypedData(t));
  say(`All checks passed. Paying ${amount} USDC…`);
  const paid = await fetch(url, { headers: { "payment-signature": header } });
  const s = paid.headers.get("payment-response"), done = s ? unb64<Settlement>(s) : null;
  if (paid.status === 200 && done?.success) {
    mark({ status: "paid", tx: done.transaction });
    say(`Paid. Transaction ${done.transaction}`);
    return { status: "paid", reasons: [], tx: done.transaction };
  }
  const why = done?.errorMessage || `The server answered ${paid.status}`;
  // Only an answer that says nothing was sent frees the budget again.
  if (done && !done.success && !done.transaction) { mark({ status: "person", reasons: [why] }); say("Not paid: " + why); return { status: "person", reasons: [why] }; }
  mark({ reasons: [why], tx: done?.transaction || undefined });
  say("Not confirmed yet: " + why);
  return { status: "pending", reasons: [why], tx: done?.transaction };
}
const b64Empty = btoa("{}");
const usdc = (units?: string) => { const s = (/^\d+$/.test(units || "") ? units! : "0").padStart(7, "0"); return `${s.slice(0, -6)}.${s.slice(-6).replace(/0{1,4}$/, "")}`; };

if (import.meta.main) {
  const code = process.argv.find((a) => /^VLM-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(a));
  if (!code) { console.error("Usage: bun agent/pay.ts VLM-XXXX-XXXX [--dry]"); process.exit(2); }
  const here = (f: string) => new URL(f, import.meta.url);
  const key = (await Bun.file(here("../.secrets.json")).json()).agentKey as Hex | undefined;
  if (!key) throw new Error('Add "agentKey" to .secrets.json first');
  const r = await payInvoice(code, {
    base: process.env.BASE || "https://getvellum.pages.dev", key, dry: process.argv.includes("--dry"),
    policy: await Bun.file(process.env.POLICY || here("policy.json")).json(), log: process.env.LOG || "agent/log.json",
    model: { url: process.env.AGENT_AI_URL || "http://127.0.0.1:8799/v1", model: process.env.AGENT_AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast", key: process.env.AGENT_AI_KEY },
  });
  process.exit(r.status === "paid" || r.status === "already-paid" || r.status === "would-pay" ? 0 : 1);
}
