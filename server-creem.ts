/**
 * Creem — Merchant of Record for card payments worldwide (Visa, Mastercard, Apple Pay, Google Pay).
 * Creem is the legal seller and handles VAT / sales tax; it accepts AI products and Azerbaijani sellers.
 * (Paddle declined Flex because its policy excludes generative-AI and chatbot products.)
 *
 * Setup (Railway → Variables):
 *   CREEM_API_KEY         — Creem dashboard → Developers → API key ("creem_test_…" = test mode, otherwise live)
 *   CREEM_WEBHOOK_SECRET  — Creem dashboard → Developers → Webhooks → signing secret
 *   Webhook URL in Creem: https://flexmind.app/api/billing/webhook/creem
 * Product IDs (prod_…) go into Admin → Planlar (monthly / yearly per plan, one per credit pack) —
 * the same fields that used to hold Paddle price IDs.
 *
 * Flow: POST /api/billing/checkout → Creem hosted checkout → webhook checkout.completed → plan/credits granted.
 * Renewals arrive as subscription.paid and extend the plan to the period end Creem reports.
 */
import { recordError } from "./server-system.ts";
import crypto from "node:crypto";
import express from "express";
import type { Router } from "express";
import { one, q } from "./server-db.ts";
import { HttpError } from "./server-http.ts";
import { teamHooks } from "./server-teamhooks.ts";

const env = (k: string) => process.env[k]?.trim() || "";
export const creemConfigured = () => Boolean(env("CREEM_API_KEY") && env("CREEM_WEBHOOK_SECRET"));
const apiBase = () => (env("CREEM_API_KEY").startsWith("creem_test_") ? "https://test-api.creem.io" : "https://api.creem.io");
export const creemTestMode = () => env("CREEM_API_KEY").startsWith("creem_test_");

