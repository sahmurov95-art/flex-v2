import { useCallback, useEffect, useRef, useState } from "react";
import type React from "react";
import { useApp } from "./state";
import { cachedLibrary, loadLibrary } from "./lib-chatcache";
import { IconChevronLeft, IconChevronRight, IconDownload, IconImage, IconVideo, IconX } from "./ui-Icons";

export interface LibraryItem {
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
  const { t, user } = useApp();
  const free = !!user && !user.isAdmin && user.plan === "free";
  const [items, setItems] = useState<LibraryItem[] | null>(() => cachedLibrary());
  const [filter, setFilter] = useState<Filter>("all");
  const [openIdx, setOpenIdx] = useState<number | null>(null);

  useEffect(() => {
    loadLibrary()
      .then((r) => setItems((cur) => (cur && cur.length === r.length && cur.every((x, i) => x.id === r[i].id) ? cur : r)))
      .catch(() => setItems((cur) => cur ?? []));
  }, []);
  // Placeholders only when loading is really slow (first visit on a weak connection).
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setSlow(true), 1200);
    return () => window.clearTimeout(t);
  }, []);

  const shown = (items ?? []).filter((i) => filter === "all" || i.kind === filter);
  const open = openIdx === null ? null : shown[openIdx] ?? null;
  const setOpen = (i: LibraryItem | null) => setOpenIdx(i ? shown.indexOf(i) : null);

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
        !slow ? null : <div className="lib-grid">
          {Array.from({ length: 9 }, (_, i) => (
            <div key={i} className="lib-cell lib-sk" />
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
            <button className="btn btn-secondary" onClick={() => onNavigate(free ? "/settings/credits" : "/?mode=image")}>
              <IconImage size={17} /> {t("navCreateImage")}
            </button>
            <button className="btn btn-secondary" onClick={() => onNavigate(free ? "/settings/credits" : "/?mode=video")}>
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
                  <img src={`${i.media_url}/poster?v=2`} alt="" loading="lazy" decoding="async" onError={(e) => ((e.currentTarget as HTMLImageElement).style.visibility = "hidden")} />
                  <span className="lib-badge">
                    <IconVideo size={13} />
                  </span>
                </>
              )}
            </button>
          ))}
        </div>
      )}

      {open && openIdx !== null && (
        <Viewer
          items={shown}
          index={openIdx}
          onIndex={setOpenIdx}
          onClose={() => setOpenIdx(null)}
          onOpenChat={(id) => onNavigate(`/c/${id}`)}
          labels={{ download: t("download"), openChat: t("libOpenChat") }}
        />
      )}
    </div>
    </div>
  );
}

/**
 * Full-screen viewer, like the Photos app: swipe left / right for the next / previous item
 * (the picture follows your finger), swipe down to close. Arrow keys and Esc on a computer.
 */
