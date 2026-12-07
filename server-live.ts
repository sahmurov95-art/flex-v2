import type http from "http";
import { WebSocketServer, WebSocket } from "ws";
import { Modality, Type } from "@google/genai";
import type { LiveServerMessage } from "@google/genai";
import { ai, errorText, IDENTITY_RULES, LANGUAGE_NAMES, LIVE_MODELS, logLiveModels, toUserError } from "./server-ai.ts";
import { userFromToken } from "./server-auth.ts";
import { getSettings } from "./server-settings.ts";
import { logUsage } from "./server-store.ts";
import { recordAiUsage } from "./server-costs.ts";
import { readVoiceToken, voicePrompt } from "./server-v1.ts";
import { voiceMinutesLeft } from "./server-billing.ts";
import { liveStatus, recordError } from "./server-system.ts";

/** Gemini's prebuilt voices offered in the app (Settings / voice screen). */
export const LIVE_VOICES = ["Zephyr", "Kore", "Aoede", "Leda", "Puck", "Charon", "Fenrir", "Orus"];

const MAX_SESSION_MS = 15 * 60_000;

/** Lets Flex point at something on the camera/screen frame; the app draws a marker on its preview. */
const POINT_TOOL = {
  functionDeclarations: [
    {
      name: "point_at",
      description:
        "Show the user exactly where something is on the latest camera or screen frame by drawing a marker there " +
        "(e.g. which button to tap, which object you mean). Coordinates are on the frame: x from 0 (left) to 1000 (right), " +
        "y from 0 (top) to 1000 (bottom). Always also say it out loud.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          x: { type: Type.NUMBER, description: "Horizontal position 0–1000 (left → right)" },
          y: { type: Type.NUMBER, description: "Vertical position 0–1000 (top → bottom)" },
          label: { type: Type.STRING, description: "Very short label shown next to the marker, in the user's language" },
        },
        required: ["x", "y"],
      },
    },
  ],
};
const activeByUser = new Map<string, number>();
const activeByKey = new Map<string, number>();
const MAX_PER_KEY = Number(process.env.V1_VOICE_MAX_PARALLEL) || 20;
const MAX_API_SESSION_MS = 10 * 60_000;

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
    let apiKeyId: string | null = null; // partner-site call (e.g. Vi on viviinn.com)
    let apiTimer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    let startedAt = 0;
    let lastFrameAt = 0;

    const send = (payload: object) => {
      if (!closed && client.readyState === WebSocket.OPEN) client.send(JSON.stringify(payload));
    };
    const shutdown = () => {
      if (closed) return;
      closed = true;
      clearTimeout(apiTimer);
      if (startedAt) recordAiUsage({ kind: apiKeyId ? "api_voice" : "voice", model: liveStatus.model ?? "", units: Math.max(0.1, (Date.now() - startedAt) / 60_000), userId });
      try {
        session?.close();
      } catch {
        /* ignore */
      }
      if (userId) activeByUser.set(userId, Math.max(0, (activeByUser.get(userId) ?? 1) - 1));
      if (apiKeyId) activeByKey.set(apiKeyId, Math.max(0, (activeByKey.get(apiKeyId) ?? 1) - 1));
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

    /** Opens a Gemini Live session (tries every model × API version). Null = failed (client already told). */
    const connectLive = async (systemInstruction: string, withVision = false, voiceName = "Zephyr"): Promise<typeof session> => {
        // Try each model on the default API version, then v1alpha, until one connects.
        const attempts = LIVE_MODELS.flatMap((model) => [
          { model, apiVersion: undefined as string | undefined },
          { model, apiVersion: "v1alpha" },
        ]);
        let lastErr: unknown = null;
        for (const attempt of attempts) {
          if (closed) return null;
          let live = true; // callbacks from a failed attempt must not affect the client
          try {
            const s = await ai(attempt.apiVersion).live.connect({
              model: attempt.model,
              config: {
                responseModalities: [Modality.AUDIO],
                speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
                inputAudioTranscription: {},
                outputAudioTranscription: {},
                // Camera/screen frames fill the context fast (audio+video sessions are otherwise cut at ~2 min).
                contextWindowCompression: { slidingWindow: {} },
                ...(withVision ? { tools: [POINT_TOOL] } : {}),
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
                  const calls = m.toolCall?.functionCalls ?? [];
                  if (calls.length) {
                    for (const fc of calls) {
                      const a = (fc.args ?? {}) as { x?: unknown; y?: unknown; label?: unknown };
                      const x = Number(a.x);
                      const y = Number(a.y);
                      if (fc.name === "point_at" && Number.isFinite(x) && Number.isFinite(y)) {
                        send({ type: "point", x: Math.max(0, Math.min(1000, x)), y: Math.max(0, Math.min(1000, y)), label: String(a.label ?? "").slice(0, 60) });
                      }
                    }
                    try {
                      session?.sendToolResponse({
                        functionResponses: calls.map((fc) => ({ id: fc.id, name: fc.name, response: { result: "marker shown" } })),
                      });
                    } catch {
                      /* session closing */
                    }
                  }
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
          shutdown();
          return null;
        }
        return session;
    };

    client.on("message", async (raw) => {
      let msg: { type?: string; token?: string; voiceToken?: string; language?: string; data?: string };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (msg.type === "setup" && !session && !userId && !apiKeyId && msg.voiceToken) {
        const ticket = readVoiceToken(msg.voiceToken);
        if (!ticket) {
          send({ type: "error", error: "Bağlantı icazəsi etibarsızdır və ya vaxtı keçib." });
          return shutdown();
        }
        if (!getSettings().engines.voice || (activeByKey.get(ticket.keyId) ?? 0) >= MAX_PER_KEY) {
          send({ type: "error", error: "Səsli köməkçi hazırda məşğuldur. Bir az sonra yenidən cəhd edin." });
          return shutdown();
        }
        apiKeyId = ticket.keyId;
        activeByKey.set(apiKeyId, (activeByKey.get(apiKeyId) ?? 0) + 1);
        clearTimeout(maxTimer);
        apiTimer = setTimeout(() => {
          send({ type: "error", error: "Zəngin vaxt limiti bitdi." });
          shutdown();
        }, MAX_API_SESSION_MS);
        session = await connectLive(await voicePrompt(apiKeyId, ticket.language || msg.language || ""));
        if (!session) return;
        clearTimeout(setupTimer);
        startedAt = Date.now();
        send({ type: "ready" });
        return;
      }

      if (msg.type === "setup" && !session && !userId && !apiKeyId) {
        const user = msg.token ? await userFromToken(msg.token) : null;
        if (!user) {
          send({ type: "error", error: "Daxil olmaq tələb olunur." });
          return shutdown();
        }
        if (!getSettings().engines.voice) {
          send({ type: "error", error: "Səsli rejim hazırda söndürülüb." });
          return shutdown();
        }
        if ((await voiceMinutesLeft(user)) <= 0) {
          send({ type: "error", error: "Bu ayın səsli söhbət limiti doldu. Planı yüksəldin: Ayarlar → Abunəlik." });
          return shutdown();
        }
        if ((activeByUser.get(user.id) ?? 0) >= 1) {
          send({ type: "error", error: "Artıq aktiv səsli söhbətiniz var." });
          return shutdown();
        }
        userId = user.id;
        activeByUser.set(user.id, 1);

        const language = LANGUAGE_NAMES[msg.language ?? ""] ?? "Azerbaijani";
        const systemInstruction =
          `You are Flex, a warm, intelligent and concise real-time voice assistant. Speak naturally in ${language} unless asked to switch.\n` +
          `The user can turn on their camera or share their screen; you then receive live image frames. When frames arrive, ` +
          `look at them carefully and answer about what you actually see (objects, text, code, errors, places). Never claim to see ` +
          `something when no frames have arrived; if asked, tell them to tap the camera or screen button. ` +
          `When the user asks where to tap/click, which thing you mean, or to mark/show something, call point_at with its ` +
          `position on the latest frame and explain it in words too (e.g. "the blue button at the top right"). ` +
          `Guide step by step: one action at a time, then wait for the next frame to confirm.\n${IDENTITY_RULES}`;
        const voice = LIVE_VOICES.includes(msg.voice) ? msg.voice : "Zephyr";
        session = await connectLive(systemInstruction, true, voice);
        if (!session) return;
        clearTimeout(setupTimer);
        await logUsage(user.id, "voice");
        startedAt = Date.now();
        send({ type: "ready" });
        return;
      }

      if (msg.type === "audio" && session && typeof msg.data === "string" && msg.data.length < 200_000) {
        session.sendRealtimeInput({ audio: { data: msg.data, mimeType: "audio/pcm;rate=16000" } });
      }
      // Camera / screen-share frame (JPEG). Max ~2 frames per second; Flex users only (not partner voice).
      if (msg.type === "video" && session && userId && typeof msg.data === "string" && msg.data.length < 700_000) {
        const now = Date.now();
        if (now - lastFrameAt < 450) return;
        lastFrameAt = now;
        session.sendRealtimeInput({ video: { data: msg.data, mimeType: "image/jpeg" } });
      }
      // A short typed line from the app (e.g. "I sent you a screenshot").
      if (msg.type === "text" && session && userId && typeof msg.text === "string" && msg.text.length <= 500) {
        session.sendClientContent({ turns: [{ role: "user", parts: [{ text: msg.text }] }], turnComplete: true });
      }
    });

    client.on("close", () => {
      clearTimeout(setupTimer);
      clearTimeout(maxTimer);
      shutdown();
    });
  });
}
