/**
 * TikTok-style video feed on Explore (owner 2026-12-22 'tiktokdakı kimi: tam ekran, idarə işarələri olmasın, avto
 * oynasın, axıcı olsun, bəyən + rəy'). Full-screen vertical paging (CSS scroll-snap), no player controls, loops,
 * only the current video plays, neighbours are preloaded, far ones hold just a poster. Tap = pause, double tap = like.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { api } from "./lib-api";
import { copyText, haptic } from "./lib-ux";
import { mediaAudio } from "./lib-sound";
import { useApp } from "./state";
import { FlexMark } from "./ui-Logo";
import { IconArrowUp, IconBookmark, IconChat, IconMic, IconFlag, IconHeart, IconPencil, IconPlay, IconShare, IconSparkle, IconTrash, IconVolume, IconVolumeOff, IconX } from "./ui-Icons";

// landscape or tall — known BEFORE the clip shows (meta.aspectRatio or the poster's size), so poster and video
// get the same fit and nothing shrinks/grows when the video starts (owner 'kiçilir böyüyür, titrəyir')
const wideCache = new Map<string, boolean>();
function knownWide(p: FeedPost): boolean | undefined {
  const a = p.meta?.aspectRatio;
  if (typeof a === "string") {
    const [w, h] = a.split(":").map(Number);
    if (w && h) return w > h * 1.05;
  }
  return wideCache.get(p.media_url);
}

export interface FeedPost {
  message_id: string;
  media_url: string;
  prompt: string;
  likes?: number;
  comments?: number;
  author?: string | null;
  author_avatar?: string | null;
  owner_id?: string | null;
  views?: number;
  saves?: number;
  shares?: number;
  meta?: Record<string, unknown>;
}

// ---- my likes / shares (one shared copy) ----
type Me = { liked: Set<string>; saved: Set<string>; shared: Map<string, string> };
let me: Me | null = null;
let meLoading: Promise<Me> | null = null;
const meListeners = new Set<() => void>();
export function loadFeedMe(force = false): Promise<Me> {
  if (me && !force) return Promise.resolve(me);
  if (!meLoading || force)
    meLoading = api<{ liked: string[]; saved?: string[]; shared: Array<{ message_id: string; status: string }> }>("/feed/me")
      .then((r) => (me = { liked: new Set(r.liked), saved: new Set(r.saved ?? []), shared: new Map(r.shared.map((x) => [x.message_id, x.status])) }))
      .catch(() => (me = me ?? { liked: new Set(), saved: new Set(), shared: new Map() }))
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

const poster = (src: string) => (src.startsWith("/api/media/") ? `${src}/poster?v=2` : undefined);
// ---- one video pool for the whole app (owner 2026-12-22 'TikTok kimi, fırlamamışdan açılsın') ----
// 4 <video> elements created once and reused by every Feed: current + next 2 + previous. They survive closing the
// feed (paused, detached, file kept), so the Lent's first clips can start loading on Explore — before the swipe —
// and an element iPhone unlocked for sound keeps it.
// owner 2026-12-22 '4-5 video qabaq açılsın': current + the next 5 + the previous one are kept loaded
const AHEAD = 5;
const POOL: HTMLVideoElement[] = [];
const unlockedEls = new WeakSet<HTMLVideoElement>();
let onShape: ((url: string, w: number, h: number) => void) | null = null;
function poolEls(): HTMLVideoElement[] {
  while (POOL.length < AHEAD + 2) {
    const v = document.createElement("video");
    v.className = "feed-video";
    v.muted = true;
    v.setAttribute("muted", "");
    v.playsInline = true;
    v.setAttribute("playsinline", "");
    v.setAttribute("webkit-playsinline", "");
    v.loop = true;
    v.preload = "auto";
    v.controls = false;
    v.setAttribute("disablepictureinpicture", "");
    v.addEventListener("loadedmetadata", () => v.dataset.src && onShape?.(v.dataset.src, v.videoWidth, v.videoHeight));
    POOL.push(v);
  }
  return POOL;
}
function loadInto(v: HTMLVideoElement, url: string) {
  v.pause();
  delete v.dataset.warm;
  v.dataset.src = url;
  v.poster = poster(url) ?? "";
  v.src = url;
}
/** Start loading the first clips of a list before the feed opens (Explore → Lent). */
export function preloadFeedClips(urls: string[]) {
  if (typeof document === "undefined") return;
  const els = poolEls();
  // the first clips one after another (the first matters most), each with a silent play → pause so iPhone buffers it
  urls.slice(0, 3).forEach((url, k) => {
    window.setTimeout(() => {
      if (els.some((v) => v.dataset.src === url)) return;
      const v = els.find((e) => !e.isConnected && (!e.dataset.src || !urls.includes(e.dataset.src)));
      if (!v) return;
      loadInto(v, url);
      void v
        .play()
        .then(() => {
          if (!v.isConnected) v.pause();
        })
        .catch(() => {});
    }, k * 900);
  });
}

/** Change speed WITHOUT losing the spot: iPhone Safari can jump a clip back to the start when its playbackRate
 *  changes — the position is kept and put back if it jumped (owner 2026-12-22 '2x başdan başlamasın'). */
function setRateKeep(v: HTMLVideoElement, rate: number) {
  const at = v.currentTime;
  v.playbackRate = rate;
  const fix = () => {
    if (at > 0.3 && v.currentTime + 0.25 < at) v.currentTime = at;
  };
  requestAnimationFrame(fix);
  window.setTimeout(fix, 120);
  window.setTimeout(fix, 300);
}

