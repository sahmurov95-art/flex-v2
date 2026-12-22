/**
 * Explore video feed (owner 2026-12-22 'TikTok kimi: bəyən, rəy, insanlar düzəltdiyi videoları paylaşsın').
 * Posts live in the showcase table: admin items (owner_id null) + videos users chose to share themselves
 * (owner_id = user). A user's share is NEVER public by itself: it waits as 'pending' until the admin approves
 * it (rule: never show one user's content to others without review). Likes and comments are per post.
 */
import express from "express";
import type { Router } from "express";
import { requireAdmin, requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { isAdminEmail } from "./server-config.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError, rateLimit, UUID_RE } from "./server-http.ts";
import { guessCategory } from "./lib-showcase.ts";
import { notifyAdmins } from "./server-adminnotify.ts";

/** "Şərif Şahmurov" → "Şərif Ş." — a post shows the author's first name only. */
export const shortName = (name: string | null | undefined) => {
  const p = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!p.length) return "Flex";
  return p.length > 1 ? `${p[0]} ${p[1][0]}.` : p[0];
};

export function feedRouter(): Router {
  const r = express.Router();
  const uid = (req: AuthedRequest) => req.user!.id;
  const admin = (req: AuthedRequest) => isAdminEmail(req.user!.email);
  const checkId = (id: string) => {
    if (!UUID_RE.test(id)) throw new HttpError(400, "Yanlış sorğu.");
  };
  const shareLimiter = rateLimit({ windowMs: 24 * 3600_000, max: 20, key: (req) => `feedshare:${(req as AuthedRequest).user!.id}` });
  const commentLimiter = rateLimit({ windowMs: 60_000, max: 8, key: (req) => `feedcm:${(req as AuthedRequest).user!.id}` });
  const likeLimiter = rateLimit({ windowMs: 60_000, max: 60, key: (req) => `feedlike:${(req as AuthedRequest).user!.id}` });

  // Share one of my own videos to Explore → pending review (admin's own shares go live at once).
  r.post(
    "/share",
    requireUser,
    shareLimiter,
    ah(async (req: AuthedRequest, res) => {
      const messageId = String(req.body?.messageId ?? "");
      checkId(messageId);
      const msg = await one<{ id: string; kind: string; media_url: string | null; conversation_id: string; created_at: string; meta: Record<string, unknown> }>(
        `select m.id, m.kind, m.media_url, m.conversation_id, m.created_at, m.meta from messages m
         join conversations c on c.id = m.conversation_id
         where m.id = $1 and c.user_id = $2 and m.role = 'assistant' and m.kind = 'video'`,
        [messageId, uid(req)]
      );
      if (!msg?.media_url) throw new HttpError(404, "Yalnız öz videolarınızı paylaşa bilərsiniz.");
      const prev = await one<{ content: string }>(
        `select content from messages where conversation_id = $1 and role = 'user' and created_at <= $2 order by created_at desc limit 1`,
        [msg.conversation_id, msg.created_at]
      );
      const prompt = (prev?.content ?? "").slice(0, 1000);
      const status = admin(req) ? "live" : "pending";
      const row = await one<{ status: string }>(
        `insert into showcase (message_id, kind, media_url, prompt, meta, category, owner_id, status)
         values ($1, 'video', $2, $3, $4, $5, $6, $7)
         on conflict (message_id) do update set status = case when showcase.status = 'rejected' then excluded.status else showcase.status end
         returning status`,
        [msg.id, msg.media_url, prompt, JSON.stringify({ aspectRatio: msg.meta?.aspectRatio ?? null }), guessCategory(prompt), admin(req) ? null : uid(req), status]
      );
      if (row?.status === "pending") void notifyAdmins("Yeni paylaşım gözləyir", prompt.slice(0, 80) || "Video", "/#/explore");
      res.json({ status: row?.status ?? status });
    })
  );

  // Take my post down (admin: any post).
  r.delete(
    "/share/:messageId",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      checkId(req.params.messageId);
      await q(`delete from showcase where message_id = $1 and ($2::boolean or owner_id = $3)`, [req.params.messageId, admin(req), uid(req)]);
      res.json({ ok: true });
    })
  );

  // My shares and the posts I liked (for button states).
  r.get(
    "/me",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const shared = await q<{ message_id: string; status: string }>(`select message_id, status from showcase where owner_id = $1`, [uid(req)]);
      const liked = await q<{ message_id: string }>(`select message_id from feed_likes where user_id = $1 order by created_at desc limit 2000`, [uid(req)]);
      res.json({ shared, liked: liked.map((x) => x.message_id) });
    })
  );

  r.post(
    "/like/:messageId",
    requireUser,
    likeLimiter,
    ah(async (req: AuthedRequest, res) => {
      checkId(req.params.messageId);
      const on = req.body?.on !== false;
      const post = await one<{ id: string }>(`select id from showcase where message_id = $1 and status = 'live'`, [req.params.messageId]);
      if (!post) throw new HttpError(404, "Paylaşım tapılmadı.");
      const changed = on
        ? await q(`insert into feed_likes (message_id, user_id) values ($1, $2) on conflict do nothing returning 1`, [req.params.messageId, uid(req)])
        : await q(`delete from feed_likes where message_id = $1 and user_id = $2 returning 1`, [req.params.messageId, uid(req)]);
      if (changed.length) await q(`update showcase set likes = greatest(0, likes + $2) where message_id = $1`, [req.params.messageId, on ? 1 : -1]);
      const row = await one<{ likes: number }>(`select likes from showcase where message_id = $1`, [req.params.messageId]);
      res.json({ likes: row?.likes ?? 0, on });
    })
  );

  r.get(
    "/comments/:messageId",
    ah(async (req, res) => {
      checkId(req.params.messageId);
      const rows = await q<{ id: string; text: string; created_at: string; name: string; user_id: string | null; avatar_url: string | null }>(
        `select c.id, c.text, c.created_at, u.name, u.avatar_url, c.user_id from feed_comments c left join users u on u.id = c.user_id
         where c.message_id = $1 and not c.hidden order by c.created_at desc limit 200`,
        [req.params.messageId]
      );
      res.json({ items: rows.map((x) => ({ id: x.id, text: x.text, at: x.created_at, name: shortName(x.name), avatar: x.avatar_url, userId: x.user_id })) });
    })
  );

  r.post(
    "/comments/:messageId",
    requireUser,
    commentLimiter,
    ah(async (req: AuthedRequest, res) => {
      checkId(req.params.messageId);
      const text = String(req.body?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
      if (!text) throw new HttpError(400, "Rəy boşdur.");
      const post = await one<{ id: string }>(`select id from showcase where message_id = $1 and status = 'live'`, [req.params.messageId]);
      if (!post) throw new HttpError(404, "Paylaşım tapılmadı.");
      const row = await one<{ id: string; created_at: string }>(
        `insert into feed_comments (message_id, user_id, text) values ($1, $2, $3) returning id, created_at`,
        [req.params.messageId, uid(req), text]
      );
      await q(`update showcase set comments = comments + 1 where message_id = $1`, [req.params.messageId]);
      const u = await one<{ name: string; avatar_url: string | null }>(`select name, avatar_url from users where id = $1`, [uid(req)]);
      res.json({ item: { id: row!.id, text, at: row!.created_at, name: shortName(u?.name), avatar: u?.avatar_url ?? null, userId: uid(req) } });
    })
  );

  r.delete(
    "/comments/:id",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      checkId(req.params.id);
      const gone = await one<{ message_id: string }>(
        `delete from feed_comments where id = $1 and ($2::boolean or user_id = $3) returning message_id`,
        [req.params.id, admin(req), uid(req)]
      );
      if (gone) await q(`update showcase set comments = greatest(0, comments - 1) where message_id = $1`, [gone.message_id]);
      res.json({ ok: true });
    })
  );

  // Report a comment — hidden after 3 different reports; the admin hears about every report.
  r.post(
    "/comments/:id/report",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      checkId(req.params.id);
      const ok = await q(`insert into feed_reports (comment_id, user_id) values ($1, $2) on conflict do nothing returning 1`, [req.params.id, uid(req)]);
      if (ok.length) {
        const c = await one<{ text: string; message_id: string; n: number }>(
          `update feed_comments set hidden = (select count(*) from feed_reports where comment_id = $1) >= 3 where id = $1
           returning text, message_id, (select count(*)::int from feed_reports where comment_id = $1) as n`,
          [req.params.id]
        );
        if (c) {
          if (c.n >= 3) await q(`update showcase set comments = greatest(0, comments - 1) where message_id = $1`, [c.message_id]);
          void notifyAdmins("Rəy şikayəti", c.text.slice(0, 80), "/#/explore");
        }
      }
      res.json({ ok: true });
    })
  );

  // Admin review queue.
  r.get(
    "/pending",
    requireUser,
    requireAdmin,
    ah(async (_req, res) => {
      const items = await q(
        `select s.id, s.message_id, s.kind, s.media_url, s.prompt, s.meta, s.category, u.name as author
         from showcase s left join users u on u.id = s.owner_id where s.status = 'pending' order by s.created_at desc limit 100`
      );
      res.json({ items });
    })
  );

  r.post(
    "/review/:messageId",
    requireUser,
    requireAdmin,
    ah(async (req, res) => {
      checkId(req.params.messageId);
      await q(`update showcase set status = $2 where message_id = $1`, [req.params.messageId, req.body?.approve ? "live" : "rejected"]);
      res.json({ ok: true });
    })
  );

  return r;
}
