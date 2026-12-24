import { tNow } from "./lib-i18n";
import { Marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import go from "highlight.js/lib/languages/go";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import markdown from "highlight.js/lib/languages/markdown";
import php from "highlight.js/lib/languages/php";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

// Only the languages people actually ask for — the full set made the app ~200 KB heavier.
for (const [name, lang] of Object.entries({ bash, c, cpp, csharp, css, go, java, javascript, json, kotlin, markdown, php, python, ruby, rust, sql, swift, typescript, xml, yaml }))
  hljs.registerLanguage(name, lang);

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const COPY_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';

const PLAY_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4l13 8-13 8z"/></svg>';

const EXPAND_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>';
/** Code longer than this many lines is shown folded (owner 2026-12-25 'kodu bütöv ekranda göstərməsin'). */
const CODE_FOLD_LINES = 14;

const FILE_META: Record<string, { label: string; color: string }> = {
  docx: { label: "Word", color: "#2b579a" },
  pdf: { label: "PDF", color: "#d93f2b" },
  xlsx: { label: "Excel", color: "#217346" },
  pptx: { label: "PowerPoint", color: "#c43e1c" },
};
const FILE_ICON =
  '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';
const DL_ICON =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>';

/**
 * Mini "page" preview instead of a generic icon: the document's real title + skeleton lines, a table
 * grid when there is one, a dark 16:9 slide for PowerPoint, a sheet grid for Excel; type badge in the corner.
 */
function fileThumb(type: string, name: string, body: string): string {
  const head = (body.match(/^#{1,3}\s+(?:\{(?:right|center)\}\s*)?(.+)$/m)?.[1] ?? name).replace(/[*_`]/g, "").slice(0, 60);
  const hasTable = /^\|.+\|\s*$/m.test(body);
  const widths = [92, 78, 86, 64, 90, 70];
  const lines = widths.map((w) => `<i class="ft-l" style="width:${w}%"></i>`);
  let inner: string;
  if (type === "pptx") inner = `<i class="ft-t">${escape(head)}</i><i class="ft-bar"></i><i class="ft-l" style="width:70%"></i><i class="ft-l" style="width:55%"></i>`;
  else if (type === "xlsx") inner = `<i class="ft-grid">${"<i></i>".repeat(16)}</i>`;
  else inner = `<i class="ft-t">${escape(head)}</i><i class="ft-bar"></i>${lines.slice(0, hasTable ? 2 : 6).join("")}${hasTable ? `<i class="ft-grid ft-tbl">${"<i></i>".repeat(9)}</i>` : ""}`;
  return `<span class="doc-thumb ft-${type}" aria-hidden="true"><span class="ft-page">${inner}</span><b class="ft-badge">${type.toUpperCase()}</b></span>`;
}

function fileCard(text: string): string {
  const nl = text.indexOf("\n");
  let head: { type?: string; name?: string } = {};
  try {
    head = JSON.parse(nl < 0 ? text : text.slice(0, nl));
  } catch {
    /* header still streaming */
  }
  const type = String(head.type || "").toLowerCase();
  const meta = FILE_META[type];
  const body = nl < 0 ? "" : text.slice(nl + 1).replace(/^---\s*\n/, "");
  if (!meta) return `<div class="file-card pending"><span class="file-ico">${FILE_ICON}</span><span class="file-info"><b>${tNow("filePreparing")}</b></span></div>`;
  const name = String(head.name || "Flex").replace(/\.(docx|pdf|xlsx|pptx)$/i, "").slice(0, 80);
  const payload = encodeURIComponent(JSON.stringify({ type, name, content: body }));
  const lines = body.split("\n").filter((l) => l.trim()).length;
  // The same Markdown renders to both Word and PDF, so documents offer the other format too.
  const alt = type === "docx" ? "pdf" : type === "pdf" ? "docx" : "";
  return `<div class="file-card" data-file="${payload}">${fileThumb(type, name, body)}<span class="file-info"><b>${escape(name)}.${type}</b><span>${meta.label} · ${tNow("fileLines", { n: lines })}</span></span>${alt ? `<button class="file-alt" data-canvas>${tNow("cvEdit")}</button><button class="file-alt" data-download data-as="${alt}"><span>${alt.toUpperCase()}</span></button>` : ""}<button class="file-dl" data-download>${DL_ICON}<span>${tNow("download")}</span></button></div>`;
}

/** True when the text between $…$ looks like math rather than prices ("$5 and $10"). */
const looksLikeMath = (s: string) => /[\\^_{}=a-zA-Z]/.test(s) && !/^\d[\d.,\s]*$/.test(s);

/** Math is rendered later by KaTeX (lazy-loaded); here we only mark it up safely. */
const mathHtml = (tex: string, display: boolean) =>
  `<span class="math${display ? " math-display" : ""}" data-tex="${escape(tex.trim())}"${display ? ' data-display="1"' : ""}>${escape(tex.trim())}</span>`;

const marked = new Marked({
  extensions: [
    {
      name: "mathBlock",
      level: "block",
      start: (src: string) => src.match(/\$\$|\\\[/)?.index,
      tokenizer(src: string) {
        const m = /^\$\$([\s\S]+?)\$\$[^\S\n]*(?:\n|$)/.exec(src) || /^\\\[([\s\S]+?)\\\][^\S\n]*(?:\n|$)/.exec(src);
        if (m) return { type: "mathBlock", raw: m[0], text: m[1] };
      },
      renderer: (tok: { text?: string }) => `<div class="math-wrap">${mathHtml(tok.text ?? "", true)}</div>`,
    },
    {
      name: "mathInline",
      level: "inline",
      start: (src: string) => src.match(/\$|\\\(/)?.index,
      tokenizer(src: string) {
        let m = /^\$\$([^$]+?)\$\$/.exec(src);
        if (m) return { type: "mathInline", raw: m[0], text: m[1], display: true };
        m = /^\\\(([\s\S]+?)\\\)/.exec(src);
        if (m) return { type: "mathInline", raw: m[0], text: m[1] };
        m = /^\$(?![\s$])([^\n$]+?)(?<![\s\\])\$(?!\d)/.exec(src);
        if (m && looksLikeMath(m[1])) return { type: "mathInline", raw: m[0], text: m[1] };
      },
      renderer: (tok: { text?: string; display?: boolean }) => mathHtml(tok.text ?? "", !!tok.display),
    },
  ],

  gfm: true,
  breaks: true,
  renderer: {
    code({ text, lang }) {
      const language = (lang || "").split(/\s/)[0].toLowerCase();
      // Diagrams: drawn by Mermaid (lazy-loaded) after render; the source stays visible until then.
      // data-src is URI-encoded: DOMPurify drops attribute values that contain "-->".
      // Downloadable file: first line is a JSON header {"type":"docx|pdf|xlsx|pptx","name":"…"}, the rest is Markdown.
      if (language === "flexfile") return fileCard(text);
      if (language === "mermaid")
        return `<div class="mermaid-block" data-src="${encodeURIComponent(text)}"><pre class="mermaid-src"><code>${escape(text)}</code></pre></div>`;
      let html: string;
      try {
        html = language && hljs.getLanguage(language) ? hljs.highlight(text, { language }).value : escape(text);
      } catch {
        html = escape(text);
      }
      const previewable = language === "html" || language === "svg" || (language === "xml" && /<svg[\s>]/i.test(text));
      const preview = previewable ? `<button class="code-copy" data-preview>${PLAY_ICON}<span>${tNow("previewBtn")}</span></button>` : "";
      const long = text.split("\n").length > CODE_FOLD_LINES;
      const expand = long ? `<button class="code-copy" data-expand>${EXPAND_ICON}<span>${tNow("codeShowAll")}</span></button>` : "";
      return `<div class="code-block${long ? " long" : ""}"><div class="code-head"><span>${escape(language || "code")}</span><span class="code-actions">${expand}${preview}<button class="code-copy" data-copy>${COPY_ICON}<span>Kopyala</span></button></span></div><pre><code class="hljs">${html}</code></pre></div>`;
    },
    link({ href, text }) {
      const safe = /^(https?:|mailto:)/i.test(href) ? href : "#";
      return `<a href="${escape(safe)}" target="_blank" rel="noopener noreferrer">${text}</a>`;
    },
  },
});

/** Splits Markdown into top-level blocks (blank line outside code fences; lists and indented lines stay together).
 *  Finished blocks keep their DOM, so a streaming answer only re-renders its last paragraph — no flicker, no lost
 *  selection, much less work per frame on phones (owner 2026-12-21 'yazışmada axıcı gəlmir'). */
export function splitBlocks(src: string): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  let fence = ""; // open ``` / ~~~ / $$ block
  let blank = false;
  let lastText = "";
  const LIST = /^\s*([-*+]|\d+[.)])\s/;
  for (const line of src.split("\n")) {
    const mark = line.trim() === "$$" ? "$$" : (/^\s{0,3}(```|~~~)/.exec(line)?.[1] ?? "");
    if (!fence && blank && cur.length && line.trim()) {
      const continues = /^\s/.test(line) || (LIST.test(line) && LIST.test(lastText));
      if (!continues) {
        out.push(cur.join("\n").replace(/\n+$/, ""));
        cur = [];
      }
    }
    cur.push(line);
    if (mark && (!fence || fence === mark)) fence = fence ? "" : mark;
    blank = !line.trim();
    if (!blank && !/^\s/.test(line)) lastText = line;
  }
  if (cur.length) out.push(cur.join("\n"));
  return out.filter((b, i, a) => b.trim() || i === a.length - 1);
}

// Speed (owner 'daimi sürət'): rendering Markdown + syntax highlighting was the biggest freeze when a chat opened
// (~200 ms at 4× CPU). Finished blocks are cached, and `warmMarkdown` pre-renders recent chats while the menu is open.
const mdCache = new Map<string, string>();
const MD_MAX = 800;

/** Markdown -> sanitized HTML. Safe to call on every streamed delta. */
export function renderMarkdown(src: string): string {
  const hit = mdCache.get(src);
  if (hit !== undefined) {
    mdCache.delete(src);
    mdCache.set(src, hit);
    return hit;
  }
  const out = renderMarkdownRaw(src);
  mdCache.set(src, out);
  if (mdCache.size > MD_MAX) mdCache.delete(mdCache.keys().next().value as string);
  return out;
}

/** Renders the given texts' blocks into the cache in idle slices (never more than ~8 ms of work per slice). */
export function warmMarkdown(texts: string[]) {
  const queue = texts.flatMap((t) => splitBlocks(t)).filter((b) => b.trim() && !mdCache.has(b));
  if (!queue.length) return;
  const ric = (window as unknown as { requestIdleCallback?: (cb: (d: { timeRemaining: () => number }) => void, o?: { timeout: number }) => number }).requestIdleCallback;
  const step = (d?: { timeRemaining: () => number }) => {
    const until = performance.now() + Math.min(8, d ? d.timeRemaining() : 8);
    while (queue.length && performance.now() < until) {
      const b = queue.shift()!;
      if (!mdCache.has(b)) renderMarkdown(b);
    }
    if (queue.length) ric ? ric(step, { timeout: 2000 }) : setTimeout(step, 30);
  };
  ric ? ric(step, { timeout: 2000 }) : setTimeout(step, 60);
}

function renderMarkdownRaw(src: string): string {
  // Close an unterminated code fence while streaming so layout doesn't jump.
  const fences = (src.match(/^```/gm) || []).length;
  const text = fences % 2 ? `${src}\n\`\`\`` : src;
  const html = (marked.parse(text, { async: false }) as string)
    // Document alignment markers ({right} / {center}, used in official letters) → classes.
    .replace(/<(p|h[1-6])>\{(right|center)\}\s*/g, '<$1 class="al-$2">')
    .replace(/(<br>|\n)\{(?:right|center)\}\s*/g, "$1");
  return DOMPurify.sanitize(html, { ADD_ATTR: ["target", "data-copy", "data-preview", "data-expand", "data-tex", "data-display", "data-src", "data-file", "data-download"] });
}

let katexP: Promise<typeof import("katex")> | null = null;
let mermaidP: Promise<typeof import("mermaid")> | null = null;
let mermaidN = 0;

/** Turns math placeholders into KaTeX and mermaid blocks into SVG diagrams inside `root`. */
export async function enhanceRendered(root: HTMLElement): Promise<void> {
  const math = [...root.querySelectorAll<HTMLElement>(".math[data-tex]:not([data-done])")];
  if (math.length) {
    katexP ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(([k]) => k);
    const katex = (await katexP).default;
    for (const el of math) {
      try {
        katex.render(el.dataset.tex || "", el, { displayMode: el.dataset.display === "1", throwOnError: false, output: "html" });
      } catch (err) {
        console.warn("[flex] KaTeX:", err); // keep the raw TeX
      }
      el.dataset.done = "1";
    }
  }
  const diagrams = [...root.querySelectorAll<HTMLElement>(".mermaid-block[data-src]:not([data-done])")];
  if (diagrams.length) {
    mermaidP ??= import("mermaid");
    const mermaid = (await mermaidP).default;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: document.documentElement.dataset.theme === "light" ? "default" : "dark",
      fontFamily: "inherit",
    });
    for (const el of diagrams) {
      if (el.dataset.done) continue;
      el.dataset.done = "1";
      await new Promise((r) => setTimeout(r, 0)); // one diagram per task — never one long freeze
      try {
        const { svg } = await mermaid.render(`mmd-${++mermaidN}`, decodeURIComponent(el.dataset.src || ""));
        el.innerHTML = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, ADD_TAGS: ["foreignObject"] });
        el.classList.add("rendered");
      } catch (err) {
        console.warn("[flex] Mermaid:", err);
        el.classList.add("failed"); // invalid diagram: leave the source code visible
      }
    }
  }
}
