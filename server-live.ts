import type http from "http";
import { WebSocketServer, WebSocket } from "ws";
import { Modality } from "@google/genai";
import type { LiveServerMessage } from "@google/genai";
import { ai, errorText, LANGUAGE_NAMES, LIVE_MODELS, logLiveModels, toUserError } from "./server-ai.ts";
import { userFromToken } from "./server-auth.ts";
import { getSettings } from "./server-settings.ts";
import { logUsage } from "./server-store.ts";
import { recordAiUsage } from "./server-costs.ts";
import { liveStatus, recordError } from "./server-system.ts";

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
    let startedAt = 0;

    const send = (payload: object) => {
      if (!closed && client.readyState === WebSocket.OPEN) client.send(JSON.stringify(payload));
    };
    const shutdown = () => {
      if (closed) return;
      closed = true;
      if (startedAt) recordAiUsage({ kind: "voice", model: liveStatus.model ?? "", units: Math.max(0.1, (Date.now() - startedAt) / 60_000), userId });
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
    }, 30_000);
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
        const systemInstruction = `You are Flex, a warm, intelligent and concise real-time voice assistant. Speak naturally in ${language} unless asked to switch.`;
        // Try each model on the default API version, then v1alpha, until one connects.
        const attempts = LIVE_MODELS.flatMap((model) => [
          { model, apiVersion: undefined as string | undefined },
          { model, apiVersion: "v1alpha" },
        ]);
        let lastErr: unknown = null;
        for (const attempt of attempts) {
          if (closed) return;
          let live = true; // callbacks from a failed attempt must not affect the client
          try {
            const s = await ai(attempt.apiVersion).live.connect({
              model: attempt.model,
              config: {
                responseModalities: [Modality.AUDIO],
                speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Zephyr" } } },
                inputAudioTranscription: {},
                outputAudioTranscription: {},
                systemInstruction,
              },
              callbacks: {
                onmessage: (m: LiveServerMessage) => {
                  if (!live) return;
                  const c = m.serverContent;
                  if (c?.inputTranscription?.text) send({ type: "inputTranscript", text: c.inputTranscription.text });
                  if (c?.outputTranscription?.text) send({ type: "outputTranscript", text: c.outputTranscription.text });
                  for (const part of c?.modelTurn?.parts ?? []) {
                    if (part.inlineData?.data) send({ type: "audio", data: part.inlineData.data });
                  }
                  if (c?.interrupted) send({ type: "interrupted" });
                  if (c?.turnComplete) send({ type: "turnComplete" });
                },
                onerror: (err: unknown) => {
                  if (live && session) {
                    console.error("[live]", errorText(err));
                    send({ type: "error", error: toUserError(err).message });
                  }
                },
                onclose: () => {
                  if (live && session) shutdown();
                },
              },
            });
            session = s;
            liveStatus.model = attempt.model + (attempt.apiVersion ? ` (${attempt.apiVersion})` : "");
            liveStatus.at = new Date().toISOString();
            liveStatus.lastError = null;
            console.log(`[live] qoşuldu: ${attempt.model}${attempt.apiVersion ? ` (${attempt.apiVersion})` : ""}`);
            break;
          } catch (err) {
            live = false;
            lastErr = err;
            console.error(`[live] ${attempt.model}${attempt.apiVersion ? ` (${attempt.apiVersion})` : ""}: ${errorText(err)}`);
          }
        }

        if (!session) {
          logLiveModels();
          send({ type: "error", error: "Səsli rejim hazırda əlçatan deyil. Bir az sonra yenidən cəhd edin." });
          console.error("[live] heç bir model qoşulmadı:", errorText(lastErr));
          liveStatus.lastError = errorText(lastErr);
          recordError("səs", lastErr);
          return shutdown();
        }
        clearTimeout(setupTimer);
        await logUsage(user.id, "voice");
        startedAt = Date.now();
        send({ type: "ready" });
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
