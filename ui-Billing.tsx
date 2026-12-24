import { load as swrLoad, peek } from "./lib-swr";
import { useEffect, useState } from "react";
import { api } from "./lib-api";
import { localizeServer } from "./lib-i18n";
import { openViewer } from "./lib-files";
import { useApp } from "./state";
import { IconZap } from "./ui-Icons";
import { isIosApp } from "./lib-native";

/*
 * Billing page like fal's (owner 2026-12-23 'faldakı kimi'): balance + add credits, auto top-up, plan with the next
 * payment (or 'cancelled, ends on'), payment method (kept by Creem — Flex never sees the card), payment history and
 * credit activity. Data: GET /api/billing/account; auto top-up: PUT /api/billing/autotopup.
 */

interface Account {
  plan: { id: string; name: string; period: "month" | "year"; until: string | null; renews: boolean; canceled: boolean; priceUsd: number; monthlyCredits: number; manage: boolean };
  credits: { total: number; local: number; wallet: number };
  month: { spent: number; images: number; videos: number };
  payments: { at: string; kind: string; item: string; cents: number; currency: string; auto: boolean }[];
  activity: { at: string; kind: string; credits: number }[];
  autoTopup: { available: boolean; on: boolean; threshold: number; pack: string; monthCap: number; error: string | null; spentMonthUsd: number; cardSaved: boolean };
  packs: { id: string; credits: number; priceUsd: number }[];
}

const usd = (n: number) => `$${n % 1 ? n.toFixed(2) : n}`;
const money = (cents: number, cur: string) => {
  const v = Math.abs(cents) / 100;
  const s = cur.toUpperCase() === "USD" ? `$${v.toFixed(2)}` : `${v.toFixed(2)} ${cur.toUpperCase()}`;
  return cents < 0 ? `−${s}` : s;
};

/** Opens Creem's customer portal (card, receipts, cancel) — the link is short-lived, so ask the server each time. */
export function openBillingPortal() {
  const win = window.open("", "_blank");
  api<{ url: string }>("/billing/creem/portal")
    .then((r) => (win ? (win.location.href = r.url) : (window.location.href = r.url)))
    .catch(() => win?.close());
}

