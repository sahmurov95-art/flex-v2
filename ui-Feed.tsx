/**
 * TikTok-style video feed on Explore (owner 2026-12-22 'tiktokdakı kimi: tam ekran, idarə işarələri olmasın, avto
 * oynasın, axıcı olsun, bəyən + rəy'). Full-screen vertical paging (CSS scroll-snap), no player controls, loops,
 * only the current video plays, neighbours are preloaded, far ones hold just a poster. Tap = pause, double tap = like.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "./lib-api";
import { copyText, haptic } from "./lib-ux";
import { useApp } from "./state";
import { FlexMark } from "./ui-Logo";
import { IconArrowUp, IconChat, IconFlag, IconHeart, IconPlay, IconShare, IconSparkle, IconTrash, IconVolume, IconVolumeOff, IconX } from "./ui-Icons";

export interface FeedPost {
  message_id: string;
  media_url: string;
  prompt: string;
  likes?: number;
  comments?: number;
  author?: string | null;
  author_avatar?: string | null;
}

// ---- my likes / shares (one shared copy) ----
type Me = { liked: Set<string>; shared: Map<string, string> };
let me: Me | null = null;
let meLoading: Promise<Me> | null = null;
const meListeners = new Set<() => void>();
export function loadFeedMe(force = false): Promise<Me> {
  if (me && !force) return Promise.resolve(me);
  if (!meLoading || force)
    meLoading = api<{ liked: string[]; shared: Array<{ message_id: string; status: string }> }>("/feed/me")
      .then((r) => (me = { liked: new Set(r.liked), shared: new Map(r.shared.map((x) => [x.message_id, x.status])) }))
      .catch(() => (me = me ?? { liked: new Set(), shared: new Map() }))
      .finally(() => {
        meLoading = null;
        meListeners.forEach((l) => l());
      });
  return meLoading;
}
export function useFeedMe(enabled: boolean): Me | null {
  const [, bump] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const l = () => bump((n) => n + 1);
    meListeners.add(l);
    void loadFeedMe();
    return () => {
      meListeners.delete(l);
    };
  }, [enabled]);
  return enabled ? me : null;
}
const notifyMe = () => meListeners.forEach((l) => l());

/** Round profile picture: the user's photo, else their initial; Flex's own posts show the Flex mark. */
function Avatar({ name, src, size = 44 }: { name?: string | null; src?: string | null; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (!name) return <span className="feed-ava flex" style={{ width: size, height: size }}><FlexMark size={Math.round(size * 0.5)} /></span>;
  if (src && !broken) return <img className="feed-ava" style={{ width: size, height: size }} src={src} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} />;
  return <span className="feed-ava" style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}>{name[0]}</span>;
}

