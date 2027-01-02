// Vellum front end: router, shell and pages.
import qrcode from "qrcode-generator";
import { esc, $, $$, money, short, shortId, date, ago, toast, copy, avatar, icon, statusOf } from "./util";
import { api, config, session, clearSession, signIn, connect, connected, wallets, payInvoice, waitForReceipt, usdcBalance, canPayFees, ensureNetwork, netFor, type Config } from "./chain";
import { paper } from "./doc";
import { pagesOf } from "./reader";

const app = document.getElementById("app")!;
let cfg: Config;

// ---------------------------------------------------------------- router
type Page = (params: Record<string, string>) => Promise<void> | void;
const routes: [RegExp, Page, string][] = [
  [/^\/$/, landing, "home"],
  [/^\/app$/, dashboard, "app"],
  [/^\/app\/new$/, editor, "app"],
  [/^\/i\/(?<code>VLM-[0-9A-Z]{4}-[0-9A-Z]{4})$/, invoicePage, "inv"],
  [/^\/verify(?:\/(?<code>VLM-[0-9A-Z]{4}-[0-9A-Z]{4}))?$/, verifyPage, "verify"],
];
let current = "";
let cleanup: (() => void)[] = [];

export function go(path: string, replace = false) {
  if (replace) history.replaceState(null, "", path); else history.pushState(null, "", path);
  render();
}
async function render() {
  cleanup.forEach((f) => f()); cleanup = [];
  const path = location.pathname.replace(/\/+$/, "") || "/";
  for (const [re, page, key] of routes) {
    const m = path.match(re);
    if (m) { current = key; await page((m.groups || {}) as any); window.scrollTo({ top: 0, behavior: "instant" as any }); if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView(); return; }
  }
  shell(`<div class="wrap page"><div class="empty"><h3>Page not found</h3><p>The page you are looking for does not exist.</p><a class="btn" href="/" data-link>Go home</a></div></div>`);
}
document.addEventListener("click", (e) => {
  const a = (e.target as HTMLElement).closest("a[data-link]") as HTMLAnchorElement | null;
  if (a && !e.metaKey && !e.ctrlKey && a.origin === location.origin) {
    e.preventDefault();
    const url = new URL(a.href);
    if (url.pathname === location.pathname && url.hash) { document.getElementById(url.hash.slice(1))?.scrollIntoView({ behavior: "smooth" }); return; }
    go(url.pathname + url.search + url.hash);
  }
});
window.addEventListener("popstate", render);
window.addEventListener("scroll", () => $(".top")?.classList.toggle("scrolled", scrollY > 4), { passive: true });

// ---------------------------------------------------------------- shell
const logo = `<img src="/logo.svg" alt="" width="30" height="30">`;
function shell(body: string, opts: { minimal?: boolean } = {}) {
  const s = session();
  app.innerHTML = `
  <header class="top"><div class="wrap">
    <a class="brand" href="/" data-link>${logo}<b>Vellum</b></a>
    ${opts.minimal ? "" : `<nav class="nav">
      <a href="/#how" data-link>How it works</a>
      <a href="/#proof" data-link>Proof</a>
      <a href="/verify" data-link class="${current === "verify" ? "on" : ""}">Verify</a>
      <a href="/app" data-link class="${current === "app" ? "on" : ""}">Dashboard</a>
    </nav>`}
    <div class="spacer"></div>
    <span class="net"><i></i>Arc Mainnet · Testnet</span>
    ${s ? `<div style="position:relative"><button class="acct" id="acct">${avatar(s.address)}<span>${short(s.address)}</span>${icon.dots(16)}</button></div>`
        : `<button class="btn sm" id="signin">${icon.wallet(16)}Sign in</button>`}
  </div></header>
  <main>${body}</main>
  ${opts.minimal ? "" : footer()}`;
  $("#signin")?.addEventListener("click", () => doSignIn().then(() => go(current === "home" ? "/app" : location.pathname)).catch(() => {}));
  $("#acct")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const host = (e.currentTarget as HTMLElement).parentElement!;
    if ($(".menu", host)) { $(".menu", host)!.remove(); return; }
    host.insertAdjacentHTML("beforeend", `<div class="menu"><a href="/app" data-link>Dashboard</a><a href="/app/new" data-link>New invoice</a><a href="/app/new?kind=link" data-link>New payment link</a><button id="cpaddr">Copy wallet address</button><button id="signout">Sign out</button></div>`);
    $("#cpaddr")!.onclick = () => copy(s!.address, "Address copied");
    $("#signout")!.onclick = () => { clearSession(); go("/"); };
    const close = () => { $(".menu")?.remove(); document.removeEventListener("click", close); };
    setTimeout(() => document.addEventListener("click", close));
  });
}
const footer = () => `<footer class="foot"><div class="wrap">
  <span style="display:flex;gap:10px;align-items:center"><img src="/logo.svg" width="20" height="20" alt="">Vellum · USDC settlement on Arc, records on Walrus via Morse</span>
  <span><a href="/verify" data-link>Verify a document</a><a href="https://docs.arc.io" target="_blank" rel="noopener">Arc</a><a href="https://docs.morsecms.xyz" target="_blank" rel="noopener">Morse</a><a href="https://github.com/nwabu001/vellum" target="_blank" rel="noopener">Source</a></span>
</div></footer>`;

