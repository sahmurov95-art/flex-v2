import { isCompact } from "./lib-device";
import { useEffect, useRef } from "react";

/**
 * Mobile edge-free swipe navigation, finger-following like native apps:
 *  - swipe right → back (settings, projects, admin …); in a chat it opens the sidebar
 *  - swipe left  → forward to the screen you just left; closes the sidebar when it is open
 * Vertical scrolling and horizontally-scrollable content (code, tables, chips) are left alone.
 */
/**
 * Page swipes move the screen but NOT its top bar (owner 2026-12-23 'səhifəni dəyişəndə butonlar yanıb sönür'):
 * the top bar lives inside main.main, so it used to slide away and come back with the new screen — the menu button
 * at the same spot on both screens 'blinked'. iOS / Claude keep the bar still and move only the content, so the
 * bar gets the exact inverse transform with the same timing (it stays pinned, pixel for pixel).
 */
function pinBar(page: HTMLElement, px: number | null, transition?: string) {
  const bar = page.matches("main.main") ? page.querySelector<HTMLElement>(":scope > header.topbar") : null;
  if (!bar) return;
  if (transition !== undefined) bar.style.transition = transition;
  bar.style.transform = px ? `translateX(${-px}px)` : "";
}
function slide(page: HTMLElement, px: number | null, transition?: string) {
  if (transition !== undefined) page.style.transition = transition;
  page.style.transform = px ? `translateX(${px}px)` : "";
  pinBar(page, px, transition);
}

/** When a finger swipe last changed the screen (it animates the new screen itself). */
let lastSwipeNav = 0;
export const swipedRecently = () => Date.now() - lastSwipeNav < 900;

/**
 * Tap navigation glides too (owner 2026-12-24 'səhifə keçidlərini yumşalt, axıcı olsun'): a screen opened by a
 * tap used to appear in one frame. Now it slides in from 8 % of the width with the same calm curve the swipe
 * uses — from the right when going deeper (forward), from the left when going back. Transform only (no fade —
 * the owner disliked flashing), top bar pinned, painted twice before it moves so no first frame is dropped.
 */
export function enterPage(dir: "forward" | "back") {
  const next = document.querySelector<HTMLElement>(".settings-detail") ?? document.querySelector<HTMLElement>("main.main");
  if (!next) return;
  const w = next.getBoundingClientRect().width || innerWidth;
  const from = (dir === "forward" ? 1 : -1) * w * 0.08;
  next.style.willChange = "transform";
  next.style.animation = "none"; // .settings-detail's (empty) entry keyframes would override the inline transform
  slide(next, from, "none");
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      slide(next, null, "transform 0.32s cubic-bezier(0.25, 0.8, 0.3, 1)");
      window.setTimeout(() => {
        slide(next, null, "");
        next.style.willChange = "";
      }, 340);
    }),
  );
}

