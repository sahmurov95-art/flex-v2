/**
 * Claude-style '+' sheet on phones/tablets (owner 2026-12-23 'Claude-da şəkil əlavəsi — eyni o dizayn'): slides up from
 * the bottom with a row of big photo tiles — Camera, Photos (iOS's own picker) and the user's recent Flex pictures — a
 * tap selects a tile (blue numbered circle) and a white '1 photo — add' pill (floating bottom-right like Claude's) attaches it; 'All' opens a 3-column grid; the usual menu (file,
 * create image/video, tools) follows below. A web app can't read the phone's gallery, so the recent tiles are the
 * pictures Flex made for this user (GET /api/library?kind=image).
 */
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { api } from "./lib-api";
import { useApp, useDismiss } from "./state";
import { IconImage, IconX } from "./ui-Icons";

let recentCache: { at: number; items: string[] } | null = null;

const IconCamera = () => (
  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 8h3l2-2.5h6L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z" />
    <circle cx="12" cy="13" r="3.6" />
  </svg>
);

export function PlusSheet({ onClose, onFile, children }: { onClose: () => void; onFile: (f: File) => void; children: ReactNode }) {
  const { t, toast } = useApp();
  useDismiss(true, onClose);
  const [recent, setRecent] = useState<string[]>(recentCache?.items ?? []);
  const [picked, setPicked] = useState<string[]>([]);
  const [grid, setGrid] = useState(false);
  const [busy, setBusy] = useState(false);
  const camRef = useRef<HTMLInputElement>(null);
  const photoRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (recentCache && Date.now() - recentCache.at < 60_000) return;
    api<{ items: Array<{ media_url: string }> }>("/library?kind=image")
      .then((r) => {
        const items = r.items.map((x) => x.media_url).filter(Boolean).slice(0, 24);
        recentCache = { at: Date.now(), items };
        setRecent(items);
      })
      .catch(() => {});
  }, []);

  const addPicked = async () => {
    if (!picked.length || busy) return;
    setBusy(true);
    try {
      const files = await Promise.all(picked.map(async (u, i) => {
        const blob = await (await fetch(u)).blob();
        const type = blob.type && blob.type.startsWith("image/") ? blob.type : "image/png";
        return new File([blob], `flex-${i + 1}.${type.split("/")[1] || "png"}`, { type });
      }));
      files.forEach((f) => onFile(f));
    } catch (e) {
      toast((e as Error).message);
      setBusy(false);
    }
  };

  const tile = (u: string) => {
    const n = picked.indexOf(u) + 1;
    return (
      <button key={u} type="button" className={`ps-tile ps-img${n ? " on" : ""}`} aria-pressed={!!n}
        onClick={() => setPicked((p) => (p.includes(u) ? [] : [u]))}>
        <img src={u} alt="" loading="lazy" decoding="async" onError={(e) => ((e.currentTarget as HTMLImageElement).style.visibility = "hidden")} />
        <span className="ps-check">{n || ""}</span>
      </button>
    );
  };

  return createPortal(
    <div className="sheet-backdrop" onClick={onClose}>
      <div className={`sheet plus-sheet${grid ? " ps-open" : ""}`} role="dialog" aria-modal="true" aria-label={t("attachMenu")} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="ps-tiles no-sheet-drag">
          <button type="button" className="ps-tile ps-act" onClick={() => camRef.current?.click()}>
            <IconCamera />
            <span>{t("plusCamera")}</span>
          </button>
          <button type="button" className="ps-tile ps-act" onClick={() => photoRef.current?.click()}>
            <IconImage size={26} />
            <span>{t("plusPhotos")}</span>
          </button>
          {recent.map(tile)}
          {recent.length > 4 && (
            <button type="button" className="ps-tile ps-act" onClick={() => setGrid(true)}>
              <span className="ps-all">{recent.length}</span>
              <span>{t("plusAll")}</span>
            </button>
          )}
        </div>
        {grid ? (
          <div className="ps-grid">{recent.map(tile)}</div>
        ) : (
          <div className="ps-menu">
            {children}
          </div>
        )}
        {picked.length > 0 && (
          <button type="button" className="ps-add" data-n={picked.length} disabled={busy} onClick={() => void addPicked()}>
            {t("plusAddBtn")}
          </button>
        )}
        <button type="button" className="icon-btn ps-x" onClick={onClose} aria-label={t("close")}>
          <IconX size={16} />
        </button>
        <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onFile(f); }} />
        <input ref={photoRef} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onFile(f); }} />
      </div>
    </div>,
    document.body
  );
}
