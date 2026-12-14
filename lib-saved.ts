/** Save a piece of chat text ("Yadda saxla") — whole message or a selected part. */
import { api } from "./lib-api";
import { tNow } from "./lib-i18n";

const toast = (msg: string) => window.dispatchEvent(new CustomEvent("flex:toast", { detail: msg }));

export async function saveSnippet(text: string, messageId?: string | null): Promise<void> {
  const clean = text.trim();
  if (!clean) return;
  const m = location.hash.match(/^#\/c\/([0-9a-f-]{36})/i);
  try {
    await api("/saved", { method: "POST", body: { text: clean, conversationId: m?.[1] ?? null, messageId: messageId ?? null } });
    navigator.vibrate?.(8);
    toast(tNow("savedToast"));
    window.dispatchEvent(new Event("flex:saved-changed"));
  } catch (e) {
    toast((e as Error).message);
  }
}

/** Open a chat and scroll to a message (Chat reads this after it loads). */
export function jumpToMessage(conversationId: string, messageId: string | null, navigate: (to: string) => void) {
  try {
    if (messageId) sessionStorage.setItem("flex.jump", messageId);
  } catch {
    /* ignore */
  }
  navigate(`/c/${conversationId}`);
}

export function takeJump(): string | null {
  try {
    const id = sessionStorage.getItem("flex.jump");
    if (id) sessionStorage.removeItem("flex.jump");
    return id;
  } catch {
    return null;
  }
}
