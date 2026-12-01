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
  const [mode, setMode] = useState<"login" | "signup">(initialMode);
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
      const r = await api<{ token: string; user: User }>(`/auth/${mode}`, {
        body: mode === "signup" ? { name, email, password } : { email, password },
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
          {error && <div className="form-error">{error}</div>}
          <button className="btn btn-primary block" disabled={busy}>
            {busy ? <span className="spinner" /> : mode === "login" ? t("login") : t("signup")}
          </button>
        </form>

        <p className="muted" style={{ fontSize: 14, marginTop: 20 }}>
          {mode === "login" ? t("noAccount") : t("haveAccount")}{" "}
          <button
            className="link-btn"
            onClick={() => {
              setMode(mode === "login" ? "signup" : "login");
              setError("");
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
