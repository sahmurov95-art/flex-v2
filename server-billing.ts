/**
 * Flex subscriptions & credit packs.
 *
 *  Plans (Pulsuz / Plus / Pro) and credit packs are editable in the admin panel (settings key "billing").
 *  Limits enforced on the server: monthly credits, daily messages, Flex Pro access, voice minutes.
 *
 *  Payment providers:
 *   - Creem (server-creem.ts): cards worldwide, Merchant of Record; product IDs prod_… per plan/pack in admin.
 *   - Local AZN cards: Epoint / Payriff (server-gateways.ts) — off until their keys are set.
 *   - Manual: admin grants a plan for N months (bank transfer, gifts, tests).
 *  (Paddle rejected Flex and crypto was dropped — both removed on 2026-12-10.)
 */
import { notifySale } from "./server-adminnotify.ts";
import express from "express";
import type { Request, Response, Router } from "express";
import { config, isAdminEmail } from "./server-config.ts";
import { one, q } from "./server-db.ts";
import { requireAdmin, requireUser } from "./server-auth.ts";
import type { AuthedRequest, UserRow } from "./server-auth.ts";
import { ah, HttpError, UUID_RE } from "./server-http.ts";
import { fulfilPurchase, localGateways, priceOf } from "./server-gateways.ts";
import { createCreemOrder, creemCheckout, ensureCreemWallet, creemConfigured, creemTestMode, creemWebhookRouter } from "./server-creem.ts";

export type PlanId = "free" | "plus" | "pro" | "max";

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
  /**
   * Monthly AI budget in USD for chat + voice (Gemini, Claude, GPT, Live) per user. At 60 % the user is moved to the
   * cheap Flex Flash; at 100 % chat/voice stop until the next month. Plan credits (images/video) are budgeted
   * separately: credits × ~$0.016 worst case + this cap stays ≤ ~80 % of the price after Creem's fee (owner 2026-12-21).
   */
  usageCapUsd: number;
  /** Free plan only: the most ALL free users together may cost per month (USD). 0 = free use off. Owner 2026-12-21. */
  poolUsd?: number;
  features: string[];
  priceIdMonth: string;
  priceIdYear: string;
  enabled: boolean;
}

export interface Pack {
  id: string;
  credits: number;
  priceUsd: number;
  priceAzn: number;
  priceId: string;
  enabled: boolean;
}

/** Self-serve team plan: a seat-based monthly Creem product per plan (price per seat = the plan's monthly price). */
export interface TeamOffer {
  enabled: boolean;
  plusProduct: string;
  proProduct: string;
}

export interface BillingSettings {
  plans: Plan[];
  packs: Pack[];
  team: TeamOffer;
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
      monthlyCredits: 0,
      dailyMessages: 40,
      proModel: false,
      voiceMinutes: 15,
      usageCapUsd: 0.7,
      poolUsd: 20,
      // Free = conversation only; images, video and code mode are paid (owner 2026-12-21).
      features: ["Flex Flash ilə söhbət", "Gündə 40 mesaj", "Ayda 15 dəq səsli söhbət", "PDF və fayl oxuma", "Şablonlar və fayl alətləri"],
      priceIdMonth: "",
      priceIdYear: "",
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
      monthlyCredits: 200,
      dailyMessages: 300,
      proModel: true,
      voiceMinutes: 60,
      usageCapUsd: 4,
      features: ["Flex Pro və Claude (Sonnet, Opus, Haiku)", "Şəkil və video yaratma", "Kod rejimi", "Hər ay 200 kredit", "Gündə 300 mesaj", "Ayda 60 dəq səsli söhbət", "GitHub qoşulması və kod dəyişiklikləri", "Veb axtarış rejimi"],
      priceIdMonth: "",
      priceIdYear: "",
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
      monthlyCredits: 500,
      dailyMessages: 1000,
      proModel: true,
      voiceMinutes: 200,
      usageCapUsd: 11,
      features: ["Plus-dakı hər şey", "Claude Fable 5.2 — ən güclü model", "Hər ay 500 kredit", "Gündə 1000 mesaj", "Ayda 200 dəq səsli söhbət", "Runway video"],
      priceIdMonth: "",
      priceIdYear: "",
      enabled: true,
    },
    {
      id: "max",
      name: "Max",
      tagline: "Ən güclü modellərlə hər gün çox işləyənlər üçün",
      priceMonthUsd: 99.99,
      priceYearUsd: 999,
      priceMonthAzn: 170,
      priceYearAzn: 1700,
      monthlyCredits: 2500,
      dailyMessages: 3000,
      proModel: true,
      voiceMinutes: 600,
      usageCapUsd: 36,
      features: ["Pro-dakı hər şey", "Pro-dan ~3 dəfə çox Claude Fable və Opus", "Hər ay 2500 kredit", "Gündə 3000 mesaj", "Ayda 600 dəq səsli söhbət", "Yeni funksiyalara ilk giriş"],
      priceIdMonth: "",
      priceIdYear: "",
      enabled: true,
    },
  ],
  packs: [
    { id: "c100", credits: 100, priceUsd: 4.99, priceAzn: 8.5, priceId: "", enabled: true },
    { id: "c500", credits: 500, priceUsd: 19.99, priceAzn: 34, priceId: "", enabled: true },
    { id: "c1500", credits: 1500, priceUsd: 49.99, priceAzn: 85, priceId: "", enabled: true },
  ],
  team: { enabled: false, plusProduct: "", proProduct: "" },
};

