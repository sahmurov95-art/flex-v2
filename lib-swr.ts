/**
 * Tiny in-memory cache for screens that load data when they open (Settings sections).
 * Without it a section drew a spinner / an empty card first and then jumped when the answer arrived
 * (owner 2026-12-24 'ayarlara keçəndə titrəmə'). Sections start from the cached value (no jump) and refresh
 * in the background; `prefetchSettings` fills the cache when the account menu or the Settings list opens.
 */
import { api } from "./lib-api";

const mem = new Map<string, unknown>();
const live = new Map<string, Promise<unknown>>();

export const peek = <T,>(path: string): T | undefined => mem.get(path) as T | undefined;
export const put = (path: string, v: unknown) => void mem.set(path, v);
export const clearCache = () => mem.clear();

/** GET once at a time per path; the answer is kept for the next opening. */
export function load<T>(path: string): Promise<T> {
  let q = live.get(path) as Promise<T> | undefined;
  if (!q) {
    q = api<T>(path)
      .then((v) => (mem.set(path, v), v))
      .finally(() => live.delete(path));
    live.set(path, q);
  }
  return q;
}

const SETTINGS = ["/billing/plans", "/billing/account", "/connectors", "/telegram", "/knowledge/consent", "/tasks"];
let warmedAt = 0;
/** Warm every Settings section's data, spread out and only once a minute. */
export function prefetchSettings() {
  if (Date.now() - warmedAt < 60_000) return;
  warmedAt = Date.now();
  SETTINGS.forEach((p, i) => window.setTimeout(() => load(p).catch(() => {}), 150 + i * 120));
}
