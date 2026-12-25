/**
 * UI sound effects made with Web Audio (no audio files: tiny, licence-free).
 * Each pack voices the same events differently. Settings live in localStorage ("flex.sound.v1").
 * iOS: the AudioContext is created/resumed on the first touch; nothing plays while the tab is hidden.
 */
export type SoundEvent = "send" | "replyDone" | "error" | "mediaReady" | "newChat" | "voiceStart" | "voiceEnd" | "tap";
export type SoundPack = "calm" | "soft" | "playful" | "retro" | "glass";

export const SOUND_EVENTS: SoundEvent[] = ["send", "replyDone", "mediaReady", "error", "newChat", "voiceStart", "voiceEnd", "tap"];
export const SOUND_PACKS: SoundPack[] = ["calm", "soft", "playful", "retro", "glass"];

export interface SoundSettings {
  enabled: boolean;
  volume: number; // 0..1
  pack: SoundPack;
  events: Record<SoundEvent, boolean>;
}

const KEY = "flex.sound.v1";
export const DEFAULT_SOUND: SoundSettings = {
  enabled: true,
  volume: 0.3,
  pack: "calm",
  events: { send: true, replyDone: true, mediaReady: true, error: true, newChat: false, voiceStart: true, voiceEnd: true, tap: false },
};

let settings: SoundSettings = load();
const listeners = new Set<() => void>();

function load(): SoundSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "null") as Partial<SoundSettings> | null;
    if (!raw) return structuredClone(DEFAULT_SOUND);
    return {
      enabled: raw.enabled ?? DEFAULT_SOUND.enabled,
      volume: typeof raw.volume === "number" ? Math.min(1, Math.max(0, raw.volume)) : DEFAULT_SOUND.volume,
      pack: SOUND_PACKS.includes(raw.pack as SoundPack) ? (raw.pack as SoundPack) : DEFAULT_SOUND.pack,
      events: { ...DEFAULT_SOUND.events, ...(raw.events ?? {}) },
    };
  } catch {
    return structuredClone(DEFAULT_SOUND);
  }
}

export const getSound = () => settings;
export function setSound(patch: Partial<SoundSettings>) {
  settings = { ...settings, ...patch, events: { ...settings.events, ...(patch.events ?? {}) } };
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    /* private mode */
  }
  listeners.forEach((l) => l());
}
export const onSoundChange = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

let ctx: AudioContext | null = null;
/**
 * Safari's page audio session. Setting .type can throw InvalidStateError on iPhone (audio/mic busy, page hidden)
 * — that crashed taps and filled Admin → Xətalar ('InvalidStateError: The object is in an invalid state.').
 * EVERY change of the session goes through here.
 */
export function setAudioSessionType(type: "auto" | "ambient" | "playback" | "play-and-record"): void {
  try {
    const nav = navigator as unknown as { audioSession?: { type: string } };
    if (nav.audioSession && nav.audioSession.type !== type) nav.audioSession.type = type;
  } catch {
    /* unsupported or busy — keep the current session */
  }
}
function audio(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  if (!ctx) {
    // iOS 17+: respect the silent switch and mix with music instead of stopping it.
    setAudioSessionType("ambient");
    try {
      ctx = new AC();
    } catch {
      return null;
    }
  }
  if (ctx.state === "suspended") ctx.resume().catch(() => {}); // a rejected resume() was an unhandled InvalidStateError
  return ctx;
}
/**
 * Videos with sound (owner 2026-12-22 'videoda səs çıxmır'): the UI-sound "ambient" session is muted by the
 * iPhone's silent switch and mixes quietly — while a video is watched with sound we switch to "playback"
 * (like YouTube/TikTok: plays even in silent mode), and back afterwards.
 */
export function mediaAudio(on: boolean) {
  setAudioSessionType(on ? "playback" : ctx ? "ambient" : "auto");
}
// Unlock on the first touch (iOS needs a user gesture).
if (typeof window !== "undefined") {
  const unlock = () => {
    audio();
    window.removeEventListener("pointerdown", unlock);
    window.removeEventListener("keydown", unlock);
  };
  window.addEventListener("pointerdown", unlock, { passive: true });
  window.addEventListener("keydown", unlock);
  // Optional soft click on every button press.
  window.addEventListener(
    "pointerdown",
    (e) => {
      if (settings.enabled && settings.events.tap && (e.target as Element | null)?.closest?.("button, a.btn")) playSound("tap");
    },
    { passive: true, capture: true }
  );
}

