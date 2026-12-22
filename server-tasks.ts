/**
 * Scheduled tasks: "every morning at 8 send me a news summary", "every Monday a marketing idea list".
 * A runner checks every minute for due tasks, asks Gemini (with Google Search when enabled), saves the answer
 * into the task's own chat and sends a notification.
 */
import express from "express";
import type { Router } from "express";
import { ai, CHAT_MODELS, errorText, IDENTITY_RULES } from "./server-ai.ts";
import { requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { budgetError, planOf, usageBudget } from "./server-billing.ts";
import type { UserRow } from "./server-auth.ts";
import { recordAiUsage } from "./server-costs.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError, UUID_RE } from "./server-http.ts";
import { notify } from "./server-push.ts";
import { addMessage } from "./server-store.ts";

type Schedule = "daily" | "weekdays" | "weekly" | "once";
const SCHEDULES: Schedule[] = ["daily", "weekdays", "weekly", "once"];

interface TaskRow {
  id: string;
  user_id: string;
  title: string;
  prompt: string;
  schedule: Schedule;
  hour: number;
  minute: number;
  weekday: number | null;
  tz: string;
  research: boolean;
  enabled: boolean;
  conversation_id: string | null;
  last_run_at: string | null;
  last_error: string | null;
  next_run_at: string | null;
}

/* ------------------------------------------------------------ time zones */

const validTz = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/** Parts of an instant as seen in a time zone. */
function zoned(ts: number, tz: string) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
  });
  const p = Object.fromEntries(f.formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  return {
    y: +p.year,
    m: +p.month,
    d: +p.day,
    h: +p.hour,
    mi: +p.minute,
    s: +p.second,
    wd: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday),
  };
}

/** Local wall time in `tz` → UTC timestamp. */
function zonedToUtc(y: number, m: number, d: number, h: number, mi: number, tz: string): number {
  let guess = Date.UTC(y, m - 1, d, h, mi);
  for (let i = 0; i < 2; i++) {
    const z = zoned(guess, tz);
    const asUtc = Date.UTC(z.y, z.m - 1, z.d, z.h, z.mi, z.s);
    guess += Date.UTC(y, m - 1, d, h, mi) - asUtc;
  }
  return guess;
}

/** Next run strictly after `after` (ms). null for a "once" task that already ran. */
export function nextRun(t: Pick<TaskRow, "schedule" | "hour" | "minute" | "weekday" | "tz">, after: number, ranOnce = false): number | null {
  if (t.schedule === "once" && ranOnce) return null;
  const now = zoned(after, t.tz);
  for (let add = 0; add < 9; add++) {
    const base = new Date(Date.UTC(now.y, now.m - 1, now.d + add));
    const ts = zonedToUtc(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), t.hour, t.minute, t.tz);
    if (ts <= after) continue;
    const wd = zoned(ts, t.tz).wd;
    if (t.schedule === "weekdays" && (wd === 0 || wd === 6)) continue;
    if (t.schedule === "weekly" && wd !== (t.weekday ?? 1)) continue;
    return ts;
  }
  return null;
}

/* ------------------------------------------------------------ running */

