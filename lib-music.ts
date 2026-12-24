// Song options ("Mahnı" mode) — ONE shared choice for the chat composer and Explore.
// Style + voice are remembered on the device; the lyrics box is for the next song only.
import { useSyncExternalStore } from "react";
import type { TKey } from "./lib-i18n";

export const MUSIC_STYLES = ["pop", "rock", "rap", "rnb", "folk", "ballad", "jazz", "dance", "kids", "lullaby"] as const;
export const MUSIC_VOICES = ["female", "male", "child", "elder"] as const;
export type MusicStyle = (typeof MUSIC_STYLES)[number];
export type MusicVoice = (typeof MUSIC_VOICES)[number];

export const STYLE_KEY: Record<MusicStyle, TKey> = {
  pop: "msPop",
  rock: "msRock",
  rap: "msRap",
  rnb: "msRnb",
  folk: "msFolk",
  ballad: "msBallad",
  jazz: "msJazz",
  dance: "msDance",
  kids: "msKids",
  lullaby: "msLullaby",
};
export const VOICE_KEY: Record<MusicVoice, TKey> = { female: "mvFemale", male: "mvMale", child: "mvChild", elder: "mvElder" };

export type MusicState = { style: MusicStyle; voice: MusicVoice; lyrics: string; instrumental: boolean; title: string };

const lsGet = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const lsSet = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* private mode */
  }
};
const st0 = lsGet("flex.musicStyle") as MusicStyle | null;
const vo0 = lsGet("flex.musicVoice") as MusicVoice | null;
let state: MusicState = {
  style: st0 && MUSIC_STYLES.includes(st0) ? st0 : "pop",
  voice: vo0 && MUSIC_VOICES.includes(vo0) ? vo0 : "female",
  lyrics: "",
  instrumental: false,
  title: "",
};
const subs = new Set<() => void>();
export const getMusic = () => state;
export function setMusic(p: Partial<MusicState>) {
  state = { ...state, ...p };
  if (p.style) lsSet("flex.musicStyle", p.style);
  if (p.voice) lsSet("flex.musicVoice", p.voice);
  subs.forEach((f) => f());
}
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};
export const useMusic = () => useSyncExternalStore(subscribe, getMusic, getMusic);

/** The options for one send: lyrics/title are used once, style/voice stay. */
export function takeMusic(): MusicState {
  const s = state;
  if (s.lyrics || s.title) setMusic({ lyrics: "", title: "" });
  return s;
}
