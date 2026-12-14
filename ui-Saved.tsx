/** Saved page (#/saved): everything the user pinned with "Yadda saxla", newest first, searchable. */
import { useEffect, useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";
import { jumpToMessage } from "./lib-saved";
import { IconBookmark, IconCopy, IconTrash, IconChevronRight } from "./ui-Icons";

type Saved = { id: string; text: string; conversationId: string | null; messageId: string | null; createdAt: string; chatTitle: string | null };

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function SavedPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { t, toast, lang } = useApp();
  const [items, setItems] = useState<Saved[] | null>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    const load = () =>
      api<{ items: Saved[] }>("/saved")
        .then((r) => setItems(r.items))
        .catch(() => setItems([]));
    load();
    window.addEventListener("flex:saved-changed", load);
    return () => window.removeEventListener("flex:saved-changed", load);
  }, []);

  const remove = async (id: string) => {
    setItems((xs) => (xs ? xs.filter((x) => x.id !== id) : xs));
    try {
      await api(`/saved/${id}`, { method: "DELETE" });
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const qx = query.trim().toLowerCase();
  const shown = (items ?? []).filter((s) => !qx || `${s.text} ${s.chatTitle ?? ""}`.toLowerCase().includes(qx));
  const AZ_MON = ["yan", "fev", "mar", "apr", "may", "iyn", "iyl", "avq", "sen", "okt", "noy", "dek"];
  const date = (iso: string) => {
    const d = new Date(iso);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    if (lang === "az") return `${d.getDate()} ${AZ_MON[d.getMonth()]}${sameYear ? "" : ` ${d.getFullYear()}`}`;
    return d.toLocaleDateString(lang, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
  };

  return (
    <div className="settings scroll">
      <div className="settings-inner saved-page">
        <h1 className="settings-title">{t("savedTitle")}</h1>
        {items && items.length > 4 && (
          <input className="input allfiles-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("savedSearch")} />
        )}
        {items === null ? (
          <div className="saved-skel" />
        ) : shown.length === 0 ? (
          <div className="lib-empty saved-empty">
            <IconBookmark size={30} />
            <p>{items.length ? t("noResults") : t("savedEmpty")}</p>
          </div>
        ) : (
          <div className="saved-list">
            {shown.map((s) => (
              <article key={s.id} className={`saved-card${open === s.id ? " open" : ""}`}>
                <button className="saved-text" onClick={() => setOpen(open === s.id ? null : s.id)}>
                  {s.text}
                </button>
                <div className="saved-meta">
                  <span className="saved-src">
                    {s.chatTitle || t("savedNoChat")} · {date(s.createdAt)}
                  </span>
                  <span className="saved-actions">
                    <button
                      className="icon-btn sm"
                      aria-label={t("copy")}
                      title={t("copy")}
                      onClick={async () => toast((await copy(s.text)) ? t("copied") : t("error"))}
                    >
                      <IconCopy size={16} />
                    </button>
                    <button className="icon-btn sm" aria-label={t("delete")} title={t("delete")} onClick={() => remove(s.id)}>
                      <IconTrash size={16} />
                    </button>
                    {s.conversationId && (
                      <button className="saved-go" onClick={() => jumpToMessage(s.conversationId!, s.messageId, onNavigate)}>
                        {t("libOpenChat")} <IconChevronRight size={15} />
                      </button>
                    )}
                  </span>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
