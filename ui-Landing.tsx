import { localizeServer } from "./lib-i18n";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { api } from "./lib-api";
import { SORTED_LANGUAGES as LANGUAGES } from "./lib-i18n";
import { LEGAL } from "./lib-brand";
import { useApp } from "./state";
import { FlexMark } from "./ui-Logo";
import { IconCheck, IconCode, IconPaperclip, IconGlobe, IconImage, IconMic, IconBranch, IconPencil, IconVideo } from "./ui-Icons";
import type { PublicPlan } from "./ui-Plans";
import { ShowcaseStrip, useShowcase } from "./ui-Showcase";
import { ExploreHome } from "./ui-Explore";

/** Public home page for visitors who are not signed in (also what Creem/Google reviewers see). */
export function Landing({ onAuth }: { onAuth: (mode: "login" | "signup") => void }) {
  const { t, lang, setLang } = useApp();
  const [plans, setPlans] = useState<PublicPlan[] | null>(null);

  useEffect(() => {
    api<{ plans: PublicPlan[] }>("/billing/plans")
      .then((r) => setPlans(r.plans))
      .catch(() => setPlans([]));
  }, []);

  const features = [
    { icon: IconCode, title: t("lpF1t"), text: t("lpF1d") },
    { icon: IconImage, title: t("lpF2t"), text: t("lpF2d") },
    { icon: IconMic, title: t("lpF3t"), text: t("lpF3d") },
    { icon: IconPaperclip, title: t("lpF4t"), text: t("lpF4d") },
    { icon: IconBranch, title: t("lpF5t"), text: t("lpF5d") },
    { icon: IconGlobe, title: t("lpF6t"), text: t("lpF6d") },
  ];
  const core = [
    { icon: IconVideo, title: t("lpVidT"), text: t("lpVidD"), points: [t("lpVidB1"), t("lpVidB2"), t("lpVidB3")] },
    { icon: IconImage, title: t("lpImgT"), text: t("lpImgD"), points: [t("lpImgB1"), t("lpImgB2"), t("lpImgB3")] },
    { icon: IconCode, title: t("lpCodeT"), text: t("lpCodeD"), points: [t("lpCodeB1"), t("lpCodeB2"), t("lpCodeB3")] },
    { icon: IconMic, title: t("lpTextT"), text: t("lpTextD"), points: [t("lpTextB1"), t("lpTextB2"), t("lpTextB3")] },
  ];
  const faq = [
    [t("lpQ1"), t("lpA1")],
    [t("lpQ2"), t("lpA2c")],
    [t("lpQ3"), t("lpA3")],
    [t("lpQ4"), t("lpA4")],
  ];
  const q = lang === "en" ? "?lang=en" : "";
  const price = (p: PublicPlan) =>
    p.id === "free" ? "$0" : (lang === "az" ? `$${p.priceMonthUsd} · ${p.priceMonthAzn} ₼` : `$${p.priceMonthUsd}`);

  return (
    <div className="lp scroll">
      <header className="lp-top">
        <a className="lp-brand" href="/">
          <FlexMark size={26} /> Flex
        </a>
        <span style={{ flex: 1 }} />
        {/* Compact picker: globe + language code; the real (native) list opens on tap. */}
        <label className="lp-langbtn" title={t("sLanguage")}>
          <IconGlobe size={16} />
          <span>{lang.split("-")[0].toUpperCase()}</span>
          <select value={lang} onChange={(e) => setLang(e.target.value)} aria-label={t("sLanguage")}>
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
        <button className="btn btn-ghost" onClick={() => onAuth("login")}>
          {t("lpLogin")}
        </button>
      </header>

      {/* Explore-style top (owner 2026-12-22): prompt box, tools, ideas, real Flex results. The prompt is kept
          (sessionStorage flex.compose) and sent right after sign-up. */}
      <ExploreHome
        loggedIn={false}
        onStart={(text, mode, opts) => {
          try {
            sessionStorage.setItem("flex.compose", JSON.stringify({ text, mode, opts }));
          } catch {
            /* private mode */
          }
          onAuth("signup");
        }}
        onNavigate={() => onAuth("signup")}
      />
      <div className="lp-cta lp-cta-under">
        <button className="btn btn-primary lg" onClick={() => onAuth("signup")}>
          {t("lpStart")}
        </button>
        <button className="btn btn-secondary lg" onClick={() => document.getElementById("plans")?.scrollIntoView({ behavior: "smooth" })}>
          {t("lpSeePlans")}
        </button>
      </div>

      <section className="lp-section" id="capabilities">
        <h2>{t("lpCoreTitle")}</h2>
        <div className="lp-core">
          {core.map((c) => (
            <article className="lp-core-card" key={c.title}>
              <span className="lp-ficon">
                <c.icon size={22} />
              </span>
              <h3>{c.title}</h3>
              <p>{c.text}</p>
              <ul>
                {c.points.map((x) => (
                  <li key={x}>
                    <IconCheck size={14} /> {x}
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </section>

      <section className="lp-section lp-modes">
        <h2>{t("lpModesTitle")}</h2>
        <p className="lp-sub">{t("lpModesText")}</p>
        <ModesDemo />
      </section>

      <section className="lp-section">
        <h2>{t("lpFeaturesTitle")}</h2>
        <div className="lp-features">
          {features.map((f) => (
            <div className="lp-feature" key={f.title}>
              <span className="lp-ficon">
                <f.icon size={20} />
              </span>
              <strong>{f.title}</strong>
              <p>{f.text}</p>
            </div>
          ))}
        </div>
      </section>


      <section className="lp-section" id="plans">
        <h2>{t("lpPricingTitle")}</h2>
        <p className="lp-sub">{t("lpPricingText")}</p>
        <div className="plan-grid">
          {(plans ?? []).map((p) => (
            <div key={p.id} className={`plan-card${p.id === "plus" ? " featured" : ""}`}>
              <div className="plan-name">{localizeServer(p.name)}</div>
              <div className="faint plan-tag">{localizeServer(p.tagline)}</div>
              <div className="plan-price">
                {price(p)}
                {p.id !== "free" && <span className="faint">/{t("perMonthShort")}</span>}
              </div>
              <ul>
                {p.features.map((f) => (
                  <li key={f}>
                    <IconCheck size={14} /> {localizeServer(f)}
                  </li>
                ))}
              </ul>
              <button className={`btn ${p.id === "plus" ? "btn-primary" : "btn-secondary"}`} onClick={() => onAuth("signup")}>
                {t("lpStart")}
              </button>
            </div>
          ))}
        </div>
      </section>

      <section className="lp-section lp-faq">
        <h2>{t("lpFaqTitle")}</h2>
        {faq.map(([qq, a]) => (
          <details key={qq}>
            <summary>{qq}</summary>
            <p>{a}</p>
          </details>
        ))}
      </section>

      <section className="lp-section lp-final">
        <h2>{t("lpCtaTitle")}</h2>
        <p className="lp-sub">{t("lpCtaText")}</p>
        <button className="btn btn-primary lg" onClick={() => onAuth("signup")}>
          {t("lpStart")}
        </button>
      </section>

      <section className="lp-section" id="contact">
        <ContactForm />
      </section>

      <footer className="lp-foot">
        <div className="lp-links">
          <a href={`/about${q}`}>{t("lpAbout")}</a>
          <a href={`/terms${q}`}>{t("authTerms")}</a>
          <a href={`/privacy${q}`}>{t("authPrivacy")}</a>
          <a href={`/refund-policy${q}`}>{t("refundsTitle")}</a>
          <a href={`/acceptable-use${q}`}>{t("aupTitle")}</a>
          <a href={`/ai-notice${q}`}>{t("aiNoticeTitle")}</a>
          <a href="/" onClick={(e) => { e.preventDefault(); document.getElementById("contact")?.scrollIntoView({ behavior: "smooth" }); }}>{t("lpContact")}</a>
        </div>
        <div className="faint">
          © {new Date().getFullYear()} Flex · Sharif Shahmurov. {t("lpRights")}
        </div>
      </footer>
    </div>
  );
}

/** Support form — used on the landing page and in Settings → Support. */
export function ContactForm({ defaultEmail = "", compact = false }: { defaultEmail?: string; compact?: boolean }) {
  const { t, toast, lang } = useApp();
  const [email, setEmail] = useState(defaultEmail);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [hp, setHp] = useState(""); // honeypot: bots fill every field

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api("/support", { method: "POST", body: { email, message, website: hp, page: location.pathname + location.hash, lang } });
      setSent(true);
      setMessage("");
    } catch (err) {
      toast((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className={`contact${compact ? " compact" : ""}`} onSubmit={submit}>
      {!compact && <h2>{t("supportTitle")}</h2>}
      <p className={compact ? "faint" : "lp-sub"}>{t("supportText")}</p>
      {sent ? (
        <div className="cost-alert soft">{t("supportSent")}</div>
      ) : (
        <>
          <input className="input" type="email" required placeholder={t("supportEmail")} value={email} onChange={(e) => setEmail(e.target.value)} />
          <textarea className="input" required minLength={5} maxLength={4000} rows={5} placeholder={t("supportMessage")} value={message} onChange={(e) => setMessage(e.target.value)} />
          <input className="hp" tabIndex={-1} autoComplete="off" value={hp} onChange={(e) => setHp(e.target.value)} aria-hidden="true" />
          <div className="contact-actions">
            <button className="btn btn-primary" disabled={busy}>
              {busy ? <span className="spinner xs" /> : t("supportSend")}
            </button>
            {LEGAL.whatsapp && <a className="btn btn-secondary wa-btn" href={`https://wa.me/${LEGAL.whatsapp.replace(/\D/g, "")}`} target="_blank" rel="noopener noreferrer">
              <WhatsAppIcon /> WhatsApp
            </a>}
          </div>
        </>
      )}
    </form>
  );
}

function WhatsAppIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6a2.7 2.7 0 0 0 1.8-1.2 2.2 2.2 0 0 0 .2-1.2c-.1-.1-.3-.2-.5-.3z" />
    </svg>
  );
}

/** "One window, four modes": tap a mode → an example request and what Flex gives back (true, no fake results). */
function ModesDemo() {
  const { t } = useApp();
  const [mode, setMode] = useState<"text" | "image" | "video" | "code">("text");
  const modes = [
    { id: "text", icon: IconPencil, label: t("wsText"), ask: t("lpDemoTextAsk"), get: t("lpDemoTextGet") },
    { id: "image", icon: IconImage, label: t("wsImage"), ask: t("lpDemoImageAsk"), get: t("lpDemoImageGet") },
    { id: "video", icon: IconVideo, label: t("wsVideo"), ask: t("lpDemoVideoAsk"), get: t("lpDemoVideoGet") },
    { id: "code", icon: IconCode, label: t("wsCode"), ask: t("lpDemoCodeAsk"), get: t("lpDemoCodeGet") },
  ] as const;
  const cur = modes.find((m) => m.id === mode)!;
  return (
    <div className="lp-demo">
      <div className="ws-tabs lp-ws" role="tablist">
        {modes.map((m) => (
          <button key={m.id} role="tab" aria-selected={mode === m.id} className={mode === m.id ? "on" : ""} onClick={() => setMode(m.id)}>
            <m.icon size={15} /> {m.label}
          </button>
        ))}
      </div>
      <div className="lp-demo-card" key={mode}>
        <div className="lp-demo-ask">{cur.ask}</div>
        <div className="lp-demo-get">
          <span className="lp-demo-mark"><FlexMark size={18} /></span>
          <p>{cur.get}</p>
        </div>
      </div>
    </div>
  );
}

/** Real examples made with Flex (chosen by the owner); the whole section hides while there are none. */
function LandingShowcase({ title }: { title: string }) {
  const items = useShowcase();
  if (!items?.length) return null;
  return (
    <section className="lp-section">
      <h2>{title}</h2>
      <div className="lp-showcase">
        <ShowcaseStrip title=" " />
      </div>
    </section>
  );
}
