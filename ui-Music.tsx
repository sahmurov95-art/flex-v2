// "Mahnı" mode UI (owner 2026-12-25): the options panel (style, voice, lyrics — Flex can write them) used by the chat
// composer and Explore, and the song card in the chat. No looping decoration (speed rule): the card only moves while
// the song plays (progress bar).
import { useEffect, useRef, useState } from "react";
import type { Message } from "./lib-api";
import { api } from "./lib-api";
import { mediaAudio } from "./lib-sound";
import { MUSIC_STYLES, MUSIC_VOICES, setMusic, STYLE_KEY, useMusic, VOICE_KEY } from "./lib-music";
import type { MusicStyle, MusicVoice } from "./lib-music";
import { useApp } from "./state";
import { IconDownload, IconMusic, IconRefresh, IconSparkle } from "./ui-Icons";

/** Style / voice / lyrics. `topic` = what the user typed (used when Flex writes the lyrics). */
export function MusicPanel({ topic, inComposer }: { topic: string; inComposer?: boolean }) {
  const { t, lang, toast, config } = useApp();
  const m = useMusic();
  const [writing, setWriting] = useState(false);
  const write = async () => {
    if (writing) return;
    setWriting(true);
    try {
      const r = await api<{ title: string; lyrics: string }>("/music/lyrics", { body: { topic: topic.trim(), style: m.style, voice: m.voice, lang } });
      setMusic({ lyrics: r.lyrics, title: r.title });
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setWriting(false);
    }
  };
  const cost = config?.pricing?.musicCreditCost;
  return (
    <div className={`mu-panel no-sheet-drag${inComposer ? " in-composer" : ""}`}>
      <div className="mu-label">{t("musicStyle")}</div>
      <div className="mu-chips mu-scroll">
        {MUSIC_STYLES.map((s) => (
          <button key={s} type="button" className={`chip mu-chip${m.style === s ? " on" : ""}`} onClick={() => setMusic({ style: s as MusicStyle })}>
            {t(STYLE_KEY[s])}
          </button>
        ))}
      </div>
      <div className="mu-label">{t("musicVoice")}</div>
      <div className="mu-chips">
        {MUSIC_VOICES.map((v) => (
          <button
            key={v}
            type="button"
            className={`chip mu-chip${!m.instrumental && m.voice === v ? " on" : ""}`}
            onClick={() => setMusic({ voice: v as MusicVoice, instrumental: false })}
          >
            {t(VOICE_KEY[v])}
          </button>
        ))}
        <button type="button" className={`chip mu-chip${m.instrumental ? " on" : ""}`} onClick={() => setMusic({ instrumental: !m.instrumental })}>
          {t("mvInstrumental")}
        </button>
      </div>
      {!m.instrumental && (
        <>
          <div className="mu-label mu-row">
            <span>{t("musicLyrics")}</span>
            <button type="button" className="chip mu-write" onClick={write} disabled={writing}>
              {writing ? <span className="spinner xs" /> : <IconSparkle size={14} />} {m.lyrics ? t("musicRewrite") : t("musicWrite")}
            </button>
          </div>
          <textarea
            className="mu-lyrics"
            rows={m.lyrics ? 6 : 2}
            value={m.lyrics}
            placeholder={t("musicLyricsPh")}
            onChange={(e) => setMusic({ lyrics: e.target.value.slice(0, 3000) })}
          />
        </>
      )}
      {cost ? <div className="mu-cost">{t("musicCost", { n: cost })}</div> : null}
    </div>
  );
}

const LY_TAG: Record<string, string> = { verse: "lyVerse", chorus: "lyChorus", bridge: "lyBridge", intro: "lyIntro", outro: "lyOutro", hook: "lyChorus", "pre chorus": "lyPre", "pre-chorus": "lyPre" };
let playing: HTMLAudioElement | null = null;
const clock = (s: number) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "0:00");