const poster = (src: string) => (src.startsWith("/api/media/") ? `${src}/poster` : undefined);
const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}K` : String(n));

export function Feed({ posts, start, onClose, onUse }: { posts: FeedPost[]; start: number; onClose: () => void; onUse: (prompt: string) => void }) {
  const { t, user, toast } = useApp();
  const loggedIn = Boolean(user);
  const mine = useFeedMe(loggedIn);
  const scroller = useRef<HTMLDivElement>(null);
  const vids = useRef(new Map<number, HTMLVideoElement>());
  const bar = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(start);
  const [sound, setSound] = useState(true); // the tap that opened the feed lets iPhone play with sound
  const [paused, setPaused] = useState(false);
  const [burst, setBurst] = useState(0);
  const [counts, setCounts] = useState(() => new Map(posts.map((p) => [p.message_id, { likes: p.likes ?? 0, comments: p.comments ?? 0 }])));
  const [cmFor, setCmFor] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null); // expanded prompt
  const tapTimer = useRef(0);
  // ✕ / sound fade away after a moment like TikTok; any touch brings them back
  const [idle, setIdle] = useState(false);
  const idleTimer = useRef(0);
  const wake = useCallback(() => {
    setIdle(false);
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => setIdle(true), 2500);
  }, []);
  useEffect(() => {
    wake();
    return () => window.clearTimeout(idleTimer.current);
  }, [wake]);

  // open on the tapped video, instantly
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = start * el.clientHeight;
  }, [start]);

  // back gesture / Esc closes
  useEffect(() => {
    history.pushState({ feed: 1 }, "");
    const pop = () => onClose();
    const key = (e: KeyboardEvent) => e.key === "Escape" && history.back();
    window.addEventListener("popstate", pop);
    window.addEventListener("keydown", key);
    document.documentElement.classList.add("feed-open");
    return () => {
      window.removeEventListener("popstate", pop);
      window.removeEventListener("keydown", key);
      document.documentElement.classList.remove("feed-open");
    };
  }, [onClose]);
  const close = () => history.back();

  // which page is on screen
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const i = Math.round(el.scrollTop / Math.max(1, el.clientHeight));
    if (i !== active) {
      setActive(i);
      setPaused(false);
      setOpen(null);
    }
  };

  // play only the current video
  useEffect(() => {
    for (const [i, v] of vids.current) {
      if (i === active) continue;
      v.pause();
      if (Math.abs(i - active) > 1) v.currentTime = 0;
    }
    const v = vids.current.get(active);
    if (!v) return;
    v.muted = !sound;
    if (paused) return void v.pause();
    v.play().catch(() => {
      // iPhone refused sound without a fresh tap → play silently, the speaker button turns sound on
      v.muted = true;
      setSound(false);
      void v.play().catch(() => {});
    });
  }, [active, sound, paused]);

  // thin progress line (rAF on the current video only)
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const v = vids.current.get(active);
      if (v && bar.current && v.duration) bar.current.style.transform = `scaleX(${v.currentTime / v.duration})`;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active]);

  const like = useCallback(
    async (id: string, force?: boolean) => {
      if (!loggedIn) return toast(t("feedLoginToComment"));
      const was = me?.liked.has(id) ?? false;
      const on = force ?? !was;
      if (on === was) return;
      haptic();
      me?.liked[on ? "add" : "delete"](id);
      notifyMe();
      setCounts((m) => new Map(m).set(id, { ...m.get(id)!, likes: Math.max(0, (m.get(id)?.likes ?? 0) + (on ? 1 : -1)) }));
      try {
        const r = await api<{ likes: number }>(`/feed/like/${id}`, { method: "POST", body: { on } });
        setCounts((m) => new Map(m).set(id, { ...m.get(id)!, likes: r.likes }));
      } catch {
        me?.liked[on ? "delete" : "add"](id);
        notifyMe();
      }
    },
    [loggedIn, t, toast]
  );

  const onTap = (p: FeedPost) => {
    if (tapTimer.current) {
      window.clearTimeout(tapTimer.current);
      tapTimer.current = 0;
      setBurst(Date.now());
      void like(p.message_id, true);
      return;
    }
    tapTimer.current = window.setTimeout(() => {
      tapTimer.current = 0;
      setPaused((x) => !x);
    }, 240);
  };

  const share = async (p: FeedPost) => {
    const url = `${location.origin}/#/explore`;
    const nav = navigator as Navigator & { share?: (d: object) => Promise<void> };
    if (nav.share) return void nav.share({ title: "Flex", text: p.prompt.slice(0, 120), url }).catch(() => {});
    copyText(url);
    toast(t("feedLinkCopied"));
  };

  return createPortal(
    <div className={`feed-root${idle ? " idle" : ""}`} role="dialog" aria-modal="true" onTouchStart={wake} onMouseMove={wake}>
      <div className="feed-scroll" ref={scroller} onScroll={onScroll}>
        {posts.map((p, i) => {
          const near = Math.abs(i - active) <= 1;
          const c = counts.get(p.message_id) ?? { likes: 0, comments: 0 };
          const liked = mine?.liked.has(p.message_id) ?? false;
          return (
            <section key={p.message_id} className="feed-page" onClick={() => onTap(p)}>
              {near && poster(p.media_url) && <img className="feed-bg" src={poster(p.media_url)} alt="" aria-hidden="true" />}
              {near ? (
                <video
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget;
                    // landscape clips are shown whole (contain) over a blurred copy, like TikTok; tall ones fill the screen
                    v.classList.toggle("wide", v.videoWidth > v.videoHeight * 1.05);
                  }}
                  ref={(v) => {
                    if (v) vids.current.set(i, v);
                    else vids.current.delete(i);
                  }}
                  className="feed-video"
                  src={p.media_url}
                  poster={poster(p.media_url)}
                  playsInline
                  loop
                  muted
                  preload="auto"
                  disablePictureInPicture
                  controls={false}
                />
              ) : (
                poster(p.media_url) && <img className="feed-video" src={poster(p.media_url)} alt="" loading="lazy" decoding="async" />
              )}
              {i === active && paused && (
                <span className="feed-paused">
                  <IconPlay size={46} />
                </span>
              )}
              {i === active && burst > 0 && <span key={burst} className="feed-burst"><IconHeart size={96} /></span>}

              <div className="feed-rail" onClick={(e) => e.stopPropagation()}>
                <div className="feed-act ava">
                  <Avatar name={p.author ?? null} src={p.author_avatar} size={46} />
                </div>
                <button type="button" className={`feed-act${liked ? " on" : ""}`} aria-label={t("feedLike")} onClick={() => void like(p.message_id)}>
                  <IconHeart size={34} />
                  <span>{fmt(c.likes)}</span>
                </button>
                <button type="button" className="feed-act" aria-label={t("feedComments")} onClick={() => setCmFor(p.message_id)}>
                  <IconChat size={32} />
                  <span>{fmt(c.comments)}</span>
                </button>
                <button type="button" className="feed-act" aria-label={t("feedShare")} onClick={() => void share(p)}>
                  <IconShare size={31} />
                  <span>{t("feedShare")}</span>
                </button>
                {/* like TikTok's spinning sound disc: tap = make this video yourself */}
                <button
                  type="button"
                  className={`feed-disc${i === active && !paused ? " spin" : ""}`}
                  aria-label={t("exUse")}
                  onClick={() => {
                    onUse(p.prompt);
                    close();
                  }}
                >
                  <span>
                    <FlexMark size={16} />
                  </span>
                </button>
              </div>

              <div className="feed-info" onClick={(e) => e.stopPropagation()}>
                <div className="feed-author">
                  <strong>{p.author ?? "Flex"}</strong>
                  <button
                    type="button"
                    className="feed-use-hint"
                    onClick={() => {
                      onUse(p.prompt);
                      close();
                    }}
                  >
                    <IconSparkle size={12} /> {t("exUse")}
                  </button>
                </div>
                {p.prompt && (
                  <p className={`feed-prompt${open === p.message_id ? " open" : ""}`} onClick={() => setOpen((o) => (o === p.message_id ? null : p.message_id))}>
                    {p.prompt}
                  </p>
                )}
              </div>
            </section>
          );
        })}
      </div>
      <div className="feed-progress">
        <div ref={bar} />
      </div>
      <button type="button" className="feed-top x" aria-label={t("feedClose")} onClick={close}>
        <IconX size={22} />
      </button>
      <button type="button" className="feed-top snd" aria-label={t("feedSoundOn")} onClick={() => setSound((s) => !s)}>
        {sound ? <IconVolume size={21} /> : <IconVolumeOff size={21} />}
      </button>
      {cmFor && (
        <Comments
          messageId={cmFor}
          onClose={() => setCmFor(null)}
          onCount={(d) => setCounts((m) => new Map(m).set(cmFor, { ...m.get(cmFor)!, comments: Math.max(0, (m.get(cmFor)?.comments ?? 0) + d) }))}
        />
      )}
    </div>,
    document.body
  );
}

