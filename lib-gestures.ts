/**
 * App-wide touch niceties:
 *  • swipe a bottom sheet down by its grip/header to close it (taps its backdrop),
 *  • tiny haptic tick on button presses where the device supports it (Android; iOS ignores).
 */
export function installGestures() {
  let sheet: HTMLElement | null = null;
  let startY = 0;
  let dy = 0;
  let startT = 0;

  window.addEventListener(
    "pointerdown",
    (e) => {
      const el = e.target as HTMLElement | null;
      const handle = el?.closest?.(".sheet-grip, .sheet-head");
      if (!handle || el?.closest("button, input, select, textarea, a")) return;
      sheet = handle.closest(".sheet") as HTMLElement | null;
      if (!sheet || window.innerWidth > 720) return void (sheet = null);
      startY = e.clientY;
      startT = performance.now();
      dy = 0;
      sheet.style.transition = "none";
    },
    { passive: true }
  );
  window.addEventListener(
    "pointermove",
    (e) => {
      if (!sheet) return;
      dy = Math.max(0, e.clientY - startY);
      sheet.style.transform = `translateY(${dy}px)`;
      const bd = sheet.parentElement;
      if (bd) bd.style.opacity = String(Math.max(0.4, 1 - dy / 500));
    },
    { passive: true }
  );
  const end = () => {
    if (!sheet) return;
    const s = sheet;
    sheet = null;
    const fast = dy > 40 && dy / Math.max(1, performance.now() - startT) > 0.6;
    s.style.transition = "transform 0.25s cubic-bezier(0.2, 0.8, 0.2, 1)";
    const bd = s.parentElement;
    if (dy > 110 || fast) {
      s.style.transform = "translateY(100%)";
      setTimeout(() => bd?.dispatchEvent(new MouseEvent("click", { bubbles: true })), 180);
    } else {
      s.style.transform = "";
      if (bd) bd.style.opacity = "";
    }
  };
  window.addEventListener("pointerup", end, { passive: true });
  window.addEventListener("pointercancel", end, { passive: true });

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