/** Finished song in the chat: play/pause, seek, time, download, lyrics, "sing again". */
export function MusicCard({ m, onDownload }: { m: Message; onDownload: () => void }) {
  const { t } = useApp();
  const ref = useRef<HTMLAudioElement>(null);
  const [on, setOn] = useState(false);
  const [pos, setPos] = useState(0);
  const [len, setLen] = useState(0);
  const [showLy, setShowLy] = useState(false);
  const meta = m.meta ?? {};
  const style = meta.style as MusicStyle | undefined;
  const voice = meta.voice as MusicVoice | undefined;
  const lyrics = typeof meta.lyrics === "string" ? meta.lyrics : "";
  useEffect(() => () => {
    if (playing === ref.current) {
      playing?.pause();
      playing = null;
      mediaAudio(false);
    }
  }, []);
  const toggle = () => {
    const a = ref.current;
    if (!a) return;
    if (!a.paused) return a.pause();
    if (playing && playing !== a) playing.pause();
    playing = a;
    mediaAudio(true); // plays with the silent switch on, like other music apps
    void a.play().catch(() => setOn(false));
  };
  const sub = [style && t(STYLE_KEY[style]), meta.instrumental ? t("mvInstrumental") : voice && t(VOICE_KEY[voice])].filter(Boolean).join(" · ");
  return (
    <div className="music-card">
      <audio
        ref={ref}
        src={m.media_url ?? undefined}
        preload="metadata"
        onPlay={() => setOn(true)}
        onPause={() => {
          setOn(false);
          if (playing === ref.current) mediaAudio(false);
        }}
        onEnded={() => setPos(0)}
        onTimeUpdate={(e) => setPos(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setLen(e.currentTarget.duration)}
      />
      <div className="mu-head">
        <div className="mu-art" aria-hidden="true">
          <IconMusic size={26} />
        </div>
        <div className="mu-titles">
          <div className="mu-title">{String(meta.title || "") || t("songUntitled")}</div>
          {sub && <div className="mu-sub">{sub}</div>}
        </div>
        <button type="button" className={`mu-play${on ? " on" : ""}`} onClick={toggle} aria-label={on ? t("pause") : t("play")}>
          {on ? (
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1.2" fill="currentColor" /><rect x="14" y="5" width="4" height="14" rx="1.2" fill="currentColor" /></svg>
          ) : (
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" fill="currentColor" /></svg>
          )}
        </button>
      </div>
      <input
        className="mu-seek"
        type="range"
        min={0}
        max={len || 1}
        step={0.1}
        value={Math.min(pos, len || 1)}
        style={{ ["--p" as string]: `${len ? (pos / len) * 100 : 0}%` }}
        onChange={(e) => {
          const a = ref.current;
          if (a) a.currentTime = Number(e.target.value);
          setPos(Number(e.target.value));
        }}
        aria-label={t("musicSeek")}
      />
      <div className="mu-times">
        <span>{clock(pos)}</span>
        <span>{clock(len)}</span>
      </div>
      <div className="media-under">
        <button type="button" className="chip dl-chip" onClick={onDownload}>
          <IconDownload size={15} /> {t("download")}
        </button>
        {lyrics && (
          <button type="button" className={`chip${showLy ? " on" : ""}`} onClick={() => setShowLy((x) => !x)}>
            {showLy ? t("musicHideLyrics") : t("musicLyrics")}
          </button>
        )}
        {!m.id.startsWith("local-") && (
          <button type="button" className="chip vx-btn" onClick={() => window.dispatchEvent(new CustomEvent("flex:remake", { detail: m.id }))}>
            <IconRefresh size={14} /> {t("musicAgain")}
          </button>
        )}
      </div>
      {showLy && lyrics && (
        <div className="mu-ly">
          {lyrics.split("\n").map((line, i) => {
            const tag = /^\s*\[([^\]]+)\]\s*$/.exec(line)?.[1]?.toLowerCase();
            if (tag) return <div key={i} className="mu-ly-tag">{LY_TAG[tag] ? t(LY_TAG[tag] as never) : tag}</div>;
            return line.trim() ? <div key={i}>{line}</div> : <div key={i} className="mu-ly-gap" />;
          })}
        </div>
      )}
    </div>
  );
}
