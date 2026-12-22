import crypto from "crypto";
import { markAiGenerated } from "./lib-aimark.ts";
import express from "express";
import type { Router } from "express";
import { ai, errorText, IMAGE_MODEL, isRetryable, sleep, toUserError, VIDEO_MODEL } from "./server-ai.ts";
import { requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { config, isAdminEmail } from "./server-config.ts";
import { planOf } from "./server-billing.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError, isValidAttachment, rateLimit, UUID_RE, isImageAttachment } from "./server-http.ts";
import type { AttachmentPayload } from "./server-http.ts";
import { getSettings } from "./server-settings.ts";
import { spendGeneration } from "./server-creem.ts";
import { addMessage, chargeCredits, ensureConversation, refundCredits, saveMedia } from "./server-store.ts";
import { recordError } from "./server-system.ts";
import { notify } from "./server-push.ts";
import { recordAiUsage } from "./server-costs.ts";

const IMAGE_ASPECTS = new Set(["1:1", "16:9", "9:16", "4:3", "3:4"]);
const VIDEO_ASPECTS = new Set(["16:9", "9:16"]);
const VIDEO_DURATIONS = new Set(["5s", "10s"]);
const VIDEO_ENGINES = new Set(["auto", "runway", "cinema", "motion", "fast"]);

// ---------------------------------------------------------------------------
// Image generation
// ---------------------------------------------------------------------------

async function generatePrimaryImage(prompt: string, aspectRatio: string, attachment: AttachmentPayload | null) {
  const parts: Array<{ text: string } | { inlineData: AttachmentPayload }> = [];
  if (attachment) parts.push({ inlineData: attachment });
  parts.push({ text: prompt });

  const request = () =>
    ai().models.generateContent({
      model: IMAGE_MODEL,
      contents: { parts },
      config: { imageConfig: { aspectRatio } },
    });
  // One short retry when Google reports the image model as temporarily overloaded.
  const response = await request().catch(async (err) => {
    if (!isRetryable(err)) throw err;
    await sleep(1200);
    return request();
  });
  let caption = "";
  for (const part of response.candidates?.[0]?.content?.parts ?? []) {
    if (part.inlineData?.data) {
      return { mimeType: part.inlineData.mimeType ?? "image/png", base64: part.inlineData.data, caption };
    }
    if (part.text) caption += part.text;
  }
  throw new Error(caption || "Şəkil yaradılmadı. Təsviri dəyişib yenidən cəhd edin.");
}

/**
 * OpenAI GPT Image — the top-ranked image model (owner 2026-12-21: "connect the strongest once").
 * Used first when OPENAI_API_KEY is set and Admin → Mühərriklər → GPT Image is on; Google is the fallback.
 * FLEX_OPENAI_IMAGE_MODEL / FLEX_OPENAI_IMAGE_QUALITY override the model and quality (low|medium|high).
 */
const OPENAI_IMAGE_MODELS = [
  ...(process.env.FLEX_OPENAI_IMAGE_MODEL?.trim() ? [process.env.FLEX_OPENAI_IMAGE_MODEL.trim()] : []),
  "gpt-image-2.5-sunburst",
  "gpt-image-2",
].filter((m, i, a) => a.indexOf(m) === i);
export const openaiImageReady = () => Boolean(process.env.OPENAI_API_KEY?.trim()) && getSettings().engines.imageOpenAI !== false;

async function generateOpenAIImage(prompt: string, aspectRatio: string): Promise<{ mimeType: string; base64: string; caption: string; model: string }> {
  const size = aspectRatio === "16:9" || aspectRatio === "4:3" ? "1536x1024" : aspectRatio === "9:16" || aspectRatio === "3:4" ? "1024x1536" : "1024x1024";
  const quality = process.env.FLEX_OPENAI_IMAGE_QUALITY?.trim() || "medium";
  let last = "";
  for (const model of OPENAI_IMAGE_MODELS) {
    const res = await fetch("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY!.trim()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, prompt, size, quality, n: 1 }),
      signal: AbortSignal.timeout(150_000),
    });
    const data = (await res.json().catch(() => ({}))) as { data?: Array<{ b64_json?: string }>; error?: { message?: string; code?: string } };
    const b64 = data.data?.[0]?.b64_json;
    if (res.ok && b64) return { mimeType: "image/png", base64: b64, caption: "", model };
    last = `OpenAI image ${res.status}: ${data.error?.message ?? ""}`.slice(0, 300);
    // Only a missing/unknown model is worth trying the next name; anything else (safety, quota) stops here.
    if (!(res.status === 404 || /model/i.test(data.error?.code ?? "") || /does not exist|not found|invalid model/i.test(data.error?.message ?? ""))) break;
  }
  throw new Error(last || "OpenAI image failed");
}

