// Measures Vellum Reader on the sample bills, through the same code the app uses.
//   READER_URL=https://<job>.node.k8s.prd.nos.ci/v1 bun scripts/reader-eval/run.ts
// Optional: READER_MODEL, LIMIT, PARALLEL, and READER_KEY (only ever from the environment).
import { join } from "node:path";
import { readBill, num } from "../../src/server/reader";

const dir = join(import.meta.dir, "samples");
const truth: any[] = (await Bun.file(join(dir, "truth.json")).json()).slice(0, Number(process.env.LIMIT || Infinity));
const env = { READER_URL: process.env.READER_URL, READER_KEY: process.env.READER_KEY, READER_MODEL: process.env.READER_MODEL };
if (!env.READER_URL) throw new Error("Set READER_URL");
const same = (a: string, b: string) => a.toLowerCase().replace(/[^\p{L}\p{N}.@]/gu, "") === b.toLowerCase().replace(/[^\p{L}\p{N}.@]/gu, "");
const rows: any[] = [];
const queue = [...truth];
await Promise.all(Array.from({ length: Number(process.env.PARALLEL || 2) }, async () => {
  for (let t; (t = queue.shift()); ) {
    const row: any = { file: t.file, photo: t.photo };
    try {
      const r = await readBill(env, { images: [`data:image/jpeg;base64,${Buffer.from(await Bun.file(join(dir, t.file)).arrayBuffer()).toString("base64")}`] });
      const d = r.draft, usd = t.currency === "USD" || t.currency === "USDC", n = d.items.length === t.items.length;
      row.fields = {
        "client name": same(d.client.name, t.client.name), "client email": same(d.client.email, t.client.email), "invoice number": same(d.number, t.number), currency: r.currency === t.currency,
        "due date": d.dueDate === t.dueDate, descriptions: n && t.items.every((x: any, i: number) => same(x.description, d.items[i]!.description)), quantities: n && t.items.every((x: any, i: number) => x.quantity === d.items[i]!.quantity),
        prices: n && t.items.every((x: any, i: number) => d.items[i]!.unitPrice === (usd ? num(x.unitPrice, 6) : "")), discount: d.discountPct === t.discountPct, tax: d.taxPct === t.taxPct, total: r.printedTotal === num(t.total, 6),
      };
      Object.assign(row, { ms: r.ms, tokens: r.tokens, model: r.model, warned: r.warnings.length > 0 });
    } catch (e) { row.error = String(e); }
    rows.push(row);
    console.log(`${t.file} ${row.error || `${(row.ms / 1000).toFixed(1)}s  ${Object.entries(row.fields).filter(([, ok]) => !ok).map(([k]) => "WRONG " + k).join(", ") || "all fields right"}`}`);
  }
}));
rows.sort((a, b) => a.file.localeCompare(b.file));
const read = rows.filter((r) => r.fields), all = (r: any) => Object.values(r.fields).every(Boolean);
const names = Object.keys(read[0]?.fields || {});
const pct = (a: number, b: number) => (b ? `${a}/${b} (${Math.round((100 * a) / b)}%)` : "none");
const ms = read.map((r) => r.ms).sort((a, b) => a - b);
console.log(`\nModel ${read[0]?.model}. Every field right: ${pct(read.filter(all).length, rows.length)}. Clean ${pct(read.filter((r) => !r.photo && all(r)).length, rows.filter((r) => !r.photo).length)}, photo-style ${pct(read.filter((r) => r.photo && all(r)).length, rows.filter((r) => r.photo).length)}. Failed: ${rows.length - read.length}.`);
for (const k of names) console.log(`  ${k.padEnd(15)} ${pct(read.filter((r) => r.fields[k]).length, rows.length)}`);
if (ms.length) console.log(`Seconds per bill: middle ${(ms[ms.length >> 1]! / 1000).toFixed(1)}, slowest ${(ms.at(-1)! / 1000).toFixed(1)}`);
await Bun.write(join(import.meta.dir, "last-run.json"), JSON.stringify({ at: new Date().toISOString(), rows }, null, 1) + "\n");
