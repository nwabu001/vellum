// The rules the paying agent can't argue with. Plain code, no AI: the model's opinion can stop a
// payment or send it to a person, but it can't approve a supplier, raise a limit or change an amount.
import { formatUnits, getAddress, isAddress, parseUnits } from "viem";

export interface Order { id: string; description: string; budget: string }
export interface Supplier { name: string; wallet: string; orders: Order[] }
export interface Policy {
  network: string; contract: string; token: string; maxFeeBps: number;
  perInvoice: string; perDay: string;
  suppliers: Supplier[];
}
export interface Reading { order: string | null; matches: boolean; reason: string; concerns: string[] }
/** One line of the agent's own record. Amounts are in USDC. */
export interface Entry { at: string; code: string; status: "paid" | "pending" | "person"; amount: string; order?: string; supplier?: string; tx?: string; reasons: string[] }

const usd = (v: string) => parseUnits(v, 6);
const show = (v: bigint) => formatUnits(v, 6);
const sum = (l: Entry[]) => l.reduce((a, e) => a + usd(e.amount), 0n);
/** Sent payments count, and so do ones whose result isn't known yet. */
const spent = (l: Entry[]) => l.filter((e) => e.status !== "person");

export const supplierOf = (p: Policy, payee: string) => p.suppliers.find((s) => isAddress(payee) && getAddress(s.wallet) === getAddress(payee));
export const orderLeft = (o: Order, log: Entry[]) => usd(o.budget) - sum(spent(log).filter((e) => e.order === o.id));

/** Everything wrong with paying this. An empty list means the agent may pay. */
export function problems(p: Policy, log: Entry[], need: any, invoice: any, reading: Reading | null, now = new Date()): string[] {
  const out: string[] = [], r = need?.accepts?.[0], x = r?.extra || {}, doc = invoice?.doc;
  const same = (a: unknown, b: unknown) => String(a).toLowerCase() === String(b).toLowerCase();
  if (need?.x402Version !== 2 || !r || !doc) return ["The payment request is incomplete"];
  // Where the money goes, checked against the owner's settings and not the server's word.
  if (r.scheme !== "exact" || x.assetTransferMethod !== "eip3009-invoice") out.push("Unknown payment method");
  if (r.network !== p.network) out.push(`Wrong network: ${r.network}`);
  if (!same(r.payTo, p.contract)) out.push("The payment contract is not the one the owner set");
  if (!same(r.asset, p.token)) out.push("The token is not the one the owner set");
  if (!Number.isInteger(x.feeBps) || x.feeBps < 0 || x.feeBps > p.maxFeeBps) out.push("The agent fee is higher than the owner allows");
  if (!same(x.payee, doc.settlement?.payee) || !same(x.payee, invoice.payee) || !same(x.invoiceId, doc.invoiceId)) out.push("The payment request does not match the invoice");
  if (!/^[1-9]\d{0,20}$/.test(String(r.amount))) return [...out, "The amount is not valid"];
  const amount = BigInt(r.amount);
  if (amount !== usd(invoice.total) - usd(invoice.paid)) out.push("The amount asked for is not what the invoice says is due");
  // Who and how much.
  if (spent(log).some((e) => e.code === invoice.code)) out.push("This invoice was already paid or is being paid");
  const s = supplierOf(p, x.payee);
  if (!s) out.push("This payee is not an approved supplier");
  if (amount > usd(p.perInvoice)) out.push(`${show(amount)} USDC is over the ${p.perInvoice} limit for one invoice`);
  const day = now.toISOString().slice(0, 10), today = sum(spent(log).filter((e) => e.at.startsWith(day)));
  if (today + amount > usd(p.perDay)) out.push(`This would take today's spending to ${show(today + amount)} USDC, over the ${p.perDay} limit`);
  // What it is for.
  if (s && !reading) out.push("The invoice could not be read and matched to an order");
  if (s && reading) {
    const o = s.orders.find((o) => o.id === reading.order);
    if (!o || !reading.matches) out.push(`Doesn't match an order from ${s.name}: ${reading.reason}`);
    else if (amount > orderLeft(o, log)) out.push(`${show(amount)} USDC is more than the ${show(orderLeft(o, log))} left on order ${o.id}`);
    out.push(...reading.concerns);
  }
  return out;
}
