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
