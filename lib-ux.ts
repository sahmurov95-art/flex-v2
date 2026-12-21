/**
 * Small native-feeling helpers: haptics, read-aloud (natural Gemini voice on paid plans, else the phone's own voice), text size, answer styles.
 */

// ---------------------------------------------------------------------------
// Haptics — Android: vibrate(); iPhone (Safari 18+): toggling a hidden <input switch> gives a light tap.
// ---------------------------------------------------------------------------
let iosSwitch: HTMLLabelElement | null = null;
/** Copies text so it works in the iPhone home-screen app too (owner 2026-12-21 'kopi işləmir'): iOS often refuses
 *  navigator.clipboard (focus / user-activation rules), so first copy synchronously from a hidden read-only
 *  textarea inside the tap itself (no keyboard, no zoom), then fall back to the async Clipboard API. */
export function copyText(text: string): Promise<boolean> {
  let ok = false;
  try {
    const prev = document.activeElement as HTMLElement | null;
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.setAttribute("aria-hidden", "true");
    ta.style.cssText = "position:fixed;top:0;left:-9999px;width:1px;height:1px;opacity:0;font-size:16px;-webkit-user-select:text;user-select:text";
    document.body.appendChild(ta);
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, text.length);
    ok = document.execCommand("copy");
    ta.remove();
    if (prev && prev !== document.body && document.contains(prev)) prev.focus({ preventScroll: true });
  } catch {
    ok = false;
  }
  if (ok) return Promise.resolve(true);
  if (!navigator.clipboard?.writeText) return Promise.resolve(false);
  return navigator.clipboard.writeText(text).then(
    () => true,
    () => false
  );
}

export function haptic() {
  try {
    if ("vibrate" in navigator && navigator.vibrate(10)) return;
    if (!iosSwitch) {
      const label = document.createElement("label");
      label.setAttribute("aria-hidden", "true");
      label.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.setAttribute("switch", "");
      input.tabIndex = -1;
      label.appendChild(input);
      document.body.appendChild(label);
      iosSwitch = label;
    }
    iosSwitch.click();
  } catch {
    /* not supported — fine */
  }
}

// ---------------------------------------------------------------------------
// Read aloud — speechSynthesis is built into every phone and costs nothing.
// ---------------------------------------------------------------------------
let speakingId: string | null = null;
const emit = () => window.dispatchEvent(new CustomEvent("flex:speaking", { detail: speakingId }));

/** Markdown → speakable text (no code blocks, links read as their text, no symbols). */
export function plainForSpeech(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/[*_~|]+/g, "")
    .replace(/\$\$?[^$]*\$\$?/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const BCP: Record<string, string> = { az: "az-AZ", en: "en-US", tr: "tr-TR", ru: "ru-RU", de: "de-DE", fr: "fr-FR", es: "es-ES", ar: "ar-SA", it: "it-IT", pt: "pt-BR", uk: "uk-UA", ka: "ka-GE", fa: "fa-IR", zh: "zh-CN", ja: "ja-JP", ko: "ko-KR", hi: "hi-IN" };

export const canSpeak = () => typeof window !== "undefined" && "speechSynthesis" in window;
export const currentlySpeaking = () => speakingId;

// Natural voice (owner 2026-12-22 'robot kimi oxuyur'): Gemini TTS via POST /api/tts for paid plans/admins,
// played through ONE <audio> unlocked inside the tap (iOS blocks play() after an await otherwise). Any failure or
// a free plan (403) falls back to the phone's own voice; a 403 switches the natural voice off for this session.
/** 0.05 s of silence as a real WAV (used only to unlock the audio element inside the tap). */
const SILENT = (() => {
  const n = 800, b = new Uint8Array(44 + n * 2), v = new DataView(b.buffer);
  const w = (o: number, t: string) => [...t].forEach((c, i) => (b[o + i] = c.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, 1, true); v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true);
  v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * 2, true);
  let bin = "";
  b.forEach((x) => (bin += String.fromCharCode(x)));
  return "data:audio/wav;base64," + btoa(bin);
})();
let player: HTMLAudioElement | null = null;
let naturalOff = false;
let natGen = 0;

function stopNatural() {
  natGen++;
  if (player) {
    player.onended = null;
    player.pause();
  }
}

