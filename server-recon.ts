/**
 * Bank & e-invoice reconciliation (Fayl alətləri → 'Üzləşdirmə').
 * 1) Each uploaded file (bank statement PDF/Excel/CSV, e-qaimə PDF/Excel/XML) is read with `extractText`
 *    (Office XML / Gemini OCR / text).
 * 2) Flash extracts the rows as JSON (bank operations / invoices) — the model only READS, it never sums.
 * 3) Matching and every total are computed here in code (`reconcile`): invoice ↔ payment by amount (±0.01,
 *    total incl. VAT or without), same counterparty (VÖEN, else name), payment −15…+120 days from the invoice.
 * The client turns the JSON into an Excel report, a financial summary and an "Üzləşdirmə aktı" per counterparty.
 */
import { ai, CHAT_MODELS, modelAttempts, isRetryable, toUserError } from "./server-ai.ts";
import { recordAiUsage } from "./server-costs.ts";
import { HttpError } from "./server-http.ts";
import { extractText } from "./server-projects.ts";

export type BankOp = { date: string; amount: number; counterparty: string; voen: string; purpose: string; doc: string; file: string };
export type Invoice = { date: string; number: string; direction: "sales" | "purchase"; counterparty: string; voen: string; net: number; vat: number; total: number; file: string };
export type Match = { invoice: number; ops: number[]; diff: number };

const PART = 50_000;
const num = (v: unknown) => {
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
  const s = String(v ?? "").replace(/\s| /g, "").replace(/[^\d,.\-]/g, "");
  // "1.234,56" / "1,234.56" / "1234,56"
  const norm = /,\d{1,2}$/.test(s) ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  const n = Number(norm);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};
