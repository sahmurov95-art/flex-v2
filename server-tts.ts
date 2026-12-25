/**
 * Text-to-speech for partner sites (viviinn.com "Vi").
 *
 *   POST /v1/tts  (Authorization: Bearer <FLEX_API_KEY>)
 *   {"text": "...", "lang": "az" | "en" | "tr" | "ru" | ..., "voice": "female" | "male"}
 *   -> 200 audio/mpeg (MP3 bytes)
 *   -> 400 / 401 / 429 / 500  {"error": "..."}
 *
 * Gemini TTS returns raw 16-bit PCM; we split long text into sentence chunks, synthesize them in
 * parallel (keeps 1000 chars inside the ~5 s budget), join with short pauses and encode to MP3 with ffmpeg.
 * Privacy: like /v1/chat, the text and audio are never stored or logged.
 */
import { spawn } from "child_process";
import { ai, errorText } from "./server-ai.ts";

export const TTS_MAX_CHARS = 1000;
export const TTS_DEADLINE_MS = Number(process.env.V1_TTS_DEADLINE_MS) || 4800;

/** First model that works is remembered; FLEX_MODEL_TTS (if set) is tried first. */
const TTS_MODELS = [
  ...(process.env.FLEX_MODEL_TTS?.trim() ? [process.env.FLEX_MODEL_TTS.trim()] : []),
  // documented TTS models first (2026-12-22: an undocumented name answered 400 "Unknown name speechConfig")
  "gemini-3.1-flash-tts-preview",
  "gemini-2.5-flash-preview-tts",
  "gemini-3.8-flash-lite-tts",
  "gemini-3.8-flash-tts",
].filter((m, i, a) => a.indexOf(m) === i);
let preferredModel = 0;

const VOICES = {
  female: process.env.FLEX_TTS_VOICE_FEMALE?.trim() || "Zephyr",
  male: process.env.FLEX_TTS_VOICE_MALE?.trim() || "Charon",
} as const;
export type TtsVoice = keyof typeof VOICES;
/** The 8 Flex voices (shown as Mia, Nora, Lily, Ella, Leo, Adam, Max, Noah in the app — lib-voice VOICES). */
export const VOICE_NAMES = ["Zephyr", "Kore", "Aoede", "Leda", "Puck", "Charon", "Fenrir", "Orus"] as const;
export type VoiceName = (typeof VOICE_NAMES)[number];
export const isVoiceName = (v: unknown): v is VoiceName => VOICE_NAMES.includes(v as VoiceName);

/** BCP-47 codes for the languages we promise; others are auto-detected by the model. */
const LANG_CODES: Record<string, string> = {
  az: "az-AZ",
  en: "en-US",
  tr: "tr-TR",
  ru: "ru-RU",
  de: "de-DE",
  fr: "fr-FR",
  es: "es-ES",
  ar: "ar-EG",
  fa: "fa-IR",
  uk: "uk-UA",
  ka: "ka-GE",
  kk: "kk-KZ",
  uz: "uz-UZ",
  it: "it-IT",
  pt: "pt-BR",
  zh: "cmn-CN",
  ja: "ja-JP",
  ko: "ko-KR",
  hi: "hi-IN",
};
/** Language codes a model rejected once — afterwards we let it auto-detect instead of failing again. */
const unsupportedLang = new Set<string>();

export class TtsError extends Error {
  constructor(public code: "rate_limit" | "server_error", message: string) {
    super(message);
  }
}

