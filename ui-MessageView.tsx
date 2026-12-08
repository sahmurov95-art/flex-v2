import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent } from "react";
import type { Message } from "./lib-api";
import { enhanceRendered, renderMarkdown } from "./lib-markdown";
import { session } from "./lib-api";
import { useApp } from "./state";
import { FlexMark } from "./ui-Logo";
import { IconAlert, IconCheck, IconCopy, IconDownload, IconGlobe, IconImage, IconPencil, IconRefresh, IconThumbDown, IconThumbUp, IconVideo } from "./ui-Icons";
import { FileChip } from "./ui-Composer";
import { ProposalCard } from "./ui-Proposal";
import { FeatureToggle } from "./ui-Showcase";
import type { Proposal } from "./ui-Proposal";

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Opens model-written HTML/SVG in an isolated sandbox (no access to Flex, cookies or storage). */
function openPreview(code: string) {
  window.dispatchEvent(new CustomEvent("flex:preview", { detail: code }));
}

/** Handles the copy / preview buttons injected into rendered code blocks. */
/** Builds the Word/PDF/Excel/PowerPoint file on the server from the card's Markdown and downloads it. */
async function downloadFile(btn: HTMLElement) {
  const card = btn.closest(".file-card") as HTMLElement | null;
  if (!card?.dataset.file || btn.dataset.busy) return;
  const label = btn.querySelector("span");
  const prev = label?.textContent;
  btn.dataset.busy = "1";
  if (label) label.textContent = "…";
  try {
    const { type, name, content } = JSON.parse(decodeURIComponent(card.dataset.file)) as { type: string; name: string; content: string };
    const r = await fetch("/api/files/render", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.token ?? ""}` },
      body: JSON.stringify({ type, name, content }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = `${name}.${type}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    if (label) label.textContent = "✓";
  } catch (err) {
    if (label) label.textContent = "Xəta";
    window.dispatchEvent(new CustomEvent("flex:toast", { detail: (err as Error).message }));
  } finally {
    delete btn.dataset.busy;
    setTimeout(() => label && prev && (label.textContent = prev), 2000);
  }
}

function onMarkdownClick(e: MouseEvent<HTMLDivElement>) {
  const dl = (e.target as HTMLElement).closest("[data-download]") as HTMLElement | null;
  if (dl) {
    downloadFile(dl);
    return;
  }
  const pv = (e.target as HTMLElement).closest("[data-preview]") as HTMLElement | null;
  if (pv) {
    openPreview(pv.closest(".code-block")?.querySelector("code")?.textContent ?? "");
    return;
  }
  const btn = (e.target as HTMLElement).closest("[data-copy]") as HTMLElement | null;
  if (!btn) return;
  const code = btn.closest(".code-block")?.querySelector("code")?.textContent ?? "";
  copyText(code).then((ok) => {
    if (!ok) return;
    const label = btn.querySelector("span");
    if (label) {
      const prev = label.textContent;
      label.textContent = "Kopyalandı ✓";
      btn.classList.add("copied");
      setTimeout(() => btn.classList.remove("copied"), 1500);
      setTimeout(() => (label.textContent = prev), 1500);
    }
  });
}

