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
import { ERROR_FIXES } from "./server-fixes.ts";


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
    const prev = await one<{ resolved: boolean }>("select resolved from error_reports where fingerprint = $1", [fp]);
    const row = await one<{ id: string; count: number; resolved: boolean; inserted: boolean; last_notified: string | null }>(
      `insert into error_reports (fingerprint, source, message, stack, url, user_agent, user_id)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (fingerprint) do update set
         count = error_reports.count + 1,
         users = error_reports.users + case when excluded.user_id is distinct from error_reports.user_id then 1 else 0 end,
         last_seen = now(), url = excluded.url, user_agent = excluded.user_agent, user_id = excluded.user_id,
         reopened = error_reports.reopened + case when error_reports.resolved then 1 else 0 end,
         resolved = false, resolved_by = null, resolved_at = null
       returning id, count, (xmax = 0) as inserted, resolved, last_notified`,
      [fp, e.source, message, stack, redact((e.url ?? "").replace(/[?#].*$/, ""), 300), (e.ua ?? "").slice(0, 200), e.userId ?? null]
    );
    // First time we see this kind of error (or it came back after "resolved"): tell the admin.
    const back = Boolean(prev?.resolved);
    // New kind, a fixed one coming back, 10th/100th time — and any repeat once the last notice is ≥ 6 h old
    // (owner 2026-12-25 'hər hansı bir xətada bildiriş'; every single repeat would flood the phone).
    const stale = !row?.last_notified || Date.now() - new Date(row.last_notified).getTime() > 6 * 3600_000;
    if (row && (row.inserted || back || row.count === 10 || row.count === 100 || stale)) {
      const { notifyOn } = await import("./server-adminnotify.ts");
      if (await notifyOn("error")) {
        const title = row.inserted ? `Yeni xəta (${e.source === "client" ? "sayt" : "server"})` : back ? "Düzəlmiş xəta yenidən çıxdı" : `Xəta təkrarlanır: ${row.count} dəfə`;
        for (const id of await admins()) void notify(id, title, message.slice(0, 140), "/#/settings/errors");
        await q("update error_reports set last_notified = now() where id = $1", [row.id]);
      }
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
      if (/ResizeObserver loop|Script error\.?$|chrome-extension:|moz-extension:|AbortError|Load failed|NetworkError|Importing a module script failed|Failed to fetch dynamically imported module|error loading dynamically imported module/i.test(`${message} ${b.stack ?? ""}`))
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
        `select id, source, message, stack, url, user_agent, count, users, resolved, first_seen, last_seen,
                resolved_by, resolved_at, fix_note, reopened
         from error_reports where resolved = $1 order by ${showResolved ? "coalesce(resolved_at, last_seen)" : "last_seen"} desc limit 200`,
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
      const on = Boolean(req.body?.resolved);
      await q(
        "update error_reports set resolved = $1, resolved_by = case when $1 then 'admin' end, resolved_at = case when $1 then now() end where id = $2",
        [on, req.params.id]
      );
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

/**
 * Auto-close (owner 2026-12-25): (1) ERROR_FIXES rules — each key once, open errors seen before this boot whose
 * message contains the match turn green 'fix'; (2) quiet — open errors not seen for 3 days AND not since this
 * deploy turn green 'quiet'. Any new occurrence reopens them (storeError) with 'Yenidən çıxdı' + a push.
 */
export async function autoResolveErrors(bootAt: Date): Promise<void> {
  try {
    const row = await one<{ value: Record<string, string> }>("select value from settings where key = 'error_fixes'");
    const done = row?.value ?? {};
    let changed = false;
    for (const f of ERROR_FIXES) {
      if (done[f.key]) continue;
      await q(
        `update error_reports set resolved = true, resolved_by = 'fix', resolved_at = now(), fix_note = $2
         where not resolved and last_seen < $3 and strpos(lower(message), lower($1)) > 0`,
        [f.match, f.note, bootAt]
      );
      done[f.key] = new Date().toISOString();
      changed = true;
    }
    if (changed)
      await q(`insert into settings (key, value) values ('error_fixes', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(done)]);
    await q(
      `update error_reports set resolved = true, resolved_by = 'quiet', resolved_at = now()
       where not resolved and last_seen < now() - interval '3 days' and last_seen < $1`,
      [bootAt]
    );
  } catch {
    /* never break boot */
  }
}