/** Split into chunks of ≤ max chars at sentence (then comma/space) boundaries. */
export function splitText(text: string, max = 280): string[] {
  // Sentence ends only where punctuation is followed by a space — keeps "viviinn.com", "3.5" and "12:30" intact.
  const sentences = text
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?…;])\s+/)
    .map((x) => x + " ");
  const chunks: string[] = [];
  let cur = "";
  const push = (s: string) => {
    if (s.trim()) chunks.push(s.trim());
  };
  for (let s of sentences) {
    while (s.length > max) {
      // Very long sentence: cut at the last comma/space before the limit.
      const cut = Math.max(s.lastIndexOf(", ", max), s.lastIndexOf(" ", max));
      const at = cut > max * 0.4 ? cut + 1 : max;
      if (cur) push(cur), (cur = "");
      push(s.slice(0, at));
      s = s.slice(at);
    }
    if ((cur + s).length > max) push(cur), (cur = s);
    else cur += s;
  }
  push(cur);
  return chunks;
}

interface Pcm {
  data: Buffer;
  rate: number;
}

async function synthChunk(text: string, lang: string, voice: TtsVoice | VoiceName, signal: AbortSignal): Promise<Pcm> {
  // Every model's own failure is kept: the old code threw only the LAST model's error, so a non-TTS fallback name
  // ('Unknown name speechConfig') hid the real reason of the documented TTS model (owner 2026-12-25 'diktor yoxdu').
  const errs: string[] = [];
  for (let n = 0; n < TTS_MODELS.length; n++) {
    const idx = (preferredModel + n) % TTS_MODELS.length;
    const model = TTS_MODELS[idx];
    // The documented TTS preview models sometimes answer 500/INTERNAL or with text instead of audio for a moment:
    // try them up to 3 times (short pauses); the 2nd+ try asks explicitly to read the line aloud.
    const tries = n < 2 ? 3 : 1;
    for (let attempt = 0; attempt < tries; attempt++) {
      if (signal.aborted) throw new Error("tts_timeout");
      const code = LANG_CODES[lang];
      const useLang = code && !unsupportedLang.has(`${model}|${code}`);
      try {
        const res = await ai().models.generateContent({
          model,
          contents: [{ role: "user", parts: [{ text: attempt ? `Read aloud exactly, nothing else: ${text}` : text }] }],
          config: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: { prebuiltVoiceConfig: { voiceName: voice in VOICES ? VOICES[voice as TtsVoice] : voice } },
              ...(useLang ? { languageCode: code } : {}),
            },
            abortSignal: signal,
          },
        });
        const part = res.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
        if (!part?.inlineData?.data) throw new Error(`tts_empty_audio (${res.candidates?.[0]?.finishReason ?? "no candidate"})`);
        const rate = Number(/rate=(\d+)/.exec(part.inlineData.mimeType ?? "")?.[1]) || 24000;
        preferredModel = idx;
        return { data: Buffer.from(part.inlineData.data, "base64"), rate };
      } catch (err) {
        if (signal.aborted) throw err;
        const t = errorText(err);
        // Language code not accepted by this model → remember and retry the same model without it.
        if (useLang && /INVALID_ARGUMENT|\b400\b/.test(t) && /lang|locale|language/i.test(t) && !/speechConfig/.test(t)) {
          unsupportedLang.add(`${model}|${code}`);
          attempt--;
          continue;
        }
        if (/RESOURCE_EXHAUSTED|\b429\b/.test(t)) throw new TtsError("rate_limit", "provider_quota");
        errs.push(`${model}: ${t.slice(0, 160)}`);
        // not a TTS model / unknown model → next model at once; passing glitches → same model again
        const glitch = /\b500\b|INTERNAL|\b503\b|UNAVAILABLE|tts_empty_audio|generate text|RESOURCE_EXHAUSTED|\b429\b/i.test(t);
        if (!glitch) break;
        if (attempt < tries - 1) await new Promise((r) => setTimeout(r, attempt ? 1200 : 400));
      }
    }
  }
  // the documented models' reasons come first, so the useful one is visible in Admin → Xətalar
  throw new Error(`tts_failed — ${errs.join(" | ")}`.slice(0, 900));
}

