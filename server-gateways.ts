/**
 * Local card gateways (Azerbaijan): Epoint and Payriff — Visa, Mastercard and, where the merchant
 * account has them switched on, Apple Pay / Google Pay on the gateway's own hosted payment page.
 *
 * One checkout flow for every gateway:
 *   POST /api/billing/pay { provider, kind: "plan" | "pack", id, period }  →  { url }  (hosted page)
 *   gateway → POST /api/billing/<provider>/callback  →  verified  →  fulfilPurchase() once
 *
 * Each gateway is OFF until its keys are in Railway → Variables:
 *   Epoint:  EPOINT_PUBLIC_KEY, EPOINT_PRIVATE_KEY   (result URL in the Epoint cabinet: https://<host>/api/billing/epoint/callback)
 *   Payriff: PAYRIFF_SECRET_KEY                      (callback URL is sent with every order)
 * Amounts are charged in AZN from the plan's AZN price (admin → Plans).
 * Adding another gateway = one more entry in GATEWAYS with create() + a callback route.
 */
import crypto from "node:crypto";
import express from "express";
import type { Request, Router } from "express";
import { config } from "./server-config.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError } from "./server-http.ts";
import { requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { getBilling, grantPlan, recordPayment } from "./server-billing.ts";
import type { PlanId } from "./server-billing.ts";
import { teamHooks } from "./server-teamhooks.ts";

type GatewayId = "epoint" | "payriff";

interface CreateArgs {
  orderId: string;
  amount: number; // AZN, 2 decimals
  description: string;
  lang: "az" | "en" | "ru";
  successUrl: string;
  failUrl: string;
  callbackUrl: string;
}

interface Gateway {
  id: GatewayId;
  label: string;
  configured: () => boolean;
  create: (a: CreateArgs) => Promise<{ url: string; ref: string }>;
}

const env = (k: string) => process.env[k]?.trim() || "";

// ---- Epoint ----------------------------------------------------------------
// Every request and callback: data = base64(JSON), signature = base64(sha1_raw(private + data + private)).
const EPOINT_API = "https://epoint.az/api/1";

export function epointSign(data: string, privateKey = env("EPOINT_PRIVATE_KEY")): string {
  return crypto.createHash("sha1").update(privateKey + data + privateKey).digest("base64");
}

export function epointVerify(data: string, signature: string, privateKey = env("EPOINT_PRIVATE_KEY")): boolean {
  if (!privateKey || !data || !signature) return false;
  const a = Buffer.from(epointSign(data, privateKey));
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const epoint: Gateway = {
  id: "epoint",
  label: "Epoint",
  configured: () => Boolean(env("EPOINT_PUBLIC_KEY") && env("EPOINT_PRIVATE_KEY")),
  async create(a) {
    const data = Buffer.from(
      JSON.stringify({
        public_key: env("EPOINT_PUBLIC_KEY"),
        amount: a.amount.toFixed(2),
        currency: "AZN",
        language: a.lang,
        order_id: a.orderId,
        description: a.description,
        success_redirect_url: a.successUrl,
        error_redirect_url: a.failUrl,
      })
    ).toString("base64");
    const resp = await fetch(`${EPOINT_API}/request`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ data, signature: epointSign(data) }),
      signal: AbortSignal.timeout(15_000),
    });
    const r = (await resp.json().catch(() => ({}))) as { status?: string; redirect_url?: string; transaction?: string };
    if (!resp.ok || r.status !== "success" || !r.redirect_url) {
      console.warn(`[epoint] request ${resp.status} ${r.status ?? ""}`);
      throw new HttpError(502, "Ödəniş səhifəsi açılmadı. Bir az sonra yenidən cəhd edin.");
    }
    return { url: r.redirect_url, ref: String(r.transaction ?? "") };
  },
};

// ---- Payriff ---------------------------------------------------------------
// Orders are created with the secret key; callbacks are NOT trusted as-is — we re-read the order from Payriff.
const PAYRIFF_API = "https://api.payriff.com/api/v3";