const Markdown = memo(function Markdown({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  const ref = useRef<HTMLDivElement>(null);
  // Math (KaTeX) and diagrams (Mermaid) load lazily; wait until streaming pauses before drawing.
  useEffect(() => {
    if (!/class="(math|mermaid-block)/.test(html)) return;
    const tm = setTimeout(() => ref.current && enhanceRendered(ref.current), 250);
    return () => clearTimeout(tm);
  }, [html]);
  return <div ref={ref} className="md" onClick={onMarkdownClick} dangerouslySetInnerHTML={{ __html: html }} />;
});

interface Props {
  m: Message;
  isLast: boolean;
  streaming: boolean;
  onRetry?: () => void;
  /** Edit & resend a user message (only offered for saved chat messages). */
  onEdit?: (m: Message, text: string) => void;
  onFeedback?: (m: Message, value: 1 | -1 | 0) => void;
}

function UserMessage({ m, onEdit }: { m: Message; onEdit?: Props["onEdit"] }) {
  const { t } = useApp();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.content);
  const [copied, setCopied] = useState(false);
  const fileName = m.localFile || (typeof m.meta?.fileName === "string" ? m.meta.fileName : "");
  const thumb = fileName ? "" : m.localAttachment || m.meta?.attachmentUrl;
  const save = () => {
    const text = draft.trim();
    if (!text) return;
    setEditing(false);
    if (text !== m.content) onEdit?.(m, text);
  };
  return (
    <div className="msg msg-user">
      {thumb && <img className="thumb" src={thumb} alt="" />}
      {fileName && <FileChip name={fileName} mime={m.meta?.fileMime as string | undefined} href={m.meta?.attachmentUrl} />}
      {m.meta?.mode && (
        <span className="mode-tag">
          {m.meta.mode === "image" ? <IconImage size={13} /> : <IconVideo size={13} />}
          {m.meta.mode === "image" ? t("createImage") : t("createVideo")}
        </span>
      )}
      {editing ? (
        <div className="edit-box">
          <textarea
            className="input"
            autoFocus
            value={draft}
            rows={Math.min(10, Math.max(2, draft.split("\n").length))}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setEditing(false);
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && matchMedia("(hover: hover)").matches) {
                e.preventDefault();
                save();
              }
            }}
          />
          <div className="edit-actions">
            <button className="btn btn-secondary" onClick={() => (setEditing(false), setDraft(m.content))}>
              {t("cancel")}
            </button>
            <button className="btn btn-primary" onClick={save} disabled={!draft.trim()}>
              {t("sendEdit")}
            </button>
          </div>
        </div>
      ) : (
        <>
          {m.content && <div className="bubble">{m.content}</div>}
          {m.content && (
            <div className="msg-actions user">
              <button
                className="icon-btn sm"
                aria-label={t("copy")}
                title={copied ? t("copied") : t("copy")}
                onClick={async () => {
                  if (await copyText(shownContent)) {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }
                }}
              >
                {copied ? <IconCheck size={15} /> : <IconCopy size={15} />}
              </button>
              {onEdit && (
                <button className="icon-btn sm" aria-label={t("edit")} title={t("edit")} onClick={() => (setDraft(m.content), setEditing(true))}>
                  <IconPencil size={15} />
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function MessageViewImpl({ m, isLast, streaming, onRetry, onEdit, onFeedback }: Props) {
  const { t } = useApp();
  const [copied, setCopied] = useState(false);
  // Earlier answers kept on "regenerate": ‹ 1/2 › switches between them (null = latest).
  const versions = (Array.isArray(m.meta?.versions) ? m.meta.versions : []) as Array<{ content: string; meta?: { sources?: { url: string; title: string }[] } }>;
  const [ver, setVer] = useState<number | null>(null);
  useEffect(() => setVer(null), [versions.length, m.id]);

  if (m.role === "user") return <UserMessage m={m} onEdit={onEdit} />;
  const total = versions.length + 1;
  const idx = ver ?? total - 1;
  const old = idx < total - 1 ? versions[idx] : null;
  const shownContent = old ? old.content : m.content;
  const shownSources = old ? old.meta?.sources ?? [] : m.meta?.sources ?? [];
  const feedback = m.meta?.feedback as number | undefined;

  const waiting = m.pending && !m.content && m.kind === "text";

  return (
    <div className={`msg msg-assistant${isLast ? " last" : ""}`}>
      <FlexMark size={22} className={`mark${streaming && isLast ? " pulse" : ""}`} />
      <div className="msg-body">
        {Array.isArray(m.meta?.tools) && m.meta.tools.length > 0 && (
          <div className="tool-trail">
            {[...new Set(m.meta.tools as string[])].map((label, i, arr) => (
              <span key={label} className="tool-step">
                {m.pending && i === arr.length - 1 ? <span className="spinner xs" /> : <IconCheck size={13} />}
                {label}
              </span>
            ))}
          </div>
        )}
        {waiting && !(Array.isArray(m.meta?.tools) && m.meta.tools.length) && (
          <div className="thinking">
            <FlexMark size={18} className="think-mark" />
            <span className="shimmer">{t("thinking")}…</span>
          </div>
        )}

        {m.kind === "image" &&
          (m.pending ? (
            <div className="media-pending square">{t("imagePending")}</div>
          ) : (
            m.media_url && (
              <div className="media-card">
                <img src={m.media_url} alt={m.content || ""} loading="lazy" />
                <a className="icon-btn dl" href={m.media_url} download="flex-image" aria-label={t("download")}>
                  <IconDownload size={17} />
                </a>
                <FeatureToggle messageId={m.id} />
              </div>
            )
          ))}

        {m.kind === "video" &&
          (m.pending ? (
            <div className="media-pending">{t("videoPending")}</div>
          ) : (
            m.media_url && (
              <div className="media-card">
                <video src={m.media_url} controls playsInline preload="metadata" />
                <a className="icon-btn dl" href={m.media_url} download="flex-video.mp4" aria-label={t("download")}>
                  <IconDownload size={17} />
                </a>
                <FeatureToggle messageId={m.id} />
              </div>
            )
          ))}

        {shownContent && <Markdown text={shownContent} />}

        {m.error && (
          <div className="error-card" style={{ marginTop: m.content ? 12 : 0 }}>
            <IconAlert size={18} style={{ flex: "none", marginTop: 2, color: "var(--danger)" }} />
            <span>{m.error}</span>
          </div>
        )}

        {Array.isArray(m.meta?.proposals) &&
          (m.meta.proposals as Proposal[]).map((p) => (
            <ProposalCard key={`${p.repo}#${p.number}`} p={p} messageId={m.id.startsWith("local-") ? null : m.id} />
          ))}
        {!!shownSources.length && (
          <div className="sources">
            {shownSources.map((s) => (
              <a key={s.url} className="source" href={s.url} target="_blank" rel="noopener noreferrer" title={s.url}>
                <IconGlobe size={13} />
                <span>{s.title}</span>
              </a>
            ))}
          </div>
        )}

        {!m.pending && m.kind === "text" && (m.content || m.error) && (
          <div className="msg-actions">
            {total > 1 && (
              <span className="versions">
                <button className="icon-btn sm" aria-label="‹" disabled={idx === 0} onClick={() => setVer(idx - 1)}>
                  ‹
                </button>
                <span className="versions-n">
                  {idx + 1}/{total}
                </span>
                <button className="icon-btn sm" aria-label="›" disabled={idx === total - 1} onClick={() => setVer(idx + 1 === total - 1 ? null : idx + 1)}>
                  ›
                </button>
              </span>
            )}
            {m.content && (
              <button
                className="icon-btn sm"
                aria-label={t("copy")}
                title={copied ? t("copied") : t("copy")}
                onClick={async () => {
                  if (await copyText(m.content)) {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }
                }}
              >
                {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
              </button>
            )}
            {onFeedback && m.content && (
              <>
                <button
                  className={`icon-btn sm${feedback === 1 ? " on" : ""}`}
                  aria-label={t("good")}
                  title={t("good")}
                  onClick={() => onFeedback(m, feedback === 1 ? 0 : 1)}
                >
                  <IconThumbUp size={16} />
                </button>
                <button
                  className={`icon-btn sm${feedback === -1 ? " on" : ""}`}
                  aria-label={t("bad")}
                  title={t("bad")}
                  onClick={() => onFeedback(m, feedback === -1 ? 0 : -1)}
                >
                  <IconThumbDown size={16} />
                </button>
              </>
            )}
            {isLast && onRetry && (
              <button className="icon-btn sm" aria-label={t("retry")} title={t("retry")} onClick={onRetry}>
                <IconRefresh size={16} />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Only the message itself and its position/streaming state matter; callbacks are stable in Chat. */
export const MessageView = memo(
  MessageViewImpl,
  (a, b) =>
    a.m === b.m &&
    a.isLast === b.isLast &&
    (a.isLast ? a.streaming === b.streaming : true) &&
    a.onRetry === b.onRetry &&
    a.onEdit === b.onEdit &&
    a.onFeedback === b.onFeedback
);
