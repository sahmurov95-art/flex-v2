/**
 * Real-device smoothness reports (owner 2026-12-25 'Flex öz-özünü düzəltsin — titrəməni özü tapsın').
 * After every screen change it watches the screen for ~1 s on the user's own phone: did any main part of the page
 * move and settle (a shake), did a frame take too long (a freeze), did the visible height change (Safari's toolbar)?
 * Works in Safari too (it doesn't support the Layout Instability API, so positions are read each frame).
 * Only BAD changes are sent — at most 15 per page load — to POST /api/perf; Admin → Sürət groups them.
 * Cost: a few getBoundingClientRect per frame for 1 s after a screen change, nothing on a resting screen.
 */
import { session } from "./lib-api";
import { swipedRecently } from "./lib-swipe";

const WATCH = [
  ["topbar", "header.topbar"],
  ["main", "main.main"],
  ["settings", ".settings"],
  ["section", ".settings-detail"],
  ["title", "main.main h1, main.main h2, .settings h1, .settings h2"],
  ["composer", ".composer-wrap"],
  ["sidebar", ".sidebar"],
] as const;

type Box = { x: number; y: number; h: number; t: number; el: Element };
let sent = 0;
let watching = 0;

function routeOf(h: string) {
  // ids out (chats, games, shares) so the same screen groups together
  return (h.replace(/^#/, "") || "/").replace(/\/[0-9a-f-]{8,}/gi, "/:id").replace(/\/s\/[^/]+/, "/s/:id").slice(0, 60) || "/";
}

function watch(from: string, to: string) {
  const run = ++watching;
  const t0 = performance.now();
  const swipe = swipedRecently();
  const series: Record<string, Box[]> = {};
  // planned motion = the menu sliding (html.sb-moving) or a finger swipe: reported, but not counted as a shake
  let planned = swipe;
  const vp: number[] = [];
  let last = t0;
  let maxFrame = 0;
  let frames = 0;
  let slow = 0;
  const step = () => {
    if (run !== watching) return; // a newer screen change took over
    const now = performance.now();
    const gap = now - last;
    last = now;
    if (frames) {
      maxFrame = Math.max(maxFrame, gap);
      if (gap > 50) slow++;
    }
    frames++;
    vp.push(Math.round(window.visualViewport?.height ?? window.innerHeight));
    if (document.documentElement.classList.contains("sb-moving")) planned = true;
    for (const [name, sel] of WATCH) {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      const list = (series[name] ??= []);
      // a different element (old screen kept by the route transition → new screen) is not a move: start over
      if (list.length && list[list.length - 1].el !== el) list.length = 0;
      list.push({ x: Math.round(r.left), y: Math.round(r.top), h: Math.round(r.height), t: Math.round(now - t0), el });
    }
    if (now - t0 < 1100) requestAnimationFrame(step);
    else finish();
  };
  const finish = () => {
    const moves: Record<string, number> = {};
    const axis: Record<string, string> = {};
    let maxShift = 0;
    let worstName = "";
    for (const [name, list] of Object.entries(series)) {
      if (list.length < 3) continue;
      const end = list[list.length - 1];
      // how far it was from where it finally settled (ignoring its very first frame: a new screen may appear anywhere)
      let wx = 0;
      let wy = 0;
      for (const b of list.slice(1)) {
        wx = Math.max(wx, Math.abs(b.x - end.x));
        wy = Math.max(wy, Math.abs(b.y - end.y));
      }
      const worst = Math.max(wx, wy);
      if (worst > 2) {
        moves[name] = worst;
        axis[name] = wx >= wy ? "x" : "y";
        if (worst > maxShift) worstName = name;
        maxShift = Math.max(maxShift, worst);
      }
    }
    // first frames of the part that moved most (offset from its resting place), so the cause can be read
    const trace = worstName
      ? (() => {
          const l = series[worstName];
          const end = l[l.length - 1];
          return l.slice(0, 24).map((b) => `${b.t}:${axis[worstName] === "x" ? b.x - end.x : b.y - end.y}`).join(" ");
        })()
      : "";
    const vpChange = vp.length ? Math.max(...vp) - Math.min(...vp) : 0;
    const shake = maxShift > 4 && !planned;
    const bad = shake || maxFrame > 120 || vpChange > 8;
    if (!bad || sent >= 15 || document.visibilityState !== "visible") return;
    sent++;
    const standalone = matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
    const body = {
      route: routeOf(to),
      from: routeOf(from),
      swipe,
      standalone,
      w: window.innerWidth,
      h: window.innerHeight,
      maxShift,
      maxFrame: Math.round(maxFrame),
      slow,
      frames,
      vpChange,
      moves,
      axis,
      trace,
      planned,
      v: 2,
    };
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (session.token) headers.Authorization = `Bearer ${session.token}`;
      void fetch("/api/perf", { method: "POST", headers, keepalive: true, body: JSON.stringify(body) }).catch(() => {});
    } catch {
      /* ignore */
    }
  };
  requestAnimationFrame(step);
}

export function installSmoothReporting() {
  let prev = location.hash;
  window.addEventListener("hashchange", () => {
    const from = prev;
    prev = location.hash;
    // wait a moment: idle callbacks keep the first frames for the app itself
    watch(from, location.hash);
  });
}
