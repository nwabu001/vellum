// Vellum API: Cloudflare Worker + a single Durable Object ("Ledger") that is the
// strongly consistent index and the serialized writer for Sui/Morse anchoring.
import { DurableObject } from "cloudflare:workers";
import { createPublicClient, createWalletClient, defineChain, http, verifyMessage, getAddress, isAddress, parseUnits, formatUnits, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { uploadBlob, anchorNewEntry, anchorRevision, readEntry, describe, publicationFor, STORAGE, type SuiNet, type StoredBlob } from "./morse";
import { NETWORKS, netOf, invoiceIdOf, paymentsInTx, scanPayments, blockNumber, blockTimestamp, rpc, payMethod, paidEvent, type Net, type NetworkId, type Payment } from "./arc";
import { AGENT_ABI, METHOD, TIMEOUT_SECONDS, PaymentError, b64, checkPayment, type PaymentRequired, type Requirements, type Settlement } from "./x402";

export interface Env {
  LEDGER: DurableObjectNamespace<Ledger>;
  ASSETS: Fetcher;
  SUI_PRIVATE_KEY: string;
  SUI_ADDRESS: string;
  MORSE_PUBLICATION_ID: string;
  MORSE_PUBLISHER_CAP_ID: string;
  MORSE_PUBLICATION_ID_MAINNET?: string;
  MORSE_PUBLISHER_CAP_ID_MAINNET?: string;
  SESSION_SECRET: string;
  SETTLEMENT_CONTRACT: string;
  SETTLEMENT_CONTRACT_MAINNET?: string;
  SETTLEMENT_CONTRACT_FUJI?: string;
  SETTLEMENT_CONTRACT_UNICHAIN_SEPOLIA?: string;
  SETTLEMENT_CONTRACT_GOAT_TESTNET3?: string;
  /** Pays the network fee when it submits agents' signed payments. Holds gas only. Agent payments stay off without it. */
  AGENT_RELAYER_KEY?: string;
  /** Optional: another RPC address for GOAT, such as a local fork. */
  GOAT_RPC?: string;
}

// ---------------------------------------------------------------- types
type Kind = "invoice" | "link";
type Status = "open" | "partial" | "paid" | "void" | "active";

interface Party { name: string; email?: string; address?: string; taxId?: string }
interface LineItem { description: string; quantity: string; unitPrice: string; amount: string }

interface InvoiceDoc {
  schema: "vellum.invoice/1";
  kind: Kind;
  code: string;
  invoiceId: Hex;
  number?: string;
  title: string;
  issuer: Party & { wallet: string };
  client?: Party;
  items: LineItem[];
  currency: "USDC";
  subtotal: string;
  discountPct: string;
  discount: string;
  taxPct: string;
  tax: string;
  total: string;
  reusable: boolean;
  issueDate: string;
  dueDate?: string;
  notes?: string;
  terms?: string;
  settlement: { network: NetworkId; chainId: number; contract: string; payee: string; token?: string; method: string; agentFeeBps?: number };
  storage: { network: string; via: "morse"; publication: string; collection: "invoices" };
  createdAt: string;
}

interface Revision { kind: "invoice" | "receipt" | "void"; blob: StoredBlob & { sha256: string }; morse?: { revisionId: number; digest: string }; createdAt: string; payments?: string[] }

interface Rec {
  code: string;
  invoiceId: Hex;
  network?: NetworkId; // absent on records made before mainnet support (= arc-testnet)
  issuer: string;
  payee: string;
  kind: Kind;
  status: Status;
  total: string;
  totalWei: string;
  paidWei: string;
  sales: number;
  doc: InvoiceDoc;
  payments: Payment[];
  revisions: Revision[];
  morse: { entryId: number | null; state: "pending" | "anchored" | "error"; error?: string };
  createdAt: number;
  createdBlock: string;
  scannedTo: string;
  lastScan: number;
}

// ---------------------------------------------------------------- helpers
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }
const bad = (m: string) => new HttpError(400, m);

