/**
 * Admin badge: how many new support messages are waiting. Polled while the app is open (admin only),
 * shown as small red numbers (menu button, account menu → Admin, Settings → Admin, Admin → Müraciətlər)
 * and on the home-screen icon (Badging API; iOS 16.4+ installed app with notifications allowed).
 */
import { useEffect, useState } from "react";
import { api } from "./lib-api";

let count = 0;
const subs = new Set<(n: number) => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function set(n: number) {
  count = n;
  subs.forEach((f) => f(n));
  try {
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (n > 0) void nav.setAppBadge?.(n).catch(() => {});
    else void nav.clearAppBadge?.().catch(() => {});
  } catch {
    /* not supported */
  }
}

export function refreshBadge() {
  api<{ inbox: number }>("/support/admin/count")
    .then((r) => set(Math.max(0, Number(r.inbox) || 0)))
    .catch(() => {});
}

/** Start/stop polling (call with the admin flag). */
export function watchBadge(isAdmin: boolean) {
  if (!isAdmin) {
    if (timer) clearInterval(timer);
    timer = null;
    if (count) set(0);
    return;
  }
  if (timer) return;
  refreshBadge();
  timer = setInterval(() => document.visibilityState === "visible" && refreshBadge(), 60_000);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && timer && refreshBadge());
  window.addEventListener("flex:inbox-changed", () => refreshBadge());
}

export function useBadge(): number {
  const [n, setN] = useState(count);
  useEffect(() => {
    subs.add(setN);
    setN(count);
    return () => void subs.delete(setN);
  }, []);
  return n;
}

/** Small red number; nothing when 0. */
export function Badge({ n, className = "" }: { n: number; className?: string }) {
  if (!n) return null;
  return <span className={`red-badge ${className}`} aria-label={`${n} yeni`}>{n > 99 ? "99+" : n}</span>;
}
