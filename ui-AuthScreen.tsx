import { LANGUAGES } from "./lib-i18n";
import { useState } from "react";
import type { FormEvent } from "react";
import { api, session } from "./lib-api";
import type { User } from "./lib-api";
import { useApp } from "./state";
import { FlexMark } from "./ui-Logo";
import { IconArrowLeft, IconGoogle } from "./ui-Icons";
import { LegalModal } from "./ui-Legal";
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
  const [mode, setMode] = useState<"login" | "signup" | "forgot">(initialMode);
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
      if (mode === "forgot") {
        await api("/auth/forgot", { body: { email, lang } });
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
          <button className="icon-btn auth-back" onClick={onBack} aria-label="Back">
            <IconArrowLeft size={18} />
          </button>
        )}
        <FlexMark size={56} glow />
        <h1>{t("welcome")}</h1>
        <p className="sub">{t("welcomeSub")}</p>

        {config?.googleAuth && (
          <>
            <a className="btn btn-secondary block" href="/api/auth/google/start" style={{ textDecoration: "none" }}>
              <IconGoogle /> {t("continueGoogle")}
            </a>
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
          {mode !== "forgot" && (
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
          {error && <div className="form-error">{error}</div>}
          {!(mode === "forgot" && sent) && (
            <button className="btn btn-primary block" disabled={busy}>
              {busy ? <span className="spinner" /> : mode === "login" ? t("login") : mode === "signup" ? t("signup") : t("forgotSend")}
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
      {legal && <LegalModal id={legal} onClose={() => setLegal(null)} />}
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
