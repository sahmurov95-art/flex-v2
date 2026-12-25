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

type Box = { x: number; y: number; h: number };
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
    for (const [name, sel] of WATCH) {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      (series[name] ??= []).push({ x: Math.round(r.left), y: Math.round(r.top), h: Math.round(r.height) });
    }
    if (now - t0 < 1100) requestAnimationFrame(step);
    else finish();
  };
  const finish = () => {
    const moves: Record<string, number> = {};
    let maxShift = 0;
    for (const [name, list] of Object.entries(series)) {
      if (list.length < 3) continue;
      const end = list[list.length - 1];
      // how far it was from where it finally settled (ignoring its very first frame: a new screen may appear anywhere)
      let worst = 0;
      for (const b of list.slice(1)) worst = Math.max(worst, Math.abs(b.x - end.x), Math.abs(b.y - end.y));
      if (worst > 2) {
        moves[name] = worst;
        maxShift = Math.max(maxShift, worst);
      }
    }
    const vpChange = vp.length ? Math.max(...vp) - Math.min(...vp) : 0;
    const bad = maxShift > 4 || maxFrame > 120 || vpChange > 8;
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
