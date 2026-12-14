import { LANGUAGES } from "./lib-i18n";
import { useState } from "react";
import type { FormEvent } from "react";
import { api, session } from "./lib-api";
import type { User } from "./lib-api";
import { useApp } from "./state";
import { FlexMark } from "./ui-Logo";
import { IconArrowLeft, IconGoogle } from "./ui-Icons";
import { lazy, Suspense } from "react";
const LegalModal = lazy(() => import("./ui-Legal").then((m) => ({ default: m.LegalModal })));
import type { LegalId } from "./lib-legal";

export function AuthScreen({
  initialError,
  initialMode = "login",
  onBack,
}: {
  initialError?: string;
  initialMode?: "login" | "signup";
  onBack?: () => void;
}) {
  const { t, config, setUser, lang, setLang } = useApp();
  const [legal, setLegal] = useState<LegalId | null>(null);
  const [mode, setMode] = useState<"login" | "signup" | "forgot" | "magic">(initialMode);
  const [sent, setSent] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(initialError || "");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (mode === "forgot" || mode === "magic") {
        await api(mode === "forgot" ? "/auth/forgot" : "/auth/magic", { body: { email, lang } });
        setSent(true);
        return;
      }
      const r = await api<{ token: string; user: User }>(`/auth/${mode}`, {
        body: mode === "signup" ? { name, email, password, lang } : { email, password },
      });
      session.set(r.token);
      setUser(r.user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth">
      <div className="auth-card">
        {onBack && (
          <button className="icon-btn auth-back" onClick={onBack} aria-label={t("stBack")}>
            <IconArrowLeft size={18} />
          </button>
        )}
        <FlexMark size={56} glow />
        <h1>{t("welcome")}</h1>
        <p className="sub">{t("welcomeSub")}</p>

        {(config?.googleAuth || config?.appleAuth || config?.githubAuth) && (
          <>
            <div className="auth-providers">
              {config?.googleAuth && (
                <a className="btn btn-secondary block" href="/api/auth/google/start" style={{ textDecoration: "none" }}>
                  <IconGoogle /> {t("continueGoogle")}
                </a>
              )}
              {config?.appleAuth && (
                <a className="btn btn-secondary block" href="/api/auth/apple/start" style={{ textDecoration: "none" }}>
                  <AppleMark /> {t("continueApple")}
                </a>
              )}
              {config?.githubAuth && (
                <a className="btn btn-secondary block" href="/api/auth/github/start" style={{ textDecoration: "none" }}>
                  <GithubMark /> {t("continueGithub")}
                </a>
              )}
            </div>
            <div className="divider">{t("or")}</div>
          </>
        )}

        <form className="auth-form" onSubmit={submit}>
          {mode === "signup" && (
            <input className="input" placeholder={t("name")} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          )}
          <input
            className="input"
            type="email"
            placeholder={t("email")}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            required
          />
          {mode !== "forgot" && mode !== "magic" && (
            <input
              className="input"
              type="password"
              placeholder={t("password")}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              minLength={mode === "signup" ? 8 : undefined}
              required
            />
          )}
          {mode === "login" && config?.email && (
            <button type="button" className="link-btn auth-forgot" onClick={() => (setMode("forgot"), setError(""), setSent(false))}>
              {t("forgotPassword")}
            </button>
          )}
          {mode === "forgot" && <p className="muted auth-hint">{sent ? t("forgotSent") : t("forgotHint")}</p>}
          {mode === "magic" && <p className="muted auth-hint">{sent ? t("magicSent") : t("magicHint")}</p>}
          {error && <div className="form-error">{error}</div>}
          {!((mode === "forgot" || mode === "magic") && sent) && (
            <button className="btn btn-primary block" disabled={busy}>
              {busy ? <span className="spinner" /> : mode === "login" ? t("login") : mode === "signup" ? t("signup") : t("forgotSend")}
            </button>
          )}
          {(mode === "login" || mode === "signup") && config?.email && (
            <button type="button" className="link-btn auth-magic" onClick={() => (setMode("magic"), setError(""), setSent(false))}>
              {t("magicLink")}
            </button>
          )}
        </form>

        <p className="muted" style={{ fontSize: 14, marginTop: 20 }}>
          {mode === "login" ? t("noAccount") : t("haveAccount")}{" "}
          <button
            className="link-btn"
            onClick={() => {
              setMode(mode === "login" ? "signup" : "login");
              setError("");
              setSent(false);
            }}
          >
            {mode === "login" ? t("signup") : t("login")}
          </button>
        </p>

        <p className="faint auth-legal">
          {(() => {
            const [a, rest] = t("authAgree").split("{terms}");
            const [b, c] = rest.split("{privacy}");
            return (
              <>
                {a}
                <button className="link-btn" onClick={() => setLegal("terms")}>{t("authTerms")}</button>
                {b}
                <button className="link-btn" onClick={() => setLegal("privacy")}>{t("authPrivacy")}</button>
                {c}
              </>
            );
          })()}
        </p>

<select className="input lang-select" style={{ marginTop: 16 }} value={lang} onChange={(e) => setLang(e.target.value)} aria-label={t("sLanguage")}>
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name}
                </option>
              ))}
            </select>
      </div>
      {legal && (
        <Suspense fallback={null}>
          <LegalModal id={legal} onClose={() => setLegal(null)} />
        </Suspense>
      )}
    </div>
  );
}

