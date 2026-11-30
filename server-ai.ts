import { GoogleGenAI } from "@google/genai";
import { config } from "./server-config.ts";

let client: GoogleGenAI | null = null;

export function ai(): GoogleGenAI {
  if (!client) client = new GoogleGenAI({ apiKey: config.geminiKey });
  return client;
}

/** Public product names -> provider model ids. Change providers here only. */
export const CHAT_MODELS = {
  "flex-flash": { id: "gemini-4-hydrogen", label: "Flex Flash" },
  "flex-pro": { id: "gemini-4-neon", label: "Flex Pro" },
} as const;
export type ChatModelKey = keyof typeof CHAT_MODELS;

export const IMAGE_MODEL = "gemini-3.1-flash-lite-image";
export const VIDEO_MODEL = "gemini-omni-1.2-flash";
export const LIVE_MODEL = "gemini-3.8-live";

export const LANGUAGE_NAMES: Record<string, string> = {
  az: "Azerbaijani",
  en: "English",
  tr: "Turkish",
  ru: "Russian",
};

/** Maps provider errors to user-safe messages without leaking internals. */
export function toUserError(err: unknown): { status: number; message: string; code?: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes("API_KEY_INVALID") || (raw.includes("400") && raw.includes("API key"))) {
    return { status: 502, code: "PROVIDER_AUTH", message: "AI xidməti hazırda əlçatan deyil." };
  }
  if (raw.includes("RESOURCE_EXHAUSTED") || raw.includes("429")) {
    return {
      status: 503,
      code: "PROVIDER_BUSY",
      message: "Sistem hazırda çox yüklüdür. Bir neçə saniyədən sonra yenidən cəhd edin.",
    };
  }
  if (raw.includes("SAFETY") || raw.includes("blocked")) {
    return { status: 422, code: "BLOCKED", message: "Bu sorğu təhlükəsizlik qaydalarına görə icra edilmədi." };
  }
  console.error("[ai]", raw);
  return { status: 500, message: "Gözlənilməz xəta baş verdi. Yenidən cəhd edin." };
}