export function useSwipeNavigation(opts: {
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  /** Swipe right goes back instead of opening the sidebar (every screen except a chat). */
  canGoBack: boolean;
  onBack: () => void;
  /** Swipe left re-opens the screen you just came back from. */
  canGoForward?: boolean;
  onForward?: () => void;
}) {
  const state = useRef(opts);
  state.current = opts;

  useEffect(() => {
    const mobile = isCompact;
    const standalone = () => matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
    const IGNORE = ".feed-root, pre, .table-wrap, .md table, table, .admin-tabs, .segmented, .sc-row, .lp-features, .suggestions, .composer-bar .grow, .theme-cards, .snd-packs, input, textarea, select, .voice, .overlay, video, .sheet-backdrop, .cm-backdrop, canvas, .lib-viewer, .voice-doc-kinds, .bl-table, .tl-tabs, .ex-cards, .ex-tabs, .ex-tools, .ex-modes, .ex-seg-row, .cast-scroll, .vo-voices, .mu-scroll, .mu-seek, .gm-stage, iframe";

    let mode: "open" | "close" | "back" | "forward" | null = null;
    let armed = false;
    // Release curve whose start speed is 3× its average — duration is set to 3 × distance / finger speed,
    // so the screen leaves at exactly the finger's speed and only slows down (no jump forward at release).
    const SOFT = "cubic-bezier(0.2, 0.6, 0.35, 1)";
    let startX = 0;
    let startY = 0;
    let startT = 0;
    let dx = 0;
    let locked: "x" | "y" | null = null;
    let el: HTMLElement | null = null;
    let backdrop: HTMLElement | null = null;
    let main: HTMLElement | null = null; // pushed along with the menu, like the Claude / iOS apps
    let width = 300;
    // Velocity from the last ~80 ms of movement (not the whole gesture), so a quick flick always lands.
    let samples: Array<{ x: number; t: number }> = [];

    const reset = () => {
      mode = null;
      armed = false;
      locked = null;
      dx = 0;
      samples = [];
    };
    const pageEl = () => document.querySelector<HTMLElement>(".settings-detail") ?? document.querySelector<HTMLElement>("main.main");

    const onStart = (e: TouchEvent) => {
      reset();
      if (!mobile() || e.touches.length !== 1) return;
      if ((e.target as HTMLElement).closest(IGNORE)) return;
      // In a Safari tab the very left/right edge belongs to Safari's own back/forward swipe (it shows the
      // previous page underneath). Fighting it leaves half-drawn screens, so let Safari have the edges there.
      // In the home-screen app there is no such gesture, so the whole width is ours.
      const x0 = e.touches[0].clientX;
      if (!standalone() && (x0 < 24 || x0 > window.innerWidth - 24)) return;
      armed = true;
      backdrop = document.querySelector<HTMLElement>(".backdrop");
      main = document.querySelector<HTMLElement>("main.main");
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      startT = performance.now();
    };

    /** The direction decides the gesture: right = back (or open the menu in a chat), left = forward / close menu. */
    const pickMode = (dir: number) => {
      const s = state.current;
      if (s.sidebarOpen) mode = dir < 0 ? "close" : null;
      else if (dir > 0) mode = s.canGoBack ? "back" : "open";
      else mode = s.canGoForward ? "forward" : null;
      el = mode === "open" || mode === "close" ? document.querySelector<HTMLElement>(".sidebar") : mode ? pageEl() : null;
      if (!el) mode = null;
      width = el?.offsetWidth || 300;
    };

    const onMove = (e: TouchEvent) => {
      if (!armed) return;
      if (e.touches.length > 1) return reset();
      const x = e.touches[0].clientX - startX;
      const y = e.touches[0].clientY - startY;
      if (!locked) {
        if (Math.abs(x) < 10 && Math.abs(y) < 10) return;
        locked = Math.abs(x) > Math.abs(y) * 1.3 ? "x" : "y";
        if (locked === "y") return reset();
        pickMode(x);
        if (!mode || !el) return reset();
        el.style.transition = "none";
        pinBar(el, null, "none");
        el.style.willChange = "transform";
        // no glass blur while anything moves (iPhone re-blurs every frame → judder)
        document.documentElement.classList.add("sb-moving");
        if (mode === "open" || mode === "close") {
          // Same as a tap: no glass blur while the chat moves, or iPhone Safari re-blurs every frame and stutters.
          document.documentElement.classList.add("sb-moving");
          if (backdrop) {
            backdrop.style.transition = "none";
            backdrop.style.display = "block";
          }
          if (main) main.style.transition = "none";
        }
      }
      if (!mode || !el) return;
      e.preventDefault(); // we own this gesture now
      dx = x;
      const now = performance.now();
      samples.push({ x, t: now });
      while (samples.length > 2 && now - samples[0].t > 80) samples.shift();

      if (mode === "open" || mode === "close") {
        // 1:1 with the finger; a soft rubber band past the ends instead of a hard stop.
        const raw = mode === "open" ? dx / width : 1 + dx / width;
        const p = raw > 1 ? 1 + (raw - 1) * 0.12 : Math.max(0, raw);
        el.style.transform = `translateX(${(Math.min(p, 1) - 1) * 100}%)`;
        if (main) main.style.transform = `translateX(${p * width}px)`;
        if (backdrop) backdrop.style.opacity = String(Math.min(1, p));
      } else if (mode === "back") {
        // No fading (owner 2026-12-22 'ekran sönüb yanır'): the screen only moves, it never dims.
        slide(el, Math.max(0, dx));
      } else {
        slide(el, Math.min(0, dx));
      }
    };

    const onEnd = () => {
      if (!mode || !el || locked !== "x") return reset();
      const first = samples[0];
      const last = samples[samples.length - 1];
      const v = first && last && last.t > first.t ? (last.x - first.x) / (last.t - first.t) : dx / Math.max(1, performance.now() - startT); // px per ms
      const s = state.current;
      const target = el;
      const bd = backdrop;
      const m = mode;

      // Re-enable the CSS transition, animate to the resting position, then hand control back to CSS.
      target.style.transition = "";
      if (bd) bd.style.transition = "opacity 0.25s";
      let finalOpen: boolean | null = null;
      if (m === "open") finalOpen = v < -0.3 ? false : dx > width * 0.4 || v > 0.3;
      if (m === "close") finalOpen = v > 0.3 ? true : !(-dx > width * 0.4 || v < -0.3);
      const pushed = main;

      requestAnimationFrame(() => {
        if (finalOpen !== null) {
          // the menu finishes at the finger's speed with one soft decelerating curve (no fixed-time jump)
          const cur = m === "open" ? Math.max(0, dx) : width + Math.min(0, dx);
          const rest = Math.abs((finalOpen ? width : 0) - cur);
          const ms = Math.round(Math.min(380, Math.max(200, (3 * rest) / Math.max(0.3, Math.abs(v)))));
          const curve = `transform ${ms}ms ${SOFT}`;
          target.style.transition = curve;
          target.style.transform = finalOpen ? "translateX(0)" : "translateX(-100%)";
          if (bd) {
            bd.style.transition = `opacity ${ms}ms ease`;
            bd.style.opacity = finalOpen ? "1" : "0";
          }
          if (pushed) {
            pushed.style.transition = curve;
            pushed.style.transform = finalOpen ? `translateX(${width}px)` : "";
          }
          s.setSidebarOpen(finalOpen);
        } else if ((m === "back" && (dx > 90 || v > 0.45)) || (m === "forward" && (-dx > 90 || v < -0.45))) {
          // SOFT SWITCH (owner 2026-12-22 'keçidlər yumşaq olsun, əsməsin'): the old screen keeps the finger's speed
          // and glides off with one decelerating curve; it STAYS off-screen until the new screen has really been
          // drawn (MutationObserver fires before the next paint), so the old content never flashes back to the
          // middle; then the new screen eases in from a short distance.
          const dir = m === "back" ? 1 : -1;
          const remaining = Math.max(0, width - Math.abs(dx));
          const speed = Math.max(0.5, Math.abs(v));
          const outMs = Math.round(Math.min(320, Math.max(180, (3 * remaining) / speed)));
          slide(target, dir * width, `transform ${outMs}ms ${SOFT}`);
          window.setTimeout(() => {
            const root = target.parentElement ?? document.body;
            let done = false;
            const enter = () => {
              if (done) return;
              done = true;
              mo.disconnect();
              window.clearTimeout(fallback);
              const next = pageEl();
              if (target.isConnected && target !== next) {
                slide(target, null, "");
                target.style.willChange = "";
              }
              if (!next) return document.documentElement.classList.remove("sb-moving");
              // short, calm entry (8 %), started only after the new screen has painted twice so its
              // first frames are never dropped (a dropped start looked like a small jerk)
              next.style.willChange = "transform";
              slide(next, -dir * width * 0.08, "none");
              requestAnimationFrame(() =>
                requestAnimationFrame(() => {
                  slide(next, null, "transform 0.28s cubic-bezier(0.25, 0.8, 0.3, 1)");
                  window.setTimeout(() => {
                    slide(next, null, "");
                    next.style.willChange = "";
                    document.documentElement.classList.remove("sb-moving");
                  }, 300);
                }),
              );
            };
            const mo = new MutationObserver(enter);
            mo.observe(root, { childList: true, subtree: true });
            const fallback = window.setTimeout(enter, 280);
            lastSwipeNav = Date.now();
            if (m === "back") s.onBack();
            else s.onForward?.();
          }, outMs);
          reset();
          return;
        } else {
          // not far enough: spring back softly
          slide(target, null, "transform 0.3s cubic-bezier(0.22, 1, 0.36, 1)");
        }
        setTimeout(() => {
          document.documentElement.classList.remove("sb-moving");
          target.style.willChange = "";
          target.style.transform = "";
          target.style.opacity = "";
          target.style.transition = "";
          pinBar(target, null, "");
          if (pushed && finalOpen !== null) pushed.style.transform = "";
          if (bd) {
            bd.style.transition = "";
            bd.style.display = "";
            bd.style.opacity = "";
          }
        }, 400);
        reset();
      });
    };

    // Block pinch-zoom inside the app (iOS ignores user-scalable=no in Safari tabs).
    const onGesture = (e: Event) => e.preventDefault();
    const onMulti = (e: TouchEvent) => {
      if (e.touches.length > 1) e.preventDefault();
    };

    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchmove", onMulti, { passive: false });
    document.addEventListener("touchend", onEnd);
    document.addEventListener("touchcancel", onEnd);
    document.addEventListener("gesturestart", onGesture as EventListener, { passive: false } as AddEventListenerOptions);
    return () => {
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchmove", onMulti);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onEnd);
      document.removeEventListener("gesturestart", onGesture as EventListener);
    };
  }, []);
}