type Cm = { id: string; text: string; at: string; name: string; avatar?: string | null; userId: string | null };

function Comments({ messageId, onClose, onCount }: { messageId: string; onClose: () => void; onCount: (delta: number) => void }) {
  const { t, user, toast } = useApp();
  const [items, setItems] = useState<Cm[] | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ items: Cm[] }>(`/feed/comments/${messageId}`)
      .then((r) => setItems(r.items))
      .catch(() => setItems([]));
  }, [messageId]);
  const send = async () => {
    const v = text.trim();
    if (!v || busy) return;
    setBusy(true);
    try {
      const r = await api<{ item: Cm }>(`/feed/comments/${messageId}`, { method: "POST", body: { text: v } });
      setItems((x) => [r.item, ...(x ?? [])]);
      setText("");
      onCount(1);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (c: Cm) => {
    await api(`/feed/comments/${c.id}`, { method: "DELETE" }).catch(() => {});
    setItems((x) => (x ?? []).filter((y) => y.id !== c.id));
    onCount(-1);
  };
  const report = async (c: Cm) => {
    await api(`/feed/comments/${c.id}/report`, { method: "POST" }).catch(() => {});
    toast(t("feedReported"));
  };
  return (
    <div className="feed-cm-back" onClick={onClose}>
      <div className="feed-cm" onClick={(e) => e.stopPropagation()}>
        <header>
          <strong>{t("feedComments")}</strong>
          <button type="button" className="icon-btn" aria-label={t("feedClose")} onClick={onClose}>
            <IconX size={18} />
          </button>
        </header>
        <div className="feed-cm-list">
          {items === null ? (
            <p className="faint">…</p>
          ) : items.length === 0 ? (
            <p className="faint">{t("feedNoComments")}</p>
          ) : (
            items.map((c) => (
              <div key={c.id} className="feed-cm-item">
                <Avatar name={c.name} src={c.avatar} size={32} />
                <div>
                  <b>{c.name}</b>
                  <p>{c.text}</p>
                </div>
                {user && (c.userId === user.id || user.isAdmin) ? (
                  <button type="button" className="icon-btn" aria-label={t("feedDelete")} onClick={() => void remove(c)}>
                    <IconTrash size={15} />
                  </button>
                ) : user ? (
                  <button type="button" className="icon-btn" aria-label={t("feedReport")} onClick={() => void report(c)}>
                    <IconFlag size={15} />
                  </button>
                ) : null}
              </div>
            ))
          )}
        </div>
        {user ? (
          <form
            className="feed-cm-box"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <input value={text} maxLength={500} placeholder={t("feedCommentPh")} onChange={(e) => setText(e.target.value)} />
            <button type="submit" className="send-btn" disabled={!text.trim() || busy} aria-label={t("feedCommentPh")}>
              <IconArrowUp size={18} />
            </button>
          </form>
        ) : (
          <p className="faint feed-cm-login">{t("feedLoginToComment")}</p>
        )}
      </div>
    </div>
  );
}

/** "Kəşf et-də paylaş" under my own finished video: public only after the admin approves. */
export function ShareFeedChip({ messageId }: { messageId: string }) {
  const { t, user, toast } = useApp();
  const mine = useFeedMe(Boolean(user));
  const [busy, setBusy] = useState(false);
  if (!user || user.isAdmin) return null; // the admin already has 'Nümunə et'
  const status = mine?.shared.get(messageId);
  const go = async () => {
    if (busy) return;
    if (status) {
      setBusy(true);
      await api(`/feed/share/${messageId}`, { method: "DELETE" }).catch(() => {});
      me?.shared.delete(messageId);
      notifyMe();
      setBusy(false);
      return toast(t("shareFeedRemoved"));
    }
    if (!window.confirm(t("shareFeedNote"))) return;
    setBusy(true);
    try {
      const r = await api<{ status: string }>("/feed/share", { method: "POST", body: { messageId } });
      me?.shared.set(messageId, r.status);
      notifyMe();
      toast(t(r.status === "live" ? "shareFeedDone" : "shareFeedSent"));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className={`chip vx-btn${status ? " on" : ""}`} disabled={busy} onClick={() => void go()}>
      <IconShare size={14} /> {status === "live" ? t("shareFeedLive") : status ? t("shareFeedPending") : t("shareFeed")}
    </button>
  );
}
