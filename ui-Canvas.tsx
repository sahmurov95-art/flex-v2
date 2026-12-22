/**
 * Canvas — a live document editor next to the chat (computer: split screen; phone: full screen).
 *
 * Open: "Redaktə et" on a Word/PDF file card in the chat (event `flex:canvas-open`).
 * Edit like a Word/Google Docs page (contentEditable over the rendered Markdown); select any paragraph(s)
 * → toolbar: more formal / shorter / longer / table / fix / simpler, or type any instruction → the AI rewrites
 * just those blocks (POST /api/docs/rewrite) and the change lands in the document at once (flash + undo).
 * Autosaves (PUT /api/docs/canvas/:key, plus a local copy) and downloads as Word or PDF.
 */
import { isCompact } from "./lib-device";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApp } from "./state";
import { api, session } from "./lib-api";
import { renderMarkdown } from "./lib-markdown";
import { blockToMd, htmlToMd } from "./lib-htmlmd";
import { deliverFile } from "./lib-files";
import { localizeServer, type TKey } from "./lib-i18n";
import { IconDownload, IconSparkle, IconX } from "./ui-Icons";

export type CanvasDoc = { key: string; title: string; type: "docx" | "pdf"; content: string };

const ACTIONS: { label: TKey; instruction: string }[] = [
  { label: "cvFormal", instruction: "Rewrite this in a more formal, official, professional register." },
  { label: "cvShorter", instruction: "Make this shorter and more concise; keep every important fact and number." },
  { label: "cvLonger", instruction: "Expand this with more detail and clearer explanation, in the same style." },
  { label: "cvTable", instruction: "Turn this into a well-structured Markdown table with sensible columns." },
  { label: "cvFix", instruction: "Fix grammar, spelling and punctuation only; change nothing else." },
  { label: "cvSimple", instruction: "Rewrite this in simple, plain language anyone can understand." },
];

const LOCAL = (key: string) => `flex.canvas.${key}`;

/** Top-level blocks of the editor that the current selection touches. */
function selectedBlocks(root: HTMLElement): HTMLElement[] {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return [];
  const range = sel.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return [];
  return (Array.from(root.children) as HTMLElement[]).filter((b) => range.intersectsNode(b));
}