export function Viewer({
  items,
  index,
  onIndex,
  onClose,
  onOpenChat,
  labels,
}: {
  items: LibraryItem[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  onOpenChat: (conversationId: string) => void;
  labels: { download: string; openChat: string };
}) {
  const track = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; t: number; dx: number; dy: number; axis: "x" | "y" | null } | null>(null);
  const busy = useRef(false);
  const item = items[index];
  const hasPrev = index > 0;
  const hasNext = index < items.length - 1;

  const setTrack = (x: number, y: number, animate: boolean, ms = 300) => {
    const el = track.current;
    if (!el) return;
    el.style.transition = animate ? `transform ${ms}ms cubic-bezier(0.2, 0.6, 0.35, 1)` : "none";
    el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  };

  /** Slide to the neighbour, then make it the current item. */
  const go = useCallback(
    (dir: -1 | 1, dx = 0, v = 0) => {
      if (busy.current || (dir < 0 ? index <= 0 : index >= items.length - 1)) return setTrack(0, 0, true);
      busy.current = true;
      const w = track.current?.offsetWidth ?? window.innerWidth;
      // continue at the finger's speed (curve starts at 3× average) and only slow down
      const ms = Math.round(Math.min(340, Math.max(200, (3 * Math.max(0, w - Math.abs(dx))) / Math.max(0.5, Math.abs(v)))));
      setTrack(-dir * w, 0, true, ms);
      window.setTimeout(() => {
        onIndex(index + dir);
        requestAnimationFrame(() => {
          setTrack(0, 0, false);
          busy.current = false;
        });
      }, ms);
    },
    [index, items.length, onIndex]
  );

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [go, onClose]);

  const onTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1 || busy.current) return;
    drag.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: performance.now(), dx: 0, dy: 0, axis: null };
  };
  const onTouchMove = (e: React.TouchEvent) => {
    const d = drag.current;
    if (!d) return;
    d.dx = e.touches[0].clientX - d.x;
    d.dy = e.touches[0].clientY - d.y;
    if (!d.axis) {
      if (Math.abs(d.dx) < 8 && Math.abs(d.dy) < 8) return;
      d.axis = Math.abs(d.dx) > Math.abs(d.dy) ? "x" : "y";
    }
    if (d.axis === "x") {
      // Rubber-band at the first / last item.
      const edge = (d.dx > 0 && !hasPrev) || (d.dx < 0 && !hasNext);
      setTrack(edge ? d.dx * 0.3 : d.dx, 0, false);
    } else if (d.dy > 0) {
      setTrack(0, d.dy, false);
      if (root.current) root.current.style.backgroundColor = `rgba(0,0,0,${Math.max(0.35, 0.94 - d.dy / 500)})`;
    }
  };
  const onTouchEnd = () => {
    const d = drag.current;
    drag.current = null;
    if (!d || !d.axis) return;
    const v = (d.axis === "x" ? d.dx : d.dy) / Math.max(1, performance.now() - d.t);
    if (d.axis === "x") {
      if (d.dx < -70 || v < -0.45) go(1, d.dx, v);
      else if (d.dx > 70 || v > 0.45) go(-1, d.dx, v);
      else setTrack(0, 0, true);
    } else {
      if (d.dy > 110 || v > 0.6) onClose();
      else {
        setTrack(0, 0, true);
        if (root.current) root.current.style.backgroundColor = "";
      }
    }
  };

  const slide = (it: LibraryItem | undefined, pos: -1 | 0 | 1) =>
    it ? (
      <div className="lib-slide" style={{ transform: `translateX(${pos * 100}%)` }} key={it.id}>
        {it.kind === "image" ? (
          <img src={it.media_url} alt={pos === 0 ? it.prompt : ""} draggable={false} />
        ) : pos === 0 ? (
          <video src={it.media_url} controls autoPlay playsInline />
        ) : (
          <img src={`${it.media_url}/poster?v=2`} alt="" draggable={false} />
        )}
      </div>
    ) : null;

  return (
    <div ref={root} className="lib-viewer" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="lib-viewer-top" onClick={(e) => e.stopPropagation()}>
        <button className="icon-btn" aria-label="×" onClick={onClose}>
          <IconX size={20} />
        </button>
        <span className="lib-count">
          {index + 1} / {items.length}
        </span>
        <a className="icon-btn" href={item.media_url} download={item.kind === "video" ? "flex-video.mp4" : "flex-image.png"} aria-label={labels.download}>
          <IconDownload size={19} />
        </a>
      </div>
      <div
        className="lib-viewer-body"
        onClick={(e) => e.stopPropagation()}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
      >
        <div className="lib-track" ref={track}>
          {slide(items[index - 1], -1)}
          {slide(item, 0)}
          {slide(items[index + 1], 1)}
        </div>
        {hasPrev && (
          <button className="lib-nav prev" aria-label="‹" onClick={() => go(-1)}>
            <IconChevronLeft size={22} />
          </button>
        )}
        {hasNext && (
          <button className="lib-nav next" aria-label="›" onClick={() => go(1)}>
            <IconChevronRight size={22} />
          </button>
        )}
      </div>
      <div className="lib-viewer-foot" onClick={(e) => e.stopPropagation()}>
        {item.prompt && <p>{item.prompt}</p>}
        <button className="btn" onClick={() => onOpenChat(item.conversation_id)}>
          {labels.openChat}
        </button>
      </div>
    </div>
  );
}