async function creem<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${apiBase()}${path}`, {
    method: "POST",
    headers: { "x-api-key": env("CREEM_API_KEY"), "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json().catch(() => ({}))) as T & { message?: string };
  if (!res.ok) {
    console.warn(`[creem] ${path} ${res.status} ${String((data as { message?: unknown }).message ?? "").slice(0, 160)}`);
    throw new HttpError(502, "Ödəniş səhifəsi açılmadı. Bir az sonra yenidən cəhd edin.");
  }
  return data;
}

/** Creates a hosted checkout and returns its URL. `orderId` comes back in the webhook as request_id. */
export async function creemCheckout(p: {
  productId: string;
  orderId: string;
  email: string;
  customerId?: string | null;
  successUrl: string;
  meta: Record<string, string>;
  units?: number; // seat-based products (team plan): Creem multiplies the per-seat price
}): Promise<string> {
  const r = await creem<{ checkout_url?: string }>("/v1/checkouts", {
    product_id: p.productId,
    request_id: p.orderId,
    customer: p.customerId ? { id: p.customerId } : { email: p.email },
    success_url: p.successUrl,
    metadata: p.meta,
    ...(p.units && p.units > 1 ? { units: p.units } : {}),
  });
  if (!r.checkout_url) throw new HttpError(502, "Ödəniş səhifəsi açılmadı.");
  return r.checkout_url;
}

/**
 * Creem prompt moderation — required by Creem for AI image/video products.
 * Called before every image/video generation, before credits are charged or a model is called.
 * Fails closed: a timeout/error blocks the request with a retryable error; "flag" is treated like "deny".
 * Returns the moderation result id (stored with the credit spend), or null when Creem isn't set up yet.
 */
export async function moderatePrompt(prompt: string, externalId: string): Promise<string | null> {
  if (!env("CREEM_API_KEY")) return null;
  let r: { id?: string; decision?: string };
  try {
    const res = await fetch(`${apiBase()}/v1/moderation/prompt`, {
      method: "POST",
      headers: { "x-api-key": env("CREEM_API_KEY"), "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: prompt.slice(0, 4000), external_id: externalId.slice(0, 120) }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`status ${res.status}`);
    r = (await res.json()) as typeof r;
  } catch (e) {
    console.warn("[creem] moderation unavailable:", (e as Error).message);
    throw new HttpError(503, "Təhlükəsizlik yoxlaması hazırda əlçatan deyil. Bir az sonra yenidən cəhd edin.", "MODERATION_UNAVAILABLE");
  }
  if (r.decision !== "allow") {
    throw new HttpError(422, "Bu sorğu məzmun qaydalarımıza uyğun gəlmir. Zəhmət olmasa təsviri dəyişin.", "MODERATION_BLOCKED");
  }
  return r.id ? String(r.id) : null;
}

// ---------------------------------------------------------------------------
// Customer Credits — Creem's "generation" wallet (required by Creem for AI image/video products).
// Credits bought through Creem live in the wallet; every spend is a wallet debit carrying a moderation id.
// Local credits (free plan, admin grants, Epoint) stay in users.credits and are spent after the wallet.
// users.creem_credits is a cached copy of the wallet balance (refreshed on credits.granted and after spends).
// ---------------------------------------------------------------------------

async function creemGet<T>(path: string): Promise<T> {
  const res = await fetch(`${apiBase()}${path}`, { headers: { "x-api-key": env("CREEM_API_KEY") }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`${path} ${res.status}`);
  return (await res.json()) as T;
}

async function creemPost(path: string, body: unknown): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${apiBase()}${path}`, {
    method: "POST",
    headers: { "x-api-key": env("CREEM_API_KEY"), "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, data };
}

/**
 * Charges the customer's saved card (Creem card-on-file, needs support@creem.io to switch it on) for a credit pack and
 * puts the credits into the wallet. 201 = paid + granted, 202 = still processing, 402/422 = declined / not allowed.
 */
export async function creemChargeSaved(p: { customerId: string; productId: string; amountCents: number; credits: number; walletId: string; key: string }): Promise<{ status: number; code: string; ref: string }> {
  try {
    const res = await fetch(`${apiBase()}/v1/customers/${encodeURIComponent(p.customerId)}/charge`, {
      method: "POST",
      headers: { "x-api-key": env("CREEM_API_KEY"), "Content-Type": "application/json", "Idempotency-Key": p.key },
      body: JSON.stringify({ product_id: p.productId, currency: "USD", amount: p.amountCents, credits: { amount: String(p.credits), account_id: p.walletId } }),
      signal: AbortSignal.timeout(20_000),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const code = String(data.code ?? data.error ?? data.message ?? "").slice(0, 80);
    const ref = String(data.id ?? data.transaction_id ?? data.order_id ?? "");
    return { status: res.status, code, ref };
  } catch (e) {
    return { status: 0, code: (e as Error).message.slice(0, 80), ref: "" };
  }
}

/** Called after every successful wallet debit (server-billing hooks its auto top-up here — avoids an import cycle). */
let walletSpendHook: ((userId: string) => void) | null = null;
export function onWalletSpend(fn: (userId: string) => void) {
  walletSpendHook = fn;
}

/** Move an existing Creem subscription to another plan product (prorated charge now). Never a second subscription. */
export async function creemUpgrade(subId: string, productId: string): Promise<void> {
  const r = await creemPost(`/v1/subscriptions/${encodeURIComponent(subId)}/upgrade`, { product_id: productId, update_behavior: "proration-charge-immediately" });
  if (!r.ok) throw new Error(`Creem upgrade ${r.status}: ${String(r.data.message ?? r.data.error ?? "").slice(0, 160)}`);
}

/**
 * Change the seat count of a seat-based subscription (card-paid team). Creem prorates and charges the
 * difference with the next bill ("proration-charge"). Returns false if Creem refused.
 */
export async function creemSetSeats(subId: string, units: number): Promise<boolean> {
  if (!creemConfigured()) return false;
  try {
    const sub = await creemGet<{ items?: { id: string; units?: number | null }[] }>(`/v1/subscriptions?subscription_id=${encodeURIComponent(subId)}`);
    const item = sub.items?.[0];
    if (!item?.id) return false;
    const r = await creemPost(`/v1/subscriptions/${encodeURIComponent(subId)}`, { items: [{ id: item.id, units }], update_behavior: "proration-charge" });
    if (!r.ok) console.warn(`[creem] seats ${r.status} ${String(r.data.message ?? "").slice(0, 160)}`);
    return r.ok;
  } catch (e) {
    console.warn("[creem] seats:", (e as Error).message);
    return false;
  }
}

type WalletUser = { id: string; email: string; name?: string | null; creem_customer_id: string | null; creem_wallet_id: string | null };

/** Makes sure the user has a Creem customer and a "generation" wallet. Returns the customer id (or null if Creem refused). */
export async function ensureCreemWallet(userId: string): Promise<{ customerId: string | null; walletId: string | null }> {
  const u = await one<WalletUser>("select id, email, name, creem_customer_id, creem_wallet_id from users where id = $1", [userId]);
  if (!u || !creemConfigured()) return { customerId: null, walletId: null };
  let customerId = u.creem_customer_id;
  let walletId = u.creem_wallet_id;
  try {
    if (!customerId) {
      const r = await creemPost("/v1/customers", { email: u.email, name: u.name || u.email.split("@")[0], external_id: u.id });
      if (r.ok && typeof r.data.id === "string") {
        customerId = r.data.id;
        await q("update users set creem_customer_id = $1 where id = $2", [customerId, u.id]);
      } else console.warn(`[creem] create customer ${r.status}`);
    }
    if (customerId && !walletId) {
      const r = await creemPost("/v1/customer-credits/accounts", { customer_id: customerId, name: "generation", unit_label: "credits" });
      if (r.ok && typeof r.data.id === "string") {
        walletId = r.data.id;
        await q("update users set creem_wallet_id = $1 where id = $2", [walletId, u.id]);
      } else console.warn(`[creem] create wallet ${r.status}`);
    }
  } catch (e) {
    console.warn("[creem] wallet setup:", (e as Error).message);
  }
  return { customerId, walletId };
}

/**
 * Free test credits into a user's generation wallet (Creem review 2026-12-25: 'run one test generation with moderation
 * enabled — free credits are fine'). After this the user's next image/video goes through the normal path:
 * moderation → wallet debit carrying the moderation id. Admin-only caller.
 */
export async function grantTestCredits(userId: string, amount: number): Promise<{ ok: boolean; balance: number | null; error?: string }> {
  if (!creemConfigured()) return { ok: false, balance: null, error: "CREEM_API_KEY yoxdur" };
  const { walletId } = await ensureCreemWallet(userId);
  if (!walletId) return { ok: false, balance: null, error: "Creem müştəri/wallet yarada bilmədi" };
  const day = new Date().toISOString().slice(0, 10);
  const r = await creemPost(`/v1/customer-credits/accounts/${encodeURIComponent(walletId)}/credit`, {
    amount: String(amount),
    reference: `test-grant:${userId}:${day}`,
    idempotency_key: `test-grant:${userId}:${day}`,
  });
  const balance = await refreshCreemBalance(userId);
  if (!r.ok) return { ok: false, balance, error: `${r.status} ${String(r.data.message ?? r.data.code ?? "").slice(0, 160)}` };
  return { ok: true, balance };
}

/** Reads the wallet balance from Creem into users.creem_credits. */
export async function refreshCreemBalance(userId: string): Promise<number | null> {
  const u = await one<{ creem_wallet_id: string | null }>("select creem_wallet_id from users where id = $1", [userId]);
  if (!u?.creem_wallet_id || !env("CREEM_API_KEY")) return null;
  try {
    const r = await creemGet<{ balance?: string | number }>(`/v1/customer-credits/accounts/${encodeURIComponent(u.creem_wallet_id)}/balance`);
    const bal = Math.max(0, Math.floor(Number(r.balance ?? 0)));
    await q("update users set creem_credits = $1 where id = $2", [bal, userId]);
    return bal;
  } catch (e) {
    console.warn("[creem] balance:", (e as Error).message);
    return null;
  }
}

/**
 * Screens the prompt, then spends credits: Creem wallet first (debit with the moderation id), then local credits.
 * Returns the remaining total and a refund function for when the generation fails.
 */
export async function spendGeneration(
  userId: string,
  cost: number,
  kind: "image" | "video" | "music" | "game",
  prompt: string,
  local: { charge: (modId: string | null) => Promise<number>; refund: () => Promise<void> }
): Promise<{ credits: number; refund: () => Promise<void>; via: "creem" | "local" }> {
  const genId = crypto.randomUUID();
  const modId = await moderatePrompt(prompt, `${userId}:${kind}:${genId}`);
  const u = await one<{ credits: number; creem_credits: number; creem_wallet_id: string | null }>(
    "select credits, creem_credits, creem_wallet_id from users where id = $1",
    [userId]
  );
  if (cost > 0 && modId && u?.creem_wallet_id && u.creem_credits >= cost) {
    const wallet = encodeURIComponent(u.creem_wallet_id);
    let r: Awaited<ReturnType<typeof creemPost>> | null = null;
    try {
      r = await creemPost(`/v1/customer-credits/accounts/${wallet}/debit`, {
        amount: String(cost),
        reference: `gen:${genId}`,
        idempotency_key: `debit:${genId}`,
        moderation_id: modId,
      });
    } catch (e) {
      console.warn("[creem] debit:", (e as Error).message);
      throw new HttpError(503, "Kredit xidməti hazırda cavab vermir. Bir az sonra yenidən cəhd edin.", "CREDITS_UNAVAILABLE");
    }
    if (r.ok) {
      const left = await one<{ credits: number; creem_credits: number }>(
        "update users set creem_credits = greatest(creem_credits - $1, 0) where id = $2 returning credits, creem_credits",
        [cost, userId]
      );
      await q("insert into usage_events (user_id, kind, credits, moderation_id) values ($1, $2, $3, $4)", [userId, kind, cost, modId]);
      try {
        walletSpendHook?.(userId);
      } catch {
        /* auto top-up must never break a generation */
      }
      return {
        via: "creem" as const,
        credits: (left?.credits ?? 0) + (left?.creem_credits ?? 0),
        refund: async () => {
          // Give the credits back to the wallet (idempotent per generation).
          await creemPost(`/v1/customer-credits/accounts/${wallet}/credit`, { amount: String(cost), reference: `refund:${genId}`, idempotency_key: `refund:${genId}` }).catch(() => null);
          await q("update users set creem_credits = creem_credits + $1 where id = $2", [cost, userId]);
          await q("insert into usage_events (user_id, kind, credits) values ($1, $2, $3)", [userId, `${kind}_refund`, -cost]);
        },
      };
    }
    // Wallet said no (e.g. insufficient_balance): resync the cache and fall back to local credits.
    console.warn(`[creem] debit refused ${r.status} ${String(r.data.code ?? r.data.message ?? "").slice(0, 80)}`);
    recordError("creem-debit", new Error(`${r.status} ${String(r.data.code ?? r.data.message ?? "").slice(0, 160)}`));
    void refreshCreemBalance(userId);
  }
  const localLeft = await local.charge(modId);
  const cached = await one<{ creem_credits: number }>("select creem_credits from users where id = $1", [userId]);
  return { credits: localLeft + (cached?.creem_credits ?? 0), refund: local.refund, via: "local" as const };
}

/** Self-service portal (cancel, change card, invoices) for a Creem customer. */
async function portalLink(customerId: string): Promise<string | null> {
  try {
    const r = await creem<{ customer_portal_link?: string }>("/v1/customers/billing", { customer_id: customerId });
    return r.customer_portal_link ?? null;
  } catch {
    return null;
  }
}

export function verifyCreemSignature(raw: Buffer, signature: string, secret = env("CREEM_WEBHOOK_SECRET")): boolean {
  if (!secret || !signature) return false;
  const expected = crypto.createHmac("sha256", secret).update(raw).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature.trim().toLowerCase());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

interface CreemEvent {
  id: string;
  eventType: string;
  object: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

type Order = { id: string; user_id: string; kind: string; item: string; period: string; amount: string; currency: string; status: string; meta?: { name?: string; seats?: number } | null };

/**
 * Webhook router (raw body). Injected helpers avoid a circular import with server-billing.ts.
 */
export function creemWebhookRouter(h: {
  recordPayment: (p: { userId: string | null; provider: string; ref: string; kind: string; item: string; amountCents: number; currency: string }) => Promise<boolean>;
  fulfil: (order: { id: string; user_id: string; kind: string; item: string; period: string; meta?: { name?: string; seats?: number } | null }, provider: string, extra?: { subId?: string; portal?: string }) => Promise<void>;
  extendTo: (userId: string, until: Date, subId: string) => Promise<boolean>;
}): Router {
  const r = express.Router();
  r.post("/api/billing/webhook/creem", express.raw({ type: "*/*", limit: "1mb" }), async (req, res) => {
    const raw = req.body as Buffer;
    if (!Buffer.isBuffer(raw) || !verifyCreemSignature(raw, String(req.get("creem-signature") ?? ""))) {
      return void res.status(401).json({ error: "bad signature" });
    }
    let ev: CreemEvent;
    try {
      ev = JSON.parse(raw.toString("utf8"));
    } catch {
      return void res.status(400).json({ error: "bad json" });
    }
    try {
      const o = ev.object ?? {};
      if (ev.eventType === "checkout.completed") {
        const orderId = String(o.request_id ?? o.metadata?.orderId ?? "");
        const order = await one<Order>("select * from gateway_orders where id = $1 and provider = 'creem'", [orderId]);
        if (order && order.status !== "paid") {
          await q("update gateway_orders set status = 'paid', ref = $1, updated_at = now() where id = $2", [String(o.order?.id ?? o.id ?? ""), order.id]);
          const fresh = await h.recordPayment({
            userId: order.user_id,
            provider: "creem",
            ref: String(o.order?.id ?? o.id ?? order.id),
            kind: order.kind === "pack" ? "pack" : "subscription",
            item: order.kind === "team" ? `team-${order.item}` : order.item,
            amountCents: Number(o.order?.amount ?? Math.round(Number(order.amount) * 100)),
            currency: String(o.order?.currency ?? order.currency).toUpperCase(),
          });
          const custId = String(o.customer?.id ?? o.order?.customer ?? "");
          if (custId) await q("update users set creem_customer_id = coalesce(creem_customer_id, $1) where id = $2", [custId, order.user_id]);
          if (fresh) {
            const subId = o.subscription?.id ? String(o.subscription.id) : undefined;
            const customerId = String(o.customer?.id ?? o.order?.customer ?? "");
            // Stable in-app link; a fresh Creem portal link is generated on every click.
            const portal = subId ? "/api/billing/creem/portal" : undefined;
            void customerId;
            await h.fulfil(order, "creem", { subId, portal });
            if (subId) await q("update users set plan_canceled = false where id = $1", [order.user_id]);
          }
          // Creem puts the credits into the wallet; make sure we know the wallet and its balance.
          await ensureCreemWallet(order.user_id);
          await refreshCreemBalance(order.user_id);
        }
      } else if (ev.eventType === "subscription.paid") {
        // Renewal: extend to the period end Creem reports. The first period was already granted by checkout.completed.
        const subId = String(o.id ?? "");
        const end = o.current_period_end_date ? new Date(o.current_period_end_date) : null;
        const user = await one<{ id: string; plan: string }>("select id, plan from users where plan_sub_id = $1", [subId]);
        // Team subscription (seat-based): extend the team and all its members.
        if (!user && subId && end && !Number.isNaN(end.getTime()) && teamHooks.renew) {
          const team = await teamHooks.renew(subId, end);
          if (team && o.last_transaction?.amount_paid) {
            await h.recordPayment({
              userId: team.ownerId,
              provider: "creem",
              ref: String(o.last_transaction_id ?? `${subId}:${o.current_period_end_date}`),
              kind: "subscription",
              item: `team-${team.plan}`,
              amountCents: Number(o.last_transaction.amount_paid),
              currency: String(o.last_transaction.currency ?? "USD").toUpperCase(),
            });
          }
        }
        if (user) await q("update users set plan_canceled = false where id = $1", [user.id]); // a renewal was paid → it renews
        if (user && end && !Number.isNaN(end.getTime())) {
          const extended = await h.extendTo(user.id, end, subId);
          if (extended && o.last_transaction?.amount_paid) {
            await h.recordPayment({
              userId: user.id,
              provider: "creem",
              ref: String(o.last_transaction_id ?? `${subId}:${o.current_period_end_date}`),
              kind: "subscription",
              item: user.plan,
              amountCents: Number(o.last_transaction.amount_paid),
              currency: String(o.last_transaction.currency ?? "USD").toUpperCase(),
            });
          }
        }
      } else if (ev.eventType === "credits.granted") {
        const cust = String(o.customer_id ?? o.customer?.id ?? o.account?.customer_id ?? "");
        const acct = String(o.account_id ?? o.account?.id ?? (String(o.id ?? "").startsWith("cca_") ? o.id : ""));
        const user = await one<{ id: string }>(
          "select id from users where (creem_customer_id = $1 and $1 <> '') or (creem_wallet_id = $2 and $2 <> '') limit 1",
          [cust, acct]
        );
        if (user) {
          // Creem may deliver product credits into its own "AI generation" account: if the grant names a different
          // account for this customer, follow it so the balance and debits use the account that really holds the credits.
          if (acct.startsWith("cca_")) await q("update users set creem_wallet_id = $1 where id = $2 and coalesce(creem_wallet_id, '') <> $1", [acct, user.id]);
          await refreshCreemBalance(user.id);
        }
      }
      else if (ev.eventType === "refund.created" || ev.eventType === "dispute.created") {
        // Money went back to the buyer (refund) or the bank opened a chargeback: the paid plan ends now, and the
        // negative amount is booked so Maliyyə stays true. Packs: the Creem wallet credits are Creem's to reverse.
        const subId = String(o.subscription?.id ?? o.subscription ?? "");
        const orderRef = String(o.order?.id ?? o.order ?? o.transaction?.order ?? "");
        const user =
          (subId && (await one<{ id: string; plan: string }>("select id, plan from users where plan_sub_id = $1", [subId]))) ||
          (orderRef && (await one<{ id: string; plan: string }>("select u.id, u.plan from gateway_orders g join users u on u.id = g.user_id where g.provider = 'creem' and g.ref = $1", [orderRef]))) ||
          null;
        if (user) {
          if (subId) await q("update users set plan = 'free', plan_until = now(), plan_sub_id = null where id = $1 and plan_sub_id = $2", [user.id, subId]);
          const amount = Number(o.refund_amount ?? o.amount ?? 0);
          await h.recordPayment({
            userId: user.id,
            provider: "creem",
            ref: `${ev.eventType}:${String(o.id ?? orderRef ?? subId)}`,
            kind: ev.eventType === "refund.created" ? "refund" : "dispute",
            item: user.plan,
            amountCents: -Math.abs(amount),
            currency: String(o.currency ?? o.refund_currency ?? "USD").toUpperCase(),
          });
          await refreshCreemBalance(user.id).catch(() => {});
        }
        console.warn(`[creem] ${ev.eventType} ${subId || orderRef} → ${user ? "plan closed" : "no matching user"}`);
      }
      else if (ev.eventType === "subscription.canceled" || ev.eventType === "subscription.scheduled_cancel") {
        // The plan still runs until plan_until; the billing page now says 'cancelled, ends on …' instead of 'next payment'.
        const subId = String(o.id ?? "");
        if (subId) {
          const u = await one<{ email: string; plan: string; plan_until: string | null }>(
            "update users set plan_canceled = true where plan_sub_id = $1 and not coalesce(plan_canceled, false) returning email, plan, plan_until",
            [subId]
          );
          if (u) {
            const { notifyAdmins } = await import("./server-adminnotify.ts");
            void notifyAdmins("🚪 Abunə ləğv edildi", `${u.email} · ${u.plan}${u.plan_until ? ` · ${new Date(u.plan_until).toISOString().slice(0, 10)} tarixinə qədər işləyir` : ""}`, "/#/settings/finance", "cancel");
          }
        }
      }
      // subscription.expired: nothing to do now — the plan simply runs until plan_until.
      res.json({ ok: true });
    } catch (e) {
      console.warn("[creem] webhook:", (e as Error).message);
      res.status(500).json({ error: "retry" }); // Creem retries
    }
  });
  return r;
}

/** GET /api/billing/creem/portal → { url } — a fresh link to the Creem customer portal (cancel, change card, invoices). */
export function creemPortalRouter(requireUser: express.RequestHandler): Router {
  const r = express.Router();
  r.get("/api/billing/creem/portal", requireUser, async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const userId = (req as unknown as { user?: { id: string } }).user?.id;
    try {
      const u = userId ? await one<{ creem_customer_id: string | null }>("select creem_customer_id from users where id = $1", [userId]) : null;
      const link = u?.creem_customer_id ? await portalLink(u.creem_customer_id) : null;
      res.json({ url: link || "https://www.creem.io/portal/login" });
    } catch {
      res.json({ url: "https://www.creem.io/portal/login" });
    }
  });
  return r;
}

/** Stores a pending checkout; the id travels to Creem as request_id. */
export async function createCreemOrder(userId: string, kind: string, item: string, period: string, amountUsd: number, meta?: Record<string, unknown>) {
  const row = await one<{ id: string }>(
    "insert into gateway_orders (user_id, provider, kind, item, period, amount, currency, meta) values ($1, 'creem', $2, $3, $4, $5, 'USD', $6) returning id",
    [userId, kind, item, period, amountUsd, meta ? JSON.stringify(meta) : null]
  );
  return row!.id;
}
