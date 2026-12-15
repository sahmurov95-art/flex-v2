/**
 * File creation: Flex writes a ```flexfile block (JSON header line + Markdown body) and the app turns it into a
 * real Word (.docx), PDF, Excel (.xlsx) or PowerPoint (.pptx) file on demand:
 *
 *   POST /api/files/render  {"type": "docx"|"pdf"|"xlsx"|"pptx", "name": "Hesabat", "content": "# Markdown…"}
 *   → the file bytes (Content-Disposition: attachment)
 *
 * Nothing is stored: the file is rebuilt from the message text every time it is downloaded.
 */
import express from "express";
import type { Router } from "express";
import { readFile } from "fs/promises";
import { fileURLToPath } from "url";
import path from "path";
import { marked } from "marked";
import type { Token, Tokens } from "marked";
import { requireUser } from "./server-auth.ts";
import { ah, HttpError, rateLimit } from "./server-http.ts";

export type FileKind = "docx" | "pdf" | "xlsx" | "pptx";
const MIME: Record<FileKind, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
const MAX_CONTENT = 200_000;
const HERE = path.dirname(fileURLToPath(import.meta.url));

/* ---------------------------------------------------------------- Markdown helpers */

interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
}

const decode = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/** Inline tokens → styled text runs (bold / italic / code); links keep their text. */
function runs(tokens: Token[] | undefined, style: Omit<Run, "text"> = {}): Run[] {
  const out: Run[] = [];
  for (const t of tokens ?? []) {
    switch (t.type) {
      case "strong":
        out.push(...runs((t as Tokens.Strong).tokens, { ...style, bold: true }));
        break;
      case "em":
        out.push(...runs((t as Tokens.Em).tokens, { ...style, italic: true }));
        break;
      case "codespan":
        out.push({ text: decode((t as Tokens.Codespan).text), ...style, code: true });
        break;
      case "link":
        out.push(...runs((t as Tokens.Link).tokens, style));
        break;
      case "br":
        out.push({ text: "\n", ...style });
        break;
      case "text": {
        const tt = t as Tokens.Text;
        if (tt.tokens?.length) out.push(...runs(tt.tokens, style));
        else out.push({ text: decode(tt.text), ...style });
        break;
      }
      default:
        if ("text" in t && typeof t.text === "string") out.push({ text: decode(t.text), ...style });
    }
  }
  return out;
}
/** "{right}" / "{center}" at the start of a paragraph or heading aligns it (official letters: addressee
 * block on the right, title centred). Every line of such a paragraph gets the same alignment. */
const ALIGN_RE = /^\{(right|center)\}\s*/;
const inlineRuns = (src: string, style: Omit<Run, "text"> = {}) => runs(marked.Lexer.lexInline(src), style);
function aligned(raw: string, style: Omit<Run, "text"> = {}): { align: "right" | "center"; lines: Run[][] } | null {
  const m = ALIGN_RE.exec(raw.trim());
  if (!m) return null;
  const lines = raw
    .trim()
    .split("\n")
    .map((l) => l.replace(ALIGN_RE, "").replace(/\\$/, "").trim())
    .filter(Boolean)
    .map((l) => inlineRuns(l, style));
  return { align: m[1] as "right" | "center", lines };
}
const plain = (rs: Run[]) => rs.map((r) => r.text).join("");
const cellRuns = (c: Tokens.TableCell) => runs(c.tokens);

/* ---------------------------------------------------------------- DOCX */