export function Canvas() {
  const { t, toast } = useApp();
  const [doc, setDoc] = useState<CanvasDoc | null>(null);
  const [title, setTitle] = useState("");
  const [saved, setSaved] = useState<"saved" | "saving" | "">("");
  const [sel, setSel] = useState<{ n: number; x: number; y: number } | null>(null);
  const [ask, setAsk] = useState("");
  const [busy, setBusy] = useState(false);
  const [dlOpen, setDlOpen] = useState(false);
  const ed = useRef<HTMLDivElement>(null);
  const hist = useRef<{ stack: string[]; i: number }>({ stack: [], i: -1 });
  const saveTimer = useRef(0);
  const snapTimer = useRef(0);
  const blocksRef = useRef<HTMLElement[]>([]);

  /* ── open / close ── */
  useEffect(() => {
    const open = async (e: Event) => {
      const d = (e as CustomEvent<CanvasDoc>).detail;
      // A saved version (server first, then this device) wins over the original chat file.
      let content = d.content;
      let ttl = d.title;
      try {
        const r = await api<{ canvas: { title: string; content: string } | null }>(`/docs/canvas/${encodeURIComponent(d.key)}`);
        if (r.canvas?.content) ((content = r.canvas.content), (ttl = r.canvas.title || ttl));
      } catch {
        try {
          const l = JSON.parse(localStorage.getItem(LOCAL(d.key)) || "null");
          if (l?.content) ((content = l.content), (ttl = l.title || ttl));
        } catch {
          /* ignore */
        }
      }
      setDoc({ ...d, content });
      setTitle(ttl);
      setSaved("");
      hist.current = { stack: [], i: -1 };
    };
    window.addEventListener("flex:canvas-open", open);
    return () => window.removeEventListener("flex:canvas-open", open);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("canvas-open", !!doc);
    if (!doc || !ed.current) return;
    ed.current.innerHTML = renderMarkdown(doc.content);
    snapshot(true);
    return () => document.documentElement.classList.remove("canvas-open");
  }, [doc?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const markdown = () => (ed.current ? htmlToMd(ed.current) : "");

  /* ── save ── */
  const save = useCallback(() => {
    if (!doc) return;
    const content = markdown();
    try {
      localStorage.setItem(LOCAL(doc.key), JSON.stringify({ title, content }));
    } catch {
      /* ignore */
    }
    setSaved("saving");
    api(`/docs/canvas/${encodeURIComponent(doc.key)}`, { method: "PUT", body: { title, content } })
      .then(() => setSaved("saved"))
      .catch(() => setSaved(""));
  }, [doc, title]); // eslint-disable-line react-hooks/exhaustive-deps
  const queueSave = () => {
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(save, 1200);
  };
  useEffect(() => {
    if (doc) queueSave();
  }, [title]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ── undo / redo (snapshots of the whole document) ── */
  const snapshot = (reset = false) => {
    if (!ed.current) return;
    const h = hist.current;
    const html = ed.current.innerHTML;
    if (reset) {
      hist.current = { stack: [html], i: 0 };
      return;
    }
    if (h.stack[h.i] === html) return;
    h.stack = h.stack.slice(0, h.i + 1);
    h.stack.push(html);
    if (h.stack.length > 60) h.stack.shift();
    h.i = h.stack.length - 1;
  };
  const go = (d: -1 | 1) => {
    const h = hist.current;
    const i = h.i + d;
    if (!ed.current || i < 0 || i >= h.stack.length) return;
    h.i = i;
    ed.current.innerHTML = h.stack[i];
    queueSave();
  };
  const onInput = () => {
    setSaved("");
    queueSave();
    window.clearTimeout(snapTimer.current);
    snapTimer.current = window.setTimeout(() => snapshot(), 800);
  };

  /* ── selection → AI toolbar ── */
  useEffect(() => {
    if (!doc) return;
    const on = () => {
      if (!ed.current) return;
      const blocks = selectedBlocks(ed.current);
      blocksRef.current = blocks;
      if (!blocks.length) return setSel((s) => (busy || document.activeElement?.closest(".cv-ai") ? s : null));
      const r = window.getSelection()!.getRangeAt(0).getBoundingClientRect();
      setSel({ n: blocks.length, x: r.left + r.width / 2, y: r.bottom });
    };
    document.addEventListener("selectionchange", on);
    return () => document.removeEventListener("selectionchange", on);
  }, [doc, busy]);

  const rewrite = async (instruction: string) => {
    const blocks = blocksRef.current.filter((b) => b.isConnected);
    if (!blocks.length || !ed.current || busy) return;
    const text = blocks.map(blockToMd).filter(Boolean).join("\n\n");
    if (!text.trim()) return;
    setBusy(true);
    blocks.forEach((b) => b.classList.add("cv-working"));
    try {
      const r = await api<{ markdown: string }>("/docs/rewrite", {
        method: "POST",
        body: { text, instruction, context: markdown().slice(0, 30_000) },
      });
      snapshot(); // state before the change → undo returns here
      const tmp = document.createElement("div");
      tmp.innerHTML = renderMarkdown(r.markdown);
      const fresh = Array.from(tmp.children) as HTMLElement[];
      blocks[0].before(...fresh);
      blocks.forEach((b) => b.remove());
      fresh.forEach((n) => n.classList.add("cv-flash"));
      setTimeout(() => fresh.forEach((n) => n.classList.remove("cv-flash")), 1600);
      fresh[0]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      window.getSelection()?.removeAllRanges();
      setSel(null);
      setAsk("");
      snapshot();
      queueSave();
    } catch (e) {
      toast(localizeServer((e as Error).message) || t("error"));
    } finally {
      blocks.forEach((b) => b.classList.remove("cv-working"));
      setBusy(false);
    }
  };

  /* ── formatting + download ── */
  const fmt = (cmd: string, arg?: string) => {
    ed.current?.focus();
    document.execCommand(cmd, false, arg);
    onInput();
  };
  const download = async (type: "docx" | "pdf") => {
    setDlOpen(false);
    try {
      const r = await fetch("/api/files/render", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.token ?? ""}` },
        body: JSON.stringify({ type, name: title || "Flex", content: markdown() }),
      });
      if (!r.ok) throw new Error(localizeServer((await r.json().catch(() => ({}))).error) || t("error"));
      await deliverFile(await r.blob(), `${(title || "Flex").replace(/[\\/:*?"<>|]+/g, "-")}.${type}`);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const close = () => {
    if (doc) save();
    setDoc(null);
    setSel(null);
  };
  useEffect(() => {
    if (!doc) return;
    const key = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "s") (e.preventDefault(), save());
      if (mod && e.key.toLowerCase() === "z" && !e.shiftKey && document.activeElement === ed.current) (e.preventDefault(), go(-1));
      if (mod && (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey)) && document.activeElement === ed.current) (e.preventDefault(), go(1));
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [doc, save]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!doc) return null;
  const phone = matchMedia("(max-width: 899px)").matches || isCompact();
  return (
    <aside className="canvas-pane" aria-label={title}>
      <header className="cv-head">
        <button className="sheet-x cv-close" onClick={close} aria-label={t("close")} title={t("close")}>
          <IconX size={18} />
        </button>
        <input className="cv-title" value={title} onChange={(e) => setTitle(e.target.value)} aria-label={t("cvTitle")} />
        <span className={`cv-saved ${saved}`}>{saved === "saving" ? t("cvSaving") : saved === "saved" ? t("cvSaved") : ""}</span>
        <div className="cv-dl-wrap">
          <button className="sheet-x cv-dl" onClick={() => setDlOpen((v) => !v)} aria-label={t("download")} title={t("download")}>
            <IconDownload size={18} />
          </button>
          {dlOpen && (
            <div className="cv-dl-menu">
              <button onClick={() => download("docx")}>Word (.docx)</button>
              <button onClick={() => download("pdf")}>PDF</button>
            </div>
          )}
        </div>
      </header>
      <div className="cv-tools" onMouseDown={(e) => e.preventDefault()}>
        <button onClick={() => go(-1)} title={t("cvUndo")} aria-label={t("cvUndo")}>↶</button>
        <button onClick={() => go(1)} title={t("cvRedo")} aria-label={t("cvRedo")}>↷</button>
        <span className="cv-sep" />
        <button onClick={() => fmt("formatBlock", "<h1>")}>H1</button>
        <button onClick={() => fmt("formatBlock", "<h2>")}>H2</button>
        <button onClick={() => fmt("formatBlock", "<p>")}>¶</button>
        <button onClick={() => fmt("bold")}><b>B</b></button>
        <button onClick={() => fmt("italic")}><i>I</i></button>
        <button onClick={() => fmt("insertUnorderedList")}>•</button>
        <button onClick={() => fmt("insertOrderedList")}>1.</button>
      </div>
      <div className="cv-scroll">
        <div ref={ed} className="cv-doc md" contentEditable suppressContentEditableWarning spellCheck onInput={onInput} />
        {!sel && <p className="cv-hint">{t("cvHint")}</p>}
      </div>
      {sel && (
        <div
          className={`cv-ai${phone ? " docked" : ""}`}
          style={phone ? undefined : { left: Math.min(Math.max(sel.x, 220), window.innerWidth - 220), top: Math.min(sel.y + 10, window.innerHeight - 140) }}
          onMouseDown={(e) => {
            if (!(e.target as HTMLElement).closest("input")) e.preventDefault(); // keep the selection
          }}
        >
          <div className="cv-ai-row">
            {ACTIONS.map((a) => (
              <button key={a.label} className="chip sm" disabled={busy} onClick={() => rewrite(a.instruction)}>
                {t(a.label)}
              </button>
            ))}
          </div>
          <form
            className="cv-ai-ask"
            onSubmit={(e) => {
              e.preventDefault();
              if (ask.trim()) rewrite(ask.trim());
            }}
          >
            <IconSparkle size={16} />
            <input value={ask} onChange={(e) => setAsk(e.target.value)} placeholder={t("cvAskPh")} disabled={busy} />
            <button type="submit" className="send-btn" disabled={busy || !ask.trim()} aria-label={t("send")}>
              {busy ? <span className="spinner xs" /> : "↑"}
            </button>
          </form>
          <div className="cv-ai-note">{busy ? t("cvWorking") : t("cvSelected", { n: sel.n })}</div>
        </div>
      )}
    </aside>
  );
}

/** Called from a file card in the chat. */
export function openCanvas(d: CanvasDoc) {
  window.dispatchEvent(new CustomEvent<CanvasDoc>("flex:canvas-open", { detail: d }));
}
