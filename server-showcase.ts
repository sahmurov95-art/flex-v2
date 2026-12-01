/**
 * Showcase gallery: real Flex results the admin picked ("Nümunə et"), shown to everyone in image/video mode
 * and on the plans page. Only the admin's own results can be featured (never other users' content).
 */
import express from "express";
import type { Router } from "express";
import { requireAdmin, requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError, UUID_RE } from "./server-http.ts";

export interface ShowcaseItem {
  id: string;
  message_id: string;
  kind: "image" | "video";
  media_url: string;
  prompt: string;
  meta: Record<string, unknown>;
}

export function showcaseRouter(): Router {
  const r = express.Router();

  // Public list (pricing page, empty image/video screens).
  r.get(
    "/",
    ah(async (req, res) => {
      const kind = req.query.kind === "image" || req.query.kind === "video" ? String(req.query.kind) : null;
      const items = await q<ShowcaseItem>(
        `select id, message_id, kind, media_url, prompt, meta from showcase
         where ($1::text is null or kind = $1) order by sort desc, created_at desc limit 24`,
        [kind]
      );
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
        `insert into showcase (message_id, kind, media_url, prompt, meta) values ($1, $2, $3, $4, $5)
         on conflict (message_id) do update set prompt = excluded.prompt
         returning id, message_id, kind, media_url, prompt, meta`,
        [msg.id, msg.kind, msg.media_url, (prev?.content ?? "").slice(0, 1000), JSON.stringify({ ...(prev?.meta ?? {}), ...(msg.meta ?? {}) })]
      );
      res.json({ item });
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
