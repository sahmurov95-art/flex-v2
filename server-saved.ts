/**
 * Saved snippets ("Yadda saxla"): the user pins any text from a chat — a whole message or just a selected part —
 * and finds it later on the Saved page (#/saved), with a jump back to the message.
 * A saved snippet keeps its own copy of the text, so it survives even if the chat is deleted later.
 */
import express from "express";
import type { Router } from "express";
import { requireUser } from "./server-auth.ts";
import { ah, HttpError, rateLimit, UUID_RE } from "./server-http.ts";
import { q } from "./server-db.ts";

const MAX_TEXT = 6000;
const MAX_ITEMS = 1000;

export function savedRouter(): Router {
  const r = express.Router();
  r.use(requireUser);

  r.get(
    "/",
    ah(async (req, res) => {
      const rows = await q(
        `select s.id, s.text, s.conversation_id as "conversationId", s.message_id as "messageId", s.created_at as "createdAt",
                c.title as "chatTitle"
           from saved_items s left join conversations c on c.id = s.conversation_id and c.user_id = s.user_id
          where s.user_id = $1 order by s.created_at desc limit ${MAX_ITEMS}`,
        [req.user!.id]
      );
      res.json({ items: rows });
    })
  );

  r.post(
    "/",
    rateLimit({ windowMs: 60_000, max: 60, key: (req) => `saved:${req.ip}` }),
    express.json({ limit: "64kb" }),
    ah(async (req, res) => {
      const text = String(req.body?.text ?? "").trim().slice(0, MAX_TEXT);
      if (!text) throw new HttpError(400, "Boş ola bilməz.");
      const conv = typeof req.body?.conversationId === "string" && UUID_RE.test(req.body.conversationId) ? req.body.conversationId : null;
      const msg = typeof req.body?.messageId === "string" && UUID_RE.test(req.body.messageId) ? req.body.messageId : null;
      // Only link chats that belong to this user.
      const owned = conv ? (await q("select 1 from conversations where id = $1 and user_id = $2", [conv, req.user!.id])).length > 0 : false;
      const [{ n }] = await q<{ n: number }>("select count(*)::int as n from saved_items where user_id = $1", [req.user!.id]);
      if (n >= MAX_ITEMS) throw new HttpError(400, "Yadda saxlananların limiti dolub. Köhnələrdən bəzilərini sil.");
      // The same text from the same message isn't saved twice.
      const dup = await q<{ id: string }>(
        "select id from saved_items where user_id = $1 and text = $2 and coalesce(message_id::text,'') = coalesce($3::text,'') limit 1",
        [req.user!.id, text, owned ? msg : null]
      );
      if (dup.length) return res.json({ id: dup[0].id, duplicate: true });
      const [row] = await q<{ id: string }>(
        "insert into saved_items (user_id, conversation_id, message_id, text) values ($1, $2, $3, $4) returning id",
        [req.user!.id, owned ? conv : null, owned ? msg : null, text]
      );
      res.json({ id: row.id });
    })
  );

  r.delete(
    "/:id",
    ah(async (req, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(404, "Tapılmadı.");
      await q("delete from saved_items where id = $1 and user_id = $2", [req.params.id, req.user!.id]);
      res.json({ ok: true });
    })
  );
  return r;
}