async function runTask(t: TaskRow): Promise<void> {
  const user = await one<UserRow>("select * from users where id = $1", [t.user_id]);
  if (!user || user.banned) return;
  // Scheduled runs use the same 5-hour/week/month caps as chat (no free AI past the limit).
  const budget = await usageBudget(user);
  if (budget.state === "over") {
    await q("update scheduled_tasks set last_error = $1 where id = $2", [budgetError(budget).message, t.id]);
    return;
  }
  const model = CHAT_MODELS["flex-flash"].id;
  const local = zoned(Date.now(), t.tz);
  const today = `${local.y}-${String(local.m).padStart(2, "0")}-${String(local.d).padStart(2, "0")}`;
  try {
    const res = await ai().models.generateContent({
      model,
      contents: [{ role: "user", parts: [{ text: t.prompt }] }],
      config: {
        systemInstruction:
          `You are Flex running a scheduled task "${t.title}" for ${user.name || "the user"}. Today is ${today} (${t.tz}). ` +
          `Do the task now and reply with the finished result only (no questions back — make reasonable choices). ` +
          `Use Markdown, keep it scannable. Answer in the language of the task text.\n${IDENTITY_RULES}`,
        ...(t.research ? { tools: [{ googleSearch: {} }] } : {}),
        abortSignal: AbortSignal.timeout(120_000),
      },
    });
    const u = res.usageMetadata;
    recordAiUsage({ kind: "chat", model, input: u?.promptTokenCount ?? 0, output: u?.candidatesTokenCount ?? 0, userId: t.user_id });
    const text = (res.text ?? "").trim() || "—";
    const sources = (res.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [])
      .filter((g) => g.web?.uri)
      .slice(0, 8)
      .map((g) => ({ url: g.web!.uri!, title: g.web!.title || g.web!.uri! }));

    let convId = t.conversation_id;
    if (convId && !(await one("select 1 from conversations where id = $1 and user_id = $2", [convId, t.user_id]))) convId = null;
    if (!convId) {
      const c = await one<{ id: string }>("insert into conversations (user_id, title) values ($1, $2) returning id", [t.user_id, `⏰ ${t.title}`.slice(0, 120)]);
      convId = c!.id;
      await q("update scheduled_tasks set conversation_id = $1 where id = $2", [convId, t.id]);
    }
    await addMessage(convId, { role: "user", content: `⏰ ${t.title} · ${today}`, meta: { scheduled: t.id } });
    await addMessage(convId, { role: "assistant", content: text, meta: { model: "flex-flash", scheduled: t.id, ...(sources.length ? { sources } : {}) } });
    await q("update scheduled_tasks set last_run_at = now(), last_error = null where id = $1", [t.id]);
    const preview = text.replace(/[#*_`>|-]/g, "").replace(/\s+/g, " ").trim().slice(0, 140);
    await notify(t.user_id, `⏰ ${t.title}`, preview, `/#/c/${convId}`);
  } catch (err) {
    const msg = errorText(err).slice(0, 300);
    await q("update scheduled_tasks set last_error = $1 where id = $2", [msg, t.id]);
    console.warn(`[tasks] ${t.id} failed: ${msg.slice(0, 160)}`);
  }
}

let ticking = false;
async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    const due = await q<TaskRow>("select * from scheduled_tasks where enabled and next_run_at is not null and next_run_at <= now() order by next_run_at limit 5");
    for (const t of due) {
      // Claim it (moves next_run_at forward first, so two servers never run the same task twice).
      const next = nextRun(t, Date.now(), true);
      const claimed = await one(
        "update scheduled_tasks set next_run_at = $1, enabled = $2 where id = $3 and next_run_at = $4 returning id",
        [next ? new Date(next).toISOString() : null, next !== null, t.id, t.next_run_at]
      );
      if (claimed) await runTask(t);
    }
  } catch (err) {
    console.warn("[tasks] tick failed:", errorText(err).slice(0, 200));
  } finally {
    ticking = false;
  }
}

export function startTaskRunner(): void {
  setTimeout(tick, 15_000);
  setInterval(tick, 60_000).unref();
}

/* ------------------------------------------------------------ API */

const publicTask = (t: TaskRow) => ({
  id: t.id,
  title: t.title,
  prompt: t.prompt,
  schedule: t.schedule,
  hour: t.hour,
  minute: t.minute,
  weekday: t.weekday,
  tz: t.tz,
  research: t.research,
  enabled: t.enabled,
  conversationId: t.conversation_id,
  lastRunAt: t.last_run_at,
  lastError: t.last_error,
  nextRunAt: t.next_run_at,
});

