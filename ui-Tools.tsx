/**
 * Tools (#/tools): file conversion and PDF tools.
 *  • Convert — Word / Excel / PowerPoint → PDF and PDF → Word on the server (/api/docs/convert);
 *    images → PDF right here.
 *  • Merge, Split, Sign & stamp — done in the browser with pdf-lib: files never leave the device.
 *    Sign & stamp previews pages with pdf.js (worker served at /pdf.worker.mjs); signature / date / stamp
 *    / text are placed by dragging and resized with the corner handle.
 */
import { useEffect, useRef, useState } from "react";
import { useApp } from "./state";
import { session } from "./lib-api";
import { deliverFile } from "./lib-files";
import { localizeServer } from "./lib-i18n";
import { IconX } from "./ui-Icons";

type Tab = "convert" | "merge" | "split" | "sign" | "bulk";

const readBuf = (f: File) => f.arrayBuffer();
const toB64 = (buf: ArrayBuffer) => {
  let s = "";
  const b = new Uint8Array(buf);
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
const baseName = (n: string) => n.replace(/\.[a-z0-9]+$/i, "");
const isPdf = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
const isImg = (f: File) => /^image\/(png|jpe?g)$/.test(f.type) || /\.(png|jpe?g)$/i.test(f.name);
const pdfLib = () => import("pdf-lib");

/** Images → one PDF (each image one page, A4-ish fit). */
async function imagesToPdf(files: File[]): Promise<Blob> {
  const { PDFDocument } = await pdfLib();
  const doc = await PDFDocument.create();
  for (const f of files) {
    const bytes = await readBuf(f);
    const img = /png/i.test(f.type) || /\.png$/i.test(f.name) ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    const page = doc.addPage([img.width, img.height]);
    page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
  }
  return new Blob([await doc.save()], { type: "application/pdf" });
}

/** "1-3, 5, 7-9" → [[1,2,3],[5],[7,8,9]] (1-based, clamped). */
function parseRanges(s: string, max: number): number[][] {
  const out: number[][] = [];
  for (const part of s.split(/[,;]+/)) {
    const m = part.trim().match(/^(\d+)\s*(?:[-–]\s*(\d+))?$/);
    if (!m) continue;
    let a = Math.max(1, Math.min(max, Number(m[1])));
    let b = Math.max(1, Math.min(max, Number(m[2] ?? m[1])));
    if (a > b) [a, b] = [b, a];
    out.push(Array.from({ length: b - a + 1 }, (_, i) => a + i));
  }
  return out;
}

function Drop({ accept, multiple, onFiles, label }: { accept: string; multiple?: boolean; onFiles: (f: File[]) => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      className={`tl-drop${over ? " over" : ""}`}
      onClick={() => ref.current?.click()}
      onDragOver={(e) => (e.preventDefault(), setOver(true))}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        onFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <input ref={ref} type="file" hidden accept={accept} multiple={multiple} onChange={(e) => (onFiles(Array.from(e.target.files ?? [])), (e.target.value = ""))} />
      <span className="tl-drop-plus">+</span>
      <span>{label}</span>
    </div>
  );
}

/* ───────────────────────── Bulk (mail merge) ───────────────────────── */
type Table = { headers: string[]; rows: string[][] };
const BULK_MAX = 300;
/** Same lenient key as the server (server-bulk.ts looseKey): "Şirkət adı" ≈ {{sirket_adi}}. */
const looseKey = (s: string) =>
  s.trim().replace(/[İIı]/g, "i").toLowerCase().replace(/[əä]/g, "e").replace(/ö/g, "o").replace(/ü/g, "u").replace(/ş/g, "s").replace(/ç/g, "c").replace(/ğ/g, "g")
    .replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "");
const placeholders = (text: string) => [...new Set([...text.matchAll(/\{\{\s*([^{}]{1,60}?)\s*\}\}/g)].map((m) => m[1].trim()))];

/** CSV with quotes; delimiter guessed from the first line (; is common in Azerbaijani Excel exports). */
function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const first = src.split(/\r?\n/, 1)[0] ?? "";
  const d = [";", "\t", ","].map((c) => [c, first.split(c).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (q) {
      if (ch === '"' && src[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === d) row.push(cell), (cell = "");
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell), rows.push(row), (row = []), (cell = "");
    } else cell += ch;
  }
  if (cell || row.length) row.push(cell), rows.push(row);
  return rows.filter((r) => r.some((c) => c.trim()));
}

