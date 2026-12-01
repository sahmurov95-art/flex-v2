import { useEffect, useRef } from "react";

/**
 * Mobile edge-free swipe navigation, finger-following like native apps:
 *  - swipe right  → opens the sidebar (it slides with your finger)
 *  - swipe left   → closes the sidebar
 *  - swipe right inside a settings page → back to the settings list
 * Vertical scrolling and horizontally-scrollable content (code, tables, chips) are left alone.
 */
export function useSwipeNavigation(opts: {
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  canGoBack: boolean;
  onBack: () => void;
}) {
  const state = useRef(opts);
  state.current = opts;

  useEffect(() => {
    const mobile = () => matchMedia("(max-width: 820px)").matches;
    const IGNORE = "pre, .table-wrap, .md table, table, .admin-tabs, .segmented, .sc-row, .lp-features, .suggestions, .composer-bar .grow, .theme-cards, input, textarea, select, .voice, .overlay, video";

    let mode: "open" | "close" | "back" | null = null;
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
      locked = null;
      dx = 0;
    };

    const onStart = (e: TouchEvent) => {
      reset();
      if (!mobile() || e.touches.length !== 1) return;
      if ((e.target as HTMLElement).closest(IGNORE)) return;
      const s = state.current;
      if (s.sidebarOpen) mode = "close";
      else if (s.canGoBack) mode = "back";
      else mode = "open";
      el = mode === "back" ? document.querySelector<HTMLElement>(".settings-detail") : document.querySelector<HTMLElement>(".sidebar");
      backdrop = document.querySelector<HTMLElement>(".backdrop");
      if (!el) return reset();
      width = el.offsetWidth || 300;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      startT = performance.now();
    };

    const onMove = (e: TouchEvent) => {
      if (!mode || !el) return;
      if (e.touches.length > 1) return reset();
      const x = e.touches[0].clientX - startX;
      const y = e.touches[0].clientY - startY;
      if (!locked) {
        if (Math.abs(x) < 10 && Math.abs(y) < 10) return;
        locked = Math.abs(x) > Math.abs(y) * 1.3 ? "x" : "y";
        if (locked === "y") return reset();
        el.style.transition = "none";
        if (backdrop && mode !== "back") {
          backdrop.style.transition = "none";
          backdrop.style.display = "block";
        }
      }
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
      } else {
        el.style.transform = `translateX(${Math.max(0, dx)}px)`;
        el.style.opacity = String(1 - Math.max(0, dx) / (width * 1.4));
      }
    };

    const onEnd = () => {
      if (!mode || !el || locked !== "x") return reset();
      const v = dx / Math.max(1, performance.now() - startT); // px per ms
      const s = state.current;
      const target = el;
      const bd = backdrop;

      // Re-enable the CSS transition, animate to the resting position, then hand control back to CSS.
      target.style.transition = "";
      if (bd) bd.style.transition = "opacity 0.25s";
      let finalOpen: boolean | null = null;
      if (mode === "open") finalOpen = dx > width * 0.33 || v > 0.45;
      if (mode === "close") finalOpen = !(-dx > width * 0.33 || v < -0.45);

      requestAnimationFrame(() => {
        if (finalOpen !== null) {
          target.style.transform = finalOpen ? "translateX(0)" : "translateX(-100%)";
          if (bd) bd.style.opacity = finalOpen ? "1" : "0";
          s.setSidebarOpen(finalOpen);
        } else if (dx > 90 || v > 0.45) {
          s.onBack();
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