export function BillingPanel({ planNames, onBuyCredits, onChangePlan }: { planNames: Record<string, string>; onBuyCredits: () => void; onChangePlan: () => void }) {
  const { t, lang, toast } = useApp();
  const [a, setA] = useState<Account | null>(() => peek<Account>("/billing/account") ?? null);
  const [allPays, setAllPays] = useState(false);
  const [draft, setDraft] = useState<{ threshold: number; pack: string; monthCap: number } | null>(() => {
    const c = peek<Account>("/billing/account");
    return c ? { threshold: c.autoTopup.threshold, pack: c.autoTopup.pack, monthCap: c.autoTopup.monthCap } : null;
  });
  const [saving, setSaving] = useState(false);

  const load = () =>
    swrLoad<Account>("/billing/account")
      .then((r) => {
        setA(r);
        setDraft({ threshold: r.autoTopup.threshold, pack: r.autoTopup.pack, monthCap: r.autoTopup.monthCap });
      })
      .catch(() => {});
  useEffect(() => {
    void load();
  }, []);

  if (!a) return <div className="spinner" style={{ margin: 24 }} />;

  // Some browsers lack month names for a language and print 'M01' — fall back to English then.
  const fmt = (iso: string, o: Intl.DateTimeFormatOptions) => {
    const d = new Date(iso);
    const s = d.toLocaleDateString(lang, o);
    return /\bM\d/.test(s) ? d.toLocaleDateString("en-GB", o) : s;
  };
  const date = (iso: string) => fmt(iso, { day: "numeric", month: "long", year: "numeric" });
  const short = (iso: string) => fmt(iso, { day: "numeric", month: "short" });
  const planName = (id: string) => localizeServer(planNames[id] ?? a.plan.name ?? id);

  const payLabel = (p: Account["payments"][number]) => {
    if (p.kind === "refund") return t("blPayRefund");
    if (p.kind === "dispute") return t("blPayDispute");
    if (p.kind === "pack") {
      const n = a.packs.find((x) => x.id === p.item)?.credits ?? (Number(p.item.replace(/\D/g, "")) || 0);
      return p.auto ? t("blPayAuto", { n }) : t("blPayPack", { n });
    }
    return t("blPayPlan", { p: planName(p.item.replace(/^team-/, "")) });
  };
  const actLabel = (k: string) =>
    k.startsWith("reward_") ? t("blActReward")
    : k.endsWith("_refund") ? t("blActRefund")
    : k === "image" ? t("blActImage")
    : k === "extend" ? t("blActExtend")
    : t("blActVideo");

  const saveAuto = async (on: boolean) => {
    if (!draft) return;
    setSaving(true);
    try {
      await api("/billing/autotopup", { method: "PUT", body: { on, ...draft } });
      toast(t("blAutoSaved"));
      await load();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const at = a.autoTopup;
  // App Store 3.1.1: no purchase buttons or outside payment links inside the iPhone app.
  const ios = isIosApp();
  const pays = allPays ? a.payments : a.payments.slice(0, 5);

  return (
    <div className="billing">
      {/* Balance */}
      <div className="settings-card bl-balance">
        <div className="faint bl-small">{t("blBalance")}</div>
        <div className="credit-amount">
          <IconZap size={26} /> {a.credits.total}
        </div>
        <div className="bl-row">
          {!ios && <button className="btn btn-secondary" onClick={onBuyCredits}>+ {t("blBuy")}</button>}
          {at.available && at.on && <span className="bl-chip">{t("blAutoOnChip")}</span>}
        </div>
        <div className="bl-line">
          <span className="faint">{t("blMonth")}</span>
          <span>{t("blMonthLine", { n: a.month.spent, i: a.month.images, v: a.month.videos })}</span>
        </div>
      </div>

      {/* Plan */}
      <div className="settings-label">{t("blPlan")}</div>
      <div className="settings-card">
        <div className="bl-plan-name">{planName(a.plan.id)}{a.plan.period === "year" && a.plan.until ? ` · ${t("blPayYear")}` : ""}</div>
        <div className="faint bl-small">
          {a.plan.id === "free" || !a.plan.until
            ? t("blFree")
            : a.plan.canceled
              ? t("blCanceled", { d: date(a.plan.until) })
              : a.plan.renews
                ? t("blNext", { d: date(a.plan.until), p: usd(a.plan.priceUsd) })
                : t("planUntil", { d: date(a.plan.until) })}
        </div>
        {!ios && (
          <div className="bl-row">
            <button className="btn btn-secondary" onClick={onChangePlan}>{t("blChange")}</button>
          </div>
        )}
      </div>

      {/* Payment method — the card lives at Creem, never in Flex */}
      {a.plan.manage && !ios && (
        <>
          <div className="settings-label">{t("blCard")}</div>
          <div className="settings-card">
            <div className="faint bl-small">{t("blCardText")}</div>
            <div className="bl-row">
              <button className="btn btn-secondary" onClick={openBillingPortal}>{t("blCardChange")}</button>
            </div>
          </div>
        </>
      )}

      {/* Auto top-up */}
      {at.available && !ios && draft && a.packs.length > 0 && (
        <>
          <div className="settings-label">{t("blAuto")}</div>
          <div className="settings-card bl-auto">
            <div className="faint bl-small">{t("blAutoText")}</div>
            {!at.cardSaved && <div className="bl-note">{t("blAutoNeedCard")}</div>}
            {at.error && <div className="bl-note bl-err">{at.error === "cap" ? t("blAutoErrCap") : t("blAutoErr")}</div>}
            <label className="bl-field">
              <span>{t("blAutoWhen")}</span>
              <input className="input" type="number" min={0} max={5000} value={draft.threshold} onChange={(e) => setDraft({ ...draft, threshold: Number(e.target.value) })} />
            </label>
            <label className="bl-field">
              <span>{t("blAutoAdd")}</span>
              <select className="input" value={draft.pack} onChange={(e) => setDraft({ ...draft, pack: e.target.value })}>
                {a.packs.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.credits} · {usd(p.priceUsd)}
                  </option>
                ))}
              </select>
            </label>
            <label className="bl-field">
              <span>{t("blAutoCap")}</span>
              <input className="input" type="number" min={5} max={1000} value={draft.monthCap} onChange={(e) => setDraft({ ...draft, monthCap: Number(e.target.value) })} />
            </label>
            <div className="faint bl-small">{t("blAutoSpent", { s: at.spentMonthUsd.toFixed(2), c: String(at.monthCap) })}</div>
            <div className="bl-row">
              {at.on ? (
                <>
                  <button className="btn btn-primary" disabled={saving} onClick={() => saveAuto(true)}>{t("save")}</button>
                  <button className="btn btn-secondary" disabled={saving} onClick={() => saveAuto(false)}>{t("blAutoDisable")}</button>
                </>
              ) : (
                <button className="btn btn-primary" disabled={saving || !at.cardSaved} onClick={() => saveAuto(true)}>{t("blAutoEnable")}</button>
              )}
            </div>
          </div>
        </>
      )}

      {/* Payment history */}
      <div className="settings-label">{t("blHistory")}</div>
      <div className="settings-card bl-list">
        {a.payments.length === 0 ? (
          <div className="faint bl-small">{t("blHistEmpty")}</div>
        ) : (
          <>
            {pays.map((p, i) => (
              <div key={i} className="bl-item">
                <span className="bl-date faint">{short(p.at)}</span>
                <span className="bl-what">{payLabel(p)}</span>
                <span className={`bl-amt${p.cents < 0 ? " neg" : ""}`}>{money(p.cents, p.currency)}</span>
              </div>
            ))}
            {!allPays && a.payments.length > 5 && (
              <button className="btn btn-secondary bl-more" onClick={() => setAllPays(true)}>{t("blShowAll")}</button>
            )}
          </>
        )}
      </div>

      {/* Credit activity */}
      <div className="settings-label">{t("blActivity")}</div>
      <div className="settings-card bl-list">
        {a.activity.length === 0 ? (
          <div className="faint bl-small">{t("blActEmpty")}</div>
        ) : (
          a.activity.map((x, i) => (
            <div key={i} className="bl-item">
              <span className="bl-date faint">{short(x.at)}</span>
              <span className="bl-what">{actLabel(x.kind)}</span>
              <span className={`bl-amt${x.credits < 0 ? " neg" : " pos"}`}>
                {x.credits > 0 ? "+" : "−"}
                {Math.abs(x.credits)}
              </span>
            </div>
          ))
        )}
      </div>

      <button
        className="bl-link"
        onClick={() => openViewer({ url: `/refund-policy?lang=${lang === "az" ? "az" : "en"}`, name: "Flex", page: true })}
      >
        {t("blRefund")}
      </button>
    </div>
  );
}
