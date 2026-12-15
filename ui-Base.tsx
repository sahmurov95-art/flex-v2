/**
 * Company knowledge base ("Baza", #/base): upload price lists, standard contracts and product info once;
 * Flex uses them in every chat (RAG, server-kb.ts) and in the quick actions (offer / contract / price reply).
 * Personal base for everyone; a team base (edited by the team owner, used by all members) when in a team.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "./lib-api";
import { localizeServer } from "./lib-i18n";
import type { TKey } from "./lib-i18n";
import { useApp } from "./state";
import { composeInNewChat } from "./ui-Templates";
import { IconTrash, IconUsers, IconUser, IconX } from "./ui-Icons";

type KbFile = { id: string; name: string; mime: string; size: number; category: Cat; chars: number; createdAt: string; team: boolean };
type KbState = { files: KbFile[]; use: boolean; team: { name: string; canEdit: boolean } | null; limit: number; teamLimit: number };
type Cat = "prices" | "contracts" | "products" | "other";

const CATS: { id: Cat; icon: string; label: TKey; hint: TKey }[] = [
  { id: "prices", icon: "💲", label: "kbCatPrices", hint: "kbCatPricesHint" },
  { id: "contracts", icon: "📑", label: "kbCatContracts", hint: "kbCatContractsHint" },
  { id: "products", icon: "📦", label: "kbCatProducts", hint: "kbCatProductsHint" },
  { id: "other", icon: "🗂️", label: "kbCatOther", hint: "kbCatOtherHint" },
];
const ACTIONS: { id: "offer" | "contract" | "quote"; icon: string; label: TKey; fields: TKey[] }[] = [
  { id: "offer", icon: "💼", label: "kbActOffer", fields: ["kbFClient", "kbFNeed"] },
  { id: "contract", icon: "📝", label: "kbActContract", fields: ["kbFClient", "kbFNeed"] },
  { id: "quote", icon: "💬", label: "kbActQuote", fields: ["kbFRequest"] },
];
const ACCEPT = ".pdf,.docx,.xlsx,.pptx,.csv,.txt,.md,.json,image/png,image/jpeg";

const fmtSize = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} kB` : `${(n / 1048576).toFixed(1)} MB`);
const toB64 = (buf: ArrayBuffer) => {
  let s = "";
  const b = new Uint8Array(buf);
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
const mimeOf = (f: File) =>
  f.type ||
  ({ csv: "text/csv", txt: "text/plain", md: "text/markdown", json: "application/json", pdf: "application/pdf" } as Record<string, string>)[
    f.name.split(".").pop()?.toLowerCase() ?? ""
  ] ||
  "application/octet-stream";

export function BasePage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { t, toast, lang } = useApp();
  const [st, setSt] = useState<KbState | null>(null);
  const [scope, setScope] = useState<"me" | "team">("me");
  const [busy, setBusy] = useState<string | null>(null); // category being uploaded
  const [action, setAction] = useState<(typeof ACTIONS)[number] | null>(null);
  const [preview, setPreview] = useState<{ name: string; content: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const pendingCat = useRef<Cat>("other");

  const load = () =>
    api<KbState>("/kb")
      .then(setSt)
      .catch((e) => {
        toast((e as Error).message);
        setSt({ files: [], use: true, team: null, limit: 3, teamLimit: 200 });
      });
  useEffect(() => {
    load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const files = (st?.files ?? []).filter((f) => (scope === "team" ? f.team : !f.team));
  const canEdit = scope === "me" || !!st?.team?.canEdit;
  const limit = scope === "team" ? st?.teamLimit ?? 200 : st?.limit ?? 3;

  const pick = (cat: Cat) => {
    pendingCat.current = cat;
    input.current?.click();
  };
  const upload = async (list: FileList | null) => {
    if (!list?.length) return;
    const cat = pendingCat.current;
    setBusy(cat);
    for (const f of Array.from(list)) {
      if (f.size > 8 * 1024 * 1024) {
        toast(localizeServer("Fayl 8 MB-dan böyükdür."));
        continue;
      }
      try {
        const data = toB64(await f.arrayBuffer());
        const r = await api<{ file: KbFile }>("/kb/files", { method: "POST", body: { name: f.name, mimeType: mimeOf(f), data, category: cat, scope } });
        setSt((s) => (s ? { ...s, files: [r.file, ...s.files] } : s));
        toast(t("kbAdded"));
      } catch (e) {
        toast((e as Error).message);
        break;
      }
    }
    setBusy(null);
    if (input.current) input.current.value = "";
  };
  const remove = async (f: KbFile) => {
    if (!confirm(t("kbDeleteConfirm"))) return;
    setSt((s) => (s ? { ...s, files: s.files.filter((x) => x.id !== f.id) } : s));
    try {
      await api(`/kb/files/${f.id}`, { method: "DELETE" });
    } catch (e) {
      toast((e as Error).message);
      load();
    }
  };
  const toggleUse = async () => {
    if (!st) return;
    const use = !st.use;
    setSt({ ...st, use });
    try {
      await api("/kb/settings", { method: "PATCH", body: { use } });
    } catch (e) {
      setSt({ ...st });
      toast((e as Error).message);
    }
  };
  const open = async (f: KbFile) => {
    try {
      setPreview(await api<{ name: string; content: string }>(`/kb/files/${f.id}`));
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const total = (st?.files ?? []).length;

  return (
    <div className="settings scroll">
      <div className="settings-inner kb-page">
        <h1 className="settings-title">{t("kbTitle")}</h1>
        <p className="tpl-sub">{t("kbSub")}</p>

        <div className="kb-use">
          <div>
            <strong>{t("kbUse")}</strong>
            <span>{t("kbUseHint")}</span>
          </div>
          <button className={`switch${st?.use ? " on" : ""}`} role="switch" aria-checked={!!st?.use} aria-label={t("kbUse")} onClick={toggleUse} disabled={!st}>
            <span />
          </button>
        </div>

        {st?.team && (
          <div className="segmented kb-scope">
            <button className={scope === "me" ? "on" : ""} onClick={() => setScope("me")}>
              <IconUser size={15} /> {t("kbMine")}
            </button>
            <button className={scope === "team" ? "on" : ""} onClick={() => setScope("team")}>
              <IconUsers size={15} /> {st.team.name}
            </button>
          </div>
        )}
        {scope === "team" && !st?.team?.canEdit && <p className="tpl-hint kb-readonly">{t("kbTeamReadOnly")}</p>}

        <input ref={input} type="file" multiple hidden accept={ACCEPT} onChange={(e) => upload(e.target.files)} />

        <div className="kb-cats">
          {CATS.map((c) => {
            const list = files.filter((f) => f.category === c.id);
            return (
              <section key={c.id} className="kb-cat">
                <header>
                  <span className="tpl-ico" aria-hidden>
                    {c.icon}
                  </span>
                  <div>
                    <h2>{t(c.label)}</h2>
                    <p>{t(c.hint)}</p>
                  </div>
                  {canEdit && (
                    <button className="btn btn-secondary sm" disabled={!!busy || files.length >= limit} onClick={() => pick(c.id)}>
                      {busy === c.id ? t("kbReading") : `+ ${t("kbAdd")}`}
                    </button>
                  )}
                </header>
                {busy === c.id && <div className="kb-progress" />}
                {list.map((f) => (
                  <div key={f.id} className="kb-file">
                    <button className="kb-file-name" onClick={() => open(f)}>
                      <span>{f.name}</span>
                      <small>
                        {fmtSize(f.size)} · {t("kbChars").replace("{n}", f.chars.toLocaleString(lang))}
                      </small>
                    </button>
                    {canEdit && (
                      <button className="icon-btn sm" aria-label={t("delete")} title={t("delete")} onClick={() => remove(f)}>
                        <IconTrash size={16} />
                      </button>
                    )}
                  </div>
                ))}
              </section>
            );
          })}
        </div>
        <p className="tpl-hint">
          {t("kbLimit").replace("{n}", String(files.length)).replace("{m}", String(limit))} · {t("kbFormats")}
        </p>

        <h2 className="kb-h2">{t("kbActions")}</h2>
        <div className="tpl-grid">
          {ACTIONS.map((a) => (
            <button key={a.id} className="tpl-card" disabled={!total} onClick={() => setAction(a)}>
              <span className="tpl-ico" aria-hidden>
                {a.icon}
              </span>
              <span className="tpl-name">{t(a.label)}</span>
            </button>
          ))}
        </div>
        {!total && st && <p className="tpl-hint">{t("kbActionsEmpty")}</p>}
        <p className="tpl-note">{t("kbPrivacy")}</p>
      </div>

      {action && createPortal(<ActionForm action={action} onClose={() => setAction(null)} onNavigate={onNavigate} />, document.body)}
      {preview &&
        createPortal(
          <div className="sheet-backdrop" onClick={() => setPreview(null)}>
            <div className="sheet tpl-sheet" role="dialog" aria-modal="true" aria-label={preview.name} onClick={(e) => e.stopPropagation()}>
              <div className="sheet-grip" />
              <div className="sheet-head">
                <button className="sheet-x" onClick={() => setPreview(null)} aria-label={t("close")}>
                  <IconX size={18} />
                </button>
                <h3>{preview.name}</h3>
              </div>
              <pre className="kb-preview">{preview.content}</pre>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

function ActionForm({ action, onClose, onNavigate }: { action: (typeof ACTIONS)[number]; onClose: () => void; onNavigate: (p: string) => void }) {
  const { t } = useApp();
  const [vals, setVals] = useState<Record<string, string>>({});
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  const ready = action.fields.some((k) => (vals[k] ?? "").trim());
  const make = () => {
    const lines = action.fields.filter((k) => (vals[k] ?? "").trim()).map((k) => `• ${t(k)}: ${vals[k].trim()}`);
    composeInNewChat(`${action.icon} ${t(action.label)}\n${lines.join("\n")}`, `kb:${action.id}`, onNavigate);
  };
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet tpl-sheet" role="dialog" aria-modal="true" aria-label={t(action.label)} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="sheet-head">
          <button className="sheet-x" onClick={onClose} aria-label={t("close")}>
            <IconX size={18} />
          </button>
          <h3>
            {action.icon} {t(action.label)}
          </h3>
        </div>
        <div className="tpl-form">
          {action.fields.map((k) => (
            <label key={k} className="tpl-field">
              <span>{t(k)}</span>
              {k === "kbFClient" ? (
                <input className="input" value={vals[k] ?? ""} onChange={(e) => setVals({ ...vals, [k]: e.target.value })} />
              ) : (
                <textarea className="input" rows={4} value={vals[k] ?? ""} onChange={(e) => setVals({ ...vals, [k]: e.target.value })} />
              )}
            </label>
          ))}
          <p className="tpl-hint">{t("kbActionHint")}</p>
        </div>
        <div className="tpl-foot">
          <button className="btn btn-primary" disabled={!ready} onClick={make}>
            {t("tpMake")}
          </button>
        </div>
      </div>
    </div>
  );
}
