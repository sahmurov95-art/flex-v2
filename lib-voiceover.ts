// Narrator voices + language guess, shared by the video card ('Diktor səsi') and the Explore video box.
// Ids are the TTS voices (server-tts VOICE_NAMES); names are the Flex names users see (same as voice mode).
export const VO_VOICES = [
  ["Zephyr", "Mia"], ["Kore", "Nora"], ["Aoede", "Lily"], ["Leda", "Ella"],
  ["Puck", "Leo"], ["Charon", "Adam"], ["Fenrir", "Max"], ["Orus", "Noah"],
] as const;
export const VO_CREDITS = 2;
/** Narration language from the text itself (Gemini reads it anyway; this only helps the accent). */
export function voLang(text: string, fallback: string): string {
  if (/[\u0400-\u04FF]/.test(text)) return "ru";
  if (/[əƏ]/.test(text)) return "az";
  if (/[ğıİşŞ]/.test(text)) return fallback === "az" ? "az" : "tr";
  if (/^[\x00-\x7F\s]+$/.test(text) && /[a-z]{3}/i.test(text)) return fallback === "az" || fallback === "tr" || fallback === "ru" ? "en" : fallback;
  return fallback;
}

// ---- Narrator picked with the prompt — ONE shared choice for the Explore video box and the chat composer ----
export type NarrState = { on: boolean; text: string; voice: string; subs: boolean };
const lsGet = (k: string, d: string) => {
  try {
    return localStorage.getItem(k) ?? d;
  } catch {
    return d;
  }
};
const lsSet = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* private mode */
  }
};
let narr: NarrState = { on: false, text: "", voice: lsGet("flex.voVoice", "Zephyr"), subs: lsGet("flex.voSubs", "1") !== "0" };
const narrSubs = new Set<() => void>();
export const getNarr = () => narr;
export function setNarr(p: Partial<NarrState>) {
  narr = { ...narr, ...p };
  if (p.voice) lsSet("flex.voVoice", p.voice);
  if (p.subs !== undefined) lsSet("flex.voSubs", p.subs ? "1" : "0");
  narrSubs.forEach((f) => f());
}
export function subscribeNarr(f: () => void) {
  narrSubs.add(f);
  return () => {
    narrSubs.delete(f);
  };
}
/** Body for POST /api/video (undefined when the narrator is off). The words are used once; the switch stays on. */
export function takeNarr(lang: string): Record<string, unknown> | undefined {
  if (!narr.on) return undefined;
  const words = narr.text.trim();
  const body = { text: words, auto: !words, voice: narr.voice, lang: words ? voLang(words, lang) : lang, subtitles: narr.subs, keepAudio: true };
  if (words) setNarr({ text: "" });
  return body;
}