type Wave = OscillatorType;
interface Note {
  f: number; // start frequency (Hz)
  to?: number; // glide to (Hz)
  at?: number; // start offset (s)
  d: number; // duration (s)
  w?: Wave;
  g?: number; // gain 0..1
}

function play(notes: Note[], volume: number, noise = 0) {
  const ac = audio();
  if (!ac || ac.state !== "running") return;
  const master = ac.createGain();
  master.gain.value = volume;
  master.connect(ac.destination);
  const t0 = ac.currentTime + 0.005;
  for (const n of notes) {
    const o = ac.createOscillator();
    const g = ac.createGain();
    o.type = n.w ?? "sine";
    const s = t0 + (n.at ?? 0);
    o.frequency.setValueAtTime(n.f, s);
    if (n.to) o.frequency.exponentialRampToValueAtTime(n.to, s + n.d);
    const peak = n.g ?? 0.6;
    g.gain.setValueAtTime(0.0001, s);
    g.gain.exponentialRampToValueAtTime(peak, s + Math.min(0.012, n.d / 4));
    g.gain.exponentialRampToValueAtTime(0.0001, s + n.d);
    o.connect(g).connect(master);
    o.start(s);
    o.stop(s + n.d + 0.02);
  }
  if (noise > 0) {
    // short filtered noise "tick" (glass/retro texture)
    const len = Math.floor(ac.sampleRate * 0.03);
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ac.createBufferSource();
    const f = ac.createBiquadFilter();
    const g = ac.createGain();
    f.type = "highpass";
    f.frequency.value = 3000;
    g.gain.value = noise;
    src.buffer = buf;
    src.connect(f).connect(g).connect(master);
    src.start(t0);
  }
}