async function generateStudioImage(prompt: string, aspectRatio: string) {
  const sizes: Record<string, string> = {
    "1:1": "square_hd",
    "16:9": "landscape_16_9",
    "9:16": "portrait_16_9",
    "4:3": "landscape_4_3",
    "3:4": "portrait_4_3",
  };
  // FLUX.2 pro (was FLUX.1 schnell — the fastest but weakest FLUX). FLEX_FAL_IMAGE overrides the endpoint.
  const endpoint = process.env.FLEX_FAL_IMAGE?.trim() || "fal-ai/flux-2-pro";
  const res = await fetch(`https://fal.run/${endpoint}`, {
    method: "POST",
    headers: { Authorization: `Key ${config.falKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ prompt, image_size: sizes[aspectRatio] ?? "square_hd", output_format: "png" }),
  });
  if (!res.ok) throw new Error(`Studio engine ${res.status}`);
  const data = (await res.json()) as { images?: Array<{ url?: string }> };
  const url = data.images?.[0]?.url;
  if (!url) throw new Error("Studio engine şəkil qaytarmadı.");
  // Re-host so links never expire.
  const img = await fetch(url);
  const mimeType = img.headers.get("content-type") || "image/jpeg";
  const base64 = Buffer.from(await img.arrayBuffer()).toString("base64");
  return { mimeType, base64, caption: "" };
}

/** Meta Muse Image 2 on fal (owner 2026-12-22 'the best, once'): top-5 on the image arenas, $0.01/image, realistic
 *  photos + clean text. Used for normal images when the OpenAI key (GPT Image, #1) is not set — so images work on the
 *  fal balance without Google credits. FLEX_FAL_MAIN_IMAGE overrides the endpoint. */
const MUSE_IMAGE = () => process.env.FLEX_FAL_MAIN_IMAGE?.trim() || "meta/muse-image-2";
async function generateMuseImage(prompt: string, aspectRatio: string): Promise<{ mimeType: string; base64: string; caption: string }> {
  const res = await fetch(`https://fal.run/${MUSE_IMAGE()}`, {
    method: "POST",
    headers: { Authorization: `Key ${config.falKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ prompt, aspect_ratio: aspectRatio, num_images: 1 }),
    signal: AbortSignal.timeout(150_000),
  });
  if (!res.ok) throw new Error(`Muse Image ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
  const data = (await res.json()) as { images?: Array<{ url?: string }> };
  const url = data.images?.[0]?.url;
  if (!url) throw new Error("Muse Image şəkil qaytarmadı.");
  const img = await fetch(url);
  return { mimeType: img.headers.get("content-type") || "image/png", base64: Buffer.from(await img.arrayBuffer()).toString("base64"), caption: "" };
}

// ---------------------------------------------------------------------------
// Video jobs (async: request returns immediately, client polls)
// ---------------------------------------------------------------------------

interface VideoJob {
  id: string;
  userId: string;
  status: "running" | "done" | "failed";
  mediaUrl?: string;
  messageId?: string;
  error?: string;
  createdAt: number;
}
const jobs = new Map<string, VideoJob>();
setInterval(() => {
  const cutoff = Date.now() - 60 * 60_000;
  for (const [id, j] of jobs) if (j.createdAt < cutoff) jobs.delete(id);
}, 5 * 60_000).unref();

async function pollFal(queueUrl: string, payload: object): Promise<string> {
  const headers = { Authorization: `Key ${config.falKey}`, "Content-Type": "application/json" };
  const submit = await fetch(queueUrl, { method: "POST", headers, body: JSON.stringify(payload) });
  if (!submit.ok) throw new Error(`Motion engine ${submit.status}`);
  const s = (await submit.json()) as { status_url?: string; response_url?: string; video?: { url?: string } };
  if (s.video?.url) return s.video.url;
  const isFal = (u?: string) => !!u && /^https:\/\/([a-z0-9-]+\.)*fal\.(run|ai)\//i.test(u);
  if (!isFal(s.status_url) || !isFal(s.response_url)) throw new Error("Unexpected queue response.");

  const deadline = Date.now() + 10 * 60_000; // video models can take several minutes
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 4000));
    const st = await fetch(s.status_url!, { headers });
    if (!st.ok) continue;
    const { status } = (await st.json()) as { status?: string };
    if (status === "COMPLETED") {
      const out = (await (await fetch(s.response_url!, { headers })).json()) as { video?: { url?: string } };
      if (out.video?.url) return out.video.url;
      break;
    }
    if (status === "FAILED") break;
  }
  throw new Error("Video yaradılmadı.");
}

// ---------------------------------------------------------------------------
// Runway Gen-4.5 — strongest engine (text→video and image→video)
// ---------------------------------------------------------------------------

const RUNWAY_API = "https://api.dev.runwayml.com/v1";
const RUNWAY_MODEL = process.env.RUNWAY_MODEL?.trim() || "gen4.5";

async function runRunway(opts: { prompt: string; aspectRatio: string; duration: string; attachment: AttachmentPayload | null; userId: string }) {
  const headers = {
    Authorization: `Bearer ${config.runwayKey}`,
    "X-Runway-Version": "2024-11-06",
    "Content-Type": "application/json",
  };
  const body: Record<string, unknown> = {
    model: RUNWAY_MODEL,
    promptText: opts.prompt.slice(0, 1000),
    ratio: opts.aspectRatio === "9:16" ? "720:1280" : "1280:720",
    duration: opts.duration === "10s" ? 10 : 5,
  };
  if (opts.attachment) body.promptImage = `data:${opts.attachment.mimeType};base64,${opts.attachment.data}`;

  const start = await fetch(`${RUNWAY_API}/${opts.attachment ? "image_to_video" : "text_to_video"}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const started = (await start.json().catch(() => ({}))) as { id?: string; error?: string };
  if (!start.ok || !started.id) throw new Error(`Runway ${start.status}: ${started.error ?? "tapşırıq yaradılmadı"}`);

  const deadline = Date.now() + 10 * 60_000;
  let wait = 4000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, wait));
    wait = Math.min(wait + 1000, 10_000);
    const res = await fetch(`${RUNWAY_API}/tasks/${started.id}`, { headers });
    if (!res.ok) continue;
    const task = (await res.json()) as { status?: string; output?: string[]; failure?: string };
    if (task.status === "SUCCEEDED" && task.output?.[0]) {
      // Runway links expire in 24–48 h, so keep our own copy.
      const vid = await fetch(task.output[0]);
      return saveMedia(opts.userId, "video/mp4", Buffer.from(await vid.arrayBuffer()).toString("base64"));
    }
    if (task.status === "FAILED" || task.status === "CANCELLED") {
      throw new Error(`Runway: ${task.failure ?? "video yaradılmadı"}`);
    }
  }
  throw new Error("Runway: vaxt limiti keçdi.");
}

// Sound direction added to every video prompt; if the user already described the sound, the model follows that.
const SOUND_NOTE = {
  music:
    "(Sound: synchronized sound effects that fit the scene plus soft background music matching its mood. If the description above already specifies sound or music, follow it. No voice-over unless asked.)",
  ambient: "(Sound: only natural, synchronized ambient sound of the scene — no music, no voice-over.)",
} as const;

async function runVideo(opts: {
  engine: string;
  prompt: string;
  aspectRatio: string;
  duration: string;
  audio: boolean;
  /** "music" = sound effects + soft music that fit the scene (default); "ambient" = natural sound only. */
  sound: "music" | "ambient";
  attachment: AttachmentPayload | null;
  userId: string;
}): Promise<string> {
  if (opts.engine === "runway") return runRunway(opts);
  if (opts.engine === "motion" && config.falKey) {
    // Meta Muse Video 2 (owner 2026-12-22 'connect the best once'): #1 on the Artificial Analysis text-to-video and
    // image-to-video boards in Dec 2026, video WITH sound, 4–30 s, 720p, $0.08/s; a planning model reads the prompt first,
    // so plain one-line prompts still come out cinematic. FLEX_FAL_VIDEO can switch the model (Seedance keeps its own fields).
    const model = process.env.FLEX_FAL_VIDEO?.trim() || "meta/muse-video-2";
    const seedance = model.includes("seedance");
    const secs = opts.duration === "10s" ? 10 : 5;
    const url = await pollFal(`https://queue.fal.run/${model}/${opts.attachment ? "image-to-video" : "text-to-video"}`, {
      prompt: seedance ? opts.prompt : `${opts.prompt}\n${SOUND_NOTE[opts.sound]}`,
      aspect_ratio: opts.aspectRatio,
      duration: seedance ? String(secs) : secs,
      resolution: process.env.FLEX_FAL_VIDEO_RES?.trim() || "720p",
      ...(seedance ? { generate_audio: opts.audio } : {}),
      ...(opts.attachment ? { image_url: `data:${opts.attachment.mimeType};base64,${opts.attachment.data}` } : {}),
    });
    const vid = await fetch(url);
    return saveMedia(opts.userId, "video/mp4", Buffer.from(await vid.arrayBuffer()).toString("base64"));
  }

  const prompt = opts.audio ? `${opts.prompt}\n${SOUND_NOTE[opts.sound]}` : opts.prompt;
  const input = opts.attachment
    ? [
        { type: "image" as const, mime_type: opts.attachment.mimeType, data: opts.attachment.data },
        { type: "text" as const, text: prompt },
      ]
    : prompt;

  const interaction = await ai().interactions.create(
    {
      model: VIDEO_MODEL,
      input,
      background: false,
      store: false,
      stream: false,
      response_format: {
        type: "video",
        aspect_ratio: opts.aspectRatio as "16:9" | "9:16",
        duration: opts.duration,
        resolution: opts.engine === "fast" ? "720p" : "1080p",
      },
    },
    { timeout: 6 * 60_000 }
  );
  const v = interaction.output_video;
  if (v?.data) return saveMedia(opts.userId, v.mime_type || "video/mp4", v.data);
  if (v?.uri) {
    const vid = await fetch(v.uri);
    return saveMedia(opts.userId, v.mime_type || "video/mp4", Buffer.from(await vid.arrayBuffer()).toString("base64"));
  }
  throw new Error("Video yaradılmadı. Təsviri dəyişib yenidən cəhd edin.");
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export function mediaRouter(): Router {
  const r = express.Router();

  // Public by unguessable id so <img>/<video> tags work without headers.
  r.get(
    "/media/:id",
    ah(async (req, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(404, "Tapılmadı.");
      const row = await one<{ mime_type: string; data: Buffer }>("select mime_type, data from media where id = $1", [
        req.params.id,
      ]);
      if (!row) throw new HttpError(404, "Tapılmadı.");
      res.setHeader("Content-Type", row.mime_type);
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      res.setHeader("X-Content-Type-Options", "nosniff");
      // User uploads are served from our origin: never let them run script against it.
      res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'");
      if (row.mime_type === "text/plain") res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.send(row.data);
    })
  );

  const mediaLimiter = rateLimit({ windowMs: 60_000, max: 10, key: (req) => `media:${(req as AuthedRequest).user?.id}` });

  r.post(
    "/image",
    requireUser,
    mediaLimiter,
    ah(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const s = getSettings();
      const prompt = String(req.body?.prompt ?? "").trim().slice(0, 4000);
      if (!prompt) throw new HttpError(400, "Şəkil üçün təsvir yazın.");
      const aspectRatio = IMAGE_ASPECTS.has(req.body?.aspectRatio) ? req.body.aspectRatio : "1:1";
      const studio = req.body?.engine === "studio";
      if (studio && (!s.engines.imageStudio || !config.falKey)) throw new HttpError(403, "Studio mühərriki hazırda söndürülüb.");
      if (!studio && !s.engines.imagePrimary) throw new HttpError(403, "Şəkil yaratma hazırda söndürülüb.");
      const attachment = isValidAttachment(req.body?.attachment) && isImageAttachment(req.body.attachment) ? req.body.attachment : null;

      // Screen the prompt before anything is saved, charged or sent to a model (Creem requirement; fails closed).
      const cost = s.pricing.imageCreditCost;
      // Moderation (Creem, fails closed) + credit spend: Creem wallet first, then local credits.
      // Images and video are paid features (owner 2026-12-21: weak free results would put people off Flex).
      if (!isAdminEmail(user.email) && (await planOf(user)).id === "free") throw new HttpError(403, "Şəkil və video yaratmaq ödənişli planlardadır. Planı yüksəldin: Ayarlar → Abunəlik.", "PAID_ONLY");
      const spend = await spendGeneration(user.id, cost, "image", prompt, {
        charge: (modId) => chargeCredits(user.id, cost, "image", modId),
        refund: () => refundCredits(user.id, cost, "image"),
      });
      const credits = spend.credits;
      const conv = await ensureConversation(user.id, req.body?.conversationId, prompt, req.body?.temporary === true);

      try {
        // Strongest first: GPT Image (when set up, text-only) → Meta Muse Image 2 on fal (when FAL_KEY) → Google; Studio = FLUX.2 pro.
        let img: { mimeType: string; base64: string; caption: string };
        let used: { kind: "image" | "image_studio" | "image_openai"; model: string };
        if (studio) {
          img = await generateStudioImage(prompt, aspectRatio);
          used = { kind: "image_studio", model: process.env.FLEX_FAL_IMAGE?.trim() || "fal-ai/flux-2-pro" };
        } else if (!attachment && openaiImageReady()) {
          try {
            const o = await generateOpenAIImage(prompt, aspectRatio);
            img = o;
            used = { kind: "image_openai", model: o.model };
          } catch (e) {
            console.warn("[image] OpenAI failed, Google takes over:", (e as Error).message);
            recordError("şəkil-openai", e);
            img = await generatePrimaryImage(prompt, aspectRatio, attachment);
            used = { kind: "image", model: IMAGE_MODEL };
          }
        } else if (!attachment && config.falKey && s.engines.imageStudio !== false) {
          try {
            img = await generateMuseImage(prompt, aspectRatio);
            used = { kind: "image_studio", model: MUSE_IMAGE() };
          } catch (e) {
            console.warn("[image] Muse Image failed, Google takes over:", (e as Error).message);
            recordError("şəkil-muse", e);
            img = await generatePrimaryImage(prompt, aspectRatio, attachment);
            used = { kind: "image", model: IMAGE_MODEL };
          }
        } else {
          img = await generatePrimaryImage(prompt, aspectRatio, attachment);
          used = { kind: "image", model: IMAGE_MODEL };
        }
        recordAiUsage({ kind: used.kind, model: used.model, units: 1, userId: user.id });
        const mediaUrl = await saveMedia(user.id, img.mimeType, markAiGenerated(img.mimeType, img.base64));
        await addMessage(conv.id, { role: "user", content: prompt, meta: { mode: "image", aspectRatio } });
        const msg = await addMessage(conv.id, {
          role: "assistant",
          kind: "image",
          content: img.caption.trim(),
          mediaUrl,
          meta: { aspectRatio },
        });
        res.json({ conversationId: conv.id, title: conv.title, message: msg, credits });
      } catch (err) {
        recordError("şəkil", err);
        await spend.refund();
        const e = toUserError(err);
        throw new HttpError(e.status, err instanceof Error && !e.code ? err.message : e.message, e.code);
      }
    })
  );

  r.post(
    "/video",
    requireUser,
    mediaLimiter,
    ah(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const s = getSettings();
      const prompt = String(req.body?.prompt ?? "").trim().slice(0, 4000);
      if (!prompt) throw new HttpError(400, "Video üçün təsvir yazın.");
      // "auto" (default): the strongest engine that is switched on; if it fails, the next one takes over (owner 2026-12-21).
      // Order: Motion (Meta Muse Video 2 via fal — #1 ranked, with sound) → Cinema (Google, 1080p) → Runway Gen-4.5.
      const engine: string = VIDEO_ENGINES.has(req.body?.engine) ? req.body.engine : "auto";
      const available = {
        runway: s.engines.videoRunway && Boolean(config.runwayKey),
        cinema: s.engines.videoCinema,
        motion: s.engines.videoMotion && Boolean(config.falKey),
        fast: s.engines.videoFast,
      };
      const chain = engine === "auto" ? (["motion", "cinema", "runway"] as const).filter((e) => available[e]) : [engine];
      const enabled = engine === "auto" ? chain.length > 0 : engine === "motion" ? s.engines.videoMotion : available[engine as "cinema"];
      if (!enabled) throw new HttpError(403, "Bu video mühərriki hazırda söndürülüb.");

      const running = [...jobs.values()].filter((j) => j.userId === user.id && j.status === "running").length;
      if (running >= 2) throw new HttpError(429, "Eyni anda ən çox 2 video hazırlana bilər.");

      const opts = {
        engine,
        prompt,
        aspectRatio: VIDEO_ASPECTS.has(req.body?.aspectRatio) ? req.body.aspectRatio : "16:9",
        duration: VIDEO_DURATIONS.has(req.body?.duration) ? req.body.duration : "5s",
        // Every video gets sound that fits it (owner 2026-12-22): soft music + effects unless "natural sound only".
        audio: req.body?.audio !== false,
        sound: (req.body?.sound === "ambient" ? "ambient" : "music") as "music" | "ambient",
        attachment: isValidAttachment(req.body?.attachment) && isImageAttachment(req.body.attachment) ? req.body.attachment : null,
        userId: user.id,
      };

      // Prices are per 5 seconds; a 10-second clip costs double (provider bills per second). Auto = the Cinema price.
      const cost = (engine === "runway" ? s.pricing.runwayVideoCreditCost : s.pricing.videoCreditCost) * (opts.duration === "10s" ? 2 : 1);
      // Images and video are paid features (owner 2026-12-21: weak free results would put people off Flex).
      if (!isAdminEmail(user.email) && (await planOf(user)).id === "free") throw new HttpError(403, "Şəkil və video yaratmaq ödənişli planlardadır. Planı yüksəldin: Ayarlar → Abunəlik.", "PAID_ONLY");
      const spend = await spendGeneration(user.id, cost, "video", prompt, {
        charge: (modId) => chargeCredits(user.id, cost, "video", modId),
        refund: () => refundCredits(user.id, cost, "video"),
      });
      const credits = spend.credits;
      const conv = await ensureConversation(user.id, req.body?.conversationId, prompt, req.body?.temporary === true);
      await addMessage(conv.id, { role: "user", content: prompt, meta: { mode: "video", engine } });

      const job: VideoJob = { id: crypto.randomUUID(), userId: user.id, status: "running", createdAt: Date.now() };
      jobs.set(job.id, job);
      await q("insert into video_jobs (id, user_id, cost, via) values ($1, $2, $3, $4)", [job.id, user.id, isAdminEmail(user.email) ? 0 : cost, spend.via]).catch(() => {});

      // Try each engine of the chain in turn; the first that delivers a video wins.
      const runChain = async (): Promise<{ mediaUrl: string; used: string }> => {
        let last: unknown = null;
        for (const e of chain) {
          try {
            return { mediaUrl: await runVideo({ ...opts, engine: e }), used: e };
          } catch (err) {
            last = err;
            if (chain.length > 1) {
              console.warn(`[video] ${e} failed, trying the next engine:`, (err as Error)?.message);
              recordError(`video-${e}`, err);
            }
          }
        }
        throw last ?? new Error("Video yaradılmadı.");
      };
      runChain()
        .then(async ({ mediaUrl, used }) => {
          const secs = parseInt(String(opts.duration), 10) || 5;
          recordAiUsage({
            kind: used === "runway" ? "video_runway" : used === "motion" && config.falKey ? "video_fal" : "video_veo",
            model: used,
            units: used === "runway" ? (opts.duration === "10s" ? 10 : 5) : secs,
            userId: user.id,
          });
          const msg = await addMessage(conv.id, { role: "assistant", kind: "video", content: "", mediaUrl, meta: { engine: used } });
          Object.assign(job, { status: "done", mediaUrl, messageId: msg.id });
          await q("update video_jobs set status = 'done', media_url = $2, message_id = $3 where id = $1", [job.id, mediaUrl, msg.id]).catch(() => {});
          void notify(user.id, "🎬 Video hazırdır", prompt.slice(0, 120), `/#/c/${conv.id}`);
        })
        .catch(async (err) => {
          recordError("video", err);
          await spend.refund().catch(() => {});
          job.status = "failed";
          job.error = toUserError(err).message;
          // Admins see the provider's own reason so a failure can be diagnosed from the phone (no secrets in it).
          if (isAdminEmail(user.email)) job.error += ` [${errorText(err).replace(/AIza[\w-]{20,}/g, "***").slice(0, 400)}]`;
          await q("update video_jobs set status = 'failed', error = $2 where id = $1", [job.id, job.error]).catch(() => {});
        });

      res.status(202).json({ jobId: job.id, conversationId: conv.id, title: conv.title, credits });
    })
  );

  r.get(
    "/video/:jobId",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const job = jobs.get(req.params.jobId);
      if (job && job.userId === req.user!.id) return void res.json({ status: job.status, mediaUrl: job.mediaUrl, messageId: job.messageId, error: job.error });
      // Not in memory (server restarted): the saved row tells how it ended.
      if (!UUID_RE.test(req.params.jobId)) throw new HttpError(404, "İş tapılmadı.");
      const row = await one<{ status: string; media_url: string | null; message_id: string | null; error: string | null }>(
        "select status, media_url, message_id, error from video_jobs where id = $1 and user_id = $2",
        [req.params.jobId, req.user!.id]
      );
      if (!row) throw new HttpError(404, "İş tapılmadı.");
      res.json({ status: row.status, mediaUrl: row.media_url ?? undefined, messageId: row.message_id ?? undefined, error: row.error ?? undefined });
    })
  );

  return r;
}

/** On boot: videos that were still being made when the server stopped can't be resumed — mark them failed and give
 *  the credits back, so nobody pays for a video they never got (owner 2026-12-22). */
export async function recoverVideoJobs(bootAt: Date): Promise<void> {
  const rows = await q<{ id: string; user_id: string; cost: number; via: string }>(
    "update video_jobs set status = 'failed', error = $1 where status = 'running' and created_at < $2 returning id, user_id, cost, via",
    ["Server yeniləndi, video yarımçıq qaldı. Kredit geri qaytarıldı — yenidən cəhd edin.", bootAt.toISOString()]
  ).catch(() => []);
  for (const r of rows) {
    if (r.cost > 0 && r.via === "local") await refundCredits(r.user_id, r.cost, "video").catch(() => {});
    else if (r.cost > 0) recordError("video-kredit", new Error(`Creem wallet: ${r.cost} credits to return manually to user ${r.user_id} (job ${r.id})`));
  }
  if (rows.length) console.log(`[video] ${rows.length} unfinished job(s) closed after restart`);
  await q("delete from video_jobs where created_at < now() - interval '30 days'").catch(() => {});
}
