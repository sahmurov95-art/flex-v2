import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";

export interface OrbHandle {
  /** 0..1 loudness of whoever is talking (user or Flex). */
  setLevel: (level: number) => void;
}

/**
 * Plasma ball for voice mode: a glowing core inside a glass sphere with lightning that crackles
 * harder the louder the voice. Canvas 2D, one animation frame loop, scaled for retina.
 */
export const ElectricOrb = forwardRef<OrbHandle, { size: number; speaking: boolean; idle: boolean }>(function ElectricOrb(
  { size, speaking, idle },
  ref
) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const target = useRef(0);
  const props = useRef({ speaking, idle });
  props.current = { speaking, idle };

  useImperativeHandle(ref, () => ({ setLevel: (l: number) => (target.current = Math.min(1, Math.max(0, l * 2.2))) }), []);

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pad = size * 0.35; // room for glow and sparks outside the ball
    const W = size + pad * 2;
    c.width = W * dpr;
    c.height = W * dpr;
    c.style.width = `${W}px`;
    c.style.height = `${W}px`;
    ctx.scale(dpr, dpr);
    const cx = W / 2;
    const cy = W / 2;
    const R = size / 2;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    let level = 0;
    let raf = 0;
    let t = 0;
    // A few long-lived "tendrils" that wander, like a plasma globe.
    const tendrils = Array.from({ length: 7 }, (_, i) => ({ a: (i / 7) * Math.PI * 2, v: (Math.random() - 0.5) * 0.02 }));

    const bolt = (x1: number, y1: number, x2: number, y2: number, spread: number, depth: number) => {
      // midpoint displacement lightning
      if (depth === 0) {
        ctx.lineTo(x2, y2);
        return;
      }
      const mx = (x1 + x2) / 2 + (Math.random() - 0.5) * spread;
      const my = (y1 + y2) / 2 + (Math.random() - 0.5) * spread;
      bolt(x1, y1, mx, my, spread / 2, depth - 1);
      bolt(mx, my, x2, y2, spread / 2, depth - 1);
    };

    const draw = () => {
      const { speaking: sp, idle: id } = props.current;
      level += (target.current - level) * 0.25;
      target.current *= 0.92; // decay between audio frames
      t += 0.016;
      const energy = id ? 0.08 + 0.05 * Math.sin(t * 2) : Math.max(0.12, level) * (sp ? 1.15 : 0.85);
      ctx.clearRect(0, 0, W, W);

      // Outer halo
      const halo = ctx.createRadialGradient(cx, cy, R * 0.6, cx, cy, R * (1.35 + energy * 0.35));
      halo.addColorStop(0, `rgba(120,170,255,${0.18 + energy * 0.35})`);
      halo.addColorStop(1, "rgba(120,170,255,0)");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 1.7, 0, Math.PI * 2);
      ctx.fill();

      // Glass sphere body
      const body = ctx.createRadialGradient(cx - R * 0.3, cy - R * 0.35, R * 0.1, cx, cy, R);
      body.addColorStop(0, "rgba(40,48,80,0.95)");
      body.addColorStop(0.7, "rgba(14,16,32,0.98)");
      body.addColorStop(1, "rgba(60,80,140,0.9)");
      ctx.fillStyle = body;
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.985, 0, Math.PI * 2);
      ctx.clip();

      // Lightning tendrils from the core to the glass
      ctx.globalCompositeOperation = "lighter";
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      const count = reduce ? 3 : Math.round(3 + energy * 9);
      for (let i = 0; i < count; i++) {
        const tr = tendrils[i % tendrils.length];
        tr.a += tr.v + (Math.random() - 0.5) * 0.06 * (0.5 + energy);
        const a = tr.a + (i >= tendrils.length ? Math.random() * 6.28 : 0);
        const reach = R * (0.75 + Math.random() * 0.25);
        const x2 = cx + Math.cos(a) * reach;
        const y2 = cy + Math.sin(a) * reach;
        for (const [w, alpha, color] of [
          [6 + energy * 6, 0.12 + energy * 0.15, "140,180,255"],
          [2.2, 0.55 + energy * 0.35, "190,215,255"],
          [0.9, 0.95, "255,255,255"],
        ] as const) {
          ctx.strokeStyle = `rgba(${color},${alpha})`;
          ctx.lineWidth = w;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          bolt(cx, cy, x2, y2, R * (0.35 + energy * 0.25), 5);
          ctx.stroke();
        }
        // contact flare on the glass
        const fl = ctx.createRadialGradient(x2, y2, 0, x2, y2, 10 + energy * 14);
        fl.addColorStop(0, `rgba(210,230,255,${0.5 + energy * 0.4})`);
        fl.addColorStop(1, "rgba(210,230,255,0)");
        ctx.fillStyle = fl;
        ctx.beginPath();
        ctx.arc(x2, y2, 10 + energy * 14, 0, Math.PI * 2);
        ctx.fill();
      }

      // Hot core
      const coreR = R * (0.16 + energy * 0.12);
      const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR * 2.2);
      core.addColorStop(0, "rgba(255,255,255,1)");
      core.addColorStop(0.3, `rgba(180,210,255,${0.9})`);
      core.addColorStop(1, "rgba(80,120,255,0)");
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(cx, cy, coreR * 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Glass highlight + rim
      ctx.globalCompositeOperation = "source-over";
      const hl = ctx.createRadialGradient(cx - R * 0.45, cy - R * 0.5, 0, cx - R * 0.45, cy - R * 0.5, R * 0.55);
      hl.addColorStop(0, "rgba(255,255,255,0.35)");
      hl.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = hl;
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(170,200,255,${0.35 + energy * 0.4})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, R - 0.75, 0, Math.PI * 2);
      ctx.stroke();

      // Sparks escaping when loud
      if (energy > 0.55 && !reduce) {
        for (let i = 0; i < 2; i++) {
          const a = Math.random() * Math.PI * 2;
          const r1 = R * 1.02;
          const r2 = R * (1.08 + Math.random() * 0.18);
          ctx.strokeStyle = "rgba(200,225,255,0.8)";
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
          bolt(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1, cx + Math.cos(a) * r2, cy + Math.sin(a) * r2, 10, 3);
          ctx.stroke();
        }
      }

      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [size]);

  return <canvas ref={canvas} className="electric-orb" aria-hidden />;
});
