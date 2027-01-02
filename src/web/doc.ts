// The invoice "paper": one renderer for previews, the pay page, print and the landing art.
import { esc, money, date, shortId } from "./util";

export interface PaperOpts { compact?: boolean; status?: string; paid?: string; blobId?: string; entryId?: number | null; printable?: boolean; stampLabel?: string }

const NAMES: Record<string, string> = { "arc-testnet": "Arc Testnet", "arc-mainnet": "Arc Mainnet", "avalanche-fuji": "Avalanche Fuji", "unichain-sepolia": "Unichain Sepolia", "goat-testnet3": "GOAT Testnet3" };
/** Records made before mainnet support carry no network and are Arc Testnet. */
const networkName = (id?: string) => NAMES[id || "arc-testnet"] || id || "";
const usdc = (v: string) => `<span class="usdc"><i>$</i>${money(v)}</span>`;

export function paper(doc: any, o: PaperOpts = {}) {
  const isLink = doc.kind === "link";
  const issuerLines = [doc.issuer?.email, doc.issuer?.address, doc.issuer?.taxId ? `Tax ID ${doc.issuer.taxId}` : ""].filter(Boolean).join("\n");
  const client = doc.client;
  const clientLines = client ? [client.email, client.address, client.taxId ? `Tax ID ${client.taxId}` : ""].filter(Boolean).join("\n") : "";
  const hasDisc = Number(doc.discount) > 0, hasTax = Number(doc.tax) > 0;
  const stamp = o.status === "paid" ? `<div class="stamp show">PAID<small>${esc(o.stampLabel || "settled on Arc")}</small></div>`
    : o.status === "void" ? `<div class="stamp void show">VOID</div>`
    : o.status === "partial" ? `<div class="stamp partial show">PARTIAL<small>${esc(money(o.paid || "0"))} received</small></div>` : "";
  return `
  <div class="paper${o.printable ? " printable" : ""}">
    <div class="doc${o.compact ? " compact" : ""}">
      <div class="doc-head">
        <div class="doc-issuer">
          <b>${esc(doc.issuer?.name || "Your business")}</b>
          <div>${esc(issuerLines)}</div>
        </div>
        <div class="doc-title">
          <h2>${isLink ? "Payment" : "Invoice"}</h2>
          <div class="code mono">${esc(doc.number ? `No. ${doc.number} · ` : "")}${esc(doc.code || "VLM-····-····")}</div>
        </div>
      </div>
      <div class="doc-meta">
        <div><label>${isLink ? "Payable by" : "Billed to"}</label><div><b>${esc(client?.name || (isLink ? "Anyone with the link" : "Client name"))}</b>${clientLines ? "\n" + esc(clientLines) : ""}</div></div>
        <div><label>Issued</label><div>${esc(date(doc.issueDate || new Date()))}</div></div>
        <div><label>${doc.dueDate ? "Due" : "Terms"}</label><div>${doc.dueDate ? esc(date(doc.dueDate)) : "On receipt"}</div></div>
      </div>
      <h3 class="doc-subject">${esc(doc.title || "Untitled")}</h3>
      <table class="items">
        <thead><tr><th>Description</th><th class="r" style="width:12%">Qty</th><th class="r" style="width:20%">Rate</th><th class="r" style="width:22%">Amount</th></tr></thead>
        <tbody>
          ${(doc.items || []).map((it: any) => `<tr><td>${esc(it.description || "—")}</td><td class="r">${esc(it.quantity || "1")}</td><td class="r">${money(it.unitPrice || 0)}</td><td class="r">${money(it.amount || 0)}</td></tr>`).join("")}
        </tbody>
      </table>
      <div class="totals-row"><div class="stamp-slot">${stamp}</div><div class="totals">
        ${hasDisc || hasTax ? `<div><span>Subtotal</span><span>${money(doc.subtotal)}</span></div>` : ""}
        ${hasDisc ? `<div><span>Discount (${esc(Number(doc.discountPct))}%)</span><span>−${money(doc.discount)}</span></div>` : ""}
        ${hasTax ? `<div><span>Tax (${esc(Number(doc.taxPct))}%)</span><span>${money(doc.tax)}</span></div>` : ""}
        <div class="grand"><span>Total due</span><b>${usdc(doc.total || "0")}</b></div>
        <div style="justify-content:flex-end;font-size:.86em">USDC on ${esc(networkName(doc.settlement?.network))}</div>
      </div></div>
      ${doc.notes || doc.terms ? `<div class="doc-notes">${doc.notes ? `<div><label>Notes</label><p>${esc(doc.notes)}</p></div>` : "<div></div>"}${doc.terms ? `<div><label>Terms</label><p>${esc(doc.terms)}</p></div>` : ""}</div>` : ""}
      <div class="doc-foot">
        <span>Pay to ${esc(shortId(doc.settlement?.payee || doc.issuer?.wallet || ""))} · ${esc(networkName(doc.settlement?.network))}</span>
        <span>${o.blobId ? `Walrus blob ${esc(o.blobId.slice(0, 10))}…` : "Stored on Walrus via Morse"}${o.entryId != null ? ` · Morse entry #${o.entryId}` : ""}</span>
      </div>
    </div>
  </div>`;
}
