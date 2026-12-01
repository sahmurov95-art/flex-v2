import { memo, useMemo, useState } from "react";
import type { MouseEvent } from "react";
import type { Message } from "./lib-api";
import { renderMarkdown } from "./lib-markdown";
import { useApp } from "./state";
import { FlexMark } from "./ui-Logo";
import { IconAlert, IconCheck, IconCopy, IconDownload, IconGlobe, IconImage, IconRefresh, IconVideo } from "./ui-Icons";
import { FileChip } from "./ui-Composer";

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
function onMarkdownClick(e: MouseEvent<HTMLDivElement>) {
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
      label.textContent = "✓";
      setTimeout(() => (label.textContent = prev), 1500);
    }
  });
}

const Markdown = memo(function Markdown({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return <div className="md" onClick={onMarkdownClick} dangerouslySetInnerHTML={{ __html: html }} />;
});

interface Props {
  m: Message;
  isLast: boolean;
  streaming: boolean;
  onRetry?: () => void;
}

export function MessageView({ m, isLast, streaming, onRetry }: Props) {
  const { t } = useApp();
  const [copied, setCopied] = useState(false);

  if (m.role === "user") {
    const fileName = m.localFile || (typeof m.meta?.fileName === "string" ? m.meta.fileName : "");
    const thumb = fileName ? "" : m.localAttachment || m.meta?.attachmentUrl;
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
        {m.content && <div className="bubble">{m.content}</div>}
      </div>
    );
  }

  const waiting = m.pending && !m.content && m.kind === "text";

  return (
    <div className={`msg msg-assistant${isLast ? " last" : ""}`}>
      <FlexMark size={22} className={`mark${streaming && isLast ? " pulse" : ""}`} />
      <div className="msg-body">
        {waiting && (
          <div className="thinking">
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
              </div>
            )
          ))}

        {m.content && <Markdown text={m.content} />}

        {m.error && (
          <div className="error-card" style={{ marginTop: m.content ? 12 : 0 }}>
            <IconAlert size={18} style={{ flex: "none", marginTop: 2, color: "var(--danger)" }} />
            <span>{m.error}</span>
          </div>
        )}

        {!!m.meta?.sources?.length && (
          <div className="sources">
            {m.meta.sources.map((s) => (
              <a key={s.url} className="source" href={s.url} target="_blank" rel="noopener noreferrer" title={s.url}>
                <IconGlobe size={13} />
                <span>{s.title}</span>
              </a>
            ))}
          </div>
        )}

        {!m.pending && m.kind === "text" && (m.content || m.error) && (
          <div className="msg-actions">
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
