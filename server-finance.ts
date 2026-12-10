/**
 * Finance / tax book for the admin: income, fees, expenses, estimated taxes and profit per month,
 * quarter or year — computed from data Flex already has:
 *   • payments (Paddle: gross, sales tax, Paddle fee, earnings; crypto: gross, fee estimate)
 *   • AI usage costs (ai_usage × price list)
 *   • subscriptions marked "paid" in Admin → Ödənişlər (history)
 *   • manual entries (bank fees, other income/expenses) in finance_entries
 * Tax settings (rate, social insurance, USD→AZN) are editable because rules change; this is an
 * estimate for planning, not a filed declaration.
 */
import express from "express";
import type { Router } from "express";
import { one, q } from "./server-db.ts";
import { ah, HttpError, UUID_RE } from "./server-http.ts";
import { requireAdmin, requireUser } from "./server-auth.ts";
import { aiCostBetween, getCostSettings } from "./server-costs.ts";

export interface FinanceSettings {
  regime: "simplified";
  taxRatePct: number; // sadələşdirilmiş vergi, % of the base
  dsmfMonthlyAzn: number; // mandatory social insurance per month (fixed amount you pay)
  otherMonthlyAzn: number; // e.g. medical insurance or accountant
  usdAzn: number; // exchange rate used for the AZN view
  cryptoFeePct: number;
  localFeePct: number; // Epoint / Payriff contract rate // NOWPayments fee estimate
  paddleFeePct: number; // used only when Paddle didn't report the fee
  paddleFeeFixedUsd: number;
  creemFeePct: number; // Creem: 3.9% + $0.40 per sale (webhook doesn't report the fee)
  creemFeeFixedUsd: number;
}

const DEFAULTS: FinanceSettings = {
  regime: "simplified",
  taxRatePct: 2,
  dsmfMonthlyAzn: 0,
  otherMonthlyAzn: 0,
  usdAzn: 1.7,
  cryptoFeePct: 1,
  localFeePct: 2,
  paddleFeePct: 5,
  paddleFeeFixedUsd: 0.5,
  creemFeePct: 3.9,
  creemFeeFixedUsd: 0.4,
};

export async function getFinanceSettings(): Promise<FinanceSettings> {
  const row = await one<{ value: Partial<FinanceSettings> }>("select value from settings where key = 'finance'");
  return { ...DEFAULTS, ...(row?.value ?? {}) };
}

