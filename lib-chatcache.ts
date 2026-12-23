import { api } from "./lib-api";
import type { Message } from "./lib-api";

/**
 * In-memory cache of opened conversations, so switching chats shows the messages instantly
 * (no skeleton flash). The server copy is still fetched in the background and replaces the cache.
 */
type Entry = { title: string; messages: Message[] };
const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<Entry>>();
const MAX = 30;

// The last few chats are also kept on this device, so even right after opening the app they appear at once.
// Cleared on sign-out (session.clear). Small: at most 5 chats and ~300 KB.
const STORE = "flex.chats.v1";
const KEEP = 5;
try {
  const saved = JSON.parse(localStorage.getItem(STORE) || "[]") as Array<[string, Entry]>;
  for (const [id, e] of saved) if (id && e && Array.isArray(e.messages)) cache.set(id, e);
} catch {
  /* ignore */
}
let saveTimer = 0;
function persist() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    try {
      if (!localStorage.getItem("flex.token")) return;
      const recent = [...cache.entries()].slice(-KEEP).map(([id, e]) => [id, { title: e.title, messages: e.messages.filter((m) => !m.pending).slice(-40) }] as const);
      const json = JSON.stringify(recent);
      if (json.length < 300_000) localStorage.setItem(STORE, json);
    } catch {
      /* storage full or private mode */
    }
  }, 800);
}

export function cachedChat(id: string): Entry | undefined {
  return cache.get(id);
}

/** Most recently opened chats (newest first) — used to pre-render their Markdown while the menu is open. */
export function recentChats(n: number): Entry[] {
  return [...cache.values()].slice(-n).reverse();
}

export function rememberChat(id: string, entry: Entry) {
  cache.delete(id);
  cache.set(id, entry);
  while (cache.size > MAX) cache.delete(cache.keys().next().value as string);
  persist();
}

export function forgetChat(id: string) {
  cache.delete(id);
  persist();
}

/** Fetches a conversation once (shared by prefetch and the chat screen). */
export function loadChat(id: string): Promise<Entry> {
  const running = inflight.get(id);
  if (running) return running;
  const p = api<{ conversation: { title: string }; messages: Message[] }>(`/conversations/${id}`)
    .then((r) => {
      const entry = { title: r.conversation.title, messages: r.messages };
      rememberChat(id, entry);
      return entry;
    })
    .finally(() => inflight.delete(id));
  inflight.set(id, p);
  return p;
}

/** Warm the cache when a finger touches a chat in the list (the tap lands ~100 ms later). */
export function prefetchChat(id: string) {
  if (!cache.has(id)) loadChat(id).catch(() => {});
}

// ---- Library (images/videos list): same idea — remembered, so the grid shows at once. ----
export type LibItem = { id: string; kind: "image" | "video"; media_url: string; prompt: string; conversation_id: string; created_at: string };
const LIB = "flex.lib.v1";
let lib: LibItem[] | null = null;
try {
  const saved = JSON.parse(localStorage.getItem(LIB) || "null");
  if (Array.isArray(saved)) lib = saved;
} catch {
  /* ignore */
}
let libLoading: Promise<LibItem[]> | null = null;

export const cachedLibrary = () => lib;

export function loadLibrary(): Promise<LibItem[]> {
  if (libLoading) return libLoading;
  libLoading = api<{ items: LibItem[] }>("/library")
    .then((r) => {
      lib = r.items;
      try {
        if (localStorage.getItem("flex.token")) localStorage.setItem(LIB, JSON.stringify(r.items.slice(0, 120)));
      } catch {
        /* ignore */
      }
      return r.items;
    })
    .finally(() => (libLoading = null));
  return libLoading;
}
