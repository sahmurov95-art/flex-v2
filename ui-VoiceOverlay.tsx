import { useEffect, useRef, useState } from "react";
import { session } from "./lib-api";
import { canShareScreen, VoiceSession } from "./lib-voice";
import type { VideoSource, VoiceState } from "./lib-voice";
import { useApp } from "./state";
import { IconMic, IconMicOff, IconMonitor, IconRefresh, IconVideo, IconX } from "./ui-Icons";

export function VoiceOverlay({ onClose }: { onClose: () => void }) {
  const { t, lang } = useApp();
  const [state, setState] = useState<VoiceState>("connecting");
  const [error, setError] = useState("");
  const [line, setLine] = useState("");
  const [muted, setMuted] = useState(false);
  const orbRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<VoiceSession | null>(null);
  const lastWho = useRef<"user" | "flex" | null>(null);
  const previewRef = useRef<HTMLVideoElement>(null);
  const [video, setVideo] = useState<VideoSource | null>(null);
  const [facing, setFacing] = useState<"user" | "environment">("environment");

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
      if (previewRef.current) previewRef.current.srcObject = stream;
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
      onLevel: (level) => {
        if (orbRef.current) orbRef.current.style.transform = `scale(${1 + Math.min(level, 0.6) * 0.35})`;
      },
    });
    sessionRef.current = s;
    s.onVideoEnded = () => setVideo(null);
    s.start(session.token || "", lang);
    return () => s.stop();
  }, [lang]);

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
    <div className={`voice${video ? " with-video" : ""}`} role="dialog" aria-modal="true" aria-label={t("voice")}>
      <div />
      <div className="voice-stage">
        <video
          ref={previewRef}
          className={`voice-preview${video ? " on" : ""}${video === "camera" && facing === "user" ? " mirror" : ""}`}
          muted
          playsInline
          autoPlay
        />
        <div ref={orbRef} className={`orb${state === "connecting" ? " idle" : ""}${video ? " small" : ""}`} />
        <div className="voice-status">{status}</div>
      </div>
      <div className="voice-transcript">{line}</div>
      <div className="voice-controls">
        <button
          className={`big${muted ? " muted-on" : ""}`}
          aria-label="Mikrofon"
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
        <button className="big end" aria-label="Bitir" onClick={onClose}>
          <IconX size={26} />
        </button>
      </div>
    </div>
  );
}
