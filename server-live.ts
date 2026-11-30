import type http from "http";
import { WebSocketServer, WebSocket } from "ws";
import { Modality } from "@google/genai";
import type { LiveServerMessage } from "@google/genai";
import { ai, LANGUAGE_NAMES, LIVE_MODEL, toUserError } from "./server-ai.ts";
import { userFromToken } from "./server-auth.ts";
import { getSettings } from "./server-settings.ts";
import { logUsage } from "./server-store.ts";

const MAX_SESSION_MS = 15 * 60_000;
const activeByUser = new Map<string, number>();

/** Real-time voice bridge: browser <-> server <-> Gemini Live. Auth via first "setup" message. */
export function attachLive(server: http.Server): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1_000_000 });

  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url || "", "http://localhost");
    if (url.pathname !== "/api/live") return; // leave other upgrades (Vite HMR) alone
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit("connection", ws, request));
  });

  wss.on("connection", (client: WebSocket) => {
    let session: Awaited<ReturnType<ReturnType<typeof ai>["live"]["connect"]>> | null = null;
    let userId: string | null = null;
    let closed = false;

    const send = (payload: object) => {
      if (!closed && client.readyState === WebSocket.OPEN) client.send(JSON.stringify(payload));
    };
    const shutdown = () => {
      if (closed) return;
      closed = true;
      try {
        session?.close();
      } catch {
        /* ignore */
      }
      if (userId) activeByUser.set(userId, Math.max(0, (activeByUser.get(userId) ?? 1) - 1));
      if (client.readyState === WebSocket.OPEN) client.close();
    };

    const setupTimer = setTimeout(() => {
      if (!session) {
        send({ type: "error", error: "Bağlantı vaxtı bitdi." });
        shutdown();
      }
    }, 10_000);
    const maxTimer = setTimeout(() => {
      send({ type: "error", error: "Səsli söhbətin vaxt limiti bitdi." });
      shutdown();
    }, MAX_SESSION_MS);

    client.on("message", async (raw) => {
      let msg: { type?: string; token?: string; language?: string; data?: string };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (msg.type === "setup" && !session && !userId) {
        const user = msg.token ? await userFromToken(msg.token) : null;
        if (!user) {
          send({ type: "error", error: "Daxil olmaq tələb olunur." });
          return shutdown();
        }
        if (!getSettings().engines.voice) {
          send({ type: "error", error: "Səsli rejim hazırda söndürülüb." });
          return shutdown();
        }
        if ((activeByUser.get(user.id) ?? 0) >= 1) {
          send({ type: "error", error: "Artıq aktiv səsli söhbətiniz var." });
          return shutdown();
        }
        userId = user.id;
        activeByUser.set(user.id, 1);

        const language = LANGUAGE_NAMES[msg.language ?? ""] ?? "Azerbaijani";
        try {
          session = await ai().live.connect({
            model: LIVE_MODEL,
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Zephyr" } } },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              systemInstruction: `You are Flex, a warm, intelligent and concise real-time voice assistant. Speak naturally in ${language} unless asked to switch.`,
            },
            callbacks: {
              onmessage: (m: LiveServerMessage) => {
                const c = m.serverContent;
                if (c?.inputTranscription?.text) send({ type: "inputTranscript", text: c.inputTranscription.text });
                if (c?.outputTranscription?.text) send({ type: "outputTranscript", text: c.outputTranscription.text });
                for (const part of c?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) send({ type: "audio", data: part.inlineData.data });
                }
                if (c?.interrupted) send({ type: "interrupted" });
                if (c?.turnComplete) send({ type: "turnComplete" });
              },
              onerror: (err: unknown) => send({ type: "error", error: toUserError(err).message }),
              onclose: () => shutdown(),
            },
          });
          clearTimeout(setupTimer);
          await logUsage(user.id, "voice");
          send({ type: "ready" });
        } catch (err) {
          send({ type: "error", error: toUserError(err).message });
          shutdown();
        }
        return;
      }

      if (msg.type === "audio" && session && typeof msg.data === "string" && msg.data.length < 200_000) {
        session.sendRealtimeInput({ audio: { data: msg.data, mimeType: "audio/pcm;rate=16000" } });
      }
    });

    client.on("close", () => {
      clearTimeout(setupTimer);
      clearTimeout(maxTimer);
      shutdown();
    });
  });
}