// Each pack: event → notes (+ optional noise tick). Kept under ~350 ms.
const PACKS: Record<SoundPack, Record<SoundEvent, [Note[], number?]>> = {
  calm: {
    send: [[{ f: 660, to: 880, d: 0.12, g: 0.35 }]],
    replyDone: [[{ f: 784, d: 0.16, g: 0.3 }, { f: 1046, at: 0.09, d: 0.22, g: 0.25 }]],
    mediaReady: [[{ f: 659, d: 0.14, g: 0.3 }, { f: 784, at: 0.08, d: 0.14, g: 0.3 }, { f: 1046, at: 0.16, d: 0.24, g: 0.28 }]],
    error: [[{ f: 330, to: 247, d: 0.26, g: 0.35, w: "triangle" }]],
    newChat: [[{ f: 523, to: 659, d: 0.14, g: 0.28 }]],
    voiceStart: [[{ f: 523, d: 0.1, g: 0.3 }, { f: 784, at: 0.08, d: 0.16, g: 0.3 }]],
    voiceEnd: [[{ f: 784, d: 0.1, g: 0.3 }, { f: 523, at: 0.08, d: 0.16, g: 0.3 }]],
    tap: [[{ f: 1200, d: 0.03, g: 0.15 }]],
  },
  soft: {
    send: [[{ f: 420, to: 520, d: 0.14, g: 0.4, w: "triangle" }]],
    replyDone: [[{ f: 523, d: 0.2, g: 0.32, w: "triangle" }, { f: 659, at: 0.1, d: 0.26, g: 0.26, w: "triangle" }]],
    mediaReady: [[{ f: 440, d: 0.18, g: 0.3, w: "triangle" }, { f: 554, at: 0.1, d: 0.18, g: 0.3, w: "triangle" }, { f: 659, at: 0.2, d: 0.28, g: 0.28, w: "triangle" }]],
    error: [[{ f: 262, to: 196, d: 0.3, g: 0.35, w: "triangle" }]],
    newChat: [[{ f: 392, to: 494, d: 0.16, g: 0.3, w: "triangle" }]],
    voiceStart: [[{ f: 392, d: 0.12, g: 0.3, w: "triangle" }, { f: 587, at: 0.1, d: 0.18, g: 0.3, w: "triangle" }]],
    voiceEnd: [[{ f: 587, d: 0.12, g: 0.3, w: "triangle" }, { f: 392, at: 0.1, d: 0.18, g: 0.3, w: "triangle" }]],
    tap: [[{ f: 800, d: 0.04, g: 0.15, w: "triangle" }]],
  },
  playful: {
    send: [[{ f: 500, to: 1200, d: 0.12, g: 0.3 }]],
    replyDone: [[{ f: 880, d: 0.08, g: 0.3 }, { f: 1175, at: 0.07, d: 0.08, g: 0.3 }, { f: 1568, at: 0.14, d: 0.14, g: 0.26 }]],
    mediaReady: [[{ f: 784, d: 0.08, g: 0.3 }, { f: 988, at: 0.07, d: 0.08, g: 0.3 }, { f: 1175, at: 0.14, d: 0.08, g: 0.3 }, { f: 1568, at: 0.21, d: 0.18, g: 0.28 }]],
    error: [[{ f: 400, to: 150, d: 0.3, g: 0.35, w: "sawtooth" }]],
    newChat: [[{ f: 600, to: 1400, d: 0.1, g: 0.28 }]],
    voiceStart: [[{ f: 300, to: 900, d: 0.18, g: 0.3 }]],
    voiceEnd: [[{ f: 900, to: 300, d: 0.18, g: 0.3 }]],
    tap: [[{ f: 1400, to: 1800, d: 0.04, g: 0.14 }]],
  },
  retro: {
    send: [[{ f: 880, d: 0.06, g: 0.2, w: "square" }, { f: 1320, at: 0.05, d: 0.06, g: 0.2, w: "square" }]],
    replyDone: [[{ f: 660, d: 0.07, g: 0.2, w: "square" }, { f: 880, at: 0.07, d: 0.07, g: 0.2, w: "square" }, { f: 1320, at: 0.14, d: 0.12, g: 0.2, w: "square" }]],
    mediaReady: [[{ f: 523, d: 0.07, g: 0.2, w: "square" }, { f: 659, at: 0.07, d: 0.07, g: 0.2, w: "square" }, { f: 784, at: 0.14, d: 0.07, g: 0.2, w: "square" }, { f: 1046, at: 0.21, d: 0.16, g: 0.2, w: "square" }]],
    error: [[{ f: 196, d: 0.12, g: 0.22, w: "square" }, { f: 147, at: 0.12, d: 0.2, g: 0.22, w: "square" }]],
    newChat: [[{ f: 1046, d: 0.06, g: 0.2, w: "square" }]],
    voiceStart: [[{ f: 440, d: 0.06, g: 0.2, w: "square" }, { f: 880, at: 0.06, d: 0.1, g: 0.2, w: "square" }]],
    voiceEnd: [[{ f: 880, d: 0.06, g: 0.2, w: "square" }, { f: 440, at: 0.06, d: 0.1, g: 0.2, w: "square" }]],
    tap: [[{ f: 2000, d: 0.02, g: 0.12, w: "square" }]],
  },
  glass: {
    send: [[{ f: 1760, d: 0.18, g: 0.18 }], 0.15],
    replyDone: [[{ f: 1568, d: 0.3, g: 0.2 }, { f: 2093, at: 0.06, d: 0.32, g: 0.14 }], 0.1],
    mediaReady: [[{ f: 1319, d: 0.25, g: 0.18 }, { f: 1760, at: 0.08, d: 0.25, g: 0.16 }, { f: 2637, at: 0.16, d: 0.3, g: 0.12 }], 0.12],
    error: [[{ f: 880, to: 622, d: 0.3, g: 0.22 }], 0.1],
    newChat: [[{ f: 2093, d: 0.2, g: 0.14 }], 0.12],
    voiceStart: [[{ f: 1319, d: 0.16, g: 0.18 }, { f: 1976, at: 0.08, d: 0.22, g: 0.15 }], 0.08],
    voiceEnd: [[{ f: 1976, d: 0.16, g: 0.18 }, { f: 1319, at: 0.08, d: 0.22, g: 0.15 }], 0.08],
    tap: [[{ f: 3000, d: 0.03, g: 0.08 }], 0.2],
  },
};

let last = 0;
/** Plays a UI sound if the user has sounds on for this event. */
export function playSound(ev: SoundEvent, force?: { pack?: SoundPack }) {
  const s = settings;
  if (!force && (!s.enabled || !s.events[ev] || s.volume <= 0)) return;
  if (typeof document !== "undefined" && document.hidden) return;
  const now = performance.now();
  if (!force && now - last < 60) return; // avoid stacking
  last = now;
  const [notes, noise] = PACKS[force?.pack ?? s.pack][ev];
  try {
    play(notes, force ? Math.max(0.25, s.volume) : s.volume, noise ?? 0);
  } catch {
    /* audio not available */
  }
}

/** Short demo of a pack (Settings → "Listen"). */
export function previewPack(pack: SoundPack) {
  audio();
  playSound("send", { pack });
  setTimeout(() => playSound("replyDone", { pack }), 420);
}
