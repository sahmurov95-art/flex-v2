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

export function cachedChat(id: string): Entry | undefined {
  return cache.get(id);
}

export function rememberChat(id: string, entry: Entry) {
  cache.delete(id);
  cache.set(id, entry);
  while (cache.size > MAX) cache.delete(cache.keys().next().value as string);
}

export function forgetChat(id: string) {
  cache.delete(id);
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
