/**
 * Documents: read Office files, split big documents into chunks and find the right chunks for a question (RAG).
 *
 *  • parseOffice — DOCX (headings, lists, tables), XLSX (every sheet as a Markdown table), PPTX (slides + notes),
 *    read straight from the Office XML with jszip. PDFs and images (incl. scans → OCR) are read by Gemini itself.
 *  • indexDocument — splits text into ~1.5k-character chunks (with their page / sheet / slide / heading label),
 *    stores them in doc_chunks with a full-text index and, when available, a Gemini embedding.
 *  • retrieve — hybrid search: Postgres full-text (exact words, numbers, names) + embeddings (meaning),
 *    fused with reciprocal-rank fusion. Used when a document is too big to give the model whole.
 */
import { ai } from "./server-ai.ts";
import { recordAiUsage } from "./server-costs.ts";
import { q } from "./server-db.ts";

export const OFFICE_MIME: Record<string, "docx" | "xlsx" | "pptx"> = {
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
};
export function officeKind(name: string, mime: string): "docx" | "xlsx" | "pptx" | null {
  if (OFFICE_MIME[mime]) return OFFICE_MIME[mime];
  const m = name.toLowerCase().match(/\.(docx|xlsx|pptx)$/);
  return m ? (m[1] as "docx" | "xlsx" | "pptx") : null;
}

const ent = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ").trim();
const mdTable = (rows: string[][]) => {
  const w = Math.max(...rows.map((r) => r.length));
  if (!rows.length || !w) return "";
  const pad = (r: string[]) => [...r, ...Array(w - r.length).fill("")].map(cell);
  const [head, ...body] = rows;
  return [`| ${pad(head).join(" | ")} |`, `| ${Array(w).fill("---").join(" | ")} |`, ...body.map((r) => `| ${pad(r).join(" | ")} |`)].join("\n");
};

