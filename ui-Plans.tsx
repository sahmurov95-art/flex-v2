import { useEffect, useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";
import { IconCheck, IconZap } from "./ui-Icons";
import { ShowcaseStrip } from "./ui-Showcase";
import { isIosApp } from "./lib-native";

export interface PublicPlan {
  id: "free" | "plus" | "pro";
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
  localMonth?: string | null;
  localYear?: string | null;
}
export interface PublicPack {
  id: string;
  credits: number;
  priceUsd: number;
  priceAzn: number;
  purchasable: boolean;
  local?: string | null;
}
interface Catalogue {
  providers: { card: boolean; local: boolean; crypto?: boolean };
  gateways?: { id: string; label: string }[];
  plans: PublicPlan[];
  packs: PublicPack[];
}

/**
 * Price shown to the visitor: Paddle's local price for their country when available (€, £, ₺, ₼ …),
 * otherwise USD — plus manat only for Azerbaijani-language users.
 */
const usdText = (usd: number) => `$${usd % 1 ? usd.toFixed(2) : usd}`;
const money = (usd: number, azn: number, local: string | null | undefined, lang: string) =>
  usd === 0 ? "0" : local || (lang === "az" ? `${usdText(usd)} · ${azn} ₼` : usdText(usd));

/** Settings → Abunəlik: current plan, plan cards (monthly / yearly), credit packs, price per action. */
export function PlansSection() {
  const { t, user, config, toast, setUser, lang } = useApp();
  const [cat, setCat] = useState<Catalogue | null>(null);
  const [yearly, setYearly] = useState(false);
  // card = Paddle (global), local = Epoint / Payriff in AZN, crypto = NOWPayments.
  const [method, setMethod] = useState<"card" | "local" | "crypto">("card");
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    api<Catalogue>("/billing/plans")
      .then((c) => {
        setCat(c);
        // No global card checkout yet but a local gateway is on → start on the local one.
        if (!c.providers.card && c.providers.local) setMethod("local");
      })
      .catch((e) => toast((e as Error).message));
    if (/[?&]failed=1/.test(location.hash)) {
      toast("Ödəniş alınmadı. Kartdan pul çıxılmayıbsa, yenidən cəhd edin.");
      history.replaceState(null, "", "#/settings/credits");
    }
    if (/[?&]paid=1/.test(location.hash)) {
      toast("Ödəniş qəbul edildi — planınız bir neçə saniyəyə aktivləşir");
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
      const r = await api<{ url: string }>(method === "crypto" ? "/billing/crypto" : method === "local" ? "/billing/pay" : "/billing/checkout", {
        method: "POST",
        body: { kind, id, period: yearly ? "year" : "month", provider: cat?.gateways?.[0]?.id, lang },
      });
      location.href = r.url;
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
          {until ? ` · ${until} tarixinədək` : ""}
          {current ? ` · hər ay ${current.monthlyCredits} kredit` : ""}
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
            Abunəliyi idarə et (kart, ləğv)
          </a>
        )}
      </div>

      {isIosApp() ? (
        // App Store 3.1.1: no outside purchase buttons or links inside the iPhone app.
        <div className="tool-empty">Planlar və kreditlər flexmind.app saytında idarə olunur. Saytda aldığın plan tətbiqdə avtomatik işləyir.</div>
      ) : !cat ? (
        <div className="spinner" style={{ margin: 24 }} />
      ) : (
        <>
          {[cat.providers.card, cat.providers.local, cat.providers.crypto].filter(Boolean).length > 1 && (
            <div className="pay-method segmented">
              {cat.providers.card && <button className={method === "card" ? "on" : ""} onClick={() => setMethod("card")}>💳 Kart ($)</button>}
              {cat.providers.local && <button className={method === "local" ? "on" : ""} onClick={() => setMethod("local")}>🇦🇿 Kart (₼)</button>}
              {cat.providers.crypto && <button className={method === "crypto" ? "on" : ""} onClick={() => setMethod("crypto")}>₮ Kripto</button>}
            </div>
          )}
          <div className="plan-toggle segmented">
            <button className={!yearly ? "on" : ""} onClick={() => setYearly(false)}>Aylıq</button>
            <button className={yearly ? "on" : ""} onClick={() => setYearly(true)}>
              İllik <span className="save">2 ay pulsuz</span>
            </button>
          </div>

          <div className="plan-grid">
            {cat.plans.map((pl) => {
              const isCurrent = pl.id === (user?.plan ?? "free");
              const usd = yearly ? pl.priceYearUsd : pl.priceMonthUsd;
              const azn = yearly ? pl.priceYearAzn : pl.priceMonthAzn;
              const canBuy =
                method === "crypto" ? pl.id !== "free" && usd > 0
                : method === "local" ? pl.id !== "free" && azn > 0
                : cat.providers.card && pl.purchasable && (!yearly || pl.year);
              return (
                <div key={pl.id} className={`plan-card${pl.id === "plus" ? " featured" : ""}${isCurrent ? " current" : ""}`}>
                  {pl.id === "plus" && <span className="plan-badge">Ən populyar</span>}
                  <div className="plan-name">{pl.name}</div>
                  <div className="faint plan-tag">{pl.tagline}</div>
                  <div className="plan-price">
                    {pl.id === "free" ? "$0" : method === "local" ? `${azn} ₼` : money(usd, azn, yearly ? pl.localYear : pl.localMonth, lang)}
                    {pl.id !== "free" && <span className="faint">/{yearly ? "il" : "ay"}</span>}
                  </div>
                  <ul>
                    {pl.features.map((f) => (
                      <li key={f}>
                        <IconCheck size={14} /> {f}
                      </li>
                    ))}
                  </ul>
                  {isCurrent ? (
                    <button className="btn btn-secondary" disabled>Hazırkı plan</button>
                  ) : pl.id === "free" ? (
                    <span />
                  ) : (
                    <button className="btn btn-primary" disabled={!canBuy || !!busy} onClick={() => buy("plan", pl.id)}>
                      {busy === pl.id ? <span className="spinner xs" /> : canBuy ? `${pl.name}-a keç` : "Tezliklə"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {cat.packs.length > 0 && (
            <>
              <div className="settings-label" style={{ marginTop: 26 }}>Əlavə kredit paketləri</div>
              <div className="pack-grid">
                {cat.packs.map((pk) => (
                  <button
                    key={pk.id}
                    className="pack"
                    disabled={(method === "crypto" ? !(pk.priceUsd > 0) : method === "local" ? !(pk.priceAzn > 0) : !cat.providers.card || !pk.purchasable) || !!busy}
                    onClick={() => buy("pack", pk.id)}
                  >
                    <span className="pack-credits">
                      <IconZap size={16} /> {pk.credits}
                    </span>
                    <span className="faint">
                      {method === "crypto" ? `$${pk.priceUsd}` : method === "local" ? `${pk.priceAzn} ₼` : cat.providers.card && pk.purchasable ? money(pk.priceUsd, pk.priceAzn, pk.local, lang) : "Tezliklə"}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}

          {method === "local" && (
            <p className="faint" style={{ fontSize: 12.5, marginTop: 14 }}>
              Manatla ödəniş ({cat.gateways?.map((g) => g.label).join(" / ")}): Visa, Mastercard, bankın icazə verdiyi halda Apple Pay və Google Pay.
              Avtomatik yenilənmə yoxdur — plan 1 ay / 1 il aktiv olur. Ödəniş təsdiqlənən kimi plan özü aktivləşir.
            </p>
          )}
          {method === "crypto" && (
            <p className="faint" style={{ fontSize: 12.5, marginTop: 14 }}>
              Kripto ilə: USDT, BTC, ETH və 300+ valyuta. Avtomatik yenilənmə yoxdur — plan 1 ay / 1 il aktiv olur, sonra yenidən ödəyirsiniz.
              Ödəniş blokçeyndə təsdiqlənəndən sonra (adətən bir neçə dəqiqə) plan özü aktivləşir.
            </p>
          )}
          <p className="faint" style={{ fontSize: 12.5, marginTop: 14 }}>
            Kartla ödəniş: Visa, Mastercard, Apple Pay, Google Pay. Abunəliyi istənilən vaxt ləğv edə bilərsiniz — ödənilmiş müddətin sonunadək
            istifadə davam edir. Qiymətlər ölkənizin valyutasında göstərilir (yerli vergi daxil ola bilər); yekun məbləğ ödəniş səhifəsində görünür.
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