const enc = new TextEncoder();
async function sha256Hex(bytes: Uint8Array) {
  const h = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function hmac(secret: string, data: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}
const ALPH = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function newCode() {
  const r = crypto.getRandomValues(new Uint8Array(8));
  const s = [...r].map((b) => ALPH[b % 32]).join("");
  return `VLM-${s.slice(0, 4)}-${s.slice(4)}`;
}
const str = (v: unknown, max: number, field: string, required = false): string | undefined => {
  if (v === undefined || v === null || v === "") { if (required) throw bad(`${field} is required`); return undefined; }
  if (typeof v !== "string") throw bad(`${field} must be text`);
  const t = v.trim();
  if (required && !t) throw bad(`${field} is required`);
  if (t.length > max) throw bad(`${field} is too long (max ${max})`);
  return t || undefined;
};
const dec = (v: unknown, dp: number, field: string): bigint => {
  const s = String(v ?? "").trim();
  if (!/^\d{1,12}(\.\d+)?$/.test(s)) throw bad(`${field} must be a positive number`);
  const [i, f = ""] = s.split(".");
  if (f.length > dp) throw bad(`${field} allows at most ${dp} decimals`);
  return BigInt(i + f.padEnd(dp, "0"));
};
const fmt6 = (micro: bigint) => {
  const s = formatUnits(micro, 6);
  const [i, f = ""] = s.split(".");
  return `${i}.${f.padEnd(2, "0")}`;
};
const party = (p: any, field: string, requireName: boolean): Party | undefined => {
  if (!p || typeof p !== "object") { if (requireName) throw bad(`${field} name is required`); return undefined; }
  const name = str(p.name, 120, `${field} name`, requireName);
  if (!name) return undefined;
  const email = str(p.email, 160, `${field} email`);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad(`${field} email looks invalid`);
  return { name, email, address: str(p.address, 400, `${field} address`), taxId: str(p.taxId, 60, `${field} tax ID`) };
};

function publicView(r: Rec) {
  return {
    code: r.code, invoiceId: r.invoiceId, network: r.network || r.doc.settlement?.network || "arc-testnet", issuer: r.issuer, payee: r.payee, kind: r.kind, status: r.status,
    total: r.total, paid: fmt18(r.paidWei), sales: r.sales, doc: r.doc, payments: r.payments,
    revisions: r.revisions, morse: r.morse, createdAt: r.createdAt,
  };
}
const fmt18 = (wei: string) => {
  const s = formatUnits(BigInt(wei), 18);
  const [i, f = ""] = s.split(".");
  return `${i}.${(f.slice(0, 6)).padEnd(2, "0")}`.replace(/(\.\d\d\d*?)0+$/, "$1");
};

// ---------------------------------------------------------------- Durable Object
export class Ledger extends DurableObject<Env> {
  sql: SqlStorage;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS invoices (code TEXT PRIMARY KEY, issuer TEXT NOT NULL, created INTEGER NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS invoices_issuer ON invoices(issuer, created DESC)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS profiles (address TEXT PRIMARY KEY, data TEXT NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS nonces (nonce TEXT PRIMARY KEY, address TEXT NOT NULL, expires INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL, rev INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next INTEGER NOT NULL, error TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS agent_payments (code TEXT PRIMARY KEY, tx TEXT NOT NULL, until INTEGER NOT NULL)`);
    if (env.GOAT_RPC) NETWORKS["goat-testnet3"].rpc = [env.GOAT_RPC];
  }

  // ---------- networks
  /** A network without a contract configured is switched off everywhere. */
  contractOn(net: Net): string | undefined {
    return {
      "arc-testnet": this.env.SETTLEMENT_CONTRACT,
      "arc-mainnet": this.env.SETTLEMENT_CONTRACT_MAINNET,
      "avalanche-fuji": this.env.SETTLEMENT_CONTRACT_FUJI,
      "unichain-sepolia": this.env.SETTLEMENT_CONTRACT_UNICHAIN_SEPOLIA,
      "goat-testnet3": this.env.SETTLEMENT_CONTRACT_GOAT_TESTNET3,
    }[net.id];
  }
  contractFor(net: Net): string {
    const c = this.contractOn(net);
    if (!c) throw bad(`${net.name} is not available yet`);
    return c;
  }
  netFor(r: Rec): Net { return netOf(r.network || r.doc.settlement?.network); }
  /** Storage follows settlement: mainnet invoices live on Walrus/Sui mainnet. */
  suiFor(net: Net): SuiNet {
    return !net.testnet && this.env.MORSE_PUBLICATION_ID_MAINNET ? "mainnet" : "testnet";
  }
  suiOf(r: Rec): SuiNet { return r.doc.storage?.network === "walrus-mainnet" ? "mainnet" : "testnet"; }

  // Every mainnet Sui transaction is signed by one wallet and spends its gas coins,
  // so they run one at a time: two at once could lock a coin until the epoch ends.
  private suiQueue: Promise<unknown> = Promise.resolve();
  serial<T>(net: SuiNet, fn: () => Promise<T>): Promise<T> {
    if (net !== "mainnet") return fn();
    const run = this.suiQueue.then(fn, fn);
    this.suiQueue = run.catch(() => {});
    return run;
  }
  upload(net: SuiNet, bytes: Uint8Array): Promise<StoredBlob> {
    return this.serial(net, () => uploadBlob(this.env, this.env.SUI_ADDRESS, bytes, net));
  }

  // ---------- storage
  get(code: string): Rec | null {
    const row = this.sql.exec(`SELECT data FROM invoices WHERE code = ?`, code).toArray()[0];
    return row ? (JSON.parse(row.data as string) as Rec) : null;
  }
  put(r: Rec) {
    this.sql.exec(`INSERT OR REPLACE INTO invoices (code, issuer, created, status, data) VALUES (?, ?, ?, ?, ?)`, r.code, r.issuer, r.createdAt, r.status, JSON.stringify(r));
  }

  async fetch(req: Request): Promise<Response> {
    try {
      return await this.route(req);
    } catch (e: any) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: describe(e) }, 500);
    }
  }

  async auth(req: Request): Promise<string> {
    const h = req.headers.get("authorization") || "";
    const tok = h.replace(/^Bearer\s+/i, "");
    const [addr, exp, sig] = tok.split(".");
    if (!addr || !exp || !sig) throw new HttpError(401, "Sign in with your wallet to continue");
    if (Number(exp) < Date.now()) throw new HttpError(401, "Session expired, sign in again");
    if ((await hmac(this.env.SESSION_SECRET, `${addr}.${exp}`)) !== sig) throw new HttpError(401, "Invalid session");
    return getAddress(addr);
  }

  async route(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const p = url.pathname.replace(/\/+$/, "");
    const m = req.method;
    let mm: RegExpMatchArray | null;

    if (p === "/api/config" && m === "GET") return json(this.config());
    if (p === "/api/stats" && m === "GET") return json(this.stats());

    if (p === "/api/auth/nonce" && m === "POST") {
      const { address } = (await req.json()) as any;
      if (!isAddress(address)) throw bad("Invalid wallet address");
      const nonce = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
      const issued = new Date().toISOString();
      this.sql.exec(`DELETE FROM nonces WHERE expires < ?`, Date.now());
      this.sql.exec(`INSERT INTO nonces (nonce, address, expires) VALUES (?, ?, ?)`, nonce, getAddress(address), Date.now() + 10 * 60_000);
      const message = `Sign in to Vellum\n\nThis request proves you own this wallet. It costs nothing and sends no transaction.\n\nWallet: ${getAddress(address)}\nNonce: ${nonce}\nIssued: ${issued}`;
      return json({ message, nonce });
    }
    if (p === "/api/auth/verify" && m === "POST") {
      const { address, message, signature } = (await req.json()) as any;
      if (!isAddress(address)) throw bad("Invalid wallet address");
      const nonce = /Nonce: (\w+)/.exec(String(message))?.[1];
      const row = nonce && this.sql.exec(`SELECT address, expires FROM nonces WHERE nonce = ?`, nonce).toArray()[0];
      if (!row || (row.address as string) !== getAddress(address) || (row.expires as number) < Date.now()) throw new HttpError(401, "Sign-in request expired, try again");
      const ok = await verifyMessage({ address: getAddress(address), message, signature });
      if (!ok) throw new HttpError(401, "Signature does not match this wallet");
      this.sql.exec(`DELETE FROM nonces WHERE nonce = ?`, nonce);
      const exp = Date.now() + 7 * 24 * 3600_000;
      const addr = getAddress(address);
      return json({ token: `${addr}.${exp}.${await hmac(this.env.SESSION_SECRET, `${addr}.${exp}`)}`, address: addr, expires: exp });
    }

    if (p === "/api/me" && m === "GET") {
      const addr = await this.auth(req);
      const row = this.sql.exec(`SELECT data FROM profiles WHERE address = ?`, addr).toArray()[0];
      return json({ address: addr, profile: row ? JSON.parse(row.data as string) : null });
    }
    if (p === "/api/me" && m === "PUT") {
      const addr = await this.auth(req);
      const b = (await req.json()) as any;
      const prof = party(b, "Business", true)!;
      this.sql.exec(`INSERT OR REPLACE INTO profiles (address, data) VALUES (?, ?)`, addr, JSON.stringify(prof));
      return json({ address: addr, profile: prof });
    }

    if (p === "/api/invoices" && m === "GET") {
      const addr = await this.auth(req);
      const rows = this.sql.exec(`SELECT data FROM invoices WHERE issuer = ? ORDER BY created DESC LIMIT 500`, addr).toArray();
      return json({ invoices: rows.map((r) => publicView(JSON.parse(r.data as string))) });
    }
    if (p === "/api/invoices" && m === "POST") {
      const addr = await this.auth(req);
      return json(await this.create(addr, (await req.json()) as any), 201);
    }

    if ((mm = p.match(/^\/api\/invoices\/(VLM-[0-9A-Z]{4}-[0-9A-Z]{4})$/)) && m === "GET") {
      let r = this.get(mm[1]);
      if (!r) throw new HttpError(404, "No invoice with this code");
      if (url.searchParams.get("sync") !== "0") r = await this.sync(r);
      return json(publicView(r));
    }
    if ((mm = p.match(/^\/api\/invoices\/(VLM-[0-9A-Z]{4}-[0-9A-Z]{4})\/settle$/)) && m === "POST") {
      const { txHash } = (await req.json()) as any;
      if (!/^0x[0-9a-fA-F]{64}$/.test(String(txHash))) throw bad("Invalid transaction hash");
      return json(publicView(await this.settle(mm[1], txHash)));
    }
    if ((mm = p.match(/^\/api\/invoices\/(VLM-[0-9A-Z]{4}-[0-9A-Z]{4})\/void$/)) && m === "POST") {
      const addr = await this.auth(req);
      const { reason } = (await req.json().catch(() => ({}))) as any;
      return json(publicView(await this.void(mm[1], addr, str(reason, 300, "Reason"))));
    }
    if ((mm = p.match(/^\/api\/verify\/(VLM-[0-9A-Z]{4}-[0-9A-Z]{4})$/)) && m === "GET") {
      return json(await this.verify(mm[1]));
    }
    if ((mm = p.match(/^\/api\/x402\/invoices\/(VLM-[0-9A-Z]{4}-[0-9A-Z]{4})$/)) && (m === "GET" || m === "POST")) {
      return this.x402(mm[1], `${url.origin}${p}`, req.headers.get("payment-signature"));
    }
    throw new HttpError(404, "Not found");
  }

  // ---------- agent payments (x402)
  /** What an agent must sign to pay the rest of this invoice. */
  requirements(r: Rec, net: Net): Requirements {
    const due = (BigInt(r.totalWei) - BigInt(r.paidWei)) / 10n ** BigInt(18 - net.token!.decimals);
    return {
      scheme: "exact", network: `eip155:${net.chainId}`, amount: due.toString(), asset: net.token!.address, payTo: r.doc.settlement.contract, maxTimeoutSeconds: TIMEOUT_SECONDS,
      extra: { assetTransferMethod: METHOD, paymentFlow: "upfront", name: net.token!.name, version: net.token!.version, invoiceId: r.invoiceId, payee: r.payee, documentBlobId: r.revisions[0].blob.blobId, feeBps: net.agents!.feeBps },
    };
  }
  /** Every payment recorded up to the newest block, or an error. Nothing is charged on a stale balance. */
  async syncNow(r: Rec, net: Net): Promise<Rec> {
    const { payments, scannedTo, caughtUp } = await scanPayments(net, r.doc.settlement.contract, r.invoiceId, r.payee, BigInt(r.scannedTo) + 1n, 40);
    const fresh = this.get(r.code)!;
    fresh.scannedTo = scannedTo.toString();
    fresh.lastScan = Date.now();
    this.put(fresh);
    const done = payments.length ? await this.record(fresh, payments) : fresh;
    if (!caughtUp) throw new HttpError(503, "Still catching up with the network. Try again in a few seconds");
    return done;
  }

  // One wallet submits every agent payment, so they run one at a time: nonces stay in order
  // and two agents can't both pay the same invoice.
  private agentQueue: Promise<unknown> = Promise.resolve();
  async x402(code: string, url: string, header: string | null): Promise<Response> {
    const r = this.get(code);
    if (!r) throw new HttpError(404, "No invoice with this code");
    const net = this.netFor(r);
    if (!net.agents || !this.env.AGENT_RELAYER_KEY) throw new HttpError(404, "Agents can't pay this invoice");
    if (r.doc.reusable) throw new HttpError(404, "Agents can't pay reusable links yet");
    if (!header) return this.x402Reply(await this.syncNow(r, net), net, url);
    const run = this.agentQueue.then(() => this.x402Settle(code, net, url, header));
    this.agentQueue = run.catch(() => {});
    return run;
  }

  x402Reply(r: Rec, net: Net, url: string, s?: Settlement): Response {
    const headers: Record<string, string> = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
    if (s) headers["payment-response"] = b64(s);
    if (r.status === "void") return new Response(JSON.stringify({ error: "This invoice was voided" }), { status: 410, headers });
    if (r.status === "paid") return new Response(JSON.stringify(publicView(r)), { status: 200, headers });
    const need: PaymentRequired = {
      x402Version: 2, error: s ? s.errorMessage || s.errorReason : "PAYMENT-SIGNATURE header is required",
      resource: { url, description: `Invoice ${r.code}`, mimeType: "application/json", serviceName: "Vellum" },
      accepts: [this.requirements(r, net)],
    };
    headers["payment-required"] = b64(need);
    return new Response(JSON.stringify({ ...need, invoice: publicView(r) }), { status: 402, headers });
  }

  async x402Settle(code: string, net: Net, url: string, header: string): Promise<Response> {
    const network = `eip155:${net.chainId}`;
    const fail = (r: Rec, errorReason: string, errorMessage: string, transaction = "", payer?: string) =>
      this.x402Reply(r, net, url, { success: false, errorReason, errorMessage, transaction, network, payer });
    const chain = defineChain({ id: net.chainId, name: net.name, nativeCurrency: net.native, rpcUrls: { default: { http: net.rpc } } });
    const transport = http(net.rpc[0], { timeout: 15_000 });
    const pub = createPublicClient({ chain, transport, pollingInterval: 1000 });

    // A payment sent earlier whose result never came back: settle that question before charging again.
    const open = this.sql.exec(`SELECT tx, until FROM agent_payments WHERE code = ?`, code).toArray()[0];
    if (open) {
      const mined = await pub.getTransactionReceipt({ hash: open.tx as Hex }).catch(() => null);
      if (!mined && Date.now() < (open.until as number)) return fail(this.get(code)!, "settlement_pending", "An earlier payment is still being confirmed", open.tx as string);
      this.sql.exec(`DELETE FROM agent_payments WHERE code = ?`, code);
    }
    let r = await this.syncNow(this.get(code)!, net);
    if (r.status === "paid" || r.status === "void") return this.x402Reply(r, net, url);

    let pay: Awaited<ReturnType<typeof checkPayment>>;
    try { pay = await checkPayment(header, this.requirements(r, net)); }
    catch (e) { if (e instanceof PaymentError) return fail(r, e.reason, e.message); throw e; }

    const account = privateKeyToAccount(this.env.AGENT_RELAYER_KEY as Hex);
    const call = { account, address: r.doc.settlement.contract as Hex, abi: AGENT_ABI, functionName: "payWithAuthorization", args: pay.args } as const;
    try { await pub.simulateContract(call); }
    catch (e: any) { return fail(r, "invalid_transaction_state", `The payment would fail: ${String(e.shortMessage || e.message).split("\n")[0].slice(0, 160)}. Check the balance`, "", pay.payer); }
    const hash = await createWalletClient({ account, chain, transport }).writeContract({ ...call, chain });
    this.sql.exec(`INSERT OR REPLACE INTO agent_payments (code, tx, until) VALUES (?, ?, ?)`, code, hash, pay.validBefore * 1000 + 60_000);
    const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 60_000 }).catch(() => null);
    if (!receipt) return fail(r, "settlement_pending", "The payment was sent and is still being confirmed", hash, pay.payer);
    this.sql.exec(`DELETE FROM agent_payments WHERE code = ?`, code);
    if (receipt.status !== "success") return fail(r, "invalid_transaction_state", "The payment failed on the network. Nothing was charged", hash, pay.payer);
    r = await this.settle(code, hash);
    return this.x402Reply(r, net, url, { success: true, transaction: hash, network, payer: pay.payer, amount: pay.args[3].amount.toString() });
  }

  config() {
    const networks: Record<string, unknown> = {};
    for (const n of Object.values(NETWORKS)) {
      const contract = this.contractOn(n);
      const sui = this.suiFor(n);
      if (contract) networks[n.id] = { id: n.id, name: n.name, chainId: n.chainId, rpc: n.rpc[0], explorer: n.explorer, contract, testnet: n.testnet, native: n.native, token: n.token, swap: n.swap, agents: this.env.AGENT_RELAYER_KEY ? n.agents : undefined, faucet: n.faucet,
        storage: { sui, aggregator: STORAGE[sui].aggregator, suiscan: STORAGE[sui].suiscan, publication: publicationFor(this.env, sui).publicationId, epochs: STORAGE[sui].epochs } };
    }
    return {
      networks, defaultNetwork: this.env.SETTLEMENT_CONTRACT_MAINNET ? "arc-mainnet" : "arc-testnet",
      aggregator: STORAGE.testnet.aggregator, suiscan: STORAGE.testnet.suiscan, publication: this.env.MORSE_PUBLICATION_ID,
      signer: this.env.SUI_ADDRESS, epochs: STORAGE.testnet.epochs,
    };
  }

  stats() {
    const c = this.sql.exec(`SELECT COUNT(*) AS n FROM invoices`).one().n as number;
    const paid = this.sql.exec(`SELECT data FROM invoices WHERE status IN ('paid','partial','active')`).toArray();
    let wei = 0n, payments = 0, revisions = 0;
    // The home page shows these as "settled on Arc", so other networks stay out.
    for (const row of paid) { const r = JSON.parse(row.data as string) as Rec; if (this.netFor(r).token) continue; wei += BigInt(r.paidWei); payments += r.payments.length; }
    for (const row of this.sql.exec(`SELECT data FROM invoices`).toArray()) revisions += (JSON.parse(row.data as string) as Rec).revisions.length;
    return { invoices: c, settled: fmt18(wei.toString()), payments, documents: revisions };
  }

  // ---------- create
  async create(addr: string, b: any) {
    const kind: Kind = b.kind === "link" ? "link" : "invoice";
    if (b.network !== undefined && !Object.hasOwn(NETWORKS, String(b.network))) throw bad("Unknown network");
    const net = netOf(b.network);
    const contract = this.contractFor(net);
    const sui = this.suiFor(net);
    const issuerP = party(b.issuer, "Your business", true)!;
    const client = kind === "invoice" ? party(b.client, "Client", true) : party(b.client, "Client", false);
    const payee = b.payee ? String(b.payee) : addr;
    if (!isAddress(payee)) throw bad("Payout wallet is not a valid address");
    if (getAddress(payee) === "0x0000000000000000000000000000000000000000") throw bad("Payout wallet cannot be the zero address");
    const title = str(b.title, 140, "Title", true)!;
    if (!Array.isArray(b.items) || b.items.length === 0) throw bad("Add at least one line item");
    if (b.items.length > 60) throw bad("Too many line items (max 60)");
    let subtotal = 0n;
    const items: LineItem[] = b.items.map((it: any, i: number) => {
      const description = str(it.description, 240, `Item ${i + 1} description`, true)!;
      const q = dec(it.quantity ?? "1", 2, `Item ${i + 1} quantity`);
      if (q === 0n) throw bad(`Item ${i + 1} quantity must be above zero`);
      const price = dec(it.unitPrice, 6, `Item ${i + 1} price`);
      const amount = (price * q) / 100n;
      subtotal += amount;
      return { description, quantity: formatUnits(q, 2).replace(/\.0$/, ""), unitPrice: fmt6(price), amount: fmt6(amount) };
    });
    const discBps = dec(b.discountPct || "0", 2, "Discount");
    const taxBps = dec(b.taxPct || "0", 2, "Tax");
    if (discBps > 10000n) throw bad("Discount cannot exceed 100%");
    if (taxBps > 10000n) throw bad("Tax cannot exceed 100%");
    const discount = (subtotal * discBps) / 10000n;
    const tax = ((subtotal - discount) * taxBps) / 10000n;
    const total = subtotal - discount + tax;
    if (total < 10_000n) throw bad("Total must be at least 0.01 USDC");
    if (total > 10_000_000_000_000n) throw bad("Total is above the 10,000,000 USDC limit");
    const dueDate = str(b.dueDate, 10, "Due date");
    if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw bad("Due date must be YYYY-MM-DD");

    let code = newCode();
    while (this.get(code)) code = newCode();
    const invoiceId = invoiceIdOf(code);
    const now = new Date();
    const doc: InvoiceDoc = {
      schema: "vellum.invoice/1", kind, code, invoiceId,
      number: str(b.number, 40, "Invoice number"),
      title,
      issuer: { ...issuerP, wallet: addr },
      client,
      items, currency: "USDC",
      subtotal: fmt6(subtotal), discountPct: formatUnits(discBps, 2), discount: fmt6(discount),
      taxPct: formatUnits(taxBps, 2), tax: fmt6(tax), total: fmt6(total),
      reusable: kind === "link" && !!b.reusable,
      issueDate: now.toISOString().slice(0, 10), dueDate,
      notes: str(b.notes, 1200, "Notes"), terms: str(b.terms, 600, "Terms"),
      settlement: { network: net.id, chainId: net.chainId, contract, payee: getAddress(payee), ...(net.token ? { token: net.token.address } : {}), ...(net.agents ? { agentFeeBps: net.agents.feeBps } : {}), method: payMethod(net) },
      storage: { network: STORAGE[sui].walrusNetwork, via: "morse", publication: publicationFor(this.env, sui).publicationId, collection: "invoices" },
      createdAt: now.toISOString(),
    };
    const bytes = enc.encode(JSON.stringify(doc, null, 2));
    const [blob, sha, head] = await Promise.all([this.upload(sui, bytes), sha256Hex(bytes), blockNumber(net)]);
    const rec: Rec = {
      code, invoiceId, network: net.id, issuer: addr, payee: getAddress(payee), kind,
      status: doc.reusable ? "active" : "open",
      total: doc.total, totalWei: parseUnits(doc.total, 18).toString(), paidWei: "0", sales: 0,
      doc, payments: [],
      revisions: [{ kind: "invoice", blob: { ...blob, sha256: sha }, createdAt: now.toISOString() }],
      morse: { entryId: null, state: "pending" },
      createdAt: now.getTime(), createdBlock: (head - 5n).toString(), scannedTo: (head - 5n).toString(), lastScan: Date.now(),
    };
    this.put(rec);
    await this.enqueue(code, 0);
    return publicView(rec);
  }

  // ---------- settlement
  async settle(code: string, txHash: string): Promise<Rec> {
    const r = this.get(code);
    if (!r) throw new HttpError(404, "No invoice with this code");
    const net = this.netFor(r);
    let found: Payment[] = [];
    for (let i = 0; i < 6; i++) {
      found = await paymentsInTx(net, r.doc.settlement.contract, txHash, r.invoiceId, r.payee);
      if (found.length) break;
      const receipt = await rpc(net, "eth_getTransactionReceipt", [txHash]);
      if (receipt) break; // mined but carries no matching payment
      await new Promise((res) => setTimeout(res, 1200));
    }
    if (!found.length) throw bad("This transaction does not pay this invoice");
    return this.record(r, found);
  }

  async sync(r: Rec): Promise<Rec> {
    if (r.status === "void" || r.status === "paid") return r;
    if (Date.now() - r.lastScan < 12_000) return r;
    try {
      const { payments, scannedTo } = await scanPayments(this.netFor(r), r.doc.settlement.contract, r.invoiceId, r.payee, BigInt(r.scannedTo) + 1n, this.netFor(r).token ? 12 : 6);
      const fresh = this.get(r.code)!;
      fresh.scannedTo = scannedTo.toString();
      fresh.lastScan = Date.now();
      this.put(fresh);
      if (payments.length) return await this.record(fresh, payments);
      return fresh;
    } catch (e) {
      console.warn("sync failed", e);
      return r;
    }
  }

  async record(r0: Rec, found: Payment[]): Promise<Rec> {
    const r = this.get(r0.code)!;
    const known = new Set(r.payments.map((p) => `${p.txHash}:${p.amountWei}:${p.payer}`));
    const net = this.netFor(r);
    const fresh = found.filter((p) => !known.has(`${p.txHash}:${p.amountWei}:${p.payer}`));
    if (!fresh.length) return r;
    for (const p of fresh) {
      if (net.agents && p.agentFee === undefined) {
        const same = await paymentsInTx(net, r.doc.settlement.contract, p.txHash, r.invoiceId, r.payee).catch(() => []);
        if (same[0]?.agentFee) p.agentFee = same[0].agentFee;
      }
      try { p.timestamp = await blockTimestamp(net, p.blockNumber); } catch { p.timestamp = Math.floor(Date.now() / 1000); }
    }
    r.payments.push(...fresh);
    const paid = r.payments.reduce((a, p) => a + BigInt(p.amountWei), 0n);
    r.paidWei = paid.toString();
    if (r.doc.reusable) {
      r.sales = r.payments.filter((p) => BigInt(p.amountWei) >= BigInt(r.totalWei)).length;
    } else if (r.status !== "void") {
      r.status = paid >= BigInt(r.totalWei) ? "paid" : "partial";
      r.sales = r.status === "paid" ? 1 : 0;
    }
    const receipt = {
      schema: "vellum.receipt/1",
      invoice: { code: r.code, invoiceId: r.invoiceId, title: r.doc.title, total: r.total, currency: "USDC", walrusBlobId: r.revisions[0].blob.blobId, sha256: r.revisions[0].blob.sha256 },
      issuer: { name: r.doc.issuer.name, wallet: r.issuer },
      payee: r.payee,
      status: r.status,
      paidTotal: fmt18(r.paidWei),
      payments: fresh.map((p) => ({ ...p, explorer: `${net.explorer}/tx/${p.txHash}` })),
      settlement: { network: net.id, chainId: net.chainId, contract: r.doc.settlement.contract, event: paidEvent(net) },
      issuedAt: new Date().toISOString(),
    };
    const bytes = enc.encode(JSON.stringify(receipt, null, 2));
    let rev: Revision | null = null;
    try {
      const blob = await this.upload(this.suiOf(r), bytes);
      rev = { kind: "receipt", blob: { ...blob, sha256: await sha256Hex(bytes) }, createdAt: receipt.issuedAt, payments: fresh.map((p) => p.txHash) };
      r.revisions.push(rev);
    } catch (e) {
      console.error("receipt upload failed", e);
    }
    this.put(r);
    if (rev) await this.enqueue(r.code, r.revisions.length - 1);
    return r;
  }

  async void(code: string, addr: string, reason?: string): Promise<Rec> {
    const r = this.get(code);
    if (!r) throw new HttpError(404, "No invoice with this code");
    if (r.issuer !== addr) throw new HttpError(403, "Only the issuer can void this invoice");
    if (r.status === "paid") throw bad("A paid invoice cannot be voided");
    if (r.status === "void") return r;
    r.status = "void";
    const notice = { schema: "vellum.void/1", invoice: { code: r.code, invoiceId: r.invoiceId, walrusBlobId: r.revisions[0].blob.blobId }, reason: reason || null, voidedBy: addr, voidedAt: new Date().toISOString() };
    const bytes = enc.encode(JSON.stringify(notice, null, 2));
    const blob = await this.upload(this.suiOf(r), bytes);
    r.revisions.push({ kind: "void", blob: { ...blob, sha256: await sha256Hex(bytes) }, createdAt: notice.voidedAt });
    this.put(r);
    await this.enqueue(code, r.revisions.length - 1);
    return r;
  }

  // ---------- anchoring queue (serialized Sui writes)
  async enqueue(code: string, rev: number) {
    this.sql.exec(`INSERT INTO jobs (code, rev, next) VALUES (?, ?, ?)`, code, rev, Date.now());
    const cur = await this.ctx.storage.getAlarm();
    if (!cur || cur > Date.now() + 500) await this.ctx.storage.setAlarm(Date.now() + 50);
  }

  async alarm() {
    const jobs = this.sql.exec(`SELECT id, code, rev, attempts FROM jobs WHERE next <= ? ORDER BY id LIMIT 20`, Date.now()).toArray();
    for (const j of jobs) {
      const r = this.get(j.code as string);
      if (!r) { this.sql.exec(`DELETE FROM jobs WHERE id = ?`, j.id); continue; }
      const idx = j.rev as number;
      const rev = r.revisions[idx];
      try {
        if (idx === 0) {
          if (r.morse.entryId === null) {
            const sui = this.suiOf(r);
            const a = await this.serial(sui, () => anchorNewEntry(this.env, r.code, rev.blob.blobObjectId, "application/json", sui));
            const latest = this.get(r.code)!;
            latest.morse = { entryId: a.entryId, state: "anchored" };
            latest.revisions[0].morse = { revisionId: a.revisionId, digest: a.digest };
            this.put(latest);
          }
        } else {
          if (r.morse.entryId === null) throw new Error("waiting for entry");
          if (!rev.morse) {
            const sui = this.suiOf(r), entryId = r.morse.entryId;
            const a = await this.serial(sui, () => anchorRevision(this.env, entryId, rev.blob.blobObjectId, "application/json", sui));
            const latest = this.get(r.code)!;
            latest.revisions[idx].morse = { revisionId: a.revisionId, digest: a.digest };
            latest.morse.state = "anchored";
            delete latest.morse.error;
            this.put(latest);
          }
        }
        this.sql.exec(`DELETE FROM jobs WHERE id = ?`, j.id);
      } catch (e) {
        const attempts = (j.attempts as number) + 1;
        const msg = describe(e);
        console.error("anchor failed", r.code, idx, msg);
        if (attempts >= 10) {
          this.sql.exec(`DELETE FROM jobs WHERE id = ?`, j.id);
          const latest = this.get(r.code)!;
          latest.morse.state = "error";
          latest.morse.error = msg;
          this.put(latest);
        } else {
          this.sql.exec(`UPDATE jobs SET attempts = ?, next = ?, error = ? WHERE id = ?`, attempts, Date.now() + Math.min(300_000, 4000 * 2 ** attempts), msg, j.id);
        }
      }
    }
    const next = this.sql.exec(`SELECT MIN(next) AS n FROM jobs`).one().n as number | null;
    if (next) await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 50));
  }

  // ---------- independent verification
  async verify(code: string) {
    const r = this.get(code);
    if (!r) throw new HttpError(404, "No invoice with this code");
    const checks: { id: string; label: string; ok: boolean | null; detail: string; link?: string }[] = [];
    // 1. Morse entry on Sui
    let entry: any = null;
    const sui = this.suiOf(r), st = STORAGE[sui], pubId = publicationFor(this.env, sui).publicationId;
    const suiLabel = `Morse entry found on Sui ${sui === "mainnet" ? "Mainnet" : "Testnet"}`;
    if (r.morse.entryId !== null) {
      try {
        entry = await readEntry(this.env, r.morse.entryId, sui);
        const okName = entry.name === r.code;
        checks.push({ id: "morse", label: suiLabel, ok: okName, detail: `Publication ${short(pubId)}, collection "invoices", entry #${entry.id} "${entry.name}", ${entry.revisions.length} revision(s)`, link: `${st.suiscan}/object/${pubId}` });
      } catch (e) {
        checks.push({ id: "morse", label: suiLabel, ok: false, detail: describe(e) });
      }
    } else {
      checks.push({ id: "morse", label: suiLabel, ok: null, detail: "Anchoring is still in progress" });
    }
    // 2. Each revision: blob object matches Morse, bytes match stored hash
    for (let i = 0; i < r.revisions.length; i++) {
      const rev = r.revisions[i];
      const onchain = entry?.revisions?.find((x: any) => x.id === rev.morse?.revisionId);
      const objOk = onchain ? onchain.blobRef?.kind === "blob" && onchain.blobRef.blobObjectId === rev.blob.blobObjectId : null;
      let bytesOk: boolean | null = null, detail = "";
      try {
        const res = await fetch(`${st.aggregator}/v1/blobs/${rev.blob.blobId}`);
        if (!res.ok) throw new Error(`aggregator HTTP ${res.status}`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        const h = await sha256Hex(bytes);
        bytesOk = h === rev.blob.sha256;
        detail = `SHA-256 ${h.slice(0, 16)}…  ${bytes.length} bytes from Walrus ${sui === "mainnet" ? "Mainnet" : "Testnet"}`;
      } catch (e: any) {
        detail = `Walrus read failed: ${e.message}`;
        bytesOk = false;
      }
      const label = rev.kind === "invoice" ? "Original invoice document" : rev.kind === "receipt" ? `Payment receipt ${i}` : "Void notice";
      checks.push({
        id: `rev${i}`, label: `${label} intact on Walrus`,
        ok: bytesOk === false || objOk === false ? false : bytesOk && objOk ? true : null,
        detail: `${detail}${objOk === null ? " · Morse revision pending" : objOk ? ` · matches Morse revision #${rev.morse!.revisionId}` : " · Morse revision mismatch"}`,
        link: `${st.aggregator}/v1/blobs/${rev.blob.blobId}`,
      });
    }
    // 3. Payments on the settlement network
    const net = this.netFor(r);
    for (const p of r.payments) {
      try {
        const found = await paymentsInTx(net, r.doc.settlement.contract, p.txHash, r.invoiceId, r.payee);
        const ok = found.some((f) => f.amountWei === p.amountWei && f.payer === p.payer);
        checks.push({ id: `pay-${p.txHash}`, label: `Payment of ${p.amount} USDC settled on ${net.name}`, ok, detail: `From ${short(p.payer)} to ${short(p.payee)} in block ${p.blockNumber}`, link: `${net.explorer}/tx/${p.txHash}` });
      } catch (e) {
        checks.push({ id: `pay-${p.txHash}`, label: `Payment of ${p.amount} USDC settled on ${net.name}`, ok: false, detail: describe(e), link: `${net.explorer}/tx/${p.txHash}` });
      }
    }
    const verdict = checks.some((c) => c.ok === false) ? "failed" : checks.some((c) => c.ok === null) ? "pending" : "verified";
    return { code, verdict, checkedAt: new Date().toISOString(), checks };
  }
}

const short = (a: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");

// ---------------------------------------------------------------- Worker entry
export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) {
      if (req.method === "OPTIONS") return new Response(null, { status: 204 });
      const stub = env.LEDGER.get(env.LEDGER.idFromName("ledger-v3"));
      return stub.fetch(req);
    }
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;
