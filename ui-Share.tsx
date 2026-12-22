import { isCompact } from "./lib-device";
import { localizeServer } from "./lib-i18n";
import { copyText } from "./lib-ux";
import { useEffect, useState } from "react";
import { api } from "./lib-api";
import type { Message } from "./lib-api";
import { useApp } from "./state";
import { FlexMark } from "./ui-Logo";
import { IconCheck, IconCopy, IconShare, IconX } from "./ui-Icons";
import { MessageView } from "./ui-MessageView";

interface ShareState {
  shareId: string | null;
  url?: string;
  sharedAt?: string;
}

/** Owner dialog: create / copy / update / stop a public link to this chat. */
export function ShareDialog({ conversationId, onClose }: { conversationId: string; onClose: () => void }) {
  const { t, toast } = useApp();
  const [st, setSt] = useState<ShareState | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    api<ShareState>(`/conversations/${conversationId}/share`)
      .then(setSt)
      .catch((e) => toast((e as Error).message));
  }, [conversationId]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  const create = async () => {
    setBusy(true);
    try {
      setSt(await api<ShareState>(`/conversations/${conversationId}/share`, { method: "POST" }));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => {
    setBusy(true);
    try {
      await api(`/conversations/${conversationId}/share`, { method: "DELETE" });
      setSt({ shareId: null });
      toast(t("shareStopped"));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    if (!st?.url) return;
    if (navigator.share && isCompact()) {
      navigator.share({ url: st.url, title: "Flex" }).catch(() => {});
      return;
    }
    await copyText(st.url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet share-sheet" role="dialog" aria-modal="true" aria-label={t("share")} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="sheet-head">
          <button className="icon-btn sheet-x" onClick={onClose} aria-label={t("close")}>
            <IconX size={18} />
          </button>
          <h3>{t("shareTitle")}</h3>
        </div>
        <p className="faint" style={{ fontSize: 14, margin: "6px 4px 14px" }}>
          {t("shareHint")}
        </p>
        {!st ? (
          <div className="spinner" style={{ margin: 20 }} />
        ) : st.shareId && st.url ? (
          <>
            <div className="share-link">
              <input className="input" readOnly value={st.url} onFocus={(e) => e.currentTarget.select()} />
              <button className="btn btn-primary" onClick={copy}>
                {copied ? <IconCheck size={16} /> : <IconCopy size={16} />} {copied ? t("copied") : t("copyLink")}
              </button>
            </div>
            <div className="row" style={{ justifyContent: "space-between", marginTop: 14, gap: 10 }}>
              <button className="btn btn-secondary" disabled={busy} onClick={create}>
                {t("shareUpdate")}
              </button>
              <button className="btn btn-ghost btn-danger" disabled={busy} onClick={stop}>
                {t("shareStop")}
              </button>
            </div>
          </>
        ) : (
          <button className="btn btn-primary" style={{ width: "100%" }} disabled={busy} onClick={create}>
            <IconShare size={16} /> {t("shareCreate")}
          </button>
        )}
      </div>
    </div>
  );
}

/** Public read-only page for /s/<id> (works without an account). */
export function SharedView({ shareId }: { shareId: string }) {
  const { t } = useApp();
  const [data, setData] = useState<{ title: string; sharedAt: string; messages: Message[] } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    fetch(`/api/share/${encodeURIComponent(shareId)}`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(localizeServer(j.error) || t("notFoundShort"));
        setData(j);
        document.title = `${j.title} · Flex`;
      })
      .catch((e) => setError((e as Error).message));
  }, [shareId]);

  return (
    <div className="shared">
      <header className="shared-top">
        <a className="lp-brand" href="/">
          <FlexMark size={26} /> Flex
        </a>
        <a className="btn btn-primary sm" href="/">
          {t("lpStart")}
        </a>
      </header>
      <div className="shared-body">
        {error && <div className="error-card">{error}</div>}
        {!data && !error && <div className="spinner" style={{ margin: 40 }} />}
        {data && (
          <>
            <h1 className="shared-title">{data.title}</h1>
            <div className="faint shared-meta">
              {t("sharedOn")} {new Date(data.sharedAt).toLocaleDateString()}
            </div>
            <div className="thread-inner shared-thread">
              {data.messages.map((m, i) => (
                <MessageView key={m.id} m={m} isLast={i === data.messages.length - 1} streaming={false} />
              ))}
            </div>
            <div className="shared-cta">
              <FlexMark size={30} glow />
              <div>
                <b>{t("sharedCtaTitle")}</b>
                <div className="faint">{t("sharedCtaText")}</div>
              </div>
              <a className="btn btn-primary" href="/">
                {t("lpStart")}
              </a>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