// ---------------------------------------------------------------- modals
function modal(html: string, onMount?: (el: HTMLElement, close: () => void) => void) {
  const ov = document.createElement("div");
  ov.className = "overlay";
  ov.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
  const close = () => { ov.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
  ov.addEventListener("click", (e) => e.target === ov && close());
  document.addEventListener("keydown", onKey);
  document.body.appendChild(ov);
  onMount?.(ov.querySelector(".modal")!, close);
  return close;
}
function chooseWallet(list: any[]): Promise<any> {
  return new Promise((resolve) => {
    let done = false;
    const close = modal(`<h2>Connect a wallet</h2><p>Choose the wallet you use on Arc.</p>${list.map((w, i) => `<button class="wallet-opt" data-i="${i}">${w.info.icon ? `<img src="${esc(w.info.icon)}" alt="">` : icon.wallet(22)}${esc(w.info.name)}</button>`).join("")}`, (el, c) => {
      $$(".wallet-opt", el).forEach((b) => b.addEventListener("click", () => { done = true; c(); resolve(list[Number(b.dataset.i)]); }));
    });
    const obs = new MutationObserver(() => { if (!document.querySelector(".overlay") && !done) { obs.disconnect(); resolve(null); } });
    obs.observe(document.body, { childList: true });
    void close;
  });
}
function walletError(e: any) {
  if (e?.code === "NO_WALLET") {
    modal(`<h2>No wallet detected</h2><p>Vellum settles in USDC on Arc, so you need an EVM browser wallet such as MetaMask or Rabby. Install one, refresh this page and try again.</p><div style="display:flex;gap:10px"><a class="btn" href="https://metamask.io/download/" target="_blank" rel="noopener">Get MetaMask</a><a class="btn ghost" href="https://rabby.io" target="_blank" rel="noopener">Get Rabby</a></div>`);
    return;
  }
  if (e?.code === "CANCELLED" || e?.code === 4001 || /reject|denied|cancel/i.test(e?.message || "")) { toast("Request cancelled in wallet", true); return; }
  toast(e?.shortMessage || e?.message || "Wallet error", true);
}
async function doSignIn() {
  try { const s = await signIn(chooseWallet); toast("Signed in"); return s; }
  catch (e) { walletError(e); throw e; }
}

// ---------------------------------------------------------------- landing
const sampleDoc = {
  kind: "invoice", code: "VLM-8K2Q-T7NA", number: "2026-041", title: "Brand identity and launch site",
  issuer: { name: "Northlight Studio", email: "billing@northlight.studio", address: "Lisbon, Portugal" },
  client: { name: "Halden & Co.", email: "ap@halden.co", address: "Oslo, Norway" },
  items: [{ description: "Identity system and logo suite", quantity: "1", unitPrice: "4200.00", amount: "4200.00" }, { description: "Launch website, 6 pages", quantity: "1", unitPrice: "3800.00", amount: "3800.00" }, { description: "Art direction (hours)", quantity: "12", unitPrice: "95.00", amount: "1140.00" }],
  subtotal: "9140.00", discount: "0", discountPct: "0", tax: "0", taxPct: "0", total: "9140.00",
  issueDate: "2026-12-02", dueDate: "2026-12-16", settlement: { payee: "0x7A3fE1c90B2d44e8aC5d1F07e9Bb4c2D6a19F0e2" },
};

async function landing() {
  shell(`
  <section class="hero"><div class="wrap">
    <div>
      <span class="eyebrow">Arc × Walrus</span>
      <h1 class="display">Get paid in USDC.<br><em>Keep the paper trail</em> for good.</h1>
      <p class="lede">Vellum issues invoices and payment links that clients settle in one transaction on Arc. Every invoice, receipt and change is written to Walrus through Morse, so both sides can prove what was billed and what was paid, long after the fact.</p>
      <div class="cta">
        <a class="btn lg" href="/app/new" data-link>Create an invoice ${icon.arrow(17)}</a>
        <a class="btn lg ghost" href="/i/VLM-1AQW-E186" data-link>See a paid example</a>
      </div>
      <div class="trust">
        <span>${icon.bolt(16)}Settles in under a second</span>
        <span>${icon.shield(16)}Funds go straight to you</span>
        <span>${icon.archive(16)}Tamper-evident records</span>
      </div>
    </div>
    <div class="hero-art" aria-hidden="true">
      ${paper({ ...sampleDoc, code: "VLM-3HDW-P1QC", title: "Quarterly retainer", total: "6000.00", items: [{ description: "Retainer, Q1", quantity: "1", unitPrice: "6000.00", amount: "6000.00" }] }, { compact: true }).replace('class="paper"', 'class="paper back"')}
      ${paper(sampleDoc, { compact: true, status: "paid", blobId: "b7Qm2xKp0aR4c9TfLwVn1sYdE6hJ", entryId: 41, stampLabel: "tx 0x9f3c…a1e2" })}
      <div class="chip-float" style="left:0;top:96px"><span class="dot" style="background:var(--green-soft);color:var(--green)">${icon.check(16)}</span><div><b>9,140.00 USDC received</b><small>Arc · finalized in 0.6s</small></div></div>
      <div class="chip-float" style="right:0;bottom:56px"><span class="dot" style="background:var(--gold-soft);color:var(--gold-2)">${icon.archive(16)}</span><div><b>Receipt written to Walrus</b><small>Morse entry #41 · revision 1</small></div></div>
    </div>
  </div></section>

  <div class="stats-strip"><div class="wrap" id="stats">
    <div class="stat"><b id="st-inv">—</b><span>Invoices issued</span></div>
    <div class="stat"><b id="st-usdc">—</b><span>USDC settled on Arc</span></div>
    <div class="stat"><b id="st-pay">—</b><span>Payments verified</span></div>
    <div class="stat"><b id="st-doc">—</b><span>Documents on Walrus</span></div>
  </div></div>

  <section class="block" id="how"><div class="wrap">
    <div class="sec-head reveal"><span class="eyebrow">How it works</span><h2>From draft to settled in three steps.</h2><p>No accounts to open, no processor in the middle. Sign in with the wallet you want to be paid in.</p></div>
    <div class="steps">
      <div class="step reveal"><div class="n">1</div><h3>Issue</h3><p>Write an invoice or a payment link. The moment you send it, the document is sealed on Walrus and recorded as an entry in Vellum's Morse ledger.</p></div>
      <div class="step reveal"><div class="n">2</div><h3>Get paid</h3><p>Your client opens the link and pays in USDC on Arc with one transaction. The settlement contract forwards every cent to your wallet in that same transaction.</p></div>
      <div class="step reveal"><div class="n">3</div><h3>Keep the record</h3><p>Vellum confirms the payment on Arc and appends a receipt to the invoice's Morse entry. Anyone can verify the full history, independently of Vellum.</p></div>
    </div>
  </div></section>

  <section class="block" id="proof" style="padding-top:0"><div class="wrap">
    <div class="sec-head reveal"><span class="eyebrow">The proof chain</span><h2>Two networks, one record that can't be quietly edited.</h2><p>Each payment on Arc names the Walrus document it pays. Each receipt on Walrus names the Arc transaction that paid it. Each side points at the other.</p></div>
    <div class="chain reveal">
      <div class="link-node"><div class="ic">${icon.doc(22)}</div><h4>Invoice sealed</h4><p>The exact JSON document is stored as a Walrus blob, paid for 50 epochs.</p><span class="tag">walrus blob</span></div>
      <div class="link-node"><div class="ic">${icon.layers(22)}</div><h4>Anchored in Morse</h4><p>A Morse entry on Sui records the blob. Revisions are append-only.</p><span class="tag">morse entry · rev 0</span></div>
      <div class="link-node"><div class="ic">${icon.coin(22)}</div><h4>Settled on Arc</h4><p>VellumSettlement.pay emits InvoicePaid with the invoice ID and blob ID.</p><span class="tag">arc tx · InvoicePaid</span></div>
      <div class="link-node"><div class="ic">${icon.shield(22)}</div><h4>Receipt appended</h4><p>A receipt naming the Arc transaction becomes the next Morse revision.</p><span class="tag">morse entry · rev 1</span></div>
    </div>
  </div></section>

  <section class="block" style="padding-top:0"><div class="wrap">
    <div class="sec-head reveal"><span class="eyebrow">Built for real billing</span><h2>Everything a working invoice needs.</h2></div>
    <div class="features reveal">
      <div class="feature">${icon.bolt(22)}<h3>One-transaction settlement</h3><p>USDC is Arc's native currency, so paying an invoice takes a single transaction. No token approvals.</p></div>
      <div class="feature">${icon.wallet(22)}<h3>No custody</h3><p>The settlement contract forwards the payment to your wallet in the same call. Vellum never holds funds.</p></div>
      <div class="feature">${icon.link(22)}<h3>Payment links</h3><p>Reusable links for products, deposits or donations. Every payment gets its own receipt.</p></div>
      <div class="feature">${icon.split(22)}<h3>Partial payments</h3><p>Clients can pay in instalments. Vellum tracks the balance and closes the invoice when it is paid in full.</p></div>
      <div class="feature">${icon.archive(22)}<h3>Append-only history</h3><p>Voids and receipts are new revisions. The original invoice is never overwritten.</p></div>
      <div class="feature">${icon.shield(22)}<h3>Independent verification</h3><p>Re-check any document against Walrus, Sui and Arc. The verifier checks hashes, not Vellum's own records.</p></div>
    </div>
  </div></section>

  <section class="block" style="padding-top:0"><div class="wrap">
    <div class="sec-head reveal"><span class="eyebrow">Questions</span><h2>The details.</h2></div>
    <div class="faq reveal">
      <details><summary>Where does the money go?</summary><p>Straight to the payout wallet on the invoice. The client's payment calls the VellumSettlement contract on Arc, which forwards the full amount to that wallet in the same transaction and emits an InvoicePaid event. Nothing is pooled or held.</p></details>
      <details><summary>What is stored on Walrus?</summary><p>The complete invoice document (parties, line items, totals, settlement details) as JSON, plus every receipt and void notice. Each is a Walrus blob referenced by a revision in Vellum's Morse publication on Sui, so the history is ordered and append-only.</p></details>
      <details><summary>Can an invoice be changed after it is sent?</summary><p>No. The sealed document's blob and SHA-256 hash are fixed. An invoice can be voided, but the void is a new revision that sits next to the original. Nothing is removed.</p></details>
      <details><summary>Do my clients need an account?</summary><p>No. They open the link, connect any EVM wallet and pay. If their wallet doesn't know Arc yet, Vellum adds the network for them.</p></details>
      <details><summary>Is this on mainnet?</summary><p>Yes. When you create an invoice you choose where it settles: Arc Mainnet for real USDC, or Arc Testnet for trials with free test USDC from faucet.circle.com. Documents and receipts are stored on Walrus through Morse either way.</p></details>
    </div>
  </div></section>

  <section style="padding-bottom:20px"><div class="wrap"><div class="cta-band reveal">
    <h2>Send your first invoice<br>in under a minute.</h2>
    <a class="btn lg" href="/app/new" data-link>Create an invoice ${icon.arrow(17)}</a>
  </div></div></section>`);

  const io = new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && (e.target.classList.add("in"), io.unobserve(e.target))), { threshold: 0.12 });
  $$(".reveal").forEach((el) => io.observe(el));
  cleanup.push(() => io.disconnect());
  api("/api/stats").then((s) => {
    $("#st-inv")!.textContent = s.invoices.toLocaleString();
    $("#st-usdc")!.textContent = money(s.settled);
    $("#st-pay")!.textContent = s.payments.toLocaleString();
    $("#st-doc")!.textContent = s.documents.toLocaleString();
  }).catch(() => {});
}

