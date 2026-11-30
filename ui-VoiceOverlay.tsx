import { useEffect, useRef, useState } from "react";
import { session } from "./lib-api";
import { VoiceSession } from "./lib-voice";
import type { VoiceState } from "./lib-voice";
import { useApp } from "./state";
import { IconMic, IconMicOff, IconX } from "./ui-Icons";

export function VoiceOverlay({ onClose }: { onClose: () => void }) {
  const { t, lang } = useApp();
  const [state, setState] = useState<VoiceState>("connecting");
  const [error, setError] = useState("");
  const [line, setLine] = useState("");
  const [muted, setMuted] = useState(false);
  const orbRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<VoiceSession | null>(null);
  const lastWho = useRef<"user" | "flex" | null>(null);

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
    <div className="voice" role="dialog" aria-modal="true" aria-label={t("voice")}>
      <div />
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
        <div ref={orbRef} className={`orb${state === "connecting" ? " idle" : ""}`} />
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
        <button className="big end" aria-label="Bitir" onClick={onClose}>
          <IconX size={26} />
        </button>
      </div>
    </div>
  );
}
