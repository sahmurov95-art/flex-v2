/**
 * Templates (#/templates): official Azerbaijani documents + voice-to-document.
 * A template is a small form; "Create document" opens a new chat that sends a readable summary of the
 * fields with body.template = id. The server (server-templates.ts) adds the official structure, and Flex
 * answers with a Word file card (editable in Canvas). Voice: dictate → editable transcript → body.template = "voice:<kind>".
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useApp } from "./state";
import { startDictation } from "./lib-dictation";
import type { TKey } from "./lib-i18n";
import { IconMic, IconSearch, IconStop, IconX } from "./ui-Icons";

type Field = { k: TKey; type?: "date" | "area" | "number" };
type Tpl = { id: string; icon: string; title: TKey; group: TKey; fields: Field[] };

const F = (k: TKey, type?: Field["type"]): Field => ({ k, type });

export const TEMPLATES: Tpl[] = [
  { id: "leave", icon: "🏖️", title: "tptLeave", group: "tpgApps", fields: [F("tpfCompany"), F("tpfDirector"), F("tpfFullName"), F("tpfPosition"), F("tpfStartDate", "date"), F("tpfDays", "number")] },
  { id: "hire", icon: "🤝", title: "tptHire", group: "tpgApps", fields: [F("tpfCompany"), F("tpfDirector"), F("tpfFullName"), F("tpfPosition"), F("tpfStartDate", "date"), F("tpfAddress"), F("tpfPhone")] },
  { id: "resign", icon: "🚪", title: "tptResign", group: "tpgApps", fields: [F("tpfCompany"), F("tpfDirector"), F("tpfFullName"), F("tpfPosition"), F("tpfLastDate", "date")] },
  { id: "application", icon: "✍️", title: "tptApplication", group: "tpgApps", fields: [F("tpfRecipient"), F("tpfFullName"), F("tpfAddress"), F("tpfPhone"), F("tpfContent", "area")] },
  { id: "explanation", icon: "💬", title: "tptExplanation", group: "tpgApps", fields: [F("tpfCompany"), F("tpfDirector"), F("tpfFullName"), F("tpfPosition"), F("tpfWhat", "area")] },
  { id: "service", icon: "🧾", title: "tptService", group: "tpgContracts", fields: [F("tpfCity"), F("tpfClient"), F("tpfContractor"), F("tpfService", "area"), F("tpfPrice"), F("tpfDeadline")] },
  { id: "employment", icon: "💼", title: "tptEmployment", group: "tpgContracts", fields: [F("tpfCity"), F("tpfEmployer"), F("tpfEmployee"), F("tpfPosition"), F("tpfSalary"), F("tpfStartDate", "date")] },
  { id: "rent", icon: "🏠", title: "tptRent", group: "tpgContracts", fields: [F("tpfCity"), F("tpfLandlord"), F("tpfTenant"), F("tpfAddress"), F("tpfRent"), F("tpfStartDate", "date"), F("tpfDeadline")] },
  { id: "handover", icon: "📦", title: "tptHandover", group: "tpgActs", fields: [F("tpfCity"), F("tpfGiver"), F("tpfReceiver"), F("tpfItems", "area"), F("tpfContractRef")] },
  { id: "works", icon: "✅", title: "tptWorks", group: "tpgActs", fields: [F("tpfCity"), F("tpfClient"), F("tpfContractor"), F("tpfWorks", "area"), F("tpfContractRef")] },
  { id: "reference", icon: "📋", title: "tptReference", group: "tpgActs", fields: [F("tpfCompany"), F("tpfFullName"), F("tpfPosition"), F("tpfStartDate", "date"), F("tpfSalary"), F("tpfPurpose")] },
  { id: "poa", icon: "🔏", title: "tptPoa", group: "tpgActs", fields: [F("tpfCity"), F("tpfPrincipal"), F("tpfPrincipalId"), F("tpfAgent"), F("tpfAgentId"), F("tpfPowers", "area"), F("tpfValidUntil", "date")] },
  { id: "cv", icon: "👤", title: "tptCv", group: "tpgOther", fields: [F("tpfFullName"), F("tpfDesired"), F("tpfPhone"), F("tpfEmail"), F("tpfCity"), F("tpfExperience", "area"), F("tpfEducation", "area"), F("tpfSkills", "area"), F("tpfLanguages")] },
  { id: "letter", icon: "✉️", title: "tptLetter", group: "tpgOther", fields: [F("tpfSender"), F("tpfRecipient"), F("tpfSubject"), F("tpfContent", "area")] },
  { id: "minutes", icon: "🗒️", title: "tptMinutes", group: "tpgOther", fields: [F("tpfDate", "date"), F("tpfParticipants", "area"), F("tpfAgenda", "area"), F("tpfDecisions", "area")] },
];
const GROUPS: TKey[] = ["tpgApps", "tpgContracts", "tpgActs", "tpgOther"];
const VOICE_KINDS: { id: string; label: TKey }[] = [
  { id: "auto", label: "tpvAuto" },
  { id: "letter", label: "tptLetter" },
  { id: "application", label: "tptApplication" },
  { id: "explanation", label: "tptExplanation" },
  { id: "minutes", label: "tptMinutes" },
];

const fmtDate = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v.split("-").reverse().join(".") : v);

/** Opens a new chat that sends `text` with body.template (picked up in ui-Chat on mount). */
export function composeInNewChat(text: string, template: string, onNavigate: (p: string) => void) {
  try {
    sessionStorage.setItem("flex.compose", JSON.stringify({ text, template }));
  } catch {
    /* private mode */
  }
  onNavigate("");
}

