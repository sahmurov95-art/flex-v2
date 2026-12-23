/**
 * "Lent" — the global feed of AI videos people made with Flex (owner 2026-12-22 'TikTok kimi, müştərinin düzəltdiyi
 * video qlobala düşsün, alqoritm özü tənzimləsin'). Two tabs: "Sənin üçün" (server-ranked: likes, comments, finished
 * views, 'use' taps, decaying with age, already-seen sinks) and "Yeni". Videos load 20 at a time as you scroll.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";
import { Feed, preloadFeedClips, type FeedPost } from "./ui-Feed";
import { IconVideo, IconX } from "./ui-Icons";

type Tab = "foryou" | "new";

// MAX SPEED (owner 'toxunan kimi açılsın'): the first page of both tabs is fetched while you are still on Explore,
// with the first posters, so swiping to the Lent shows a video at once instead of a loading frame
const pre: Partial<Record<Tab, Promise<FeedPost[]>>> = {};
const got: Partial<Record<Tab, { at: number; items: FeedPost[] }>> = {};
export function prefetchLent(clips = true) {
  for (const tab of ["foryou", "new"] as const) {
    if (pre[tab]) continue;
    if (got[tab] && Date.now() - got[tab]!.at < 60_000) {
      if (clips && tab === "foryou") preloadFeedClips(got[tab]!.items.slice(0, 4).map((p) => p.media_url));
      continue;
    }
    pre[tab] = api<{ items: FeedPost[] }>(`/feed/list?tab=${tab}&offset=0`)
      .then((r) => {
        got[tab] = { at: Date.now(), items: r.items };
        for (const p of r.items.slice(0, 3)) if (p.media_url.startsWith("/api/media/")) new Image().src = `${p.media_url}/poster?v=2`;
        // the first two 'Sənin üçün' clips start loading into the shared video pool — the Lent opens playing
        if (clips && tab === "foryou") preloadFeedClips(r.items.slice(0, 4).map((p) => p.media_url));
        return r.items;
      })
      .finally(() => delete pre[tab]);
  }
}
const fresh = (tab: Tab) => (got[tab] && Date.now() - got[tab]!.at < 120_000 ? got[tab]!.items : null);

export function LentPage({ onClose, onUse, onMake }: { onClose: () => void; onUse: (prompt: string) => void; onMake: () => void }) {
  const { t } = useApp();
  const [tab, setTab] = useState<Tab>("foryou");
  // both tabs are kept loaded, so switching (tap or swipe left/right) is instant — no black loading frame
  const [data, setData] = useState<Record<Tab, FeedPost[] | null>>(() => ({ foryou: fresh("foryou"), new: fresh("new") }));
  const [enter, setEnter] = useState<"left" | "right" | undefined>(undefined);
  const loading = useRef<Record<Tab, boolean>>({ foryou: false, new: false });
  const ended = useRef<Record<Tab, boolean>>({ foryou: false, new: false });
  const dataRef = useRef(data);
  dataRef.current = data;

  const load = useCallback(async (which: Tab, reset: boolean) => {
    if (loading.current[which] || (!reset && ended.current[which])) return;
    loading.current[which] = true;
    try {
      const offset = reset ? 0 : (dataRef.current[which]?.length ?? 0);
      const r = await api<{ items: FeedPost[] }>(`/feed/list?tab=${which}&offset=${offset}`);
      ended.current[which] = r.items.length < 20;
      setData((d) => {
        const cur = d[which];
        if (reset || !cur) return { ...d, [which]: r.items };
        const seen = new Set(cur.map((x) => x.message_id));
        return { ...d, [which]: [...cur, ...r.items.filter((x) => !seen.has(x.message_id))] };
      });
    } catch {
      if (reset) setData((d) => ({ ...d, [which]: d[which] ?? [] }));
    } finally {
      loading.current[which] = false;
    }
  }, []);

  useEffect(() => {
    // prefetched lists show at once; a fresh copy replaces them only for tabs that had nothing
    if (!dataRef.current.foryou) void load("foryou", true).then(() => !dataRef.current.new && load("new", true));
    else if (!dataRef.current.new) void load("new", true);
  }, [load]);

  const go = (next: Tab) => {
    if (next === tab) return;
    setEnter(next === "new" ? "right" : "left");
    setTab(next);
    if (!dataRef.current[next]) void load(next, true);
  };
  // swipe left on 'Sənin üçün' → 'Yeni'; swipe right on 'Yeni' → 'Sənin üçün'; swipe right on 'Sənin üçün' closes
  const onSwipeX = (dir: "left" | "right") => {
    if (dir === "left" && tab === "foryou") return go("new"), true;
    if (dir === "right" && tab === "new") return go("foryou"), true;
    return false;
  };
  const items = data[tab];

  const tabs = (
    <div className="lent-tabs" role="tablist">
      {(["foryou", "new"] as const).map((id) => (
        <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => go(id)}>
          {t(id === "foryou" ? "lentForYou" : "lentNew")}
        </button>
      ))}
    </div>
  );

  if (items === null) return <div className="feed-root lent-wait">{tabs}</div>;
  if (items.length === 0)
    return (
      <div className="feed-root lent-empty">
        <button type="button" className="feed-top x" aria-label={t("feedClose")} onClick={onClose}>
          <IconX size={22} />
        </button>
        {tabs}
        <div className="lent-empty-box">
          <IconVideo size={34} />
          <p>{t("lentEmpty")}</p>
          <button type="button" className="btn btn-primary" onClick={onMake}>
            {t("lentEmptyBtn")}
          </button>
        </div>
      </div>
    );
  return <Feed resetKey={tab} posts={items} start={0} onClose={onClose} onUse={onUse} header={tabs} onSwipeX={onSwipeX} enter={enter} onNearEnd={() => void load(tab, false)} />;
}
