import { localizeServer } from "./lib-i18n";
import { useEffect, useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";
import { IconCheck, IconZap } from "./ui-Icons";
import { ShowcaseStrip } from "./ui-Showcase";
import { isIosApp } from "./lib-native";

export interface PublicPlan {
  id: "free" | "plus" | "pro" | "max" | "ultra";
  name: string;
  tagline: string;
  priceMonthUsd: number;
  priceYearUsd: number;
  priceMonthAzn: number;
  priceYearAzn: number;
  monthlyCredits: number;
  dailyMessages: number;
  proModel: boolean;
  voiceMinutes: number;
  features: string[];
  purchasable: boolean;
  year: boolean;
}
export interface PublicPack {
  id: string;
  credits: number;
  priceUsd: number;
  priceAzn: number;
  purchasable: boolean;
}
interface Catalogue {
  providers: { card: boolean; local: boolean };
  gateways?: { id: string; label: string }[];
  plans: PublicPlan[];
  packs: PublicPack[];
}

/** Price shown to the visitor: USD — plus manat only for Azerbaijani-language users. */
const usdText = (usd: number) => `$${usd % 1 ? usd.toFixed(2) : usd}`;
const money = (usd: number, azn: number, lang: string) => (usd === 0 ? "0" : lang === "az" ? `${usdText(usd)} · ${azn} ₼` : usdText(usd));

/** Settings → Abunəlik: current plan, plan cards (monthly / yearly), credit packs, price per action. */
export function PlansSection() {
  const { t, user, config, toast, setUser, lang } = useApp();
  const [cat, setCat] = useState<Catalogue | null>(null);
  const [yearly, setYearly] = useState(false);
  // card = Creem (global), local = Epoint / Payriff in AZN.
  const [method, setMethod] = useState<"card" | "local">("card");
  const [busy, setBusy] = useState<string | null>(null);
  // Opened from a locked model/feature: the plan that unlocks it is scrolled to and highlighted (owner 2026-12-21).
  const [focusPlan] = useState<string | null>(() => {
    try {
      const v = sessionStorage.getItem("flex.planFocus");
      sessionStorage.removeItem("flex.planFocus");
      return v;
    } catch {
      return null;
    }
  });
  useEffect(() => {
    if (!cat || !focusPlan) return;
    const id = window.setTimeout(() => document.getElementById(`plan-${focusPlan}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 250);
    return () => window.clearTimeout(id);
  }, [cat, focusPlan]);

  useEffect(() => {
    api<Catalogue>("/billing/plans")
      .then((c) => {
        setCat(c);
        // No global card checkout yet but a local gateway is on → start on the local one.
        if (!c.providers.card && c.providers.local) setMethod("local");
      })
      .catch((e) => toast((e as Error).message));
    if (/[?&]failed=1/.test(location.hash)) {
      toast(t("payFailed"));
      history.replaceState(null, "", "#/settings/credits");
    }
    if (/[?&]paid=1/.test(location.hash)) {
      toast(t("payOk"));
      history.replaceState(null, "", "#/settings/credits");
      // Webhook may arrive a moment later: refresh the profile twice.
      const refresh = () => api<{ user: typeof user }>("/auth/me").then((r) => r.user && setUser(r.user)).catch(() => {});
      setTimeout(refresh, 3000);
      setTimeout(refresh, 10000);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const buy = async (kind: "plan" | "pack", id: string) => {
    setBusy(id);
    try {
      const r = await api<{ url?: string; upgraded?: boolean }>(method === "local" ? "/billing/pay" : "/billing/checkout", {
        method: "POST",
        body: { kind, id, period: yearly ? "year" : "month", provider: cat?.gateways?.[0]?.id, lang },
      });
      if (r.upgraded) {
        // Existing subscription moved to the new plan (prorated) — no second subscription, no new checkout page.
        toast(t("planChanged"));
        setBusy(null);
        api<{ user: Parameters<typeof setUser>[0] }>("/auth/me").then((x) => setUser(x.user)).catch(() => {});
        return;
      }
      if (r.url) location.href = r.url;
    } catch (e) {
      toast((e as Error).message);
      setBusy(null);
    }
  };

  const current = cat?.plans.find((p) => p.id === (user?.plan ?? "free"));
  const p = config?.pricing;
  const until = user?.planUntil && user.plan !== "free" ? new Date(user.planUntil).toLocaleDateString() : null;

  return (
    <div className="plans">
      <div className="credit-hero">
        <div className="faint" style={{ fontSize: 13 }}>{t("stBalance")}</div>
        <div className="credit-amount">
          <IconZap size={26} /> {user?.credits ?? 0}
        </div>
        <div className="faint" style={{ fontSize: 13 }}>
          Plan: <strong style={{ color: "var(--text)" }}>{current?.name ?? "Pulsuz"}</strong>
          {until ? ` · ${t("planUntil", { d: until })}` : ""}
          {current && current.monthlyCredits > 0 ? ` · ${t("planMonthlyCredits", { n: current.monthlyCredits })}` : ""}
        </div>
        {user?.planPortal && (
          <a
            className="btn btn-secondary"
            href={user.planPortal}
            target="_blank"
            rel="noreferrer"
            style={{ marginTop: 10 }}
            onClick={(e) => {
              // Creem: the portal link is short-lived, so ask the server for a fresh one.
              if (!user.planPortal?.startsWith("/api/")) return;
              e.preventDefault();
              const win = window.open("", "_blank");
              api<{ url: string }>(user.planPortal.replace(/^\/api/, ""))
                .then((r) => (win ? (win.location.href = r.url) : (window.location.href = r.url)))
                .catch(() => win?.close());
            }}
          >
            {t("manageSub")}
          </a>
        )}
      </div>

      {isIosApp() ? (
        // App Store 3.1.1: no outside purchase buttons or links inside the iPhone app.
        <div className="tool-empty">{t("plansOnWeb")}</div>
      ) : !cat ? (
        <div className="spinner" style={{ margin: 24 }} />
      ) : (
        <>
          {cat.providers.card && cat.providers.local && (
            <div className="pay-method segmented">
              {cat.providers.card && <button className={method === "card" ? "on" : ""} onClick={() => setMethod("card")}>💳 Kart ($)</button>}
              {cat.providers.local && <button className={method === "local" ? "on" : ""} onClick={() => setMethod("local")}>🇦🇿 Kart (₼)</button>}
            </div>
          )}
          <div className="plan-toggle segmented">
            <button className={!yearly ? "on" : ""} onClick={() => setYearly(false)}>{t("billMonthly")}</button>
            <button className={yearly ? "on" : ""} onClick={() => setYearly(true)}>
              {t("billYearly")} <span className="save">{t("twoMonthsFree")}</span>
            </button>
          </div>

          <div className="plan-grid">
            {cat.plans.filter((pl) => !yearly || pl.id === "free" || pl.priceYearUsd > 0 || pl.priceYearAzn > 0).map((pl) => {
              const isCurrent = pl.id === (user?.plan ?? "free");
              const usd = yearly ? pl.priceYearUsd : pl.priceMonthUsd;
              const azn = yearly ? pl.priceYearAzn : pl.priceMonthAzn;
              const canBuy =
                method === "local" ? pl.id !== "free" && azn > 0
                : cat.providers.card && pl.purchasable && (!yearly || pl.year);
              return (
                <div key={pl.id} id={`plan-${pl.id}`} className={`plan-card${pl.id === "pro" ? " featured" : ""}${isCurrent ? " current" : ""}${focusPlan === pl.id ? " plan-focus" : ""}`}>
                  {pl.id === "pro" && <span className="plan-badge">{t("mostPopular")}</span>}
                  <div className="plan-name">{localizeServer(pl.name)}</div>
                  <div className="faint plan-tag">{localizeServer(pl.tagline)}</div>
                  <div className="plan-price">
                    {pl.id === "free" ? "$0" : method === "local" ? `${azn} ₼` : money(usd, azn, lang)}
                    {pl.id !== "free" && <span className="faint">/{yearly ? t("planPerYear") : t("planPerMonth")}</span>}
                  </div>
                  <ul>
                    {pl.features.map((f) => (
                      <li key={f}>
                        <IconCheck size={14} /> {localizeServer(f)}
                      </li>
                    ))}
                  </ul>
                  {isCurrent ? (
                    <button className="btn btn-secondary" disabled>{t("currentPlan")}</button>
                  ) : pl.id === "free" ? (
                    <span />
                  ) : (
                    <button className="btn btn-primary" disabled={!canBuy || !!busy} onClick={() => buy("plan", pl.id)}>
                      {busy === pl.id ? <span className="spinner xs" /> : canBuy ? t("switchToPlan", { plan: pl.name }) : t("stSoon")}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {cat.packs.length > 0 && (
            <>
              <div className="settings-label" style={{ marginTop: 26 }}>{t("extraPacks")}</div>
              <div className="pack-grid">
                {cat.packs.map((pk) => (
                  <button
                    key={pk.id}
                    className="pack"
                    disabled={(method === "local" ? !(pk.priceAzn > 0) : !cat.providers.card || !pk.purchasable) || !!busy}
                    onClick={() => buy("pack", pk.id)}
                  >
                    <span className="pack-credits">
                      <IconZap size={16} /> {pk.credits}
                    </span>
                    <span className="faint">
                      {method === "local" ? `${pk.priceAzn} ₼` : cat.providers.card && pk.purchasable ? money(pk.priceUsd, pk.priceAzn, lang) : t("stSoon")}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}

          {method === "local" && (
            <p className="faint" style={{ fontSize: 12.5, marginTop: 14 }}>
              {t("aznNote", { g: cat.gateways?.map((g) => g.label).join(" / ") ?? "" })}
            </p>
          )}
          <p className="faint" style={{ fontSize: 12.5, marginTop: 14 }}>
            {t("cardNote")}
          </p>
        </>
      )}

      <ShowcaseStrip />

      <div className="settings-label" style={{ marginTop: 22 }}>{t("stPricing")}</div>
      <div className="settings-card">
        <div className="cost-row">
          <span className="cost-name">{t("stChatFree")}</span>
          <span />
          <span className="cost-val">0</span>
        </div>
        <div className="cost-row">
          <span className="cost-name">{t("stPerImage")}</span>
          <span />
          <span className="cost-val">{p?.imageCreditCost ?? "—"}</span>
        </div>
        <div className="cost-row">
          <span className="cost-name">{t("stPerVideo")}</span>
          <span />
          <span className="cost-val">{p?.videoCreditCost ?? "—"}</span>
        </div>
        {p?.runwayVideoCreditCost !== undefined && (
          <div className="cost-row">
            <span className="cost-name">Video (Runway)</span>
            <span />
            <span className="cost-val">{p.runwayVideoCreditCost}</span>
          </div>
        )}
      </div>
    </div>
  );
}
