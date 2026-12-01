/**
 * Support inbox: public contact form (landing page, Settings → Support) → admin "Müraciətlər" tab.
 * Public + rate-limited + honeypot. Messages are stored only so the admin can reply by e-mail.
 */
import express from "express";
import type { Router } from "express";
import { requireAdmin, requireUser, userFromToken } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError, rateLimit, UUID_RE } from "./server-http.ts";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface SupportMessage {
  id: string;
  user_id: string | null;
  email: string;
  message: string;
  page: string;
  status: "new" | "done";
  created_at: string;
}

export const supportUnread = async () =>
  Number((await one<{ n: string }>("select count(*)::text as n from support_messages where status = 'new'"))?.n ?? 0);

export function supportRouter(): Router {
  const r = express.Router();
  const limiter = rateLimit({ windowMs: 60 * 60_000, max: 5, key: (req) => `support:${req.ip}` });

  r.post(
    "/",
    limiter,
    ah(async (req, res) => {
      // Honeypot: real people never see/fill the "website" field. Pretend success for bots.
      if (String(req.body?.website ?? "").trim()) return res.json({ ok: true });
      const email = String(req.body?.email ?? "").trim().toLowerCase().slice(0, 160);
      const message = String(req.body?.message ?? "").trim().slice(0, 4000);
      const page = String(req.body?.page ?? "").slice(0, 200);
      if (!EMAIL_RE.test(email)) throw new HttpError(400, "Düzgün e-poçt ünvanı daxil edin.");
      if (message.length < 5) throw new HttpError(400, "Mesaj çox qısadır.");
      const header = req.headers.authorization || "";
      const user = header.startsWith("Bearer ") ? await userFromToken(header.slice(7).trim()).catch(() => null) : null;
      const recent = await one<{ n: string }>(
        "select count(*)::text as n from support_messages where created_at > now() - interval '1 day'"
      );
      if (Number(recent?.n ?? 0) > 500) throw new HttpError(429, "Hazırda çox müraciət var. Bir az sonra yenidən yazın.");
      await q("insert into support_messages (user_id, email, message, page) values ($1, $2, $3, $4)", [
        user?.id ?? null,
        email,
        message,
        page,
      ]);
      res.status(201).json({ ok: true });
    })
  );

  r.get(
    "/admin",
    requireUser,
    requireAdmin,
    ah(async (_req: AuthedRequest, res) => {
      const items = await q<SupportMessage>(
        `select id, user_id, email, message, page, status, created_at from support_messages
         order by (status = 'new') desc, created_at desc limit 200`
      );
      res.json({ items, unread: await supportUnread() });
    })
  );

  r.patch(
    "/admin/:id",
    requireUser,
    requireAdmin,
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(400, "Yanlış ID.");
      const status = req.body?.status === "done" ? "done" : "new";
      await q("update support_messages set status = $1 where id = $2", [status, req.params.id]);
      res.json({ ok: true });
    })
  );

  r.delete(
    "/admin/:id",
    requireUser,
    requireAdmin,
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(400, "Yanlış ID.");
      await q("delete from support_messages where id = $1", [req.params.id]);
      res.json({ ok: true });
    })
  );

  return r;
}