/* ───────── DOCX ───────── */
function docxParagraph(p: string): string {
  let text = "";
  for (const m of p.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br[^>]*\/>/g)) text += m[1] !== undefined ? ent(m[1]) : m[0].startsWith("<w:tab") ? "\t" : "\n";
  text = text.trim();
  if (!text) return "";
  const style = p.match(/<w:pStyle w:val="([^"]+)"/)?.[1] ?? "";
  const h = style.match(/^(?:Heading|heading|Başlıq)\s?(\d)/)?.[1] ?? (style === "Title" ? "1" : "");
  if (h) return `${"#".repeat(Math.min(6, Number(h)))} ${text}`;
  if (/<w:numPr>/.test(p) || /List/i.test(style)) return `- ${text}`;
  return text;
}
async function parseDocx(zip: import("jszip")): Promise<string> {
  const xml = (await zip.file("word/document.xml")?.async("string")) ?? "";
  const body = xml.slice(xml.indexOf("<w:body"), xml.lastIndexOf("</w:body>"));
  const out: string[] = [];
  // Walk tables and paragraphs in document order.
  const re = /<w:tbl>[\s\S]*?<\/w:tbl>|<w:p[ >][\s\S]*?<\/w:p>/g;
  for (const m of body.matchAll(re)) {
    const block = m[0];
    if (block.startsWith("<w:tbl>")) {
      const rows = [...block.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map((r) =>
        [...r[0].matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map((c) =>
          [...c[0].matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map((p) => docxParagraph(p[0])).filter(Boolean).join(" ")
        )
      );
      const t = mdTable(rows);
      if (t) out.push(t);
    } else {
      const p = docxParagraph(block);
      if (p) out.push(p);
    }
  }
  return out.join("\n\n");
}

/* ───────── XLSX ───────── */
const colIndex = (ref: string) => {
  const letters = ref.replace(/\d+/g, "");
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};
async function parseXlsx(zip: import("jszip")): Promise<string> {
  const shared: string[] = [];
  const ss = (await zip.file("xl/sharedStrings.xml")?.async("string")) ?? "";
  for (const si of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(ent([...si[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")));
  const wb = (await zip.file("xl/workbook.xml")?.async("string")) ?? "";
  const rels = (await zip.file("xl/_rels/workbook.xml.rels")?.async("string")) ?? "";
  const target = new Map<string, string>();
  for (const r of rels.matchAll(/<Relationship [^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) target.set(r[1], r[2]);
  for (const r of rels.matchAll(/<Relationship [^>]*Target="([^"]+)"[^>]*Id="([^"]+)"/g)) target.set(r[2], r[1]);
  const out: string[] = [];
  for (const s of wb.matchAll(/<sheet [^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)) {
    const t = (target.get(s[2]) ?? "").replace(/^\/?xl\//, "");
    const xml = (await zip.file(`xl/${t}`)?.async("string")) ?? "";
    const grid: string[][] = [];
    let rowsSeen = 0;
    for (const row of xml.matchAll(/<row [^>]*>([\s\S]*?)<\/row>/g)) {
      if (++rowsSeen > 3000) break;
      const r: string[] = [];
      for (const c of row[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1];
        const ref = attrs.match(/r="([A-Z]+\d+)"/)?.[1] ?? "";
        const type = attrs.match(/t="(\w+)"/)?.[1] ?? "";
        const inner = c[2] ?? "";
        const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        const f = inner.match(/<f[^>]*>([\s\S]*?)<\/f>/)?.[1];
        let val = "";
        if (type === "s" && v !== undefined) val = shared[Number(v)] ?? "";
        else if (type === "inlineStr") val = ent([...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(""));
        else if (type === "b") val = v === "1" ? "TRUE" : "FALSE";
        else if (v !== undefined) val = ent(v);
        if (f && !val) val = `=${ent(f)}`;
        const ci = ref ? colIndex(ref) : r.length;
        if (ci < 60) r[ci] = val;
      }
      if (r.some((x) => x && x.trim())) grid.push(Array.from(r, (x) => x ?? ""));
    }
    out.push(`### ${ent(s[1])}${rowsSeen > 3000 ? " (first 3000 rows)" : ""}\n\n${mdTable(grid) || "(empty)"}`);
  }
  return out.join("\n\n");
}

/* ───────── PPTX ───────── */
const pptText = (xml: string) =>
  [...xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)]
    .map((p) => ent([...p[1].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((t) => t[1]).join("")).trim())
    .filter(Boolean);
async function parsePptx(zip: import("jszip")): Promise<string> {
  const pres = (await zip.file("ppt/presentation.xml")?.async("string")) ?? "";
  const rels = (await zip.file("ppt/_rels/presentation.xml.rels")?.async("string")) ?? "";
  const target = new Map<string, string>();
  for (const r of rels.matchAll(/<Relationship [^>]*>/g)) {
    const id = r[0].match(/Id="([^"]+)"/)?.[1];
    const t = r[0].match(/Target="([^"]+)"/)?.[1];
    if (id && t) target.set(id, t);
  }
  let order = [...pres.matchAll(/<p:sldId [^>]*r:id="([^"]+)"/g)].map((m) => target.get(m[1])).filter(Boolean) as string[];
  if (!order.length)
    order = Object.keys(zip.files)
      .filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))
      .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]))
      .map((f) => f.replace("ppt/", ""));
  const out: string[] = [];
  let n = 0;
  for (const t of order) {
    const path = `ppt/${t.replace(/^\/?ppt\//, "")}`;
    const xml = (await zip.file(path)?.async("string")) ?? "";
    const lines = pptText(xml);
    // Speaker notes via the slide's own relationships.
    const relPath = path.replace(/slides\/(slide\d+\.xml)$/, "slides/_rels/$1.rels");
    const srels = (await zip.file(relPath)?.async("string")) ?? "";
    const notesT = srels.match(/Target="\.\.\/notesSlides\/(notesSlide\d+\.xml)"/)?.[1];
    const notes = notesT ? pptText((await zip.file(`ppt/notesSlides/${notesT}`)?.async("string")) ?? "").filter((l) => !/^\d+$/.test(l)) : [];
    n++;
    out.push(`## Slide ${n}${lines[0] ? `: ${lines[0]}` : ""}\n${lines.slice(1).join("\n")}${notes.length ? `\n\n_Notes:_ ${notes.join(" ")}` : ""}`.trim());
  }
  return out.join("\n\n");
}

/** Office file → Markdown text (structure kept: headings, lists, tables, sheets, slides). */
export async function parseOffice(kind: "docx" | "xlsx" | "pptx", data: Buffer): Promise<string> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(data);
  const text = kind === "docx" ? await parseDocx(zip) : kind === "xlsx" ? await parseXlsx(zip) : await parsePptx(zip);
  return text.replace(/\n{3,}/g, "\n\n").trim();
}

/* ───────── Chunks, embeddings, retrieval ───────── */
const CHUNK = 1500;
const OVERLAP = 200;
const SECTION = /^(#{1,6} .+|--- ?Page \d+ ?---|## Slide \d+.*|### .+)$/i;

export function chunkText(text: string): { content: string; label: string }[] {
  const paras = text.split(/\n{2,}/);
  const out: { content: string; label: string }[] = [];
  let buf = "";
  let label = "";
  let bufLabel = "";
  const flush = () => {
    const c = buf.trim();
    if (c) out.push({ content: c, label: bufLabel });
    // Overlap with the previous chunk, starting at a word boundary.
    const tail = c.length > OVERLAP ? c.slice(-OVERLAP) : "";
    buf = tail.includes(" ") ? tail.slice(tail.indexOf(" ") + 1) : tail;
    bufLabel = label;
  };
  for (const raw of paras) {
    const p = raw.trim();
    if (!p) continue;
    const first = p.split("\n")[0];
    if (SECTION.test(first)) label = first.replace(/^#+\s*/, "").replace(/-+/g, "").trim().slice(0, 80);
    if (!buf) bufLabel = label;
    if (buf.length + p.length > CHUNK && buf.length > OVERLAP) flush();
    // A single huge paragraph / table is cut on line breaks.
    if (p.length > CHUNK * 1.5) {
      for (const line of p.split("\n")) {
        if (buf.length + line.length > CHUNK && buf.length > OVERLAP) flush();
        buf += (buf ? "\n" : "") + line;
      }
    } else buf += (buf ? "\n\n" : "") + p;
  }
  if (buf.trim().length > OVERLAP || !out.length) flush();
  return out;
}

const EMBED_MODEL = process.env.FLEX_EMBED_MODEL || "gemini-embedding-001";
let embedBroken = 0; // timestamp of the last failure — skip embeddings for 10 min after one

async function embed(texts: string[], task: "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY", userId?: string): Promise<(number[] | null)[]> {
  if (!texts.length) return [];
  if (Date.now() - embedBroken < 600_000) return texts.map(() => null);
  const out: (number[] | null)[] = [];
  try {
    for (let i = 0; i < texts.length; i += 100) {
      const batch = texts.slice(i, i + 100).map((t) => t.slice(0, 6000));
      const r = await ai().models.embedContent({
        model: EMBED_MODEL,
        contents: batch,
        config: { taskType: task, outputDimensionality: 768, abortSignal: AbortSignal.timeout(60_000) },
      });
      const embs = r.embeddings ?? [];
      for (let j = 0; j < batch.length; j++) out.push(embs[j]?.values ?? null);
      recordAiUsage({ kind: "chat", model: EMBED_MODEL, input: Math.round(batch.join(" ").length / 4), output: 0, userId });
    }
    return out;
  } catch (e) {
    embedBroken = Date.now();
    console.warn("[rag] embeddings unavailable, using full-text search:", (e as Error).message);
    return texts.map(() => null);
  }
}

export type DocScope = { mediaId?: string; projectFileId?: string; projectId?: string | null; userId: string };

export async function isIndexed(s: { mediaId?: string; projectFileId?: string }): Promise<boolean> {
  const [r] = s.mediaId
    ? await q<{ n: number }>("select count(*)::int as n from doc_chunks where media_id = $1", [s.mediaId])
    : await q<{ n: number }>("select count(*)::int as n from doc_chunks where project_file_id = $1", [s.projectFileId]);
  return (r?.n ?? 0) > 0;
}

/** Split + embed + store one document. Safe to call again (replaces the old chunks). */
export async function indexDocument(scope: DocScope, name: string, text: string): Promise<number> {
  const chunks = chunkText(text).slice(0, 4000);
  if (!chunks.length) return 0;
  const vecs = await embed(
    chunks.map((c) => `${name}${c.label ? ` — ${c.label}` : ""}\n${c.content}`),
    "RETRIEVAL_DOCUMENT",
    scope.userId
  );
  if (scope.mediaId) await q("delete from doc_chunks where media_id = $1", [scope.mediaId]);
  if (scope.projectFileId) await q("delete from doc_chunks where project_file_id = $1", [scope.projectFileId]);
  for (let i = 0; i < chunks.length; i += 200) {
    const part = chunks.slice(i, i + 200);
    const vals: unknown[] = [];
    const rows = part.map((c, j) => {
      const b = vals.length;
      vals.push(scope.userId, scope.mediaId ?? null, scope.projectFileId ?? null, scope.projectId ?? null, name, i + j, c.label, c.content, vecs[i + j]);
      return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9})`;
    });
    await q(
      `insert into doc_chunks (user_id, media_id, project_file_id, project_id, doc_name, idx, label, content, embedding) values ${rows.join(", ")}`,
      vals
    );
  }
  return chunks.length;
}

const ftsQuery = (question: string) => {
  const words = [...new Set(question.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}._-]*/gu) ?? [])].filter((w) => w.length > 1).slice(0, 16);
  return words.map((w) => `${w.replace(/[^\p{L}\p{N}]/gu, "")}:*`).filter((w) => w.length > 2).join(" | ");
};
const cosine = (a: number[], b: number[]) => {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    d += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return d / (Math.sqrt(na * nb) || 1);
};

type Hit = { doc_name: string; idx: number; label: string; content: string };

/** Best chunks for a question within one or more documents / a whole project. */
export async function retrieve(
  scope: { mediaIds?: string[]; projectId?: string },
  question: string,
  opts: { k?: number; maxChars?: number; userId?: string } = {}
): Promise<Hit[]> {
  const k = opts.k ?? 10;
  const maxChars = opts.maxChars ?? 40_000;
  const where = scope.projectId ? "project_id = $1" : "media_id = any($1::uuid[])";
  const arg = scope.projectId ?? scope.mediaIds ?? [];
  const rank = new Map<number, number>();
  const add = (ids: number[]) => ids.forEach((id, i) => rank.set(id, (rank.get(id) ?? 0) + 1 / (60 + i)));

  const tsq = ftsQuery(question);
  if (tsq) {
    const fts = await q<{ id: number }>(
      `select id from doc_chunks where ${where} and tsv @@ to_tsquery('simple', $2) order by ts_rank_cd(tsv, to_tsquery('simple', $2)) desc limit 40`,
      [arg, tsq]
    ).catch(() => []);
    add(fts.map((r) => Number(r.id)));
  }
  const [qv] = await embed([question.slice(0, 2000)], "RETRIEVAL_QUERY", opts.userId);
  if (qv) {
    const rows = await q<{ id: number; embedding: number[] }>(`select id, embedding from doc_chunks where ${where} and embedding is not null limit 8000`, [arg]);
    const scored = rows.map((r) => ({ id: Number(r.id), s: cosine(qv, r.embedding) })).sort((a, b) => b.s - a.s).slice(0, 40);
    add(scored.map((r) => r.id));
  }
  let ids = [...rank.entries()].sort((a, b) => b[1] - a[1]).slice(0, k).map(([id]) => id);
  if (!ids.length) {
    // Nothing matched (e.g. "summarise this"): start of each document.
    const first = await q<{ id: number }>(`select id from doc_chunks where ${where} order by doc_name, idx limit $2`, [arg, k]);
    ids = first.map((r) => Number(r.id));
  }
  if (!ids.length) return [];
  const hits = await q<Hit>(`select doc_name, idx, label, content from doc_chunks where id = any($1::bigint[]) order by doc_name, idx`, [ids]);
  const out: Hit[] = [];
  let used = 0;
  for (const h of hits) {
    if (used + h.content.length > maxChars) break;
    used += h.content.length;
    out.push(h);
  }
  return out;
}

export const formatHits = (hits: Hit[]) =>
  hits.map((h) => `<excerpt file="${h.doc_name.replace(/"/g, "'")}"${h.label ? ` section="${h.label.replace(/"/g, "'")}"` : ""} part="${h.idx + 1}">\n${h.content}\n</excerpt>`).join("\n");
