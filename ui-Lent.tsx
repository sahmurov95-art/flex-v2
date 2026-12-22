/**
 * "Lent" — the global feed of AI videos people made with Flex (owner 2026-12-22 'TikTok kimi, müştərinin düzəltdiyi
 * video qlobala düşsün, alqoritm özü tənzimləsin'). Two tabs: "Sənin üçün" (server-ranked: likes, comments, finished
 * views, 'use' taps, decaying with age, already-seen sinks) and "Yeni". Videos load 20 at a time as you scroll.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";
import { Feed, type FeedPost } from "./ui-Feed";
import { IconVideo, IconX } from "./ui-Icons";

type Tab = "foryou" | "new";

export function LentPage({ onClose, onUse, onMake }: { onClose: () => void; onUse: (prompt: string) => void; onMake: () => void }) {
  const { t } = useApp();
  const [tab, setTab] = useState<Tab>("foryou");
  const [items, setItems] = useState<FeedPost[] | null>(null);
  const [key, setKey] = useState(0); // remount the feed on tab change (start from the top)
  const loading = useRef(false);
  const ended = useRef(false);

  const load = useCallback(
    async (reset: boolean) => {
      if (loading.current || (!reset && ended.current)) return;
      loading.current = true;
      try {
        const offset = reset ? 0 : (items?.length ?? 0);
        const r = await api<{ items: FeedPost[] }>(`/feed/list?tab=${tab}&offset=${offset}`);
        ended.current = r.items.length < 20;
        setItems((cur) => {
          if (reset || !cur) return r.items;
          const seen = new Set(cur.map((x) => x.message_id));
          return [...cur, ...r.items.filter((x) => !seen.has(x.message_id))];
        });
      } catch {
        if (reset) setItems([]);
      } finally {
        loading.current = false;
      }
    },
    [tab, items?.length]
  );

  useEffect(() => {
    ended.current = false;
    setItems(null);
    setKey((k) => k + 1);
    void (async () => {
      loading.current = false;
      await load(true);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const tabs = (
    <div className="lent-tabs" role="tablist">
      {(["foryou", "new"] as const).map((id) => (
        <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}>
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
  return <Feed key={key} posts={items} start={0} onClose={onClose} onUse={onUse} header={tabs} onNearEnd={() => void load(false)} />;
}
