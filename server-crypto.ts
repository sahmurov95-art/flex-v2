/**
 * Crypto payments (USDT and 300+ coins) through NOWPayments hosted invoices.
 * Off until NOWPAYMENTS_API_KEY and NOWPAYMENTS_IPN_SECRET are set in Railway → Variables.
 * Crypto has no auto-renew: a plan bought with crypto runs for one month / one year, then the user pays again.
 * Flow: POST /api/billing/crypto → invoice URL → user pays → NOWPayments calls /api/billing/crypto/ipn
 * (HMAC-SHA512 signed) → plan or credits are granted once (payments table dedupes retries).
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

const apiKey = () => process.env.NOWPAYMENTS_API_KEY?.trim() || "";
const ipnSecret = () => process.env.NOWPAYMENTS_IPN_SECRET?.trim() || "";
const API = "https://api.nowpayments.io/v1";

export const cryptoConfigured = () => Boolean(apiKey() && ipnSecret());

function origin(req: Request) {
  if (config.appUrl) return config.appUrl;
  const proto = req.get("x-forwarded-proto")?.split(",")[0]?.trim() || req.protocol;
  return `${proto}://${req.get("host")}`;
}

/** NOWPayments signs JSON.stringify of the body with keys sorted at every level. */
function sortDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.keys(v as Record<string, unknown>)
        .sort()
        .map((k) => [k, sortDeep((v as Record<string, unknown>)[k])])
    );
  return v;
}

export function verifyIpn(body: unknown, signature: string, secret = ipnSecret()): boolean {
  if (!secret || !signature) return false;
  const expected = crypto.createHmac("sha512", secret).update(JSON.stringify(sortDeep(body))).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature.toLowerCase());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function cryptoRouter(): Router {
  const r = express.Router();

  r.post(
    "/",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      if (!cryptoConfigured()) throw new HttpError(503, "Kripto ödəniş hələ aktiv deyil.");
      const b = await getBilling();
      const kind = req.body?.kind === "pack" ? "pack" : "plan";
      const period = req.body?.period === "year" ? "year" : "month";
      const item = String(req.body?.id ?? "");
      let amount = 0;
      let title = "";
      if (kind === "plan") {
        const p = b.plans.find((x) => x.id === item && x.enabled && x.id !== "free");
        amount = (period === "year" ? p?.priceYearUsd : p?.priceMonthUsd) ?? 0;
        title = `Flex ${p?.name ?? ""} — ${period === "year" ? "1 il" : "1 ay"}`;
      } else {
        const p = b.packs.find((x) => x.id === item && x.enabled);
        amount = p?.priceUsd ?? 0;
        title = `Flex ${p?.credits ?? ""} kredit`;
      }
      if (!(amount > 0)) throw new HttpError(400, "Bu seçim hələ satışda deyil.");
      const order = await one<{ id: string }>(
        "insert into crypto_orders (user_id, kind, item, period, amount_usd) values ($1, $2, $3, $4, $5) returning id",
        [req.user!.id, kind, item, period, amount]
      );
      const base = origin(req);
      const resp = await fetch(`${API}/invoice`, {
        method: "POST",
        headers: { "x-api-key": apiKey(), "Content-Type": "application/json" },
        body: JSON.stringify({
          price_amount: amount,
          price_currency: "usd",
          order_id: order!.id,
          order_description: title,
          ipn_callback_url: `${base}/api/billing/crypto/ipn`,
          success_url: `${base}/#/settings/credits?paid=1`,
          cancel_url: `${base}/#/settings/credits`,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const data = (await resp.json().catch(() => ({}))) as { invoice_url?: string; id?: string | number; message?: string };
      if (!resp.ok || !data.invoice_url) {
        console.warn(`[crypto] invoice ${resp.status}`);
        throw new HttpError(502, "Kripto ödəniş səhifəsi açılmadı. Bir az sonra yenidən cəhd edin.");
      }
      await q("update crypto_orders set invoice_id = $1 where id = $2", [String(data.id ?? ""), order!.id]);
      res.json({ url: data.invoice_url });
    })
  );

  // Payment status callbacks from NOWPayments.
  r.post(
    "/ipn",
    ah(async (req, res) => {
      if (!verifyIpn(req.body, String(req.get("x-nowpayments-sig") ?? ""))) return void res.status(401).json({ error: "bad signature" });
      const body = req.body as { payment_id?: number | string; payment_status?: string; order_id?: string; price_amount?: number; actually_paid?: number };
      const order = await one<{ id: string; user_id: string; kind: string; item: string; period: string; amount_usd: string; status: string }>(
        "select * from crypto_orders where id = $1",
        [String(body.order_id ?? "")]
      );
      if (!order) return void res.json({ ok: true });
      await q("update crypto_orders set status = $1, updated_at = now() where id = $2", [String(body.payment_status ?? ""), order.id]);
      if (body.payment_status !== "finished") return void res.json({ ok: true });

      const fresh = await recordPayment({
        userId: order.user_id,
        provider: "crypto",
        ref: String(body.payment_id ?? order.id),
        kind: order.kind === "pack" ? "pack" : "subscription",
        item: order.item,
        amountCents: Math.round(Number(order.amount_usd) * 100),
        currency: "USD",
      });
      if (!fresh) return void res.json({ ok: true }); // retry of an already-fulfilled payment

      const b = await getBilling();
      if (order.kind === "pack") {
        const pack = b.packs.find((p) => p.id === order.item);
        if (pack) {
          await q("update users set credits = credits + $1 where id = $2", [pack.credits, order.user_id]);
          await q("insert into usage_events (user_id, kind, credits) values ($1, 'purchase', $2)", [order.user_id, -pack.credits]);
        }
      } else {
        const cur = await one<{ plan: string; plan_until: string | null }>("select plan, plan_until from users where id = $1", [order.user_id]);
        // Extending the same plan adds time on top of what's left.
        const startMs = cur?.plan === order.item && cur.plan_until ? Math.max(Date.now(), new Date(cur.plan_until).getTime()) : Date.now();
        const until = new Date(startMs);
        if (order.period === "year") until.setFullYear(until.getFullYear() + 1);
        else until.setMonth(until.getMonth() + 1);
        await grantPlan(order.user_id, order.item as PlanId, until, { provider: "crypto", period: order.period, addCredits: true });
      }
      res.json({ ok: true });
    })
  );

  return r;
}
