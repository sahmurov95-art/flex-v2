/**
 * "Profilim" — the customer's own TikTok-style profile (owner 2026-12-24 'bəyənilən, kayd edilən videolar müştərinin
 * öz profilində yeri olsun'): photo, name, numbers (shared videos, likes received, views), and four tabs as a 3-column
 * grid — Paylaşdıqlarım (my Lent videos, incl. ones still being checked), Yadda saxlananlar, Bəyəndiklərim and
 * Yaratdıqlarım (everything Flex made for me, private). Lent tabs open the Feed on that list; my creations open their chat.
 */
import { useEffect, useState } from "react";
import { api } from "./lib-api";
import { jumpToMessage } from "./lib-saved";
import type { TKey } from "./lib-i18n";
import { useApp } from "./state";
import { Feed, type FeedPost } from "./ui-Feed";
import { IconBookmark, IconGrid, IconHeart, IconPlay, IconVideo, IconWand } from "./ui-Icons";

type Tab = "shared" | "saved" | "liked" | "made";
type Post = FeedPost & { status?: string; views?: number };
type Made = { id: string; kind: "image" | "video"; media_url: string; conversation_id: string; prompt: string };

// one copy for the session so going back and forth is instant
const memo: Partial<Record<Tab, Post[] | Made[]>> = {};

