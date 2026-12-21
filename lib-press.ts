/**
 * "Alive" buttons (owner 2026-12-21): every tap should feel physical.
 *  • a soft light blooms from the exact spot the finger touched (clipped to the button's shape),
 *  • no release bounce (removed 2026-12-21: together with the CSS press-scale it read as the UI shaking),
 *  • a light haptic tick on main actions only (send, primary, switches, delete) via `haptic()`.
 * Delegated from window, so it covers every screen without touching components. Scrolling cancels it
 * (a 70 ms delay + move threshold), and prefers-reduced-motion turns the visuals off.
 */
import { haptic } from "./lib-ux";

const SEL = 'button, [role="button"], .nav-item, .settings-nav-item, .cm-item, .chip, .suggestion, a.btn, label.switch';
const HAPTIC_SEL = '.send-btn, .btn-primary, .upgrade-btn, label.switch, .switch, .cm-item.danger';
// No light bloom on phones/tablets: iPhone buttons never ripple (that is Android's Material look) — they just dim
// the instant the finger lands and fade back on release (CSS, owner 2026-12-22 'iPhone düyməsi 1-ə 1').
const reduced = () => window.matchMedia?.("(prefers-reduced-motion: reduce), (pointer: coarse)").matches;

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


  const end = (release: boolean) => {
    clearTimeout(timer);
    const n = el;
    el = null;
    if (!n) return;
    n.classList.remove("is-pressing");
    // No release bounce (owner 2026-12-21: it combined with the CSS press-scale and read as the UI shaking).
    if (release && !reduced() && !glowed) glow(n, sx, sy); // very quick taps still get the light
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
      // Haptic tick only on main actions (send, primary buttons, switches, delete) — a buzz on every tap felt like shaking.
      const n = (e.target as HTMLElement | null)?.closest?.(HAPTIC_SEL) as HTMLElement | null;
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
