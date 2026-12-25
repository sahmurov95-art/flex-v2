/**
 * Explore video feed (owner 2026-12-22 'TikTok kimi: bəyən, rəy, insanlar düzəltdiyi videoları paylaşsın').
 * Posts live in the showcase table: admin items (owner_id null) + videos users chose to share themselves
 * (owner_id = user). A user's share is NEVER public by itself: it waits as 'pending' until the admin approves
 * it (rule: never show one user's content to others without review). Likes and comments are per post.
 */
import { aiBudgetOk } from "./server-billing.ts";
import { recordError } from "./server-system.ts";
import { cleanVoice, liteClip } from "./server-videotools.ts";
import express from "express";
import type { Router } from "express";
import { requireAdmin, requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { config, isAdminEmail } from "./server-config.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError, rateLimit, UUID_RE } from "./server-http.ts";
import { guessCategory } from "./lib-showcase.ts";
import { notifyAdmins } from "./server-adminnotify.ts";
import { moderatePost } from "./server-feedmod.ts";
import { userFromToken } from "./server-auth.ts";
import crypto from "node:crypto";
import { ai, CHAT_MODELS, isRetryable, LANGUAGE_NAMES, modelAttempts } from "./server-ai.ts";
import { recordAiUsage } from "./server-costs.ts";
import { mediaBytesOfUrl, warmMedia } from "./server-media.ts";
import { deleteMedia, saveMedia } from "./server-store.ts";

/** "Şərif Şahmurov" → "Şərif Ş." — a post shows the author's first name only. */
export const shortName = (name: string | null | undefined) => {
  const p = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!p.length) return "Flex";
  return p.length > 1 ? `${p[0]} ${p[1][0]}.` : p[0];
};

