// Small UI helpers: escaping, formatting, icons, toasts.
export const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T | null;
export const $$ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => [...root.querySelectorAll(sel)] as T[];

export function money(v: string | number, opts: { min?: number } = {}) {
  const n = typeof v === "number" ? v : Number(v);
  if (!isFinite(n)) return "0.00";
  return n.toLocaleString("en-US", { minimumFractionDigits: opts.min ?? 2, maximumFractionDigits: 6 });
}
export const short = (a?: string, n = 4) => (a ? `${a.slice(0, 2 + n)}…${a.slice(-n)}` : "");
export const shortId = (a?: string) => (a ? `${a.slice(0, 8)}…${a.slice(-6)}` : "");
export function date(d: string | number | Date | undefined, withTime = false) {
  if (!d) return "";
  const x = new Date(typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d + "T12:00:00" : d);
  return x.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}) });
}
export function ago(ms: number) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return date(ms);
}

export function toast(msg: string, bad = false) {
  const box = document.getElementById("toasts")!;
  const el = document.createElement("div");
  el.className = "toast" + (bad ? " bad" : "");
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => { el.style.transition = "opacity .3s"; el.style.opacity = "0"; }, 3200);
  setTimeout(() => el.remove(), 3600);
}

export async function copy(text: string, label = "Copied") {
  try { await navigator.clipboard.writeText(text); toast(label); } catch { toast("Copy failed", true); }
}

/** Deterministic, tasteful identicon for wallet addresses. */
export function avatar(addr: string) {
  const h = parseInt((addr || "0x0").slice(2, 10), 16) || 1;
  const hues = [32, 160, 205, 260, 350, 18, 140];
  const a = hues[h % hues.length], b = hues[(h >> 3) % hues.length];
  return `<svg class="avatar" viewBox="0 0 26 26"><defs><linearGradient id="av${h}" x1="0" y1="0" x2="1" y2="1"><stop stop-color="hsl(${a} 42% 46%)"/><stop offset="1" stop-color="hsl(${b} 38% 24%)"/></linearGradient></defs><rect width="26" height="26" rx="8" fill="url(#av${h})"/><circle cx="${8 + (h % 10)}" cy="${8 + ((h >> 4) % 10)}" r="5" fill="#fff" opacity=".22"/></svg>`;
}

const I = (d: string, s = 18) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
export const icon = {
  arrow: (s?: number) => I('<path d="M5 12h14M13 6l6 6-6 6"/>', s),
  back: (s?: number) => I('<path d="M19 12H5M11 18l-6-6 6-6"/>', s),
  plus: (s?: number) => I('<path d="M12 5v14M5 12h14"/>', s),
  x: (s?: number) => I('<path d="M6 6l12 12M18 6L6 18"/>', s),
  check: (s?: number) => I('<path d="M5 12.5l4.5 4.5L19 7.5"/>', s),
  copy: (s?: number) => I('<rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M15 9V6.5A2.5 2.5 0 0 0 12.5 4h-6A2.5 2.5 0 0 0 4 6.5v6A2.5 2.5 0 0 0 6.5 15H9"/>', s),
  link: (s?: number) => I('<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/>', s),
  ext: (s?: number) => I('<path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>', s),
  print: (s?: number) => I('<path d="M7 9V4h10v5M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2"/><rect x="7" y="14" width="10" height="6" rx="1"/>', s),
  shield: (s?: number) => I('<path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.4-7.5 9.5-4.3-1.1-7.5-4.9-7.5-9.5V6z"/><path d="M8.8 12l2.2 2.2 4.4-4.4"/>', s),
  bolt: (s?: number) => I('<path d="M13 3L5 13.5h6L10 21l8-10.5h-6z"/>', s),
  archive: (s?: number) => I('<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"/>', s),
  doc: (s?: number) => I('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>', s),
  coin: (s?: number) => I('<circle cx="12" cy="12" r="8.5"/><path d="M14.8 9.3c-.5-.9-1.5-1.4-2.8-1.4-1.6 0-2.8.8-2.8 2.1 0 2.9 5.8 1.5 5.8 4.3 0 1.3-1.3 2.2-3 2.2-1.4 0-2.5-.6-3-1.6M12 6.3v1.6M12 16.5v1.4"/>', s),
  layers: (s?: number) => I('<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>', s),
  globe: (s?: number) => I('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/>', s),
  wallet: (s?: number) => I('<path d="M19 7V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2H5"/><circle cx="16.5" cy="13.5" r="1.2"/>', s),
  search: (s?: number) => I('<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>', s),
  split: (s?: number) => I('<path d="M4 12h6l4-6h6M14 18h6M10 12l4 6"/>', s),
  clock: (s?: number) => I('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', s),
  download: (s?: number) => I('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>', s),
  mail: (s?: number) => I('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 6.5l8.5 6.5 8.5-6.5"/>', s),
  alert: (s?: number) => I('<path d="M12 4l9.5 16h-19z"/><path d="M12 10v4M12 17.2v.3"/>', s),
  dots: (s?: number) => I('<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>', s),
  gear: (s?: number) => I('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>', s),
};

export function statusOf(inv: any): { cls: string; label: string } {
  if (inv.status === "open" && inv.doc?.dueDate && new Date(inv.doc.dueDate + "T23:59:59") < new Date()) return { cls: "overdue", label: "Overdue" };
  return ({ open: { cls: "open", label: "Awaiting payment" }, partial: { cls: "partial", label: "Partially paid" }, paid: { cls: "paid", label: "Paid" }, void: { cls: "void", label: "Void" }, active: { cls: "active", label: "Live link" } } as any)[inv.status] || { cls: "", label: inv.status };
}
