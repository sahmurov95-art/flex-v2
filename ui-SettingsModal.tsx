import { SORTED_LANGUAGES } from "./lib-i18n";
import { useEffect, useState } from "react";
import { useApp } from "./state";
import type { Theme } from "./state";
import { IconMonitor, IconMoon, IconSun, IconX, IconZap } from "./ui-Icons";

export function SettingsModal({ onClose, onLogout }: { onClose: () => void; onLogout: () => void }) {
  const { t, theme, setTheme, lang, setLang, langAuto, instructions, setInstructions, user, toast } = useApp();
  const [draft, setDraft] = useState(instructions);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const themes: [Theme, string, typeof IconSun][] = [
    ["light", t("sLight"), IconSun],
    ["dark", t("sDark"), IconMoon],
    ["system", t("sSystem"), IconMonitor],
  ];

  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={t("settings")}>
        <div className="modal-head">
          <h2>{t("settings")}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={t("close")}>
            <IconX />
          </button>
        </div>
        <div className="modal-body scroll">
          <div className="field">
            <label>{t("sTheme")}</label>
            <div className="segmented">
              {themes.map(([key, label, Icon]) => (
                <button key={key} className={theme === key ? "on" : ""} onClick={() => setTheme(key)}>
                  <Icon size={15} /> {label}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <label>{t("sLanguage")}</label>
<select className="input lang-select" value={langAuto ? "auto" : lang} onChange={(e) => setLang(e.target.value)} aria-label={t("sLanguage")}>
              <option value="auto">{t("langAuto")}</option>
              {SORTED_LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="instr">{t("sInstructions")}</label>
            <span className="hint">{t("sInstructionsHint")}</span>
            <textarea id="instr" className="input" rows={4} maxLength={2000} value={draft} onChange={(e) => setDraft(e.target.value)} />
            <div>
              <button
                className="btn btn-primary"
                disabled={draft === instructions}
                onClick={() => {
                  setInstructions(draft.trim());
                  toast(t("saved"));
                }}
              >
                {t("save")}
              </button>
            </div>
          </div>

          <div className="field">
            <label>{t("sAccount")}</label>
            <div className="card" style={{ padding: "12px 14px", display: "flex", alignItems: "center", gap: 12 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 500 }}>{user?.name}</div>
                <div className="faint" style={{ fontSize: 13 }}>{user?.email}</div>
              </div>
              <span className="badge" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <IconZap size={12} /> {user?.credits} {t("credits")}
              </span>
            </div>
            <div>
              <button className="btn btn-ghost btn-danger" onClick={onLogout}>
                {t("logout")}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