let cache: BillingSettings | null = null;

export async function getBilling(): Promise<BillingSettings> {
  if (cache) return cache;
  const row = await one<{ value: Partial<BillingSettings> }>("select value from settings where key = 'billing'");
  // Values the owner never changed (still the old launch defaults) move to the new, loss-proof defaults (2026-12-21).
  const OLD: Record<string, Partial<Plan>> = {
    free: { monthlyCredits: 20 },
    plus: { monthlyCredits: 400, dailyMessages: 500, voiceMinutes: 300 },
    pro: { monthlyCredits: 1200, dailyMessages: 2000, voiceMinutes: 1200 },
  };
  const OLD_FEATURES: Record<string, string> = {
    free: JSON.stringify(["Flex Flash ilə söhbət", "Hər ay 20 kredit (şəkil/video)", "Gündə 40 mesaj", "Ayda 15 dəq səsli söhbət", "PDF və fayl oxuma"]),
    plus: JSON.stringify(["Flex Pro — ən güclü model", "Hər ay 400 kredit", "Gündə 500 mesaj", "Ayda 300 dəq səsli söhbət", "GitHub qoşulması və kod dəyişiklikləri", "Veb axtarış rejimi"]),
    pro: JSON.stringify(["Plus-dakı hər şey", "Hər ay 1200 kredit", "Gündə 2000 mesaj", "Ayda 1200 dəq səsli söhbət", "Runway video", "Yeni funksiyalara ilk giriş"]),
  };
  const plans = DEFAULTS.plans.map((d) => {
    const saved: Partial<Plan> = { ...(row?.value?.plans?.find((p) => p.id === d.id) ?? {}) };
    for (const [k, v] of Object.entries(OLD[d.id] ?? {})) if ((saved as Record<string, unknown>)[k] === v) delete (saved as Record<string, unknown>)[k];
    if (saved.features && JSON.stringify(saved.features) === OLD_FEATURES[d.id]) delete saved.features;
    return { ...d, ...saved, id: d.id };
  });
  const packs = (row?.value?.packs ?? DEFAULTS.packs).map((p) => ({ ...DEFAULTS.packs[0], ...p }));
  const team = { enabled: false, plusProduct: "", proProduct: "", ...(row?.value?.team ?? {}) };
  cache = { plans, packs, team };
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
      usageCapUsd: i.usageCapUsd == null ? p.usageCapUsd : n(i.usageCapUsd, 100_000),
      ...(p.id === "free" ? { poolUsd: i.poolUsd == null ? p.poolUsd : n(i.poolUsd, 1_000_000) } : {}),
      features: Array.isArray(i.features) ? i.features.map((f) => s(f, 80)).filter(Boolean).slice(0, 10) : p.features,
      priceIdMonth: productRef(i.priceIdMonth),
      priceIdYear: productRef(i.priceIdYear),
      enabled: p.id === "free" ? true : Boolean(i.enabled),
    };
  });
  const packs = Array.isArray(input.packs)
    ? input.packs.slice(0, 8).map((p, i) => ({
        id: s(p.id, 20) || `c${i}`,
        credits: Math.round(n(p.credits, 1_000_000)),
        priceUsd: n(p.priceUsd, 10_000),
        priceAzn: n(p.priceAzn, 20_000),
        priceId: productRef(p.priceId),
        enabled: Boolean(p.enabled),
      }))
    : cur.packs;
  const team = input.team
    ? { enabled: Boolean(input.team.enabled), plusProduct: productRef(input.team.plusProduct), proProduct: productRef(input.team.proProduct) }
    : cur.team;
  cache = { plans, packs, team };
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
  if (isAdminEmail(u.email)) return { ...b.plans.find((p) => p.id === "pro")!, dailyMessages: 1_000_000, voiceMinutes: 1_000_000, usageCapUsd: 1_000_000 };
  const active = u.plan && u.plan !== "free" && u.plan_until && new Date(u.plan_until).getTime() > Date.now();
  return (active && b.plans.find((p) => p.id === u.plan)) || free;
}