export function ProfilePage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { t, user } = useApp();
  const [tab, setTab] = useState<Tab>(() => {
    try {
      return (sessionStorage.getItem("flex.profileTab") as Tab) || "shared";
    } catch {
      return "shared";
    }
  });
  const [data, setData] = useState<Partial<Record<Tab, Post[] | Made[]>>>({ ...memo });
  const [feed, setFeed] = useState<{ list: Post[]; start: number } | null>(null);

  const load = (k: Tab) => {
    const url = k === "made" ? "/library" : `/feed/collection?kind=${k === "shared" ? "mine" : k}`;
    api<{ items: Post[] | Made[] }>(url)
      .then((r) => {
        memo[k] = r.items ?? [];
        setData((d) => ({ ...d, [k]: memo[k] }));
      })
      .catch(() => setData((d) => ({ ...d, [k]: d[k] ?? [] })));
  };
  // all four at once: the counts on the tabs are right from the start
  useEffect(() => {
    (["shared", "saved", "liked", "made"] as Tab[]).forEach(load);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const pickTab = (k: Tab) => {
    setTab(k);
    try {
      sessionStorage.setItem("flex.profileTab", k);
    } catch {
      /* ignore */
    }
  };

  const shared = (data.shared ?? []) as Post[];
  const live = shared.filter((x) => !x.status || x.status === "live");
  const likes = live.reduce((a, x) => a + (x.likes ?? 0), 0);
  const views = live.reduce((a, x) => a + (x.views ?? 0), 0);
  const fmt = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M` : n >= 1e4 ? `${Math.round(n / 1e3)}K` : n >= 1e3 ? `${(n / 1e3).toFixed(1).replace(/\.0$/, "")}K` : String(n));
  const initial = (user?.name || user?.email || "?").trim().charAt(0).toUpperCase();

  const tabs: Array<[Tab, typeof IconGrid, TKey]> = [
    ["shared", IconGrid, "prShared"],
    ["saved", IconBookmark, "exRowSaved"],
    ["liked", IconHeart, "exRowLiked"],
    ["made", IconWand, "prMade"],
  ];
  const items = data[tab];
  const poster = (url: string, kind?: string) => (kind === "image" ? url : `${url}/poster?v=2`);
  const hide = (e: React.SyntheticEvent<HTMLImageElement>) => (e.currentTarget.style.visibility = "hidden");

  const openPost = (list: Post[], it: Post) => {
    const playable = list.filter((x) => !x.status || x.status === "live");
    const i = playable.indexOf(it);
    if (i < 0) return; // still being checked — nothing public to play yet
    setFeed({ list: playable, start: i });
  };

  return (
    <div className="pr-page">
      <div className="pr">
        <header className="pr-head">
          <span className="pr-avatar">{user?.avatarUrl ? <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" /> : initial}</span>
          <h1 className="pr-name">{user?.name || user?.email}</h1>
          <div className="pr-stats">
            <span>
              <strong>{fmt(live.length)}</strong>
              {t("prStatVideos")}
            </span>
            <span>
              <strong>{fmt(likes)}</strong>
              {t("prStatLikes")}
            </span>
            <span>
              <strong>{fmt(views)}</strong>
              {t("prStatViews")}
            </span>
          </div>
          <div className="pr-actions">
            <button type="button" className="btn-secondary" onClick={() => onNavigate("/settings/profile")}>
              {t("prEdit")}
            </button>
            <button type="button" className="btn-secondary" onClick={() => onNavigate("/lent")}>
              <IconPlay size={13} /> {t("lentTitle")}
            </button>
          </div>
        </header>

        <nav className="pr-tabs" role="tablist">
          {tabs.map(([k, I, label]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={`pr-tab${tab === k ? " on" : ""}`} onClick={() => pickTab(k)}>
              <I size={18} />
              <span>{t(label)}</span>
              {data[k] && <em>{data[k]!.length}</em>}
            </button>
          ))}
        </nav>

        {!items ? (
          <div className="pr-grid">{Array.from({ length: 9 }, (_, i) => <span key={i} className="pr-cell sk" />)}</div>
        ) : items.length === 0 ? (
          <div className="pr-empty">
            <p className="faint">{t(tab === "shared" ? "prEmptyShared" : tab === "saved" ? "prEmptySaved" : tab === "liked" ? "prEmptyLiked" : "prEmptyMade")}</p>
            {tab === "shared" || tab === "made" ? (
              <button type="button" className="btn btn-primary" onClick={() => onNavigate("/?mode=video")}>
                {t("crVideo")}
              </button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={() => onNavigate("/lent")}>
                {t("lentTitle")}
              </button>
            )}
          </div>
        ) : tab === "made" ? (
          <div className="pr-grid">
            {(items as Made[]).map((it) => (
              <button key={it.id} type="button" className="pr-cell" title={it.prompt} onClick={() => jumpToMessage(it.conversation_id, it.id, onNavigate)}>
                <img src={poster(it.media_url, it.kind)} alt="" loading="lazy" decoding="async" onError={hide} />
                {it.kind === "video" && (
                  <span className="pr-badge">
                    <IconVideo size={12} />
                  </span>
                )}
              </button>
            ))}
          </div>
        ) : (
          <div className="pr-grid">
            {(items as Post[]).map((it) => {
              const waiting = !!it.status && it.status !== "live";
              return (
                <button key={it.message_id} type="button" className={`pr-cell${waiting ? " waiting" : ""}`} title={it.prompt} onClick={() => openPost(items as Post[], it)}>
                  <img src={poster(it.media_url)} alt="" loading="lazy" decoding="async" onError={hide} />
                  {waiting && <span className="pr-status">{t(it.status === "hidden" ? "prHidden" : "shareFeedPending")}</span>}
                  <span className="pr-count">
                    {tab === "shared" ? <IconPlay size={11} /> : <IconHeart size={11} />}
                    {fmt(tab === "shared" ? it.views ?? 0 : it.likes ?? 0)}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
      {feed && (
        <Feed
          posts={feed.list}
          start={feed.start}
          onClose={() => {
            setFeed(null);
            load(tab); // an un-liked / un-saved video leaves its tab
            if (tab !== "shared") load("shared");
          }}
          onUse={(prompt) => {
            try {
              sessionStorage.setItem("flex.exPrefill", JSON.stringify({ text: prompt, mode: "video" }));
            } catch {
              /* ignore */
            }
            setFeed(null);
            onNavigate("/explore");
          }}
        />
      )}
    </div>
  );
}
