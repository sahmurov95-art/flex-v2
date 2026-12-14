import { localizeServer } from "./lib-i18n";
// Dictation (speech → text into the message box). Uses the browser's speech recognition when it exists
// (live words while speaking); otherwise records audio and lets the server transcribe it.
import { api } from "./lib-api";

export interface DictationHandlers {
  onText: (text: string) => void; // full transcript so far (final + interim)
  onState: (s: "listening" | "processing" | "idle") => void;
  onError: (message: string) => void;
}

const REGION: Record<string, string> = {
  az: "az-AZ", en: "en-US", tr: "tr-TR", ru: "ru-RU", uk: "uk-UA", de: "de-DE", fr: "fr-FR", es: "es-ES", pt: "pt-BR",
  it: "it-IT", nl: "nl-NL", pl: "pl-PL", cs: "cs-CZ", ro: "ro-RO", hu: "hu-HU", el: "el-GR", bg: "bg-BG", sr: "sr-RS",
  hr: "hr-HR", sv: "sv-SE", da: "da-DK", nb: "nb-NO", fi: "fi-FI", ka: "ka-GE", kk: "kk-KZ", uz: "uz-UZ", ky: "ky-KG",
  ar: "ar-SA", fa: "fa-IR", he: "he-IL", ur: "ur-PK", hi: "hi-IN", bn: "bn-BD", id: "id-ID", ms: "ms-MY", th: "th-TH",
  vi: "vi-VN", zh: "zh-CN", "zh-TW": "zh-TW", ja: "ja-JP", ko: "ko-KR", sw: "sw-KE",
};

type SR = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((e: any) => void) | null;
  onerror: ((e: any) => void) | null;
  onend: (() => void) | null;
};

const SpeechRec = (): (new () => SR) | null =>
  ((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition || null) as (new () => SR) | null;

const isStandalone = () => matchMedia("(display-mode: standalone)").matches || (navigator as any).standalone === true;

export function startDictation(lang: string, h: DictationHandlers): { stop: () => void } {
  const Ctor = SpeechRec();
  // iOS home-screen apps often refuse browser recognition → use the recorder there.
  if (Ctor && !isStandalone()) return browserDictation(Ctor, lang, h);
  return recorderDictation(lang, h);
}

function browserDictation(Ctor: new () => SR, lang: string, h: DictationHandlers) {
  const rec = new Ctor();
  rec.lang = REGION[lang] ?? lang;
  rec.continuous = true;
  rec.interimResults = true;
  let finalText = "";
  let stopped = false;
  let fallback: { stop: () => void } | null = null;
  rec.onresult = (e: any) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript;
      else interim += r[0].transcript;
    }
    h.onText((finalText + interim).trim());
  };
  rec.onerror = (e: any) => {
    if (e?.error === "not-allowed" || e?.error === "service-not-allowed" || e?.error === "language-not-supported") {
      if (!finalText && !stopped) {
        fallback = recorderDictation(lang, h); // recognition blocked → record instead
        return;
      }
    }
    if (e?.error && e.error !== "no-speech" && e.error !== "aborted") h.onError(localizeServer("Səs tanınmadı. Yenidən cəhd edin."));
  };
  rec.onend = () => {
    if (!fallback) h.onState("idle");
  };
  try {
    rec.start();
    h.onState("listening");
  } catch {
    return recorderDictation(lang, h);
  }
  return {
    stop: () => {
      stopped = true;
      if (fallback) return fallback.stop();
      try {
        rec.stop();
      } catch {
        /* already stopped */
      }
    },
  };
}

function recorderDictation(lang: string, h: DictationHandlers) {
  let recorder: MediaRecorder | null = null;
  let stream: MediaStream | null = null;
  const chunks: Blob[] = [];
  let cancelled = false;
  const started = Date.now();

  (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      h.onError(localizeServer("Mikrofona icazə verilmədi."));
      h.onState("idle");
      return;
    }
    if (cancelled) return stream.getTracks().forEach((t) => t.stop());
    const type = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg"].find((t) => MediaRecorder.isTypeSupported?.(t)) ?? "";
    recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = async () => {
      stream?.getTracks().forEach((t) => t.stop());
      if (Date.now() - started < 600 || !chunks.length) return h.onState("idle");
      h.onState("processing");
      try {
        const blob = new Blob(chunks, { type: recorder?.mimeType || type || "audio/mp4" });
        if (blob.size > 7 * 1024 * 1024) throw new Error(localizeServer("Səs yazısı çox uzundur (maks. ~3 dəqiqə)."));
        const data = await new Promise<string>((ok, bad) => {
          const r = new FileReader();
          r.onload = () => ok(String(r.result).split(",")[1] ?? "");
          r.onerror = () => bad(new Error(localizeServer("Fayl oxunmadı.")));
          r.readAsDataURL(blob);
        });
        const res = await api<{ text: string }>("/transcribe", { method: "POST", body: { data, mimeType: blob.type, language: lang } });
        h.onText(res.text);
      } catch (e) {
        h.onError((e as Error).message);
      } finally {
        h.onState("idle");
      }
    };
    recorder.start();
    h.onState("listening");
  })();

  return {
    stop: () => {
      cancelled = true;
      if (recorder && recorder.state !== "inactive") recorder.stop();
      else stream?.getTracks().forEach((t) => t.stop());
    },
  };
}
