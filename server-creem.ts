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
import crypto from "node:crypto";
import express from "express";
import type { Router } from "express";
import { one, q } from "./server-db.ts";
import { HttpError } from "./server-http.ts";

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
  successUrl: string;
  meta: Record<string, string>;
}): Promise<string> {
  const r = await creem<{ checkout_url?: string }>("/v1/checkouts", {
    product_id: p.productId,
    request_id: p.orderId,
    customer: { email: p.email },
    success_url: p.successUrl,
    metadata: p.meta,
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

type Order = { id: string; user_id: string; kind: string; item: string; period: string; amount: string; currency: string; status: string };

/**
 * Webhook router (raw body). Injected helpers avoid a circular import with server-billing.ts.
 */
export function creemWebhookRouter(h: {
  recordPayment: (p: { userId: string | null; provider: string; ref: string; kind: string; item: string; amountCents: number; currency: string }) => Promise<boolean>;
  fulfil: (order: { id: string; user_id: string; kind: string; item: string; period: string }, provider: string, extra?: { subId?: string; portal?: string }) => Promise<void>;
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
            item: order.item,
            amountCents: Number(o.order?.amount ?? Math.round(Number(order.amount) * 100)),
            currency: String(o.order?.currency ?? order.currency).toUpperCase(),
          });
          if (fresh) {
            const subId = o.subscription?.id ? String(o.subscription.id) : undefined;
            const customerId = String(o.customer?.id ?? o.order?.customer ?? "");
            const portal = subId && customerId ? (await portalLink(customerId)) ?? undefined : undefined;
            await h.fulfil(order, "creem", { subId, portal });
          }
        }
      } else if (ev.eventType === "subscription.paid") {
        // Renewal: extend to the period end Creem reports. The first period was already granted by checkout.completed.
        const subId = String(o.id ?? "");
        const end = o.current_period_end_date ? new Date(o.current_period_end_date) : null;
        const user = await one<{ id: string; plan: string }>("select id, plan from users where plan_sub_id = $1", [subId]);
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
      }
      // subscription.canceled / expired: nothing to do now — the plan simply runs until plan_until.
      res.json({ ok: true });
    } catch (e) {
      console.warn("[creem] webhook:", (e as Error).message);
      res.status(500).json({ error: "retry" }); // Creem retries
    }
  });
  return r;
}

/** Stores a pending checkout; the id travels to Creem as request_id. */
export async function createCreemOrder(userId: string, kind: string, item: string, period: string, amountUsd: number) {
  const row = await one<{ id: string }>(
    "insert into gateway_orders (user_id, provider, kind, item, period, amount, currency) values ($1, 'creem', $2, $3, $4, $5, 'USD') returning id",
    [userId, kind, item, period, amountUsd]
  );
  return row!.id;
}