function parseBody(b: Record<string, unknown>, prev?: TaskRow) {
  const title = String(b.title ?? prev?.title ?? "").trim().slice(0, 80);
  const prompt = String(b.prompt ?? prev?.prompt ?? "").trim().slice(0, 4000);
  const schedule = (SCHEDULES.includes(b.schedule as Schedule) ? b.schedule : prev?.schedule ?? "daily") as Schedule;
  const hour = Math.min(23, Math.max(0, Number(b.hour ?? prev?.hour ?? 9) | 0));
  const minute = Math.min(59, Math.max(0, Number(b.minute ?? prev?.minute ?? 0) | 0));
  const weekday = schedule === "weekly" ? Math.min(6, Math.max(0, Number(b.weekday ?? prev?.weekday ?? 1) | 0)) : null;
  const tzIn = String(b.tz ?? prev?.tz ?? "Asia/Baku");
  const tz = validTz(tzIn) ? tzIn : "Asia/Baku";
  const research = b.research !== undefined ? Boolean(b.research) : prev?.research ?? true;
  const enabled = b.enabled !== undefined ? Boolean(b.enabled) : prev?.enabled ?? true;
  if (!title) throw new HttpError(400, "Tapşırığın adını yazın.");
  if (prompt.length < 5) throw new HttpError(400, "Flex nə etməlidir? Tapşırığı yazın.");
  return { title, prompt, schedule, hour, minute, weekday, tz, research, enabled };
}

export function tasksRouter(): Router {
  const r = express.Router();
  r.use(requireUser);

  r.get(
    "/",
    ah(async (req: AuthedRequest, res) => {
      const rows = await q<TaskRow>("select * from scheduled_tasks where user_id = $1 order by created_at asc", [req.user!.id]);
      const plan = await planOf(req.user!);
      res.json({ tasks: rows.map(publicTask), limit: plan.id === "free" ? 1 : 20 });
    })
  );

  r.post(
    "/",
    ah(async (req: AuthedRequest, res) => {
      const plan = await planOf(req.user!);
      const limit = plan.id === "free" ? 1 : 20;
      const n = await one<{ n: number }>("select count(*)::int as n from scheduled_tasks where user_id = $1", [req.user!.id]);
      if ((n?.n ?? 0) >= limit)
        throw new HttpError(403, plan.id === "free" ? "Pulsuz planda 1 tapşırıq olur. Daha çoxu üçün Plus-a keçin." : "Tapşırıq limiti dolub.", "PLAN_REQUIRED");
      const v = parseBody(req.body ?? {});
      const next = v.enabled ? nextRun(v, Date.now()) : null;
      const row = await one<TaskRow>(
        `insert into scheduled_tasks (user_id, title, prompt, schedule, hour, minute, weekday, tz, research, enabled, next_run_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`,
        [req.user!.id, v.title, v.prompt, v.schedule, v.hour, v.minute, v.weekday, v.tz, v.research, v.enabled, next ? new Date(next).toISOString() : null]
      );
      res.status(201).json({ task: publicTask(row!) });
    })
  );

  r.patch(
    "/:id",
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(404, "Tapşırıq tapılmadı.");
      const prev = await one<TaskRow>("select * from scheduled_tasks where id = $1 and user_id = $2", [req.params.id, req.user!.id]);
      if (!prev) throw new HttpError(404, "Tapşırıq tapılmadı.");
      const v = parseBody(req.body ?? {}, prev);
      const next = v.enabled ? nextRun(v, Date.now()) : null;
      const row = await one<TaskRow>(
        `update scheduled_tasks set title=$1, prompt=$2, schedule=$3, hour=$4, minute=$5, weekday=$6, tz=$7, research=$8, enabled=$9, next_run_at=$10
          where id = $11 returning *`,
        [v.title, v.prompt, v.schedule, v.hour, v.minute, v.weekday, v.tz, v.research, v.enabled, next ? new Date(next).toISOString() : null, prev.id]
      );
      res.json({ task: publicTask(row!) });
    })
  );

  r.post(
    "/:id/run",
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(404, "Tapşırıq tapılmadı.");
      const t = await one<TaskRow>("select * from scheduled_tasks where id = $1 and user_id = $2", [req.params.id, req.user!.id]);
      if (!t) throw new HttpError(404, "Tapşırıq tapılmadı.");
      await runTask(t);
      const row = await one<TaskRow>("select * from scheduled_tasks where id = $1", [t.id]);
      if (row?.last_error) throw new HttpError(502, "Tapşırıq işləmədi: " + row.last_error.slice(0, 120));
      res.json({ task: publicTask(row!) });
    })
  );

  r.delete(
    "/:id",
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(404, "Tapşırıq tapılmadı.");
      await q("delete from scheduled_tasks where id = $1 and user_id = $2", [req.params.id, req.user!.id]);
      res.json({ ok: true });
    })
  );

  return r;
}
