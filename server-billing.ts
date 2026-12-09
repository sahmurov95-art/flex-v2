/**
 * Flex subscriptions & credit packs.
 *
 *  Plans (Pulsuz / Plus / Pro) and credit packs are editable in the admin panel (settings key "billing").
 *  Limits enforced on the server: monthly credits, daily messages, Flex Pro access, voice minutes.
 *
 *  Payment providers:
 *   - Paddle Billing (global cards, Apple/Google Pay, PayPal; merchant of record → handles VAT; sellers in Azerbaijan supported)
 *       env: PADDLE_API_KEY, PADDLE_CLIENT_TOKEN, PADDLE_WEBHOOK_SECRET, PADDLE_ENV=sandbox|live  (+ price IDs "pri_…" per plan in admin)
 *       webhook URL: https://<host>/api/billing/webhook/paddle      checkout page (Paddle "default payment link"): https://<host>/pay
 *   - Manual: admin grants a plan for N months (bank transfer, gifts, tests).
 *   - Local AZN cards: Epoint / Payriff (server-gateways.ts) — off until their keys are set.
 *   - Crypto: NOWPayments (server-crypto.ts).
 */
import { notifySale } from "./server-adminnotify.ts";
import crypto from "crypto";
import express from "express";
import type { Request, Response, Router } from "express";
import { config, isAdminEmail } from "./server-config.ts";
import { one, q } from "./server-db.ts";
import { requireAdmin, requireUser } from "./server-auth.ts";
import type { AuthedRequest, UserRow } from "./server-auth.ts";
import { ah, HttpError, UUID_RE } from "./server-http.ts";
import { cryptoConfigured } from "./server-crypto.ts";
import { fulfilPurchase, localGateways, priceOf } from "./server-gateways.ts";
import { createCreemOrder, creemCheckout, ensureCreemWallet, creemConfigured, creemTestMode, creemWebhookRouter } from "./server-creem.ts";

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
      monthlyCredits: 20,
      dailyMessages: 40,
      proModel: false,
      voiceMinutes: 15,
      features: ["Flex Flash ilə söhbət", "Hər ay 20 kredit (şəkil/video)", "Gündə 40 mesaj", "Ayda 15 dəq səsli söhbət", "PDF və fayl oxuma"],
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
      monthlyCredits: 400,
      dailyMessages: 500,
      proModel: true,
      voiceMinutes: 300,
      features: ["Flex Pro — ən güclü model", "Hər ay 400 kredit", "Gündə 500 mesaj", "Ayda 300 dəq səsli söhbət", "GitHub qoşulması və kod dəyişiklikləri", "Veb axtarış rejimi"],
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
      monthlyCredits: 1200,
      dailyMessages: 2000,
      proModel: true,
      voiceMinutes: 1200,
      features: ["Plus-dakı hər şey", "Hər ay 1200 kredit", "Gündə 2000 mesaj", "Ayda 1200 dəq səsli söhbət", "Runway video", "Yeni funksiyalara ilk giriş"],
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
  const plans = DEFAULTS.plans.map((d) => ({ ...d, ...(row?.value?.plans?.find((p) => p.id === d.id) ?? {}), id: d.id }));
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
  if (isAdminEmail(u.email)) return { ...b.plans.find((p) => p.id === "pro")!, dailyMessages: 1_000_000, voiceMinutes: 1_000_000 };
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
// Paddle Billing
// ---------------------------------------------------------------------------

const env = (k: string) => (process.env[k] ?? "").trim();
export const paddleConfigured = () => Boolean(env("PADDLE_API_KEY") && env("PADDLE_CLIENT_TOKEN") && env("PADDLE_WEBHOOK_SECRET"));
const sandbox = () => env("PADDLE_ENV").toLowerCase() !== "live";
const paddleApi = () => (sandbox() ? "https://sandbox-api.paddle.com" : "https://api.paddle.com");

function origin(req: Request) {
  if (config.appUrl) return config.appUrl;
  const proto = req.get("x-forwarded-proto")?.split(",")[0]?.trim() || req.protocol;
  return `${proto}://${req.get("host")}`;
}

/** Creates a Paddle transaction; its checkout URL opens our /pay page with Paddle.js. */
/** Accepts a Creem product id, a Creem payment link (…/payment/prod_…) or a Paddle price id. */
export function productRef(v: unknown): string {
  const t = typeof v === "string" ? v.trim() : "";
  const m = t.match(/(?:prod|pri)_[A-Za-z0-9]+/);
  return (m ? m[0] : t.replace(/[^a-z0-9_]/gi, "")).slice(0, 64);
}

