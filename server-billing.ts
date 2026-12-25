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
import { enabledPartnerModels } from "./server-providers.ts";
import { notifyAdmins, notifyRefund, notifySale } from "./server-adminnotify.ts";
import express from "express";
import type { Request, Response, Router } from "express";
import { config, isAdminEmail } from "./server-config.ts";
import { one, q } from "./server-db.ts";
import { requireAdmin, requireUser } from "./server-auth.ts";
import type { AuthedRequest, UserRow } from "./server-auth.ts";
import { ah, HttpError, UUID_RE } from "./server-http.ts";
import { fulfilPurchase, localGateways, priceOf } from "./server-gateways.ts";
import { createCreemOrder, creemCheckout, creemUpgrade, ensureCreemWallet, creemConfigured, creemTestMode, creemWebhookRouter, creemChargeSaved, onWalletSpend, refreshCreemBalance } from "./server-creem.ts";
import { notify } from "./server-push.ts";

export type PlanId = "free" | "plus" | "pro" | "max" | "ultra";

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
  /** Customers may switch on automatic credit top-ups (needs Creem card-on-file charges enabled by support@creem.io). */
  autoTopup: boolean;
}

/*
 * Plans like Claude's (owner 2026-12-22 'Claude kimi, dəqiq hesabla, ziyana getmədən'): limits are measured in COST,
 * not message counts — a rolling 5-hour session and a 7-day week (see usageBudget), plus the monthly hard cap.
 * session = week / 3.6, week = usageCapUsd / 4.33. Loss rule per plan (Creem 3.9 % + $0.40):
 *   monthlyCredits × $0.016 + usageCapUsd ≤ ~80 % of the net price (monthly AND yearly/12).
 *   Plus  $9.99  (yr $99.99): 150 cr + $3.5 = $5.90  vs net $9.20 / $7.97  → ≥ $2.07 profit even fully used
 *   Pro   $19.99 (yr $199.99): 300 cr + $7  = $11.80 vs net $18.81 / $15.98 → ≥ $4.18
 *   Max   $99.99 (yr $999):  1500 cr + $40 = $64.00 vs net $95.70 / $79.92 → ≥ $15.92
 *   Ultra $199.99 (monthly only): 3000 cr + $96 = $144 vs net $191.79 → ≥ $47.79
 * Message counts stay only as a hidden abuse backstop.
 */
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
      dailyMessages: 80,
      proModel: false,
      voiceMinutes: 15,
      usageCapUsd: 0.7,
      poolUsd: 10,
      // Free = conversation only; images, video and code mode are paid (owner 2026-12-21).
      features: ["Flex Flash ilə söhbət", "Hər 5 saatda və hər həftə məhdud istifadə", "Ayda 15 dəq səsli söhbət", "PDF və fayl oxuma", "Şablonlar və fayl alətləri"],
      priceIdMonth: "",
      priceIdYear: "",
      enabled: true,
    },
    {
      id: "plus",
      name: "Plus",
      tagline: "Gündəlik iş və yaradıcılıq üçün",
      priceMonthUsd: 9.99,
      priceYearUsd: 99.99,
      priceMonthAzn: 17,
      priceYearAzn: 170,
      monthlyCredits: 150,
      dailyMessages: 600,
      proModel: true,
      voiceMinutes: 60,
      usageCapUsd: 3.5,
      features: ["Pulsuzdan çox istifadə — hər 5 saatda və hər həftə", "Flex Pro və Claude (Sonnet, Opus, Haiku)", "Şəkil və video yaratma", "Hər ay 150 kredit", "Kod rejimi", "Ayda 60 dəq səsli söhbət", "Veb axtarış rejimi"],
      priceIdMonth: "",
      priceIdYear: "",
      enabled: true,
    },
    {
      id: "pro",
      name: "Pro",
      tagline: "Hər gün işləyənlər üçün",
      priceMonthUsd: 19.99,
      priceYearUsd: 199.99,
      priceMonthAzn: 34,
      priceYearAzn: 340,
      monthlyCredits: 300,
      dailyMessages: 1500,
      proModel: true,
      voiceMinutes: 150,
      usageCapUsd: 7,
      features: ["Plus-dakı hər şey", "Plus-dan 2 dəfə çox istifadə", "Claude Fable 5.2 — ən güclü model", "Hər ay 300 kredit", "Ayda 150 dəq səsli söhbət", "GitHub qoşulması və kod dəyişiklikləri"],
      priceIdMonth: "",
      priceIdYear: "",
      enabled: true,
    },
    {
      id: "max",
      name: "Max",
      tagline: "Bütün gün işləyənlər üçün",
      priceMonthUsd: 99.99,
      priceYearUsd: 999,
      priceMonthAzn: 170,
      priceYearAzn: 1700,
      monthlyCredits: 1500,
      dailyMessages: 5000,
      proModel: true,
      voiceMinutes: 500,
      usageCapUsd: 40,
      features: ["Pro-dakı hər şey", "Pro-dan ~5 dəfə çox istifadə", "Hər ay 1500 kredit", "Ayda 500 dəq səsli söhbət"],
      priceIdMonth: "",
      priceIdYear: "",
      enabled: true,
    },
    {
      id: "ultra",
      name: "Ultra",
      tagline: "Ən çox istifadə üçün",
      priceMonthUsd: 199.99,
      priceYearUsd: 0,
      priceMonthAzn: 340,
      priceYearAzn: 0,
      monthlyCredits: 3000,
      dailyMessages: 12000,
      proModel: true,
      voiceMinutes: 1000,
      usageCapUsd: 96,
      features: ["Max-dakı hər şey", "Pro-dan ~13 dəfə çox istifadə", "Hər ay 3000 kredit", "Ayda 1000 dəq səsli söhbət"],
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
  autoTopup: false,
};

