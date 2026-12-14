import { tNow } from "./lib-i18n";
import { useEffect, useMemo, useState } from "react";
import type { MouseEvent } from "react";
import { useApp } from "./state";
import { renderMarkdown } from "./lib-markdown";
import { LEGAL, LEGAL_DOCS, getLegalDoc } from "./lib-legal";
import type { LegalId, LegalLang } from "./lib-legal";
import { IconArrowLeft, IconChevronRight, IconX } from "./ui-Icons";

function DocBody({ id, lang, onOpen }: { id: LegalId; lang: LegalLang; onOpen: (id: LegalId) => void }) {
  const { t } = useApp();
  const doc = getLegalDoc(id)!;
  const html = useMemo(() => renderMarkdown(doc.body[lang]), [doc, lang]);
  // Internal links (/terms, /privacy …) switch documents in place instead of leaving the app.
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const a = (e.target as HTMLElement).closest("a");
    const target = a?.getAttribute("href")?.replace(/^\//, "") ?? "";
    if (a && getLegalDoc(target)) {
      e.preventDefault();
      onOpen(target as LegalId);
    }
  };
  return (
    <article className="legal-doc">
      <h1 className="legal-title">{doc.title[lang]}</h1>
      <div className="faint legal-date">
        {t("stUpdated")}: {LEGAL.updated[lang]}
      </div>
      <div className="md" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
    </article>
  );
}

/** Settings → Hüquqi məlumat: list of documents, tap to read. */
export function LegalSection() {
  const { t, lang } = useApp();
  const [open, setOpen] = useState<LegalId | null>(null);
  const L: LegalLang = lang === "az" ? "az" : "en";

  if (open)
    return (
      <>
        <button className="settings-back" onClick={() => setOpen(null)}>
          <IconArrowLeft size={18} /> {t("stLegal")}
        </button>
        <DocBody id={open} lang={L} onOpen={setOpen} />
      </>
    );

  return (
    <div className="settings-card legal-list">
      {LEGAL_DOCS.map((d) => (
        <button key={d.id} className="legal-item" onClick={() => setOpen(d.id)}>
          <span>
            <span className="settings-row-label">{d.title[L]}</span>
            <span className="settings-row-hint">{d.summary[L]}</span>
          </span>
          <IconChevronRight size={18} />
        </button>
      ))}
    </div>
  );
}

/** Full-screen reader used on the sign-in screen (before an account exists). */
export function LegalModal({ id, onClose }: { id: LegalId; onClose: () => void }) {
  const { lang } = useApp();
  const [current, setCurrent] = useState<LegalId>(id);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="preview" role="dialog" aria-modal="true">
      <div className="preview-bar">
        <span className="preview-title" />
        <button className="icon-btn" onClick={onClose} aria-label={tNow("close")}>
          <IconX size={20} />
        </button>
      </div>
      <div className="scroll legal-modal-body">
        <DocBody id={current} lang={lang === "az" ? "az" : "en"} onOpen={setCurrent} />
      </div>
    </div>
  );
}
