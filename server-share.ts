/**
 * Share a chat by link: /s/<shareId> shows a read-only snapshot (messages up to the moment it was shared).
 * Uploaded files are never included; generated images/videos are (they are already public by unguessable id).
 */
import express from "express";
import type { Router } from "express";
import { randomBytes } from "crypto";
import { requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError, rateLimit, UUID_RE } from "./server-http.ts";

const SHARE_RE = /^[A-Za-z0-9_-]{10,40}$/;
const newShareId = () => randomBytes(12).toString("base64url");

export function shareRouter(): Router {
  const r = express.Router();
  const publicLimit = rateLimit({ windowMs: 60_000, max: 60, key: (req) => `share:${req.ip}` });

  // Public snapshot.
  r.get(
    "/share/:sid",
    publicLimit,
    ah(async (req, res) => {
      if (!SHARE_RE.test(req.params.sid)) throw new HttpError(404, "Tapılmadı.");
      const conv = await one<{ id: string; title: string; shared_at: string }>(
        "select id, title, shared_at from conversations where share_id = $1",
        [req.params.sid]
      );
      if (!conv) throw new HttpError(404, "Bu link artıq aktiv deyil.");
      const rows = await q<{ id: string; role: string; kind: string; content: string; media_url: string | null; meta: Record<string, unknown> | null; created_at: string }>(
        `select id, role, kind, content, media_url, meta, created_at from messages
          where conversation_id = $1 and created_at <= $2 order by created_at asc limit 500`,
        [conv.id, conv.shared_at]
      );
      const messages = rows.map((m) => ({
        id: m.id,
        role: m.role,
        kind: m.kind,
        content: m.content,
        media_url: m.role === "assistant" ? m.media_url : null,
        meta: {
          ...(m.meta?.sources ? { sources: m.meta.sources } : {}),
          ...(m.role === "user" && m.meta?.fileName ? { sharedFile: true } : {}),
        },
        created_at: m.created_at,
      }));
      res.set("Cache-Control", "no-store").json({ title: conv.title, sharedAt: conv.shared_at, messages });
    })
  );

  // Owner: create/refresh the link (snapshot moves to "now") or stop sharing.
  r.post(
    "/conversations/:id/share",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(404, "Söhbət tapılmadı.");
      const row = await one<{ share_id: string }>(
        `update conversations set share_id = coalesce(share_id, $3), shared_at = now()
          where id = $1 and user_id = $2 returning share_id`,
        [req.params.id, req.user!.id, newShareId()]
      );
      if (!row) throw new HttpError(404, "Söhbət tapılmadı.");
      res.json({ shareId: row.share_id, url: `${req.protocol}://${req.get("host")}/s/${row.share_id}` });
    })
  );

  r.get(
    "/conversations/:id/share",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(404, "Söhbət tapılmadı.");
      const row = await one<{ share_id: string | null; shared_at: string | null }>(
        "select share_id, shared_at from conversations where id = $1 and user_id = $2",
        [req.params.id, req.user!.id]
      );
      if (!row) throw new HttpError(404, "Söhbət tapılmadı.");
      res.json(row.share_id ? { shareId: row.share_id, sharedAt: row.shared_at, url: `${req.protocol}://${req.get("host")}/s/${row.share_id}` } : { shareId: null });
    })
  );

  r.delete(
    "/conversations/:id/share",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(404, "Söhbət tapılmadı.");
      await q("update conversations set share_id = null, shared_at = null where id = $1 and user_id = $2", [req.params.id, req.user!.id]);
      res.json({ ok: true });
    })
  );

  return r;
}