const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}K` : String(n));

export function Feed({
  posts,
  start,
  onClose,
  onUse,
  header,
  onNearEnd,
  onSwipeX,
  enter,
  resetKey,
}: {
  posts: FeedPost[];
  start: number;
  onClose: () => void;
  onUse: (prompt: string) => void;
  /** e.g. the Lent tabs, shown at the top centre */
  header?: ReactNode;
  /** horizontal swipe on the feed: return true when handled (Lent tabs); otherwise swipe right closes */
  onSwipeX?: (dir: "left" | "right") => boolean;
  /** slide in from a side (Lent tab change) */
  enter?: "left" | "right";
  /** a new list in the SAME feed (Lent tab): back to the first clip, pooled videos (and their sound) are kept */
  resetKey?: string;
  /** called when the viewer is 3 videos from the end (load more) */
  onNearEnd?: () => void;
}) {
  // the list can be swapped for a creator's videos (profile) or grow (load more)
  const [list, setList] = useState(posts);
  // new posts (load more / Lent tab) are taken in the same render — no frame with the old list
  const [prevPosts, setPrevPosts] = useState(posts);
  if (posts !== prevPosts) {
    setPrevPosts(posts);
    setList(posts);
  }
  const { t, user, toast } = useApp();
  const loggedIn = Boolean(user);
  const mine = useFeedMe(loggedIn);
  const scroller = useRef<HTMLDivElement>(null);
  const vids = useRef(new Map<number, HTMLVideoElement>());
  const bar = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(start);
  const activeRef = useRef(active);
  activeRef.current = active;
  const pausedRef = useRef(false);
  const soundRef = useRef(true);
  const quiet = useRef(false); // recording / listening to a voice comment
  const closing = useRef(false);
  const [sound, setSound] = useState(true); // the tap that opened the feed lets iPhone play with sound
  const [paused, setPaused] = useState(false);
  pausedRef.current = paused;
  soundRef.current = sound;
  // recording / playing a voice comment → the clip keeps running but goes silent; back to normal after
  useEffect(() => {
    const h = (e: Event) => {
      quiet.current = Boolean((e as CustomEvent).detail);
      const v = vids.current.get(activeRef.current);
      if (v) v.muted = quiet.current ? true : !soundRef.current;
    };
    window.addEventListener("flex:feed-rec", h);
    return () => window.removeEventListener("flex:feed-rec", h);
  }, []);
  const [burst, setBurst] = useState(0);
  type Counts = { likes: number; comments: number; saves: number; shares: number };
  const [counts, setCounts] = useState(() => new Map<string, Counts>());
  const countOf = (p: FeedPost): Counts => counts.get(p.message_id) ?? { likes: p.likes ?? 0, comments: p.comments ?? 0, saves: p.saves ?? 0, shares: p.shares ?? 0 };
  const [profile, setProfile] = useState<string | null>(null);
  const [cmFor, setCmFor] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null); // expanded prompt
  // landscape clips (shown whole over a blurred poster) — the blur layer exists only for these
  const [, setAspTick] = useState(0);
  const isWide = (p: FeedPost) => knownWide(p) ?? false;
  const learnWide = (url: string, w: number, h: number) => {
    if (!w || !h || wideCache.has(url)) return;
    wideCache.set(url, w > h * 1.05);
    setAspTick((x) => x + 1);
  };
  // SMOOTHNESS: a fixed pool of 3 <video> elements is reused for the current, next and previous clip
  // (moved between pages, never re-created). iPhone grants sound per element after a tap, so a reused,
  // once-unlocked element keeps sound while swiping — new elements per page made the sound drop in and out.
  const autoMuted = useRef(false); // iPhone refused sound (not the user) → the next tap turns it back on
  const tapTimer = useRef(0);
  // press and hold on the video = 2× speed while held (like TikTok); letting go = normal, the tap is swallowed
  const [fast, setFast] = useState(false);
  const hold = useRef<{ timer: number; x: number; y: number; on: boolean; swallow: boolean }>({ timer: 0, x: 0, y: 0, on: false, swallow: false });
  const holdStart = (x: number, y: number, target: EventTarget | null) => {
    if ((target as HTMLElement | null)?.closest?.(".feed-rail, .feed-info, button")) return;
    const h = hold.current;
    window.clearTimeout(h.timer);
    h.x = x;
    h.y = y;
    h.timer = window.setTimeout(() => {
      const v = vids.current.get(activeRef.current);
      if (!v || v.paused) return;
      h.on = true;
      setRateKeep(v, 2);
      setFast(true);
      haptic();
    }, 320);
  };
  const holdMove = (x: number, y: number) => {
    const h = hold.current;
    if (!h.on && Math.hypot(x - h.x, y - h.y) > 10) window.clearTimeout(h.timer); // a swipe, not a hold
  };
  const holdEnd = () => {
    const h = hold.current;
    window.clearTimeout(h.timer);
    if (!h.on) return;
    h.on = false;
    h.swallow = true; // the click that follows the release must not pause the video
    window.setTimeout(() => (h.swallow = false), 400);
    for (const v of vids.current.values()) if (v.playbackRate !== 1) setRateKeep(v, 1);
    setFast(false);
  };
  const swipe = useRef<{ x: number; y: number; t: number } | null>(null);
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
  const [shownKey, setShownKey] = useState(resetKey);
  if (shownKey !== resetKey) {
    setShownKey(resetKey);
    setActive(start);
    setPaused(false);
    setOpen(null);
  }
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = start * el.clientHeight;
  }, [start, resetKey]);

  // back gesture / Esc closes
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!(history.state as { feed?: number } | null)?.feed) history.pushState({ feed: 1 }, ""); // one entry even if the feed remounts (Lent tabs)
    const pop = () => closeRef.current();
    // computer: ↑/↓ (or j/k) = previous/next video, space = pause, Esc = close
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.("input, textarea")) return;
      const el = scroller.current;
      if (e.key === "Escape") history.back();
      else if (el && (e.key === "ArrowDown" || e.key === "j")) {
        e.preventDefault();
        el.scrollBy({ top: el.clientHeight, behavior: "smooth" });
      } else if (el && (e.key === "ArrowUp" || e.key === "k")) {
        e.preventDefault();
        el.scrollBy({ top: -el.clientHeight, behavior: "smooth" });
      } else if (e.key === " ") {
        e.preventDefault();
        setPaused((x) => !x);
      }
    };
    window.addEventListener("popstate", pop);
    window.addEventListener("keydown", key);
    document.documentElement.classList.add("feed-open");
    mediaAudio(true); // sound even with the silent switch on, like TikTok
    return () => {
      window.removeEventListener("popstate", pop);
      window.removeEventListener("keydown", key);
      document.documentElement.classList.remove("feed-open");
      mediaAudio(false);
    };
  }, []);
  const close = () => history.back();

  // which page is on screen
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const pos = el.scrollTop / Math.max(1, el.clientHeight);
    const i = Math.round(pos);
    // still between two clips (finger down / settling) → keep the current one; switching mid-swipe stuttered
    if (Math.abs(pos - i) > 0.12 || i < 0 || i >= list.length) return;
    if (i !== active) {
      if (onNearEnd && i >= list.length - 3) onNearEnd();
      setActive(i);
      setPaused(false);
      setOpen(null);
    }
  };

  // assign the pooled <video> elements to current, next 2, previous (runs after every render; cheap when nothing changes)
  onShape = learnWide;
  useLayoutEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const els = poolEls();
    const want = [active, ...Array.from({ length: AHEAD }, (_, k) => active + k + 1), active - 1].filter((i) => i >= 0 && i < list.length);
    const keep = new Map<number, HTMLVideoElement>();
    const used = new Set<HTMLVideoElement>();
    for (const i of want) {
      const v = els.find((e) => !used.has(e) && e.dataset.src === list[i].media_url);
      if (v) {
        keep.set(i, v);
        used.add(v);
      }
    }
    const free = els.filter((e) => !used.has(e));
    for (const i of want) {
      if (keep.has(i)) continue;
      const v = free.shift();
      if (!v) break;
      loadInto(v, list[i].media_url);
      keep.set(i, v);
      used.add(v);
    }
    for (const [i, v] of keep) {
      v.dataset.i = String(i);
      v.dataset.id = list[i].message_id;
      const holder = root.querySelector<HTMLElement>(`.feed-slot[data-i="${i}"]`);
      if (holder && v.parentElement !== holder) holder.appendChild(v);
    }
    for (const v of free) {
      v.pause();
      if (v.isConnected) v.remove();
    }
    vids.current = keep;
  });
  // closing the feed: stop and detach, keep the files (opening again is instant)
  useEffect(
    () => () => {
      closing.current = true;
      for (const v of POOL) {
        v.pause();
        v.playbackRate = 1;
        if (v.isConnected) v.remove();
      }
    },
    []
  );
  // inside a real tap: unlock sound on every pooled element once, and bring sound back if iPhone muted it
  // CALM BUTTONS (owner 2026-12-24 'ikonlara toxunanda videoya mane olmasın'): unlocking plays the OTHER pooled elements
  // with sound for an instant, and iPhone lets only one sound-playing video run — so the clip on screen stopped for a
  // moment (then the keep-playing watchdog restarted it). Buttons, panels and the prompt no longer unlock; only a tap
  // on the video itself does (that tap pauses/likes the clip anyway).
  const unlockSound = (e?: { target: EventTarget | null }) => {
    const cur = vids.current.get(active);
    const onControl = !!(e?.target as HTMLElement | null)?.closest?.(".feed-rail, .feed-info, .feed-cm-back, .feed-cm, button, a, input, textarea");
    if (!onControl) for (const v of POOL) {
      if (unlockedEls.has(v) || v === cur || !v.paused) continue;
      unlockedEls.add(v);
      const m = v.muted;
      v.muted = false;
      const pr = v.play();
      v.pause();
      v.muted = m;
      pr?.catch(() => {});
    }
    if (autoMuted.current && cur) {
      autoMuted.current = false;
      cur.muted = false;
      unlockedEls.add(cur);
      void cur.play().catch(() => {});
      setSound(true);
    }
  };

  // learn the shape of the next clips from their posters before they are on screen
  useEffect(() => {
    for (let i = Math.max(0, active - 2); i <= Math.min(list.length - 1, active + AHEAD + 1); i++) {
      const p = list[i];
      const src = poster(p.media_url);
      if (!src || knownWide(p) !== undefined) continue;
      const img = new Image();
      img.decoding = "async";
      img.onload = () => learnWide(p.media_url, img.naturalWidth, img.naturalHeight);
      img.src = src;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, list]);
  // play only the current video
  useEffect(() => {
    for (const [i, v] of vids.current) {
      if (i === active) continue;
      v.playbackRate = 1;
      v.pause();
      if (Math.abs(i - active) > 1) v.currentTime = 0;
    }
    const v = vids.current.get(active);
    if (!v) return;
    v.muted = quiet.current || !sound;
    if (paused) return void v.pause();
    // KEEP PLAYING (owner 2026-12-22 'hansı butona basanda video dayanmasın'): if anything else pauses the clip —
    // the share sheet, the keyboard, an iPhone audio interruption — it starts again by itself; only the user's tap
    // on the video (paused state) or closing the feed really stops it
    const keep = () => {
      window.setTimeout(() => {
        if (v.paused && !pausedRef.current && !closing.current && activeRef.current === active && document.visibilityState === "visible" && v.isConnected)
          void v.play().catch(() => {});
      }, 80);
    };
    v.addEventListener("pause", keep);
    const onVis = () => document.visibilityState === "visible" && keep();
    document.addEventListener("visibilitychange", onVis);
    v.play().catch(() => {
      // iPhone refused sound without a fresh tap → play silently, the speaker button turns sound on
      v.muted = true;
      autoMuted.current = true;
      setSound(false);
      void v.play().catch(() => {});
    });
    // MAX SPEED (owner 'toxunan kimi açılsın'): iPhone ignores preload on paused videos, so the next and previous
    // clips get a silent play → pause right away; that makes Safari buffer their start and the swipe opens instantly
    // the next 5 (then the previous one) are pulled in ONE AFTER ANOTHER — each starts when the one before has
    // enough buffered (or after 1.5 s), so the clip on screen never competes with five downloads at once
    let stop = false;
    let timer = 0;
    const order = [...Array.from({ length: AHEAD }, (_, k) => active + k + 1), active - 1];
    const warmNext = (k: number) => {
      if (stop || k >= order.length) return;
      const i = order[k];
      const n = vids.current.get(i);
      if (!n || n.dataset.warm === n.dataset.src || n.readyState >= 3) return warmNext(k + 1);
      n.dataset.warm = n.dataset.src;
      n.muted = true;
      let moved = false;
      const go = () => {
        if (moved) return;
        moved = true;
        n.removeEventListener("canplaythrough", go);
        window.clearTimeout(timer);
        timer = window.setTimeout(() => warmNext(k + 1), 120);
      };
      n.addEventListener("canplaythrough", go);
      timer = window.setTimeout(go, 1500);
      void n
        .play()
        .then(() => {
          if (activeRef.current !== i) {
            n.pause();
            n.currentTime = 0;
          }
        })
        .catch(() => {});
    };
    const warm = window.setTimeout(() => warmNext(0), 350);
    const offKeep = () => {
      v.removeEventListener("pause", keep);
      document.removeEventListener("visibilitychange", onVis);
    };
    return () => {
      stop = true;
      offKeep();
      window.clearTimeout(warm);
      window.clearTimeout(timer);
    };
  }, [active, sound, paused]);

  // thin progress line (rAF on the current video only)
  useEffect(() => {
    let raf = 0;
    // what counts for the Lent algorithm: ≥ 2 s watched = a view, ≥ 90 % = finished (once each per opening)
    const post = list[active];
    let ms = 0;
    let last = performance.now();
    let sentView = false;
    let sentDone = false;
    const report = (done: boolean) => {
      if (!post) return;
      void api(`/feed/view/${post.message_id}`, { method: "POST", body: { ms: Math.round(ms), done } }).catch(() => {});
    };
    const tick = () => {
      const v = vids.current.get(active);
      const now = performance.now();
      if (v && !v.paused) ms += now - last;
      last = now;
      if (!sentView && ms >= 2000) {
        sentView = true;
        report(false);
      }
      if (v && v.duration && !sentDone && v.currentTime / v.duration > 0.9 && ms > v.duration * 500) {
        sentDone = true;
        report(true);
      }
      if (v && bar.current && v.duration) bar.current.style.transform = `scaleX(${v.currentTime / v.duration})`;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, list]);
  const used = (p: FeedPost) => void api(`/feed/use/${p.message_id}`, { method: "POST" }).catch(() => {});
  const reportVideo = async (p: FeedPost) => {
    if (!loggedIn) return toast(t("feedLoginToComment"));
    if (!window.confirm(t("feedReportConfirm"))) return;
    await api(`/feed/report/${p.message_id}`, { method: "POST" }).catch(() => {});
    toast(t("feedReported"));
  };
  const openProfile = (ownerId: string) => setProfile(ownerId);

  const base = (id: string): Counts => {
    const p = list.find((x) => x.message_id === id);
    return { likes: p?.likes ?? 0, comments: p?.comments ?? 0, saves: p?.saves ?? 0, shares: p?.shares ?? 0 };
  };
  // 'Yadda saxla' (bookmark): lands in Explore → Mənimkilər → Yadda saxlananlar
  const save = async (id: string) => {
    if (!loggedIn) return toast(t("feedLoginToComment"));
    const was = me?.saved.has(id) ?? false;
    const on = !was;
    haptic();
    me?.saved[on ? "add" : "delete"](id);
    notifyMe();
    setCounts((m) => { const b = m.get(id) ?? base(id); return new Map(m).set(id, { ...b, saves: Math.max(0, b.saves + (on ? 1 : -1)) }); });
    if (on) toast(t("feedSavedToast"));
    try {
      const r = await api<{ saves: number }>(`/feed/save/${id}`, { method: "POST", body: { on } });
      if (typeof r?.saves === "number") setCounts((m) => new Map(m).set(id, { ...(m.get(id) ?? base(id)), saves: r.saves }));
    } catch {
      me?.saved[on ? "delete" : "add"](id);
      notifyMe();
    }
  };
  const like = useCallback(
    async (id: string, force?: boolean) => {
      if (!loggedIn) return toast(t("feedLoginToComment"));
      const was = me?.liked.has(id) ?? false;
      const on = force ?? !was;
      if (on === was) return;
      haptic();
      me?.liked[on ? "add" : "delete"](id);
      notifyMe();
      setCounts((m) => { const b = m.get(id) ?? base(id); return new Map(m).set(id, { ...b, likes: Math.max(0, b.likes + (on ? 1 : -1)) }); });
      try {
        const r = await api<{ likes: number }>(`/feed/like/${id}`, { method: "POST", body: { on } });
        if (typeof r?.likes === "number") setCounts((m) => new Map(m).set(id, { ...(m.get(id) ?? base(id)), likes: r.likes }));
      } catch {
        me?.liked[on ? "delete" : "add"](id);
        notifyMe();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loggedIn, t, toast, list]
  );

  const onTap = (p: FeedPost) => {
    if (hold.current.swallow) return;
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
    setCounts((m) => { const b = m.get(p.message_id) ?? base(p.message_id); return new Map(m).set(p.message_id, { ...b, shares: b.shares + 1 }); });
    void api(`/feed/shared/${p.message_id}`, { method: "POST" }).catch(() => {});
    const nav = navigator as Navigator & { share?: (d: object) => Promise<void> };
    if (nav.share) return void nav.share({ title: "Flex", text: p.prompt.slice(0, 120), url }).catch(() => {});
    copyText(url);
    toast(t("feedLinkCopied"));
  };

  return createPortal(
    <div
      className={`feed-root${idle ? " idle" : ""}`}
      role="dialog"
      aria-modal="true"
      onMouseMove={(e) => !(e.target as HTMLElement).closest(".feed-cm-back") && wake()}
      onClickCapture={unlockSound}
      onTouchStart={(e) => {
        // touching inside the comments/profile panel must not bring back ✕/sound/flag behind it (screen 'jumped')
        if (!(e.target as HTMLElement).closest(".feed-cm-back")) wake();
        const tch = e.touches[0];
        swipe.current = tch && !(e.target as HTMLElement).closest(".feed-cm-back") ? { x: tch.clientX, y: tch.clientY, t: performance.now() } : null;
      }}
      onTouchEnd={(e) => {
        // swipe right = back to where you came from (the chat), like the rest of the app
        const s0 = swipe.current;
        swipe.current = null;
        const tch = e.changedTouches[0];
        if (autoMuted.current) unlockSound(e);
        if (!s0 || !tch) return;
        const dx = tch.clientX - s0.x;
        const dy = tch.clientY - s0.y;
        if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.6 && performance.now() - s0.t < 700) {
          const dir = dx > 0 ? "right" : "left";
          if (onSwipeX?.(dir)) return;
          if (dir === "right") close();
        }
      }}
    >
      <div key={resetKey} className={`feed-scroll${enter ? ` enter-${enter}` : ""}`} ref={scroller} onScroll={onScroll}>
        {list.map((p, i) => {
          const dist = Math.abs(i - active);
          // only ±2 pages carry content — hundreds of clips in the Lent stay as light as five
          if (dist > 2) return <section key={p.message_id} className="feed-page" />;
          const near = dist <= 2;
          const c = countOf(p);
          const liked = mine?.liked.has(p.message_id) ?? false;
          return (
            <section key={p.message_id} className={`feed-page${isWide(p) ? " wide" : ""}`}
              onClick={() => onTap(p)}
              onTouchStart={(e) => e.touches.length === 1 && holdStart(e.touches[0].clientX, e.touches[0].clientY, e.target)}
              onTouchMove={(e) => e.touches[0] && holdMove(e.touches[0].clientX, e.touches[0].clientY)}
              onTouchEnd={holdEnd}
              onTouchCancel={holdEnd}
              onMouseDown={(e) => e.button === 0 && holdStart(e.clientX, e.clientY, e.target)}
              onMouseMove={(e) => e.buttons && holdMove(e.clientX, e.clientY)}
              onMouseUp={holdEnd}
              onMouseLeave={holdEnd}
              onContextMenu={(e) => e.preventDefault()}
            >
              {isWide(p) && poster(p.media_url) && <img className="feed-bg" src={poster(p.media_url)} alt="" aria-hidden="true" />}
              {/* the cover sits under the pooled video, so a slot without a video yet is never a black page */}
              {poster(p.media_url) && <img className="feed-video" src={poster(p.media_url)} alt="" decoding="async" />}
              {near && <div className="feed-slot" data-i={i} />}
              {i === active && paused && (
                <span className="feed-paused">
                  <IconPlay size={46} />
                </span>
              )}
              {i === active && burst > 0 && <span key={burst} className="feed-burst"><IconHeart size={96} /></span>}

              <div className="feed-rail" onClick={(e) => e.stopPropagation()}>
                <button type="button" className="feed-act ava" aria-label={p.author ?? "Flex"} onClick={() => p.owner_id && openProfile(p.owner_id)}>
                  <Avatar name={p.author ?? null} src={p.author_avatar} size={46} />
                </button>
                <button type="button" className={`feed-act${liked ? " on" : ""}`} aria-label={t("feedLike")} onClick={() => void like(p.message_id)}>
                  <IconHeart size={34} />
                  <span>{fmt(c.likes)}</span>
                </button>
                <button type="button" className="feed-act" aria-label={t("feedComments")} onClick={() => setCmFor(p.message_id)}>
                  <IconChat size={32} />
                  <span>{fmt(c.comments)}</span>
                </button>
                <button type="button" className={`feed-act save${mine?.saved.has(p.message_id) ? " on" : ""}`} aria-label={t("feedSave")} onClick={() => void save(p.message_id)}>
                  <IconBookmark size={31} />
                  <span>{fmt(c.saves)}</span>
                </button>
                <button type="button" className="feed-act" aria-label={t("feedShare")} onClick={() => void share(p)}>
                  <IconShare size={31} />
                  <span>{c.shares ? fmt(c.shares) : t("feedShare")}</span>
                </button>
                {/* like TikTok's spinning sound disc: tap = make this video yourself */}
                <button
                  type="button"
                  className={`feed-disc${i === active && !paused ? " spin" : ""}`}
                  aria-label={t("exUse")}
                  onClick={() => {
                    used(p);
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
                  <strong onClick={() => p.owner_id && openProfile(p.owner_id)}>{p.author ?? "Flex"}</strong>
                  <button
                    type="button"
                    className="feed-use-hint"
                    onClick={() => {
                      used(p);
                      onUse(p.prompt);
                      close();
                    }}
                  >
                    <IconSparkle size={12} /> {t("exUse")}
                  </button>
                </div>
                {typeof (p.meta?.remix_of as { author?: string } | undefined)?.author === "string" && (
                  <p className="feed-inspired">
                    <IconSparkle size={11} /> {t("feedInspired").replace("{n}", String((p.meta!.remix_of as { author: string }).author))}
                  </p>
                )}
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
      {fast && (
        <div className="feed-fast" aria-live="polite">
          2× <IconPlay size={12} /><IconPlay size={12} />
        </div>
      )}
      <div className="feed-progress">
        <div ref={bar} />
      </div>
      <button type="button" className="feed-top x" aria-label={t("feedClose")} onClick={close}>
        <IconX size={22} />
      </button>
      {header && <div className="feed-head">{header}</div>}
      {list[active] && (
        <button type="button" className="feed-top more" aria-label={t("feedReportVideo")} onClick={() => void reportVideo(list[active])}>
          <IconFlag size={18} />
        </button>
      )}
      <button type="button" className="feed-top snd" aria-label={t("feedSoundOn")} onClick={() => setSound((s) => !s)}>
        {sound ? <IconVolume size={21} /> : <IconVolumeOff size={21} />}
      </button>
      {profile && (
        <Profile
          ownerId={profile}
          onClose={() => setProfile(null)}
          onPick={(items, idx) => {
            setProfile(null);
            setList(items);
            setActive(idx);
            setPaused(false);
            requestAnimationFrame(() => {
              const el = scroller.current;
              if (el) el.scrollTop = idx * el.clientHeight;
            });
          }}
        />
      )}
      {cmFor && (
        <Comments
          messageId={cmFor}
          onClose={() => setCmFor(null)}
          onCount={(d) => setCounts((m) => { const b = m.get(cmFor) ?? base(cmFor); return new Map(m).set(cmFor, { ...b, comments: Math.max(0, b.comments + d) }); })}
        />
      )}
    </div>,
    document.body
  );
}

/** A creator's page (tap their photo): their Lent videos + total likes, like TikTok's profile grid. */
function Profile({ ownerId, onClose, onPick }: { ownerId: string; onClose: () => void; onPick: (items: FeedPost[], idx: number) => void }) {
  const { t } = useApp();
  const [data, setData] = useState<{ name: string; avatar: string | null; likes: number; items: FeedPost[] } | null>(null);
  useEffect(() => {
    api<{ name: string; avatar: string | null; likes: number; items: FeedPost[] }>(`/feed/user/${ownerId}`)
      .then(setData)
      .catch(() => onClose());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerId]);
  return (
    <div className="feed-cm-back" onClick={onClose}>
      <div className="feed-cm feed-prof" onClick={(e) => e.stopPropagation()}>
        <header>
          <span />
          <button type="button" className="icon-btn" aria-label={t("feedClose")} onClick={onClose}>
            <IconX size={18} />
          </button>
        </header>
        {!data ? (
          <p className="faint" style={{ padding: 16 }}>…</p>
        ) : (
          <>
            <div className="feed-prof-head">
              <Avatar name={data.name} src={data.avatar} size={84} />
              <strong>{data.name}</strong>
              <div className="feed-prof-stats">
                <span>
                  <b>{fmt(data.items.length)}</b> {t("profileVideos")}
                </span>
                <span>
                  <b>{fmt(data.likes)}</b> {t("profileLikes")}
                </span>
              </div>
            </div>
            <div className="feed-prof-grid">
              {data.items.map((p, i) => (
                <button key={p.message_id} type="button" onClick={() => onPick(data.items, i)}>
                  {poster(p.media_url) ? <img src={poster(p.media_url)} alt="" loading="lazy" decoding="async" /> : <span />}
                  <em>
                    <IconPlay size={11} /> {fmt(p.views ?? 0)}
                  </em>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

type Cm = { id: string; text: string; at: string; name: string; avatar?: string | null; userId: string | null; edited?: boolean; tr?: string | null; audio?: string | null; secs?: number | null };

// ---- voice comments: one shared player, one recorder ----
let cmPlayer: HTMLAudioElement | null = null;
let cmPlaying: string | null = null;
const playListeners = new Set<() => void>();
function toggleVoice(id: string, url: string) {
  if (!cmPlayer) {
    cmPlayer = new Audio();
    cmPlayer.addEventListener("ended", () => {
      cmPlaying = null;
      playListeners.forEach((l) => l());
      window.dispatchEvent(new CustomEvent("flex:feed-rec", { detail: false }));
    });
  }
  if (cmPlaying === id) {
    cmPlayer.pause();
    cmPlaying = null;
  } else {
    cmPlayer.src = url;
    void cmPlayer.play().catch(() => {});
    cmPlaying = id;
  }
  // the video keeps playing but goes quiet while you listen to a voice comment
  window.dispatchEvent(new CustomEvent("flex:feed-rec", { detail: cmPlaying !== null }));
  playListeners.forEach((l) => l());
}
function VoiceChip({ id, url, secs }: { id: string; url: string; secs: number }) {
  const [, bump] = useState(0);
  useEffect(() => {
    const l = () => bump((n) => n + 1);
    playListeners.add(l);
    return () => {
      playListeners.delete(l);
    };
  }, []);
  const on = cmPlaying === id;
  return (
    <button type="button" className={`feed-cm-voice${on ? " on" : ""}`} onMouseDown={(e) => e.preventDefault()} onClick={() => toggleVoice(id, url)}>
      {on ? <span className="feed-cm-pause" /> : <IconPlay size={14} />}
      <span className="feed-cm-wave" aria-hidden="true">{Array.from({ length: 14 }, (_, i) => <i key={i} style={{ height: `${30 + ((i * 37) % 60)}%` }} />)}</span>
      <span>{`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`}</span>
    </button>
  );
}
const blobToB64 = (b: Blob) =>
  new Promise<string>((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).split(",")[1] ?? "");
    fr.onerror = () => rej(fr.error);
    fr.readAsDataURL(b);
  });

function Comments({ messageId, onClose, onCount }: { messageId: string; onClose: () => void; onCount: (delta: number) => void }) {
  const { t, user, toast, lang } = useApp();
  const [items, setItems] = useState<Cm[] | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const boxRef = useRef<HTMLInputElement>(null);
  const [orig, setOrig] = useState<Set<string>>(() => new Set()); // comments shown in their original language
  // keyboard open → the panel is pinned to exactly the VISIBLE area (iOS pans the page up by about the keyboard
  // height, so 'innerHeight − height − offsetTop' read 0 and the input stayed under the keyboard)
  const [vbox, setVbox] = useState<{ top: number; h: number } | null>(null);
  const kb = vbox ? 1 : 0;
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let raf = 0;
    const apply = () => {
      raf = 0;
      const open = window.innerHeight - vv.height > 80;
      const top = Math.round(vv.offsetTop);
      const h = Math.round(vv.height);
      // same box → no re-render (repeated updates made the panel twitch while typing/editing)
      setVbox((cur) => (!open ? null : cur && Math.abs(cur.top - top) < 2 && Math.abs(cur.h - h) < 2 ? cur : { top, h }));
    };
    const sync = () => {
      if (!raf) raf = requestAnimationFrame(apply);
    };
    const later = () => window.setTimeout(sync, 320);
    vv.addEventListener("resize", sync);
    vv.addEventListener("scroll", sync);
    window.addEventListener("focusin", later);
    window.addEventListener("focusout", later);
    return () => {
      vv.removeEventListener("resize", sync);
      vv.removeEventListener("scroll", sync);
      window.removeEventListener("focusin", later);
      window.removeEventListener("focusout", later);
    };
  }, []);
  useEffect(() => {
    api<{ items: Cm[] }>(`/feed/comments/${messageId}?lang=${lang}`)
      .then((r) => {
        setItems(r.items);
        // other people's comments → translate into my language once (cached on the server)
        const need = r.items.filter((c) => c.tr == null && c.userId !== user?.id).map((c) => c.id);
        if (need.length)
          void api<{ items: Record<string, string> }>("/feed/comments-translate", { method: "POST", body: { lang, ids: need } })
            .then((tr) => setItems((cur) => (cur ?? []).map((c) => (tr.items[c.id] ? { ...c, tr: tr.items[c.id] } : c))))
            .catch(() => {});
      })
      .catch(() => setItems([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messageId, lang]);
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
  // ---- voice comment (owner 2026-12-22 'səsli rəy atmaq olsun'): tap mic → record (≤ 60 s) → ↑ sends, ✕ cancels
  const [rec, setRec] = useState<{ start: number } | null>(null);
  const [recSecs, setRecSecs] = useState(0);
  const recRef = useRef<{ mr: MediaRecorder; stream: MediaStream; chunks: Blob[]; send: boolean; timer: number } | null>(null);
  const stopTracks = () => recRef.current?.stream.getTracks().forEach((tr) => tr.stop());
  const [arming, setArming] = useState(false);
  const startRec = async () => {
    if (rec || busy || arming) return;
    const sess0 = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
    // ROOT CAUSE (owner 2026-12-22 'mikrofona basıram effektsizdi'): the Feed sets Safari's audio session to
    // 'playback' (sound with the silent switch on) — in that mode iPhone does not give the microphone.
    // Switch to play-and-record BEFORE asking for the mic.
    if (sess0) sess0.type = "play-and-record";
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      if (sess0) sess0.type = "playback";
      return toast(t("feedMicUnsupported"));
    }
    setArming(true);
    haptic();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      setArming(false);
      const type = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg"].find((x) => MediaRecorder.isTypeSupported?.(x)) ?? "";
      const mr = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 48000 } : undefined);
      const st = { mr, stream, chunks: [] as Blob[], send: false, timer: 0 };
      const sess = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
      if (sess) sess.type = "play-and-record";
      recRef.current = st;
      window.dispatchEvent(new CustomEvent("flex:feed-rec", { detail: true })); // the video goes quiet while you speak
      mr.ondataavailable = (e) => e.data.size && st.chunks.push(e.data);
      mr.onstop = async () => {
        window.clearInterval(st.timer);
        stopTracks();
        window.dispatchEvent(new CustomEvent("flex:feed-rec", { detail: false }));
        const sess2 = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
        if (sess2) sess2.type = "playback";
        const started = rec?.start ?? Date.now();
        const secs = Math.max(1, Math.min(60, Math.round((Date.now() - (startedAt.current || started)) / 1000)));
        setRec(null);
        recRef.current = null;
        if (!st.send || !st.chunks.length) return;
        const blob = new Blob(st.chunks, { type: mr.mimeType || type || "audio/mp4" });
        setBusy(true);
        try {
          const audio = await blobToB64(blob);
          const r = await api<{ item: Cm }>(`/feed/comments/${messageId}`, { method: "POST", body: { text: "", audio, mime: blob.type, secs } });
          setItems((x) => [r.item, ...(x ?? [])]);
          onCount(1);
        } catch (e) {
          toast((e as Error).message);
        } finally {
          setBusy(false);
        }
      };
      startedAt.current = Date.now();
      mr.start(250);
      setRec({ start: startedAt.current });
      setRecSecs(0);
      st.timer = window.setInterval(() => {
        const s0 = Math.floor((Date.now() - startedAt.current) / 1000);
        setRecSecs(s0);
        if (s0 >= 60) finishRec(true); // 1 minute max
      }, 250);
    } catch (e) {
      setArming(false);
      stopTracks();
      if (sess0) sess0.type = "playback";
      const name = (e as { name?: string })?.name ?? "";
      toast(name === "NotAllowedError" || name === "SecurityError" ? t("feedMicDenied") : `${t("feedMicUnsupported")}${name ? ` (${name})` : ""}`);
    }
  };
  const startedAt = useRef(0);
  const finishRec = (send: boolean) => {
    const st = recRef.current;
    if (!st) return;
    st.send = send;
    if (st.mr.state !== "inactive") st.mr.stop();
  };
  useEffect(() => () => finishRec(false), []); // eslint-disable-line react-hooks/exhaustive-deps

  const saveEdit = async () => {
    if (!editing) return;
    const v = editing.text.trim();
    if (!v) return;
    try {
      await api(`/feed/comments/${editing.id}`, { method: "PATCH", body: { text: v } });
      setItems((x) => (x ?? []).map((c) => (c.id === editing.id ? { ...c, text: v, tr: null, edited: true } : c)));
      setEditing(null);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const remove = async (c: Cm) => {
    if (!window.confirm(t("feedDeleteConfirm"))) return;
    await api(`/feed/comments/${c.id}`, { method: "DELETE" }).catch(() => {});
    setItems((x) => (x ?? []).filter((y) => y.id !== c.id));
    onCount(-1);
  };
  const report = async (c: Cm) => {
    await api(`/feed/comments/${c.id}/report`, { method: "POST" }).catch(() => {});
    toast(t("feedReported"));
  };
  return (
    <div className={`feed-cm-back${vbox ? " kb" : ""}`} style={vbox ? { top: vbox.top, height: vbox.h } : undefined} onClick={onClose}>
      <div className={`feed-cm${kb ? " kb" : ""}`} onClick={(e) => e.stopPropagation()}>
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
            items.map((c) => {
              const mine = Boolean(user && c.userId === user.id);
              const translated = !mine && c.tr && c.tr.trim() !== c.text.trim();
              const showOrig = orig.has(c.id);
              return (
                <div key={c.id} className="feed-cm-item">
                  <Avatar name={c.name} src={c.avatar} size={32} />
                  <div>
                    <b>{c.name}</b>
                    {c.audio && <VoiceChip id={c.id} url={c.audio} secs={c.secs ?? 1} />}
                    {(c.text || !c.audio) && <p className={`${editing?.id === c.id ? "feed-cm-editing" : ""}${c.audio ? " feed-cm-transcript" : ""}`}>{translated && !showOrig ? c.tr : c.text}</p>}
                    <span className="feed-cm-meta">
                      {c.edited && <em>{t("feedEdited")}</em>}
                      {translated && (
                        <button
                          type="button"
                          onClick={() =>
                            setOrig((o) => {
                              const n = new Set(o);
                              if (n.has(c.id)) n.delete(c.id);
                              else n.add(c.id);
                              return n;
                            })
                          }
                        >
                          {showOrig ? t("feedShowTranslation") : t("feedShowOriginal")}
                        </button>
                      )}
                    </span>
                  </div>
                  <div className="feed-cm-acts">
                    {mine && editing?.id !== c.id && (
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={t("feedEdit")}
                        onMouseDown={(e) => e.preventDefault() /* keep the keyboard if it is already up */}
                        onClick={() => {
                          setEditing({ id: c.id, text: c.text });
                          requestAnimationFrame(() => boxRef.current?.focus({ preventScroll: true }));
                        }}
                      >
                        <IconPencil size={15} />
                      </button>
                    )}
                    {user && (mine || user.isAdmin) ? (
                      <button type="button" className="icon-btn" aria-label={t("feedDelete")} onClick={() => void remove(c)}>
                        <IconTrash size={15} />
                      </button>
                    ) : user ? (
                      <button type="button" className="icon-btn" aria-label={t("feedReport")} onClick={() => void report(c)}>
                        <IconFlag size={15} />
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })
          )}
        </div>
        {user ? (
          <form
            className="feed-cm-box"
            onSubmit={(e) => {
              // never a real form submit — iPhone closes the keyboard on that (owner: after sending the screen must
              // stay as it was while typing, keyboard up)
              e.preventDefault();
              boxRef.current?.focus({ preventScroll: true });
              void (editing ? saveEdit() : send());
            }}
          >
            {editing && (
              <div className="feed-cm-editbar">
                <IconPencil size={13} /> <span>{t("feedEdit")}</span>
                <button type="button" aria-label={t("cancel")} onMouseDown={(e) => e.preventDefault()} onClick={() => setEditing(null)}>
                  <IconX size={14} />
                </button>
              </div>
            )}
            {rec ? (
              // recording bar: red dot + timer; ✕ = throw away, ↑ = send
              <div className="feed-cm-rec">
                <button type="button" className="feed-cm-rec-x" aria-label={t("cancel")} onClick={() => finishRec(false)}>
                  <IconX size={16} />
                </button>
                <span className="feed-cm-rec-dot" />
                <span className="feed-cm-rec-time">{`0:${String(recSecs).padStart(2, "0")}`}</span>
                <span className="feed-cm-rec-hint">{t("feedRecording")}</span>
              </div>
            ) : (
              <input
                ref={boxRef}
                value={editing ? editing.text : text}
                maxLength={500}
                placeholder={t("feedCommentPh")}
                onChange={(e) => (editing ? setEditing({ ...editing, text: e.target.value }) : setText(e.target.value))}
                enterKeyHint={editing ? "done" : "send"}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                  e.preventDefault(); // send without submitting the form → the keyboard stays open
                  void (editing ? saveEdit() : send());
                }}
              />
            )}
            {!rec && !editing && !text.trim() ? (
              // empty box → mic (voice comment), like WhatsApp
              <button type="button" className={`send-btn mic${arming ? " arming" : ""}`} aria-label={t("feedVoice")} disabled={busy}
                onMouseDown={(e) => e.preventDefault()}
                onTouchEnd={(e) => {
                  // start straight from the touch (a click can be lost inside the pull-down panel on iPhone)
                  e.preventDefault();
                  void startRec();
                }}
                onClick={() => void startRec()}>
                <IconMic size={18} />
              </button>
            ) : (
              <button
                type="button"
                className="send-btn"
                onMouseDown={(e) => e.preventDefault()}
                onTouchEnd={(e) => {
                  // tap the arrow: keep focus in the box (keyboard stays) and send
                  e.preventDefault();
                  if (rec) return finishRec(true);
                  boxRef.current?.focus({ preventScroll: true });
                  void (editing ? saveEdit() : send());
                }}
                onClick={() => (rec ? finishRec(true) : void (editing ? saveEdit() : send()))}
                disabled={!rec && (!(editing ? editing.text : text).trim() || busy)}
                aria-label={t("feedCommentPh")}
              >
                <IconArrowUp size={18} />
              </button>
            )}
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
      if (r.status === "rejected") {
        me?.shared.delete(messageId);
        notifyMe();
        return toast(t("shareFeedRejected"));
      }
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
      <IconShare size={14} /> {status === "live" ? t("shareFeedLive") : status === "rejected" || status === "hidden" ? t("shareFeedRejectedShort") : status ? t("shareFeedPending") : t("shareFeed")}
    </button>
  );
}