export function TemplatesPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { t } = useApp();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<Tpl | null>(null);
  const qx = query.trim().toLowerCase();
  const shown = TEMPLATES.filter((x) => !qx || t(x.title).toLowerCase().includes(qx));

  return (
    <div className="settings scroll">
      <div className="settings-inner tpl-page">
        <h1 className="settings-title">{t("tpTitle")}</h1>
        <p className="tpl-sub">{t("tpSub")}</p>

        <VoiceDoc onNavigate={onNavigate} />

        <label className="tpl-search">
          <IconSearch size={16} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("tpSearch")} />
        </label>

        {GROUPS.map((g) => {
          const list = shown.filter((x) => x.group === g);
          if (!list.length) return null;
          return (
            <section key={g} className="tpl-group">
              <h2>{t(g)}</h2>
              <div className="tpl-grid">
                {list.map((x) => (
                  <button key={x.id} className="tpl-card" onClick={() => setOpen(x)}>
                    <span className="tpl-ico" aria-hidden>
                      {x.icon}
                    </span>
                    <span className="tpl-name">{t(x.title)}</span>
                  </button>
                ))}
              </div>
            </section>
          );
        })}
        {!shown.length && <p className="tpl-empty">{t("noResults")}</p>}
        <p className="tpl-note">{t("tpNote")}</p>
      </div>
      {open && createPortal(<TemplateForm tpl={open} onClose={() => setOpen(null)} onNavigate={onNavigate} />, document.body)}
    </div>
  );
}

