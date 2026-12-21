/**
 * "Alive" buttons (owner 2026-12-21): every tap should feel physical.
 *  • a soft light blooms from the exact spot the finger touched (clipped to the button's shape),
 *  • compact buttons spring back with a tiny overshoot when released (CSS `scale`, so it never fights
 *    the existing `transform` rules like the scroll-down button's translateX),
 *  • a light haptic tick (Android vibrate / iPhone Safari 18+ switch trick via `haptic()`).
 * Delegated from window, so it covers every screen without touching components. Scrolling cancels it
 * (a 70 ms delay + move threshold), and prefers-reduced-motion turns the visuals off.
 */
import { haptic } from "./lib-ux";

const SEL = 'button, [role="button"], .nav-item, .settings-nav-item, .cm-item, .chip, .suggestion, a.btn, label.switch';
const reduced = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export function installPress() {
  if (typeof window === "undefined") return;
  let el: HTMLElement | null = null;
  let sx = 0, sy = 0, timer = 0, glowed = false, lastHaptic = 0;

  const usable = (n: HTMLElement) =>
    !(n as HTMLButtonElement).disabled && n.getAttribute("aria-disabled") !== "true" && !n.closest(".no-press");

  const glow = (n: HTMLElement, x: number, y: number) => {
    const cs = getComputedStyle(n);
    if (cs.position === "static" || cs.display === "inline") return;
    const r = n.getBoundingClientRect();
    if (r.width < 20 || r.height < 20) return;
    const wrap = document.createElement("span");
    wrap.className = "tap-glow";
    const dot = document.createElement("span");
    const d = Math.max(r.width, r.height) * 2.2;
    dot.style.cssText = `width:${d}px;height:${d}px;left:${x - r.left - d / 2}px;top:${y - r.top - d / 2}px`;
    wrap.appendChild(dot);
    n.appendChild(wrap);
    const a = dot.animate(
      [{ transform: "scale(0.05)", opacity: 0.95 }, { transform: "scale(0.6)", opacity: 0.6, offset: 0.35 }, { transform: "scale(1)", opacity: 0 }],
      { duration: 620, easing: "cubic-bezier(0.22, 0.8, 0.3, 1)" }
    );
    a.onfinish = a.oncancel = () => wrap.remove();
    setTimeout(() => wrap.remove(), 900);
  };

  const spring = (n: HTMLElement) => {
    const r = n.getBoundingClientRect();
    if (r.width > 220 || r.height > 90) return; // rows and wide cards don't bounce
    if (n.closest(".sidebar") && document.documentElement.classList.contains("sb-moving")) return;
    // Short and gentle (owner 2026-12-21: a big bounce read as the screen shaking).
    n.animate([{ scale: "0.95" }, { scale: "1.015", offset: 0.55 }, { scale: "1" }], { duration: 260, easing: "cubic-bezier(0.25, 0.8, 0.3, 1)" });
  };

  const end = (release: boolean) => {
    clearTimeout(timer);
    const n = el;
    el = null;
    if (!n) return;
    n.classList.remove("is-pressing");
    if (release && !reduced()) {
      if (!glowed) glow(n, sx, sy); // very quick taps still get the light
      spring(n);
    }
  };

  window.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button > 0) return;
      const n = (e.target as HTMLElement | null)?.closest?.(SEL) as HTMLElement | null;
      if (!n || !usable(n)) return;
      el = n; sx = e.clientX; sy = e.clientY; glowed = false;
      n.classList.add("is-pressing");
      if (!reduced())
        timer = window.setTimeout(() => {
          if (el === n) { glowed = true; glow(n, sx, sy); }
        }, e.pointerType === "mouse" ? 0 : 70);
    },
    { passive: true, capture: true }
  );
  window.addEventListener(
    "pointermove",
    (e) => { if (el && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) end(false); },
    { passive: true, capture: true }
  );
  window.addEventListener("pointerup", () => end(true), { passive: true, capture: true });
  window.addEventListener("pointercancel", () => end(false), { passive: true, capture: true });

  // Haptic tick on real activations (click = the tap was not a scroll). Skipped while typing so the
  // iPhone switch trick can never steal focus from a text field.
  window.addEventListener(
    "click",
    (e) => {
      const n = (e.target as HTMLElement | null)?.closest?.(SEL) as HTMLElement | null;
      if (!n || !usable(n)) return;
      const a = document.activeElement as HTMLElement | null;
      if (a && (a.tagName === "TEXTAREA" || a.tagName === "INPUT" || a.isContentEditable)) {
        if ("vibrate" in navigator) navigator.vibrate?.(8);
        return;
      }
      const now = Date.now();
      if (now - lastHaptic < 80) return;
      lastHaptic = now;
      haptic();
    },
    { passive: true, capture: true }
  );
}
