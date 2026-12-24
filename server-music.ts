/**
 * Songs — "Mahnı" mode (owner 2026-12-25 'sözləri yazsın, kişi/qadın/uşaq/qoca, rok/rep… oxusun').
 *
 * Flex writes original lyrics (Gemini Flash, in the user's language) unless the user brings their own, then
 * MiniMax Music on fal sings them in the chosen style and voice. Paid plans only; Creem moderation + credits exactly
 * like images/videos (spendGeneration, refunded on failure). Jobs are stored in music_jobs with fal's queue URLs,
 * so a deploy in the middle does not lose a paid song (recoverMusicJobs finishes it).
 */
import crypto from "crypto";
import express from "express";
import type { Router } from "express";
import { ai, CHAT_MODELS, isRetryable, LANGUAGE_NAMES, modelAttempts } from "./server-ai.ts";
import { requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { config, isAdminEmail } from "./server-config.ts";
import { assertDailyMessages, planOf } from "./server-billing.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError, rateLimit, UUID_RE } from "./server-http.ts";
import { getSettings } from "./server-settings.ts";
import { spendGeneration } from "./server-creem.ts";
import { addMessage, chargeCredits, ensureConversation, refundCredits, saveMedia } from "./server-store.ts";
import { recordError } from "./server-system.ts";
import { recordAiUsage } from "./server-costs.ts";

export const MUSIC_STYLES = ["pop", "rock", "rap", "rnb", "folk", "ballad", "jazz", "dance", "kids", "lullaby"] as const;
export const MUSIC_VOICES = ["female", "male", "child", "elder"] as const;
type Style = (typeof MUSIC_STYLES)[number];
type Voice = (typeof MUSIC_VOICES)[number];

/** Style text for the music model (English works best). Never names real artists. */
const STYLE_TEXT: Record<Style, string> = {
  pop: "modern catchy pop song, polished production, memorable chorus",
  rock: "energetic rock song, driving electric guitars, live drums, powerful chorus",
  rap: "hip-hop rap track, punchy beat, deep bass, rhythmic confident rap flow, melodic hook",
  rnb: "smooth R&B, soulful groove, warm keys, silky vocals",
  folk: "Azerbaijani folk song, tar and kamancha, balaban, traditional rhythm with a modern touch, expressive ornamented singing",
  ballad: "emotional lyrical ballad, piano and strings, slow tempo, heartfelt",
  jazz: "smooth jazz song, upright bass, brushed drums, saxophone, relaxed swing",
  dance: "upbeat electronic dance track, four-on-the-floor beat, synths, festival energy",
  kids: "cheerful children's song, simple melody, bright playful instruments, easy to sing along",
  lullaby: "gentle lullaby, soft music box and acoustic guitar, calm and soothing, very slow",
};
const VOICE_TEXT: Record<Voice, string> = {
  female: "female lead vocal",
  male: "male lead vocal",
  child: "child singer, bright young kid's voice",
  elder: "elderly singer, warm deep aged voice full of life experience",
};

const MAX_LYRICS = 3000;

// ---------------------------------------------------------------------------
// Lyrics (Gemini Flash)
// ---------------------------------------------------------------------------

async function writeLyrics(userId: string, topic: string, style: Style, voice: Voice, lang: string): Promise<{ title: string; lyrics: string }> {
  const langName = (LANGUAGE_NAMES as Record<string, string>)[lang] ?? lang;
  const prompt =
    `Write ORIGINAL song lyrics in ${langName}.\n` +
    `What the song is about: ${topic || "(free choice — something warm and uplifting)"}\n` +
    `Style: ${STYLE_TEXT[style]}. Sung by: ${VOICE_TEXT[voice]}.\n` +
    `Structure with these tags on their own lines: [verse], [chorus], [verse], [chorus], [bridge], [chorus] (an [intro]/[outro] line is allowed). ` +
    (style === "rap" ? "Verses are rap bars with strong rhymes; the chorus is a sung hook. " : "Lines that rhyme and are easy to sing. ") +
    `Total 14–28 lines of lyrics. Never copy or quote an existing song, never name real singers or brands. ` +
    `Answer ONLY as JSON: {"title": "<short song title>", "lyrics": "<lyrics with the tags, lines separated by \\n>"}`;
  for (const model of modelAttempts(CHAT_MODELS["flex-flash"].id)) {
    try {
      const g = await ai().models.generateContent({
        model,
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        config: { temperature: 0.9, responseMimeType: "application/json", abortSignal: AbortSignal.timeout(40_000) },
      });
      const u = g.usageMetadata;
      recordAiUsage({ kind: "chat", model, input: u?.promptTokenCount ?? 0, output: u?.candidatesTokenCount ?? 0, userId });
      const j = JSON.parse(String(g.text ?? "{}")) as { title?: string; lyrics?: string };
      const lyrics = String(j.lyrics ?? "").replace(/\r/g, "").trim();
      if (lyrics.length >= 20) return { title: String(j.title ?? "").trim().slice(0, 80), lyrics: lyrics.slice(0, MAX_LYRICS) };
    } catch (err) {
      if (!isRetryable(err) && !(err instanceof SyntaxError)) {
        recordError("mahnı-söz", err);
        break;
      }
    }
  }
  throw new Error("lyrics could not be written");
}

// ---------------------------------------------------------------------------
// fal queue (MiniMax Music)
// ---------------------------------------------------------------------------

const falHeaders = () => ({ Authorization: `Key ${config.falKey}`, "Content-Type": "application/json" });
const isFal = (u?: string | null) => !!u && /^https:\/\/([a-z0-9-]+\.)*fal\.(run|ai)\//i.test(u);
const cancelled = new Set<string>();

function engines(instrumental: boolean): string[] {
  const env = process.env.FLEX_FAL_MUSIC?.trim();
  const list = [env, "fal-ai/minimax-music/v2.6", ...(instrumental ? [] : ["fal-ai/minimax-music/v2"])].filter(Boolean) as string[];
  return [...new Set(list)];
}

function payload(endpoint: string, styleText: string, lyrics: string, instrumental: boolean): object {
  if (endpoint.endsWith("/v2")) return { prompt: styleText.slice(0, 300), lyrics_prompt: lyrics.slice(0, 3000) };
  return {
    prompt: styleText.slice(0, 2000),
    ...(instrumental ? { is_instrumental: true } : { lyrics: lyrics.slice(0, 3500) }),
    audio_setting: { format: "mp3", sample_rate: 44100, bitrate: 256000 },
  };
}

async function waitAudio(id: string, statusUrl: string, responseUrl: string, maxMs = 8 * 60_000): Promise<string> {
  if (!isFal(statusUrl) || !isFal(responseUrl)) throw new Error("Unexpected queue response.");
  const deadline = Date.now() + maxMs;
  let misses = 0;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3000));
    if (cancelled.has(id)) throw new Error("cancelled");
    const st = await fetch(statusUrl, { headers: falHeaders() }).catch(() => null);
    if (!st?.ok) {
      if (++misses > 30) break;
      continue;
    }
    const { status } = (await st.json()) as { status?: string };
    if (status === "COMPLETED") {
      const out = (await (await fetch(responseUrl, { headers: falHeaders() })).json().catch(() => ({}))) as { audio?: { url?: string }; detail?: unknown };
      if (out.audio?.url) return out.audio.url;
      throw new Error(`Music engine: ${JSON.stringify(out.detail ?? out).slice(0, 300)}`);
    }
    if (status === "CANCELLED" || status === "CANCELED") throw new Error("cancelled");
    if (status === "FAILED" || status === "ERROR") {
      const body = await (await fetch(responseUrl, { headers: falHeaders() }).catch(() => null))?.text().catch(() => "");
      throw new Error(`Music engine failed: ${String(body ?? "").slice(0, 300)}`);
    }
  }
  throw new Error("Mahnı yaradılmadı.");
}

