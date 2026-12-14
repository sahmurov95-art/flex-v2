/**
 * Flex's own file viewer: every file / same-site page opens here instead of a new tab (which traps the
 * iPhone home-screen app). Close with ✕, Esc, the phone's back gesture, or by pulling the sheet down.
 */
import { useEffect, useRef, useState } from "react";
import { useApp } from "./state";
import { downloadBlob, fileKind, shareFile, type ViewerFile } from "./lib-files";
import { session } from "./lib-api";
import { IconDownload, IconFile, IconShare, IconX } from "./ui-Icons";

const touch = () => matchMedia("(pointer: coarse)").matches;

async function getBlob(f: ViewerFile): Promise<Blob> {
  if (f.blob) return f.blob;
  const same = f.url && new URL(f.url, location.href).origin === location.origin;
  const r = await fetch(f.url!, same && session.token ? { headers: { Authorization: `Bearer ${session.token}` } } : undefined);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.blob();
}

export function FileViewer() {
  const { t, toast } = useApp();
  const [file, setFile] = useState<ViewerFile | null>(null);
  const [src, setSrc] = useState<string>("");
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pushed = useRef(false);

  useEffect(() => {
    const on = (e: Event) => {
      const f = (e as CustomEvent<ViewerFile>).detail;
      setFile(f);
      setText(null);
      // The phone's back gesture / Android back button closes the viewer instead of leaving Flex.
      try {
        history.pushState({ flexViewer: 1 }, "", location.href);
        pushed.current = true;
      } catch {
        pushed.current = false;
      }
    };
    const pop = () => {
      if (pushed.current) {
        pushed.current = false;
        setFile(null);
      }
    };
    window.addEventListener("flex:open-file", on);
    window.addEventListener("popstate", pop);
    return () => {
      window.removeEventListener("flex:open-file", on);
      window.removeEventListener("popstate", pop);
    };
  }, []);

  const kind = file ? (file.page ? "page" : fileKind(file.name, file.mime || file.blob?.type)) : "other";

  useEffect(() => {
    if (!file) return;
    let url = "";
    if (file.blob) {
      url = URL.createObjectURL(file.blob);
      setSrc(url);
    } else setSrc(file.url || "");
    if (kind === "text")
      getBlob(file)
        .then((b) => b.text())
        .then((s) => setText(s.slice(0, 400_000)))
        .catch(() => setText(""));
    const esc = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", esc);
    document.documentElement.classList.add("fv-open");
    return () => {
      window.removeEventListener("keydown", esc);
      document.documentElement.classList.remove("fv-open");
      if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
  }, [file]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => {
    if (pushed.current) {
      pushed.current = false;
      history.back(); // removes our history entry; popstate is ignored now
    }
    setFile(null);
  };

  const save = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const blob = await getBlob(file);
      if (touch() && (await shareFile(blob, file.name))) return;
      downloadBlob(blob, file.name);
    } catch (e) {
      toast((e as Error).message || t("error"));
    } finally {
      setBusy(false);
    }
  };

  if (!file) return null;
  return (
    <div className="sheet-backdrop fv-backdrop" onClick={close}>
      <div className={`sheet fv-sheet fv-${kind}`} role="dialog" aria-modal="true" aria-label={file.name} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="fv-head">
          <button className="sheet-x fv-x" onClick={close} aria-label={t("close")}>
            <IconX size={18} />
          </button>
          <div className="fv-title">{file.name}</div>
          {kind !== "page" && (
            <button className="sheet-x fv-act" onClick={save} disabled={busy} aria-label={touch() ? t("share") : t("download")}>
              {busy ? <span className="spinner xs" /> : touch() ? <IconShare size={18} /> : <IconDownload size={18} />}
            </button>
          )}
        </div>
        <div className="fv-body">
          {kind === "image" ? (
            <img src={src} alt={file.name} />
          ) : kind === "video" ? (
            <video src={src} controls playsInline autoPlay />
          ) : kind === "audio" ? (
            <audio src={src} controls autoPlay />
          ) : kind === "pdf" || kind === "page" ? (
            <iframe src={src} title={file.name} />
          ) : kind === "text" ? (
            text === null ? <div className="fv-loading"><span className="spinner" /></div> : <pre className="fv-text">{text}</pre>
          ) : (
            <div className="fv-other">
              <IconFile size={44} />
              <b>{file.name}</b>
              <p>{t("fvNoPreview")}</p>
              <button className="btn btn-primary" onClick={save} disabled={busy}>
                {touch() ? t("fvShareSave") : t("download")}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