const payriff: Gateway = {
  id: "payriff",
  label: "Payriff",
  configured: () => Boolean(env("PAYRIFF_SECRET_KEY")),
  async create(a) {
    const resp = await fetch(`${PAYRIFF_API}/orders`, {
      method: "POST",
      headers: { Authorization: env("PAYRIFF_SECRET_KEY"), "Content-Type": "application/json" },
      body: JSON.stringify({
        amount: Number(a.amount.toFixed(2)),
        language: a.lang.toUpperCase(),
        currency: "AZN",
        description: a.description,
        callbackUrl: a.callbackUrl,
        cardSave: false,
        operation: "PURCHASE",
        metadata: { flexOrderId: a.orderId },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const r = (await resp.json().catch(() => ({}))) as { code?: string; payload?: { orderId?: string; paymentUrl?: string } };
    if (!resp.ok || r.code !== "00000" || !r.payload?.paymentUrl || !r.payload.orderId) {
      console.warn(`[payriff] order ${resp.status} ${r.code ?? ""}`);
      throw new HttpError(502, "Ödəniş səhifəsi açılmadı. Bir az sonra yenidən cəhd edin.");
    }
    return { url: r.payload.paymentUrl, ref: r.payload.orderId };
  },
};

/** Asks Payriff itself whether the order is paid (the callback body alone proves nothing). */
async function payriffPaid(orderId: string): Promise<{ paid: boolean; status: string }> {
  const resp = await fetch(`${PAYRIFF_API}/orders/${encodeURIComponent(orderId)}`, {
    headers: { Authorization: env("PAYRIFF_SECRET_KEY") },
    signal: AbortSignal.timeout(15_000),
  });
  const r = (await resp.json().catch(() => ({}))) as { code?: string; payload?: { paymentStatus?: string } };
  const status = String(r.payload?.paymentStatus ?? "").toUpperCase();
  return { paid: resp.ok && ["APPROVED", "PAID", "COMPLETED"].includes(status), status };
}

const GATEWAYS: Record<GatewayId, Gateway> = { epoint, payriff };

/** Gateways that are switched on, in order of preference. */
export const localGateways = () => (Object.values(GATEWAYS) as Gateway[]).filter((g) => g.configured()).map((g) => ({ id: g.id, label: g.label }));

// ---- Shared fulfilment (also used by Creem) ----------------------------------

export interface PurchaseOrder {
  id: string;
  user_id: string;
  kind: string; // "plan" | "pack"
  item: string;
  period: string; // "month" | "year"
  meta?: { name?: string; seats?: number } | null; // team orders: team name + seats
}

/** Grants the plan time or the credits for a paid order. Call only after recordPayment() returned true. */
export async function fulfilPurchase(order: PurchaseOrder, provider: string, extra?: { subId?: string; portal?: string }) {
  if (order.kind === "team") {
    if (teamHooks.fulfil) await teamHooks.fulfil(order, extra);
    return;
  }
  const b = await getBilling();
  // Creem delivers credits into the buyer's Creem "generation" wallet itself (product delivery),
  // so adding them here too would double-credit.
  const creditsByProvider = provider !== "creem";
  if (order.kind === "pack") {
    if (!creditsByProvider) return;
    const pack = b.packs.find((p) => p.id === order.item);
    if (pack) {
      await q("update users set credits = credits + $1 where id = $2", [pack.credits, order.user_id]);
      await q("insert into usage_events (user_id, kind, credits) values ($1, 'purchase', $2)", [order.user_id, -pack.credits]);
    }
    return;
  }
  const cur = await one<{ plan: string; plan_until: string | null }>("select plan, plan_until from users where id = $1", [order.user_id]);
  // Buying the same plan again adds time on top of what is left.
  const startMs = cur?.plan === order.item && cur.plan_until ? Math.max(Date.now(), new Date(cur.plan_until).getTime()) : Date.now();
  const until = new Date(startMs);
  if (order.period === "year") until.setFullYear(until.getFullYear() + 1);
  else until.setMonth(until.getMonth() + 1);
  await grantPlan(order.user_id, order.item as PlanId, until, { provider, period: order.period, addCredits: creditsByProvider, subId: extra?.subId, portal: extra?.portal });
}

/** What is being bought and its AZN price (server-side prices only — never trust the client). */
export async function priceOf(kind: string, id: string, period: string) {
  const b = await getBilling();
  if (kind === "plan") {
    const p = b.plans.find((x) => x.id === id && x.enabled && x.id !== "free");
    return {
      azn: (period === "year" ? p?.priceYearAzn : p?.priceMonthAzn) ?? 0,
      usd: (period === "year" ? p?.priceYearUsd : p?.priceMonthUsd) ?? 0,
      title: `Flex ${p?.name ?? ""} — ${period === "year" ? "1 il" : "1 ay"}`,
    };
  }
  const p = b.packs.find((x) => x.id === id && x.enabled);
  return { azn: p?.priceAzn ?? 0, usd: p?.priceUsd ?? 0, title: `Flex ${p?.credits ?? ""} kredit` };
}

function origin(req: Request) {
  if (config.appUrl) return config.appUrl;
  const proto = req.get("x-forwarded-proto")?.split(",")[0]?.trim() || req.protocol;
  return `${proto}://${req.get("host")}`;
}

type OrderRow = PurchaseOrder & { provider: string; amount: string; currency: string; ref: string | null; status: string };

async function markPaid(order: OrderRow, ref: string) {
  await q("update gateway_orders set status = 'paid', updated_at = now() where id = $1", [order.id]);
  const fresh = await recordPayment({
    userId: order.user_id,
    provider: order.provider,
    ref: ref || order.id,
    kind: order.kind === "pack" ? "pack" : "subscription",
    item: order.item,
    amountCents: Math.round(Number(order.amount) * 100),
    currency: order.currency,
  });
  if (fresh) await fulfilPurchase(order, order.provider);
}

export function gatewaysRouter(): Router {
  const r = express.Router();

  // Start a payment on a local gateway → hosted page URL.
  r.post(
    "/pay",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const g = GATEWAYS[String(req.body?.provider ?? "") as GatewayId] ?? (Object.values(GATEWAYS) as Gateway[]).find((x) => x.configured());
      if (!g || !g.configured()) throw new HttpError(503, "Yerli kartla ödəniş hələ aktiv deyil.");
      const kind = req.body?.kind === "pack" ? "pack" : "plan";
      const period = req.body?.period === "year" ? "year" : "month";
      const item = String(req.body?.id ?? "").slice(0, 40);
      const price = await priceOf(kind, item, period);
      if (!(price.azn > 0)) throw new HttpError(400, "Bu seçim hələ AZN ilə satışda deyil.");
      const order = await one<{ id: string }>(
        "insert into gateway_orders (user_id, provider, kind, item, period, amount, currency) values ($1, $2, $3, $4, $5, $6, 'AZN') returning id",
        [req.user!.id, g.id, kind, item, period, price.azn]
      );
      const base = origin(req);
      const lang = req.body?.lang === "en" ? "en" : req.body?.lang === "ru" ? "ru" : "az";
      const { url, ref } = await g.create({
        orderId: order!.id,
        amount: price.azn,
        description: price.title,
        lang,
        successUrl: `${base}/#/settings/credits?paid=1`,
        failUrl: `${base}/#/settings/credits?failed=1`,
        callbackUrl: `${base}/api/billing/${g.id}/callback`,
      });
      await q("update gateway_orders set ref = $1, updated_at = now() where id = $2", [ref || null, order!.id]);
      res.json({ url });
    })
  );

  // Epoint result callback (form post: data + signature).
  r.post(
    "/epoint/callback",
    express.urlencoded({ extended: false, limit: "64kb" }),
    ah(async (req, res) => {
      const data = String(req.body?.data ?? "");
      if (!epointVerify(data, String(req.body?.signature ?? ""))) return void res.status(401).json({ error: "bad signature" });
      let body: { status?: string; order_id?: string; transaction?: string; amount?: string | number };
      try {
        body = JSON.parse(Buffer.from(data, "base64").toString("utf8"));
      } catch {
        return void res.status(400).json({ error: "bad data" });
      }
      const order = await one<OrderRow>("select * from gateway_orders where id = $1 and provider = 'epoint'", [String(body.order_id ?? "")]);
      if (!order) return void res.json({ ok: true });
      if (String(body.status).toLowerCase() !== "success") {
        await q("update gateway_orders set status = $1, updated_at = now() where id = $2 and status <> 'paid'", [String(body.status ?? "failed").slice(0, 40), order.id]);
        return void res.json({ ok: true });
      }
      // The amount must match what we asked for.
      if (body.amount != null && Math.abs(Number(body.amount) - Number(order.amount)) > 0.009) {
        console.warn(`[epoint] amount mismatch on ${order.id}`);
        return void res.status(400).json({ error: "amount mismatch" });
      }
      await markPaid(order, String(body.transaction ?? order.id));
      res.json({ ok: true });
    })
  );

  // Payriff callback: only the order id is used; the status comes from Payriff's API.
  r.post(
    "/payriff/callback",
    ah(async (req, res) => {
      const b = (req.body ?? {}) as { payload?: { orderId?: string }; orderId?: string };
      const ref = String(b.payload?.orderId ?? b.orderId ?? "");
      if (!ref || !env("PAYRIFF_SECRET_KEY")) return void res.json({ ok: true });
      const order = await one<OrderRow>("select * from gateway_orders where ref = $1 and provider = 'payriff'", [ref]);
      if (!order) return void res.json({ ok: true });
      const { paid, status } = await payriffPaid(ref);
      if (!paid) {
        await q("update gateway_orders set status = $1, updated_at = now() where id = $2 and status <> 'paid'", [(status || "pending").toLowerCase().slice(0, 40), order.id]);
        return void res.json({ ok: true });
      }
      await markPaid(order, ref);
      res.json({ ok: true });
    })
  );

  return r;
}
