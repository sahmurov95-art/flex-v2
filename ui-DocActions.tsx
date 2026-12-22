/**
 * One-tap document tools under a file the user sent: summary, key facts, compare, translate.
 * Summary / key facts / compare send a ready prompt to the chat (server adds the whole-document digest or
 * an exact diff). Translate: Word / Excel / PowerPoint come back as the SAME file type with formatting kept
 * (/api/docs/translate); PDFs and text files are translated in the chat and returned as a file.
 */
import { useState } from "react";
import { createPortal } from "react-dom";
import { useApp } from "./state";
import { session } from "./lib-api";
import { deliverFile } from "./lib-files";
import { localizeServer, SORTED_LANGUAGES } from "./lib-i18n";
import { IconX } from "./ui-Icons";

const QUICK = ["az", "en", "ru", "tr"];
const sendToChat = (text: string) => window.dispatchEvent(new CustomEvent("flex:send", { detail: text }));

export function DocActions({ fileName, fileMime, originalUrl, originalMime }: { fileName: string; fileMime?: string; originalUrl?: string; originalMime?: string }) {
  const { t, toast } = useApp();
  const [pick, setPick] = useState(false);
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  const isPdf = fileMime === "application/pdf" || /\.pdf$/i.test(fileName);

  const translate = async (code: string, name: string) => {
    setPick(false);
    if (originalUrl) {
      // Same Word / Excel / PowerPoint file back, translated, formatting untouched.
      setBusy(true);
      toast(t("docTranslating"));
      try {
        const mediaId = originalUrl.split("/").pop();
        const r = await fetch("/api/docs/translate", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.token ?? ""}` },
          body: JSON.stringify({ mediaId, language: code }),
        });
        if (!r.ok) throw new Error(localizeServer((await r.json().catch(() => ({}))).error) || t("error"));
        const base = fileName.replace(/\.(docx|xlsx|pptx)$/i, "");
        const ext = (fileName.match(/\.(docx|xlsx|pptx)$/i)?.[1] ?? (originalMime?.includes("sheet") ? "xlsx" : originalMime?.includes("presentation") ? "pptx" : "docx")).toLowerCase();
        await deliverFile(await r.blob(), `${base} (${code.toUpperCase()}).${ext}`);
      } catch (e) {
        toast((e as Error).message);
      } finally {
        setBusy(false);
      }
      return;
    }
    sendToChat(t(isPdf ? "docTranslatePdf" : "docTranslateText", { lang: name }));
  };

  const langs = all ? SORTED_LANGUAGES : SORTED_LANGUAGES.filter((l) => QUICK.includes(l.code)).sort((a, b) => QUICK.indexOf(a.code) - QUICK.indexOf(b.code));
  return (
    <>
      <div className="doc-actions">
        <button className="chip sm" onClick={() => sendToChat(t("docSummaryPrompt"))}>{t("docSummary")}</button>
        <button className="chip sm" onClick={() => sendToChat(t("docFactsPrompt"))}>{t("docFacts")}</button>
        <button className="chip sm" onClick={() => sendToChat(t("docComparePrompt"))}>{t("docCompare")}</button>
        {isPdf && <button className="chip sm" onClick={() => sendToChat(t("toExcelPrompt"))}>{t("toExcel")}</button>}
        <button className="chip sm" disabled={busy} onClick={() => setPick(true)}>
          {busy ? <span className="spinner xs" /> : null} {t("docTranslate")}
        </button>
      </div>
      {pick &&
        createPortal(
        <div className="sheet-backdrop" onClick={() => setPick(false)}>
          <div className="sheet tool-sheet" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-grip" />
            <div className="sheet-head">
              <button className="sheet-x" onClick={() => setPick(false)} aria-label={t("close")}>
                <IconX size={18} />
              </button>
              <h3>{t("docTranslateTo")}</h3>
            </div>
            <p className="doc-tr-note">{originalUrl ? t("docTranslateKeeps") : t("docTranslateChat")}</p>
            <div className="doc-langs">
              {langs.map((l) => (
                <button key={l.code} className="doc-lang" onClick={() => translate(l.code, l.name)}>
                  {l.name}
                </button>
              ))}
              {!all && (
                <button className="doc-lang more" onClick={() => setAll(true)}>
                  {t("docMoreLangs")}
                </button>
              )}
            </div>
          </div>
        </div>,
          document.body
        )}
    </>
  );
}

/** Chips under a photo the user sent (receipt, invoice, table, handwritten note): to Excel / extract the text. */
export function ImageActions() {
  const { t } = useApp();
  return (
    <div className="doc-actions">
      <button className="chip sm" onClick={() => sendToChat(t("toExcelPrompt"))}>{t("toExcel")}</button>
      <button className="chip sm" onClick={() => sendToChat(t("toTextPrompt"))}>{t("toText")}</button>
    </div>
  );
}