async function toDocx(md: string, title: string): Promise<Buffer> {
  const d = await import("docx");
  const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType, LevelFormat, AlignmentType, BorderStyle, ShadingType, Header, Footer, PageNumber } = d;
  // Same Flex look as the PDF (graphite tables, violet H2 rule, running header); official papers stay classic.
  const official = /\{(right|center)\}|_{6,}/.test(md);
  const tr = (rs: Run[], extra: Record<string, unknown> = {}) =>
    rs.map(
      (r) =>
        new TextRun({
          text: r.text,
          bold: r.bold,
          italics: r.italic,
          ...(r.code ? { font: "Consolas", shading: { type: ShadingType.CLEAR, fill: "F1F1EF", color: "auto" } } : {}),
          ...extra,
        })
    );
  const H = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4];
  const children: Array<InstanceType<typeof Paragraph> | InstanceType<typeof Table>> = [];
  let numbered = 0;

  const block = (tokens: Token[], level = 0) => {
    for (const t of tokens) {
      switch (t.type) {
        case "heading": {
          const h = t as Tokens.Heading;
          const a = aligned(h.text);
          children.push(
            new Paragraph({
              heading: H[Math.min(h.depth, 4) - 1],
              children: tr(a ? a.lines.flat() : runs(h.tokens), { color: official ? "000000" : "1C1C1E", bold: true }),
              spacing: { before: 240, after: 120 },
              ...(!official && !a && h.depth === 2 ? { border: { left: { style: BorderStyle.SINGLE, size: 24, color: "8B5CF6", space: 8 } } } : {}),
              ...(!official && !a && h.depth === 1 ? { border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: "8B5CF6", space: 4 } } } : {}),
              ...(a ? { alignment: a.align === "right" ? AlignmentType.RIGHT : AlignmentType.CENTER } : {}),
            })
          );
          break;
        }
        case "paragraph": {
          const a = aligned((t as Tokens.Paragraph).raw);
          if (a) {
            a.lines.forEach((line, i) =>
              children.push(
                new Paragraph({
                  children: tr(line),
                  alignment: a.align === "right" ? AlignmentType.RIGHT : AlignmentType.CENTER,
                  spacing: { after: i === a.lines.length - 1 ? 140 : 0 },
                })
              )
            );
            break;
          }
          children.push(new Paragraph({ children: tr(runs((t as Tokens.Paragraph).tokens)), spacing: { after: 140 } }));
          break;
        }
        case "list": {
          const l = t as Tokens.List;
          const ref = `num${numbered++}`;
          if (l.ordered) numberingConfig.push(ref);
          for (const item of l.items) {
            const inline = item.tokens.filter((x) => x.type === "text" || x.type === "paragraph");
            const nested = item.tokens.filter((x) => x.type === "list");
            const rs = inline.flatMap((x) => runs((x as Tokens.Text).tokens ?? [{ type: "text", raw: (x as Tokens.Text).text, text: (x as Tokens.Text).text } as Token]));
            const prefix = item.task ? [{ text: item.checked ? "☑ " : "☐ " }] : [];
            children.push(
              new Paragraph({
                children: tr([...prefix, ...rs]),
                ...(l.ordered ? { numbering: { reference: ref, level: Math.min(level, 2) } } : { bullet: { level: Math.min(level, 2) } }),
                spacing: { after: 60 },
              })
            );
            if (nested.length) block(nested, level + 1);
          }
          break;
        }
        case "table": {
          const tb = t as Tokens.Table;
          const border = { style: BorderStyle.SINGLE, size: 4, color: official ? "9A9AA0" : "E3E3E8" };
          const none = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
          const cell = (rs: Run[], head: boolean, zebra = false) =>
            new TableCell({
              children: [new Paragraph({ children: tr(rs, head ? { bold: true, ...(official ? {} : { color: "FFFFFF" }) } : {}) })],
              shading: head
                ? { type: ShadingType.CLEAR, fill: official ? "EFEFF2" : "1C1C1E", color: "auto" }
                : zebra && !official
                  ? { type: ShadingType.CLEAR, fill: "F6F6F8", color: "auto" }
                  : undefined,
              margins: { top: 70, bottom: 70, left: 110, right: 110 },
            });
          children.push(
            new Table({
              width: { size: 100, type: WidthType.PERCENTAGE },
              borders: official
                ? { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border }
                : { top: none, bottom: border, left: none, right: none, insideHorizontal: border, insideVertical: none },
              rows: [
                new TableRow({ tableHeader: true, children: tb.header.map((c) => cell(cellRuns(c), true)) }),
                ...tb.rows.map((r, ri) => new TableRow({ children: r.map((c) => cell(cellRuns(c), false, ri % 2 === 1)) })),
              ],
            })
          );
          children.push(new Paragraph({ children: [] }));
          break;
        }
        case "code": {
          for (const line of (t as Tokens.Code).text.split("\n"))
            children.push(
              new Paragraph({
                children: [new TextRun({ text: line || " ", font: "Consolas", size: 19 })],
                shading: { type: ShadingType.CLEAR, fill: "F4F4F2", color: "auto" },
                spacing: { after: 0 },
              })
            );
          children.push(new Paragraph({ children: [] }));
          break;
        }
        case "blockquote":
          children.push(
            new Paragraph({
              children: tr(runs((t as Tokens.Blockquote).tokens.flatMap((x) => (x as Tokens.Paragraph).tokens ?? [])), { italics: true, color: "555555" }),
              indent: { left: 360 },
              border: { left: { style: BorderStyle.SINGLE, size: 12, color: "BBBBBB", space: 8 } },
            })
          );
          break;
        case "hr":
          children.push(new Paragraph({ children: [], border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "CCCCCC", space: 1 } } }));
          break;
      }
    }
  };
  const numberingConfig: string[] = [];
  block(marked.lexer(md));

  const doc = new Document({
    creator: "Flex AI",
    title,
    styles: { default: { document: { run: { font: "Calibri", size: 22 } } } },
    numbering: {
      config: numberingConfig.map((reference) => ({
        reference,
        levels: [0, 1, 2].map((level) => ({
          level,
          format: [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN][level],
          text: `%${level + 1}.`,
          alignment: AlignmentType.START,
          style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
        })),
      })),
    },
    sections: [
      {
        children,
        headers: official
          ? undefined
          : {
              default: new Header({
                children: [
                  new Paragraph({
                    children: [new TextRun({ text: "Flex", bold: true, size: 17, color: "1C1C1E" }), new TextRun({ text: `   ${title}`, size: 16, color: "8E8E93" })],
                    border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: "E3E3E8", space: 4 } },
                  }),
                ],
              }),
            },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [
                  ...(official ? [] : [new TextRun({ text: "flexmind.app      ", size: 15, color: "8E8E93" })]),
                  new TextRun({ children: [PageNumber.CURRENT, " / ", PageNumber.TOTAL_PAGES], size: 16, color: "6E6E73" }),
                ],
              }),
            ],
          }),
        },
      },
    ],
  });
  return Packer.toBuffer(doc);
}

