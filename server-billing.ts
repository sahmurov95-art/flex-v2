/**
 * Flex subscriptions & credit packs.
 *
 *  Plans (Pulsuz / Plus / Pro) and credit packs are editable in the admin panel (settings key "billing").
 *  Limits enforced on the server: monthly credits, daily messages, Flex Pro access, voice minutes.
 *
 *  Payment providers:
 *   - Lemon Squeezy (global cards, Apple/Google Pay, PayPal; merchant of record → handles VAT; payouts to Azerbaijan)
 *       env: LEMONSQUEEZY_API_KEY, LEMONSQUEEZY_STORE_ID, LEMONSQUEEZY_WEBHOOK_SECRET  (+ variant IDs per plan in admin)
 *       webhook URL: https://<host>/api/billing/webhook/lemonsqueezy
 *   - Manual: admin grants a plan for N months (bank transfer, gifts, tests).
 *   - Epoint (local AZN cards) — planned once the merchant contract is signed.
 */
import crypto from "crypto";
import express from "express";
import type { Request, Response, Router } from "express";
import { config, isAdminEmail } from "./server-config.ts";
import { one, q } from "./server-db.ts";
import { requireAdmin, requireUser } from "./server-auth.ts";
import type { AuthedRequest, UserRow } from "./server-auth.ts";
import { ah, HttpError, UUID_RE } from "./server-http.ts";

export type PlanId = "free" | "plus" | "pro";

export interface Plan {
  id: PlanId;
  name: string;
  tagline: string;
  priceMonthUsd: number;
  priceYearUsd: number;
  priceMonthAzn: number;
  priceYearAzn: number;
  monthlyCredits: number;
  dailyMessages: number;
  proModel: boolean;
  voiceMinutes: number; // per month
  features: string[];
  lsVariantMonth: string;
  lsVariantYear: string;
  enabled: boolean;
}

export interface Pack {
  id: string;
  credits: number;
  priceUsd: number;
  priceAzn: number;
  lsVariant: string;
  enabled: boolean;
}

export interface BillingSettings {
  plans: Plan[];
  packs: Pack[];
}

const DEFAULTS: BillingSettings = {
  plans: [
    {
      id: "free",
      name: "Pulsuz",
      tagline: "Flex ilə tanışlıq üçün",
      priceMonthUsd: 0,
      priceYearUsd: 0,
      priceMonthAzn: 0,
      priceYearAzn: 0,
      monthlyCredits: 20,
      dailyMessages: 40,
      proModel: false,
      voiceMinutes: 15,
      features: ["Flex Flash ilə söhbət", "Hər ay 20 kredit (şəkil/video)", "Gündə 40 mesaj", "Ayda 15 dəq səsli söhbət", "PDF və fayl oxuma"],
      lsVariantMonth: "",
      lsVariantYear: "",
      enabled: true,
    },
    {
      id: "plus",
      name: "Plus",
      tagline: "Gündəlik iş və yaradıcılıq üçün",
      priceMonthUsd: 9.99,
      priceYearUsd: 99,
      priceMonthAzn: 17,
      priceYearAzn: 170,
      monthlyCredits: 400,
      dailyMessages: 500,
      proModel: true,
      voiceMinutes: 300,
      features: ["Flex Pro — ən güclü model", "Hər ay 400 kredit", "Gündə 500 mesaj", "Ayda 300 dəq səsli söhbət", "GitHub qoşulması və kod dəyişiklikləri", "Veb axtarış rejimi"],
      lsVariantMonth: "",
      lsVariantYear: "",
      enabled: true,
    },
    {
      id: "pro",
      name: "Pro",
      tagline: "Peşəkarlar və komandalar üçün",
      priceMonthUsd: 24.99,
      priceYearUsd: 249,
      priceMonthAzn: 42,
      priceYearAzn: 420,
      monthlyCredits: 1200,
      dailyMessages: 2000,
      proModel: true,
      voiceMinutes: 1200,
      features: ["Plus-dakı hər şey", "Hər ay 1200 kredit", "Gündə 2000 mesaj", "Ayda 1200 dəq səsli söhbət", "Runway video", "Yeni funksiyalara ilk giriş"],
      lsVariantMonth: "",
      lsVariantYear: "",
      enabled: true,
    },
  ],
  packs: [
    { id: "c100", credits: 100, priceUsd: 4.99, priceAzn: 8.5, lsVariant: "", enabled: true },
    { id: "c500", credits: 500, priceUsd: 19.99, priceAzn: 34, lsVariant: "", enabled: true },
    { id: "c1500", credits: 1500, priceUsd: 49.99, priceAzn: 85, lsVariant: "", enabled: true },
  ],
};