function TemplateForm({ tpl, onClose, onNavigate }: { tpl: Tpl; onClose: () => void; onNavigate: (p: string) => void }) {
  const { t } = useApp();
  const [vals, setVals] = useState<Record<string, string>>({});
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  const make = () => {
    const lines = [...tpl.fields, F("tpfExtra", "area")]
      .map((f) => [f, (vals[f.k] ?? "").trim()] as const)
      .filter(([, v]) => v)
      .map(([f, v]) => (f.type === "area" && v.includes("\n") ? `• ${t(f.k)}:\n${v}` : `• ${t(f.k)}: ${f.type === "date" ? fmtDate(v) : v}`));
    const text = `📄 ${t(tpl.title)}\n${lines.length ? lines.join("\n") : t("tpNoDetails")}`;
    composeInNewChat(text, tpl.id, onNavigate);
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet tpl-sheet" role="dialog" aria-modal="true" aria-label={t(tpl.title)} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="sheet-head">
          <button className="sheet-x" onClick={onClose} aria-label={t("close")}>
            <IconX size={18} />
          </button>
          <h3>
            {tpl.icon} {t(tpl.title)}
          </h3>
        </div>
        <div className="tpl-form">
          {[...tpl.fields, F("tpfExtra", "area")].map((f) => (
            <label key={f.k} className="tpl-field">
              <span>{t(f.k)}</span>
              {f.type === "area" ? (
                <textarea className="input" rows={3} value={vals[f.k] ?? ""} onChange={(e) => setVals({ ...vals, [f.k]: e.target.value })} />
              ) : (
                <input
                  className="input"
                  type={f.type === "date" ? "date" : "text"}
                  inputMode={f.type === "number" ? "numeric" : undefined}
                  value={vals[f.k] ?? ""}
                  onChange={(e) => setVals({ ...vals, [f.k]: e.target.value })}
                />
              )}
            </label>
          ))}
          <p className="tpl-hint">{t("tpEmptyOk")}</p>
        </div>
        <div className="tpl-foot">
          <button className="btn btn-primary" onClick={make}>
            {t("tpMake")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Voice → document: dictate (live words where the browser can, else recorded + transcribed), edit, create. */
function VoiceDoc({ onNavigate }: { onNavigate: (p: string) => void }) {
  const { t, lang, toast } = useApp();
  const [kind, setKind] = useState("auto");
  const [text, setText] = useState("");
  const [state, setState] = useState<"idle" | "listening" | "processing">("idle");
  const rec = useRef<{ stop: () => void } | null>(null);
  const base = useRef("");

  useEffect(() => () => rec.current?.stop(), []);

  const toggle = () => {
    if (state !== "idle") {
      rec.current?.stop();
      return;
    }
    base.current = text.trim() ? `${text.trim()} ` : "";
    rec.current = startDictation(lang, {
      onText: (s) => setText(base.current + s),
      onState: (s) => {
        setState(s);
        if (s === "idle") rec.current = null;
      },
      onError: (m) => toast(m),
    });
  };

  const make = () => {
    const body = text.trim();
    if (!body) return;
    rec.current?.stop();
    const label = t(VOICE_KINDS.find((k) => k.id === kind)!.label);
    composeInNewChat(`🎙 ${t("tpVoiceTitle")} · ${label}\n\n${body}`, `voice:${kind}`, onNavigate);
  };

  return (
    <section className={`voice-doc${state === "listening" ? " live" : ""}`}>
      <div className="voice-doc-head">
        <button className={`voice-doc-mic${state !== "idle" ? " on" : ""}`} onClick={toggle} aria-label={state === "idle" ? t("tpVoiceStart") : t("tpVoiceStop")}>
          {state === "idle" ? <IconMic size={24} /> : <IconStop size={20} />}
        </button>
        <div>
          <h2>{t("tpVoiceTitle")}</h2>
          <p>{state === "listening" ? t("tpVoiceListening") : state === "processing" ? t("tpVoiceProcessing") : t("tpVoiceSub")}</p>
        </div>
      </div>
      <div className="voice-doc-kinds" role="radiogroup" aria-label={t("tpVoiceType")}>
        {VOICE_KINDS.map((k) => (
          <button key={k.id} role="radio" aria-checked={kind === k.id} className={`chip${kind === k.id ? " active" : ""}`} onClick={() => setKind(k.id)}>
            {t(k.label)}
          </button>
        ))}
      </div>
      {(text || state !== "idle") && (
        <>
          <textarea className="input voice-doc-text" rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder={t("tpVoiceHint")} />
          <button className="btn btn-primary voice-doc-go" disabled={!text.trim() || state === "processing"} onClick={make}>
            {t("tpMake")}
          </button>
        </>
      )}
    </section>
  );
}
