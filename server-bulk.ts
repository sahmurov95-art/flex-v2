/**
 * Bulk generation (mail merge): one template with {{placeholders}} + table rows (parsed from Excel/CSV
 * in the browser) → one DOCX or PDF per row, returned as a single ZIP.
 *  • Word template: placeholders are replaced inside the document XML (body, headers, footers), so the
 *    template's formatting stays. A placeholder Word split over several runs is merged into the paragraph's
 *    first run (that paragraph keeps the first run's formatting).
 *  • Text template (Markdown, {right}/{center} markers allowed): filled, then rendered like any Flex file.
 * PDF from a Word template goes through parseOffice → renderFile (structure kept, exact Word layout not).
 * Missing values become ________. Matching is lenient: {{sirket_adi}} matches the column "Şirkət adı".
 */
import JSZip from "jszip";
import { parseOffice } from "./server-docparse.ts";
import { renderFile } from "./server-files.ts";
import { HttpError } from "./server-http.ts";

export const MAX_ROWS = 300;
const PH = /\{\{\s*([^{}]{1,60}?)\s*\}\}/g;
const HAS = /\{\{\s*[^{}]{1,60}?\s*\}\}/;

/** "Şirkət adı" / "sirket_adi" / "ŞİRKƏT ADI" → "sirket_adi". */
export const looseKey = (s: string) =>
  s
    .trim()
    .replace(/[İIı]/g, "i")
    .toLowerCase()
    .replace(/[əä]/g, "e")
    .replace(/ö/g, "o")
    .replace(/ü/g, "u")
    .replace(/ş/g, "s")
    .replace(/ç/g, "c")
    .replace(/ğ/g, "g")
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "");

const xmlEsc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const xmlUnesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

const fill = (text: string, values: Map<string, string>) => text.replace(PH, (_, k: string) => values.get(looseKey(k)) || "________");

/** Replace placeholders in one WordprocessingML part. */
function fillWordXml(xml: string, values: Map<string, string>): string {
  return xml.replace(/<w:p(?=[\s>])[\s\S]*?<\/w:p>/g, (para) => {
    if (!para.includes("{")) return para;
    // 1) Placeholders that sit inside one text run: replace in place (keeps formatting).
    let p = para.replace(/(<w:t(?:\s[^>]*)?>)([^<]*)(<\/w:t>)/g, (_m, a: string, txt: string, b: string) =>
      HAS.test(xmlUnesc(txt)) ? `${a}${xmlEsc(fill(xmlUnesc(txt), values))}${b}` : `${a}${txt}${b}`
    );
    // 2) Placeholders split across runs: put the paragraph's text into its first run.
    const runs = [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)];
    const full = runs.map((m) => xmlUnesc(m[1])).join("");
    if (!/\{\{[^{}]*\}\}/.test(full)) return p;
    const filled = fill(full, values);
    let i = 0;
    p = p.replace(/<w:t(?:\s[^>]*)?>[^<]*<\/w:t>/g, () => (i++ === 0 ? `<w:t xml:space="preserve">${xmlEsc(filled)}</w:t>` : "<w:t></w:t>"));
    return p;
  });
}

async function fillDocx(template: JSZip, values: Map<string, string>): Promise<Buffer> {
  const zip = new JSZip();
  for (const [path, f] of Object.entries(template.files)) {
    if (f.dir) continue;
    if (/^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(path)) zip.file(path, fillWordXml(await f.async("string"), values));
    else zip.file(path, await f.async("nodebuffer"));
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

const safeName = (s: string) =>
  s
    .replace(/[\\/:*?"<>|\u0000-\u001F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);

export type BulkInput = {
  format: "docx" | "pdf";
  template: { kind: "docx"; data: string } | { kind: "text"; content: string };
  headers: string[];
  rows: string[][];
  nameTemplate?: string;
};

/** Builds the ZIP with one file per row. */
export async function bulkGenerate(input: BulkInput): Promise<{ zip: Buffer; count: number }> {
  const { format, template, headers, rows } = input;
  if (format !== "docx" && format !== "pdf") throw new HttpError(400, "Fayl növü dəstəklənmir.");
  if (!Array.isArray(headers) || !headers.length || !Array.isArray(rows) || !rows.length) throw new HttpError(400, "Cədvəldə məlumat tapılmadı.");
  if (rows.length > MAX_ROWS) throw new HttpError(400, `Bir dəfəyə ən çox ${MAX_ROWS} sətir.`);
  const keys = headers.map((h) => looseKey(String(h)));

  let docxTpl: JSZip | null = null;
  let text = "";
  if (template?.kind === "docx") {
    const buf = Buffer.from(String(template.data ?? ""), "base64");
    if (!buf.length) throw new HttpError(400, "Fayl boşdur.");
    if (buf.length > 8 * 1024 * 1024) throw new HttpError(413, "Fayl 8 MB-dan böyükdür.");
    docxTpl = await JSZip.loadAsync(buf).catch(() => null);
    if (!docxTpl?.file("word/document.xml")) throw new HttpError(422, "Faylı oxumaq alınmadı. Fayl zədələnib və ya şifrəlidir.");
  } else {
    text = String((template as { content?: string })?.content ?? "");
    if (!text.trim() || text.length > 60_000) throw new HttpError(400, "Faylın məzmunu boşdur və ya çox böyükdür.");
  }

  const out = new JSZip();
  const used = new Set<string>();
  const nameTpl = input.nameTemplate?.trim() || `{{${headers[0]}}}`;
  for (let r = 0; r < rows.length; r++) {
    const values = new Map<string, string>();
    keys.forEach((k, i) => k && values.set(k, String(rows[r]?.[i] ?? "").trim()));
    let base = safeName(nameTpl.replace(PH, (_, k: string) => values.get(looseKey(k)) || "")) || `${r + 1}`;
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} (${n})`;
    used.add(name.toLowerCase());

    let file: Buffer;
    if (docxTpl) {
      const docx = await fillDocx(docxTpl, values);
      file = format === "docx" ? docx : await renderFile("pdf", name, await parseOffice("docx", docx));
    } else {
      file = await renderFile(format, name, fill(text, values));
    }
    out.file(`${name}.${format}`, file);
  }
  return { zip: await out.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }), count: rows.length };
}
