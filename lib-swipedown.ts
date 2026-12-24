/**
 * Pull a panel DOWN to close it (owner 2026-12-25 'açılan paneli aşağı endirəndə bağlansın'): for the panels that
 * open inside the page (not bottom sheets — those already close by pulling, lib-gestures): the composer's
 * people / narrator / song panel, 'Uzat' and 'Diktor səsi' under a video, the frame choice under a picture,
 * Explore's narrator box.
 *
 * Feel: the panel folds down under the finger (its height shrinks while its content slides down behind it), a pull
 * past ~⅓ of its height or a flick closes it at the finger's speed (SOFT curve, 3 × distance / speed, 180–320 ms),
 * otherwise it settles back with no overshoot. Text fields, sliders and sideways rows keep their own gestures.
 * `grip` = only the small handle starts the pull (for panels inside a scrolling page, where pulling down anywhere
 * must still scroll the page).
 */
import { useCallback, useRef } from "react";

const SOFT = "cubic-bezier(0.2, 0.6, 0.35, 1)";
const SETTLE = "cubic-bezier(0.22, 1, 0.36, 1)";
const SKIP = 'input, textarea, select, [contenteditable="true"], input[type="range"], .no-swipe-down, .cast-scroll, .mu-scroll, .vo-voices';

export function attachSwipeDown(el: HTMLElement, onClose: () => void, opts: { grip?: boolean } = {}): () => void {
  let mode: "idle" | "pending" | "drag" | "off" = "idle";
  let x0 = 0, y0 = 0, dy = 0, h = 0;
  let samples: { y: number; t: number }[] = [];
  let timer = 0;

  const reset = () => {
    el.classList.remove("sd-drag", "sd-anim");
    el.style.height = "";
    el.style.overflow = "";
    el.style.removeProperty("--sd");
    el.style.removeProperty("--sd-ms");
    el.style.transition = "";
  };

  const start = (e: TouchEvent) => {
    if (e.touches.length !== 1 || mode === "drag") return;
    const t = e.target as HTMLElement | null;
    if (!t || t.closest(SKIP) || (opts.grip && !t.closest(".sd-grip"))) {
      mode = "off";
      return;
    }
    window.clearTimeout(timer);
    reset();
    mode = "pending";
    x0 = e.touches[0].clientX;
    y0 = e.touches[0].clientY;
    dy = 0;
    samples = [{ y: y0, t: performance.now() }];
  };

  const move = (e: TouchEvent) => {
    if (mode !== "pending" && mode !== "drag") return;
    const p = e.touches[0];
    const mx = p.clientX - x0;
    const my = p.clientY - y0;
    if (mode === "pending") {
      if (Math.abs(mx) < 7 && Math.abs(my) < 7) return;
      if (!(my > 0 && my > Math.abs(mx) * 1.2)) {
        mode = "off"; // up or sideways: not ours
        return;
      }
      mode = "drag";
      y0 = p.clientY; // no jump at the lock point
      h = el.offsetHeight || 1;
      el.style.height = `${h}px`;
      el.style.overflow = "hidden";
      el.classList.add("sd-drag");
    }
    if (e.cancelable) e.preventDefault(); // the page must not scroll under the pull
    const raw = p.clientY - y0;
    dy = Math.max(0, Math.min(h, raw));
    el.style.height = `${h - dy}px`;
    el.style.setProperty("--sd", `${dy}px`);
    const now = performance.now();
    samples.push({ y: p.clientY, t: now });
    while (samples.length > 2 && now - samples[0].t > 90) samples.shift();
  };

  const end = () => {
    if (mode !== "drag") {
      mode = "idle";
      return;
    }
    mode = "idle";
    const a = samples[0];
    const b = samples[samples.length - 1];
    const v = a && b && b.t > a.t ? (b.y - a.y) / (b.t - a.t) : 0; // px/ms, + = down
    const close = (dy > Math.min(90, h * 0.35) && v > -0.15) || (v > 0.45 && dy > 16);
    el.classList.add("sd-anim");
    if (close) {
      const left = Math.max(1, h - dy);
      const ms = Math.round(Math.max(180, Math.min(320, (3 * left) / Math.max(0.35, v))));
      el.style.setProperty("--sd-ms", `${ms}ms`);
      el.style.transition = `height ${ms}ms ${SOFT}`;
      el.style.height = "0px";
      el.style.setProperty("--sd", `${h}px`);
      timer = window.setTimeout(() => {
        onClose();
        reset(); // in case the panel stays mounted
      }, ms);
    } else {
      el.style.setProperty("--sd-ms", "300ms");
      el.style.transition = `height 300ms ${SETTLE}`;
      el.style.height = `${h}px`;
      el.style.setProperty("--sd", "0px");
      timer = window.setTimeout(reset, 320);
    }
  };

  el.addEventListener("touchstart", start, { passive: true });
  el.addEventListener("touchmove", move, { passive: false });
  el.addEventListener("touchend", end);
  el.addEventListener("touchcancel", end);
  return () => {
    window.clearTimeout(timer);
    el.removeEventListener("touchstart", start);
    el.removeEventListener("touchmove", move);
    el.removeEventListener("touchend", end);
    el.removeEventListener("touchcancel", end);
  };
}

/** React: `ref={useSwipeDown(close)}` on the panel's outer element. */
export function useSwipeDown(onClose: () => void, opts: { grip?: boolean } = {}) {
  const close = useRef(onClose);
  close.current = onClose;
  const off = useRef<(() => void) | null>(null);
  const grip = !!opts.grip;
  return useCallback(
    (el: HTMLElement | null) => {
      off.current?.();
      off.current = el ? attachSwipeDown(el, () => close.current(), { grip }) : null;
    },
    [grip]
  );
}
