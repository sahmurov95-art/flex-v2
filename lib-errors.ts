/** Sends browser errors to /api/errors (redacted server-side). At most 8 reports per page load. */
import { session } from "./lib-api";

let sent = 0;
const seen = new Set<string>();

export function reportError(message: string, stack = "") {
  if (sent >= 8 || !message) return;
  const key = `${message}|${stack.split("\n")[1] ?? ""}`;
  if (seen.has(key)) return;
  seen.add(key);
  sent++;
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (session.token) headers.Authorization = `Bearer ${session.token}`;
    void fetch("/api/errors", {
      method: "POST",
      headers,
      keepalive: true,
      body: JSON.stringify({ message: message.slice(0, 400), stack: stack.slice(0, 2000), url: location.pathname + location.hash.replace(/\/reset\/.*$/, "/reset/…") }),
    }).catch(() => {});
  } catch {
    /* ignore */
  }
}

export function installErrorReporting() {
  window.addEventListener("error", (e) => {
    if (!e.message) return; // resource load errors (images etc.)
    reportError(e.message, e.error instanceof Error ? e.error.stack ?? "" : `${e.filename}:${e.lineno}:${e.colno}`);
  });
  window.addEventListener("unhandledrejection", (e) => {
    const r = e.reason;
    if (r instanceof Error) {
      if (r.name === "AbortError") return;
      // API errors (HTTP 4xx answers) are expected app states, not bugs.
      if ("status" in r && typeof (r as { status?: number }).status === "number" && (r as { status: number }).status < 500) return;
      reportError(r.message, r.stack ?? "");
    } else if (typeof r === "string") reportError(r);
  });
}