/** Submits to the first engine that accepts it; an unknown/invalid model falls through to the next one. */
async function sing(id: string, styleText: string, lyrics: string, instrumental: boolean): Promise<{ url: string; engine: string }> {
  let last: unknown = null;
  for (const ep of engines(instrumental)) {
    if (cancelled.has(id)) throw new Error("cancelled");
    try {
      const submit = await fetch(`https://queue.fal.run/${ep}`, { method: "POST", headers: falHeaders(), body: JSON.stringify(payload(ep, styleText, lyrics, instrumental)) });
      if (!submit.ok) throw new Error(`Music engine ${submit.status}: ${(await submit.text().catch(() => "")).slice(0, 300)}`);
      const s = (await submit.json()) as { status_url?: string; response_url?: string; audio?: { url?: string } };
      if (s.audio?.url) return { url: s.audio.url, engine: ep };
      if (!isFal(s.status_url) || !isFal(s.response_url)) throw new Error("Unexpected queue response.");
      await q("update music_jobs set fal_status = $2, fal_response = $3, engine = $4 where id = $1", [id, s.status_url, s.response_url, ep]).catch(() => {});
      return { url: await waitAudio(id, s.status_url!, s.response_url!), engine: ep };
    } catch (err) {
      if ((err as Error).message === "cancelled") throw err;
      last = err;
      recordError("mahnı", err);
    }
  }
  throw last instanceof Error ? last : new Error("Mahnı yaradılmadı.");
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

interface JobRow {
  id: string;
  user_id: string;
  conversation_id: string;
  status: string;
  cost: number;
  via: string;
  meta: { title?: string; lyrics?: string; style?: Style; voice?: Voice; instrumental?: boolean; topic?: string };
  fal_status: string | null;
  fal_response: string | null;
  engine: string | null;
  message_id: string | null;
  error: string | null;
}

const refunds = new Map<string, () => Promise<void>>();

async function refundJob(j: Pick<JobRow, "id" | "user_id" | "cost" | "via">): Promise<void> {
  const fn = refunds.get(j.id);
  refunds.delete(j.id);
  if (fn) return void (await fn().catch((e) => recordError("mahnı-kredit", e)));
  if (j.via === "local") return void (await refundCredits(j.user_id, j.cost, "music").catch((e) => recordError("mahnı-kredit", e)));
  recordError("mahnı-kredit", new Error(`Creem wallet refund needed: user ${j.user_id}, ${j.cost} credits, job ${j.id}`));
}

/** Only one finisher per job: running|resuming → finishing. */
async function claim(id: string, from: string[]): Promise<boolean> {
  const r = await q<{ id: string }>("update music_jobs set status = 'finishing' where id = $1 and status = any($2) returning id", [id, from]).catch(() => []);
  return r.length > 0;
}

async function failJob(j: Pick<JobRow, "id" | "user_id" | "cost" | "via">, error: string, from: string[]): Promise<void> {
  const r = await q<{ id: string }>("update music_jobs set status = 'failed', error = $2 where id = $1 and status = any($3) returning id", [j.id, error.slice(0, 500), from]).catch(() => []);
  if (r.length) await refundJob(j);
}

async function complete(j: JobRow, audioUrl: string, engine: string): Promise<void> {
  const resp = await fetch(audioUrl);
  if (!resp.ok) throw new Error(`Music download ${resp.status}`);
  const mime = /wav/i.test(resp.headers.get("content-type") ?? "") ? "audio/wav" : "audio/mpeg";
  const mediaUrl = await saveMedia(j.user_id, mime, Buffer.from(await resp.arrayBuffer()).toString("base64"));
  recordAiUsage({ kind: "music", model: engine, units: 1, userId: j.user_id });
  if (!(await claim(j.id, ["running", "resuming"]))) return;
  const msg = await addMessage(j.conversation_id, {
    role: "assistant",
    kind: "audio",
    content: "",
    mediaUrl,
    meta: { music: true, engine, title: j.meta.title ?? "", lyrics: j.meta.lyrics ?? "", style: j.meta.style, voice: j.meta.voice, instrumental: !!j.meta.instrumental },
  });
  refunds.delete(j.id);
  await q("update music_jobs set status = 'done', message_id = $2 where id = $1", [j.id, msg.id]);
}

function failText(err: unknown, email: string): string {
  const base = "Mahnı yaradılmadı, kreditlər geri qaytarıldı. Bir az sonra yenidən cəhd edin.";
  if (isAdminEmail(email) && err instanceof Error) return `${base} [${err.message.slice(0, 300)}]`;
  return base;
}

async function run(j: JobRow, email: string, lang: string): Promise<void> {
  try {
    let { lyrics, title } = j.meta;
    if (!j.meta.instrumental && !lyrics) {
      const w = await writeLyrics(j.user_id, j.meta.topic ?? "", j.meta.style ?? "pop", j.meta.voice ?? "female", lang);
      lyrics = w.lyrics;
      title = title || w.title;
      j.meta = { ...j.meta, lyrics, title };
      await q("update music_jobs set meta = $2 where id = $1", [j.id, JSON.stringify(j.meta)]).catch(() => {});
    }
    const styleText = [STYLE_TEXT[j.meta.style ?? "pop"], j.meta.instrumental ? "instrumental, no vocals" : VOICE_TEXT[j.meta.voice ?? "female"], j.meta.topic ? `mood and theme: ${j.meta.topic}` : ""]
      .filter(Boolean)
      .join(", ");
    const out = await sing(j.id, styleText, lyrics ?? "", !!j.meta.instrumental);
    await complete(j, out.url, out.engine);
  } catch (err) {
    if ((err as Error).message === "cancelled") return; // cancel route already refunded
    recordError("mahnı", err);
    await failJob(j, failText(err, email), ["running", "resuming"]);
  }
}

/** After a restart: songs already queued at fal are finished, the rest end with a refund. */
export async function recoverMusicJobs(bootAt: Date): Promise<void> {
  const rows = await q<JobRow>("select * from music_jobs where status = 'running' and created_at < $1", [bootAt.toISOString()]).catch(() => [] as JobRow[]);
  for (const r of rows) {
    if (r.fal_status && r.fal_response && config.falKey) {
      const ok = await q<{ id: string }>("update music_jobs set status = 'resuming' where id = $1 and status = 'running' returning id", [r.id]).catch(() => []);
      if (!ok.length) continue;
      const u = await one<{ email: string }>("select email from users where id = $1", [r.user_id]).catch(() => null);
      void (async () => {
        try {
          const url = await waitAudio(r.id, r.fal_status!, r.fal_response!, 15 * 60_000);
          await complete(r, url, r.engine ?? "minimax");
        } catch (err) {
          await failJob(r, failText(err, u?.email ?? ""), ["resuming"]);
        }
      })();
    } else {
      await failJob(r, "Server yeniləndi, mahnı yarımçıq qaldı. Kredit geri qaytarıldı — yenidən cəhd edin.", ["running"]);
    }
  }
  await q("delete from music_jobs where created_at < now() - interval '30 days'").catch(() => {});
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

const pickStyle = (v: unknown): Style => (MUSIC_STYLES.includes(v as Style) ? (v as Style) : "pop");
const pickVoice = (v: unknown): Voice => (MUSIC_VOICES.includes(v as Voice) ? (v as Voice) : "female");
const pickLang = (v: unknown): string => (typeof v === "string" && /^[a-z]{2}(-[A-Za-z]{2})?$/.test(v) ? v : "az");

async function assertPaid(user: { email: string } & Record<string, unknown>): Promise<void> {
  if (!config.falKey || getSettings().engines.music === false) throw new HttpError(403, "Mahnı yaratmaq hazırda söndürülüb.", "MUSIC_OFF");
  if (!isAdminEmail(user.email) && (await planOf(user as never)).id === "free")
    throw new HttpError(403, "Mahnı yaratmaq ödənişli planlardadır. Planı yüksəldin: Ayarlar → Abunəlik.", "PAID_ONLY");
}

export function musicRouter(): Router {
  const r = express.Router();
  const limiter = rateLimit({ windowMs: 60_000, max: 6, key: (req) => `music:${(req as AuthedRequest).user?.id}` });

  /** Lyrics only — the user can read and edit them before the song is made (counts as a chat message). */
  r.post(
    "/music/lyrics",
    requireUser,
    limiter,
    ah(async (req: AuthedRequest, res) => {
      const user = req.user!;
      await assertPaid(user as never);
      await assertDailyMessages(user);
      const topic = String(req.body?.topic ?? "").trim().slice(0, 600);
      try {
        const w = await writeLyrics(user.id, topic, pickStyle(req.body?.style), pickVoice(req.body?.voice), pickLang(req.body?.lang));
        res.json(w);
      } catch {
        throw new HttpError(502, "Mahnının sözlərini yazmaq alınmadı. Bir az sonra yenidən cəhd edin.");
      }
    })
  );

  r.post(
    "/music",
    requireUser,
    limiter,
    ah(async (req: AuthedRequest, res) => {
      const user = req.user!;
      await assertPaid(user as never);
      const topic = String(req.body?.topic ?? "").trim().slice(0, 600);
      const lyricsIn = String(req.body?.lyrics ?? "").replace(/\r/g, "").trim().slice(0, MAX_LYRICS);
      const instrumental = req.body?.instrumental === true;
      if (!topic && !lyricsIn) throw new HttpError(400, "Mahnı nə haqqında olsun? Bir neçə söz yazın.");
      const style = pickStyle(req.body?.style);
      const voice = pickVoice(req.body?.voice);
      const running = await one<{ n: number }>("select count(*)::int as n from music_jobs where user_id = $1 and status in ('running', 'resuming')", [user.id]);
      if ((running?.n ?? 0) >= 3) throw new HttpError(429, "Eyni anda ən çox 3 mahnı hazırlana bilər.");
      const cost = Math.max(0, Math.round(getSettings().pricing.musicCreditCost ?? 20));
      // Creem moderation (fails closed) sees everything the user wrote
      const spend = await spendGeneration(user.id, cost, "music", `Song: ${topic}\n${lyricsIn}`.slice(0, 4000), {
        charge: (modId) => chargeCredits(user.id, cost, "music", modId),
        refund: () => refundCredits(user.id, cost, "music"),
      });
      let conv: { id: string; title: string };
      try {
        conv = await ensureConversation(user.id, req.body?.conversationId, topic || lyricsIn.split("\n").find((l) => l && !l.startsWith("[")) || "Mahnı", req.body?.temporary === true);
        await addMessage(conv.id, { role: "user", content: String(req.body?.label ?? "").trim().slice(0, 2000) || topic || lyricsIn.slice(0, 300), meta: { mode: "music", style, voice, ...(instrumental ? { instrumental: true } : {}), ...(lyricsIn ? { ownLyrics: true } : {}) } });
      } catch (err) {
        await spend.refund().catch((e) => recordError("mahnı-kredit", e));
        throw err;
      }
      const id = crypto.randomUUID();
      const meta = { topic, style, voice, instrumental, lyrics: lyricsIn, title: String(req.body?.title ?? "").trim().slice(0, 80) };
      await q("insert into music_jobs (id, user_id, conversation_id, status, cost, via, meta) values ($1, $2, $3, 'running', $4, $5, $6)", [id, user.id, conv.id, cost, spend.via, JSON.stringify(meta)]);
      refunds.set(id, spend.refund);
      const job: JobRow = { id, user_id: user.id, conversation_id: conv.id, status: "running", cost, via: spend.via, meta, fal_status: null, fal_response: null, engine: null, message_id: null, error: null };
      void run(job, user.email, pickLang(req.body?.lang));
      res.json({ jobId: id, conversationId: conv.id, title: conv.title, credits: spend.credits });
    })
  );

  r.get(
    "/music/:id",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(404, "Tapılmadı.");
      const j = await one<JobRow>("select * from music_jobs where id = $1 and user_id = $2", [req.params.id, req.user!.id]);
      if (!j) throw new HttpError(404, "Tapılmadı.");
      if (j.status === "done" && j.message_id) {
        const message = await one("select * from messages where id = $1", [j.message_id]);
        return void res.json({ status: "done", message });
      }
      if (j.status === "failed" || j.status === "cancelled") return void res.json({ status: "failed", error: j.status === "cancelled" ? "Mahnı dayandırıldı." : j.error || "Mahnı yaradılmadı." });
      res.json({ status: "running", lyrics: j.meta?.lyrics ? true : false });
    })
  );

  r.post(
    "/music/:id/cancel",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(404, "Tapılmadı.");
      const rows = await q<JobRow>("update music_jobs set status = 'cancelled' where id = $1 and user_id = $2 and status in ('running', 'resuming') returning *", [req.params.id, req.user!.id]);
      const j = rows[0];
      if (!j) return void res.json({ ok: false });
      cancelled.add(j.id);
      if (j.fal_status) void fetch(j.fal_status.replace(/\/status\/?$/, "/cancel"), { method: "PUT", headers: falHeaders() }).catch(() => {});
      await refundJob(j);
      res.json({ ok: true });
    })
  );

  return r;
}

export { writeLyrics };