/** Period bounds (UTC): month n=1..12, quarter n=1..4, or the whole year. */
export function periodBounds(kind: "month" | "quarter" | "year", year: number, n: number) {
  if (kind === "year") return { from: new Date(Date.UTC(year, 0, 1)), to: new Date(Date.UTC(year + 1, 0, 1)), months: 12 };
  if (kind === "quarter") return { from: new Date(Date.UTC(year, (n - 1) * 3, 1)), to: new Date(Date.UTC(year, n * 3, 1)), months: 3 };
  return { from: new Date(Date.UTC(year, n - 1, 1)), to: new Date(Date.UTC(year, n, 1)), months: 1 };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export async function financeReport(kind: "month" | "quarter" | "year", year: number, n: number) {
  const s = await getFinanceSettings();
  const { from, to, months } = periodBounds(kind, year, n);
  const toUsd = (amount: number, currency: string) => (currency.toUpperCase() === "AZN" ? amount / s.usdAzn : amount);

  // ---- Sales ----
  const pays = await q<{
    provider: string;
    kind: string;
    item: string;
    amount_cents: number;
    currency: string;
    fee_cents: number | null;
    tax_cents: number | null;
    earnings_cents: number | null;
    created_at: string;
  }>("select provider, kind, item, amount_cents, currency, fee_cents, tax_cents, earnings_cents, created_at from payments where created_at >= $1 and created_at < $2 order by created_at", [
    from.toISOString(),
    to.toISOString(),
  ]);
  let gross = 0,
    salesTax = 0,
    fees = 0,
    earnings = 0,
    feesEstimated = false;
  const byProvider: Record<string, { count: number; gross: number; earnings: number }> = {};
  for (const p of pays) {
    const g = toUsd(p.amount_cents / 100, p.currency);
    let tax = p.tax_cents != null ? toUsd(p.tax_cents / 100, p.currency) : 0;
    let fee: number;
    if (p.fee_cents != null) fee = toUsd(p.fee_cents / 100, p.currency);
    else {
      feesEstimated = true;
      fee =
        p.provider === "crypto" ? (g * s.cryptoFeePct) / 100
        : p.provider === "epoint" || p.provider === "payriff" ? (g * s.localFeePct) / 100
        : p.provider === "creem" ? (g * s.creemFeePct) / 100 + s.creemFeeFixedUsd
        : (g * s.paddleFeePct) / 100 + s.paddleFeeFixedUsd;
    }
    const net = p.earnings_cents != null ? toUsd(p.earnings_cents / 100, p.currency) : Math.max(0, g - tax - fee);
    gross += g;
    salesTax += tax;
    fees += fee;
    earnings += net;
    const k = p.provider;
    byProvider[k] ??= { count: 0, gross: 0, earnings: 0 };
    byProvider[k].count++;
    byProvider[k].gross += g;
    byProvider[k].earnings += net;
  }

  // ---- Manual entries ----
  const entries = await q<{ id: string; day: string; kind: "income" | "expense"; category: string; amount: string; currency: string; note: string }>(
    "select id, to_char(day, 'YYYY-MM-DD') as day, kind, category, amount::text, currency, note from finance_entries where day >= $1 and day < $2 order by day",
    [from.toISOString().slice(0, 10), to.toISOString().slice(0, 10)]
  );
  const otherIncome = entries.filter((e) => e.kind === "income").reduce((n, e) => n + toUsd(Number(e.amount), e.currency), 0);
  const manualExpenses = entries.filter((e) => e.kind === "expense").reduce((n, e) => n + toUsd(Number(e.amount), e.currency), 0);

  // ---- Costs ----
  const ai = await aiCostBetween(from, to);
  const subs = (await getCostSettings()).subscriptions;
  const fromDay = from.toISOString().slice(0, 10);
  const toDay = to.toISOString().slice(0, 10);
  const subsPaid = subs
    .map((sub) => ({ name: sub.name, amount: sub.history.filter((h) => h.date >= fromDay && h.date < toDay).reduce((n, h) => n + h.amount, 0) }))
    .filter((x) => x.amount > 0);
  const subsTotal = subsPaid.reduce((n, x) => n + x.amount, 0);

  // ---- Taxes (estimate) ----
  // Creem/Paddle are resellers (Merchant of Record): what we receive from it is our revenue; sales tax it
  // collected from customers is theirs, not ours. Crypto: we are the seller, so gross counts.
  const taxBaseUsd = earnings + otherIncome;
  const taxBaseAzn = taxBaseUsd * s.usdAzn;
  const simplifiedTaxAzn = (taxBaseAzn * s.taxRatePct) / 100;
  const fixedAzn = (s.dsmfMonthlyAzn + s.otherMonthlyAzn) * months;
  const taxesUsd = (simplifiedTaxAzn + fixedAzn) / s.usdAzn;

  const expensesUsd = ai.total + subsTotal + manualExpenses;
  const profitUsd = earnings + otherIncome - expensesUsd - taxesUsd;

  // Simplified tax is declared per quarter, by the 20th of the month after it (check with the tax office).
  const qEnd = kind === "month" ? Math.ceil(n / 3) : kind === "quarter" ? n : 4;
  const due = new Date(Date.UTC(year, qEnd * 3, 20));

  return {
    period: { kind, year, n, from: fromDay, to: toDay, months },
    settings: s,
    sales: { count: pays.length, gross: r2(gross), salesTaxCollectedByPaddle: r2(salesTax), fees: r2(fees), feesEstimated, earnings: r2(earnings), byProvider },
    otherIncome: r2(otherIncome),
    expenses: {
      total: r2(expensesUsd),
      ai: r2(ai.total),
      aiByKind: ai.byKind.map((x) => ({ ...x, cost: r2(x.cost) })),
      subscriptions: r2(subsTotal),
      subscriptionsPaid: subsPaid.map((x) => ({ ...x, amount: r2(x.amount) })),
      manual: r2(manualExpenses),
    },
    tax: {
      baseUsd: r2(taxBaseUsd),
      baseAzn: r2(taxBaseAzn),
      simplifiedAzn: r2(simplifiedTaxAzn),
      fixedAzn: r2(fixedAzn),
      totalAzn: r2(simplifiedTaxAzn + fixedAzn),
      totalUsd: r2(taxesUsd),
      declarationDue: due.toISOString().slice(0, 10),
    },
    profit: { usd: r2(profitUsd), azn: r2(profitUsd * s.usdAzn) },
    entries,
  };
}

export function financeRouter(): Router {
  const r = express.Router();
  r.use(requireUser, requireAdmin);

  r.get(
    "/report",
    ah(async (req, res) => {
      const kind = req.query.kind === "quarter" || req.query.kind === "year" ? req.query.kind : "month";
      const now = new Date();
      const year = Number(req.query.year) || now.getUTCFullYear();
      const n = Number(req.query.n) || (kind === "quarter" ? Math.floor(now.getUTCMonth() / 3) + 1 : now.getUTCMonth() + 1);
      if (year < 2024 || year > 2100 || n < 1 || n > 12) throw new HttpError(400, "Yanlış dövr.");
      res.json(await financeReport(kind, year, n));
    })
  );

  r.put(
    "/settings",
    ah(async (req, res) => {
      const cur = await getFinanceSettings();
      const next = { ...cur };
      for (const k of ["taxRatePct", "dsmfMonthlyAzn", "otherMonthlyAzn", "usdAzn", "cryptoFeePct", "localFeePct", "creemFeePct", "creemFeeFixedUsd", "paddleFeePct", "paddleFeeFixedUsd"] as const) {
        const v = Number(req.body?.[k]);
        if (req.body?.[k] !== undefined && Number.isFinite(v) && v >= 0 && v <= 100_000) next[k] = v;
      }
      if (!(next.usdAzn > 0)) next.usdAzn = DEFAULTS.usdAzn;
      await q("insert into settings (key, value) values ('finance', $1) on conflict (key) do update set value = excluded.value", [JSON.stringify(next)]);
      res.json({ settings: next });
    })
  );

  r.post(
    "/entries",
    ah(async (req, res) => {
      const b = req.body ?? {};
      const day = String(b.day ?? "");
      const amount = Number(b.amount);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !(amount > 0) || amount > 10_000_000 || !["income", "expense"].includes(b.kind))
        throw new HttpError(400, "Tarix, növ və məbləğ lazımdır.");
      const row = await one(
        "insert into finance_entries (day, kind, category, amount, currency, note) values ($1, $2, $3, $4, $5, $6) returning id",
        [day, b.kind, String(b.category ?? "").slice(0, 60), amount, b.currency === "AZN" ? "AZN" : "USD", String(b.note ?? "").slice(0, 300)]
      );
      res.json(row);
    })
  );

  r.delete(
    "/entries/:id",
    ah(async (req, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(400, "Yanlış id.");
      await q("delete from finance_entries where id = $1", [req.params.id]);
      res.json({ ok: true });
    })
  );

  // CSV for the accountant: every sale and manual entry in the period.
  r.get(
    "/export.csv",
    ah(async (req, res) => {
      const kind = req.query.kind === "quarter" || req.query.kind === "year" ? req.query.kind : "month";
      const year = Number(req.query.year);
      const n = Number(req.query.n) || 1;
      const rep = await financeReport(kind, year, n);
      const { from, to } = periodBounds(kind, year, n);
      const pays = await q<{ created_at: string; provider: string; kind: string; item: string; amount_cents: number; currency: string; fee_cents: number | null; tax_cents: number | null; earnings_cents: number | null; provider_ref: string }>(
        "select created_at, provider, kind, item, amount_cents, currency, fee_cents, tax_cents, earnings_cents, provider_ref from payments where created_at >= $1 and created_at < $2 order by created_at",
        [from.toISOString(), to.toISOString()]
      );
      const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
      const lines = [["Tarix", "Növ", "Mənbə", "Məhsul", "Məbləğ", "Valyuta", "Komissiya", "Satış vergisi (Creem)", "Bizə çatan", "İstinad"].map(esc).join(",")];
      for (const p of pays)
        lines.push(
          [new Date(p.created_at).toISOString().slice(0, 10), "Satış", p.provider, `${p.kind} ${p.item}`, (p.amount_cents / 100).toFixed(2), p.currency, p.fee_cents != null ? (p.fee_cents / 100).toFixed(2) : "", p.tax_cents != null ? (p.tax_cents / 100).toFixed(2) : "", p.earnings_cents != null ? (p.earnings_cents / 100).toFixed(2) : "", p.provider_ref]
            .map(esc)
            .join(",")
        );
      for (const e of rep.entries) lines.push([e.day, e.kind === "income" ? "Gəlir" : "Xərc", "Əl ilə", `${e.category} ${e.note}`.trim(), e.amount, e.currency, "", "", "", ""].map(esc).join(","));
      for (const s of rep.expenses.subscriptionsPaid) lines.push([rep.period.from, "Xərc", "Abunə", s.name, s.amount, "USD", "", "", "", ""].map(esc).join(","));
      lines.push([rep.period.from, "Xərc", "AI xidmətləri", "Gemini / Runway / fal.ai və s. (hesablanmış)", rep.expenses.ai, "USD", "", "", "", ""].map(esc).join(","));
      lines.push("");
      lines.push([`Vergi bazası (AZN): ${rep.tax.baseAzn}`, `Sadələşdirilmiş vergi (${rep.settings.taxRatePct}%): ${rep.tax.simplifiedAzn} AZN`, `Sabit ödənişlər: ${rep.tax.fixedAzn} AZN`, `Xalis mənfəət: ${rep.profit.usd} USD / ${rep.profit.azn} AZN`].map(esc).join(","));
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="flex-maliyye-${rep.period.from}.csv"`);
      res.send("﻿" + lines.join("\n"));
    })
  );

  return r;
}