async function speakNatural(id: string, text: string, lang: string): Promise<boolean> {
  const gen = ++natGen;
  // ≤900-char parts at sentence ends
  const parts: string[] = [];
  for (const sent of text.match(/[^.!?。！？]+[.!?。！？]*\s*/g) ?? [text]) {
    if (parts.length && parts[parts.length - 1].length + sent.length < 900) parts[parts.length - 1] += sent;
    else parts.push(sent.slice(0, 1000));
  }
  const { session } = await import("./lib-api");
  const fetchPart = (t: string) =>
    fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(session.token ? { Authorization: `Bearer ${session.token}` } : {}) },
      body: JSON.stringify({ text: t, lang }),
    }).then(async (r) => {
      if (r.status === 403) naturalOff = true;
      if (!r.ok) {
        const msg = await r.json().then((j: { error?: string }) => j?.error ?? "", () => "");
        // admins get the provider's reason ("TTS: …") → show it so the problem can be seen on the phone
        if (msg.startsWith("TTS:")) window.dispatchEvent(new CustomEvent("flex:toast", { detail: msg.slice(0, 200) }));
        throw new Error(String(r.status));
      }
      return URL.createObjectURL(await r.blob());
    });
  let next: Promise<string> | null = fetchPart(parts[0]);
  for (let i = 0; i < parts.length; i++) {
    let url: string;
    try {
      url = await next!;
    } catch {
      return i > 0; // the first part failed → caller uses the phone voice
    }
    if (gen !== natGen || speakingId !== id) return true;
    next = i + 1 < parts.length ? fetchPart(parts[i + 1]) : null;
    next?.catch(() => {});
    await new Promise<void>((done) => {
      player!.onended = () => done();
      player!.onerror = () => done();
      player!.src = url;
      player!.play().catch(() => done());
    });
    URL.revokeObjectURL(url);
    if (gen !== natGen || speakingId !== id) return true;
  }
  if (speakingId === id) {
    speakingId = null;
    emit();
  }
  return true;
}

export function speak(id: string, markdown: string, lang: string) {
  if (!canSpeak() && naturalOff) return;
  if (speakingId === id) {
    stopNatural();
    if (canSpeak()) window.speechSynthesis.cancel();
    speakingId = null;
    return emit();
  }
  stopNatural();
  if (canSpeak()) window.speechSynthesis.cancel();
  const plain = plainForSpeech(markdown).slice(0, 12000);
  if (!plain) return;
  if (!naturalOff) {
    // unlock playback inside this tap
    player ??= new Audio();
    player.src = SILENT;
    player.play().catch(() => {});
    speakingId = id;
    emit();
    void speakNatural(id, plain, lang).then((ok) => {
      if (!ok && speakingId === id) {
        speakingId = null;
        speakDevice(id, markdown, lang);
      }
    });
    return;
  }
  speakDevice(id, markdown, lang);
}

function speakDevice(id: string, markdown: string, lang: string) {
  if (!canSpeak()) return;
  const synth = window.speechSynthesis;
  synth.cancel();
  if (speakingId === id) {
    speakingId = null;
    return emit();
  }
  const text = plainForSpeech(markdown).slice(0, 12000);
  if (!text) return;
  const tag = BCP[lang] ?? lang;
  const voices = synth.getVoices();
  const voice =
    voices.find((v) => v.lang === tag && /enhanced|premium|natural/i.test(v.name)) ??
    voices.find((v) => v.lang === tag) ??
    voices.find((v) => v.lang.startsWith(lang));
  // Long answers are spoken in sentence-sized parts (iOS stops very long utterances).
  const parts = text.match(/[^.!?。！？]+[.!?。！？]*\s*/g) ?? [text];
  const chunks: string[] = [];
  for (const p of parts) {
    if (chunks.length && chunks[chunks.length - 1].length + p.length < 220) chunks[chunks.length - 1] += p;
    else chunks.push(p);
  }
  speakingId = id;
  emit();
  chunks.forEach((c, i) => {
    const u = new SpeechSynthesisUtterance(c);
    u.lang = voice?.lang ?? tag;
    if (voice) u.voice = voice;
    u.rate = 1.02;
    if (i === chunks.length - 1)
      u.onend = () => {
        if (speakingId === id) {
          speakingId = null;
          emit();
        }
      };
    u.onerror = () => {
      if (speakingId === id) {
        speakingId = null;
        emit();
      }
    };
    synth.speak(u);
  });
}

export function stopSpeaking() {
  stopNatural();
  if (canSpeak()) window.speechSynthesis.cancel();
  if (speakingId) {
    speakingId = null;
    emit();
  }
}

// ---------------------------------------------------------------------------
// Text size (Settings → Appearance)
// ---------------------------------------------------------------------------
export type TextSize = "s" | "m" | "l";
export function getTextSize(): TextSize {
  try {
    const v = localStorage.getItem("flex.textSize");
    return v === "s" || v === "l" ? v : "m";
  } catch {
    return "m";
  }
}
export function applyTextSize(size: TextSize = getTextSize()) {
  document.documentElement.dataset.text = size;
  try {
    localStorage.setItem("flex.textSize", size);
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// Answer style (sent with every chat message)
// ---------------------------------------------------------------------------
export const STYLES = ["normal", "concise", "detailed", "formal", "simple"] as const;
export type AnswerStyle = (typeof STYLES)[number];
export function getStyle(): AnswerStyle {
  try {
    const v = localStorage.getItem("flex.style") as AnswerStyle | null;
    return v && (STYLES as readonly string[]).includes(v) ? v : "normal";
  } catch {
    return "normal";
  }
}
export function setStyle(s: AnswerStyle) {
  try {
    localStorage.setItem("flex.style", s);
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new CustomEvent("flex:style", { detail: s }));
}
