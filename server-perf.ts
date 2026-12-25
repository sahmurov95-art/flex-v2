/**
 * Real-device smoothness reports (owner 2026-12-25 'Flex titrəməni özü tapsın'): lib-smooth on the user's phone
 * watches ~1 s after each screen change and sends only bad ones (a part of the page moved and settled, a frame
 * took > 120 ms, or the visible height changed — Safari's toolbar). Admin → Sürət groups them by screen + device,
 * so a shake that only happens on one phone / in Safari shows up without anyone recording the screen.
 * Kept 14 days. No personal data beyond the user id (admin view shows only the device and whether it's the admin).
 */
import express from "express";
import type { Router } from "express";
import { q } from "./server-db.ts";
import { ah, rateLimit } from "./server-http.ts";
import { requireAdmin, requireUser, userFromToken } from "./server-auth.ts";
import { isAdminEmail } from "./server-config.ts";

const int = (v: unknown, max: number) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));

/** 'iPhone · Safari 26' / 'iPad · app' / 'Android · Chrome' / 'Mac · Safari' … from the user agent. */
export function deviceOf(ua: string, standalone: boolean): string {
  const dev = /iPad/.test(ua) || (/Macintosh/.test(ua) && /Mobile/.test(ua)) ? "iPad" : /iPhone/.test(ua) ? "iPhone" : /Android/.test(ua) ? "Android" : /Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : "Other";
  if (standalone) return `${dev} · app`;
  const v = ua.match(/Version\/(\d+)/)?.[1];
  const br = /CriOS|Chrome\//.test(ua) ? "Chrome" : /FxiOS|Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? `Safari${v ? ` ${v}` : ""}` : "browser";
  return `${dev} · ${br}`;
}

let cleaned = 0;

export function perfRouter(): Router {
  const r = express.Router();
  const limiter = rateLimit({ windowMs: 60_000, max: 30, key: (req) => `perf:${req.ip}` });

  r.post(
    "/",
    limiter,
    ah(async (req, res) => {
      const b = req.body ?? {};
      const route = String(b.route ?? "").slice(0, 60);
      if (!route) return void res.status(204).end();
      const header = req.headers.authorization || "";
      const user = header.startsWith("Bearer ") ? await userFromToken(header.slice(7).trim()).catch(() => null) : null;
      const moves: Record<string, number> = {};
      if (b.moves && typeof b.moves === "object")
        for (const [k, v] of Object.entries(b.moves as Record<string, unknown>).slice(0, 10)) moves[String(k).slice(0, 20)] = int(v, 5000);
      const axis: Record<string, string> = {};
      if (b.axis && typeof b.axis === "object")
        for (const [k, v] of Object.entries(b.axis as Record<string, unknown>).slice(0, 10)) axis[String(k).slice(0, 20)] = v === "x" ? "x" : "y";
      const standalone = b.standalone === true;
      await q(
        `insert into perf_events (user_id, route, from_route, device, standalone, swipe, max_shift, max_frame, vp_change, detail)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          user?.id ?? null,
          route,
          String(b.from ?? "").slice(0, 60),
          deviceOf(String(req.get("user-agent") ?? ""), standalone),
          standalone,
          b.swipe === true,
          int(b.maxShift, 5000),
          int(b.maxFrame, 60000),
          int(b.vpChange, 3000),
          JSON.stringify({ moves, axis, trace: String(b.trace ?? "").slice(0, 300), planned: b.planned === true, v: int(b.v, 9), w: int(b.w, 5000), h: int(b.h, 5000), slow: int(b.slow, 500), frames: int(b.frames, 1000), admin: user ? isAdminEmail(user.email) : false }),
        ]
      );
      if (Date.now() - cleaned > 6 * 3600_000) {
        cleaned = Date.now();
        void q("delete from perf_events where at < now() - interval '14 days'").catch(() => {});
      }
      res.status(204).end();
    })
  );

  r.get(
    "/admin",
    requireUser,
    requireAdmin,
    ah(async (req, res) => {
      const days = req.query.days === "1" ? 1 : 7;
      const groups = await q(
        `select route, device, count(*)::int as n,
                count(*) filter (where max_shift > 4 and not swipe and coalesce((detail->>'planned')::boolean, false) = false)::int as shakes,
                count(*) filter (where max_frame > 120)::int as freezes,
                count(*) filter (where vp_change > 8)::int as vp,
                max(max_shift)::int as worst_shift, max(max_frame)::int as worst_frame, max(at) as last
         from perf_events where at > now() - make_interval(days => $1)
         group by route, device order by n desc, last desc limit 60`,
        [days]
      );
      const recent = await q(
        `select id, at, route, from_route, device, swipe, max_shift, max_frame, vp_change, detail
         from perf_events where at > now() - make_interval(days => $1) order by at desc limit 40`,
        [days]
      );
      const [tot] = await q<{ n: number; users: number }>(
        "select count(*)::int as n, count(distinct user_id)::int as users from perf_events where at > now() - make_interval(days => $1)",
        [days]
      );
      res.json({ groups, recent, total: tot?.n ?? 0, users: tot?.users ?? 0 });
    })
  );

  r.delete(
    "/admin",
    requireUser,
    requireAdmin,
    ah(async (_req, res) => {
      await q("delete from perf_events");
      res.json({ ok: true });
    })
  );
  return r;
}