/** Opened from the e-mail link: #/reset/<token>. Sets a new password and signs in. */
export function ResetPassword({ token, onDone }: { token: string; onDone: () => void }) {
  const { t, setUser } = useApp();
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== password2) return setError(t("passwordsDiffer"));
    setBusy(true);
    setError("");
    try {
      const r = await api<{ token: string; user: User }>("/auth/reset", { body: { token, password } });
      session.set(r.token);
      setUser(r.user);
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="auth">
      <div className="auth-card">
        <FlexMark size={56} glow />
        <h1>{t("resetTitle")}</h1>
        <p className="sub">{t("resetSub")}</p>
        <form className="auth-form" onSubmit={submit}>
          <input className="input" type="password" placeholder={t("newPassword")} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={8} required autoFocus />
          <input className="input" type="password" placeholder={t("repeatPassword")} value={password2} onChange={(e) => setPassword2(e.target.value)} autoComplete="new-password" minLength={8} required />
          {error && <div className="form-error">{error}</div>}
          <button className="btn btn-primary block" disabled={busy}>
            {busy ? <span className="spinner" /> : t("resetSave")}
          </button>
        </form>
        <p className="muted" style={{ fontSize: 14, marginTop: 20 }}>
          <button className="link-btn" onClick={onDone}>{t("login")}</button>
        </p>
      </div>
    </div>
  );
}

const AppleMark = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <path d="M16.37 12.6c-.02-2.2 1.8-3.26 1.88-3.31-1.03-1.5-2.62-1.7-3.18-1.73-1.35-.14-2.64.8-3.33.8-.69 0-1.74-.78-2.86-.76-1.47.02-2.83.86-3.59 2.17-1.53 2.65-.39 6.58 1.1 8.73.73 1.05 1.6 2.23 2.74 2.19 1.1-.04 1.51-.71 2.84-.71 1.32 0 1.7.71 2.86.69 1.18-.02 1.93-1.07 2.65-2.12.84-1.22 1.18-2.4 1.2-2.46-.03-.01-2.29-.88-2.31-3.49zM14.2 6.13c.6-.73 1.01-1.75.9-2.76-.87.04-1.92.58-2.54 1.31-.56.65-1.05 1.69-.92 2.68.97.08 1.96-.49 2.56-1.23z" />
  </svg>
);
const GithubMark = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.46-1.16-1.11-1.47-1.11-1.47-.9-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.9 1.52 2.34 1.08 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.56-1.11-4.56-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.02a9.6 9.6 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.38.2 2.4.1 2.65.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.69-4.57 4.93.36.31.68.92.68 1.85v2.75c0 .27.18.58.69.48A10 10 0 0 0 12 2z" />
  </svg>
);