/** 16-bit mono PCM → MP3 (64 kbit/s is plenty for speech and small for the wire). */
export function pcmToMp3(pcm: Buffer, rate: number, signal?: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const ff = spawn(
      process.env.FFMPEG_PATH || "ffmpeg",
      ["-hide_banner", "-loglevel", "error", "-f", "s16le", "-ar", String(rate), "-ac", "1", "-i", "pipe:0", "-codec:a", "libmp3lame", "-b:a", "64k", "-f", "mp3", "pipe:1"],
      { stdio: ["pipe", "pipe", "pipe"] }
    );
    const out: Buffer[] = [];
    let errText = "";
    const onAbort = () => ff.kill("SIGKILL");
    signal?.addEventListener("abort", onAbort, { once: true });
    ff.stdout.on("data", (d: Buffer) => out.push(d));
    ff.stderr.on("data", (d: Buffer) => (errText = (errText + d.toString()).slice(-500)));
    ff.on("error", (e) => reject(new Error(`ffmpeg_unavailable: ${e.message}`)));
    ff.on("close", (codeNum) => {
      signal?.removeEventListener("abort", onAbort);
      if (codeNum === 0 && out.length) resolve(Buffer.concat(out));
      else reject(new Error(`ffmpeg_failed: ${errText.slice(0, 200)}`));
    });
    ff.stdin.on("error", () => {});
    ff.stdin.end(pcm);
  });
}

/** Full pipeline: text → MP3 bytes. Throws TtsError("rate_limit") on provider quota. */
export async function synthesize(text: string, lang: string, voice: TtsVoice, signal: AbortSignal): Promise<{ mp3: Buffer; seconds: number }> {
  const chunks = splitText(text);
  // Hard deadline even if an upstream call ignores the abort signal.
  const aborted = new Promise<never>((_, reject) => {
    const stop = () => reject(new Error("tts_timeout"));
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
  aborted.catch(() => {});
  const parts = await Promise.race([Promise.all(chunks.map((c) => synthChunk(c, lang, voice, signal))), aborted]);
  const rate = parts[0].rate;
  const pause = Buffer.alloc(Math.round(rate * 0.18) * 2); // 180 ms between sentences
  const pcm = Buffer.concat(parts.flatMap((p, i) => (i ? [pause, p.data] : [p.data])));
  const mp3 = await Promise.race([pcmToMp3(pcm, rate, signal), aborted]);
  return { mp3, seconds: pcm.length / 2 / rate };
}

export const isTtsVoice = (v: unknown): v is TtsVoice => v === "female" || v === "male";

/**
 * NARRATOR (owner 2026-12-24 'diktor səsi'): each subtitle line is spoken on its own, so we know exactly when every
 * line starts and ends — the subtitles then match the voice to the frame. Lines are joined with a 0.25 s pause.
 */
export async function synthLines(lines: string[], lang: string, voice: VoiceName, signal: AbortSignal): Promise<{ pcm: Buffer; rate: number; cues: Array<{ start: number; end: number; text: string }> }> {
  const parts: Pcm[] = [];
  // 3 at a time: fast, but gentle on the provider's per-minute quota
  for (let i = 0; i < lines.length; i += 3) parts.push(...(await Promise.all(lines.slice(i, i + 3).map((l) => synthChunk(l, lang, voice, signal)))));
  const rate = parts[0]?.rate ?? 24000;
  const gap = Buffer.alloc(Math.round(rate * 0.25) * 2);
  const cues: Array<{ start: number; end: number; text: string }> = [];
  const bufs: Buffer[] = [];
  let t = 0;
  parts.forEach((p, i) => {
    if (i) bufs.push(gap), (t += 0.25);
    const d = p.data.length / 2 / p.rate;
    cues.push({ start: t, end: t + d, text: lines[i] });
    bufs.push(p.rate === rate ? p.data : p.data); // Gemini TTS answers at one rate; kept as is
    t += d;
  });
  return { pcm: Buffer.concat(bufs), rate, cues };
}
