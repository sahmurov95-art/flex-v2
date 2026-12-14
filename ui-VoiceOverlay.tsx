import { fromEn } from "./lib-i18n";
import { useEffect, useRef, useState } from "react";
import type React from "react";
import { session } from "./lib-api";
import { canShareScreen, getVoiceName, setVoiceName, VoiceSession, VOICES } from "./lib-voice";
import { ElectricOrb } from "./ui-ElectricOrb";
import type { OrbHandle } from "./ui-ElectricOrb";
import type { VideoSource, VoiceState } from "./lib-voice";
import { useApp } from "./state";
import { playSound } from "./lib-sound";
import { IconImage, IconMic, IconMicOff, IconMonitor, IconRefresh, IconVideo, IconX } from "./ui-Icons";

export function VoiceOverlay({ onClose }: { onClose: () => void }) {
  const { t, lang } = useApp();
  const [state, setState] = useState<VoiceState>("connecting");
  const [error, setError] = useState("");
  const [line, setLine] = useState("");
  const [muted, setMuted] = useState(false);
  const orbRef = useRef<OrbHandle>(null);
  const [voice, setVoice] = useState(getVoiceName);
  useEffect(() => {
    const h = (e: Event) => setVoice((e as CustomEvent<string>).detail);
    window.addEventListener("flex:voice", h);
    return () => window.removeEventListener("flex:voice", h);
  }, []);
  const [voiceMenu, setVoiceMenu] = useState(false);
  const [still, setStill] = useState<string | null>(null);
  const shotInput = useRef<HTMLInputElement>(null);
  const sendShot = async (file: File | undefined) => {
    const s = sessionRef.current;
    if (!file || !s) return;
    if (video) {
      s.stopVideo();
      setVideo(null);
    }
    const r = await s.sendImage(file).catch(() => null);
    if (!r) return setError(t("error"));
    if (still) URL.revokeObjectURL(still);
    setStill(r.url);
    setAspect(r.aspect);
    setMarker(null);
  };
  const sessionRef = useRef<VoiceSession | null>(null);
  const lastWho = useRef<"user" | "flex" | null>(null);
  const previewRef = useRef<HTMLVideoElement>(null);
  const [video, setVideo] = useState<VideoSource | null>(null);
  const [facing, setFacing] = useState<"user" | "environment">("environment");
  const [aspect, setAspect] = useState(16 / 9);
  const [marker, setMarker] = useState<{ x: number; y: number; label: string; id: number } | null>(null);
  useEffect(() => {
    playSound("voiceStart");
    return () => playSound("voiceEnd");
  }, []);

  useEffect(() => {
    if (!marker) return;
    const tm = setTimeout(() => setMarker((m) => (m?.id === marker.id ? null : m)), 8000);
    return () => clearTimeout(tm);
  }, [marker]);

  const toggleVideo = async (source: VideoSource, nextFacing = facing) => {
    const s = sessionRef.current;
    if (!s) return;
    if (video === source && nextFacing === facing) {
      s.stopVideo();
      setVideo(null);
      return;
    }
    try {
      const stream = await s.startVideo(source, nextFacing);
      if (previewRef.current) {
        const v = previewRef.current;
        v.srcObject = stream;
        v.onloadedmetadata = () => v.videoWidth && setAspect(v.videoWidth / v.videoHeight);
      }
      setMarker(null);
      setVideo(source);
      setFacing(nextFacing);
      setError("");
    } catch {
      setError(source === "screen" ? t("voiceScreenDenied") : t("voiceCameraDenied"));
    }
  };

  useEffect(() => {
    const s = new VoiceSession({
      onState: setState,
      onError: (m) => setError(m),
      onTranscript: (who, text) => {
        setLine((prev) => (lastWho.current === who ? prev + text : text));
        lastWho.current = who;
      },
      onPoint: (x, y, label) => setMarker({ x, y, label, id: Date.now() }),
      onLevel: (level) => {
        orbRef.current?.setLevel(level);
      },
    });
    sessionRef.current = s;
    s.onVideoEnded = () => setVideo(null);
    s.start(session.token || "", lang);
    return () => s.stop();
  }, [lang, voice]); // a new voice needs a new session

  const status = error
    ? error
    : muted
      ? t("voiceMuted")
      : state === "connecting"
        ? t("voiceConnecting")
        : state === "speaking"
          ? t("voiceSpeaking")
          : t("voiceListening");

  return (
    <div className={`voice${video || still ? " with-video" : ""}`} role="dialog" aria-modal="true" aria-label={t("voice")}>
      <div className="voice-top">
        <button className="voice-pick" onClick={() => setVoiceMenu((v) => !v)}>
          <span className="vp-dot" /> {VOICES.find((v) => v.id === voice)?.name ?? voice} · {(() => { const v = VOICES.find((x) => x.id === voice); return v ? (lang === "az" ? v.az : fromEn(v.en, lang)) : ""; })()} ▾
        </button>
        {voiceMenu && (
          <div className="voice-menu">
            {VOICES.map((v) => (
              <button
                key={v.id}
                className={v.id === voice ? "on" : ""}
                onClick={() => {
                  setVoiceMenu(false);
                  if (v.id === voice) return;
                  setVoiceName(v.id);
                  setState("connecting");
                  setLine("");
                  setVoice(v.id);
                }}
              >
                <b>{v.name}</b>
                <span>
                  {v.gender === "f" ? "♀" : "♂"} {lang === "az" ? v.az : fromEn(v.en, lang)}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="voice-stage">
        <div className={`voice-frame${video || still ? " on" : ""}`} style={{ aspectRatio: String(aspect), ["--ar" as string]: aspect } as React.CSSProperties}>
          <video
            ref={previewRef}
            className={`voice-preview${video === "camera" && facing === "user" ? " mirror" : ""}`}
            muted
            playsInline
            autoPlay
            style={video ? undefined : { display: "none" }}
          />
          {!video && still && <img className="voice-preview" src={still} alt="" />}
          {!video && still && (
            <button className="voice-still-x" aria-label="×" onClick={() => (URL.revokeObjectURL(still), setStill(null), setMarker(null))}>
              <IconX size={16} />
            </button>
          )}
          {(video || still) && marker && (
            <div
              key={marker.id}
              className="voice-marker"
              // Frames are sent un-mirrored; the selfie preview is mirrored, so mirror the marker too.
              style={{ left: `${(video === "camera" && facing === "user" ? 1000 - marker.x : marker.x) / 10}%`, top: `${marker.y / 10}%` }}
            >
              <span className="ring" />
              {marker.label && <span className="tag">{marker.label}</span>}
            </div>
          )}
        </div>
        <div className={`orb-wrap${video || still ? " small" : ""}`}>
          <ElectricOrb ref={orbRef} size={video || still ? 56 : 190} speaking={state === "speaking"} idle={state === "connecting"} />
        </div>
        <div className="voice-status">{status}</div>
      </div>
      <div className="voice-transcript">{line}</div>
      <div className="voice-controls">
        <button
          className={`big${muted ? " muted-on" : ""}`}
          aria-label={t("microphone")}
          onClick={() => {
            const m = !muted;
            setMuted(m);
            sessionRef.current?.setMuted(m);
          }}
        >
          {muted ? <IconMicOff size={24} /> : <IconMic size={24} />}
        </button>
        <button
          className={`big${video === "camera" ? " muted-on" : ""}`}
          aria-label={t("voiceCamera")}
          title={t("voiceCamera")}
          disabled={state === "connecting"}
          onClick={() => toggleVideo("camera")}
        >
          <IconVideo size={24} />
        </button>
        {video === "camera" && (
          <button className="big" aria-label={t("voiceFlip")} title={t("voiceFlip")} onClick={() => toggleVideo("camera", facing === "user" ? "environment" : "user")}>
            <IconRefresh size={22} />
          </button>
        )}
        {/* Phones can't share their screen from a browser: send a screenshot instead (Flex points at it). */}
        <button
          className="big"
          aria-label={t("voiceShot")}
          title={t("voiceShot")}
          disabled={state === "connecting"}
          onClick={() => shotInput.current?.click()}
        >
          <IconImage size={24} />
        </button>
        <input ref={shotInput} type="file" accept="image/*" hidden onChange={(e) => (sendShot(e.target.files?.[0]), (e.target.value = ""))} />
        {canShareScreen() && (
          <button
            className={`big${video === "screen" ? " muted-on" : ""}`}
            aria-label={t("voiceScreen")}
            title={t("voiceScreen")}
            disabled={state === "connecting"}
            onClick={() => toggleVideo("screen")}
          >
            <IconMonitor size={24} />
          </button>
        )}
        <button className="big end" aria-label={t("endCall")} onClick={onClose}>
          <IconX size={26} />
        </button>
      </div>
    </div>
  );
}