/** Voice comment → transcript (Flash, cheap; counted as the user's usage). Empty on failure — the audio still posts. */
async function transcribeVoice(data: string, mimeType: string, userId: string): Promise<string> {
  for (const model of modelAttempts(CHAT_MODELS["flex-flash"].id)) {
    try {
      const r = await ai().models.generateContent({
        model,
        contents: [
          {
            role: "user",
            parts: [
              { inlineData: { data, mimeType } },
              { text: "Transcribe this short voice comment exactly as spoken, in its own language, with normal punctuation. Output ONLY the transcript. If there is no speech, output nothing." },
            ],
          },
        ],
        config: { temperature: 0 },
      });
      const m = r.usageMetadata;
      recordAiUsage({ kind: "chat", model, input: m?.promptTokenCount ?? 0, output: m?.candidatesTokenCount ?? 0, userId });
      return (r.text ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
    } catch (err) {
      if (!isRetryable(err)) {
        recordError("səsli-rəy-mətn", err);
        break;
      }
    }
  }
  return "";
}

/** One try per comment per process: clean the old recording (iPhone audio/mp4 → MP3) and write its transcript. */
const backfilled = new Set<string>();
async function backfillTranscript(id: string, url: string, userId: string): Promise<void> {
  if (backfilled.has(id)) return;
  backfilled.add(id);
  try {
    if (!(await aiBudgetOk(userId))) return;
    const raw = await mediaBytesOfUrl(url);
    if (!raw) return;
    const clean = await cleanVoice(raw, "m4a").catch(() => null);
    const text = clean ? await transcribeVoice(clean.buf.toString("base64"), "audio/mp3", userId) : "";
    if (text) await q(`update feed_comments set text = $2 where id = $1 and text = ''`, [id, text]);
  } catch (err) {
    recordError("səsli-rəy-mətn", err);
  }
}

/**
 * Light streaming copies for the Lent, made in the background one at a time (ffmpeg is CPU-heavy) — each clip once.
 * Until a copy exists the original plays; when the copy is not smaller the original is marked as its own copy.
 */
const liteQueue: Array<{ id: string; url: string; messageId: string; hasLite: boolean }> = [];
const liteSeen = new Set<string>();
let liteBusy = false;
export function ensureLite(id: string, url: string, messageId: string, hasLite = false) {
  if (liteSeen.has(id)) return;
  liteSeen.add(id);
  liteQueue.push({ id, url, messageId, hasLite });
  void runLite();
}

/**
 * 60 fps for the Lent (owner 2026-12-23 'videonu pik həddə axıcı et'): Muse makes 24 fps — on an iPhone screen each
 * frame stays 2–3 refreshes, which reads as judder in pans and fast motion. fal RIFE (fal-ai/rife/video, $0.0013 per
 * compute second ≈ a few cents per clip) adds 4 frames between every pair → 120 fps, liteClip keeps every 2nd = 60 fps
 * with the original sound. Only for Lent/Explore posts (made once each, ≤ 60 a day); any failure → the normal light copy.
 * FLEX_SMOOTH=off switches it off, FLEX_FAL_SMOOTH overrides the endpoint.
 */
let smoothDay = "";
let smoothCount = 0;
const smoothOn = () => Boolean(config.falKey && config.appUrl) && process.env.FLEX_SMOOTH?.trim() !== "off";
async function smoothVideo(url: string): Promise<Buffer | null> {
  const day = new Date().toISOString().slice(0, 10);
  if (day !== smoothDay) (smoothDay = day), (smoothCount = 0);
  if (smoothCount >= 60) return null;
  smoothCount++;
  const endpoint = process.env.FLEX_FAL_SMOOTH?.trim() || "fal-ai/rife/video";
  const res = await fetch(`https://fal.run/${endpoint}`, {
    method: "POST",
    headers: { Authorization: `Key ${config.falKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ video_url: `${config.appUrl}${url}`, num_frames: 4, use_scene_detection: true, use_calculated_fps: true }),
    signal: AbortSignal.timeout(300_000),
  });
  if (!res.ok) throw new Error(`fal smooth ${res.status}: ${(await res.text().catch(() => "")).slice(0, 240)}`);
  const data = (await res.json()) as { video?: { url?: string } };
  if (!data.video?.url) throw new Error("fal smooth: no video");
  const vid = await fetch(data.video.url, { signal: AbortSignal.timeout(120_000) });
  if (!vid.ok) throw new Error(`fal smooth result ${vid.status}`);
  recordAiUsage({ kind: "image_studio", model: "rife-smooth", units: 1, userId: null }); // ≈ a few cents, logged as one studio unit
  return Buffer.from(await vid.arrayBuffer());
}

async function runLite(): Promise<void> {
  if (liteBusy) return;
  liteBusy = true;
  try {
    for (let job = liteQueue.shift(); job; job = liteQueue.shift()) {
      try {
        const canSmooth = smoothOn();
        if (job.hasLite && !canSmooth) {
          await q(`update showcase set smooth = 2 where id = $1`, [job.id]); // keep the existing light copy
          continue;
        }
        const raw = await mediaBytesOfUrl(job.url);
        // An empty / cut-off file (e.g. written while the DB disk was full on 2026-12-23) can't be read by ffprobe:
        // keep playing the original and never retry it (was Admin → Xətalar 'lent-yüngül: ffprobe: Command failed').
        if (!raw || raw.length < 4096) {
          await q(`update showcase set lite_url = coalesce(lite_url, $2), smooth = 2 where id = $1`, [job.id, job.url]);
          continue;
        }
        let smooth: Buffer | null = null;
        if (canSmooth) {
          smooth = await smoothVideo(job.url).catch((err) => {
            recordError("lent-axıcı", err); // falls back to the plain light copy
            return null;
          });
          if (!smooth && job.hasLite) {
            if (smoothCount < 60) await q(`update showcase set smooth = 2 where id = $1`, [job.id]);
            continue; // daily cap reached → try again another day
          }
        }
        const lite = await liteClip(raw, smooth);
        let liteUrl = job.url;
        if (lite) {
          const owner = await one<{ user_id: string | null }>(
            `select c.user_id from messages m join conversations c on c.id = m.conversation_id where m.id = $1`,
            [job.messageId]
          );
          liteUrl = await saveMedia(owner?.user_id ?? (null as unknown as string), "video/mp4", lite.toString("base64"));
          warmMedia(liteUrl);
        }
        const prev = await one<{ lite_url: string | null }>(`select lite_url from showcase where id = $1`, [job.id]);
        await q(`update showcase set lite_url = $2, smooth = $3 where id = $1`, [job.id, liteUrl, smooth ? 1 : 2]);
        // the replaced light copy is no longer used anywhere — free its space (the database volume is small; owner
        // 2026-12-23 'No space left on device' after every Lent clip got a second, 60 fps copy)
        const oldId = prev?.lite_url && prev.lite_url !== liteUrl && prev.lite_url !== job.url ? /\/api\/media\/([0-9a-f-]{36})/.exec(prev.lite_url)?.[1] : null;
        if (oldId) await deleteMedia(oldId, "and not exists (select 1 from showcase where media_url = $2 or lite_url = $2)", [prev!.lite_url]).catch(() => {});
      } catch (err) {
        if (/ffprobe|Invalid data found|moov atom not found/i.test(String((err as Error)?.message ?? err))) {
          // unreadable source file: the original keeps playing, don't try this clip again
          await q(`update showcase set lite_url = coalesce(lite_url, $2), smooth = 2 where id = $1`, [job.id, job.url]).catch(() => {});
        } else recordError("lent-yüngül", err); // the original keeps playing
      }
    }
  } finally {
    liteBusy = false;
  }
}

export function feedRouter(): Router {
  const r = express.Router();
  const uid = (req: AuthedRequest) => req.user!.id;
  const admin = (req: AuthedRequest) => isAdminEmail(req.user!.email);
  const checkId = (id: string) => {
    if (!UUID_RE.test(id)) throw new HttpError(400, "Yanlış sorğu.");
  };
  const shareLimiter = rateLimit({ windowMs: 24 * 3600_000, max: 20, key: (req) => `feedshare:${(req as AuthedRequest).user!.id}` });
  const commentLimiter = rateLimit({ windowMs: 60_000, max: 8, key: (req) => `feedcm:${(req as AuthedRequest).user!.id}` });
  const viewLimiter = rateLimit({ windowMs: 60_000, max: 120, key: (req) => `feedview:${req.ip}` });
  const likeLimiter = rateLimit({ windowMs: 60_000, max: 60, key: (req) => `feedlike:${(req as AuthedRequest).user!.id}` });

  // Share one of my own videos to Explore → pending review (admin's own shares go live at once).
  r.post(
    "/share",
    requireUser,
    shareLimiter,
    ah(async (req: AuthedRequest, res) => {
      const messageId = String(req.body?.messageId ?? "");
      checkId(messageId);
      const msg = await one<{ id: string; kind: string; media_url: string | null; conversation_id: string; created_at: string; meta: Record<string, unknown> }>(
        `select m.id, m.kind, m.media_url, m.conversation_id, m.created_at, m.meta from messages m
         join conversations c on c.id = m.conversation_id
         where m.id = $1 and c.user_id = $2 and m.role = 'assistant' and m.kind = 'video'`,
        [messageId, uid(req)]
      );
      if (!msg?.media_url) throw new HttpError(404, "Yalnız öz videolarınızı paylaşa bilərsiniz.");
      const prev = await one<{ content: string }>(
        `select content from messages where conversation_id = $1 and role = 'user' and created_at <= $2 order by created_at desc limit 1`,
        [msg.conversation_id, msg.created_at]
      );
      const prompt = (prev?.content ?? "").slice(0, 1000);
      // "İstifadə et" copies a Lent prompt word for word → credit the original creator ("X-dən ilham")
      const orig = prompt.trim()
        ? await one<{ message_id: string; owner_id: string | null; name: string | null }>(
            `select s.message_id, s.owner_id, u.name from showcase s left join users u on u.id = s.owner_id
             where s.status = 'live' and s.kind = 'video' and s.message_id <> $1 and (s.owner_id is null or s.owner_id <> $2)
               and lower(btrim(s.prompt)) = lower(btrim($3)) order by s.created_at limit 1`,
            [msg.id, uid(req), prompt]
          )
        : null;
      const remix = orig ? { message_id: orig.message_id, author: orig.owner_id ? shortName(orig.name) : "Flex" } : null;
      const status = admin(req) ? "live" : "checking";
      const row = await one<{ status: string }>(
        `insert into showcase (message_id, kind, media_url, prompt, meta, category, owner_id, status)
         values ($1, 'video', $2, $3, $4, $5, $6, $7)
         on conflict (message_id) do update set status = case when showcase.status in ('rejected', 'checking') then excluded.status else showcase.status end
         returning status`,
        [msg.id, msg.media_url, prompt, JSON.stringify({ aspectRatio: msg.meta?.aspectRatio ?? null, ...(remix ? { remix_of: remix } : {}) }), guessCategory(prompt), admin(req) ? null : uid(req), status]
      );
      // Automatic check (owner 2026-12-22: no manual approval at scale) — wait up to 30 s, else it finishes in the background.
      if (row?.status === "checking") {
        const result = await Promise.race([
          moderatePost(msg.id),
          new Promise<{ status: string }>((r) => setTimeout(() => r({ status: "checking" }), 30_000)),
        ]).catch(() => ({ status: "checking" }));
        return void res.json({ status: result.status });
      }
      res.json({ status: row?.status ?? status });
    })
  );

  // Take my post down (admin: any post).
  r.delete(
    "/share/:messageId",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      checkId(req.params.messageId);
      await q(`delete from showcase where message_id = $1 and ($2::boolean or owner_id = $3)`, [req.params.messageId, admin(req), uid(req)]);
      res.json({ ok: true });
    })
  );

  // My shares and the posts I liked (for button states).
  r.get(
    "/me",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const shared = await q<{ message_id: string; status: string }>(`select message_id, status from showcase where owner_id = $1`, [uid(req)]);
      const liked = await q<{ message_id: string }>(`select message_id from feed_likes where user_id = $1 order by created_at desc limit 2000`, [uid(req)]);
      const saved = await q<{ message_id: string }>(`select message_id from feed_saves where user_id = $1 order by created_at desc limit 2000`, [uid(req)]);
      res.json({ shared, liked: liked.map((x) => x.message_id), saved: saved.map((x) => x.message_id) });
    })
  );

  r.post(
    "/like/:messageId",
    requireUser,
    likeLimiter,
    ah(async (req: AuthedRequest, res) => {
      checkId(req.params.messageId);
      const on = req.body?.on !== false;
      const post = await one<{ id: string }>(`select id from showcase where message_id = $1 and status = 'live'`, [req.params.messageId]);
      if (!post) throw new HttpError(404, "Paylaşım tapılmadı.");
      const changed = on
        ? await q(`insert into feed_likes (message_id, user_id) values ($1, $2) on conflict do nothing returning 1`, [req.params.messageId, uid(req)])
        : await q(`delete from feed_likes where message_id = $1 and user_id = $2 returning 1`, [req.params.messageId, uid(req)]);
      if (changed.length) await q(`update showcase set likes = greatest(0, likes + $2) where message_id = $1`, [req.params.messageId, on ? 1 : -1]);
      const row = await one<{ likes: number }>(`select likes from showcase where message_id = $1`, [req.params.messageId]);
      res.json({ likes: row?.likes ?? 0, on });
    })
  );

  // 'Yadda saxla' (bookmark) — like a like, own table + counter; the post lands in my 'Yadda saxlananlar'
  r.post(
    "/save/:messageId",
    requireUser,
    likeLimiter,
    ah(async (req: AuthedRequest, res) => {
      checkId(req.params.messageId);
      const on = req.body?.on !== false;
      const post = await one<{ id: string }>(`select id from showcase where message_id = $1 and status = 'live'`, [req.params.messageId]);
      if (!post) throw new HttpError(404, "Paylaşım tapılmadı.");
      const changed = on
        ? await q(`insert into feed_saves (message_id, user_id) values ($1, $2) on conflict do nothing returning 1`, [req.params.messageId, uid(req)])
        : await q(`delete from feed_saves where message_id = $1 and user_id = $2 returning 1`, [req.params.messageId, uid(req)]);
      if (changed.length) await q(`update showcase set saves = greatest(0, saves + $2) where message_id = $1`, [req.params.messageId, on ? 1 : -1]);
      const row = await one<{ saves: number }>(`select saves from showcase where message_id = $1`, [req.params.messageId]);
      res.json({ saves: row?.saves ?? 0, on });
    })
  );

  // share counter (the share sheet itself runs on the phone)
  r.post(
    "/shared/:messageId",
    likeLimiter,
    ah(async (req, res) => {
      checkId(req.params.messageId);
      const row = await one<{ shares: number }>(`update showcase set shares = shares + 1 where message_id = $1 and status = 'live' returning shares`, [req.params.messageId]);
      res.json({ shares: row?.shares ?? 0 });
    })
  );

  r.get(
    "/comments/:messageId",
    ah(async (req, res) => {
      checkId(req.params.messageId);
      const lang = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(String(req.query.lang ?? "")) ? String(req.query.lang) : "";
      const rows = await q<{ id: string; text: string; created_at: string; name: string; user_id: string | null; avatar_url: string | null; edited_at: string | null; tr: string | null; audio_url: string | null; audio_secs: number | null }>(
        `select c.id, c.text, c.created_at, c.edited_at, u.name, u.avatar_url, c.user_id, c.audio_url, c.audio_secs,
                (select t.text from feed_comment_tr t where t.comment_id = c.id and t.lang = $2) as tr
         from feed_comments c left join users u on u.id = c.user_id
         where c.message_id = $1 and not c.hidden order by c.created_at desc limit 200`,
        [req.params.messageId, lang]
      );
      res.json({ items: rows.map((x) => ({ id: x.id, text: x.text, at: x.created_at, edited: Boolean(x.edited_at), tr: x.tr, name: shortName(x.name), avatar: x.avatar_url, userId: x.user_id, audio: x.audio_url, secs: x.audio_secs })) });
      // voice comments that have no transcript yet (older ones, or the first try failed) get one in the background
      for (const x of rows.filter((x) => x.audio_url && !x.text && x.user_id).slice(0, 3)) void backfillTranscript(x.id, x.audio_url!, x.user_id!);
    })
  );

  r.post(
    "/comments/:messageId",
    requireUser,
    commentLimiter,
    ah(async (req: AuthedRequest, res) => {
      checkId(req.params.messageId);
      let text = String(req.body?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
      // voice comment: ≤ 60 s audio → stored as media; Flash writes the transcript into text (so it is searchable
      // and translates into every viewer's language like a typed comment)
      const audio = typeof req.body?.audio === "string" ? req.body.audio : "";
      let audioUrl: string | null = null;
      let secs: number | null = null;
      if (audio) {
        const raw = String(req.body?.mime ?? "audio/mp4").split(";")[0].toLowerCase();
        if (audio.length > 2_000_000 || !/^audio\/(mp4|m4a|aac|webm|ogg|mpeg|x-m4a)$/.test(raw)) throw new HttpError(400, "Səs yazısı qəbul olunmadı.");
        const mime = raw === "audio/x-m4a" || raw === "audio/m4a" ? "audio/mp4" : raw;
        secs = Math.max(1, Math.min(60, Math.round(Number(req.body?.secs) || 1)));
        const post0 = await one<{ id: string }>(`select id from showcase where message_id = $1 and status = 'live'`, [req.params.messageId]);
        if (!post0) throw new HttpError(404, "Paylaşım tapılmadı.");
        // only the voice stays: silence cut, pauses shortened, MP3 (plays everywhere, Gemini can transcribe it)
        let stored = audio;
        let storedMime = mime;
        try {
          const ext = mime === "audio/webm" ? "webm" : mime === "audio/ogg" ? "ogg" : mime === "audio/mpeg" ? "mp3" : "m4a";
          const clean = await cleanVoice(Buffer.from(audio, "base64"), ext);
          if (!clean) throw new HttpError(400, "Səs eşidilmədi — yenidən yazın.");
          stored = clean.buf.toString("base64");
          storedMime = "audio/mpeg";
          secs = Math.max(1, Math.min(60, Math.round(clean.secs)));
        } catch (err) {
          if (err instanceof HttpError) throw err;
          recordError("səsli-rəy", err); // keep the raw recording rather than lose the comment
        }
        audioUrl = await saveMedia(uid(req), storedMime, stored);
        if (!text && (await aiBudgetOk(uid(req)))) text = await transcribeVoice(stored, storedMime === "audio/mpeg" ? "audio/mp3" : storedMime, uid(req));
      }
      if (!text && !audioUrl) throw new HttpError(400, "Rəy boşdur.");
      const post = await one<{ id: string }>(`select id from showcase where message_id = $1 and status = 'live'`, [req.params.messageId]);
      if (!post) throw new HttpError(404, "Paylaşım tapılmadı.");
      const row = await one<{ id: string; created_at: string }>(
        `insert into feed_comments (message_id, user_id, text, audio_url, audio_secs) values ($1, $2, $3, $4, $5) returning id, created_at`,
        [req.params.messageId, uid(req), text, audioUrl, secs]
      );
      await q(`update showcase set comments = comments + 1 where message_id = $1`, [req.params.messageId]);
      const u = await one<{ name: string; avatar_url: string | null }>(`select name, avatar_url from users where id = $1`, [uid(req)]);
      res.json({ item: { id: row!.id, text, at: row!.created_at, name: shortName(u?.name), avatar: u?.avatar_url ?? null, userId: uid(req), audio: audioUrl, secs } });
    })
  );

  // Edit my own comment (owner 2026-12-22 'rəyi redaktə etmək olsun') — old translations are dropped.
  r.patch(
    "/comments/:id",
    requireUser,
    commentLimiter,
    ah(async (req: AuthedRequest, res) => {
      checkId(req.params.id);
      const text = String(req.body?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
      if (!text) throw new HttpError(400, "Rəy boşdur.");
      const row = await one<{ id: string }>(
        `update feed_comments set text = $2, edited_at = now() where id = $1 and user_id = $3 and not hidden returning id`,
        [req.params.id, text, uid(req)]
      );
      if (!row) throw new HttpError(404, "Paylaşım tapılmadı.");
      await q(`delete from feed_comment_tr where comment_id = $1`, [req.params.id]);
      res.json({ ok: true, text });
    })
  );

  // Auto-translate comments into the viewer's language (owner 2026-12-22): one Flash call for up to 40 comments,
  // cached per language; comments already in that language come back unchanged and are cached as-is.
  const trLimiter = rateLimit({ windowMs: 60_000, max: 20, key: (req) => `feedtr:${req.ip}` });
  r.post(
    "/comments-translate",
    trLimiter,
    ah(async (req, res) => {
      const lang = String(req.body?.lang ?? "");
      if (!/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(lang)) throw new HttpError(400, "Yanlış sorğu.");
      const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(String).filter((x: string) => UUID_RE.test(x)).slice(0, 40);
      if (!ids.length) return void res.json({ items: {} });
      const rows = await q<{ id: string; text: string }>(
        `select c.id, c.text from feed_comments c where c.id = any($1::uuid[]) and not c.hidden
           and not exists (select 1 from feed_comment_tr t where t.comment_id = c.id and t.lang = $2)`,
        [ids, lang]
      );
      const out: Record<string, string> = {};
      if (rows.length) {
        const name = LANGUAGE_NAMES[lang.split("-")[0]] ?? lang;
        const prompt =
          `Translate each comment into ${name}. Keep the meaning, tone, emoji and names; do not add anything. ` +
          `If a comment is already in ${name}, return it unchanged. Answer ONLY JSON {"items":[{"id":"…","text":"…"}]}.\n\n` +
          JSON.stringify(rows.map((r) => ({ id: r.id, text: r.text })));
        for (const model of modelAttempts(CHAT_MODELS["flex-flash"].id)) {
          try {
            const g = await ai().models.generateContent({
              model,
              contents: [{ role: "user", parts: [{ text: prompt }] }],
              config: { responseMimeType: "application/json", temperature: 0, abortSignal: AbortSignal.timeout(30_000) },
            });
            const u = g.usageMetadata;
            recordAiUsage({ kind: "chat", model, input: u?.promptTokenCount ?? 0, output: u?.candidatesTokenCount ?? 0 });
            const j = JSON.parse((g.text ?? "{}").replace(/^```(?:json)?\s*|\s*```$/g, "")) as { items?: Array<{ id?: string; text?: string }> };
            const known = new Set(rows.map((r) => r.id));
            for (const it of j.items ?? []) {
              if (!it.id || !known.has(it.id) || typeof it.text !== "string" || !it.text.trim()) continue;
              out[it.id] = it.text.slice(0, 800);
              await q(`insert into feed_comment_tr (comment_id, lang, text) values ($1, $2, $3) on conflict do nothing`, [it.id, lang, out[it.id]]);
            }
            break;
          } catch (e) {
            if (!isRetryable(e)) break;
          }
        }
      }
      res.json({ items: out });
    })
  );

  r.delete(
    "/comments/:id",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      checkId(req.params.id);
      const gone = await one<{ message_id: string }>(
        `delete from feed_comments where id = $1 and ($2::boolean or user_id = $3) returning message_id`,
        [req.params.id, admin(req), uid(req)]
      );
      if (gone) await q(`update showcase set comments = greatest(0, comments - 1) where message_id = $1`, [gone.message_id]);
      res.json({ ok: true });
    })
  );

  // Report a comment — hidden after 3 different reports; the admin hears about every report.
  r.post(
    "/comments/:id/report",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      checkId(req.params.id);
      const ok = await q(`insert into feed_reports (comment_id, user_id) values ($1, $2) on conflict do nothing returning 1`, [req.params.id, uid(req)]);
      if (ok.length) {
        const c = await one<{ text: string; message_id: string; n: number }>(
          `update feed_comments set hidden = (select count(*) from feed_reports where comment_id = $1) >= 3 where id = $1
           returning text, message_id, (select count(*)::int from feed_reports where comment_id = $1) as n`,
          [req.params.id]
        );
        if (c) {
          if (c.n >= 3) await q(`update showcase set comments = greatest(0, comments - 1) where message_id = $1`, [c.message_id]);
          void notifyAdmins("Rəy şikayəti", c.text.slice(0, 80), "/#/explore", "feed");
        }
      }
      res.json({ ok: true });
    })
  );

  // ---- Lent: ranked list, views, uses, reports, profiles ----
  const viewerOf = async (req: express.Request) => {
    const h = String(req.headers.authorization ?? "");
    if (h.startsWith("Bearer ")) {
      const u = await userFromToken(h.slice(7).trim()).catch(() => null);
      if (u) return { id: u.id as string, key: `u:${u.id}` };
    }
    const anon = crypto.createHash("sha256").update(`${req.ip}|${req.headers["user-agent"] ?? ""}`).digest("hex").slice(0, 24);
    return { id: null as string | null, key: `a:${anon}` };
  };
  const LIST_COLS = `s.id, s.message_id, s.kind, coalesce(s.lite_url, s.media_url) as media_url, s.media_url as orig_url, (s.lite_url is null or (s.kind = 'video' and s.smooth = 0)) as needs_lite, s.lite_url is not null as has_lite, s.prompt, s.meta, s.category, s.popular, s.likes, s.comments, s.views, s.uses, s.saves, s.shares,
    s.owner_id, case when s.owner_id is null then null else u.name end as author, case when s.owner_id is null then null else u.avatar_url end as author_avatar`;
  const LIVE = `s.status = 'live' and s.kind = 'video' and (s.owner_id is null or exists (select 1 from messages m where m.id = s.message_id))`;
  const shape = (rows: Array<Record<string, unknown>>) =>
    rows.map((x) => {
      if (x.needs_lite && x.orig_url && x.kind === "video") ensureLite(String(x.id), String(x.orig_url), String(x.message_id), Boolean(x.has_lite));
      const { needs_lite: _n, has_lite: _h, ...rest } = x;
      return { ...rest, author: x.author ? shortName(String(x.author)) : null };
    });

  // My saved / liked videos (Explore → Mənimkilər rows), newest first
  r.get(
    "/collection",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      // my own shared videos for the profile page (owner 2026-12-24 'öz profilində') — every state but rejected, with status
      if (req.query.kind === "mine") {
        const rows = await q(
          `select ${LIST_COLS}, s.status from showcase s left join users u on u.id = s.owner_id
           where s.owner_id = $1 and s.kind = 'video' and s.status <> 'rejected' and exists (select 1 from messages m where m.id = s.message_id)
           order by s.created_at desc limit 90`,
          [uid(req)]
        );
        res.json({ items: shape(rows) });
        return;
      }
      const table = req.query.kind === "liked" ? "feed_likes" : "feed_saves";
      const rows = await q(
        `select ${LIST_COLS} from ${table} c join showcase s on s.message_id = c.message_id left join users u on u.id = s.owner_id
         where c.user_id = $1 and ${LIVE} order by c.created_at desc limit 60`,
        [uid(req)]
      );
      for (const r0 of rows.slice(0, 4)) if ((r0 as { media_url?: string }).media_url) warmMedia((r0 as { media_url: string }).media_url);
      res.json({ items: shape(rows) });
    })
  );

  // "Sənin üçün" = engagement score that decays with age; already-seen videos sink for this viewer. "Yeni" = newest.
  r.get(
    "/list",
    ah(async (req, res) => {
      const tab = req.query.tab === "new" ? "new" : "foryou";
      const offset = Math.max(0, Math.min(2000, Number(req.query.offset) || 0));
      const v = await viewerOf(req);
      const rows =
        tab === "new"
          ? await q(`select ${LIST_COLS} from showcase s left join users u on u.id = s.owner_id where ${LIVE} order by s.created_at desc limit 20 offset $1`, [offset])
          : await q(
              `select ${LIST_COLS} from showcase s left join users u on u.id = s.owner_id where ${LIVE}
               order by (
                 (1 + s.likes * 3 + s.comments * 4 + s.saves * 4 + s.shares * 3 + s.completes * 2 + s.uses * 5 + s.views * 0.3 + case when s.popular then 25 else 0 end)
                 * (0.5 + least(1.0, (s.completes + 1)::float / (s.views + 2)))
                 / power(extract(epoch from now() - s.created_at) / 3600 + 2, 1.3)
                 * case when exists (select 1 from feed_views fv where fv.message_id = s.message_id and fv.viewer = $2 and fv.day > current_date - 3) then 0.25 else 1 end
               ) desc, s.created_at desc
               limit 20 offset $1`,
              [offset, v.key]
            );
      // max speed (owner 'toxunan kimi açılsın'): the first clips of every page are pulled into the media memory
      // cache + poster right away, so the phone's first byte request is answered from RAM
      for (const r of rows) if (r.media_url) warmMedia(r.media_url); // the whole page: the phone keeps 5 clips ahead
      res.json({ items: shape(rows) });
    })
  );

  // A view counts once per viewer per day; finishing the clip once is a "complete" (the strongest signal after use).
  r.post(
    "/view/:messageId",
    viewLimiter,
    ah(async (req, res) => {
      checkId(req.params.messageId);
      const ms = Math.max(0, Math.min(600_000, Number(req.body?.ms) || 0));
      const done = req.body?.done === true;
      if (ms < 1500 && !done) return void res.json({ ok: true });
      const v = await viewerOf(req);
      const prev = await one<{ completed: boolean }>(`select completed from feed_views where message_id = $1 and viewer = $2 and day = current_date`, [req.params.messageId, v.key]);
      await q(
        `insert into feed_views (message_id, viewer, day, watched_ms, completed) values ($1, $2, current_date, $3, $4)
         on conflict (message_id, viewer, day) do update set watched_ms = greatest(feed_views.watched_ms, excluded.watched_ms), completed = feed_views.completed or excluded.completed`,
        [req.params.messageId, v.key, ms, done]
      );
      await q(
        `update showcase set views = views + $2, completes = completes + $3 where message_id = $1`,
        [req.params.messageId, prev ? 0 : 1, done && !prev?.completed ? 1 : 0]
      );
      res.json({ ok: true });
    })
  );

  // "İstifadə et" tapped — someone wants to make this video too (strong ranking signal).
  r.post(
    "/use/:messageId",
    viewLimiter,
    ah(async (req, res) => {
      checkId(req.params.messageId);
      const v = await viewerOf(req);
      const fresh = await q(`insert into feed_uses (message_id, viewer) values ($1, $2) on conflict do nothing returning 1`, [req.params.messageId, v.key]);
      if (fresh.length) await q(`update showcase set uses = uses + 1 where message_id = $1`, [req.params.messageId]);
      res.json({ ok: true });
    })
  );

  // Report a video — 3 different people hide it at once; the admin hears about each report.
  r.post(
    "/report/:messageId",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      checkId(req.params.messageId);
      const ok = await q(`insert into feed_video_reports (message_id, user_id) values ($1, $2) on conflict do nothing returning 1`, [req.params.messageId, uid(req)]);
      if (ok.length) {
        const n = (await one<{ n: number }>(`select count(*)::int as n from feed_video_reports where message_id = $1`, [req.params.messageId]))?.n ?? 0;
        if (n >= 3) await q(`update showcase set status = 'hidden' where message_id = $1 and status = 'live' and owner_id is not null`, [req.params.messageId]);
        void notifyAdmins(n >= 3 ? "Lent: video gizlədildi (3 şikayət)" : "Lent: video şikayəti", `${n} şikayət`, "/#/explore", "feed");
      }
      res.json({ ok: true });
    })
  );

  // A creator's page: their live videos + total likes.
  r.get(
    "/user/:ownerId",
    ah(async (req, res) => {
      checkId(req.params.ownerId);
      const u = await one<{ name: string; avatar_url: string | null }>(`select name, avatar_url from users where id = $1`, [req.params.ownerId]);
      if (!u) throw new HttpError(404, "Paylaşım tapılmadı.");
      const rows = await q(
        `select ${LIST_COLS} from showcase s left join users u on u.id = s.owner_id where ${LIVE} and s.owner_id = $1 order by s.created_at desc limit 60`,
        [req.params.ownerId]
      );
      const likes = rows.reduce((a, x) => a + Number((x as { likes?: number }).likes ?? 0), 0);
      res.json({ name: shortName(u.name), avatar: u.avatar_url, likes, items: shape(rows) });
    })
  );

  // Admin review queue.
  r.get(
    "/pending",
    requireUser,
    requireAdmin,
    ah(async (_req, res) => {
      const items = await q(
        `select s.id, s.message_id, s.kind, s.media_url, s.prompt, s.meta, s.category, s.status, u.name as author
         from showcase s left join users u on u.id = s.owner_id where s.status in ('pending', 'hidden') order by s.created_at desc limit 100`
      );
      res.json({ items });
    })
  );

  r.post(
    "/review/:messageId",
    requireUser,
    requireAdmin,
    ah(async (req, res) => {
      checkId(req.params.messageId);
      await q(`update showcase set status = $2 where message_id = $1`, [req.params.messageId, req.body?.approve ? "live" : "rejected"]);
      res.json({ ok: true });
    })
  );

  return r;
}
