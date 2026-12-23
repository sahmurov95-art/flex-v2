/**
 * Showcase gallery: real Flex results the admin picked ("Nümunə et"), shown to everyone in image/video mode
 * and on the plans page. Only the admin's own results can be featured (never other users' content).
 */
import { ensureLite } from "./server-feed.ts";
import express from "express";
import type { Router } from "express";
import { requireAdmin, requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError, UUID_RE } from "./server-http.ts";
import { warmMedia } from "./server-media.ts";
import { guessCategory, SHOWCASE_CATS } from "./lib-showcase.ts";
import { shortName } from "./server-feed.ts";

export interface ShowcaseItem {
  id: string;
  message_id: string;
  kind: "image" | "video";
  media_url: string;
  prompt: string;
  meta: Record<string, unknown>;
  category: string;
}


export function showcaseRouter(): Router {
  const r = express.Router();

  // Public list (pricing page, empty image/video screens).
  r.get(
    "/",
    ah(async (req, res) => {
      const kind = req.query.kind === "image" || req.query.kind === "video" ? String(req.query.kind) : null;
      const items = await q<ShowcaseItem>(
        `select s.id, s.message_id, s.kind, coalesce(s.lite_url, s.media_url) as media_url, s.media_url as orig_url, (s.lite_url is null or (s.kind = 'video' and s.smooth = 0)) as needs_lite, s.lite_url is not null as has_lite,
                s.prompt, s.meta, s.category, s.popular, s.likes, s.comments, s.views, s.owner_id,
                case when s.owner_id is null then null else u.name end as author,
                case when s.owner_id is null then null else u.avatar_url end as author_avatar
         from showcase s left join users u on u.id = s.owner_id
         where s.status = 'live' and ($1::text is null or s.kind = $1)
           and (s.owner_id is null or exists (select 1 from messages m where m.id = s.message_id))
         order by s.sort desc, s.created_at desc limit 80`,
        [kind]
      );
      for (const it of items) {
        const x = it as ShowcaseItem & { orig_url?: string; needs_lite?: boolean; has_lite?: boolean };
        if (x.kind === "video" && x.needs_lite && x.orig_url) ensureLite(x.id, x.orig_url, x.message_id, Boolean(x.has_lite)); // light 60 fps copy for phones
        delete x.needs_lite;
        delete x.has_lite;
        if (!it.category) it.category = guessCategory(it.prompt);
        // fix items filed under "cars" by the old word match ("carpet" → car)
        else if (it.category === "cars" && guessCategory(it.prompt) !== "cars") {
          it.category = guessCategory(it.prompt);
          void q("update showcase set category = $2 where id = $1", [it.id, it.category]).catch(() => {});
        }
      }
      for (const it of items as Array<ShowcaseItem & { author?: string | null }>) if (it.author) it.author = shortName(it.author);
      for (const it of items) if (it.kind === "video") warmMedia(it.media_url);
      res.setHeader("Cache-Control", "public, max-age=60");
      res.json({ items });
    })
  );

  r.post(
    "/",
    requireUser,
    requireAdmin,
    ah(async (req: AuthedRequest, res) => {
      const messageId = String(req.body?.messageId ?? "");
      if (!UUID_RE.test(messageId)) throw new HttpError(400, "Yanlış sorğu.");
      const msg = await one<{ id: string; kind: string; media_url: string | null; conversation_id: string; created_at: string; meta: Record<string, unknown> }>(
        `select m.id, m.kind, m.media_url, m.conversation_id, m.created_at, m.meta from messages m
         join conversations c on c.id = m.conversation_id
         where m.id = $1 and c.user_id = $2 and m.role = 'assistant' and m.kind in ('image', 'video')`,
        [messageId, req.user!.id]
      );
      if (!msg?.media_url) throw new HttpError(404, "Yalnız öz şəkil və videolarınızı nümunə edə bilərsiniz.");
      // The prompt is the user turn right before the result.
      const prev = await one<{ content: string; meta: Record<string, unknown> }>(
        `select content, meta from messages where conversation_id = $1 and role = 'user' and created_at <= $2
         order by created_at desc limit 1`,
        [msg.conversation_id, msg.created_at]
      );
      const item = await one<ShowcaseItem>(
        `insert into showcase (message_id, kind, media_url, prompt, meta, category) values ($1, $2, $3, $4, $5, $6)
         on conflict (message_id) do update set prompt = excluded.prompt
         returning id, message_id, kind, media_url, prompt, meta, coalesce(category, $6) as category`,
        [
          msg.id,
          msg.kind,
          msg.media_url,
          (prev?.content ?? "").slice(0, 1000),
          JSON.stringify({ ...(prev?.meta ?? {}), ...(msg.meta ?? {}) }),
          guessCategory(prev?.content ?? ""),
        ]
      );
      res.json({ item });
    })
  );

  // Admin moves a featured result to another Explore tab.
  r.patch(
    "/by-message/:messageId",
    requireUser,
    requireAdmin,
    ah(async (req, res) => {
      if (!UUID_RE.test(req.params.messageId)) throw new HttpError(400, "Yanlış sorğu.");
      // Admin picks what shows on the Popular tab (owner 2026-12-22 'populyarda özüm seçim')
      if (typeof req.body?.popular === "boolean") {
        await q("update showcase set popular = $2 where message_id = $1", [req.params.messageId, req.body.popular]);
        return void res.json({ ok: true });
      }
      const cat = String(req.body?.category ?? "");
      if (!(SHOWCASE_CATS as readonly string[]).includes(cat)) throw new HttpError(400, "Yanlış sorğu.");
      await q("update showcase set category = $2 where message_id = $1", [req.params.messageId, cat]);
      res.json({ ok: true });
    })
  );

  r.delete(
    "/by-message/:messageId",
    requireUser,
    requireAdmin,
    ah(async (req, res) => {
      if (!UUID_RE.test(req.params.messageId)) throw new HttpError(400, "Yanlış sorğu.");
      await q("delete from showcase where message_id = $1", [req.params.messageId]);
      res.json({ ok: true });
    })
  );

  return r;
}