let cache: BillingSettings | null = null;

export async function getBilling(): Promise<BillingSettings> {
  if (cache) return cache;
  const row = await one<{ value: Partial<BillingSettings> }>("select value from settings where key = 'billing'");
  const plans = DEFAULTS.plans.map((d) => ({ ...d, ...(row?.value?.plans?.find((p) => p.id === d.id) ?? {}), id: d.id }));
  const packs = (row?.value?.packs ?? DEFAULTS.packs).map((p) => ({ ...DEFAULTS.packs[0], ...p }));
  cache = { plans, packs };
  return cache;
}

const n = (v: unknown, max: number) => {
  const x = Number(v);
  return Number.isFinite(x) && x >= 0 && x <= max ? Math.round(x * 100) / 100 : 0;
};
const s = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);

export async function saveBilling(input: Partial<BillingSettings>): Promise<BillingSettings> {
  const cur = await getBilling();
  const plans = cur.plans.map((p) => {
    const i = input.plans?.find((x) => x.id === p.id);
    if (!i) return p;
    return {
      ...p,
      name: s(i.name, 30) || p.name,
      tagline: s(i.tagline, 80),
      priceMonthUsd: n(i.priceMonthUsd, 10_000),
      priceYearUsd: n(i.priceYearUsd, 100_000),
      priceMonthAzn: n(i.priceMonthAzn, 20_000),
      priceYearAzn: n(i.priceYearAzn, 200_000),
      monthlyCredits: Math.round(n(i.monthlyCredits, 1_000_000)),
      dailyMessages: Math.round(n(i.dailyMessages, 1_000_000)),
      proModel: Boolean(i.proModel),
      voiceMinutes: Math.round(n(i.voiceMinutes, 1_000_000)),
      features: Array.isArray(i.features) ? i.features.map((f) => s(f, 80)).filter(Boolean).slice(0, 10) : p.features,
      lsVariantMonth: s(i.lsVariantMonth, 20).replace(/\D/g, ""),
      lsVariantYear: s(i.lsVariantYear, 20).replace(/\D/g, ""),
      enabled: p.id === "free" ? true : Boolean(i.enabled),
    };
  });
  const packs = Array.isArray(input.packs)
    ? input.packs.slice(0, 8).map((p, i) => ({
        id: s(p.id, 20) || `c${i}`,
        credits: Math.round(n(p.credits, 1_000_000)),
        priceUsd: n(p.priceUsd, 10_000),
        priceAzn: n(p.priceAzn, 20_000),
        lsVariant: s(p.lsVariant, 20).replace(/\D/g, ""),
        enabled: Boolean(p.enabled),
      }))
    : cur.packs;
  cache = { plans, packs };
  await q(`insert into settings (key, value) values ('billing', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(cache)]);
  return cache;
}

// ---------------------------------------------------------------------------
// Plan of a user + limits
// ---------------------------------------------------------------------------

export interface BillingUser {
  plan: string | null;
  plan_until: string | null;
  plan_period: string | null;
  plan_portal: string | null;
  credits_refill_at: string | null;
}

export async function planOf(u: Pick<UserRow, "email"> & Partial<BillingUser>): Promise<Plan> {
  const b = await getBilling();
  const free = b.plans.find((p) => p.id === "free")!;
  if (isAdminEmail(u.email)) return { ...b.plans.find((p) => p.id === "pro")!, dailyMessages: 1_000_000, voiceMinutes: 1_000_000 };
  const active = u.plan && u.plan !== "free" && u.plan_until && new Date(u.plan_until).getTime() > Date.now();
  return (active && b.plans.find((p) => p.id === u.plan)) || free;
}

/** Monthly credit refill: paid plans add their monthly credits; free tops up to the free amount. */
export async function refillCredits(u: UserRow & Partial<BillingUser>): Promise<UserRow> {
  const last = u.credits_refill_at ? new Date(u.credits_refill_at).getTime() : 0;
  if (Date.now() - last < 30 * 86_400_000) return u;
  const plan = await planOf(u);
  const updated = await one<UserRow>(
    plan.id === "free"
      ? `update users set credits = greatest(credits, $1), credits_refill_at = now()
         where id = $2 and (credits_refill_at is null or credits_refill_at < now() - interval '30 days') returning *`
      : `update users set credits = credits + $1, credits_refill_at = now()
         where id = $2 and (credits_refill_at is null or credits_refill_at < now() - interval '30 days') returning *`,
    [plan.monthlyCredits, u.id]
  );
  return updated ?? u;
}

/** Throws if today's message limit is used up. */
export async function assertDailyMessages(u: UserRow): Promise<void> {
  const plan = await planOf(u as UserRow & BillingUser);
  const [r] = await q<{ n: number }>(
    "select count(*)::int as n from usage_events where user_id = $1 and kind = 'chat' and created_at >= date_trunc('day', now())",
    [u.id]
  );
  if ((r?.n ?? 0) >= plan.dailyMessages)
    throw new HttpError(429, `Bu günün mesaj limiti (${plan.dailyMessages}) doldu. Sabah yenilənir və ya planı yüksəldin: Ayarlar → Abunəlik.`, "PLAN_LIMIT");
}

export async function voiceMinutesLeft(u: UserRow): Promise<number> {
  const plan = await planOf(u as UserRow & BillingUser);
  const [r] = await q<{ m: string }>(
    "select coalesce(sum(units), 0)::text as m from ai_usage where user_id = $1 and kind = 'voice' and created_at >= date_trunc('month', now())",
    [u.id]
  );
  return plan.voiceMinutes - Number(r?.m ?? 0);
}

/** Activates/extends a plan. Adds the plan's monthly credits when it is newly activated. */
export async function grantPlan(
  userId: string,
  planId: PlanId,
  until: Date,
  opts: { period?: string; provider: string; subId?: string; portal?: string; addCredits: boolean }
) {
  const b = await getBilling();
  const plan = b.plans.find((p) => p.id === planId);
  if (!plan) throw new Error("Plan tapılmadı.");
  await q(
    `update users set plan = $1, plan_until = $2, plan_period = $3, plan_provider = $4,
       plan_sub_id = coalesce($5, plan_sub_id), plan_portal = coalesce($6, plan_portal),
       credits = credits + $7, credits_refill_at = case when $7 > 0 then now() else credits_refill_at end
     where id = $8`,
    [planId, until.toISOString(), opts.period ?? "month", opts.provider, opts.subId ?? null, opts.portal ?? null, opts.addCredits ? plan.monthlyCredits : 0, userId]
  );
}

async function recordPayment(p: { userId: string | null; provider: string; ref: string; kind: string; item: string; amountCents: number; currency: string }) {
  const row = await one(
    `insert into payments (user_id, provider, provider_ref, kind, item, amount_cents, currency)
     values ($1, $2, $3, $4, $5, $6, $7) on conflict (provider, provider_ref) do nothing returning id`,
    [p.userId, p.provider, p.ref, p.kind, p.item, p.amountCents, p.currency]
  );
  return Boolean(row); // false = already processed (webhook retry)
}

export async function revenueThisMonth(): Promise<number> {
  const [r] = await q<{ usd: string }>(
    `select coalesce(sum(amount_cents), 0)::text as usd from payments
     where created_at >= date_trunc('month', now()) and upper(currency) = 'USD'`
  );
  return Number(r?.usd ?? 0) / 100;
}

// ---------------------------------------------------------------------------
// Lemon Squeezy
// ---------------------------------------------------------------------------

const env = (k: string) => (process.env[k] ?? "").trim();
export const lemonConfigured = () => Boolean(env("LEMONSQUEEZY_API_KEY") && env("LEMONSQUEEZY_STORE_ID") && env("LEMONSQUEEZY_WEBHOOK_SECRET"));

function origin(req: Request) {
  if (config.appUrl) return config.appUrl;
  const proto = req.get("x-forwarded-proto")?.split(",")[0]?.trim() || req.protocol;
  return `${proto}://${req.get("host")}`;
}

async function lemonCheckout(variant: string, email: string, custom: Record<string, string>, redirect: string): Promise<string> {
  const res = await fetch("https://api.lemonsqueezy.com/v1/checkouts", {
    method: "POST",
    headers: {
      Accept: "application/vnd.api+json",
      "Content-Type": "application/vnd.api+json",
      Authorization: `Bearer ${env("LEMONSQUEEZY_API_KEY")}`,
    },
    body: JSON.stringify({
      data: {
        type: "checkouts",
        attributes: {
          checkout_data: { email, custom },
          product_options: { redirect_url: redirect },
        },
        relationships: {
          store: { data: { type: "stores", id: env("LEMONSQUEEZY_STORE_ID") } },
          variant: { data: { type: "variants", id: variant } },
        },
      },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const j = (await res.json().catch(() => ({}))) as any;
  const url = j?.data?.attributes?.url;
  if (!res.ok || !url) throw new Error(`Ödəniş səhifəsi açılmadı (${res.status}).`);
  return url;
}

/** Webhook: mounted with express.raw BEFORE the JSON parser so the signature can be checked. */
async function lemonWebhook(req: Request, res: Response) {
  const raw = req.body as Buffer;
  const sig = String(req.get("x-signature") ?? "");
  const expected = crypto.createHmac("sha256", env("LEMONSQUEEZY_WEBHOOK_SECRET")).update(raw).digest("hex");
  if (!sig || sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    return res.status(401).json({ error: "bad signature" });
  }
  const body = JSON.parse(raw.toString("utf8"));
  const event: string = body?.meta?.event_name ?? "";
  const custom = (body?.meta?.custom_data ?? {}) as Record<string, string>;
  const a = body?.data?.attributes ?? {};
  const userId = UUID_RE.test(custom.user_id ?? "") ? custom.user_id : null;
  const b = await getBilling();

  try {
    if (event === "order_created" && a.status === "paid") {
      const isNew = await recordPayment({
        userId,
        provider: "lemonsqueezy",
        ref: `order:${body.data.id}`,
        kind: custom.kind ?? "order",
        item: custom.item ?? "",
        amountCents: Number(a.total_usd ?? a.total ?? 0),
        currency: "USD",
      });
      const pack = b.packs.find((p) => p.id === custom.item);
      if (isNew && userId && custom.kind === "pack" && pack) {
        await q("update users set credits = credits + $1 where id = $2", [pack.credits, userId]);
        await q("insert into usage_events (user_id, kind, credits) values ($1, 'purchase', $2)", [userId, -pack.credits]);
      }
    } else if (event === "subscription_payment_success") {
      await recordPayment({
        userId,
        provider: "lemonsqueezy",
        ref: `invoice:${body.data.id}`,
        kind: "subscription",
        item: custom.item ?? "",
        amountCents: Number(a.total_usd ?? a.total ?? 0),
        currency: "USD",
      });
    } else if (["subscription_created", "subscription_updated", "subscription_resumed", "subscription_unpaused"].includes(event) && userId) {
      const plan = b.plans.find((p) => p.id === custom.item);
      const active = ["active", "on_trial", "past_due", "cancelled"].includes(a.status);
      const until = new Date(a.ends_at ?? a.renews_at ?? Date.now());
      if (plan && active && until.getTime() > Date.now()) {
        const cur = await one<{ plan_sub_id: string | null; plan: string }>("select plan_sub_id, plan from users where id = $1", [userId]);
        const fresh = event === "subscription_created" || cur?.plan_sub_id !== String(body.data.id) || cur?.plan !== plan.id;
        await grantPlan(userId, plan.id, until, {
          period: custom.period,
          provider: "lemonsqueezy",
          subId: String(body.data.id),
          portal: a.urls?.customer_portal,
          addCredits: fresh,
        });
      }
    } else if (event === "subscription_expired" && userId) {
      await q("update users set plan = 'free', plan_until = null where id = $1 and plan_sub_id = $2", [userId, String(body.data.id)]);
    }
  } catch (e) {
    console.error("[billing] webhook:", (e as Error).message);
    return res.status(500).json({ error: "failed" });
  }
  res.json({ ok: true });
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/** Mount BEFORE app.use("/api", express.json()). */
export function billingWebhookRouter(): Router {
  const r = express.Router();
  r.post("/api/billing/webhook/lemonsqueezy", express.raw({ type: "*/*", limit: "1mb" }), (req, res) => {
    if (!lemonConfigured()) return res.status(503).json({ error: "not configured" });
    lemonWebhook(req, res).catch(() => res.status(500).end());
  });
  return r;
}

export function billingRouter(): Router {
  const r = express.Router();

  // Public: plan catalogue for the pricing page.
  r.get(
    "/plans",
    ah(async (_req, res) => {
      const b = await getBilling();
      res.json({
        providers: { card: lemonConfigured(), local: false },
        plans: b.plans.filter((p) => p.enabled).map(({ lsVariantMonth, lsVariantYear, ...p }) => ({ ...p, purchasable: Boolean(lsVariantMonth || lsVariantYear), year: Boolean(lsVariantYear) })),
        packs: b.packs.filter((p) => p.enabled).map(({ lsVariant, ...p }) => ({ ...p, purchasable: Boolean(lsVariant) })),
      });
    })
  );

  r.post(
    "/checkout",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      if (!lemonConfigured()) throw new HttpError(503, "Kartla ödəniş hələ aktiv deyil.");
      const b = await getBilling();
      const kind = req.body?.kind === "pack" ? "pack" : "plan";
      const period = req.body?.period === "year" ? "year" : "month";
      const item = String(req.body?.id ?? "");
      let variant = "";
      if (kind === "plan") {
        const p = b.plans.find((x) => x.id === item && x.enabled && x.id !== "free");
        variant = (period === "year" ? p?.lsVariantYear : p?.lsVariantMonth) ?? "";
      } else {
        variant = b.packs.find((x) => x.id === item && x.enabled)?.lsVariant ?? "";
      }
      if (!variant) throw new HttpError(400, "Bu seçim hələ satışda deyil.");
      const url = await lemonCheckout(
        variant,
        req.user!.email,
        { user_id: req.user!.id, kind, item, period },
        `${origin(req)}/#/settings/credits?paid=1`
      );
      res.json({ url });
    })
  );

  // Admin
  r.get(
    "/admin",
    requireUser,
    requireAdmin,
    ah(async (_req, res) => {
      const [stats] = await q<{ plus: number; pro: number }>(
        `select count(*) filter (where plan = 'plus' and plan_until > now())::int as plus,
                count(*) filter (where plan = 'pro' and plan_until > now())::int as pro from users`
      );
      res.json({ settings: await getBilling(), lemon: lemonConfigured(), subscribers: stats, revenueMonth: await revenueThisMonth() });
    })
  );

  r.put(
    "/admin",
    requireUser,
    requireAdmin,
    ah(async (req, res) => {
      res.json({ settings: await saveBilling(req.body ?? {}) });
    })
  );

  r.post(
    "/admin/grant",
    requireUser,
    requireAdmin,
    ah(async (req, res) => {
      let userId = String(req.body?.userId ?? "");
      if (!userId && req.body?.email) {
        const u = await one<{ id: string }>("select id from users where lower(email) = lower($1)", [String(req.body.email).trim()]);
        if (!u) throw new HttpError(404, "Bu e-poçtla istifadəçi tapılmadı.");
        userId = u.id;
      }
      const planId = String(req.body?.plan ?? "") as PlanId;
      const months = Math.round(Number(req.body?.months));
      if (!UUID_RE.test(userId) || !["free", "plus", "pro"].includes(planId) || !(months >= 0 && months <= 36)) throw new HttpError(400, "Yanlış sorğu.");
      if (planId === "free" || months === 0) {
        await q("update users set plan = 'free', plan_until = null where id = $1", [userId]);
      } else {
        const until = new Date();
        until.setMonth(until.getMonth() + months);
        await grantPlan(userId, planId, until, { provider: "manual", addCredits: true, period: "month" });
      }
      res.json({ ok: true });
    })
  );

  return r;
}
