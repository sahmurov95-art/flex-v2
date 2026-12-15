/**
 * Editor HTML → Markdown (the canvas edits rendered HTML; files and the AI work with Markdown).
 * Covers what documents use: headings, paragraphs, bold/italic/code, links, lists (nested), tables,
 * blockquotes, code blocks, horizontal rules, line breaks.
 */
const inline = (n: Node): string => {
  if (n.nodeType === 3) return (n.textContent ?? "").replace(/ /g, " ");
  if (n.nodeType !== 1) return "";
  const el = n as HTMLElement;
  const kids = () => Array.from(el.childNodes).map(inline).join("");
  switch (el.tagName) {
    case "STRONG":
    case "B": {
      const s = kids();
      return s.trim() ? `**${s.trim()}**` : s;
    }
    case "EM":
    case "I": {
      const s = kids();
      return s.trim() ? `*${s.trim()}*` : s;
    }
    case "U":
      return kids();
    case "S":
    case "DEL":
      return `~~${kids()}~~`;
    case "CODE":
      return `\`${el.textContent ?? ""}\``;
    case "A":
      return `[${kids()}](${el.getAttribute("href") ?? ""})`;
    case "BR":
      return "  \n";
    default:
      return kids();
  }
};

const cell = (el: Element) => inline(el).replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ").trim();

function list(el: HTMLElement, depth: number): string {
  const ordered = el.tagName === "OL";
  let i = Number(el.getAttribute("start") || 1);
  return Array.from(el.children)
    .filter((c) => c.tagName === "LI")
    .map((li) => {
      const own = Array.from(li.childNodes).filter((c) => !(c.nodeType === 1 && /^(UL|OL)$/.test((c as Element).tagName)));
      const text = own.map((c) => (c.nodeType === 1 && (c as Element).tagName === "P" ? inline(c) : inline(c))).join("").trim();
      const nested = Array.from(li.children).filter((c) => /^(UL|OL)$/.test(c.tagName)).map((c) => list(c as HTMLElement, depth + 1)).join("\n");
      const bullet = ordered ? `${i++}.` : "-";
      return `${"  ".repeat(depth)}${bullet} ${text}${nested ? `\n${nested}` : ""}`;
    })
    .join("\n");
}

/** One top-level block element → Markdown. */
export function blockToMd(n: Node): string {
  if (n.nodeType === 3) return (n.textContent ?? "").trim();
  if (n.nodeType !== 1) return "";
  const el = n as HTMLElement;
  const t = el.tagName;
  const al = el.classList.contains("al-right") ? "{right} " : el.classList.contains("al-center") ? "{center} " : "";
  if (/^H[1-6]$/.test(t)) return `${"#".repeat(Number(t[1]))} ${al}${inline(el).trim()}`;
  if (t === "P" || t === "DIV" && !el.querySelector("table, ul, ol, pre, h1, h2, h3")) return al + inline(el).trim();
  if (t === "UL" || t === "OL") return list(el, 0);
  if (t === "BLOCKQUOTE") return Array.from(el.childNodes).map(blockToMd).filter(Boolean).join("\n\n").split("\n").map((l) => `> ${l}`).join("\n");
  if (t === "PRE") return "```\n" + (el.textContent ?? "").replace(/\n$/, "") + "\n```";
  if (t === "HR") return "---";
  if (t === "TABLE") {
    const rows = Array.from(el.querySelectorAll("tr")).map((tr) => Array.from(tr.children).map(cell));
    if (!rows.length) return "";
    const w = Math.max(...rows.map((r) => r.length));
    const pad = (r: string[]) => [...r, ...Array(w - r.length).fill("")];
    const [head, ...body] = rows;
    return [`| ${pad(head).join(" | ")} |`, `| ${Array(w).fill("---").join(" | ")} |`, ...body.map((r) => `| ${pad(r).join(" | ")} |`)].join("\n");
  }
  // Wrappers (e.g. the table scroll div from the renderer, or a div around several blocks).
  return Array.from(el.childNodes).map(blockToMd).filter(Boolean).join("\n\n");
}

export function htmlToMd(root: HTMLElement): string {
  return Array.from(root.childNodes)
    .map(blockToMd)
    .filter((s) => s.trim())
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
