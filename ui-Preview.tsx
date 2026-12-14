import { useApp } from "./state";
import { useEffect, useState } from "react";
import { IconX, IconRefresh } from "./ui-Icons";

/**
 * Full-screen live preview for HTML/SVG code that Flex writes.
 * Runs in <iframe sandbox="allow-scripts ..."> WITHOUT allow-same-origin, so the code can't read
 * Flex's session, cookies or storage, or navigate the app.
 */
export function PreviewOverlay() {
  const { t } = useApp();
  const [code, setCode] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    const on = (e: Event) => setCode((e as CustomEvent<string>).detail || "");
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setCode(null);
    window.addEventListener("flex:preview", on);
    document.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("flex:preview", on);
      document.removeEventListener("keydown", esc);
    };
  }, []);

  if (code === null) return null;
  const doc = /^\s*<svg[\s>]/i.test(code)
    ? `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#fff">${code}</body>`
    : code;

  return (
    <div className="preview" role="dialog" aria-modal="true" aria-label={t("preview")}>
      <div className="preview-bar">
        <span className="preview-title">{t("preview")}</span>
        <button className="icon-btn" onClick={() => setNonce((n) => n + 1)} aria-label={t("rerun")} title={t("rerun")}>
          <IconRefresh size={18} />
        </button>
        <button className="icon-btn" onClick={() => setCode(null)} aria-label={t("close")}>
          <IconX size={20} />
        </button>
      </div>
      <iframe
        key={nonce}
        className="preview-frame"
        title={t("preview")}
        sandbox="allow-scripts allow-forms allow-modals allow-pointer-lock allow-popups"
        srcDoc={doc}
      />
    </div>
  );
}