/** First worksheet of an .xlsx → rows of display strings (shared/inline strings, numbers, booleans; date columns by header name). */
async function parseXlsx(buf: ArrayBuffer): Promise<string[][]> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(buf);
  const xml = async (p: string) => {
    const f = zip.file(p);
    return f ? new DOMParser().parseFromString(await f.async("string"), "application/xml") : null;
  };
  const wb = await xml("xl/workbook.xml");
  const rels = await xml("xl/_rels/workbook.xml.rels");
  const rid = wb?.getElementsByTagName("sheet")[0]?.getAttribute("r:id");
  let target = "worksheets/sheet1.xml";
  for (const r of Array.from(rels?.getElementsByTagName("Relationship") ?? [])) if (r.getAttribute("Id") === rid) target = r.getAttribute("Target") ?? target;
  const sheet = await xml(target.startsWith("/") ? target.slice(1) : `xl/${target}`);
  const ss = await xml("xl/sharedStrings.xml");
  const shared = Array.from(ss?.getElementsByTagName("si") ?? []).map((si) => Array.from(si.getElementsByTagName("t")).map((t) => t.textContent ?? "").join(""));
  const colIdx = (ref: string) => [...(ref.match(/^[A-Z]+/)?.[0] ?? "A")].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
  const out: string[][] = [];
  for (const r of Array.from(sheet?.getElementsByTagName("row") ?? [])) {
    const row: string[] = [];
    for (const c of Array.from(r.getElementsByTagName("c"))) {
      const t = c.getAttribute("t");
      const v = c.getElementsByTagName("v")[0]?.textContent ?? "";
      const val =
        t === "s" ? shared[Number(v)] ?? "" : t === "inlineStr" ? Array.from(c.getElementsByTagName("t")).map((x) => x.textContent ?? "").join("") : t === "b" ? (v === "1" ? "TRUE" : "FALSE") : v;
      row[colIdx(c.getAttribute("r") ?? "A")] = val;
    }
    out.push(Array.from(row, (x) => x ?? ""));
  }
  const rows = out.filter((r) => r.some((c) => String(c).trim()));
  // Excel stores dates as serial numbers: convert in columns whose header says date.
  const head = rows[0] ?? [];
  head.forEach((h, i) => {
    if (!/tarix|date|дата|tarih/i.test(h)) return;
    for (const r of rows.slice(1)) {
      const n = Number(r[i]);
      if (r[i] && Number.isFinite(n) && n > 20000 && n < 80000) {
        const d = new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86400000);
        r[i] = `${String(d.getUTCDate()).padStart(2, "0")}.${String(d.getUTCMonth() + 1).padStart(2, "0")}.${d.getUTCFullYear()}`;
      }
    }
  });
  // Float noise from Excel (1500.0000000002) → tidy.
  for (const r of rows.slice(1)) r.forEach((c, i) => { if (/^-?\d+\.\d{6,}$/.test(c)) r[i] = String(Math.round(Number(c) * 100) / 100); });
  return rows;
}

/** Placeholders used in a .docx template (body, headers, footers; text joined per paragraph so split runs are found). */
async function docxPlaceholders(buf: ArrayBuffer): Promise<string[]> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(buf);
  let text = "";
  for (const p of Object.keys(zip.files).filter((p) => /^word\/(document|header\d*|footer\d*)\.xml$/.test(p))) {
    const xml = await zip.file(p)!.async("string");
    text += (xml.match(/<w:p(?=[\s>])[\s\S]*?<\/w:p>/g) ?? []).map((para) => (para.match(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g) ?? []).map((t) => t.replace(/<[^>]+>/g, "")).join("")).join("\n");
  }
  return placeholders(text.replace(/&amp;/g, "&"));
}

