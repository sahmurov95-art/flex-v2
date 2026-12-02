import { Marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const COPY_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';

const PLAY_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4l13 8-13 8z"/></svg>';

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
      if (language === "mermaid")
        return `<div class="mermaid-block" data-src="${encodeURIComponent(text)}"><pre class="mermaid-src"><code>${escape(text)}</code></pre></div>`;
      let html: string;
      try {
        html = language && hljs.getLanguage(language) ? hljs.highlight(text, { language }).value : escape(text);
      } catch {
        html = escape(text);
      }
      const previewable = language === "html" || language === "svg" || (language === "xml" && /<svg[\s>]/i.test(text));
      const preview = previewable ? `<button class="code-copy" data-preview>${PLAY_ICON}<span>Önizlə</span></button>` : "";
      return `<div class="code-block"><div class="code-head"><span>${escape(language || "code")}</span><span class="code-actions">${preview}<button class="code-copy" data-copy>${COPY_ICON}<span>Kopyala</span></button></span></div><pre><code class="hljs">${html}</code></pre></div>`;
    },
    link({ href, text }) {
      const safe = /^(https?:|mailto:)/i.test(href) ? href : "#";
      return `<a href="${escape(safe)}" target="_blank" rel="noopener noreferrer">${text}</a>`;
    },
  },
});

/** Markdown -> sanitized HTML. Safe to call on every streamed delta. */
export function renderMarkdown(src: string): string {
  // Close an unterminated code fence while streaming so layout doesn't jump.
  const fences = (src.match(/^```/gm) || []).length;
  const text = fences % 2 ? `${src}\n\`\`\`` : src;
  const html = marked.parse(text, { async: false }) as string;
  return DOMPurify.sanitize(html, { ADD_ATTR: ["target", "data-copy", "data-preview", "data-tex", "data-display", "data-src"] });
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
      el.dataset.done = "1";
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
