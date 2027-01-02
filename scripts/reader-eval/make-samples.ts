// Makes the sample bills used to measure Vellum Reader. Every business, person and amount is invented.
//   bun scripts/reader-eval/make-samples.ts [count]
// Needs Chrome or Edge (set BROWSER to its path). Writes samples/NNN.jpg and samples/truth.json.
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const N = Number(process.argv[2] || 30);
const dir = join(import.meta.dir, "samples");
const BROWSER = process.env.BROWSER || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
let seed = 20270102;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = <T>(a: T[]): T => a[Math.floor(rnd() * a.length)]!;
const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

const SELLERS = ["Brightfern Studio", "Kestrel & Vane", "Umber Print Works", "Tidewell Consulting", "Adaeze Makes", "Northbank Repairs"];
const CLIENTS = [["Maple Yard Ltd", "accounts@mapleyard.example", "14 Orchard Row, Leeds"], ["Oduya Foods", "pay@oduyafoods.example", "7 Market Road, Enugu"], ["Casa Lumen", "facturas@casalumen.example", "Rua das Flores 21, Porto"], ["Pinegate School", "bursar@pinegate.example", "Hill Lane, Accra"], ["Ferro & Filhos", "", "Av. Central 300, Recife"], ["Juniper Clinic", "office@juniperclinic.example", ""]];
const WORK = ["Logo design", "Website maintenance", "Photography, half day", "Copywriting for brochure", "Wedding cake, three tiers", "Delivery", "Laptop screen repair", "Printed flyers A5", "Translation, English to French", "Bookkeeping, monthly", "Social media posts", "Catering for 20 guests", "Garden clearance", "Video editing (hours)"];
const MONEY: Record<string, [string, boolean]> = { USD: ["$", false], USDC: ["USDC ", false], EUR: ["€", true], NGN: ["₦", false], GBP: ["£", false] };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const truth: any[] = [], pages: string[] = [];
for (let i = 0; i < N; i++) {
  const currency = pick(["USD", "USD", "USD", "USDC", "EUR", "NGN", "GBP"]);
  const [sign, comma] = MONEY[currency]!;
  const f = (c: number) => { const [a, b] = (c / 100).toFixed(2).split("."); const g = a!.replace(/\B(?=(\d{3})+$)/g, comma ? "." : ","); return sign + g + (comma ? "," : ".") + b; };
  const items = Array.from({ length: int(1, 6) }, () => ({ d: pick(WORK), q: rnd() < 0.5 ? 1 : int(2, 12), p: int(5, 400) * (currency === "NGN" ? 50000 : 100) + pick([0, 0, 50, 99]) }));
  const sub = items.reduce((a, x) => a + x.q * x.p, 0);
  const dp = rnd() < 0.3 ? pick([5, 10, 15]) : 0, tp = rnd() < 0.6 ? pick([5, 7.5, 10, 20]) : 0;
  const disc = Math.round((sub * dp) / 100), tax = Math.round(((sub - disc) * tp) / 100), total = sub - disc + tax;
  const [cn, ce, ca] = pick(CLIENTS) as [string, string, string];
  const no = pick([`INV-${int(100, 9999)}`, `2031/${int(10, 99)}`, `#${int(1000, 9999)}`]);
  const m = int(0, 11), dd = int(1, 28), due = rnd() < 0.8 ? `2031-${String(m + 1).padStart(2, "0")}-${String(dd).padStart(2, "0")}` : "";
  const dueText = pick([`${dd} ${MONTHS[m]} 2031`, `${MONTHS[m]} ${dd}, 2031`, `2031-${String(m + 1).padStart(2, "0")}-${String(dd).padStart(2, "0")}`]);
  const look = i % 5, photo = i % 3 === 2, pctShown = rnd() < 0.7;
  const font = ["Arial", "Georgia", "'Courier New'", "Verdana", "'Segoe Print', cursive"][look];
  const row = (l: string, v: string, b = false) => `<tr><td colspan="3" style="text-align:right;${b ? "font-weight:bold" : ""}">${l}</td><td style="text-align:right;${b ? "font-weight:bold" : ""}">${v}</td></tr>`;
  truth.push({ file: `${String(i + 1).padStart(3, "0")}.jpg`, photo, currency, client: { name: cn, email: ce, address: ca }, number: no, dueDate: due, items: items.map((x) => ({ description: x.d, quantity: String(x.q), unitPrice: (x.p / 100).toFixed(2) })), discountPct: dp ? String(dp) : "", taxPct: tp ? String(tp) : "", total: (total / 100).toFixed(2) });
  pages.push(`<!doctype html><meta charset="utf-8"><body style="margin:0;width:900px;height:1200px;overflow:hidden;background:${photo ? "linear-gradient(120deg,#6b5a48,#a18a70)" : "#fff"}"><div style="box-sizing:border-box;width:${photo ? 780 : 900}px;min-height:${photo ? 1060 : 1200}px;margin:${photo ? "65px 60px" : 0};padding:55px;background:${photo ? "#f3efe4" : "#fff"};font:${look === 4 ? 17 : 16}px ${font};color:#222;${photo ? `transform:rotate(${(rnd() * 7 - 3.5).toFixed(1)}deg) skewX(${(rnd() * 3 - 1.5).toFixed(1)}deg);filter:blur(.5px) contrast(.85);box-shadow:0 10px 40px #0007` : ""}">
    <div style="display:flex;justify-content:space-between;flex-direction:${look % 2 ? "row-reverse" : "row"}"><div><b style="font-size:24px">${esc(SELLERS[i % SELLERS.length]!)}</b><br>hello@seller.example</div><div><b style="font-size:26px">${pick(["INVOICE", "Invoice", "BILL"])}</b><br>${pick(["No.", "Invoice number:", "Ref"])} ${no}${due ? `<br>${pick(["Due", "Payment due:", "Pay by"])} ${dueText}` : ""}</div></div>
    <p style="margin:45px 0 30px"><small>${pick(["Bill to", "Customer", "Invoice for"])}</small><br><b>${esc(cn)}</b>${ce ? `<br>${ce}` : ""}${ca ? `<br>${ca}` : ""}</p>
    <table cellpadding="9" style="width:100%;border-collapse:collapse" ${look === 2 ? 'border="1"' : ""}><tr style="background:${look === 1 ? "#dde" : "none"};text-align:left"><th>Description</th><th>Qty</th><th>Price</th><th style="text-align:right">Amount</th></tr>
    ${items.map((x) => `<tr style="border-top:1px solid #bbb"><td>${esc(x.d)}</td><td>${x.q}</td><td>${f(x.p)}</td><td style="text-align:right">${f(x.q * x.p)}</td></tr>`).join("")}
    ${row("Subtotal", f(sub))}${dp ? row(pctShown ? `Discount (${dp}%)` : "Discount", "-" + f(disc)) : ""}${tp ? row(`${pick(["Tax", "VAT"])}${pctShown ? ` ${tp}%` : ""}`, f(tax)) : ""}${row("Total", f(total), true)}</table>
    <p style="margin-top:40px">${pick(["Thank you for your business.", "Payment due within 14 days.", ""])}</p></div>`);
}

const profile = join(tmpdir(), "vellum-eval-" + process.pid);
const proc = Bun.spawn([BROWSER, "--headless=new", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stderr: "ignore", stdout: "ignore" });
try {
  let port = "";
  for (let i = 0; i < 100 && !port; i++) { await Bun.sleep(100); port = (await Bun.file(join(profile, "DevToolsActivePort")).text().catch(() => "")).split("\n")[0]!.trim(); }
  const tab: any = (await (await fetch(`http://127.0.0.1:${port}/json`)).json() as any[]).find((t) => t.type === "page");
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0; const waiting = new Map<number, (v: any) => void>();
  ws.onmessage = (e) => { const d = JSON.parse(String(e.data)); waiting.get(d.id)?.(d.result ?? d.error); };
  const cdp = (method: string, params = {}) => new Promise<any>((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  await cdp("Emulation.setDeviceMetricsOverride", { width: 900, height: 1200, deviceScaleFactor: 1, mobile: false });
  const { frameTree } = await cdp("Page.getFrameTree");
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < N; i++) {
    await cdp("Page.setDocumentContent", { frameId: frameTree.frame.id, html: pages[i] });
    const shot = await cdp("Page.captureScreenshot", { format: "jpeg", quality: truth[i].photo ? 55 : 80 });
    await Bun.write(join(dir, truth[i].file), Buffer.from(shot.data, "base64"));
  }
  await Bun.write(join(dir, "truth.json"), JSON.stringify(truth, null, 1) + "\n");
  ws.close();
  console.log(`${N} sample bills in ${dir}`);
} finally { proc.kill(); await proc.exited; await Bun.sleep(300); try { rmSync(profile, { recursive: true, force: true }); } catch {} }
