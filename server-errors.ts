/**
 * Error tracking (table error_reports lives in server-db.ts): server and browser errors are grouped by fingerprint in Postgres,
 * the admin gets a push notification the first time a new kind of error appears,
 * and Admin → Xətalar lists them with counts. Messages are redacted (no e-mails, tokens, keys).
 */
import crypto from "node:crypto";
import express from "express";
import type { Router } from "express";
import { config } from "./server-config.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError, rateLimit } from "./server-http.ts";
import { requireAdmin, requireUser, userFromToken } from "./server-auth.ts";
import { notify } from "./server-push.ts";


export function redact(s: string, max: number): string {
  return String(s ?? "")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
    .replace(/(key|token|secret|password|authorization|bearer)([=: ]+)[^&\s"']+/gi, "$1$2[gizli]")
    .replace(/\b(sk|pk|rk)[-_][A-Za-z0-9_-]{12,}/g, "[gizli]")
    .replace(/eyJ[\w-]{10,}\.[\w-]{10,}(\.[\w-]+)?/g, "[gizli]")
    .slice(0, max);
}

/** Strips ids and numbers so the same bug groups together. */
function fingerprintOf(source: string, message: string, stack: string): string {
  const firstFrame = (stack.split("\n").find((l) => /at |@/.test(l)) ?? "").replace(/[?#].*$/, "").replace(/:\d+:\d+/g, "");
  const norm = message.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, "<id>").replace(/\d+/g, "<n>");
  return crypto.createHash("sha256").update(`${source}|${norm}|${firstFrame}`).digest("hex").slice(0, 32);
}

let adminIds: string[] | null = null;
async function admins(): Promise<string[]> {
  if (adminIds) return adminIds;
  if (!config.adminEmails.length) return [];
  const rows = await q<{ id: string }>("select id from users where lower(email) = any($1)", [config.adminEmails]);
  adminIds = rows.map((r) => r.id);
  setTimeout(() => (adminIds = null), 10 * 60_000).unref?.();
  return adminIds;
}

export async function storeError(e: { source: "server" | "client"; message: string; stack?: string; url?: string; ua?: string; userId?: string | null }) {
  try {
    const message = redact(e.message || "Unknown error", 400);
    const stack = redact(e.stack ?? "", 2000);
    const fp = fingerprintOf(e.source, message, stack);
    const row = await one<{ count: number; resolved: boolean; inserted: boolean }>(
      `insert into error_reports (fingerprint, source, message, stack, url, user_agent, user_id)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (fingerprint) do update set
         count = error_reports.count + 1,
         users = error_reports.users + case when excluded.user_id is distinct from error_reports.user_id then 1 else 0 end,
         last_seen = now(), url = excluded.url, user_agent = excluded.user_agent, user_id = excluded.user_id,
         resolved = false
       returning count, (xmax = 0) as inserted, resolved`,
      [fp, e.source, message, stack, redact((e.url ?? "").replace(/[?#].*$/, ""), 300), (e.ua ?? "").slice(0, 200), e.userId ?? null]
    );
    // First time we see this kind of error (or it came back after "resolved"): tell the admin.
    if (row && (row.inserted || row.count === 10 || row.count === 100)) {
      const title = row.inserted ? `Yeni xəta (${e.source === "client" ? "sayt" : "server"})` : `Xəta təkrarlanır: ${row.count} dəfə`;
      for (const id of await admins()) void notify(id, title, message.slice(0, 140), "/#/settings/errors");
    }
  } catch {
    /* never let error tracking break anything */
  }
}

export function errorsRouter(): Router {
  const r = express.Router();
  const limiter = rateLimit({ windowMs: 60_000, max: 20, key: (req) => `err:${req.ip}` });

  // Browser reports (signed-in or not). Small, redacted, rate-limited.
  r.post(
    "/",
    limiter,
    ah(async (req, res) => {
      const b = req.body ?? {};
      const message = typeof b.message === "string" ? b.message : "";
      if (!message) throw new HttpError(400, "message required");
      // Noise from browser extensions / cancelled requests is not ours.
      if (/ResizeObserver loop|Script error\.?$|chrome-extension:|moz-extension:|AbortError|Load failed|NetworkError/i.test(`${message} ${b.stack ?? ""}`))
        return void res.status(204).end();
      const header = req.headers.authorization || "";
      const user = header.startsWith("Bearer ") ? await userFromToken(header.slice(7).trim()).catch(() => null) : null;
      await storeError({ source: "client", message, stack: typeof b.stack === "string" ? b.stack : "", url: typeof b.url === "string" ? b.url : "", ua: String(req.get("user-agent") ?? ""), userId: user?.id ?? null });
      res.status(204).end();
    })
  );

  r.get(
    "/",
    requireUser,
    requireAdmin,
    ah(async (req, res) => {
      const showResolved = req.query.resolved === "1";
      const rows = await q(
        `select id, source, message, stack, url, user_agent, count, users, resolved, first_seen, last_seen
         from error_reports where resolved = $1 order by last_seen desc limit 200`,
        [showResolved]
      );
      const [{ open, today }] = await q<{ open: number; today: number }>(
        "select count(*) filter (where not resolved)::int as open, count(*) filter (where last_seen >= now() - interval '24 hours' and not resolved)::int as today from error_reports"
      );
      res.json({ errors: rows, open, today });
    })
  );

  r.patch(
    "/:id",
    requireUser,
    requireAdmin,
    ah(async (req, res) => {
      await q("update error_reports set resolved = $1 where id = $2", [Boolean(req.body?.resolved), req.params.id]);
      res.json({ ok: true });
    })
  );

  r.delete(
    "/:id",
    requireUser,
    requireAdmin,
    ah(async (req, res) => {
      if (req.params.id === "resolved") await q("delete from error_reports where resolved");
      else await q("delete from error_reports where id = $1", [req.params.id]);
      res.json({ ok: true });
    })
  );
  return r;
}