function Bulk() {
  const { t, toast } = useApp();
  const [mode, setMode] = useState<"docx" | "text">("docx");
  const [tpl, setTpl] = useState<File | null>(null);
  const [tplVars, setTplVars] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [table, setTable] = useState<Table | null>(null);
  const [tableName, setTableName] = useState("");
  const [format, setFormat] = useState<"docx" | "pdf">("docx");
  const [nameTpl, setNameTpl] = useState("");
  const [busy, setBusy] = useState(false);

  const vars = mode === "docx" ? tplVars : placeholders(text);
  const keys = new Set((table?.headers ?? []).map(looseKey));
  const missing = vars.filter((v) => !keys.has(looseKey(v)));
  const ready = (mode === "docx" ? !!tpl : !!text.trim()) && !!table?.rows.length && vars.length > 0;

  const pickTpl = async (f: File) => {
    if (!/\.docx$/i.test(f.name)) return toast(t("blNeedDocx"));
    try {
      const v = await docxPlaceholders(await f.arrayBuffer());
      setTpl(f);
      setTplVars(v);
      if (!v.length) toast(t("blNoVars"));
    } catch {
      toast(localizeServer("Faylı oxumaq alınmadı. Fayl zədələnib və ya şifrəlidir."));
    }
  };
  const pickTable = async (f: File) => {
    try {
      const rows = /\.xlsx$/i.test(f.name) ? await parseXlsx(await f.arrayBuffer()) : parseCsv(await f.text());
      if (rows.length < 2) return toast(localizeServer("Cədvəldə məlumat tapılmadı."));
      const headers = rows[0].map((h, i) => String(h || `col${i + 1}`).trim());
      const body = rows.slice(1).map((r) => headers.map((_, i) => String(r[i] ?? "")));
      if (body.length > BULK_MAX) toast(t("blTooMany").replace("{n}", String(BULK_MAX)));
      setTable({ headers, rows: body.slice(0, BULK_MAX) });
      setTableName(f.name);
      if (!nameTpl) setNameTpl(`{{${headers[0]}}}`);
    } catch {
      toast(localizeServer("Faylı oxumaq alınmadı. Fayl zədələnib və ya şifrəlidir."));
    }
  };

  const run = async () => {
    if (!ready || !table) return;
    setBusy(true);
    try {
      const template = mode === "docx" ? { kind: "docx", data: toB64(await readBuf(tpl!)) } : { kind: "text", content: text };
      const r = await fetch("/api/docs/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.token ?? ""}` },
        body: JSON.stringify({ format, template, headers: table.headers, rows: table.rows, nameTemplate: nameTpl }),
      });
      if (!r.ok) throw new Error(localizeServer((await r.json().catch(() => ({}))).error) || t("error"));
      await deliverFile(await r.blob(), `${mode === "docx" && tpl ? baseName(tpl.name) : "Flex"} (${table.rows.length}).zip`);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tl-body">
      <p className="tl-note">{t("blIntro")}</p>

      <div className="tl-card">
        <b className="bl-step">1 · {t("blStepTpl")}</b>
        <div className="segmented tl-seg">
          <button className={mode === "docx" ? "on" : ""} onClick={() => setMode("docx")}>{t("blTplWord")}</button>
          <button className={mode === "text" ? "on" : ""} onClick={() => setMode("text")}>{t("blTplText")}</button>
        </div>
        {mode === "docx" ? (
          !tpl ? (
            <Drop accept=".docx" onFiles={(f) => f[0] && pickTpl(f[0])} label={t("blPickTpl")} />
          ) : (
            <div className="tl-file">
              <b>{tpl.name}</b>
              <button className="icon-btn sm" onClick={() => (setTpl(null), setTplVars([]))} aria-label={t("close")}><IconX size={15} /></button>
            </div>
          )
        ) : (
          <textarea className="input bl-text" rows={7} value={text} onChange={(e) => setText(e.target.value)} placeholder={t("blTextPh")} />
        )}
        {vars.length > 0 && (
          <div className="bl-vars">
            {vars.map((v) => (
              <span key={v} className={`bl-var${table ? (missing.includes(v) ? " miss" : " ok") : ""}`}>{`{{${v}}}`}</span>
            ))}
          </div>
        )}
      </div>

      <div className="tl-card">
        <b className="bl-step">2 · {t("blStepData")}</b>
        {!table ? (
          <Drop accept=".xlsx,.csv,.txt" onFiles={(f) => f[0] && pickTable(f[0])} label={t("blPickData")} />
        ) : (
          <>
            <div className="tl-file">
              <b>{tableName}</b>
              <span>{t("blRows").replace("{n}", String(table.rows.length))}</span>
              <button className="icon-btn sm" onClick={() => setTable(null)} aria-label={t("close")}><IconX size={15} /></button>
            </div>
            <div className="bl-table">
              <table>
                <thead><tr>{table.headers.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
                <tbody>{table.rows.slice(0, 4).map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
              </table>
            </div>
          </>
        )}
        {table && missing.length > 0 && <p className="tl-note bl-warn">{t("blMissing").replace("{list}", missing.map((m) => `{{${m}}}`).join(", "))}</p>}
      </div>

      <div className="tl-card">
        <b className="bl-step">3 · {t("blStepOut")}</b>
        <div className="segmented tl-seg">
          <button className={format === "docx" ? "on" : ""} onClick={() => setFormat("docx")}>Word (DOCX)</button>
          <button className={format === "pdf" ? "on" : ""} onClick={() => setFormat("pdf")}>PDF</button>
        </div>
        <label className="tpl-field">
          <span>{t("blFileName")}</span>
          <input className="input" value={nameTpl} onChange={(e) => setNameTpl(e.target.value)} placeholder="{{sirket_adi}} — {{nomre}}" />
        </label>
        {format === "pdf" && mode === "docx" && <p className="tl-note">{t("blPdfNote")}</p>}
        <div className="tl-actions">
          <button className="btn btn-primary" disabled={!ready || busy} onClick={run}>
            {busy ? <span className="spinner xs" /> : null} {t("blMake").replace("{n}", String(table?.rows.length ?? 0))}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────── Convert ───────────────────────── */
function Convert() {
  const { t, toast } = useApp();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const office = file && /\.(docx|xlsx|pptx)$/i.test(file.name);
  const run = async (to: "pdf" | "docx") => {
    if (!file) return;
    setBusy(true);
    try {
      if (isImg(file)) return void (await deliverFile(await imagesToPdf([file]), `${baseName(file.name)}.pdf`));
      const r = await fetch("/api/docs/convert", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.token ?? ""}` },
        body: JSON.stringify({ name: file.name, mimeType: file.type, to, data: toB64(await readBuf(file)) }),
      });
      if (!r.ok) throw new Error(localizeServer((await r.json().catch(() => ({}))).error) || t("error"));
      await deliverFile(await r.blob(), `${baseName(file.name)}.${to}`);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="tl-body">
      {!file ? (
        <Drop accept=".docx,.xlsx,.pptx,.pdf,image/png,image/jpeg" onFiles={(f) => f[0] && setFile(f[0])} label={t("tlPickConvert")} />
      ) : (
        <div className="tl-card">
          <div className="tl-file">
            <b>{file.name}</b>
            <span>{(file.size / 1024 / 1024).toFixed(2)} MB</span>
            <button className="icon-btn sm" onClick={() => setFile(null)} aria-label={t("close")}><IconX size={15} /></button>
          </div>
          <div className="tl-actions">
            {(office || isImg(file)) && (
              <button className="btn btn-primary" disabled={busy} onClick={() => run("pdf")}>
                {busy ? <span className="spinner xs" /> : null} {t("tlToPdf")}
              </button>
            )}
            {isPdf(file) && (
              <button className="btn btn-primary" disabled={busy} onClick={() => run("docx")}>
                {busy ? <span className="spinner xs" /> : null} {t("tlToWord")}
              </button>
            )}
          </div>
          <p className="tl-note">{isPdf(file) ? t("tlPdfWordNote") : t("tlToPdfNote")}</p>
        </div>
      )}
    </div>
  );
}

/* ───────────────────────── Merge ───────────────────────── */
function Merge() {
  const { t, toast } = useApp();
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const move = (i: number, d: number) =>
    setFiles((xs) => {
      const a = [...xs];
      const j = i + d;
      if (j < 0 || j >= a.length) return a;
      [a[i], a[j]] = [a[j], a[i]];
      return a;
    });
  const run = async () => {
    setBusy(true);
    try {
      const { PDFDocument } = await pdfLib();
      const out = await PDFDocument.create();
      for (const f of files) {
        if (isImg(f)) {
          const bytes = await readBuf(f);
          const img = /png/i.test(f.type) || /\.png$/i.test(f.name) ? await out.embedPng(bytes) : await out.embedJpg(bytes);
          out.addPage([img.width, img.height]).drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
          continue;
        }
        const src = await PDFDocument.load(await readBuf(f), { ignoreEncryption: true });
        const pages = await out.copyPages(src, src.getPageIndices());
        pages.forEach((p) => out.addPage(p));
      }
      await deliverFile(new Blob([await out.save()], { type: "application/pdf" }), `${t("tlMergedName")}.pdf`);
    } catch (e) {
      toast(`${t("tlFailed")} ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="tl-body">
      <Drop accept="application/pdf,.pdf,image/png,image/jpeg" multiple onFiles={(f) => setFiles((xs) => [...xs, ...f.filter((x) => isPdf(x) || isImg(x))])} label={t("tlPickMerge")} />
      {files.length > 0 && (
        <div className="tl-card">
          {files.map((f, i) => (
            <div key={`${f.name}-${i}`} className="tl-file">
              <span className="tl-n">{i + 1}</span>
              <b>{f.name}</b>
              <button className="icon-btn sm" onClick={() => move(i, -1)} aria-label="↑">↑</button>
              <button className="icon-btn sm" onClick={() => move(i, 1)} aria-label="↓">↓</button>
              <button className="icon-btn sm" onClick={() => setFiles((xs) => xs.filter((_, k) => k !== i))} aria-label={t("delete")}><IconX size={15} /></button>
            </div>
          ))}
          <div className="tl-actions">
            <button className="btn btn-primary" disabled={busy || files.length < 2} onClick={run}>
              {busy ? <span className="spinner xs" /> : null} {t("tlMergeBtn", { n: files.length })}
            </button>
          </div>
          <p className="tl-note">{t("tlLocalNote")}</p>
        </div>
      )}
    </div>
  );
}

/* ───────────────────────── Split ───────────────────────── */
function Split() {
  const { t, toast } = useApp();
  const [file, setFile] = useState<File | null>(null);
  const [pages, setPages] = useState(0);
  const [mode, setMode] = useState<"ranges" | "each" | "extract">("ranges");
  const [ranges, setRanges] = useState("");
  const [busy, setBusy] = useState(false);
  const pick = async (f: File) => {
    try {
      const { PDFDocument } = await pdfLib();
      const d = await PDFDocument.load(await readBuf(f), { ignoreEncryption: true });
      setFile(f);
      setPages(d.getPageCount());
      setRanges(`1-${Math.ceil(d.getPageCount() / 2)}, ${Math.ceil(d.getPageCount() / 2) + 1}-${d.getPageCount()}`);
    } catch (e) {
      toast(`${t("tlFailed")} ${(e as Error).message}`);
    }
  };
  const run = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const { PDFDocument } = await pdfLib();
      const src = await PDFDocument.load(await readBuf(file), { ignoreEncryption: true });
      const groups =
        mode === "each" ? Array.from({ length: pages }, (_, i) => [i + 1]) : mode === "extract" ? [parseRanges(ranges, pages).flat()] : parseRanges(ranges, pages);
      if (!groups.length || !groups[0].length) throw new Error(t("tlBadRanges"));
      const outs: { name: string; blob: Blob }[] = [];
      for (const g of groups) {
        const d = await PDFDocument.create();
        (await d.copyPages(src, g.map((n) => n - 1))).forEach((p) => d.addPage(p));
        const label = g.length === 1 ? `${g[0]}` : `${g[0]}-${g[g.length - 1]}`;
        outs.push({ name: `${baseName(file.name)} (${label}).pdf`, blob: new Blob([await d.save()], { type: "application/pdf" }) });
      }
      if (outs.length === 1) return void (await deliverFile(outs[0].blob, outs[0].name));
      const JSZip = (await import("jszip")).default;
      const zip = new JSZip();
      outs.forEach((o) => zip.file(o.name, o.blob));
      await deliverFile(await zip.generateAsync({ type: "blob" }), `${baseName(file.name)} (${outs.length}).zip`);
    } catch (e) {
      toast(`${t("tlFailed")} ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="tl-body">
      {!file ? (
        <Drop accept="application/pdf,.pdf" onFiles={(f) => f[0] && pick(f[0])} label={t("tlPickPdf")} />
      ) : (
        <div className="tl-card">
          <div className="tl-file">
            <b>{file.name}</b>
            <span>{t("tlPages", { n: pages })}</span>
            <button className="icon-btn sm" onClick={() => setFile(null)} aria-label={t("close")}><IconX size={15} /></button>
          </div>
          <div className="segmented tl-seg">
            <button className={mode === "ranges" ? "on" : ""} onClick={() => setMode("ranges")}>{t("tlRanges")}</button>
            <button className={mode === "extract" ? "on" : ""} onClick={() => setMode("extract")}>{t("tlExtract")}</button>
            <button className={mode === "each" ? "on" : ""} onClick={() => setMode("each")}>{t("tlEach")}</button>
          </div>
          {mode !== "each" && (
            <input className="input" value={ranges} onChange={(e) => setRanges(e.target.value)} placeholder="1-3, 5, 8-10" inputMode="text" />
          )}
          <p className="tl-note">{mode === "ranges" ? t("tlRangesNote") : mode === "extract" ? t("tlExtractNote") : t("tlEachNote", { n: pages })}</p>
          <div className="tl-actions">
            <button className="btn btn-primary" disabled={busy} onClick={run}>
              {busy ? <span className="spinner xs" /> : null} {t("tlSplitBtn")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ───────────────────────── Sign & stamp ───────────────────────── */
type Item = { id: number; page: number; src: string; x: number; y: number; w: number; ratio: number };

/** PNG of text (date / name), transparent background. */
function textPng(text: string, color = "#0b2a6f", size = 64): { src: string; ratio: number } {
  const c = document.createElement("canvas");
  const g = c.getContext("2d")!;
  g.font = `600 ${size}px Helvetica, Arial, sans-serif`;
  const w = Math.ceil(g.measureText(text).width) + 20;
  c.width = w;
  c.height = size + 24;
  g.font = `600 ${size}px Helvetica, Arial, sans-serif`;
  g.fillStyle = color;
  g.textBaseline = "middle";
  g.fillText(text, 10, c.height / 2);
  return { src: c.toDataURL("image/png"), ratio: c.height / c.width };
}

/** Round company stamp: double ring, name around the edge, centre text. */
function stampPng(name: string, center: string): { src: string; ratio: number } {
  const S = 520;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d")!;
  const col = "rgba(28, 64, 170, 0.92)";
  g.strokeStyle = col;
  g.fillStyle = col;
  g.lineWidth = 12;
  g.beginPath();
  g.arc(S / 2, S / 2, S / 2 - 12, 0, Math.PI * 2);
  g.stroke();
  g.lineWidth = 5;
  g.beginPath();
  g.arc(S / 2, S / 2, S / 2 - 92, 0, Math.PI * 2);
  g.stroke();
  // Name around the ring.
  // Repeat the name so it runs evenly around the whole ring.
  let txt = `${name.toUpperCase()} • `;
  while (txt.length < 26) txt += `${name.toUpperCase()} • `;
  g.font = `700 ${txt.length > 40 ? 34 : 44}px Helvetica, Arial, sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  const r = S / 2 - 52;
  const step = (Math.PI * 2) / txt.length;
  for (let i = 0; i < txt.length; i++) {
    const a = -Math.PI / 2 + i * step;
    g.save();
    g.translate(S / 2 + r * Math.cos(a), S / 2 + r * Math.sin(a));
    g.rotate(a + Math.PI / 2);
    g.fillText(txt[i], 0, 0);
    g.restore();
  }
  g.font = "800 54px Helvetica, Arial, sans-serif";
  const lines = center.split("\n").slice(0, 3);
  lines.forEach((l, i) => g.fillText(l, S / 2, S / 2 + (i - (lines.length - 1) / 2) * 62));
  return { src: c.toDataURL("image/png"), ratio: 1 };
}

function SignaturePad({ onDone, onClose }: { onDone: (src: string, ratio: number) => void; onClose: () => void }) {
  const { t } = useApp();
  const cv = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [empty, setEmpty] = useState(true);
  useEffect(() => {
    const c = cv.current!;
    const r = c.getBoundingClientRect();
    c.width = r.width * 2;
    c.height = r.height * 2;
    const g = c.getContext("2d")!;
    g.scale(2, 2);
    g.lineWidth = 2.6;
    g.lineCap = g.lineJoin = "round";
    g.strokeStyle = "#0b2a6f";
  }, []);
  const pos = (e: React.PointerEvent) => {
    const r = cv.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const done = () => {
    // Crop to the drawn area.
    const c = cv.current!;
    const g = c.getContext("2d")!;
    const { data, width, height } = g.getImageData(0, 0, c.width, c.height);
    let x0 = width, y0 = height, x1 = 0, y1 = 0;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        if (data[(y * width + x) * 4 + 3] > 0) ((x0 = Math.min(x0, x)), (y0 = Math.min(y0, y)), (x1 = Math.max(x1, x)), (y1 = Math.max(y1, y)));
    if (x1 <= x0) return;
    const pad = 12;
    const o = document.createElement("canvas");
    o.width = x1 - x0 + pad * 2;
    o.height = y1 - y0 + pad * 2;
    o.getContext("2d")!.drawImage(c, x0 - pad, y0 - pad, o.width, o.height, 0, 0, o.width, o.height);
    onDone(o.toDataURL("image/png"), o.height / o.width);
  };
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet tool-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="sheet-head">
          <button className="sheet-x" onClick={onClose} aria-label={t("close")}><IconX size={18} /></button>
          <h3>{t("tlDrawSig")}</h3>
        </div>
        <canvas
          ref={cv}
          className="tl-pad no-sheet-drag"
          onPointerDown={(e) => {
            drawing.current = true;
            (e.target as HTMLElement).setPointerCapture(e.pointerId);
            const g = cv.current!.getContext("2d")!;
            const [x, y] = pos(e);
            g.beginPath();
            g.moveTo(x, y);
          }}
          onPointerMove={(e) => {
            if (!drawing.current) return;
            const g = cv.current!.getContext("2d")!;
            const [x, y] = pos(e);
            g.lineTo(x, y);
            g.stroke();
            setEmpty(false);
          }}
          onPointerUp={() => (drawing.current = false)}
        />
        <div className="tl-actions">
          <button className="btn btn-secondary" onClick={() => {
            const c = cv.current!;
            c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
            setEmpty(true);
          }}>{t("tlClear")}</button>
          <button className="btn btn-primary" disabled={empty} onClick={done}>{t("tlUseSig")}</button>
        </div>
      </div>
    </div>
  );
}

function Sign() {
  const { t, toast } = useApp();
  const [file, setFile] = useState<File | null>(null);
  const [pdf, setPdf] = useState<{ numPages: number; getPage: (n: number) => Promise<unknown> } | null>(null);
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<Item[]>([]);
  const [pad, setPad] = useState(false);
  const [stampOpen, setStampOpen] = useState(false);
  const [stampName, setStampName] = useState("");
  const [stampCenter, setStampCenter] = useState("");
  const [busy, setBusy] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; mode: "move" | "size"; sx: number; sy: number; ox: number; oy: number; ow: number } | null>(null);

  const load = async (f: File) => {
    try {
      const pdfjs = await import("pdfjs-dist");
      pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.mjs";
      const doc = await pdfjs.getDocument({ data: new Uint8Array(await readBuf(f)) }).promise;
      setFile(f);
      setPdf(doc as never);
      setPage(doc.numPages); // signatures usually go on the last page
      setItems([]);
    } catch (e) {
      toast(`${t("tlFailed")} ${(e as Error).message}`);
    }
  };

  useEffect(() => {
    if (!pdf || !canvas.current || !wrap.current) return;
    let cancelled = false;
    (async () => {
      const p = (await pdf.getPage(page)) as { getViewport: (o: { scale: number }) => { width: number; height: number }; render: (o: unknown) => { promise: Promise<void> } };
      const base = p.getViewport({ scale: 1 });
      const w = wrap.current!.clientWidth;
      const scale = (w / base.width) * (window.devicePixelRatio || 1);
      const vp = p.getViewport({ scale });
      const c = canvas.current!;
      c.width = vp.width;
      c.height = vp.height;
      c.style.width = `${w}px`;
      c.style.height = `${(w * base.height) / base.width}px`;
      if (!cancelled) await p.render({ canvasContext: c.getContext("2d"), viewport: vp, canvas: c }).promise;
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [pdf, page]);

  // New items land bottom-right, each a little higher than the previous one so they don't overlap.
  const add = (src: string, ratio: number, w = 0.3) =>
    setItems((xs) => {
      const n = xs.filter((i) => i.page === page).length;
      return [...xs, { id: Date.now() + Math.random(), page, src, ratio, w, x: Math.max(0.04, 0.9 - w - n * 0.04), y: Math.max(0.05, 0.8 - n * 0.14) }];
    });
  const today = () => {
    const d = new Date();
    return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`;
  };

  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || !wrap.current) return;
    const W = wrap.current.clientWidth;
    const H = canvas.current?.clientHeight || W * 1.414;
    const dx = (e.clientX - d.sx) / W;
    const dy = (e.clientY - d.sy) / H;
    setItems((xs) =>
      xs.map((it) =>
        it.id !== d.id ? it : d.mode === "move" ? { ...it, x: Math.min(0.98, Math.max(-0.02, d.ox + dx)), y: Math.min(0.98, Math.max(-0.02, d.oy + dy)) } : { ...it, w: Math.min(0.9, Math.max(0.06, d.ow + dx)) }
      )
    );
  };

  const save = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const { PDFDocument } = await pdfLib();
      const doc = await PDFDocument.load(await readBuf(file), { ignoreEncryption: true });
      for (const it of items) {
        const pg = doc.getPage(it.page - 1);
        const { width: PW, height: PH } = pg.getSize();
        const img = await doc.embedPng(await (await fetch(it.src)).arrayBuffer());
        const w = it.w * PW;
        const h = w * it.ratio;
        pg.drawImage(img, { x: it.x * PW, y: PH - it.y * PH - h, width: w, height: h });
      }
      await deliverFile(new Blob([await doc.save()], { type: "application/pdf" }), `${baseName(file.name)} (${t("tlSignedSuffix")}).pdf`);
    } catch (e) {
      toast(`${t("tlFailed")} ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  if (!file || !pdf) return <div className="tl-body"><Drop accept="application/pdf,.pdf" onFiles={(f) => f[0] && load(f[0])} label={t("tlPickPdf")} /></div>;
  const onPage = items.filter((i) => i.page === page);
  return (
    <div className="tl-body">
      <div className="tl-sign-bar">
        <button className="chip sm" onClick={() => setPad(true)}>✍️ {t("tlSig")}</button>
        <button className="chip sm" onClick={() => { const p = textPng(today()); add(p.src, p.ratio, 0.22); }}>📅 {t("tlDate")}</button>
        <button className="chip sm" onClick={() => setStampOpen(true)}>🔵 {t("tlStamp")}</button>
        <button className="chip sm" onClick={() => { const s = prompt(t("tlTextPrompt")); if (s?.trim()) { const p = textPng(s.trim(), "#111", 48); add(p.src, p.ratio, 0.35); } }}>T {t("tlText")}</button>
      </div>
      <div className="tl-pager">
        <button className="icon-btn sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>‹</button>
        <span>{t("tlPageOf", { n: page, m: pdf.numPages })}</span>
        <button className="icon-btn sm" disabled={page >= pdf.numPages} onClick={() => setPage((p) => p + 1)}>›</button>
      </div>
      <div ref={wrap} className="tl-page no-sheet-drag" onPointerMove={onMove} onPointerUp={() => (drag.current = null)} onPointerLeave={() => (drag.current = null)}>
        <canvas ref={canvas} />
        {onPage.map((it) => (
          <div
            key={it.id}
            className="tl-item"
            style={{ left: `${it.x * 100}%`, top: `${it.y * 100}%`, width: `${it.w * 100}%` }}
            onPointerDown={(e) => {
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              drag.current = { id: it.id, mode: (e.target as HTMLElement).classList.contains("tl-size") ? "size" : "move", sx: e.clientX, sy: e.clientY, ox: it.x, oy: it.y, ow: it.w };
            }}
            onPointerMove={onMove}
            onPointerUp={() => (drag.current = null)}
          >
            <img src={it.src} alt="" draggable={false} />
            <button className="tl-del" onPointerDown={(e) => e.stopPropagation()} onClick={() => setItems((xs) => xs.filter((x) => x.id !== it.id))} aria-label={t("delete")}>×</button>
            <span className="tl-size" />
          </div>
        ))}
      </div>
      <p className="tl-note">{t("tlSignNote")}</p>
      <div className="tl-actions">
        <button className="btn btn-secondary" onClick={() => (setFile(null), setPdf(null))}>{t("tlOtherFile")}</button>
        <button className="btn btn-primary" disabled={busy || !items.length} onClick={save}>
          {busy ? <span className="spinner xs" /> : null} {t("tlSaveSigned")}
        </button>
      </div>
      {pad && <SignaturePad onClose={() => setPad(false)} onDone={(src, r) => (setPad(false), add(src, r, 0.28))} />}
      {stampOpen && (
        <div className="sheet-backdrop" onClick={() => setStampOpen(false)}>
          <div className="sheet tool-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-grip" />
            <div className="sheet-head">
              <button className="sheet-x" onClick={() => setStampOpen(false)} aria-label={t("close")}><IconX size={18} /></button>
              <h3>{t("tlStamp")}</h3>
            </div>
            <input className="input" value={stampName} onChange={(e) => setStampName(e.target.value)} placeholder={t("tlStampName")} />
            <input className="input" style={{ marginTop: 8 }} value={stampCenter} onChange={(e) => setStampCenter(e.target.value)} placeholder={t("tlStampCenter")} />
            <div className="tl-actions">
              <button
                className="btn btn-primary"
                disabled={!stampName.trim()}
                onClick={() => {
                  const p = stampPng(stampName.trim(), stampCenter.trim() || today());
                  add(p.src, p.ratio, 0.22);
                  setStampOpen(false);
                }}
              >
                {t("tlAddStamp")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function ToolsPage() {
  const { t } = useApp();
  const [tab, setTab] = useState<Tab>("convert");
  const tabs: [Tab, string][] = [
    ["convert", t("tlConvert")],
    ["merge", t("tlMerge")],
    ["split", t("tlSplit")],
    ["sign", t("tlSign")],
    ["bulk", t("blTab")],
  ];
  return (
    <div className="settings scroll">
      <div className="settings-inner tl-page-wrap">
        <h1 className="settings-title">{t("tlTitle")}</h1>
        <div className="segmented tl-tabs">
          {tabs.map(([k, label]) => (
            <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>
              {label}
            </button>
          ))}
        </div>
        {tab === "convert" ? <Convert /> : tab === "merge" ? <Merge /> : tab === "split" ? <Split /> : tab === "sign" ? <Sign /> : <Bulk />}
      </div>
    </div>
  );
}
