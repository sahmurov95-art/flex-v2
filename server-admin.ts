import express from "express";
import type { Router } from "express";
import { requireAdmin, requireUser } from "./server-auth.ts";
import { isAdminEmail } from "./server-config.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError, UUID_RE } from "./server-http.ts";
import { getSettings, saveSettings } from "./server-settings.ts";
import { makeVoiceToken } from "./server-v1.ts";
import { createApiKey, generateAnswer, getProfile, listApiKeys, revokeApiKey, saveProfile } from "./server-v1.ts";
import { systemReport } from "./server-system.ts";
import { costReport, freeUsersMonthCostUsd, markPaid, paymentAlerts, saveCostSettings } from "./server-costs.ts";
import { getBilling } from "./server-billing.ts";
import { grantTestCredits } from "./server-creem.ts";
import { notifyPrefs, setNotifyPrefs } from "./server-adminnotify.ts";
import { notify } from "./server-push.ts";

export function adminRouter(): Router {
  const r = express.Router();
  r.use(requireUser, requireAdmin);

  r.get(
    "/state",
    ah(async (req, res) => {
      const search = String(req.query.q ?? "").trim().toLowerCase();
      // Active = did anything that costs us (chat, image, video, voice…) in the window — usage_events.
      const [totals] = await q<{ users: number; today: number; active1: number; active7: number; active30: number; paid: number }>(
        `select (select count(*)::int from users) as users,
                (select count(*)::int from users where created_at > now() - interval '1 day') as today,
                (select count(distinct user_id)::int from usage_events where created_at > now() - interval '1 day') as active1,
                (select count(distinct user_id)::int from usage_events where created_at > now() - interval '7 days') as active7,
                (select count(distinct user_id)::int from usage_events where created_at > now() - interval '30 days') as active30,
                (select count(*)::int from users where plan <> 'free' and (plan_until is null or plan_until > now())) as paid`
      );
      const usage = await q<{ kind: string; total: number; last7: number }>(
        `select kind, count(*)::int as total,
                count(*) filter (where created_at > now() - interval '7 days')::int as last7
         from usage_events where kind in ('chat', 'image', 'video', 'voice') group by kind`
      );
      const users = await q(
        `select u.id, u.name, u.email, u.credits, u.banned, u.created_at,
                (select count(*)::int from conversations c where c.user_id = u.id) as chats
         from users u
         where ($1 = '' or lower(u.email) like '%' || $1 || '%' or lower(u.name) like '%' || $1 || '%')
         order by u.created_at desc limit 200`,
        [search]
      );
      const freePlan = (await getBilling()).plans.find((p) => p.id === "free");
      const freePool = { spent: Math.round((await freeUsersMonthCostUsd().catch(() => 0)) * 100) / 100, pool: Number(freePlan?.poolUsd ?? 20) };
      res.json({
        stats: { users: totals.users, newToday: totals.today, active1: totals.active1, active7: totals.active7, active30: totals.active30, paid: totals.paid, freePool, usage: Object.fromEntries(usage.map((u) => [u.kind, u])) },
        users,
        settings: getSettings(),
      });
    })
  );

  r.get(
    "/costs",
    ah(async (_req, res) => {
      res.json(await costReport());
    })
  );

  r.post(
    "/costs/:id/paid",
    ah(async (req, res) => {
      try {
        await markPaid(String(req.params.id).slice(0, 40));
      } catch (e) {
        throw new HttpError(404, (e as Error).message);
      }
      res.json(await costReport());
    })
  );

  r.get(
    "/payment-alerts",
    ah(async (_req, res) => {
      res.json(await paymentAlerts());
    })
  );

  r.put(
    "/costs",
    ah(async (req, res) => {
      await saveCostSettings(req.body ?? {});
      res.json(await costReport());
    })
  );

  r.post(
    "/users/:id/credits",
    ah(async (req, res) => {
      const delta = Number(req.body?.delta);
      if (!UUID_RE.test(req.params.id) || !Number.isInteger(delta) || Math.abs(delta) > 100_000) {
        throw new HttpError(400, "Yanlış dəyər.");
      }
      const user = await one(
        "update users set credits = greatest(0, credits + $1) where id = $2 returning id, credits",
        [delta, req.params.id]
      );
      if (!user) throw new HttpError(404, "İstifadəçi tapılmadı.");
      await q("insert into usage_events (user_id, kind, credits) values ($1, 'admin_adjust', $2)", [req.params.id, -delta]);
      res.json({ user });
    })
  );

  r.post(
    "/users/:id/ban",
    ah(async (req, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(400, "Yanlış istifadəçi.");
      const target = await one<{ email: string }>("select email from users where id = $1", [req.params.id]);
      if (!target) throw new HttpError(404, "İstifadəçi tapılmadı.");
      if (isAdminEmail(target.email)) throw new HttpError(400, "Admin hesabı dayandırıla bilməz.");
      const user = await one("update users set banned = $1 where id = $2 returning id, banned", [
        Boolean(req.body?.banned),
        req.params.id,
      ]);
      res.json({ user });
    })
  );

  // ---- Live system / architecture status ----
  r.get(
    "/system",
    ah(async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.json(await systemReport(req.query.force === "1"));
    })
  );

  // ---- API keys for the /v1 server-to-server API ----
  r.get(
    "/api-keys",
    ah(async (_req, res) => {
      res.json({ keys: await listApiKeys() });
    })
  );

  r.post(
    "/api-keys",
    ah(async (req, res) => {
      const name = String(req.body?.name ?? "").trim() || "default";
      const created = await createApiKey(name);
      res.setHeader("Cache-Control", "no-store");
      res.status(201).json(created); // the only time the full key is returned
    })
  );

  r.delete(
    "/api-keys/:id",
    ah(async (req, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(400, "Yanlış açar.");
      const n = await revokeApiKey(req.params.id);
      if (!n) throw new HttpError(404, "Açar tapılmadı və ya artıq ləğv edilib.");
      res.json({ ok: true });
    })
  );

  // ---- Assistant profile per key (e.g. viviinn "Vi") ----
  r.get(
    "/api-keys/:id/profile",
    ah(async (req, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(400, "Yanlış açar.");
      res.json({ profile: await getProfile(req.params.id) });
    })
  );

  r.put(
    "/api-keys/:id/profile",
    ah(async (req, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(400, "Yanlış açar.");
      res.json({ profile: await saveProfile(req.params.id, req.body ?? {}) });
    })
  );

  // Ask the assistant exactly as the partner site would (same profile, rules and model).
  // Voice test of a key's assistant from the admin panel (same path a partner site uses).
  r.post(
    "/api-keys/:id/voice-token",
    ah(async (req, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(400, "Yanlış açar.");
      const lang = String(req.body?.language ?? "az").toLowerCase();
      res.json({ token: makeVoiceToken(req.params.id, /^[a-z-]{2,8}$/.test(lang) ? lang : "az") });
    })
  );

  r.post(
    "/api-keys/:id/test",
    ah(async (req, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(400, "Yanlış açar.");
      const question = String(req.body?.question ?? "").trim().slice(0, 1000);
      if (!question) throw new HttpError(400, "Sual yazın.");
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 15_000);
      try {
        const t0 = Date.now();
        const r2 = await generateAnswer(req.params.id, { messages: [{ role: "user", content: question }], max_tokens: 500 }, abort.signal);
        res.json({ text: (r2.text ?? "").trim(), ms: Date.now() - t0 });
      } finally {
        clearTimeout(timer);
      }
    })
  );

  r.put(
    "/settings",
    ah(async (req, res) => {
      res.json({ settings: await saveSettings(req.body ?? {}) });
    })
  );

  // Creem review: free test credits into the admin's own generation wallet, so one real generation is a moderated wallet spend.
  r.post(
    "/creem-test-credits",
    ah(async (req, res) => {
      const out = await grantTestCredits(req.user!.id, 20);
      if (!out.ok) throw new HttpError(502, `Creem: ${out.error}`);
      res.json(out);
    })
  );

  // Owner phone notices: which kinds are on, how many of the admin's devices get pushes, and a test push.
  r.get(
    "/notify-prefs",
    ah(async (req, res) => {
      const [{ n }] = await q<{ n: number }>("select count(*)::int as n from push_subscriptions where user_id = $1", [req.user!.id]);
      res.json({ prefs: await notifyPrefs(), devices: n });
    })
  );
  r.put(
    "/notify-prefs",
    ah(async (req, res) => {
      await setNotifyPrefs((req.body?.prefs ?? {}) as Record<string, boolean>);
      res.json({ prefs: await notifyPrefs() });
    })
  );
  r.post(
    "/notify-test",
    ah(async (req, res) => {
      await notify(req.user!.id, "✅ Flex bildirişi işləyir", "Satış, qeydiyyat, xəta və digər bildirişlər bu telefona gələcək.", "/#/settings/admin");
      const [{ n }] = await q<{ n: number }>("select count(*)::int as n from push_subscriptions where user_id = $1", [req.user!.id]);
      res.json({ devices: n });
    })
  );

  return r;
}
