import { localizeServer } from "./lib-i18n";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { api } from "./lib-api";
import { SORTED_LANGUAGES as LANGUAGES } from "./lib-i18n";
import { LEGAL } from "./lib-brand";
import { useApp } from "./state";
import { FlexMark } from "./ui-Logo";
import { IconChat, IconCheck, IconCode, IconFile, IconFolder, IconPaperclip, IconGlobe, IconImage, IconMic, IconBranch, IconVideo } from "./ui-Icons";
import { InlineVideo } from "./ui-InlineVideo";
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
    { icon: IconFile, title: t("lpF7t"), text: t("lpF7d") },
    { icon: IconFolder, title: t("lpF8t"), text: t("lpF8d") },
    { icon: IconPaperclip, title: t("lpF4t"), text: t("lpF4d") },
    { icon: IconChat, title: t("lpF9t"), text: t("lpF9d") },
    { icon: IconBranch, title: t("lpF5t"), text: t("lpF5d") },
    { icon: IconGlobe, title: t("lpF6t"), text: t("lpF6d") },
  ];
  const core: Array<{ icon: typeof IconVideo; cover: "video" | "image" | "code" | "chat"; title: string; text: string; points: string[] }> = [
    { cover: "video", icon: IconVideo, title: t("lpVidT"), text: t("lpVidD"), points: [t("lpVidB1"), t("lpVidB2"), t("lpVidB3")] },
    { cover: "image", icon: IconImage, title: t("lpImgT"), text: t("lpImgD"), points: [t("lpImgB1"), t("lpImgB2"), t("lpImgB3")] },
    { cover: "code", icon: IconCode, title: t("lpCodeT"), text: t("lpCodeD"), points: [t("lpCodeB1"), t("lpCodeB2"), t("lpCodeB3")] },
    { cover: "chat", icon: IconMic, title: t("lpTextT"), text: t("lpTextD"), points: [t("lpTextB1"), t("lpTextB2"), t("lpTextB3")] },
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
            <article className="lp-core-card has-cover" key={c.title}>
              {/* real example on top as the card's picture (owner 2026-12-22 'küncdə yox, yuxarıda fon kimi') */}
              <CoreCover kind={c.cover} icon={c.icon} />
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

/** Top picture of a capability card: a real Flex result (video plays muted) or a small true-to-life mock. */
function CoreCover({ kind, icon: I }: { kind: "video" | "image" | "code" | "chat"; icon: typeof IconVideo }) {
  const { t } = useApp();
  const items = useShowcase();
  const it = kind === "video" || kind === "image" ? items?.find((x) => x.kind === kind) : undefined;
  return (
    <div className={`lp-cover lp-cover-${kind}`} aria-hidden="true">
      {it ? (
        it.kind === "video" ? (
          <InlineVideo src={it.media_url} poster={it.media_url.startsWith("/api/media/") ? `${it.media_url}/poster?v=2` : undefined} />
        ) : (
          <img src={it.media_url} alt="" loading="lazy" decoding="async" />
        )
      ) : kind === "code" ? (
        <pre className="lp-mock-code">
          <span className="k">export</span> <span className="k">function</span> <span className="f">Hero</span>() {"{"}
          {"\n  "}<span className="k">return</span> {"<"}<span className="f">section</span>{">"}
          {"\n    "}{"<"}<span className="f">h1</span>{">"}<span className="s">{t("lpCoverCodeH")}</span>{"</"}<span className="f">h1</span>{">"}
          {"\n  "}{"</"}<span className="f">section</span>{">"};
          {"\n}"}
        </pre>
      ) : kind === "chat" ? (
        <div className="lp-mock-chat">
          <span className="u">{t("lpCoverChatAsk")}</span>
          <span className="a">
            <FlexMark size={14} /> {t("lpCoverChatGet")}
          </span>
        </div>
      ) : (
        <span className="lp-cover-art">
          <I size={40} />
        </span>
      )}
      <span className="lp-cover-tag">
        <I size={14} />
      </span>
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
