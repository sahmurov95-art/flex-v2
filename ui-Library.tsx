import { useEffect, useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";
import { IconDownload, IconImage, IconVideo, IconX } from "./ui-Icons";

interface Item {
  id: string;
  kind: "image" | "video";
  media_url: string;
  prompt: string;
  conversation_id: string;
  created_at: string;
}
type Filter = "all" | "image" | "video";

/** "Kitabxana": everything Flex has drawn or filmed for you, newest first. */
export function LibraryPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { t } = useApp();
  const [items, setItems] = useState<Item[] | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<Item | null>(null);

  useEffect(() => {
    api<{ items: Item[] }>("/library")
      .then((r) => setItems(r.items))
      .catch(() => setItems([]));
  }, []);

  const shown = (items ?? []).filter((i) => filter === "all" || i.kind === filter);

  return (
    <div className="settings scroll">
    <div className="settings-inner library">
      <h1 className="settings-title lib-title">{t("library")}</h1>
      <div className="segmented lib-tabs">
        {(["all", "image", "video"] as Filter[]).map((f) => (
          <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
            {f === "all" ? t("libAll") : f === "image" ? t("libImages") : t("libVideos")}
          </button>
        ))}
      </div>

      {items === null ? (
        <div className="lib-grid">
          {Array.from({ length: 9 }, (_, i) => (
            <div key={i} className="lib-cell sk" />
          ))}
        </div>
      ) : shown.length === 0 ? (
        <div className="lib-empty">
          <div className="lib-empty-art" aria-hidden>
            <span><IconImage size={22} /></span>
            <span><IconVideo size={22} /></span>
          </div>
          <p>{t("libEmpty")}</p>
          <div className="lib-empty-actions">
            <button className="btn btn-secondary" onClick={() => onNavigate("/?mode=image")}>
              <IconImage size={17} /> {t("navCreateImage")}
            </button>
            <button className="btn btn-secondary" onClick={() => onNavigate("/?mode=video")}>
              <IconVideo size={17} /> {t("navCreateVideo")}
            </button>
          </div>
        </div>
      ) : (
        <div className="lib-grid">
          {shown.map((i) => (
            <button key={i.id} className="lib-cell" onClick={() => setOpen(i)} aria-label={i.prompt}>
              {i.kind === "image" ? (
                <img src={i.media_url} alt="" loading="lazy" decoding="async" />
              ) : (
                <>
                  <img src={`${i.media_url}/poster`} alt="" loading="lazy" decoding="async" onError={(e) => ((e.currentTarget as HTMLImageElement).style.visibility = "hidden")} />
                  <span className="lib-badge">
                    <IconVideo size={13} />
                  </span>
                </>
              )}
            </button>
          ))}
        </div>
      )}

      {open && (
        <div className="lib-viewer" role="dialog" aria-modal="true" onClick={() => setOpen(null)}>
          <div className="lib-viewer-top" onClick={(e) => e.stopPropagation()}>
            <button className="icon-btn" aria-label="×" onClick={() => setOpen(null)}>
              <IconX size={20} />
            </button>
            <a className="icon-btn" href={open.media_url} download={open.kind === "video" ? "flex-video.mp4" : "flex-image.png"} aria-label={t("download")}>
              <IconDownload size={19} />
            </a>
          </div>
          <div className="lib-viewer-body" onClick={(e) => e.stopPropagation()}>
            {open.kind === "image" ? (
              <img src={open.media_url} alt={open.prompt} />
            ) : (
              <video src={open.media_url} controls autoPlay playsInline />
            )}
          </div>
          <div className="lib-viewer-foot" onClick={(e) => e.stopPropagation()}>
            {open.prompt && <p>{open.prompt}</p>}
            <button className="btn" onClick={() => onNavigate(`/c/${open.conversation_id}`)}>
              {t("libOpenChat")}
            </button>
          </div>
        </div>
      )}
    </div>
    </div>
  );
}