const isoDate = (v: unknown) => {
  const s = String(v ?? "").trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return "";
};
const voenOf = (v: unknown) => (String(v ?? "").match(/\d{10}/)?.[0] ?? "");
const nameKey = (s: string) =>
  s
    .toLowerCase()
    .replace(/["'«»“”]/g, "")
    .replace(/\b(mmc|qsc|asc|llc|ltd|ooo|ооо|sc|mm[cç])\b/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

async function askJson(prompt: string, userId: string): Promise<any> {
  let last: unknown;
  for (const model of modelAttempts(CHAT_MODELS["flex-flash"].id)) {
    try {
      const r = await ai().models.generateContent({
        model,
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        config: { responseMimeType: "application/json", temperature: 0, abortSignal: AbortSignal.timeout(120_000) },
      });
      const u = r.usageMetadata;
      recordAiUsage({ kind: "chat", model, input: u?.promptTokenCount ?? 0, output: u?.candidatesTokenCount ?? 0, userId });
      return JSON.parse((r.text ?? "{}").replace(/^```(?:json)?\s*|\s*```$/g, ""));
    } catch (e) {
      last = e;
      if (!isRetryable(e)) break;
    }
  }
  const e = toUserError(last);
  throw new HttpError(e.status, e.message, e.code);
}

const BANK_PROMPT =
  "This is (part of) a BANK STATEMENT. Extract EVERY transaction row exactly as written — do not skip, merge, sum or invent. " +
  'Return JSON {"ops":[{"date":"YYYY-MM-DD","amount":number,"counterparty":"name of the other party","voen":"10-digit tax id of the other party or empty","purpose":"payment purpose","doc":"document/payment number or empty"}]}. ' +
  "amount: POSITIVE for money coming IN (credit / mədaxil / daxilolma), NEGATIVE for money going OUT (debit / məxaric / ödəniş / komissiya). " +
  "Skip opening/closing balance and total lines. If there are no transactions return {\"ops\":[]}.\n\n";
const INV_PROMPT = (company: string) =>
  "These are (part of) ELECTRONIC INVOICES (e-qaimə / VAT invoices / waybills) or an invoice register. Extract EVERY invoice exactly as written — do not invent. " +
  'Return JSON {"invoices":[{"date":"YYYY-MM-DD","number":"series and number","seller":"name","seller_voen":"10 digits or empty","buyer":"name","buyer_voen":"10 digits or empty","net":number,"vat":number,"total":number}]}. ' +
  "net = amount without VAT (ƏDV-siz), vat = ƏDV amount, total = amount with VAT; use 0 when a value is not shown. " +
  (company ? `The user's own company is "${company}". ` : "") +
  "If there are no invoices return {\"invoices\":[]}.\n\n";

type InFile = { name: string; mimeType: string; data: string };

async function readFiles(files: InFile[], userId: string): Promise<{ name: string; text: string }[]> {
  if (!Array.isArray(files)) return [];
  const out: { name: string; text: string }[] = [];
  for (const f of files.slice(0, 10)) {
    const buf = Buffer.from(String(f?.data ?? ""), "base64");
    if (!buf.length) continue;
    if (buf.length > 8 * 1024 * 1024) throw new HttpError(413, "Fayl 8 MB-dan böyükdür.");
    const name = String(f.name ?? "fayl").slice(0, 160);
    const mime = /\.xml$/i.test(name) ? "text/xml" : String(f.mimeType ?? "");
    out.push({ name, text: (await extractText(name, mime, buf, userId)).slice(0, 600_000) });
  }
  return out;
}

const parts = (text: string) => {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(text.length, i + PART);
    if (end < text.length) {
      const nl = text.lastIndexOf("\n", end); // cut at a line end so a row isn't split
      if (nl > i) end = nl;
    }
    out.push(text.slice(i, end));
    i = end;
  }
  return out;
};

/** Code-only matching (no AI): every number in the report comes from here. */
export function reconcile(ops: BankOp[], invoices: Invoice[]): { matches: Match[]; freeOps: number[]; freeInv: number[] } {
  const usedOps = new Set<number>();
  const matches: Match[] = [];
  const day = (s: string) => (s ? Date.parse(s) / 86_400_000 : NaN);
  const order = invoices.map((_, i) => i).sort((a, b) => (invoices[a].date < invoices[b].date ? -1 : 1));
  for (const i of order) {
    const inv = invoices[i];
    const sign = inv.direction === "sales" ? 1 : -1; // sales → money in, purchase → money out
    const targets = [inv.total, inv.net].filter((x) => x > 0);
    let best = -1;
    let bestScore = Infinity;
    ops.forEach((op, j) => {
      if (usedOps.has(j) || Math.sign(op.amount) !== sign) return;
      if (!targets.some((t) => Math.abs(Math.abs(op.amount) - t) <= 0.01)) return;
      const sameParty = inv.voen && op.voen ? inv.voen === op.voen : !!nameKey(inv.counterparty) && !!nameKey(op.counterparty) && (nameKey(op.counterparty).includes(nameKey(inv.counterparty)) || nameKey(inv.counterparty).includes(nameKey(op.counterparty)));
      const numberInPurpose = !!inv.number && op.purpose.replace(/\s/g, "").includes(inv.number.replace(/\s/g, ""));
      if (!sameParty && !numberInPurpose) return;
      const dd = day(op.date) - day(inv.date);
      if (Number.isFinite(dd) && (dd < -15 || dd > 120)) return;
      const score = (numberInPurpose ? 0 : 100) + (Number.isFinite(dd) ? Math.abs(dd) : 50);
      if (score < bestScore) (bestScore = score), (best = j);
    });
    if (best >= 0) {
      usedOps.add(best);
      matches.push({ invoice: i, ops: [best], diff: 0 });
    }
  }
  const matchedInv = new Set(matches.map((m) => m.invoice));
  return {
    matches,
    freeOps: ops.map((_, j) => j).filter((j) => !usedOps.has(j)),
    freeInv: invoices.map((_, i) => i).filter((i) => !matchedInv.has(i)),
  };
}

export async function analyseFinance(
  body: { bank?: InFile[]; invoices?: InFile[]; company?: string; companyVoen?: string },
  userId: string
): Promise<{ ops: BankOp[]; invoices: Invoice[]; matches: Match[]; freeOps: number[]; freeInv: number[] }> {
  const company = String(body.company ?? "").trim().slice(0, 120);
  const myVoen = voenOf(body.companyVoen);
  const bankFiles = await readFiles(body.bank ?? [], userId);
  const invFiles = await readFiles(body.invoices ?? [], userId);
  if (!bankFiles.length && !invFiles.length) throw new HttpError(400, "Fayl boşdur.");

  const ops: BankOp[] = [];
  for (const f of bankFiles)
    for (const p of parts(f.text)) {
      const j = await askJson(BANK_PROMPT + p, userId);
      for (const o of Array.isArray(j?.ops) ? j.ops : [])
        ops.push({ date: isoDate(o.date), amount: num(o.amount), counterparty: String(o.counterparty ?? "").slice(0, 160), voen: voenOf(o.voen), purpose: String(o.purpose ?? "").slice(0, 300), doc: String(o.doc ?? "").slice(0, 60), file: f.name });
    }

  const invoices: Invoice[] = [];
  const mine = (name: string, voen: string) => (myVoen && voen ? voen === myVoen : !!company && nameKey(name).includes(nameKey(company)));
  for (const f of invFiles)
    for (const p of parts(f.text)) {
      const j = await askJson(INV_PROMPT(company) + p, userId);
      for (const x of Array.isArray(j?.invoices) ? j.invoices : []) {
        const sellerV = voenOf(x.seller_voen), buyerV = voenOf(x.buyer_voen);
        const seller = String(x.seller ?? ""), buyer = String(x.buyer ?? "");
        // We sold it if we are the seller (or, when we can't tell, if we are not the buyer).
        const sales = mine(seller, sellerV) || (!mine(buyer, buyerV) && !company && !myVoen);
        const net = num(x.net), vat = num(x.vat);
        const total = num(x.total) || Math.round((net + vat) * 100) / 100;
        invoices.push({
          date: isoDate(x.date),
          number: String(x.number ?? "").slice(0, 60),
          direction: sales ? "sales" : "purchase",
          counterparty: (sales ? buyer : seller).slice(0, 160),
          voen: sales ? buyerV : sellerV,
          net,
          vat,
          total,
          file: f.name,
        });
      }
    }
  ops.sort((a, b) => (a.date < b.date ? -1 : 1));
  invoices.sort((a, b) => (a.date < b.date ? -1 : 1));
  return { ops, invoices, ...reconcile(ops, invoices) };
}