/** Monthly credit refill: paid plans add their monthly credits; free tops up to the free amount. */
export async function refillCredits(u: UserRow & Partial<BillingUser>): Promise<UserRow> {
  const last = u.credits_refill_at ? new Date(u.credits_refill_at).getTime() : 0;
  if (Date.now() - last < 30 * 86_400_000) return u;
  const plan = await planOf(u);
  // Creem plans get their monthly credits in the Creem wallet on every renewal.
  if (plan.id !== "free" && (u as { plan_provider?: string }).plan_provider === "creem") return u;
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

/** Where the user stands against this month's AI budget for chat + voice (see Plan.usageCapUsd). Admins: always ok. */
export async function usageBudget(u: UserRow): Promise<{ state: "ok" | "economy" | "over"; spent: number; cap: number; pool?: boolean }> {
  const plan = await planOf(u as UserRow & BillingUser);
  if (isAdminEmail(u.email)) return { state: "ok", spent: 0, cap: plan.usageCapUsd };
  if (plan.id === "free" && (await freePoolExhausted())) return { state: "over", spent: 0, cap: 0, pool: true };
  const cap = Number(plan.usageCapUsd) > 0 ? Number(plan.usageCapUsd) : 1;
  const { userMonthCostUsd } = await import("./server-costs.ts");
  const spent = await userMonthCostUsd(u.id).catch(() => 0);
  return { state: spent >= cap ? "over" : spent >= cap * 0.6 ? "economy" : "ok", spent, cap };
}

/** True when all free users together have used this month's free budget (Plan free → poolUsd). */
export async function freePoolExhausted(): Promise<boolean> {
  const free = (await getBilling()).plans.find((p) => p.id === "free");
  const pool = Number(free?.poolUsd ?? 20);
  if (!(pool > 0)) return true;
  const { freeUsersMonthCostUsd } = await import("./server-costs.ts");
  return (await freeUsersMonthCostUsd().catch(() => 0)) >= pool;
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

export async function recordPayment(p: {
  userId: string | null;
  provider: string;
  ref: string;
  kind: string;
  item: string;
  amountCents: number;
  currency: string;
  feeCents?: number | null;
  taxCents?: number | null;
  earningsCents?: number | null;
}) {
  const row = await one(
    `insert into payments (user_id, provider, provider_ref, kind, item, amount_cents, currency, fee_cents, tax_cents, earnings_cents)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) on conflict (provider, provider_ref) do nothing returning id`,
    [p.userId, p.provider, p.ref, p.kind, p.item, p.amountCents, p.currency, p.feeCents ?? null, p.taxCents ?? null, p.earningsCents ?? null]
  );
  if (row) void notifySale(p); // 💰 phone notification for the owner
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
// Helpers
// ---------------------------------------------------------------------------

const env = (k: string) => (process.env[k] ?? "").trim();

function origin(req: Request) {
  if (config.appUrl) return config.appUrl;
  const proto = req.get("x-forwarded-proto")?.split(",")[0]?.trim() || req.protocol;
  return `${proto}://${req.get("host")}`;
}

/** Accepts a Creem product id (prod_…) or a Creem payment link (…/payment/prod_…). */
export function productRef(v: unknown): string {
  const t = typeof v === "string" ? v.trim() : "";
  const m = t.match(/(?:prod|pri)_[A-Za-z0-9]+/);
  return (m ? m[0] : t.replace(/[^a-z0-9_]/gi, "")).slice(0, 64);
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/** Mount BEFORE app.use("/api", express.json()). */
export function billingWebhookRouter(): Router {
  const r = express.Router();
  // Creem (card payments worldwide). Signature-checked; grants plans/credits once per order.
  r.use(
    creemWebhookRouter({
      recordPayment,
      fulfil: (order, provider, extra) => fulfilPurchase(order, provider, extra),
      extendTo: async (userId, until, subId) => {
        const u = await one<{ plan: string; plan_until: string | null; plan_period: string | null }>("select plan, plan_until, plan_period from users where id = $1", [userId]);
        if (!u || u.plan === "free") return false;
        // Already covered (first period, or a repeated event) → nothing to do.
        if (u.plan_until && new Date(u.plan_until).getTime() >= until.getTime() - 86_400_000) return false;
        await grantPlan(userId, u.plan as PlanId, until, { provider: "creem", period: u.plan_period ?? "month", subId, addCredits: false });
        return true;
      },
    })
  );
  return r;
}

export function billingRouter(): Router {
  const r = express.Router();

  // Signed-in user's limits for the usage ring/sheet in the chat header.
  r.get(
    "/usage",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const u = (await refillCredits(req.user!)) as UserRow & Partial<BillingUser>;
      const plan = await planOf(u);
      const [d] = await q<{ n: number }>(
        "select count(*)::int as n from usage_events where user_id = $1 and kind = 'chat' and created_at >= date_trunc('day', now())",
        [u.id]
      );
      const [v] = await q<{ m: string }>(
        "select coalesce(sum(units), 0)::text as m from ai_usage where user_id = $1 and kind = 'voice' and created_at >= date_trunc('month', now())",
        [u.id]
      );
      const [w] = await q<{ n: number }>(
        "select count(*)::int as n from usage_events where user_id = $1 and kind = 'chat' and created_at >= now() - interval '7 days'",
        [u.id]
      );
      const now = new Date();
      const dayReset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
      const monthReset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
      const refilled = u.credits_refill_at ? new Date(u.credits_refill_at).getTime() : Date.now();
      // Admin is never limited, but sees the Pro plan's real limits so the meter looks like a customer's.
      const adminPreview = plan.dailyMessages >= 1_000_000 && isAdminEmail(u.email);
      if (adminPreview) {
        const pro = (await getBilling()).plans.find((p) => p.id === "pro");
        if (pro) Object.assign(plan, { dailyMessages: pro.dailyMessages, voiceMinutes: pro.voiceMinutes, monthlyCredits: pro.monthlyCredits });
      }
      const unlimited = plan.dailyMessages >= 1_000_000;
      res.setHeader("Cache-Control", "private, no-store");
      res.json({
        plan: { id: plan.id, name: plan.name },
        unlimited,
        adminPreview,
        daily: { used: d?.n ?? 0, limit: plan.dailyMessages, resetAt: dayReset.toISOString() },
        week: { used: w?.n ?? 0 },
        // Admin preview: credits are never taken from admins, so show a fresh Pro month instead of an old balance.
        credits: { left: adminPreview ? plan.monthlyCredits : u.credits + Number((u as { creem_credits?: number }).creem_credits ?? 0), monthly: plan.monthlyCredits, refillAt: new Date(refilled + 30 * 86_400_000).toISOString() },
        voice: { used: Math.round(Number(v?.m ?? 0) * 10) / 10, limit: plan.voiceMinutes, resetAt: monthReset.toISOString() },
      });
    })
  );

  // Public: plan catalogue for the pricing page.
  r.get(
    "/plans",
    ah(async (req, res) => {
      const b = await getBilling();
      const plans = b.plans.filter((p) => p.enabled);
      const packs = b.packs.filter((p) => p.enabled);
      res.setHeader("Cache-Control", "private, no-store");
      res.json({
        providers: { card: creemConfigured(), local: localGateways().length > 0 },
        gateways: localGateways(),
        plans: plans.map(({ priceIdMonth, priceIdYear, ...p }) => ({
          ...p,
          purchasable: Boolean(priceIdMonth || priceIdYear),
          year: Boolean(priceIdYear),
        })),
        packs: packs.map(({ priceId, ...p }) => ({ ...p, purchasable: Boolean(priceId) })),
      });
    })
  );

  r.post(
    "/checkout",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      if (!creemConfigured()) throw new HttpError(503, "Kartla ödəniş hələ aktiv deyil.");
      const b = await getBilling();
      const kind = req.body?.kind === "pack" ? "pack" : "plan";
      const period = req.body?.period === "year" ? "year" : "month";
      const item = String(req.body?.id ?? "");
      let variant = "";
      if (kind === "plan") {
        const p = b.plans.find((x) => x.id === item && x.enabled && x.id !== "free");
        variant = (period === "year" ? p?.priceIdYear : p?.priceIdMonth) ?? "";
      } else {
        variant = b.packs.find((x) => x.id === item && x.enabled)?.priceId ?? "";
      }
      if (!variant) throw new HttpError(400, "Bu seçim hələ satışda deyil.");
      if (creemConfigured()) {
        // Creem: variant = Creem product id (prod_…). Our order id travels as request_id.
        const price = await priceOf(kind, item, period);
        const orderId = await createCreemOrder(req.user!.id, kind, item, period, price.usd);
        // Customer + "generation" wallet first, so Creem delivers the credits into the right wallet.
        const { customerId } = await ensureCreemWallet(req.user!.id);
        const base = config.appUrl || `${req.protocol}://${req.get("host")}`;
        const url = await creemCheckout({
          productId: variant,
          orderId,
          email: req.user!.email,
          customerId,
          successUrl: `${base}/#/settings/credits?paid=1`,
          meta: { orderId, userId: req.user!.id, kind, item, period },
        });
        return void res.json({ url });
      }
      void origin;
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
      res.json({ settings: await getBilling(), creem: creemConfigured(), creemTest: creemTestMode(), subscribers: stats, revenueMonth: await revenueThisMonth() });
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
      if (!UUID_RE.test(userId) || !["free", "plus", "pro", "max"].includes(planId) || !(months >= 0 && months <= 36)) throw new HttpError(400, "Yanlış sorğu.");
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
