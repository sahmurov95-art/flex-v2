import { useEffect, useRef } from "react";

/**
 * Mobile edge-free swipe navigation, finger-following like native apps:
 *  - swipe right → back (settings, projects, admin …); in a chat it opens the sidebar
 *  - swipe left  → forward to the screen you just left; closes the sidebar when it is open
 * Vertical scrolling and horizontally-scrollable content (code, tables, chips) are left alone.
 */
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
    const mobile = () => matchMedia("(max-width: 820px)").matches;
    const IGNORE = "pre, .table-wrap, .md table, table, .admin-tabs, .segmented, .sc-row, .lp-features, .suggestions, .composer-bar .grow, .theme-cards, .snd-packs, input, textarea, select, .voice, .overlay, video, .sheet-backdrop, .cm-backdrop, canvas, .lib-viewer";

    let mode: "open" | "close" | "back" | "forward" | null = null;
    let armed = false;
    let startX = 0;
    let startY = 0;
    let startT = 0;
    let dx = 0;
    let locked: "x" | "y" | null = null;
    let el: HTMLElement | null = null;
    let backdrop: HTMLElement | null = null;
    let width = 300;

    const reset = () => {
      mode = null;
      armed = false;
      locked = null;
      dx = 0;
    };
    const pageEl = () => document.querySelector<HTMLElement>(".settings-detail") ?? document.querySelector<HTMLElement>("main.main");

    const onStart = (e: TouchEvent) => {
      reset();
      if (!mobile() || e.touches.length !== 1) return;
      if ((e.target as HTMLElement).closest(IGNORE)) return;
      armed = true;
      backdrop = document.querySelector<HTMLElement>(".backdrop");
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
        if (backdrop && (mode === "open" || mode === "close")) {
          backdrop.style.transition = "none";
          backdrop.style.display = "block";
        }
      }
      if (!mode || !el) return;
      e.preventDefault(); // we own this gesture now
      dx = x;

      if (mode === "open") {
        const p = Math.max(0, Math.min(1, dx / width));
        el.style.transform = `translateX(${(p - 1) * 100}%)`;
        if (backdrop) backdrop.style.opacity = String(p);
      } else if (mode === "close") {
        const p = Math.max(0, Math.min(1, 1 + dx / width));
        el.style.transform = `translateX(${(p - 1) * 100}%)`;
        if (backdrop) backdrop.style.opacity = String(p);
      } else if (mode === "back") {
        el.style.transform = `translateX(${Math.max(0, dx)}px)`;
        el.style.opacity = String(1 - Math.max(0, dx) / (width * 1.4));
      } else {
        el.style.transform = `translateX(${Math.min(0, dx)}px)`;
        el.style.opacity = String(1 - Math.max(0, -dx) / (width * 1.4));
      }
    };

    const onEnd = () => {
      if (!mode || !el || locked !== "x") return reset();
      const v = dx / Math.max(1, performance.now() - startT); // px per ms
      const s = state.current;
      const target = el;
      const bd = backdrop;
      const m = mode;

      // Re-enable the CSS transition, animate to the resting position, then hand control back to CSS.
      target.style.transition = "";
      if (bd) bd.style.transition = "opacity 0.25s";
      let finalOpen: boolean | null = null;
      if (m === "open") finalOpen = dx > width * 0.33 || v > 0.45;
      if (m === "close") finalOpen = !(-dx > width * 0.33 || v < -0.45);

      requestAnimationFrame(() => {
        if (finalOpen !== null) {
          target.style.transform = finalOpen ? "translateX(0)" : "translateX(-100%)";
          if (bd) bd.style.opacity = finalOpen ? "1" : "0";
          s.setSidebarOpen(finalOpen);
        } else if ((m === "back" && (dx > 90 || v > 0.45)) || (m === "forward" && (-dx > 90 || v < -0.45))) {
          // Finish the slide off-screen, switch screens, then glide the new one in from the other side.
          const dir = m === "back" ? 1 : -1;
          target.style.transition = "transform 0.16s ease-in, opacity 0.16s ease-in";
          target.style.transform = `translateX(${dir * width * 0.6}px)`;
          target.style.opacity = "0";
          window.setTimeout(() => {
            if (m === "back") s.onBack();
            else s.onForward?.();
            requestAnimationFrame(() => {
              if (target.isConnected) {
                target.style.transition = "";
                target.style.transform = "";
                target.style.opacity = "";
              }
              const next = document.querySelector<HTMLElement>(".settings-detail") ?? document.querySelector<HTMLElement>("main.main");
              if (!next) return;
              next.style.transition = "none";
              next.style.transform = `translateX(${-dir * 40}px)`;
              next.style.opacity = "0";
              requestAnimationFrame(() => {
                next.style.transition = "transform 0.24s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.2s ease-out";
                next.style.transform = "";
                next.style.opacity = "";
                window.setTimeout(() => (next.style.transition = ""), 260);
              });
            });
          }, 160);
          reset();
          return;
        } else {
          target.style.transition = "transform 0.2s, opacity 0.2s";
          target.style.transform = "";
          target.style.opacity = "";
        }
        setTimeout(() => {
          target.style.transform = "";
          target.style.opacity = "";
          target.style.transition = "";
          if (bd) {
            bd.style.transition = "";
            bd.style.display = "";
            bd.style.opacity = "";
          }
        }, 320);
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
