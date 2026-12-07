import { useEffect, useState } from "react";
import { getSound, onSoundChange, playSound, previewPack, setSound, SOUND_EVENTS, SOUND_PACKS } from "./lib-sound";
import type { SoundEvent, SoundPack } from "./lib-sound";
import { useApp } from "./state";
import type { TKey } from "./lib-i18n";

const PACK_LABEL: Record<SoundPack, TKey> = { calm: "sndCalm", soft: "sndSoft", playful: "sndPlayful", retro: "sndRetro", glass: "sndGlass" };
const EVENT_LABEL: Record<SoundEvent, TKey> = {
  send: "sndEvSend",
  replyDone: "sndEvReply",
  mediaReady: "sndEvMedia",
  error: "sndEvError",
  newChat: "sndEvNew",
  voiceStart: "sndEvVoiceStart",
  voiceEnd: "sndEvVoiceEnd",
  tap: "sndEvTap",
};

/** Settings → Appearance → Sounds. */
export function SoundsSection() {
  const { t } = useApp();
  const [s, setS] = useState(getSound);
  useEffect(() => onSoundChange(() => setS(getSound())), []);
  return (
    <>
      <div className="settings-label" style={{ marginTop: 26 }}>{t("sndTitle")}</div>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-row-text">
            <div className="settings-row-label">{t("sndEnable")}</div>
            <div className="settings-row-hint">{t("sndHint")}</div>
          </div>
          <div className="settings-row-control">
            <button className={`switch${s.enabled ? " on" : ""}`} role="switch" aria-checked={s.enabled} aria-label={t("sndEnable")} onClick={() => setSound({ enabled: !s.enabled })} />
          </div>
        </div>
        {s.enabled && (
          <div className="settings-row">
            <div className="settings-row-text">
              <div className="settings-row-label">{t("sndVolume")}</div>
            </div>
            <div className="settings-row-control">
              <input
                className="snd-volume"
                type="range"
                min={0}
                max={100}
                step={5}
                value={Math.round(s.volume * 100)}
                onChange={(e) => setSound({ volume: Number(e.target.value) / 100 })}
                onPointerUp={() => previewPack(s.pack)}
                aria-label={t("sndVolume")}
              />
            </div>
          </div>
        )}
      </div>

      {s.enabled && (
        <>
          <div className="settings-label" style={{ marginTop: 18 }}>{t("sndPack")}</div>
          <div className="snd-packs">
            {SOUND_PACKS.map((p) => (
              <button
                key={p}
                className={`snd-pack${s.pack === p ? " on" : ""}`}
                onClick={() => {
                  setSound({ pack: p });
                  previewPack(p);
                }}
              >
                <span className="snd-wave" aria-hidden>
                  <i /><i /><i /><i />
                </span>
                {t(PACK_LABEL[p])}
              </button>
            ))}
          </div>

          <div className="settings-label" style={{ marginTop: 18 }}>{t("sndWhen")}</div>
          <div className="settings-card">
            {SOUND_EVENTS.map((ev) => (
              <div className="settings-row" key={ev}>
                <div className="settings-row-text">
                  <div className="settings-row-label">{t(EVENT_LABEL[ev])}</div>
                </div>
                <div className="settings-row-control snd-ev">
                  <button className="link-btn" onClick={() => playSound(ev, { pack: s.pack })}>{t("sndListen")}</button>
                  <button
                    className={`switch${s.events[ev] ? " on" : ""}`}
                    role="switch"
                    aria-checked={s.events[ev]}
                    aria-label={t(EVENT_LABEL[ev])}
                    onClick={() => setSound({ events: { [ev]: !s.events[ev] } as Record<SoundEvent, boolean> })}
                  />
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </>
  );
}