let cache: BillingSettings | null = null;

export async function getBilling(): Promise<BillingSettings> {
  if (cache) return cache;
  const row = await one<{ value: Partial<BillingSettings> }>("select value from settings where key = 'billing'");
  // Values the owner never changed (still the old launch defaults) move to the new, loss-proof defaults (2026-12-21).
  // (2026-12-22: the 2026-12-21 defaults move to the Claude-style plans too, unless the owner changed them.)
  const OLD: Record<string, Partial<Plan>> = {
    free: { monthlyCredits: 20, dailyMessages: 40, poolUsd: 20 },
    plus: { monthlyCredits: 200, dailyMessages: 300, usageCapUsd: 4, priceYearUsd: 99, tagline: "Gündəlik iş və yaradıcılıq üçün" },
    pro: { priceMonthUsd: 24.99, priceYearUsd: 249, priceMonthAzn: 42, priceYearAzn: 420, monthlyCredits: 500, dailyMessages: 1000, voiceMinutes: 200, usageCapUsd: 11, tagline: "Peşəkarlar və komandalar üçün" },
    max: { monthlyCredits: 2500, dailyMessages: 3000, voiceMinutes: 600, usageCapUsd: 36, tagline: "Ən güclü modellərlə hər gün çox işləyənlər üçün" },
  };
  const OLDER: Record<string, Partial<Plan>> = {
    plus: { monthlyCredits: 400, dailyMessages: 500, voiceMinutes: 300 },
    pro: { monthlyCredits: 1200, dailyMessages: 2000, voiceMinutes: 1200 },
  };
  const OLD_FEATURES: Record<string, string> = {
    free: JSON.stringify(["Flex Flash ilə söhbət", "Hər ay 20 kredit (şəkil/video)", "Gündə 40 mesaj", "Ayda 15 dəq səsli söhbət", "PDF və fayl oxuma"]),
    plus: JSON.stringify(["Flex Pro — ən güclü model", "Hər ay 400 kredit", "Gündə 500 mesaj", "Ayda 300 dəq səsli söhbət", "GitHub qoşulması və kod dəyişiklikləri", "Veb axtarış rejimi"]),
    pro: JSON.stringify(["Plus-dakı hər şey", "Hər ay 1200 kredit", "Gündə 2000 mesaj", "Ayda 1200 dəq səsli söhbət", "Runway video", "Yeni funksiyalara ilk giriş"]),
  };
  const OLD_FEATURES_2: Record<string, string> = {
    free: JSON.stringify(["Flex Flash ilə söhbət", "Gündə 40 mesaj", "Ayda 15 dəq səsli söhbət", "PDF və fayl oxuma", "Şablonlar və fayl alətləri"]),
    plus: JSON.stringify(["Flex Pro və Claude (Sonnet, Opus, Haiku)", "Şəkil və video yaratma", "Kod rejimi", "Hər ay 200 kredit", "Gündə 300 mesaj", "Ayda 60 dəq səsli söhbət", "GitHub qoşulması və kod dəyişiklikləri", "Veb axtarış rejimi"]),
    pro: JSON.stringify(["Plus-dakı hər şey", "Claude Fable 5.2 — ən güclü model", "Hər ay 500 kredit", "Gündə 1000 mesaj", "Ayda 200 dəq səsli söhbət", "Runway video"]),
    max: JSON.stringify(["Pro-dakı hər şey", "Pro-dan ~3 dəfə çox Claude Fable və Opus", "Hər ay 2500 kredit", "Gündə 3000 mesaj", "Ayda 600 dəq səsli söhbət", "Yeni funksiyalara ilk giriş"]),
  };
  // 2026-12-22 morning: Max listed 'priority' and 'early access' — not real features, removed.
  const OLD_FEATURES_3: Record<string, string> = {
    max: JSON.stringify(["Pro-dakı hər şey", "Pro-dan ~5 dəfə çox istifadə", "Hər ay 1500 kredit", "Ayda 500 dəq səsli söhbət", "Yüklənmə vaxtı prioritet", "Yeni funksiyalara ilk giriş"]),
  };
  const plans = DEFAULTS.plans.map((d) => {
    const saved: Partial<Plan> = { ...(row?.value?.plans?.find((p) => p.id === d.id) ?? {}) };
    for (const old of [OLD, OLDER]) for (const [k, v] of Object.entries(old[d.id] ?? {})) if ((saved as Record<string, unknown>)[k] === v) delete (saved as Record<string, unknown>)[k];
    if (saved.features && (JSON.stringify(saved.features) === OLD_FEATURES[d.id] || JSON.stringify(saved.features) === OLD_FEATURES_2[d.id] || JSON.stringify(saved.features) === OLD_FEATURES_3[d.id])) delete saved.features;
    return { ...d, ...saved, id: d.id };
  });
  const packs = (row?.value?.packs ?? DEFAULTS.packs).map((p) => ({ ...DEFAULTS.packs[0], ...p }));
  const team = { enabled: false, plusProduct: "", proProduct: "", ...(row?.value?.team ?? {}) };
  cache = { plans, packs, team, autoTopup: Boolean(row?.value?.autoTopup) };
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
  cache = { plans, packs, team, autoTopup: input.autoTopup === undefined ? cur.autoTopup : Boolean(input.autoTopup) };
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

/** Credits from packs bought this calendar month (payments kind 'pack', item = pack id). */
async function boughtThisMonth(userId: string): Promise<number> {
  const rows = await q<{ item: string; n: number }>(
    `select item, count(*)::int as n from payments
      where user_id = $1 and kind = 'pack' and amount_cents > 0 and created_at >= date_trunc('month', now())
      group by item`,
    [userId]
  ).catch(() => []);
  const packs = (await getBilling()).packs;
  return rows.reduce((sum, r) => sum + (packs.find((p) => p.id === r.item)?.credits ?? 0) * r.n, 0);
}

/** Credits spent this calendar month (generation charges minus refunds). */
async function spentThisMonth(userId: string): Promise<number> {
  const [r] = await q<{ spent: number }>(
    `select coalesce(sum(credits), 0)::int as spent from usage_events where user_id = $1 and created_at >= date_trunc('month', now())
       and kind in ('image', 'video', 'extend', 'music', 'game', 'image_refund', 'video_refund', 'extend_refund', 'music_refund', 'game_refund')`,
    [userId]
  ).catch(() => [{ spent: 0 }]);
  return Math.max(0, r?.spent ?? 0);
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
  // Every AI feature outside chat (canvas rewrite, PDF → Word, reconciliation, analysis) obeys the same 5-hour/week/month caps.
  const b = await usageBudget(u);
  if (b.state === "over") throw budgetError(b);
}

/** The 429 a user sees when a usage window is full (chat, documents, tasks). */
export function budgetError(b: { pool?: boolean; limit?: "session" | "week" | "month"; resetAt?: string | null }): HttpError {
  const left = Date.parse(b.resetAt ?? "") - Date.now();
  if (b.pool) return new HttpError(429, "Bu ay üçün pulsuz istifadə yeri doldu. Yeni ayda yenilənir və ya planı yüksəldin: Ayarlar → Abunəlik.", "FREE_POOL");
  if (b.limit === "session")
    return left > 90 * 60_000
      ? new HttpError(429, `5 saatlıq istifadə limiti doldu. Təxminən ${Math.round(left / 3_600_000)} saata yenilənir.`, "SESSION_CAP")
      : new HttpError(429, `5 saatlıq istifadə limiti doldu. Təxminən ${Math.max(1, Math.ceil(left / 60_000) || 1)} dəqiqəyə yenilənir.`, "SESSION_CAP");
  if (b.limit === "week") return new HttpError(429, `Həftəlik istifadə limiti doldu. Təxminən ${Math.max(1, Math.ceil(left / 3_600_000) || 1)} saata yenilənir.`, "WEEK_CAP");
  return new HttpError(429, "Bu ayın AI istifadə limiti doldu. Yeni ayda yenilənir və ya planı yüksəldin: Ayarlar → Abunəlik.", "USAGE_CAP");
}

/** Where the user stands against this month's AI budget for chat + voice (see Plan.usageCapUsd). Admins: always ok. */
export interface UsageWindows {
  session: { pct: number; resetAt: string | null };
  week: { pct: number; resetAt: string | null };
  month: { pct: number };
}
/** Claude-style caps from the monthly budget: week = month / 4.33, 5-hour session = week / 3.6. */
export function windowCaps(cap: number) {
  const week = cap / 4.33;
  return { month: cap, week, session: week / 3.6 };
}

export async function usageWindows(u: UserRow, plan?: Plan): Promise<UsageWindows> {
  const p = plan ?? (await planOf(u as UserRow & BillingUser));
  const caps = windowCaps(Number(p.usageCapUsd) > 0 ? Number(p.usageCapUsd) : 1);
  const { userWindowUsage, userMonthCostUsd } = await import("./server-costs.ts");
  const [w, month] = await Promise.all([userWindowUsage(u.id).catch(() => null), userMonthCostUsd(u.id).catch(() => 0)]);
  const pct = (x: number, c: number) => Math.min(100, Math.round((x / c) * 100));
  return {
    session: { pct: w ? pct(w.sessionUsd, caps.session) : 0, resetAt: w?.sessionOldest ? new Date(w.sessionOldest + 5 * 3600_000).toISOString() : null },
    week: { pct: w ? pct(w.weekUsd, caps.week) : 0, resetAt: w?.weekOldest ? new Date(w.weekOldest + 7 * 86_400_000).toISOString() : null },
    month: { pct: pct(month, caps.month) },
  };
}

/**
 * Loss guard + Claude-style limits: 'over' when the 5-hour session, the week or the month is used up (`limit` says
 * which, `resetAt` when it frees up); 'economy' (Flash only) from 60 % of the month or 85 % of the week.
 */
export async function usageBudget(
  u: UserRow
): Promise<{ state: "ok" | "economy" | "over"; spent: number; cap: number; pool?: boolean; limit?: "session" | "week" | "month"; resetAt?: string | null }> {
  const plan = await planOf(u as UserRow & BillingUser);
  if (isAdminEmail(u.email)) return { state: "ok", spent: 0, cap: plan.usageCapUsd };
  if (plan.id === "free" && (await freePoolExhausted())) return { state: "over", spent: 0, cap: 0, pool: true };
  const cap = Number(plan.usageCapUsd) > 0 ? Number(plan.usageCapUsd) : 1;
  const w = await usageWindows(u, plan);
  const spent = (w.month.pct / 100) * cap;
  if (w.month.pct >= 100) return { state: "over", spent, cap, limit: "month" };
  if (w.week.pct >= 100) return { state: "over", spent, cap, limit: "week", resetAt: w.week.resetAt };
  if (w.session.pct >= 100) return { state: "over", spent, cap, limit: "session", resetAt: w.session.resetAt };
  return { state: w.month.pct >= 60 || w.week.pct >= 85 ? "economy" : "ok", spent, cap };
}

/**
 * Gate for AI work that is not a chat message (OCR of uploaded PDFs/images, voice-comment transcripts): over the
 * user's 5-hour/week/month limit — or, on the free plan, when the shared free pool is used up — no AI call is made.
 */
export async function aiBudgetOk(userId: string): Promise<boolean> {
  const u = await one<UserRow>("select * from users where id = $1", [userId]);
  if (!u) return false;
  return (await usageBudget(u)).state !== "over";
}
export async function assertAiBudget(userId: string): Promise<void> {
  const u = await one<UserRow>("select * from users where id = $1", [userId]);
  if (!u) throw new HttpError(401, "Sessiya bitib. Yenidən daxil olun.", "UNAUTHENTICATED");
  const b = await usageBudget(u);
  if (b.state === "over") throw budgetError(b);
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
  if (row && p.amountCents > 0) void notifySale(p); // 💰 phone notification for the owner
  if (row && p.amountCents < 0) void notifyRefund(p); // 💸 refund / ⚠️ chargeback
  return Boolean(row); // false = already processed (webhook retry)
}

// ---------------------------------------------------------------------------
// Customer's own automatic top-up (owner 2026-12-23 'fal kimi'): when the Creem wallet drops below the customer's
// threshold, the saved card is charged for the chosen pack — never above the customer's monthly cap.
// ---------------------------------------------------------------------------

export interface AutoTopup {
  on: boolean;
  threshold: number; // credits
  pack: string; // pack id
  monthCap: number; // USD per month
}
const topupBusy = new Set<string>();

export function cleanAutoTopup(v: unknown, packs: Pack[]): AutoTopup {
  const o = (v && typeof v === "object" ? v : {}) as Partial<AutoTopup>;
  const pack = packs.find((p) => p.id === o.pack && p.enabled && p.priceId) ?? packs.find((p) => p.enabled && p.priceId);
  return {
    on: Boolean(o.on),
    threshold: Math.max(0, Math.min(5000, Math.round(Number(o.threshold) || 20))),
    pack: pack?.id ?? "",
    monthCap: Math.max(5, Math.min(1000, Math.round(Number(o.monthCap) || 50))),
  };
}

/** USD charged by auto top-up this calendar month (payments booked with an 'auto:' ref). */
async function autoTopupMonthUsd(userId: string): Promise<number> {
  const [r] = await q<{ c: string }>(
    "select coalesce(sum(amount_cents), 0)::text as c from payments where user_id = $1 and provider_ref like 'auto:%' and created_at >= date_trunc('month', now())",
    [userId]
  );
  return Number(r?.c ?? 0) / 100;
}

export async function maybeAutoTopup(userId: string): Promise<void> {
  if (topupBusy.has(userId)) return;
  const b = await getBilling();
  if (!b.autoTopup || !creemConfigured()) return;
  const u = await one<{ creem_customer_id: string | null; creem_wallet_id: string | null; creem_credits: number; auto_topup: AutoTopup | null }>(
    "select creem_customer_id, creem_wallet_id, creem_credits, auto_topup from users where id = $1",
    [userId]
  );
  const cfg = u?.auto_topup ? cleanAutoTopup(u.auto_topup, b.packs) : null;
  if (!u?.creem_customer_id || !u.creem_wallet_id || !cfg?.on || u.creem_credits >= cfg.threshold) return;
  const pack = b.packs.find((p) => p.id === cfg.pack && p.enabled && p.priceId);
  if (!pack) return;
  const cents = Math.round(pack.priceUsd * 100);
  topupBusy.add(userId);
  try {
    if ((await autoTopupMonthUsd(userId)) * 100 + cents > cfg.monthCap * 100) {
      await q("update users set auto_topup_err = 'cap' where id = $1", [userId]);
      return;
    }
    // One charge per 10-minute slot even if several generations cross the threshold at once.
    const key = `auto:${userId}:${Math.floor(Date.now() / 600_000)}`;
    const r = await creemChargeSaved({ customerId: u.creem_customer_id, productId: pack.priceId, amountCents: cents, credits: pack.credits, walletId: u.creem_wallet_id, key });
    if (r.status === 201 || r.status === 202) {
      await recordPayment({ userId, provider: "creem", ref: key, kind: "pack", item: pack.id, amountCents: cents, currency: "USD" });
      await q("update users set auto_topup_err = null where id = $1", [userId]);
      if (r.status === 201) await refreshCreemBalance(userId);
      void notify(userId, `+${pack.credits} kredit`, `Avtomatik artırma: $${pack.priceUsd} kartınızdan çıxıldı.`, "/#/settings/credits").catch(() => {});
    } else {
      // Declined / not allowed: switch it off so the card is not tried again and again; the page shows why.
      const err = r.code || `status ${r.status}`;
      await q("update users set auto_topup = jsonb_set(coalesce(auto_topup, '{}'::jsonb), '{on}', 'false'), auto_topup_err = $2 where id = $1", [userId, err]);
      void notify(userId, "Avtomatik artırma dayandı", "Kartdan ödəniş alınmadı. Ayarlar → Kreditlər bölməsinə baxın.", "/#/settings/credits").catch(() => {});
      void notifyAdmins("🔁 Avtomatik artırma alınmadı", `Müştərinin kartından ödəniş keçmədi (${err}) — onun üçün söndürüldü.`, "/#/settings/finance", "topup");
      console.warn(`[billing] auto top-up ${userId} → ${err}`);
    }
  } catch (e) {
    console.warn("[billing] auto top-up:", (e as Error).message);
  } finally {
    setTimeout(() => topupBusy.delete(userId), 60_000);
  }
}
onWalletSpend((userId) => void maybeAutoTopup(userId));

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
      // Claude-style windows (cost-based). Admin preview measures the admin's own use against the Pro plan.
      const winPlan = adminPreview ? (await getBilling()).plans.find((p) => p.id === "pro") ?? plan : plan;
      const windows = await usageWindows(u, winPlan).catch(() => null);
      res.setHeader("Cache-Control", "private, no-store");
      res.json({
        plan: { id: plan.id, name: plan.name },
        unlimited,
        adminPreview,
        daily: { used: d?.n ?? 0, limit: plan.dailyMessages, resetAt: dayReset.toISOString() },
        week: { used: w?.n ?? 0 },
        windows,
        // Clear credit picture (owner 2026-12-25 'müştəri kreditləri və aylığını başa düşəcək formada görsün'):
        // the real balance (plan credits + bought packs, one pool that is not wiped at renewal), what the plan adds
        // each month, what was bought and spent this month. Admins see their real balance too (they test purchases).
        credits: {
          left: u.credits + Number((u as { creem_credits?: number }).creem_credits ?? 0),
          monthly: plan.monthlyCredits,
          // Creem plans get their credits with each renewal → the next payment date; local plans every 30 days
          refillAt:
            (u as { plan_provider?: string }).plan_provider === "creem" && (u as { plan_until?: string | null }).plan_until
              ? new Date(String((u as { plan_until?: string | null }).plan_until)).toISOString()
              : new Date(refilled + 30 * 86_400_000).toISOString(),
          bought: await boughtThisMonth(u.id),
          spent: await spentThisMonth(u.id),
        },
        voice: { used: Math.round(Number(v?.m ?? 0) * 10) / 10, limit: plan.voiceMinutes, resetAt: monthReset.toISOString() },
      });
    })
  );

  // Billing page like fal's (owner 2026-12-23): balance, plan + next payment, auto top-up, payment history, credit activity.
  r.get(
    "/account",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const b = await getBilling();
      const u = await one<{
        email: string; plan: string | null; plan_until: string | null; plan_period: string | null; plan_provider: string | null; plan_sub_id: string | null;
        plan_canceled: boolean; credits: number; creem_credits: number; creem_customer_id: string | null; auto_topup: AutoTopup | null; auto_topup_err: string | null;
      }>(
        `select email, plan, plan_until, plan_period, plan_provider, plan_sub_id, plan_canceled, credits, creem_credits, creem_customer_id, auto_topup, auto_topup_err
           from users where id = $1`,
        [req.user!.id]
      );
      if (!u) throw new HttpError(404, "Tapılmadı.");
      const plan = await planOf(u);
      const active = plan.id !== "free" && u.plan_until && new Date(u.plan_until).getTime() > Date.now();
      const yearly = (u.plan_period ?? "month") === "year";
      const renews = Boolean(active && u.plan_provider === "creem" && u.plan_sub_id && !u.plan_canceled);
      const [month] = await q<{ spent: number; images: number; videos: number }>(
        `select coalesce(sum(credits), 0)::int as spent,
                count(*) filter (where kind = 'image')::int as images,
                count(*) filter (where kind in ('video', 'extend'))::int as videos
           from usage_events where user_id = $1 and created_at >= date_trunc('month', now())
            and kind in ('image', 'video', 'extend', 'music', 'game', 'image_refund', 'video_refund', 'extend_refund', 'music_refund', 'game_refund')`,
        [req.user!.id]
      );
      const payments = await q<{ at: string; kind: string; item: string; cents: number; currency: string; auto: boolean }>(
        `select created_at as at, kind, item, amount_cents as cents, currency, provider_ref like 'auto:%' as auto
           from payments where user_id = $1 order by created_at desc limit 50`,
        [req.user!.id]
      );
      const activity = await q<{ at: string; kind: string; credits: number }>(
        `(select created_at as at, kind, -credits as credits from usage_events
            where user_id = $1 and credits <> 0 and kind in ('image', 'video', 'extend', 'music', 'game', 'image_refund', 'video_refund', 'extend_refund', 'music_refund', 'game_refund'))
         union all
         (select created_at as at, 'reward_' || kind as kind, credits from reward_events where user_id = $1)
         order by at desc limit 40`,
        [req.user!.id]
      );
      const [cardBuy] = await q<{ n: number }>(
        "select count(*)::int as n from payments where user_id = $1 and provider = 'creem' and kind = 'pack' and amount_cents > 0",
        [req.user!.id]
      );
      res.setHeader("Cache-Control", "private, no-store");
      res.json({
        plan: {
          id: plan.id,
          name: plan.name,
          period: yearly ? "year" : "month",
          until: active ? u.plan_until : null,
          renews,
          canceled: Boolean(active && u.plan_canceled),
          priceUsd: yearly ? plan.priceYearUsd : plan.priceMonthUsd,
          monthlyCredits: plan.monthlyCredits,
          manage: Boolean(u.creem_customer_id),
        },
        credits: { total: u.credits + u.creem_credits, local: u.credits, wallet: u.creem_credits },
        month: { spent: Math.max(0, month?.spent ?? 0), images: month?.images ?? 0, videos: month?.videos ?? 0 },
        payments,
        activity,
        autoTopup: {
          available: b.autoTopup && creemConfigured(),
          ...cleanAutoTopup(u.auto_topup, b.packs),
          error: u.auto_topup_err,
          spentMonthUsd: await autoTopupMonthUsd(req.user!.id),
          cardSaved: (cardBuy?.n ?? 0) > 0,
        },
        packs: b.packs.filter((p) => p.enabled && p.priceId).map((p) => ({ id: p.id, credits: p.credits, priceUsd: p.priceUsd })),
      });
    })
  );

  r.put(
    "/autotopup",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const b = await getBilling();
      if (!b.autoTopup) throw new HttpError(403, "Avtomatik artırma hələ aktiv deyil.");
      const cfg = cleanAutoTopup(req.body ?? {}, b.packs);
      if (cfg.on && !cfg.pack) throw new HttpError(400, "Bu seçim hələ satışda deyil.");
      await q("update users set auto_topup = $2, auto_topup_err = null where id = $1", [req.user!.id, JSON.stringify(cfg)]);
      if (cfg.on) void maybeAutoTopup(req.user!.id);
      res.json({ autoTopup: cfg });
    })
  );

  // Public: plan catalogue for the pricing page.
  r.get(
    "/plans",
    ah(async (req, res) => {
      const b = await getBilling();
      const plans = b.plans.filter((p) => p.enabled);
      const packs = b.packs.filter((p) => p.enabled);
      const claudeOn = enabledPartnerModels().some((m) => m.provider === "anthropic");
      res.setHeader("Cache-Control", "private, no-store");
      res.json({
        providers: { card: creemConfigured(), local: localGateways().length > 0 },
        gateways: localGateways(),
        plans: plans.map(({ priceIdMonth, priceIdYear, ...p }) => ({
          ...p,
          // never promise a model that is not switched on (owner 2026-12-23: Fable listed while no Claude key was set)
          features: claudeOn
            ? p.features
            : (p.features ?? [])
                .map((f) => (/^Flex Pro\b/.test(f) ? "Flex Pro" : f)) // "Flex Pro və Claude (…)" → "Flex Pro"
                .filter((f) => !/claude|fable|opus|sonnet/i.test(f)),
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
      // Already subscribed through Creem: change THAT subscription (prorated) instead of opening a second one —
      // otherwise the old plan would keep charging every month next to the new one.
      if (kind === "plan") {
        const me = await one<{ plan: string; plan_until: string | null; plan_provider: string | null; plan_sub_id: string | null; plan_period: string | null }>(
          "select plan, plan_until, plan_provider, plan_sub_id, plan_period from users where id = $1",
          [req.user!.id]
        );
        const active = me && me.plan !== "free" && me.plan_until && new Date(me.plan_until).getTime() > Date.now();
        if (active && me!.plan === item && (me!.plan_period ?? "month") === period) throw new HttpError(409, "Bu plan artıq aktivdir.", "SAME_PLAN");
        if (active && me!.plan_provider === "creem" && me!.plan_sub_id) {
          try {
            await creemUpgrade(me!.plan_sub_id, variant);
          } catch (e) {
            console.warn("[creem] upgrade:", (e as Error).message);
            throw new HttpError(502, "Planı dəyişmək alınmadı. Bir az sonra yenidən cəhd edin və ya dəstəyə yazın.", "UPGRADE_FAILED");
          }
          await grantPlan(req.user!.id, item as PlanId, new Date(me!.plan_until!), { provider: "creem", period, subId: me!.plan_sub_id, addCredits: false });
          void notifyAdmins(`⬆️ Plan dəyişdi: ${me!.plan} → ${item}`, `${req.user!.email} · ${period === "year" ? "illik" : "aylıq"}`, "/#/settings/finance", "upgrade");
          return void res.json({ upgraded: true });
        }
      }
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
      const [stats] = await q<{ plus: number; pro: number; max: number; ultra: number }>(
        `select count(*) filter (where plan = 'plus' and plan_until > now())::int as plus,
                count(*) filter (where plan = 'pro' and plan_until > now())::int as pro,
                count(*) filter (where plan = 'max' and plan_until > now())::int as max,
                count(*) filter (where plan = 'ultra' and plan_until > now())::int as ultra from users`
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
      if (!UUID_RE.test(userId) || !["free", "plus", "pro", "max", "ultra"].includes(planId) || !(months >= 0 && months <= 36)) throw new HttpError(400, "Yanlış sorğu.");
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