// ---------------------------------------------------------------- auth gate
function gate(): boolean {
  if (session()) return true;
  shell(`<div class="wrap page"><div class="card" style="max-width:520px;margin:40px auto;padding:40px;text-align:center">
    <img src="/logo.svg" width="56" height="56" alt="" style="margin:0 auto">
    <h1 style="font:400 40px/1.05 var(--serif);margin:20px 0 10px">Sign in to Vellum</h1>
    <p class="muted" style="margin:0 0 26px">Use the wallet you want to be paid in. Signing in proves you own it. It costs nothing and sends no transaction.</p>
    <button class="btn lg block" id="gate-sign">${icon.wallet(18)}Connect wallet</button>
    <p class="faint" style="font-size:12.5px;margin:18px 0 0">Works with MetaMask, Rabby, Coinbase Wallet and other EVM wallets.</p>
  </div></div>`);
  $("#gate-sign")!.onclick = () => doSignIn().then(() => render()).catch(() => {});
  return false;
}

// ---------------------------------------------------------------- dashboard
async function dashboard() {
  if (!gate()) return;
  shell(`<div class="wrap page">
    <div class="page-head">
      <div><span class="crumb">Dashboard</span><h1>Your invoices</h1></div>
      <div style="display:flex;gap:10px"><a class="btn ghost" href="/app/new?kind=link" data-link>${icon.link(16)}Payment link</a><a class="btn" href="/app/new" data-link>${icon.plus(16)}New invoice</a></div>
    </div>
    <div class="kpis">${["Outstanding", "Collected", "Paid invoices", "Documents on Walrus"].map((l) => `<div class="card kpi"><label>${l}</label><b><span class="skeleton" style="display:inline-block;width:110px;height:30px"></span></b></div>`).join("")}</div>
    <div class="card" id="list"><div style="padding:40px"><div class="skeleton" style="height:18px;margin-bottom:14px"></div><div class="skeleton" style="height:18px;width:70%"></div></div></div>
  </div>`);
  let data: any[];
  try { data = (await api("/api/invoices")).invoices; }
  catch (e: any) { if (e.status === 401) return gate() as any; $("#list")!.innerHTML = `<div class="empty"><h3>Couldn't load invoices</h3><p>${esc(e.message)}</p></div>`; return; }

  const outstanding = data.filter((i) => i.status === "open" || i.status === "partial").reduce((a, i) => a + Number(i.total) - Number(i.paid), 0);
  const collected = data.reduce((a, i) => a + Number(i.paid), 0);
  const paidCount = data.filter((i) => i.status === "paid").length;
  const docs = data.reduce((a, i) => a + i.revisions.length, 0);
  const openCount = data.filter((i) => i.status === "open" || i.status === "partial").length;
  $(".kpis")!.innerHTML = `
    <div class="card kpi"><label>Outstanding</label><b>${money(outstanding)}</b><small>USDC across ${openCount} open</small></div>
    <div class="card kpi"><label>Collected</label><b>${money(collected)}</b><small>USDC settled</small></div>
    <div class="card kpi"><label>Paid invoices</label><b>${paidCount}</b><small>of ${data.filter((i) => i.kind === "invoice").length} issued</small></div>
    <div class="card kpi"><label>Documents on Walrus</label><b>${docs}</b><small>invoices, receipts, voids</small></div>`;

  if (!data.length) {
    $("#list")!.innerHTML = `<div class="empty"><img src="/logo.svg" width="48" height="48" alt="" style="margin:0 auto;opacity:.9"><h3>No invoices yet</h3><p>Create your first invoice or payment link. It is sealed on Walrus as soon as you send it.</p><a class="btn" href="/app/new" data-link>${icon.plus(16)}New invoice</a></div>`;
    return;
  }
  let tab = "all", q = "";
  const tabs: [string, string, (i: any) => boolean][] = [
    ["all", "All", () => true],
    ["open", "Open", (i) => i.status === "open" || i.status === "partial"],
    ["paid", "Paid", (i) => i.status === "paid"],
    ["links", "Links", (i) => i.kind === "link"],
    ["void", "Void", (i) => i.status === "void"],
  ];
  const draw = () => {
    const f = tabs.find((t) => t[0] === tab)![2];
    const rows = data.filter(f).filter((i) => !q || JSON.stringify([i.code, i.doc.title, i.doc.client?.name, i.doc.number]).toLowerCase().includes(q));
    $("#list")!.innerHTML = `
      <div class="toolbar">
        <div class="tabs">${tabs.map(([k, l, fn]) => `<button data-t="${k}" class="${tab === k ? "on" : ""}">${l}<span>${data.filter(fn).length}</span></button>`).join("")}</div>
        <div style="display:flex;gap:8px;align-items:center"><label class="search">${icon.search(15)}<input id="q" placeholder="Search invoices" value="${esc(q)}"></label><button class="icon-btn" id="csv" title="Export CSV">${icon.download(16)}</button></div>
      </div>
      <table class="list"><thead><tr><th>Invoice</th><th class="hide-sm">Client</th><th>Status</th><th class="hide-sm">Issued</th><th class="r">Amount</th><th style="width:44px"></th></tr></thead>
      <tbody>${rows.map((i) => { const st = statusOf(i); return `<tr data-code="${i.code}">
        <td class="cell-main"><b>${esc(i.doc.title)}</b><small class="mono">${esc(i.doc.number ? i.doc.number + " · " : "")}${i.code}</small></td>
        <td class="hide-sm">${esc(i.doc.client?.name || (i.kind === "link" ? (i.doc.reusable ? `${i.sales} sale${i.sales === 1 ? "" : "s"}` : "Payment link") : "—"))}</td>
        <td><span class="pill ${st.cls}">${st.label}</span></td>
        <td class="hide-sm muted">${date(i.createdAt)}</td>
        <td class="r"><b>${money(i.total)}</b> <span class="faint" style="font-size:12px">USDC</span>${i.status === "partial" ? `<br><small class="muted">${money(i.paid)} paid</small>` : ""}</td>
        <td><button class="icon-btn" data-copy="${i.code}" title="Copy link">${icon.link(15)}</button></td></tr>`; }).join("") || `<tr><td colspan="6" class="muted" style="text-align:center;padding:40px">Nothing here.</td></tr>`}</tbody></table>`;
    $$("[data-t]").forEach((b) => b.onclick = () => { tab = b.dataset.t!; draw(); });
    const qi = $<HTMLInputElement>("#q")!;
    qi.oninput = () => { q = qi.value.toLowerCase(); const pos = qi.selectionStart; draw(); const n = $<HTMLInputElement>("#q")!; n.focus(); n.setSelectionRange(pos, pos); };
    $$("tbody tr[data-code]").forEach((tr) => tr.onclick = (e) => {
      const c = (e.target as HTMLElement).closest("[data-copy]") as HTMLElement | null;
      if (c) { e.stopPropagation(); copy(`${location.origin}/i/${c.dataset.copy}`, "Payment link copied"); return; }
      go(`/i/${tr.dataset.code}`);
    });
    $("#csv")!.onclick = () => {
      const lines = [["code", "number", "title", "client", "status", "total_usdc", "paid_usdc", "issued", "due", "walrus_blob", "morse_entry"].join(",")];
      for (const i of data) lines.push([i.code, i.doc.number || "", i.doc.title, i.doc.client?.name || "", i.status, i.total, i.paid, i.doc.issueDate, i.doc.dueDate || "", i.revisions[0].blob.blobId, i.morse.entryId ?? ""].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","));
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
      a.download = `vellum-invoices-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
    };
  };
  draw();
}

// ---------------------------------------------------------------- editor
async function editor() {
  if (!gate()) return;
  const s = session()!;
  const kind0 = new URLSearchParams(location.search).get("kind") === "link" ? "link" : "invoice";
  let me: any = null;
  try { me = (await api("/api/me")).profile; } catch (e: any) { if (e.status === 401) return void gate(); }
  const due = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
  cfg = await config();
  const nets = Object.values(cfg.networks);
  const st: any = {
    network: cfg.networks["arc-mainnet"] ? "arc-mainnet" : "arc-testnet",
    kind: kind0, reusable: false, title: "", number: "",
    issuer: { name: me?.name || "", email: me?.email || "", address: me?.address || "", taxId: me?.taxId || "" },
    client: { name: "", email: "", address: "" },
    items: [{ description: "", quantity: "1", unitPrice: "" }],
    discountPct: "", taxPct: "", dueDate: kind0 === "invoice" ? due : "", notes: "", terms: "", payee: s.address,
  };

  shell(`<div class="wrap page">
    <div class="page-head"><div><a class="crumb" href="/app" data-link>${icon.back(14)}Dashboard</a><h1 id="ed-title">New ${kind0 === "link" ? "payment link" : "invoice"}</h1></div></div>
    <div class="editor">
      <form class="card" id="f" novalidate autocomplete="off">
        ${cfg.reader ? `<div class="form-sec" id="reader"><h3>Start from a bill <small style="text-transform:none;letter-spacing:0;font-weight:500" class="faint">optional</small></h3>
          <label class="drop" id="drop"><input type="file" id="bill" accept="application/pdf,image/jpeg,image/png,image/webp">${icon.doc(20)}<span><b>Add a PDF or photo</b><small>Vellum fills in the form for you to check</small></span></label>
          <details class="paste"><summary>Or paste the text</summary><textarea id="bill-text" maxlength="20000" aria-label="Bill text" placeholder="Paste an email or message with the details"></textarea><button type="button" class="btn ghost sm" id="bill-read">Read text</button></details>
          <p class="hint">The document is sent to an AI model on a rented GPU to be read. Vellum doesn't keep it. Avoid documents with bank or ID details.</p>
          <div id="read-out" role="status" aria-live="polite"></div>
        </div>` : ""}
        <div class="form-sec"><h3>Type</h3>
          <div class="seg">
            <label><input type="radio" name="kind" value="invoice" ${kind0 === "invoice" ? "checked" : ""}><span><b>Invoice</b><small>Billed to a named client, with a due date</small></span></label>
            <label><input type="radio" name="kind" value="link" ${kind0 === "link" ? "checked" : ""}><span><b>Payment link</b><small>Anyone with the link can pay</small></span></label>
          </div>
          ${nets.length > 1 ? `<div class="seg" style="margin-top:14px">${nets.map((n) => `<label><input type="radio" name="network" value="${n.id}" ${st.network === n.id ? "checked" : ""}><span><b>${esc(n.name)}</b><small>${n.testnet ? "Free test USDC, for trying Vellum out" : "Real USDC, paid straight to your wallet"}</small></span></label>`).join("")}</div>` : ""}
          <label class="check" id="reuse-wrap" style="margin-top:14px;${kind0 === "link" ? "" : "display:none"}"><input type="checkbox" name="reusable"><span><b style="font-weight:600">Reusable link</b><br><small class="muted">Stays open and accepts any number of payments, such as a product, ticket or donation</small></span></label>
        </div>
        <div class="form-sec"><h3>From</h3>
          <div class="grid2"><div class="field"><label>Business or your name</label><input name="issuer.name" value="${esc(st.issuer.name)}" placeholder="Northlight Studio" maxlength="120"></div>
          <div class="field"><label>Email <small>optional</small></label><input name="issuer.email" value="${esc(st.issuer.email)}" placeholder="billing@studio.com" maxlength="160"></div></div>
          <div class="grid2"><div class="field"><label>Address <small>optional</small></label><input name="issuer.address" value="${esc(st.issuer.address)}" placeholder="City, Country" maxlength="400"></div>
          <div class="field"><label>Tax ID <small>optional</small></label><input name="issuer.taxId" value="${esc(st.issuer.taxId)}" maxlength="60"></div></div>
          <div class="field"><label>Payout wallet</label><input name="payee" class="mono" value="${esc(st.payee)}" maxlength="42"><span class="hint">Payments go straight to this address on the network you chose. It defaults to the wallet you signed in with.</span></div>
        </div>
        <div class="form-sec" id="client-sec"><h3>${kind0 === "link" ? "Customer <small style='text-transform:none;letter-spacing:0;font-weight:500' class='faint'>optional</small>" : "Bill to"}</h3>
          <div class="grid2"><div class="field"><label>Client name</label><input name="client.name" placeholder="Halden & Co." maxlength="120"></div>
          <div class="field"><label>Email <small>optional</small></label><input name="client.email" placeholder="ap@halden.co" maxlength="160"></div></div>
          <div class="field"><label>Address <small>optional</small></label><input name="client.address" placeholder="Street, City, Country" maxlength="400"></div>
        </div>
        <div class="form-sec"><h3>Details</h3>
          <div class="grid2"><div class="field"><label>Title</label><input name="title" placeholder="${kind0 === "link" ? "Workshop ticket" : "Website redesign, December"}" maxlength="140"></div>
          <div class="field"><label>Your reference <small>optional</small></label><input name="number" placeholder="2026-042" maxlength="40"></div></div>
          <div class="item-head"><span>Description</span><span>Qty</span><span>Price (USDC)</span><span></span></div>
          <div class="items-ed" id="items" style="margin-top:8px"></div>
          <button type="button" class="add-line" id="add-line" style="margin-top:8px;width:100%">+ Add line</button>
          <div class="grid3" style="margin-top:18px">
            <div class="field"><label>Discount %</label><input name="discountPct" inputmode="decimal" placeholder="0"></div>
            <div class="field"><label>Tax %</label><input name="taxPct" inputmode="decimal" placeholder="0"></div>
            <div class="field"><label>Due date <small>optional</small></label><input type="date" name="dueDate" value="${esc(st.dueDate)}"></div>
          </div>
          <div class="field"><label>Notes <small>optional</small></label><textarea name="notes" maxlength="1200" placeholder="Thank you for your business."></textarea></div>
          <div class="field"><label>Terms <small>optional</small></label><textarea name="terms" maxlength="600" placeholder="Payment due within 14 days."></textarea></div>
        </div>
        <div class="form-foot">
          <span class="muted" style="font-size:13px" id="foot-note">Sealed on Walrus when you send it. You can't edit it afterwards.</span>
          <button class="btn" type="submit" id="submit">Seal and send ${icon.arrow(16)}</button>
        </div>
      </form>
      <div class="sticky">
        <div class="preview-label"><span>Live preview</span><span class="mono" id="pv-total"></span></div>
        <div id="preview"></div>
      </div>
    </div>
  </div>`);

  const f = $<HTMLFormElement>("#f")!;
  const drawItems = () => {
    $("#items")!.innerHTML = st.items.map((it: any, i: number) => `<div class="item-row" data-i="${i}">
      <input class="input" data-k="description" placeholder="${i === 0 ? (st.kind === "link" ? "General admission" : "Design sprint, week 1") : "Description"}" value="${esc(it.description)}" maxlength="240">
      <input class="input" data-k="quantity" inputmode="decimal" value="${esc(it.quantity)}">
      <input class="input" data-k="unitPrice" inputmode="decimal" placeholder="0.00" value="${esc(it.unitPrice)}">
      <button type="button" class="icon-btn" data-rm="${i}" ${st.items.length === 1 ? "disabled style='opacity:.35'" : ""} title="Remove">${icon.x(14)}</button></div>`).join("");
    $$("#items input").forEach((inp) => inp.addEventListener("input", () => {
      const i = Number(inp.closest<HTMLElement>(".item-row")!.dataset.i);
      st.items[i][(inp as HTMLElement).dataset.k!] = (inp as HTMLInputElement).value;
      preview();
    }));
    $$("[data-rm]").forEach((b) => b.addEventListener("click", () => { st.items.splice(Number(b.dataset.rm), 1); drawItems(); preview(); }));
  };
  const num = (v: string) => { const n = Number(String(v).replace(/,/g, "")); return isFinite(n) && n > 0 ? n : 0; };
  const computed = () => {
    const items = st.items.map((it: any) => ({ ...it, quantity: it.quantity || "1", amount: (num(it.quantity || "1") * num(it.unitPrice)).toFixed(2), unitPrice: num(it.unitPrice).toFixed(2) }));
    const subtotal = items.reduce((a: number, it: any) => a + Number(it.amount), 0);
    const disc = subtotal * num(st.discountPct) / 100;
    const tax = (subtotal - disc) * num(st.taxPct) / 100;
    return { items, subtotal: subtotal.toFixed(2), discount: disc.toFixed(2), tax: tax.toFixed(2), total: (subtotal - disc + tax).toFixed(2) };
  };
  const preview = () => {
    const c = computed();
    $("#preview")!.innerHTML = paper({
      kind: st.kind, code: "", number: st.number, title: st.title || (st.kind === "link" ? "Payment" : "Untitled invoice"),
      issuer: st.issuer, client: st.client.name ? st.client : null, items: c.items, subtotal: c.subtotal, discount: c.discount, discountPct: num(st.discountPct), tax: c.tax, taxPct: num(st.taxPct), total: c.total,
      issueDate: new Date().toISOString().slice(0, 10), dueDate: st.dueDate, notes: st.notes, terms: st.terms, settlement: { payee: st.payee, network: st.network },
    });
    $("#pv-total")!.textContent = `${money(c.total)} USDC`;
  };
  f.addEventListener("input", (e) => {
    const t = e.target as HTMLInputElement;
    if (!t.name) return;
    if (t.name === "kind") {
      st.kind = t.value;
      $("#reuse-wrap")!.style.display = st.kind === "link" ? "" : "none";
      $("#ed-title")!.textContent = `New ${st.kind === "link" ? "payment link" : "invoice"}`;
      $("#client-sec h3")!.innerHTML = st.kind === "link" ? "Customer <small style='text-transform:none;letter-spacing:0;font-weight:500' class='faint'>optional</small>" : "Bill to";
      history.replaceState(null, "", st.kind === "link" ? "/app/new?kind=link" : "/app/new");
    } else if (t.name === "reusable") st.reusable = t.checked;
    else if (t.name.includes(".")) { const [a, b] = t.name.split("."); st[a][b] = t.value; }
    else st[t.name] = t.value;
    preview();
  });
  $("#add-line")!.onclick = () => { st.items.push({ description: "", quantity: "1", unitPrice: "" }); drawItems(); preview(); ($$("#items .item-row").pop()!.querySelector("input") as HTMLInputElement).focus(); };
  drawItems(); preview();

  if (cfg.reader) {
    const out = $("#read-out")!, drop = $("#drop")!, file = $<HTMLInputElement>("#bill")!;
    let busy = false;
    const read = async (prepare: () => Promise<{ images?: string[]; text?: string; skipped?: number }>) => {
      if (busy) return;
      busy = true; drop.classList.add("busy");
      out.innerHTML = `<p class="read-msg"><span class="spin dark"></span>Reading the document. This can take up to a minute.</p>`;
      try {
        const { skipped, ...body } = await prepare();
        const r = await api("/api/read", { method: "POST", body });
        const d = r.draft;
        Object.assign(st, { client: d.client, number: d.number, title: d.title, items: d.items, discountPct: d.discountPct, taxPct: d.taxPct, notes: d.notes });
        if (d.dueDate) st.dueDate = d.dueDate;
        for (const k of ["number", "title", "discountPct", "taxPct", "notes", "dueDate"]) (f.elements.namedItem(k) as HTMLInputElement).value = st[k];
        for (const k of ["name", "email", "address"]) (f.elements.namedItem(`client.${k}`) as HTMLInputElement).value = st.client[k];
        drawItems(); preview();
        const warn = [...(skipped ? [`Only the first 4 pages were read. ${skipped} more ${skipped === 1 ? "was" : "were"} skipped.`] : []), ...r.warnings];
        out.innerHTML = `<div class="read-done ${warn.length ? "warn" : ""}"><b>${warn.length ? "Filled in, with a few things to check" : "Filled in. Check it before you send it."}</b>${warn.length ? `<ul>${warn.map((w: string) => `<li>${esc(w)}</li>`).join("")}</ul>` : ""}</div>`;
      } catch (err: any) {
        out.innerHTML = `<div class="read-done warn"><b>${esc(err.message)}</b></div>`;
      } finally { busy = false; drop.classList.remove("busy"); file.value = ""; }
    };
    file.onchange = () => { const x = file.files?.[0]; if (x) read(() => pagesOf(x)); };
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
    drop.ondragleave = () => drop.classList.remove("over");
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); const x = e.dataTransfer?.files[0]; if (x) read(() => pagesOf(x)); };
    $("#bill-read")!.onclick = () => { const text = $<HTMLTextAreaElement>("#bill-text")!.value.trim(); if (text) read(async () => ({ text })); else toast("Paste some text first", true); };
  }

  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $<HTMLButtonElement>("#submit")!;
    const items = st.items.filter((it: any) => it.description.trim() || it.unitPrice);
    const body = {
      kind: st.kind, network: st.network, reusable: st.reusable, title: st.title, number: st.number, payee: st.payee.trim(),
      issuer: st.issuer, client: st.client.name.trim() ? st.client : undefined,
      items: items.map((it: any) => ({ description: it.description, quantity: String(it.quantity || "1").replace(/,/g, ""), unitPrice: String(it.unitPrice).replace(/,/g, "") })),
      discountPct: st.discountPct || "0", taxPct: st.taxPct || "0", dueDate: st.dueDate || undefined, notes: st.notes, terms: st.terms,
    };
    btn.disabled = true;
    btn.innerHTML = `<span class="spin"></span>Sealing on Walrus…`;
    try {
      api("/api/me", { method: "PUT", body: st.issuer }).catch(() => {});
      const inv = await api("/api/invoices", { method: "POST", body });
      shareModal(inv, true);
      go(`/i/${inv.code}`, true);
    } catch (err: any) {
      toast(err.message, true);
      btn.disabled = false;
      btn.innerHTML = `Seal and send ${icon.arrow(16)}`;
    }
  });
}

function qrSvg(text: string) {
  const q = qrcode(0, "M");
  q.addData(text); q.make();
  return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
}
function shareModal(inv: any, fresh = false) {
  const url = `${location.origin}/i/${inv.code}`;
  const subject = encodeURIComponent(`${inv.kind === "link" ? "Payment link" : "Invoice"}: ${inv.doc.title}`);
  const bodyTxt = encodeURIComponent(`Hello${inv.doc.client?.name ? " " + inv.doc.client.name : ""},\n\n${inv.doc.issuer.name} has sent you ${inv.kind === "link" ? "a payment link" : "an invoice"} for ${money(inv.total)} USDC.\n\nView and pay: ${url}\n\nThe document is stored on Walrus and can be verified at ${location.origin}/verify/${inv.code}`);
  modal(`
    ${fresh ? `<div style="width:46px;height:46px;border-radius:50%;background:var(--green-soft);color:var(--green);display:grid;place-items:center;margin-bottom:14px">${icon.check(22)}</div>` : ""}
    <h2>${fresh ? "Sealed and ready" : "Share"}</h2>
    <p>${fresh ? "Your document is on Walrus. Its Morse entry is being recorded on Sui now. Send this link to get paid." : "Anyone with this link can view and pay."}</p>
    <div class="share-box"><input readonly value="${esc(url)}"><button class="btn sm" id="cp">${icon.copy(15)}Copy</button></div>
    <div class="qr">${qrSvg(url)}</div>
    <div style="display:flex;gap:10px"><a class="btn ghost block" href="mailto:${esc(inv.doc.client?.email || "")}?subject=${subject}&body=${bodyTxt}">${icon.mail(16)}Email</a><button class="btn block" id="done">Done</button></div>`,
    (el, close) => { $("#cp", el)!.onclick = () => copy(url, "Link copied"); $("#done", el)!.onclick = close; });
}

// ---------------------------------------------------------------- invoice / pay page
async function invoicePage({ code }: Record<string, string>) {
  shell(`<div class="wrap page"><div class="center-load">Opening ${esc(code)}…</div></div>`);
  cfg = await config();
  let inv: any;
  try { inv = await api(`/api/invoices/${code}`); }
  catch (e: any) { shell(`<div class="wrap page"><div class="empty"><h3>Invoice not found</h3><p>${esc(e.message)}. Check the link and try again.</p><a class="btn" href="/" data-link>Go home</a></div></div>`); return; }
  const s = session();
  const mine = s && s.address === inv.issuer;
  let lastPaidTx: string | null = null;

  const net = netFor(cfg, inv.network);
  // Where this invoice's documents live (records made before mainnet storage are on testnet).
  const store = inv.doc.storage?.network === "walrus-mainnet" && cfg.networks["arc-mainnet"] ? cfg.networks["arc-mainnet"].storage : { aggregator: cfg.aggregator, suiscan: cfg.suiscan };
  const draw = () => {
    const st = statusOf(inv);
    const remaining = Math.max(0, Number(inv.total) - Number(inv.paid));
    const payAmount = inv.doc.reusable ? inv.total : remaining.toFixed(6).replace(/\.?0+$/, "");
    const canPay = inv.status === "open" || inv.status === "partial" || inv.status === "active";
    const rev0 = inv.revisions[0];
    shell(`<div class="wrap page">
      <div class="page-head">
        <div>${mine ? `<a class="crumb" href="/app" data-link>${icon.back(14)}Dashboard</a>` : `<span class="crumb">${inv.kind === "link" ? "Payment link" : "Invoice"} from ${esc(inv.doc.issuer.name)}</span>`}
          <h1>${esc(inv.doc.title)}</h1></div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span class="pill ${st.cls}">${st.label}</span>
          <button class="btn sm ghost" id="share">${icon.link(15)}Share</button>
          <button class="btn sm ghost" id="print">${icon.print(15)}Print / PDF</button>
          <a class="btn sm ghost" href="/verify/${inv.code}" data-link>${icon.shield(15)}Verify</a>
          ${mine && (inv.status === "open" || inv.status === "partial" || inv.status === "active") ? `<button class="btn sm ghost" id="void" style="color:var(--red)">Void</button>` : ""}
        </div>
      </div>
      <div class="pay-layout">
        <div>${paper(inv.doc, { status: inv.status, paid: inv.paid, blobId: rev0.blob.blobId, entryId: inv.morse.entryId, printable: true, stampLabel: inv.payments.length ? `tx ${short(inv.payments[inv.payments.length - 1].txHash)}` : `settled on ${net.name}` })}</div>
        <div class="sticky">
          <div class="card pay-card" id="paycard">
            ${canPay ? `
              <span class="muted" style="font-size:13px">${inv.status === "partial" ? "Balance due" : inv.doc.reusable ? "Price" : "Amount due"}</span>
              <div class="amount">${money(payAmount)} <span style="font-size:20px" class="muted">USDC</span></div>
              <div class="to">to ${esc(inv.doc.issuer.name)} · <span class="mono">${short(inv.payee)}</span></div>
              ${inv.status === "partial" ? `<div class="note warn" style="margin-top:14px">${icon.clock(16)}<span>${money(inv.paid)} of ${money(inv.total)} USDC received so far.</span></div>` : ""}
              ${inv.doc.reusable && inv.sales ? `<div class="note info" style="margin-top:14px">${icon.check(16)}<span>${inv.sales} payment${inv.sales === 1 ? "" : "s"} received through this link.</span></div>` : ""}
              <div class="pay-steps" id="steps">
                <div class="pay-step on" data-s="1"><span class="b">1</span>Connect a wallet</div>
                <div class="pay-step" data-s="2"><span class="b">2</span>Confirm the payment on ${esc(net.name)}</div>
                <div class="pay-step" data-s="3"><span class="b">3</span>Receipt sealed on Walrus</div>
              </div>
              <button class="btn lg block" id="pay">${connected() ? `Pay ${money(payAmount)} USDC` : `${icon.wallet(18)}Connect wallet to pay`}</button>
              <div id="pay-msg" style="margin-top:12px"></div>
              <p class="faint" style="font-size:12px;margin:14px 0 0;text-align:center">${net.token ? "One signature and one transaction" : "One transaction"} on ${esc(net.name)}. Funds go directly to the payee.${net.testnet ? ` Need test USDC? <a href="https://faucet.circle.com" target="_blank" rel="noopener" class="linkish">faucet.circle.com</a>` : ""}</p>`
            : inv.status === "paid" ? `
              <div style="display:flex;gap:12px;align-items:center"><span style="width:44px;height:44px;border-radius:50%;background:var(--green-soft);color:var(--green);display:grid;place-items:center;flex:none">${icon.check(22)}</span><div><b style="font-size:17px">Paid in full</b><div class="muted" style="font-size:13px">${money(inv.paid)} USDC settled on ${esc(net.name)}</div></div></div>
              ${lastPaidTx ? `<div class="note ok" style="margin-top:16px">${icon.check(16)}<span>Thank you. Your payment is confirmed and a receipt is being sealed on Walrus.</span></div>` : ""}`
            : `<div style="display:flex;gap:12px;align-items:center"><span style="width:44px;height:44px;border-radius:50%;background:var(--red-soft);color:var(--red);display:grid;place-items:center;flex:none">${icon.x(20)}</span><div><b style="font-size:17px">Voided</b><div class="muted" style="font-size:13px">This invoice was cancelled by the issuer and can't be paid.</div></div></div>`}
          </div>
          <div class="card proof">
            <h3>Record <a class="linkish" style="text-transform:none;letter-spacing:0;font-weight:500;font-size:12.5px" href="/verify/${inv.code}" data-link>Verify independently →</a></h3>
            <div class="timeline">
              ${inv.revisions.map((r: any, i: number) => `<div class="tl${r.morse ? "" : " pending"}">
                <b>${r.kind === "invoice" ? "Invoice sealed" : r.kind === "receipt" ? "Payment receipt" : "Void notice"}</b>
                <small>${date(r.createdAt, true)} · ${r.morse ? `Morse revision #${r.morse.revisionId}` : "recording on Sui…"}</small>
                <a href="${store.aggregator}/v1/blobs/${r.blob.blobId}" target="_blank" rel="noopener" class="mono">Walrus ${shortId(r.blob.blobId)}</a>
                ${r.morse ? ` · <a href="${store.suiscan}/tx/${r.morse.digest}" target="_blank" rel="noopener" class="mono">Sui ${shortId(r.morse.digest)}</a>` : ""}
                ${i === 0 && inv.morse.state === "error" ? `<small style="color:var(--red)">Anchoring failed: ${esc(inv.morse.error)}</small>` : ""}
              </div>`).join("")}
              ${inv.payments.map((p: any) => `<div class="tl"><b>${money(p.amount)} USDC paid</b><small>${p.timestamp ? date(p.timestamp * 1000, true) : ""} · from <span class="mono">${short(p.payer)}</span></small><a href="${net.explorer}/tx/${p.txHash}" target="_blank" rel="noopener" class="mono">${esc(net.name)} ${shortId(p.txHash)}</a></div>`).join("")}
            </div>
            <div style="margin-top:16px">
              <div class="kv"><span>Invoice ID</span><span class="mono" title="${inv.invoiceId}">${shortId(inv.invoiceId)}</span></div>
              <div class="kv"><span>Morse entry</span><span>${inv.morse.entryId != null ? `#${inv.morse.entryId} in "invoices"` : "pending"}</span></div>
              <div class="kv"><span>Network</span><span>${esc(net.name)}</span></div>
              <div class="kv"><span>Settlement</span><a href="${net.explorer}/address/${inv.doc.settlement.contract}" target="_blank" rel="noopener" class="mono">${short(inv.doc.settlement.contract)}</a></div>
            </div>
          </div>
        </div>
      </div>
    </div>`);
    $("#print")!.onclick = () => window.print();
    $("#share")!.onclick = () => shareModal(inv);
    $("#void")?.addEventListener("click", () => {
      modal(`<h2>Void this ${inv.kind === "link" ? "link" : "invoice"}?</h2><p>A void notice is appended to the record on Walrus. The original stays on record, and nobody can pay it after this.</p><div class="field"><label>Reason <small>optional</small></label><input id="reason" maxlength="300" placeholder="Issued in error"></div><div style="display:flex;gap:10px;margin-top:18px"><button class="btn ghost block" id="no">Keep it</button><button class="btn block" id="yes" style="--bg:var(--red)">Void</button></div>`, (el, close) => {
        $("#no", el)!.onclick = close;
        $("#yes", el)!.onclick = async () => {
          const b = $<HTMLButtonElement>("#yes", el)!; b.disabled = true; b.innerHTML = `<span class="spin"></span>Voiding…`;
          try { inv = await api(`/api/invoices/${inv.code}/void`, { method: "POST", body: { reason: $<HTMLInputElement>("#reason", el)!.value } }); close(); toast("Voided. Notice sealed on Walrus"); draw(); }
          catch (e: any) { toast(e.message, true); b.disabled = false; b.textContent = "Void"; }
        };
      });
    });
    $("#pay")?.addEventListener("click", () => pay(payAmount));
  };

  const step = (n: number, state: "run" | "done" | "on") => {
    const el = $(`.pay-step[data-s="${n}"]`); if (!el) return;
    el.classList.remove("run", "done", "on"); el.classList.add(state);
    if (state === "done") el.querySelector(".b")!.innerHTML = icon.check(13);
  };
  const msg = (html: string) => { const m = $("#pay-msg"); if (m) m.innerHTML = html; };

  async function pay(amount: string) {
    const btn = $<HTMLButtonElement>("#pay")!;
    try {
      btn.disabled = true;
      if (!connected()) {
        step(1, "run");
        await connect(chooseWallet);
      }
      step(1, "done"); step(2, "on");
      const who = connected()!;
      const bal = await usdcBalance(net, who).catch(() => null);
      if (bal !== null && Number(bal) < Number(amount) + (net.token ? 0 : 0.01)) {
        msg(`<div class="note warn">${icon.alert(16)}<span>This wallet has ${money(bal)} USDC on ${esc(net.name)}. ${net.testnet ? `Get test USDC at <a href="https://faucet.circle.com" target="_blank" rel="noopener">faucet.circle.com</a> (choose ${esc(net.name)}), then try again.` : `Add USDC on ${esc(net.name)} to this wallet, then try again.`}</span></div>`);
        btn.disabled = false; btn.textContent = `Pay ${money(amount)} USDC`;
        return;
      }
      if (!(await canPayFees(net, who).catch(() => true))) {
        const coin = esc(net.native.symbol);
        msg(`<div class="note warn">${icon.alert(16)}<span>This wallet needs a little ${coin} on ${esc(net.name)} for the network fee. ${net.testnet ? `Get free test ${coin} at <a href="https://core.app/tools/testnet-faucet/" target="_blank" rel="noopener">core.app</a>, then try again.` : "Add some, then try again."}</span></div>`);
        btn.disabled = false; btn.textContent = `Pay ${money(amount)} USDC`;
        return;
      }
      msg("");
      btn.innerHTML = `<span class="spin"></span>Approve ${esc(net.name)} in your wallet…`;
      msg(`<div class="note info">${icon.wallet(16)}<span>If your wallet asks to add or switch to ${esc(net.name)}, approve it. Then confirm the payment.</span></div>`);
      await ensureNetwork(net);
      msg(net.token ? `<div class="note info">${icon.wallet(16)}<span>Your wallet asks twice: first to sign for ${money(amount)} USDC, which is free, then to send the payment.</span></div>` : "");
      btn.innerHTML = `<span class="spin"></span>Confirm in your wallet…`;
      step(2, "run");
      const hash = await payInvoice(net, { invoiceId: inv.invoiceId, payee: inv.payee, blobId: inv.revisions[0].blob.blobId, amount });
      btn.innerHTML = `<span class="spin"></span>Settling on ${esc(net.name)}…`;
      msg(`<div class="note info">${icon.clock(16)}<span>Submitted. <a href="${net.explorer}/tx/${hash}" target="_blank" rel="noopener">View on the explorer</a></span></div>`);
      await waitForReceipt(net, hash);
      step(2, "done"); step(3, "run");
      btn.innerHTML = `<span class="spin"></span>Sealing receipt on Walrus…`;
      inv = await api(`/api/invoices/${inv.code}/settle`, { method: "POST", body: { txHash: hash } });
      lastPaidTx = hash;
      toast("Payment confirmed. Receipt sealed on Walrus");
      draw();
      if (inv.doc.reusable) msg(`<div class="note ok">${icon.check(16)}<span>Payment received. <a href="${net.explorer}/tx/${hash}" target="_blank" rel="noopener">View transaction</a> · receipt added to the record.</span></div>`);
    } catch (e: any) {
      walletError(e);
      btn.disabled = false;
      btn.textContent = connected() ? `Pay ${money(amount)} USDC` : "Connect wallet to pay";
      ["1", "2", "3"].forEach((n) => { const el = $(`.pay-step[data-s="${n}"]`); el?.classList.remove("run"); });
    }
  }

  draw();
  // Keep the page live while anchoring or awaiting payment.
  const timer = setInterval(async () => {
    if (document.hidden || document.querySelector(".overlay") || $("#pay")?.hasAttribute("disabled")) return;
    const pending = inv.revisions.some((r: any) => !r.morse) && inv.morse.state !== "error";
    const waiting = inv.status === "open" || inv.status === "partial";
    if (!pending && !waiting) return;
    try {
      const n = await api(`/api/invoices/${inv.code}`);
      if (JSON.stringify([n.status, n.paid, n.revisions.map((r: any) => !!r.morse), n.morse.entryId]) !== JSON.stringify([inv.status, inv.paid, inv.revisions.map((r: any) => !!r.morse), inv.morse.entryId])) { inv = n; draw(); }
    } catch {}
  }, 6000);
  cleanup.push(() => clearInterval(timer));
}

// ---------------------------------------------------------------- verify
async function verifyPage({ code }: Record<string, string>) {
  shell(`<div class="wrap page">
    <div class="verify-hero">
      <span class="eyebrow">Independent verification</span>
      <h1>Check a document against the chain.</h1>
      <p class="muted" style="max-width:560px;margin:0 auto">Vellum re-reads the Morse entry from Sui, downloads every revision from Walrus and hashes it, and re-checks each payment on the network it settled on. The result doesn't depend on Vellum's own records.</p>
      <form class="verify-form" id="vf"><input class="input" id="vc" placeholder="VLM-XXXX-XXXX" value="${esc(code || "")}" maxlength="13" spellcheck="false"><button class="btn lg">Verify</button></form>
    </div>
    <div id="vres"></div>
  </div>`);
  $("#vf")!.addEventListener("submit", (e) => {
    e.preventDefault();
    const c = $<HTMLInputElement>("#vc")!.value.trim().toUpperCase();
    if (!/^VLM-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(c)) { toast("Enter a code like VLM-8K2Q-T7NA", true); return; }
    go(`/verify/${c}`);
  });
  if (!code) return;
  const res = $("#vres")!;
  res.innerHTML = `<div class="card checks"><div class="verdict"><div class="seal" style="background:var(--paper-2)"><span class="spin" style="width:22px;height:22px;border:2px solid var(--muted);border-right-color:transparent;border-radius:50%;animation:spin .7s linear infinite"></span></div><div><h3>Verifying ${esc(code)}…</h3><span class="muted" style="font-size:13px">Reading Sui, Walrus and the settlement network</span></div></div></div>`;
  try {
    const [v, inv] = await Promise.all([api(`/api/verify/${code}`), api(`/api/invoices/${code}?sync=0`)]);
    const seal = v.verdict === "verified" ? ["var(--green-soft)", "var(--green)", icon.shield(26), "Verified", "Every revision matches its hash on Walrus and its Morse entry on Sui, and every payment checks out onchain."]
      : v.verdict === "pending" ? ["var(--amber-soft)", "var(--amber)", icon.clock(26), "Verification pending", "Some records are still being anchored. Check again in a few seconds."]
      : ["var(--red-soft)", "var(--red)", icon.alert(26), "Verification failed", "At least one check didn't match. See the details below."];
    res.innerHTML = `<div class="card checks">
      <div class="verdict"><div class="seal" style="background:${seal[0]};color:${seal[1]}">${seal[2]}</div><div style="flex:1"><h3>${seal[3]}</h3><span class="muted" style="font-size:13px">${seal[4]}</span></div><a class="btn sm ghost" href="/i/${code}" data-link>Open document</a></div>
      <div style="padding:16px 22px;border-bottom:1px solid var(--line);display:flex;gap:26px;flex-wrap:wrap;font-size:13.5px">
        <span><span class="muted">Document</span> <b>${esc(inv.doc.title)}</b></span>
        <span><span class="muted">Issuer</span> <b>${esc(inv.doc.issuer.name)}</b></span>
        <span><span class="muted">Total</span> <b>${money(inv.total)} USDC</b></span>
        <span><span class="muted">Status</span> <b>${statusOf(inv).label}</b></span>
      </div>
      ${v.checks.map((c: any, i: number) => `<div class="check-row" style="animation-delay:${i * 90}ms">
        <span class="st ${c.ok === true ? "ok" : c.ok === false ? "bad" : "wait"}">${c.ok === true ? icon.check(16) : c.ok === false ? icon.x(15) : icon.clock(15)}</span>
        <div><b>${esc(c.label)}</b><small class="mono">${esc(c.detail)}</small></div>
        ${c.link ? `<a class="icon-btn" href="${esc(c.link)}" target="_blank" rel="noopener" title="Open source">${icon.ext(15)}</a>` : "<span></span>"}
      </div>`).join("")}
      <div style="padding:14px 22px;color:var(--faint);font-size:12px">Checked ${date(v.checkedAt, true)}</div>
    </div>`;
  } catch (e: any) {
    res.innerHTML = `<div class="card checks"><div class="empty"><h3>Couldn't verify</h3><p>${esc(e.message)}</p></div></div>`;
  }
}

// ---------------------------------------------------------------- boot
config().then((c) => (cfg = c)).catch(() => {});
render();
