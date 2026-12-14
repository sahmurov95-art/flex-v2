/**
 * One way to open / save files everywhere in Flex.
 *
 * Problem it solves: in the iPhone home-screen app (standalone) a same-site link with target=_blank, or an
 * <a download> of a blob, opens the file INSIDE the app window with no back button — you're stuck.
 * So files open in Flex's own viewer (ui-FileViewer) with ✕ to close, swipe-down, the phone's back gesture,
 * and a Share / Save button; files that can't be previewed go straight to the share sheet on phones
 * (Save to Files, open in Word…) and download normally on computers.
 */
export type ViewerFile = { url?: string; blob?: Blob; name: string; mime?: string; page?: boolean };

const touch = () => typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;
const ext = (name: string) => (name.split(".").pop() || "").toLowerCase();

export function fileKind(name: string, mime = ""): "image" | "video" | "audio" | "pdf" | "text" | "other" {
  const e = ext(name);
  if (mime.startsWith("image/") || /^(png|jpe?g|webp|gif|avif|heic|svg)$/.test(e)) return "image";
  if (mime.startsWith("video/") || /^(mp4|webm|mov|m4v)$/.test(e)) return "video";
  if (mime.startsWith("audio/") || /^(mp3|wav|m4a|ogg|aac)$/.test(e)) return "audio";
  if (mime === "application/pdf" || e === "pdf") return "pdf";
  if (mime.startsWith("text/") || /^(txt|md|csv|json|jsonl|log|js|ts|tsx|jsx|py|html|css|xml|yaml|yml|sql|sh)$/.test(e)) return "text";
  return "other";
}

export function openViewer(f: ViewerFile) {
  window.dispatchEvent(new CustomEvent<ViewerFile>("flex:open-file", { detail: f }));
}

/** Share sheet with the file itself (phones). Returns false if the browser can't. */
export async function shareFile(blob: Blob, name: string): Promise<boolean> {
  const file = new File([blob], name, { type: blob.type || "application/octet-stream" });
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean };
  if (!nav.canShare?.({ files: [file] })) return false;
  try {
    await navigator.share({ files: [file], title: name });
  } catch {
    /* cancelled */
  }
  return true;
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** A file Flex made or fetched: preview it (phones) or download it (computers). */
export async function deliverFile(blob: Blob, name: string) {
  if (!touch()) return downloadBlob(blob, name);
  if (fileKind(name, blob.type) !== "other") return openViewer({ blob, name, mime: blob.type });
  if (await shareFile(blob, name)) return;
  openViewer({ blob, name, mime: blob.type });
}

/**
 * Links that would trap the home-screen app: same-site files/pages opened in a new tab.
 * Caught once for the whole app (installed in main.tsx).
 */
export function installFileLinks() {
  document.addEventListener(
    "click",
    (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const a = (e.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.hasAttribute("download") || a.dataset.external != null) return;
      const href = a.getAttribute("href") || "";
      if (href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:")) return;
      let u: URL;
      try {
        u = new URL(a.href, location.href);
      } catch {
        return;
      }
      const same = u.origin === location.origin || u.protocol === "blob:" || u.protocol === "data:";
      if (!same || a.target !== "_blank") return;
      e.preventDefault();
      const name = a.dataset.name || decodeURIComponent(u.pathname.split("/").pop() || "") || a.textContent?.trim() || "file";
      const page = !/\.[a-z0-9]{2,5}$/i.test(u.pathname) && !u.pathname.startsWith("/api/");
      openViewer({ url: a.href, name: page ? a.textContent?.trim() || name : name, mime: a.type || undefined, page });
    },
    true
  );
}
