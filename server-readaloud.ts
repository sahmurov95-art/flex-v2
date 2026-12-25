/**
 * Natural "read aloud" for the app (owner 2026-12-22 'robot kimi oxuyur'): Gemini TTS instead of the phone's
 * built-in voice. Paid plans + admins only (it costs money); free users keep the device voice.
 *   POST /api/tts {text ≤1000, lang, voice: female|male} → audio/mpeg
 * The client sends a long answer in ~900-char parts and plays them back to back.
 * Cost is logged as kind "voice" with the user id, so it counts toward the per-user AI budget (loss guard).
 */
import express from "express";
import type { Router } from "express";
import { requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { isAdminEmail } from "./server-config.ts";
import { planOf, usageBudget } from "./server-billing.ts";
import { ah, HttpError, rateLimit } from "./server-http.ts";
import { recordAiUsage } from "./server-costs.ts";
import { isTtsVoice, synthesize, TTS_MAX_CHARS } from "./server-tts.ts";
import { errorText } from "./server-ai.ts";
import { recordError } from "./server-system.ts";

export function readAloudRouter(): Router {
  const r = express.Router();
  r.use(requireUser);
  const limiter = rateLimit({ windowMs: 60_000, max: 40, key: (req) => `tts:${(req as AuthedRequest).user?.id}` });
  r.post(
    "/",
    limiter,
    express.json({ limit: "16kb" }),
    ah(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const admin = isAdminEmail(user.email);
      if (!admin) {
        if ((await planOf(user)).id === "free") throw new HttpError(403, "Təbii səs ödənişli planlardadır.", "PAID_ONLY");
        if ((await usageBudget(user)).state !== "ok") throw new HttpError(429, "Təbii səs bu ay üçün limitə çatıb.", "USAGE_CAP"); // also session/week caps
      }
      const text = String(req.body?.text ?? "").trim().slice(0, TTS_MAX_CHARS);
      const lang = String(req.body?.lang ?? "az").toLowerCase().slice(0, 2);
      const voice = isTtsVoice(req.body?.voice) ? req.body.voice : "female";
      if (!text || !/^[a-z]{2}$/.test(lang)) throw new HttpError(400, "Mətn boşdur.");
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 20_000);
      try {
        const { mp3, seconds } = await synthesize(text, lang, voice, abort.signal);
        recordAiUsage({ kind: "voice", model: "gemini-tts", units: seconds / 60, userId: user.id });
        res.status(200).set({ "Content-Type": "audio/mpeg", "Content-Length": String(mp3.length), "Cache-Control": "no-store" }).end(mp3);
      } catch (err) {
        recordError("səsli-oxu", err);
        // admins see the provider's reason (diagnosis from the phone); users just get the phone voice
        throw new HttpError(502, admin ? `TTS: ${errorText(err).replace(/AIza[\w-]{20,}/g, "***").slice(0, 700)}` : "Səs hazırlanmadı.");
      } finally {
        clearTimeout(timer);
      }
    })
  );
  return r;
}
