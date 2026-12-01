import { Marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const COPY_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';

const PLAY_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4l13 8-13 8z"/></svg>';

const marked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    code({ text, lang }) {
      const language = (lang || "").split(/\s/)[0].toLowerCase();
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
  return DOMPurify.sanitize(html, { ADD_ATTR: ["target", "data-copy", "data-preview"] });
}
