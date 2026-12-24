/**
 * "Yarat" — one place for everything you can make (owner 2026-12-24 'Yarat ekranı, universal elə'): video, picture,
 * narrator + subtitles on one of your videos, picture tools on one of your pictures, your people (faces) and ideas.
 * Recent creations underneath; tapping one opens it in its chat. Works the same on phone, tablet and computer.
 * Free plans see the paid tiles with a lock that leads to the plans page (Plus focused).
 */
import { useEffect, useState } from "react";
import { api } from "./lib-api";
import { jumpToMessage } from "./lib-saved";
import { useApp } from "./state";
import { CastRow } from "./ui-Cast";
import { IconGamepad, IconImage, IconMic, IconMusic, IconSparkle, IconVideo, IconWand } from "./ui-Icons";

type Item = { id: string; kind: "image" | "video"; media_url: string; created_at: string; conversation_id: string; prompt: string };

let cache: { at: number; items: Item[] } | null = null;

export function CreatePage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { t, user } = useApp();
  const [items, setItems] = useState<Item[] | null>(cache?.items ?? null);
  const [pick, setPick] = useState<null | "voice" | "tools">(null);
  const paid = !!user && (user.plan !== "free" || user.isAdmin);

  useEffect(() => {
    if (cache && Date.now() - cache.at < 60_000) return;
    api<{ items: Item[] }>("/library")
      .then((r) => {
        cache = { at: Date.now(), items: r.items ?? [] };
        setItems(cache.items);
      })
      .catch(() => setItems((x) => x ?? []));
  }, []);

  const toPlans = () => {
    try {
      sessionStorage.setItem("flex.planFocus", "plus");
    } catch {
      /* ignore */
    }
    onNavigate("/settings/credits");
  };
  const open = (it: Item, tool?: string) => {
    try {
      if (tool) sessionStorage.setItem("flex.openTool", `${tool}:${it.id}`);
    } catch {
      /* ignore */
    }
    jumpToMessage(it.conversation_id, it.id, onNavigate);
  };
  const thumb = (it: Item) => (it.kind === "video" ? `${it.media_url}/poster?v=2` : it.media_url);
  const videos = (items ?? []).filter((x) => x.kind === "video");
  const images = (items ?? []).filter((x) => x.kind === "image");

  const tiles: Array<{ id: string; icon: JSX.Element; title: string; sub: string; run: () => void; paid?: boolean }> = [
    { id: "video", icon: <IconVideo size={22} />, title: t("crVideo"), sub: t("crVideoSub"), run: () => onNavigate("/?mode=video"), paid: true },
    { id: "image", icon: <IconImage size={22} />, title: t("crImage"), sub: t("crImageSub"), run: () => onNavigate("/?mode=image"), paid: true },
    { id: "game", icon: <IconGamepad size={22} />, title: t("crGame"), sub: t("crGameSub"), run: () => onNavigate("/games"), paid: true },
    { id: "music", icon: <IconMusic size={22} />, title: t("crMusic"), sub: t("crMusicSub"), run: () => onNavigate("/?mode=music"), paid: true },
    { id: "voice", icon: <IconMic size={22} />, title: t("crVoice"), sub: t("crVoiceSub"), run: () => setPick(pick === "voice" ? null : "voice"), paid: true },
    { id: "tools", icon: <IconWand size={22} />, title: t("crTools"), sub: t("crToolsSub"), run: () => setPick(pick === "tools" ? null : "tools"), paid: true },
    { id: "ideas", icon: <IconSparkle size={22} />, title: t("crIdeas"), sub: t("crIdeasSub"), run: () => onNavigate("/explore") },
  ];

  const list = pick === "voice" ? videos : pick === "tools" ? images : [];
  return (
    <div className="cr-page">
      <div className="cr">
        <h1 className="cr-title">{t("crTitle")}</h1>
        <p className="faint cr-lead">{t("crLead")}</p>

        <div className="cr-tiles">
          {tiles.map((x) => {
            const locked = x.paid && !paid;
            return (
              <button key={x.id} type="button" className={`cr-tile${pick === x.id ? " on" : ""}${locked ? " locked" : ""}`} onClick={locked ? toPlans : x.run}>
                <span className="cr-ico">{x.icon}</span>
                <span className="cr-txt">
                  <strong>{x.title}</strong>
                  <span>{locked ? t("crPlus") : x.sub}</span>
                </span>
              </button>
            );
          })}
        </div>

        {pick && (
          <section className="cr-pick">
            <h2>{pick === "voice" ? t("crPickVideo") : t("crPickImage")}</h2>
            {items === null ? (
              <div className="cr-grid">{Array.from({ length: 6 }, (_, i) => <span key={i} className="cr-cell sk" />)}</div>
            ) : list.length === 0 ? (
              <div className="cr-empty">
                <p className="faint">{pick === "voice" ? t("crNoVideos") : t("crNoImages")}</p>
                <button type="button" className="btn btn-primary" onClick={() => onNavigate(pick === "voice" ? "/?mode=video" : "/?mode=image")}>
                  {pick === "voice" ? t("crVideo") : t("crImage")}
                </button>
              </div>
            ) : (
              <div className="cr-grid">
                {list.slice(0, 30).map((it) => (
                  <button key={it.id} type="button" className="cr-cell" onClick={() => open(it, pick === "voice" ? "voice" : "tools")} title={it.prompt}>
                    <img src={thumb(it)} alt="" loading="lazy" decoding="async" onError={(e) => ((e.currentTarget as HTMLImageElement).style.visibility = "hidden")} />
                    {it.kind === "video" && <span className="cr-badge"><IconVideo size={12} /></span>}
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        {paid && (
          <section className="cr-people">
            <CastRow big />
          </section>
        )}

        {(items?.length ?? 0) > 0 && (
          <section>
            <h2>{t("crRecent")}</h2>
            <div className="cr-grid">
              {items!.slice(0, 12).map((it) => (
                <button key={it.id} type="button" className="cr-cell" onClick={() => open(it)} title={it.prompt}>
                  <img src={thumb(it)} alt="" loading="lazy" decoding="async" onError={(e) => ((e.currentTarget as HTMLImageElement).style.visibility = "hidden")} />
                  {it.kind === "video" && <span className="cr-badge"><IconVideo size={12} /></span>}
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