async function paddleCheckout(priceId: string, custom: Record<string, string>): Promise<string> {
  const res = await fetch(`${paddleApi()}/transactions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env("PADDLE_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ items: [{ price_id: priceId, quantity: 1 }], custom_data: custom, collection_mode: "automatic" }),
    signal: AbortSignal.timeout(15_000),
  });
  const j = (await res.json().catch(() => ({}))) as any;
  const url = j?.data?.checkout?.url;
  if (!res.ok || !url) {
    console.error("[billing] paddle checkout:", res.status, JSON.stringify(j?.error ?? j).slice(0, 300));
    throw new Error("Ödəniş səhifəsi açılmadı. Bir az sonra yenidən cəhd edin.");
  }
  return url;
}

function verifyPaddle(raw: Buffer, header: string): boolean {
  const parts = Object.fromEntries(header.split(";").map((kv) => kv.split("=") as [string, string]));
  const ts = parts.ts, h1 = parts.h1;
  if (!ts || !h1 || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const expected = crypto.createHmac("sha256", env("PADDLE_WEBHOOK_SECRET")).update(`${ts}:`).update(raw).digest("hex");
  return h1.length === expected.length && crypto.timingSafeEqual(Buffer.from(h1), Buffer.from(expected));
}

/** Webhook: mounted with express.raw BEFORE the JSON parser so the signature can be checked. */
async function paddleWebhook(req: Request, res: Response) {
  const raw = req.body as Buffer;
  if (!verifyPaddle(raw, String(req.get("paddle-signature") ?? ""))) return res.status(401).json({ error: "bad signature" });
  const body = JSON.parse(raw.toString("utf8"));
  const event: string = body?.event_type ?? "";
  const d = body?.data ?? {};
  const custom = (d.custom_data ?? {}) as Record<string, string>;
  const userId = UUID_RE.test(custom.user_id ?? "") ? custom.user_id : null;
  const b = await getBilling();

  try {
    if (event === "transaction.completed") {
      const totals = d.details?.totals ?? {};
      const isNew = await recordPayment({
        userId,
        provider: "paddle",
        ref: `txn:${d.id}`,
        kind: d.subscription_id ? "subscription" : custom.kind ?? "order",
        item: custom.item ?? "",
        amountCents: Number(totals.grand_total ?? totals.total ?? 0),
        currency: String(d.currency_code ?? "USD"),
        // What actually reaches us: Paddle keeps its fee and the customer's sales tax.
        feeCents: totals.fee != null ? Number(totals.fee) : null,
        taxCents: totals.tax != null ? Number(totals.tax) : null,
        earningsCents: totals.earnings != null ? Number(totals.earnings) : null,
      });
      const pack = b.packs.find((p) => p.id === custom.item);
      if (isNew && userId && custom.kind === "pack" && pack && !d.subscription_id) {
        await q("update users set credits = credits + $1 where id = $2", [pack.credits, userId]);
        await q("insert into usage_events (user_id, kind, credits) values ($1, 'purchase', $2)", [userId, -pack.credits]);
      }
    } else if (["subscription.created", "subscription.activated", "subscription.updated", "subscription.resumed"].includes(event) && userId) {
      const plan = b.plans.find((p) => p.id === custom.item);
      const until = new Date(d.current_billing_period?.ends_at ?? 0);
      const active = ["active", "trialing", "past_due"].includes(d.status);
      if (plan && active && until.getTime() > Date.now()) {
        const cur = await one<{ plan_sub_id: string | null; plan: string }>("select plan_sub_id, plan from users where id = $1", [userId]);
        const fresh = cur?.plan_sub_id !== String(d.id) || cur?.plan !== plan.id;
        await grantPlan(userId, plan.id, until, {
          period: custom.period,
          provider: "paddle",
          subId: String(d.id),
          portal: d.management_urls?.update_payment_method ?? d.management_urls?.cancel,
          addCredits: fresh,
        });
      }
    } else if (event === "subscription.canceled" || (event === "subscription.updated" && d.status === "canceled")) {
      await q("update users set plan = 'free', plan_until = null where plan_sub_id = $1", [String(d.id)]);
    }
  } catch (e) {
    console.error("[billing] webhook:", (e as Error).message);
    return res.status(500).json({ error: "failed" });
  }
  res.json({ ok: true });
}

/**
 * Local prices for the visitor (Paddle converts by the buyer's location: €, £, ₺, ₼ …).
 * Returns { [priceId]: "€9,49" } using Paddle's pricing preview for the visitor's IP; cached per IP for 30 min.
 */
const localCache = new Map<string, { at: number; prices: Record<string, string>; currency: string }>();
export async function localPrices(ip: string, priceIds: string[]): Promise<{ prices: Record<string, string>; currency: string } | null> {
  if (!paddleConfigured() || !priceIds.length || !ip) return null;
  const key = `${ip}|${priceIds.join(",")}`;
  const hit = localCache.get(key);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit;
  try {
    const res = await fetch(`${paddleApi()}/pricing-preview`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env("PADDLE_API_KEY")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ items: priceIds.map((price_id) => ({ price_id, quantity: 1 })), customer_ip_address: ip }),
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as any;
    const prices: Record<string, string> = {};
    for (const li of j?.data?.details?.line_items ?? []) {
      const id = li?.price?.id;
      const total = li?.formatted_totals?.total ?? li?.formatted_unit_totals?.total;
      if (id && total) prices[id] = String(total);
    }
    const out = { at: Date.now(), prices, currency: String(j?.data?.currency_code ?? "") };
    if (localCache.size > 5000) localCache.clear();
    localCache.set(key, out);
    return out;
  } catch {
    return null;
  }
}

/** Paddle "default payment link" page: Paddle.js opens the checkout for ?_ptxn=… automatically. */
function payPage(_req: Request, res: Response) {
  const token = env("PADDLE_CLIENT_TOKEN").replace(/[^a-z0-9_]/gi, "");
  res.setHeader("Cache-Control", "no-store");
  res.type("html").send(`<!doctype html><html lang="az"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ödəniş · Flex</title><link rel="icon" href="/favicon.svg">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#faf9f5;color:#1f1e1d;font:15px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
@media(prefers-color-scheme:dark){body{background:#262624;color:#f5f4ef}}a{color:inherit}</style></head>
<body><p id="m">Ödəniş səhifəsi açılır…</p>
<script src="https://cdn.paddle.com/paddle/v2/paddle.js"></script>
<script>
${sandbox() ? 'Paddle.Environment.set("sandbox");' : ""}
Paddle.Initialize({ token: ${JSON.stringify(token)}, eventCallback: function (e) {
  if (e.name === "checkout.completed") location.href = "/#/settings/credits?paid=1";
  if (e.name === "checkout.closed") location.href = "/#/settings/credits";
}});
if (!new URLSearchParams(location.search).get("_ptxn")) document.getElementById("m").innerHTML = 'Ödəniş tapılmadı. <a href="/#/settings/credits">Geri qayıt</a>';
</script></body></html>`);
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/** Mount BEFORE app.use("/api", express.json()). */
export function billingWebhookRouter(): Router {
  const r = express.Router();
  r.post("/api/billing/webhook/paddle", express.raw({ type: "*/*", limit: "1mb" }), (req, res) => {
    if (!paddleConfigured()) return res.status(503).json({ error: "not configured" });
    paddleWebhook(req, res).catch(() => res.status(500).end());
  });
  r.get("/pay", payPage);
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
      const unlimited = plan.dailyMessages >= 1_000_000;
      res.setHeader("Cache-Control", "private, no-store");
      res.json({
        plan: { id: plan.id, name: plan.name },
        unlimited,
        daily: { used: d?.n ?? 0, limit: plan.dailyMessages, resetAt: dayReset.toISOString() },
        week: { used: w?.n ?? 0 },
        credits: { left: u.credits + Number((u as { creem_credits?: number }).creem_credits ?? 0), monthly: plan.monthlyCredits, refillAt: new Date(refilled + 30 * 86_400_000).toISOString() },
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
      const ids = [...plans.flatMap((p) => [p.priceIdMonth, p.priceIdYear]), ...packs.map((p) => p.priceId)].filter(Boolean);
      const local = await localPrices(req.ip ?? "", ids);
      const fmt = (id: string) => (id && local?.prices[id]) || null;
      res.setHeader("Cache-Control", "private, no-store");
      res.json({
        providers: { card: creemConfigured() || paddleConfigured(), local: localGateways().length > 0, crypto: cryptoConfigured() },
        gateways: localGateways(),
        currency: local?.currency || null,
        plans: plans.map(({ priceIdMonth, priceIdYear, ...p }) => ({
          ...p,
          purchasable: Boolean(priceIdMonth || priceIdYear),
          year: Boolean(priceIdYear),
          localMonth: fmt(priceIdMonth),
          localYear: fmt(priceIdYear),
        })),
        packs: packs.map(({ priceId, ...p }) => ({ ...p, purchasable: Boolean(priceId), local: fmt(priceId) })),
      });
    })
  );

  r.post(
    "/checkout",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      if (!creemConfigured() && !paddleConfigured()) throw new HttpError(503, "Kartla ödəniş hələ aktiv deyil.");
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
      const url = await paddleCheckout(variant, { user_id: req.user!.id, kind, item, period });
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
      res.json({ settings: await getBilling(), paddle: paddleConfigured(), creem: creemConfigured(), creemTest: creemTestMode(), sandbox: sandbox(), subscribers: stats, revenueMonth: await revenueThisMonth() });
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
