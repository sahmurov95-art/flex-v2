/**
 * App-wide touch niceties:
 *  • swipe a bottom sheet down from ANYWHERE on it to close it (like iOS sheets): it follows the finger,
 *    a quick flick or a pull past ~¼ of its height closes it, otherwise it springs back,
 *  • tiny haptic tick on button presses where the device supports it (Android; iOS ignores).
 */
export function installGestures() {
  installSheetDrag();

  // Haptics
  const canVibrate = typeof navigator !== "undefined" && "vibrate" in navigator;
  if (canVibrate)
    window.addEventListener(
      "pointerdown",
      (e) => {
        const b = (e.target as HTMLElement | null)?.closest?.("button.send-btn, button.btn-primary, .cm-item.danger, .switch");
        if (b) navigator.vibrate?.(8);
      },
      { passive: true, capture: true }
    );
}

/**
 * Pull-down-to-close for bottom sheets (.sheet inside its backdrop). Works from the grip, the header and the
 * content: when the content is scrolled to the top, pulling down drags the sheet instead of scrolling.
 * Touch events (not pointer events) because iOS cancels pointer events as soon as a scroll starts.
 */
function installSheetDrag() {
  let sheet: HTMLElement | null = null;
  let scroller: HTMLElement | null = null;
  let startX = 0, startY = 0, dy = 0;
  let mode: "idle" | "pending" | "drag" | "scroll" = "idle";
  let samples: { y: number; t: number }[] = [];
  let ticked = false;

  const scrollParent = (el: HTMLElement | null, stop: HTMLElement): HTMLElement | null => {
    for (let n = el; n && n !== stop.parentElement; n = n.parentElement) {
      const oy = getComputedStyle(n).overflowY;
      if ((oy === "auto" || oy === "scroll") && n.scrollHeight > n.clientHeight + 1) return n;
    }
    return null;
  };
  const backdrop = () => sheet?.parentElement ?? null;
  const reset = () => {
    sheet = null;
    scroller = null;
    mode = "idle";
    samples = [];
    ticked = false;
  };

  window.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length !== 1) return;
      const el = e.target as HTMLElement | null;
      const sh = el?.closest?.(".sheet") as HTMLElement | null;
      if (!sh || window.innerWidth > 820) return;
      // Typing, sliders and sideways scrollers keep their own gestures.
      if (el?.closest('input, textarea, select, [contenteditable="true"], input[type="range"], .no-sheet-drag')) return;
      sheet = sh;
      scroller = scrollParent(el, sh);
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      dy = 0;
      mode = "pending";
      samples = [{ y: startY, t: performance.now() }];
    },
    { passive: true }
  );

  window.addEventListener(
    "touchmove",
    (e) => {
      if (!sheet || mode === "idle" || mode === "scroll") return;
      const t = e.touches[0];
      const mx = t.clientX - startX;
      const my = t.clientY - startY;
      if (mode === "pending") {
        if (Math.abs(mx) < 6 && Math.abs(my) < 6) return;
        const atTop = !scroller || scroller.scrollTop <= 0;
        // Pull down (mostly vertical) while the content is at the top → drag the sheet; anything else scrolls.
        if (my > 0 && Math.abs(my) > Math.abs(mx) && atTop) {
          mode = "drag";
          startY = t.clientY; // no jump
          sheet.style.transition = "none";
          sheet.style.willChange = "transform";
        } else {
          mode = "scroll";
          return;
        }
      }
      if (e.cancelable) e.preventDefault(); // stop the page / content from scrolling or bouncing
      const raw = t.clientY - startY;
      // Pulling up past the start gets a little rubber band; down follows the finger 1:1.
      dy = raw >= 0 ? raw : -Math.pow(-raw, 0.7);
      sheet.style.transform = `translateY(${dy}px)`;
      const h = sheet.offsetHeight || 600;
      const bd = backdrop();
      if (bd) bd.style.opacity = String(Math.max(0.25, 1 - Math.max(0, dy) / (h * 1.1)));
      const now = performance.now();
      samples.push({ y: t.clientY, t: now });
      while (samples.length > 2 && now - samples[0].t > 90) samples.shift();
      // A light tick when crossing the "will close" point (Android; iOS ignores vibrate).
      const past = dy > Math.min(160, h * 0.25);
      if (past !== ticked) {
        ticked = past;
        if (past) navigator.vibrate?.(6);
      }
    },
    { passive: false }
  );

  const end = () => {
    if (!sheet || mode !== "drag") return reset();
    const s = sheet;
    const bd = backdrop();
    const h = s.offsetHeight || 600;
    const a = samples[0];
    const b = samples[samples.length - 1];
    const v = a && b && b.t > a.t ? (b.y - a.y) / (b.t - a.t) : 0; // px per ms, + = down
    const close = (dy > Math.min(160, h * 0.25) && v > -0.2) || (v > 0.4 && dy > 24);
    s.style.willChange = "";
    if (close) {
      const left = Math.max(0, h - dy);
      const ms = Math.round(Math.max(140, Math.min(320, left / Math.max(1.2, v))));
      s.style.transition = `transform ${ms}ms cubic-bezier(0.25, 0.9, 0.3, 1)`;
      s.style.transform = `translateY(${h + 40}px)`;
      if (bd) {
        bd.style.transition = `opacity ${ms}ms ease`;
        bd.style.opacity = "0";
      }
      setTimeout(() => bd?.dispatchEvent(new MouseEvent("click", { bubbles: true })), ms - 20);
    } else {
      s.style.transition = "transform 0.42s cubic-bezier(0.34, 1.4, 0.5, 1)"; // soft spring back
      s.style.transform = "";
      if (bd) {
        bd.style.transition = "opacity 0.3s ease";
        bd.style.opacity = "";
      }
    }
    reset();
  };
  window.addEventListener("touchend", end, { passive: true });
  window.addEventListener("touchcancel", end, { passive: true });
}