/* ---------------------------------------------------------------- XLSX (hand-written SpreadsheetML) */

const xmlEsc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
const colName = (i: number) => {
  let s = "";
  for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
};

/** Every Markdown table becomes a sheet (named after the heading above it). */
async function toXlsx(md: string): Promise<Buffer> {
  const JSZip = (await import("jszip")).default;
  const sheets: { name: string; rows: string[][] }[] = [];
  let lastHeading = "";
  for (const t of marked.lexer(md)) {
    if (t.type === "heading") lastHeading = plain(runs((t as Tokens.Heading).tokens));
    if (t.type === "table") {
      const tb = t as Tokens.Table;
      sheets.push({ name: lastHeading, rows: [tb.header.map((c) => plain(cellRuns(c))), ...tb.rows.map((r) => r.map((c) => plain(cellRuns(c))))] });
      lastHeading = "";
    }
  }
  if (!sheets.length) {
    // No table: put each non-empty line in column A so nothing is lost.
    sheets.push({ name: "Sheet1", rows: md.split("\n").filter((l) => l.trim()).map((l) => [l.replace(/^#+\s*|^[-*]\s+/, "")]) });
  }
  const used = new Set<string>();
  sheets.forEach((s, i) => {
    let n = (s.name || `Sheet${i + 1}`).replace(/[\[\]:*?/\\]/g, " ").trim().slice(0, 31) || `Sheet${i + 1}`;
    while (used.has(n.toLowerCase())) n = `${n.slice(0, 28)} ${i + 1}`;
    used.add(n.toLowerCase());
    s.name = n;
  });

  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets
      .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
      .join("")}</Types>`
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`
  );
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
      .map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join("")}</sheets></workbook>`
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
      .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
      .join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
  );
  // Style 0 = normal, 1 = bold header with fill and border.
  zip.file(
    "xl/styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEDEDEA"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border/><border><bottom style="thin"><color rgb="FF999999"/></bottom></border></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf fontId="0" fillId="0" borderId="0"/><xf fontId="1" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1"/></cellXfs></styleSheet>`
  );
  sheets.forEach((s, si) => {
    const width = Math.max(...s.rows.map((r) => r.length), 1);
    const cols = Array.from({ length: width }, (_, c) =>
      Math.min(60, Math.max(8, ...s.rows.map((r) => (r[c] ?? "").length + 2)))
    );
    const rowsXml = s.rows
      .map((r, ri) => {
        const cells = r
          .map((raw, ci) => {
            const ref = `${colName(ci)}${ri + 1}`;
            const v = raw.trim();
            const style = ri === 0 ? ' s="1"' : "";
            if (!v) return "";
            if (ri > 0 && v.startsWith("=")) return `<c r="${ref}"${style}><f>${xmlEsc(v.slice(1))}</f></c>`;
            const num = v.replace(/[\s ]/g, "").replace(/^(\$|€|₼|AZN)|(\$|€|₼|AZN|%)$/g, "");
            if (ri > 0 && /^-?\d+([.,]\d+)?$/.test(num) && !/^0\d/.test(num))
              return `<c r="${ref}"${style}><v>${Number(num.replace(",", ".")) / (v.endsWith("%") ? 100 : 1)}</v></c>`;
            return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`;
          })
          .join("");
        return `<row r="${ri + 1}">${cells}</row>`;
      })
      .join("");
    zip.file(
      `xl/worksheets/sheet${si + 1}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols
        .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
        .join("")}</cols><sheetData>${rowsXml}</sheetData></worksheet>`
    );
  });
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

/* ---------------------------------------------------------------- PPTX */

interface Slide {
  title: string;
  subtitle?: string;
  bullets: { runs: Run[]; level: number }[];
  table?: string[][];
  code?: string;
}

/** "# Title" → title slide; every "## Heading" (or ---) starts a new content slide. */
function toSlides(md: string): { cover: { title: string; subtitle: string }; slides: Slide[] } {
  const cover = { title: "", subtitle: "" };
  const slides: Slide[] = [];
  let cur: Slide | null = null;
  const start = (title: string) => {
    cur = { title, bullets: [] };
    slides.push(cur);
  };
  const addList = (l: Tokens.List, level: number) => {
    for (const it of l.items) {
      const rs = it.tokens.filter((x) => x.type === "text" || x.type === "paragraph").flatMap((x) => runs((x as Tokens.Text).tokens));
      if (!cur) start("");
      cur!.bullets.push({ runs: rs, level });
      for (const n of it.tokens.filter((x) => x.type === "list")) addList(n as Tokens.List, level + 1);
    }
  };
  for (const t of marked.lexer(md)) {
    if (t.type === "heading") {
      const h = t as Tokens.Heading;
      const text = plain(runs(h.tokens));
      if (h.depth === 1 && !cover.title && !slides.length) cover.title = text;
      else if (h.depth <= 2) start(text);
      else {
        if (!cur) start("");
        cur!.bullets.push({ runs: [{ text, bold: true }], level: 0 });
      }
    } else if (t.type === "hr") start("");
    else if (t.type === "paragraph") {
      const rs = runs((t as Tokens.Paragraph).tokens);
      if (!slides.length && cover.title && !cover.subtitle) cover.subtitle = plain(rs);
      else {
        if (!cur) start("");
        cur!.bullets.push({ runs: rs, level: -1 });
      }
    } else if (t.type === "list") addList(t as Tokens.List, 0);
    else if (t.type === "table") {
      const tb = t as Tokens.Table;
      if (!cur) start("");
      cur!.table = [tb.header.map((c) => plain(cellRuns(c))), ...tb.rows.map((r) => r.map((c) => plain(cellRuns(c))))];
    } else if (t.type === "code") {
      if (!cur) start("");
      cur!.code = (t as Tokens.Code).text;
    }
  }
  return { cover, slides: slides.filter((s) => s.title || s.bullets.length || s.table || s.code) };
}

async function toPptx(md: string, title: string): Promise<Buffer> {
  const PptxGenJS = (await import("pptxgenjs")).default;
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE"; // 13.33 × 7.5 in
  pptx.author = "Flex AI";
  pptx.title = title;
  const INK = "1C1C1B";
  const MUTED = "6B6B66";
  const FONT = "Calibri";
  const { cover, slides } = toSlides(md);

  const c = pptx.addSlide();
  c.background = { color: "0B0B0B" };
  c.addShape(pptx.ShapeType.rect, { x: 0.8, y: 3.05, w: 0.12, h: 1.3, fill: { color: "D4D4CF" }, line: { color: "D4D4CF" } });
  c.addText(cover.title || title, { x: 1.15, y: 2.6, w: 11, h: 1.4, fontFace: FONT, fontSize: 44, bold: true, color: "F5F4EF", valign: "bottom" });
  if (cover.subtitle) c.addText(cover.subtitle, { x: 1.15, y: 4.05, w: 11, h: 1, fontFace: FONT, fontSize: 20, color: "B9B7AE", valign: "top" });

  for (const s of slides) {
    const sl = pptx.addSlide();
    sl.background = { color: "FFFFFF" };
    sl.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 13.33, h: 0.12, fill: { color: "1C1C1B" }, line: { color: "1C1C1B" } });
    if (s.title) sl.addText(s.title, { x: 0.7, y: 0.45, w: 11.9, h: 0.9, fontFace: FONT, fontSize: 30, bold: true, color: INK });
    let y = s.title ? 1.5 : 0.7;
    const hasSide = (s.table || s.code) && s.bullets.length;
    const textW = hasSide ? 5.8 : 11.9;
    if (s.bullets.length) {
      // One paragraph per bullet: paragraph props go on its first run, breakLine on its last run.
      const parts = s.bullets.flatMap((b, i) => {
        const rs = b.runs.length ? b.runs : [{ text: " " }];
        return rs.map((r, j) => ({
          text: r.text.replace(/\n/g, " "),
          options: {
            bold: r.bold,
            italic: r.italic,
            fontFace: r.code ? "Consolas" : FONT,
            ...(j === 0 ? (b.level >= 0 ? { bullet: { indent: 18 }, indentLevel: b.level } : { bullet: false }) : {}),
            ...(j === rs.length - 1 && i < s.bullets.length - 1 ? { breakLine: true } : {}),
          },
        }));
      });
      sl.addText(parts, { x: 0.7, y, w: textW, h: 7.5 - y - 0.5, fontSize: s.bullets.length > 7 ? 16 : 20, color: INK, valign: "top", paraSpaceAfter: 8, fit: "shrink" });
    }
    const sideX = hasSide ? 6.9 : 0.7;
    const sideW = hasSide ? 5.7 : 11.9;
    if (s.table) {
      const rows = s.table.map((r, ri) =>
        r.map((text) => ({ text, options: ri === 0 ? { bold: true, fill: { color: "EDEDEA" }, color: INK } : { color: INK } }))
      );
      sl.addTable(rows, { x: sideX, y, w: sideW, fontFace: FONT, fontSize: s.table.length > 8 ? 11 : 14, border: { type: "solid", pt: 0.75, color: "BFBFBF" }, autoPage: false });
    } else if (s.code) {
      sl.addText(s.code, { x: sideX, y, w: sideW, h: 7.5 - y - 0.5, fontFace: "Consolas", fontSize: 13, color: "E8E6DC", fill: { color: "1C1C1B" }, valign: "top", margin: 12, fit: "shrink" });
    }
    sl.addText(title, { x: 0.7, y: 7.0, w: 9, h: 0.3, fontFace: FONT, fontSize: 10, color: MUTED });
  }
  return (await pptx.write({ outputType: "nodebuffer" })) as Buffer;
}

/* ---------------------------------------------------------------- PDF */

let fontCache: { regular: Uint8Array; bold: Uint8Array; mono: Uint8Array } | null = null;
async function fontBytes() {
  fontCache ??= {
    regular: await readFile(path.join(HERE, "fonts/LiberationSans-Regular.ttf")),
    bold: await readFile(path.join(HERE, "fonts/LiberationSans-Bold.ttf")),
    mono: await readFile(path.join(HERE, "fonts/LiberationMono-Regular.ttf")),
  };
  return fontCache;
}

/** Characters the embedded fonts lack. */
const pdfSafe = (s: string) => s.replace(/₼/g, "AZN").replace(/[​-‍﻿]/g, "").replace(/\t/g, "    ");

async function toPdf(md: string, title: string): Promise<Buffer> {
  const { PDFDocument, rgb, StandardFonts } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  pdf.setCreator("Flex AI");
  type PFont = Awaited<ReturnType<typeof pdf.embedFont>>;
  let F: { regular: PFont; bold: PFont; mono: PFont };
  let clean = pdfSafe;
  try {
    const fontkit = (await import("@pdf-lib/fontkit")).default;
    pdf.registerFontkit(fontkit);
    const b = await fontBytes();
    F = { regular: await pdf.embedFont(b.regular, { subset: true }), bold: await pdf.embedFont(b.bold, { subset: true }), mono: await pdf.embedFont(b.mono, { subset: true }) };
  } catch (err) {
    // Should never happen in production (fontkit + fonts/ ship with the app). If it does, PDFs lose ə/ş/ı —
    // report it to Admin → Xətalar instead of failing silently.
    void import("./server-errors.ts").then((m) =>
      m.storeError({ source: "server", message: `PDF fonts unavailable, Azerbaijani letters transliterated: ${(err as Error).message}` })
    ).catch(() => {});
    // Fallback (fontkit missing): standard fonts only cover Latin-1, so transliterate the rest.
    F = { regular: await pdf.embedFont(StandardFonts.Helvetica), bold: await pdf.embedFont(StandardFonts.HelveticaBold), mono: await pdf.embedFont(StandardFonts.Courier) };
    const map: Record<string, string> = { ə: "e", Ə: "E", ş: "s", Ş: "S", ğ: "g", Ğ: "G", ı: "i", İ: "I", "•": "-", "—": "-", "–": "-", "“": '"', "”": '"', "’": "'", "…": "..." };
    clean = (s) => pdfSafe(s).replace(/[^\x00-\xFF]/g, (ch) => map[ch] ?? "?");
  }

  const W = 595.28;
  const H = 841.89;
  const M = 56;
  const CW = W - 2 * M;
  // Flex look: graphite ink, steel greys, one violet accent. Official papers (ərizə, müqavilə, akt — they use
  // {right}/{center} markers or ________ blanks) stay classic: no Flex header/logo, black-and-white tables.
  const official = /\{(right|center)\}|_{6,}/.test(md);
  const hex = (h: string) => rgb(parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255);
  const INK = hex("1c1c1e");
  const MUTED = hex("6e6e73");
  const LINE = hex("e3e3e8");
  const ZEBRA = hex("f6f6f8");
  const ACCENT = hex("8b5cf6");
  const STEEL = hex("8e8e93");
  const WHITE = rgb(1, 1, 1);
  const TOP = official ? M : M + 14; // room for the running header
  const BOTTOM = M;
  let logo: Awaited<ReturnType<typeof pdf.embedPng>> | null = null;
  if (!official) logo = await readFile(path.join(HERE, "icon-192.png")).then((b) => pdf.embedPng(b)).catch(() => null);
  let page = pdf.addPage([W, H]);
  let y = H - TOP;
  const ensure = (h: number) => {
    if (y - h < BOTTOM) {
      page = pdf.addPage([W, H]);
      y = H - TOP;
    }
  };
  /** Horizontal gradient bar (pdf-lib has no gradients: thin slices). */
  const grad = (x: number, yy: number, w: number, h: number, from: ReturnType<typeof rgb>, to: ReturnType<typeof rgb>, steps = 32) => {
    const f = from as unknown as { red: number; green: number; blue: number };
    const t = to as unknown as { red: number; green: number; blue: number };
    for (let i = 0; i < steps; i++) {
      const k = i / (steps - 1);
      page.drawRectangle({ x: x + (w / steps) * i, y: yy, width: w / steps + 0.4, height: h, color: rgb(f.red + (t.red - f.red) * k, f.green + (t.green - f.green) * k, f.blue + (t.blue - f.blue) * k) });
    }
  };
  let firstHeading = true;
  const fontOf = (r: Run) => (r.code ? F.mono : r.bold ? F.bold : F.regular);

  /** Lays out styled runs with word wrapping. Returns nothing; advances y. */
  const flow = (rs: Run[], size: number, x0 = M, width = CW, color = INK, lineGap = 1.38, align: "left" | "right" | "center" = "left") => {
    const words: { text: string; font: PFont; space: boolean }[] = [];
    for (const r of rs) {
      const parts = clean(r.text).split(/(\s+)/);
      for (const p of parts) {
        if (!p) continue;
        if (/\n/.test(p)) words.push({ text: "\n", font: fontOf(r), space: false });
        else words.push({ text: p, font: fontOf(r), space: /^\s+$/.test(p) });
      }
    }
    const lh = size * lineGap;
    let line: typeof words = [];
    let lw = 0;
    const flush = () => {
      while (line.length && line[line.length - 1].space) line.pop();
      ensure(lh);
      const used = line.reduce((a, w) => a + (w.space ? w.font.widthOfTextAtSize(" ", size) : w.font.widthOfTextAtSize(w.text, size)), 0);
      let x = align === "right" ? x0 + width - used : align === "center" ? x0 + (width - used) / 2 : x0;
      for (const w of line) {
        page.drawText(w.space ? " " : w.text, { x, y: y - size, size, font: w.font, color });
        x += w.space ? w.font.widthOfTextAtSize(" ", size) : w.font.widthOfTextAtSize(w.text, size);
      }
      y -= lh;
      line = [];
      lw = 0;
    };
    for (const w of words) {
      if (w.text === "\n") {
        flush();
        continue;
      }
      if (w.space && !line.length) continue;
      const ww = w.space ? w.font.widthOfTextAtSize(" ", size) : w.font.widthOfTextAtSize(w.text, size);
      if (lw + ww > width && line.length) {
        flush();
        if (w.space) continue;
      }
      // A single word longer than the line: hard-break it.
      if (!w.space && ww > width) {
        let chunk = "";
        for (const ch of w.text) {
          if (w.font.widthOfTextAtSize(chunk + ch, size) > width) {
            line.push({ ...w, text: chunk });
            flush();
            chunk = "";
          }
          chunk += ch;
        }
        line.push({ ...w, text: chunk });
        lw = w.font.widthOfTextAtSize(chunk, size);
        continue;
      }
      line.push(w);
      lw += ww;
    }
    if (line.length) flush();
  };

  const block = (tokens: Token[], indent = 0) => {
    for (const t of tokens) {
      switch (t.type) {
        case "heading": {
          const h = t as Tokens.Heading;
          const a = aligned(h.text, { bold: true });
          const title = !official && firstHeading && h.depth === 1 && !a;
          firstHeading = false;
          const size = title ? 26 : [21, 15.5, 13, 11.5][Math.min(h.depth, 4) - 1];
          y -= title ? 4 : h.depth <= 2 ? 14 : 10;
          ensure(size * 2.6);
          if (!official && !a && h.depth === 2) {
            // H2: short violet → steel bar on the left
            grad(M + indent, y - size * 1.08, 3.2, size * 1.05, ACCENT, STEEL, 8);
            flow(runs(h.tokens, { bold: true }), size, M + indent + 11, CW - indent - 11, INK, 1.25);
          } else {
            flow(a ? a.lines.flat() : runs(h.tokens, { bold: true }), size, M + indent, CW - indent, h.depth >= 4 && !official ? MUTED : INK, 1.2, a?.align);
          }
          if (title) {
            // Title underline: graphite → violet, then breathing room
            grad(M, y - 4, 64, 3.2, INK, ACCENT, 24);
            y -= 18;
          } else y -= 4;
          break;
        }
        case "paragraph": {
          const a = aligned((t as Tokens.Paragraph).raw);
          if (a) for (const line of a.lines) flow(line, 11, M + indent, CW - indent, INK, 1.38, a.align);
          else flow(runs((t as Tokens.Paragraph).tokens), 11, M + indent, CW - indent);
          y -= 6;
          break;
        }
        case "list": {
          const l = t as Tokens.List;
          l.items.forEach((it, i) => {
            const marker = it.task ? (it.checked ? "[x]" : "[ ]") : l.ordered ? `${(Number(l.start) || 1) + i}.` : "•";
            ensure(16);
            const yy = y;
            if (marker === "•") page.drawCircle({ x: M + indent + 7, y: yy - 7.4, size: 2.1, color: official ? INK : ACCENT });
            else page.drawText(clean(marker), { x: M + indent + 2, y: yy - 11, size: 11, font: l.ordered ? F.bold : F.regular, color: official ? INK : MUTED });
            const inline = it.tokens.filter((x) => x.type === "text" || x.type === "paragraph").flatMap((x) => runs((x as Tokens.Text).tokens));
            flow(inline, 11, M + indent + 22, CW - indent - 22);
            y -= 2;
            const nested = it.tokens.filter((x) => x.type === "list");
            if (nested.length) block(nested, indent + 18);
          });
          y -= 6;
          break;
        }
        case "code": {
          const lines = clean((t as Tokens.Code).text).split("\n");
          const size = 9;
          const lh = size * 1.45;
          for (let i = 0; i < lines.length; ) {
            ensure(lh + 12);
            const fit = Math.max(1, Math.min(lines.length - i, Math.floor((y - M - 12) / lh)));
            const h = fit * lh + 12;
            page.drawRectangle({ x: M + indent, y: y - h, width: CW - indent, height: h, color: official ? ZEBRA : INK });
            let yy = y - 6;
            for (const ln of lines.slice(i, i + fit)) {
              page.drawText(ln.slice(0, 110), { x: M + indent + 8, y: yy - size, size, font: F.mono, color: official ? INK : hex("e5e5ea") });
              yy -= lh;
            }
            y -= h;
            i += fit;
          }
          y -= 10;
          break;
        }
        case "table": {
          const tb = t as Tokens.Table;
          const rows = [tb.header.map(cellRuns), ...tb.rows.map((r) => r.map(cellRuns))];
          const n = Math.max(...rows.map((r) => r.length));
          const colW = (CW - indent) / n;
          const size = n > 5 ? 8.5 : 10;
          rows.forEach((r, ri) => {
            // Measure row height by laying out on a scratch basis (count wrapped lines).
            const linesIn = (rs: Run[]) => {
              const txt = clean(plain(rs));
              let lines = 1;
              let lw = 0;
              for (const w of txt.split(/\s+/)) {
                const ww = (ri === 0 ? F.bold : F.regular).widthOfTextAtSize(w + " ", size);
                if (lw + ww > colW - 10 && lw > 0) {
                  lines++;
                  lw = ww;
                } else lw += ww;
              }
              return lines;
            };
            const rh = Math.max(...r.map(linesIn)) * size * 1.35 + (ri === 0 ? 11 : 9);
            ensure(rh);
            const top = y;
            const x0 = M + indent;
            const head = ri === 0;
            // Flex: graphite header with white text + zebra rows, horizontal hairlines only.
            // Official: light header, full grid (what offices expect on a contract/act).
            if (head) page.drawRectangle({ x: x0, y: top - rh, width: CW - indent, height: rh, color: official ? hex("efeff2") : INK });
            else if (!official && ri % 2 === 0) page.drawRectangle({ x: x0, y: top - rh, width: CW - indent, height: rh, color: ZEBRA });
            r.forEach((cell, ci) => {
              const saveY = y;
              y = top - (head ? 5.5 : 4.5);
              flow(head ? cell.map((c) => ({ ...c, bold: true })) : cell, size, x0 + ci * colW + 6, colW - 12, head && !official ? WHITE : INK, 1.35);
              y = saveY;
            });
            const gridColor = official ? hex("9a9aa0") : LINE;
            if (official)
              for (let ci = 0; ci <= n; ci++)
                page.drawLine({ start: { x: x0 + ci * colW, y: top }, end: { x: x0 + ci * colW, y: top - rh }, thickness: 0.5, color: gridColor });
            if (official || !head) page.drawLine({ start: { x: x0, y: top }, end: { x: W - M, y: top }, thickness: 0.5, color: gridColor });
            page.drawLine({ start: { x: x0, y: top - rh }, end: { x: W - M, y: top - rh }, thickness: official ? 0.5 : 0.6, color: gridColor });
            y = top - rh;
          });
          y -= 12;
          break;
        }
        case "blockquote": {
          const startY = y;
          block((t as Tokens.Blockquote).tokens, indent + 14);
          page.drawLine({ start: { x: M + indent + 3, y: startY }, end: { x: M + indent + 3, y: y + 6 }, thickness: 2.4, color: official ? hex("bdbdc2") : ACCENT });
          break;
        }
        case "hr":
          ensure(14);
          if (official) page.drawLine({ start: { x: M, y: y - 6 }, end: { x: W - M, y: y - 6 }, thickness: 0.6, color: LINE });
          else grad(M, y - 6.4, CW, 0.8, LINE, ACCENT, 48);
          y -= 16;
          break;
        case "space":
          break;
      }
    }
  };
  block(marked.lexer(md));

  // Running header (Flex documents) + footer with page numbers.
  const pages = pdf.getPages();
  const docTitle = clean(title).slice(0, 90);
  pages.forEach((p, i) => {
    const label = `${i + 1} / ${pages.length}`;
    if (!official) {
      const hy = H - 34;
      if (logo) p.drawImage(logo, { x: M, y: hy - 3, width: 13, height: 13 });
      p.drawText("Flex", { x: M + (logo ? 18 : 0), y: hy, size: 9, font: F.bold, color: INK });
      const tw = F.regular.widthOfTextAtSize(docTitle, 8);
      if (i > 0 || pages.length > 1) p.drawText(docTitle, { x: W - M - tw, y: hy + 0.5, size: 8, font: F.regular, color: MUTED });
      p.drawLine({ start: { x: M, y: hy - 9 }, end: { x: W - M, y: hy - 9 }, thickness: 0.5, color: LINE });
      p.drawLine({ start: { x: M, y: 40 }, end: { x: W - M, y: 40 }, thickness: 0.5, color: LINE });
      p.drawText("flexmind.app", { x: M, y: 27, size: 7.5, font: F.regular, color: STEEL });
    }
    p.drawText(label, { x: W - M - F.regular.widthOfTextAtSize(label, 8), y: 27, size: 8, font: F.regular, color: MUTED });
  });
  return Buffer.from(await pdf.save());
}

/* ---------------------------------------------------------------- API */

export async function renderFile(type: FileKind, name: string, content: string): Promise<Buffer> {
  switch (type) {
    case "docx":
      return toDocx(content, name);
    case "xlsx":
      return toXlsx(content);
    case "pptx":
      return toPptx(content, name);
    case "pdf":
      return toPdf(content, name);
  }
}

export const isFileKind = (v: unknown): v is FileKind => v === "docx" || v === "pdf" || v === "xlsx" || v === "pptx";

export function filesRouter(): Router {
  const r = express.Router();
  const limiter = rateLimit({ windowMs: 60_000, max: 30, key: (req) => `files:${req.ip}` });
  r.post(
    "/render",
    limiter,
    requireUser,
    express.json({ limit: "512kb" }),
    ah(async (req, res) => {
      const type = req.body?.type;
      const content = typeof req.body?.content === "string" ? req.body.content : "";
      if (!isFileKind(type)) throw new HttpError(400, "Fayl növü dəstəklənmir.");
      if (!content.trim() || content.length > MAX_CONTENT) throw new HttpError(400, "Faylın məzmunu boşdur və ya çox böyükdür.");
      const base =
        String(req.body?.name ?? "Flex")
          .replace(/\.(docx|pdf|xlsx|pptx)$/i, "")
          .replace(/[\\/:*?"<>|\u0000-\u001F]/g, " ")
          .trim()
          .slice(0, 80) || "Flex";
      const buf = await renderFile(type, base, content);
      const file = `${base}.${type}`;
      res
        .status(200)
        .set({
          "Content-Type": MIME[type],
          "Content-Length": String(buf.length),
          "Content-Disposition": `attachment; filename="${file.replace(/[^\x20-\x7E]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(file)}`,
          "Cache-Control": "no-store",
        })
        .end(buf);
    })
  );
  return r;
}
