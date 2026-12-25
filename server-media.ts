import { telegramVideoDone, telegramVideoFailed } from "./server-telegram.ts";
import crypto from "crypto";
import { markAiGenerated } from "./lib-aimark.ts";
import express from "express";
import type { Router } from "express";
import { ai, CHAT_MODELS, errorText, IMAGE_MODEL, isRetryable, LANGUAGE_NAMES, modelAttempts, sleep, toUserError, VIDEO_MODEL } from "./server-ai.ts";
import { requireAdmin, requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { config, isAdminEmail } from "./server-config.ts";
import { assertDailyMessages, planOf } from "./server-billing.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError, isValidAttachment, rateLimit, UUID_RE, isImageAttachment } from "./server-http.ts";
import type { AttachmentPayload } from "./server-http.ts";
import { getSettings } from "./server-settings.ts";
import { moderatePrompt, spendGeneration } from "./server-creem.ts";
import { addMessage, chargeCredits, ensureConversation, getMediaRow, refundCredits, saveMedia, setMediaData } from "./server-store.ts";
import { recordError } from "./server-system.ts";
import { notify } from "./server-push.ts";
import { recordAiUsage } from "./server-costs.ts";
import { guessCategory } from "./lib-showcase.ts";
import { ensurePoster } from "./server-growth.ts";
import { rewardRemix } from "./server-rewards.ts";
import { castPrompt, castRefs } from "./server-cast.ts";
import { concatClips, faststart, lastFrame, needsFaststart, probeClip, subtitleLines, voiceOver } from "./server-videotools.ts";
import { isVoiceName, synthLines } from "./server-tts.ts";
import nodePath from "node:path";

const IMAGE_ASPECTS = new Set(["1:1", "16:9", "9:16", "4:3", "3:4"]);
const VIDEO_ASPECTS = new Set(["16:9", "9:16"]);
const VIDEO_DURATIONS = new Set(["5s", "10s"]);
const VIDEO_ENGINES = new Set(["auto", "runway", "cinema", "motion", "fast"]);

// ---------------------------------------------------------------------------
// Image generation
// ---------------------------------------------------------------------------

async function generatePrimaryImage(prompt: string, aspectRatio: string, attachment: AttachmentPayload | null, refs: AttachmentPayload[] = []) {
  const parts: Array<{ text: string } | { inlineData: AttachmentPayload }> = [];
  // the user's own people first (Photo 1, Photo 2 … in castPrompt), then an attached photo to edit
  for (const r of refs) parts.push({ inlineData: r });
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
/** Narrator price (manual 'Diktor səsi' AND the automatic narrator from Explore/composer) — module level so both see it. */
const VOICEOVER_CREDITS = 2;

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

async function saveFalVideo(userId: string, url: string): Promise<string> {
  const vid = await fetch(url);
  if (!vid.ok) throw new Error(`Motion download ${vid.status}`);
  return saveMedia(userId, "video/mp4", Buffer.from(await vid.arrayBuffer()).toString("base64"));
}

const falHeaders = () => ({ Authorization: `Key ${config.falKey}`, "Content-Type": "application/json" });
const isFal = (u?: string) => !!u && /^https:\/\/([a-z0-9-]+\.)*fal\.(run|ai)\//i.test(u);

/** Wait for a queued fal job. Its status/response URLs live at fal, so a job can be picked up again after a restart. */
export async function waitFal(statusUrl: string, responseUrl: string, maxMs = 10 * 60_000): Promise<string> {
  if (!isFal(statusUrl) || !isFal(responseUrl)) throw new Error("Unexpected queue response.");
  const headers = falHeaders();
  const deadline = Date.now() + maxMs; // video models can take several minutes
  let misses = 0;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 4000));
    const st = await fetch(statusUrl, { headers }).catch(() => null);
    if (!st?.ok) {
      if (++misses > 30) break;
      continue;
    }
    const { status } = (await st.json()) as { status?: string };
    if (status === "COMPLETED") {
      const resp = await fetch(responseUrl, { headers });
      const out = (await resp.json().catch(() => ({}))) as { video?: { url?: string }; detail?: unknown };
      if (out.video?.url) return out.video.url;
      throw new Error(`Motion engine: ${JSON.stringify(out.detail ?? out).slice(0, 300)}`);
    }
    if (status === "CANCELLED" || status === "CANCELED") throw new Error("cancelled");
    if (status === "FAILED" || status === "ERROR") {
      const resp = await fetch(responseUrl, { headers }).catch(() => null);
      const body = resp ? await resp.text().catch(() => "") : "";
      throw new Error(`Motion engine failed: ${body.slice(0, 300)}`);
    }
  }
  throw new Error("Video yaradılmadı.");
}

async function pollFal(queueUrl: string, payload: object, onQueued?: (statusUrl: string, responseUrl: string) => Promise<void>): Promise<string> {
  const submit = await fetch(queueUrl, { method: "POST", headers: falHeaders(), body: JSON.stringify(payload) });
  if (!submit.ok) throw new Error(`Motion engine ${submit.status}: ${(await submit.text().catch(() => "")).slice(0, 300)}`);
  const s = (await submit.json()) as { status_url?: string; response_url?: string; video?: { url?: string } };
  if (s.video?.url) return s.video.url;
  if (!isFal(s.status_url) || !isFal(s.response_url)) throw new Error("Unexpected queue response.");
  await onQueued?.(s.status_url!, s.response_url!).catch(() => {});
  return waitFal(s.status_url!, s.response_url!);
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
  /** Called once fal has queued the job (saved so the job survives a restart). */
  onQueued?: (statusUrl: string, responseUrl: string) => Promise<void>;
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
    }, opts.onQueued);
    return saveFalVideo(opts.userId, url);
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

// ---- media cache (≈160 MB, least recently used out) ----
const MEDIA_CACHE_MAX = 160 * 1024 * 1024;
const mediaCache = new Map<string, { mime_type: string; data: Buffer }>();
let mediaCacheBytes = 0;
const mediaLoading = new Map<string, Promise<{ mime_type: string; data: Buffer } | null>>();

function cachePut(id: string, row: { mime_type: string; data: Buffer }) {
  if (row.data.length > 40 * 1024 * 1024) return;
  mediaCache.set(id, row);
  mediaCacheBytes += row.data.length;
  for (const [k, v] of mediaCache) {
    if (mediaCacheBytes <= MEDIA_CACHE_MAX) break;
    mediaCache.delete(k);
    mediaCacheBytes -= v.data.length;
  }
}

function loadMedia(id: string) {
  const hit = mediaCache.get(id);
  if (hit) {
    mediaCache.delete(id);
    mediaCache.set(id, hit); // most recent last
    return Promise.resolve(hit);
  }
  let p = mediaLoading.get(id);
  if (!p) {
    p = (async () => {
      const row = await getMediaRow(id);
      if (!row) return null;
      if (row.mime_type === "video/mp4" && needsFaststart(row.data)) {
        try {
          row.data = await faststart(row.data);
          await setMediaData(id, row.data);
        } catch (e) {
          console.warn("[media] faststart failed:", (e as Error).message);
        }
      }
      cachePut(id, row);
      return row;
    })().finally(() => mediaLoading.delete(id));
    mediaLoading.set(id, p);
  }
  return p;
}

/** The stored bytes of a Flex media URL (feed moderation). */
export async function mediaBytesOfUrl(url: string): Promise<Buffer | null> {
  const id = mediaIdOf(url);
  if (!id) return null;
  return (await loadMedia(id))?.data ?? null;
}

/** Gallery videos: fix + cache + poster in the background, once per process (first visitor doesn't wait). */
const warmed = new Set<string>();
export function warmMedia(url: string) {
  const id = mediaIdOf(url);
  if (!id || warmed.has(id)) return;
  warmed.add(id);
  void loadMedia(id).then(() => ensurePoster(id)).catch(() => warmed.delete(id));
}


// ---------------------------------------------------------------------------
// Image tools like fal's (owner 2026-12-23 'faldakı bizdə olmayanları əlavə et'): remove background, upscale,
// expand the frame, virtual try-on. All run on fal, screened by Creem moderation and paid in credits like images.
// ---------------------------------------------------------------------------

export const IMAGE_TOOLS = {
  bg: { endpoint: () => process.env.FLEX_FAL_BG?.trim() || "fal-ai/birefnet/v2", credits: 1, label: "Fonu sil", usd: 0.005 },
  upscale: { endpoint: () => process.env.FLEX_FAL_UPSCALE?.trim() || "fal-ai/seedvr/upscale/image", credits: 2, label: "Keyfiyyəti artır (HD)", usd: 0.02 },
  expand: { endpoint: () => process.env.FLEX_FAL_EXPAND?.trim() || "pixelcut/expand", credits: 2, label: "Kadrı genişlət", usd: 0.02 },
  tryon: { endpoint: () => process.env.FLEX_FAL_TRYON?.trim() || "fal-ai/fashn/tryon/v1.6", credits: 6, label: "Paltarı geyin", usd: 0.075 },
} as const;
export type ImageTool = keyof typeof IMAGE_TOOLS;

/** Width × height from PNG / JPEG / WebP bytes (no image library needed). */
export function imageSize(b: Buffer): { w: number; h: number } | null {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b.length > 30 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") {
    const kind = b.toString("ascii", 12, 16);
    if (kind === "VP8X") return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
    if (kind === "VP8 ") return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
    if (kind === "VP8L") {
      const n = b.readUInt32LE(21);
      return { w: 1 + (n & 0x3fff), h: 1 + ((n >> 14) & 0x3fff) };
    }
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1];
      const len = b.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
      i += 2 + len;
    }
  }
  return null;
}

const sniffMime = (b: Buffer) => (b[0] === 0x89 ? "image/png" : b[0] === 0xff ? "image/jpeg" : b.toString("ascii", 8, 12) === "WEBP" ? "image/webp" : "image/png");

/** Runs one image tool on fal and returns the new picture (re-hosted, so links never expire). */
async function runImageTool(tool: ImageTool, src: Buffer, extra: { garment?: Buffer; target?: string }): Promise<{ mimeType: string; base64: string }> {
  const dataUri = (b: Buffer) => `data:${sniffMime(b)};base64,${b.toString("base64")}`;
  let body: Record<string, unknown>;
  if (tool === "bg") body = { image_url: dataUri(src) };
  else if (tool === "upscale") body = { image_url: dataUri(src) };
  else if (tool === "tryon") body = { model_image: dataUri(src), garment_image: dataUri(extra.garment!), category: "auto", mode: "balanced" };
  else {
    // expand: grow the canvas to the target shape (16:9 / 9:16 / 1:1 / 4:5), new space split evenly on both sides
    const size = imageSize(src);
    if (!size) throw new Error("Şəklin ölçüsü oxunmadı.");
    const [tw, th] = (extra.target ?? "16:9").split(":").map(Number);
    let left = 0, right = 0, top = 0, bottom = 0;
    if (size.w / size.h < tw / th) {
      const add = Math.round((size.h * tw) / th) - size.w;
      left = Math.floor(add / 2);
      right = add - left;
    } else {
      const add = Math.round((size.w * th) / tw) - size.h;
      top = Math.floor(add / 2);
      bottom = add - top;
    }
    if (left + right + top + bottom < 8) {
      // already that shape → zoom out evenly by 25 %
      left = right = Math.round(size.w * 0.125);
      top = bottom = Math.round(size.h * 0.125);
    }
    body = { image_url: dataUri(src), left, right, top, bottom };
  }
  const res = await fetch(`https://fal.run/${IMAGE_TOOLS[tool].endpoint()}`, {
    method: "POST",
    headers: { Authorization: `Key ${config.falKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(170_000),
  });
  if (!res.ok) throw new Error(`fal ${tool} ${res.status}: ${(await res.text().catch(() => "")).slice(0, 240)}`);
  const data = (await res.json()) as { image?: { url?: string }; images?: Array<{ url?: string }> };
  const url = data.image?.url ?? data.images?.[0]?.url;
  if (!url) throw new Error("Alət şəkil qaytarmadı.");
  const img = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!img.ok) throw new Error(`fal result ${img.status}`);
  const buf = Buffer.from(await img.arrayBuffer());
  return { mimeType: img.headers.get("content-type")?.split(";")[0] || sniffMime(buf), base64: buf.toString("base64") };
}

export function mediaRouter(): Router {
  const r = express.Router();

  // Public by unguessable id so <img>/<video> tags work without headers.
  // Fast video start (owner 2026-12-22 'videolar çox gec açılır'): byte ranges (iPhone asks for them and otherwise
  // waits for the whole file), a small in-memory cache so the database isn't read for every range, ETag/304, and
  // old MP4s with the index at the end are fixed once (faststart, stored back).
  r.get(
    "/media/:id",
    ah(async (req, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(404, "Tapılmadı.");
      const row = await loadMedia(req.params.id);
      if (!row) throw new HttpError(404, "Tapılmadı.");
      const etag = `"${req.params.id}"`;
      res.setHeader("Content-Type", row.mime_type === "text/plain" ? "text/plain; charset=utf-8" : row.mime_type);
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      res.setHeader("ETag", etag);
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("X-Content-Type-Options", "nosniff");
      // User uploads are served from our origin: never let them run script against it.
      res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'");
      if (req.headers["if-none-match"] === etag) return void res.status(304).end();
      const total = row.data.length;
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
      if (m && (m[1] || m[2])) {
        let start = m[1] ? Number(m[1]) : Math.max(0, total - Number(m[2]));
        let end = m[1] && m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
        if (start >= total || start > end) {
          res.setHeader("Content-Range", `bytes */${total}`);
          return void res.status(416).end();
        }
        res.status(206);
        res.setHeader("Content-Range", `bytes ${start}-${end}/${total}`);
        res.setHeader("Content-Length", String(end - start + 1));
        return void res.end(req.method === "HEAD" ? undefined : row.data.subarray(start, end + 1));
      }
      res.setHeader("Content-Length", String(total));
      res.end(req.method === "HEAD" ? undefined : row.data);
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
      // "Personajlarım": the user's own people (picked, or named in the prompt) → reference photos for the image model
      const cast = studio ? [] : await castRefs(user.id, req.body?.cast, prompt);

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

      // The user pressed Stop (the request was closed): don't save the picture, give the credits back.
      let gone = false;
      res.on("close", () => {
        if (!res.writableEnded) gone = true;
      });
      try {
        // Strongest first: GPT Image (when set up, text-only) → Meta Muse Image 2 on fal (when FAL_KEY) → Google; Studio = FLUX.2 pro.
        let img: { mimeType: string; base64: string; caption: string };
        let used: { kind: "image" | "image_studio" | "image_openai"; model: string };
        if (studio) {
          img = await generateStudioImage(prompt, aspectRatio);
          used = { kind: "image_studio", model: process.env.FLEX_FAL_IMAGE?.trim() || "fal-ai/flux-2-pro" };
        } else if (cast.length) {
          // the image model that takes several reference photos at once keeps the user's faces
          img = await generatePrimaryImage(castPrompt(cast, prompt, false), aspectRatio, attachment, cast.map((c) => c.attachment));
          used = { kind: "image", model: IMAGE_MODEL };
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
        if (gone) {
          await spend.refund().catch(() => {});
          return;
        }
        const mediaUrl = await saveMedia(user.id, img.mimeType, markAiGenerated(img.mimeType, img.base64));
        await addMessage(conv.id, { role: "user", content: prompt, meta: { mode: "image", aspectRatio, ...(cast.length ? { cast: cast.map((c) => c.name) } : {}) } });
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
        await spend.refund().catch((e) => recordError("şəkil-kredit", e));
        const e = toUserError(err);
        throw new HttpError(e.status, err instanceof Error && !e.code ? err.message : e.message, e.code);
      }
    })
  );

  // Image tools (see IMAGE_TOOLS): source = a picture of this user (/api/media/<id>), try-on also needs a garment photo.
  r.post(
    "/image-tool",
    requireUser,
    mediaLimiter,
    ah(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const tool = String(req.body?.tool ?? "") as ImageTool;
      if (!(tool in IMAGE_TOOLS)) throw new HttpError(400, "Yanlış sorğu.");
      if (!config.falKey) throw new HttpError(403, "Bu alət hazırda söndürülüb.");
      if (!isAdminEmail(user.email) && (await planOf(user)).id === "free") throw new HttpError(403, "Şəkil və video yaratmaq ödənişli planlardadır. Planı yüksəldin: Ayarlar → Abunəlik.", "PAID_ONLY");
      const srcId = mediaIdOf(String(req.body?.source ?? ""));
      const owned = srcId ? await one<{ id: string }>("select id from media where id = $1 and user_id = $2", [srcId, user.id]) : null;
      if (!owned) throw new HttpError(404, "Şəkil tapılmadı.");
      const src = (await loadMedia(srcId!))?.data;
      if (!src || src.length > 12 * 1024 * 1024) throw new HttpError(400, "Şəkil çox böyükdür.");
      let garment: Buffer | undefined;
      if (tool === "tryon") {
        const g = req.body?.garment as { mimeType?: string; data?: string } | undefined;
        if (!g?.data || !/^image\/(jpeg|png|webp)$/.test(String(g.mimeType))) throw new HttpError(400, "Paltarın şəklini seçin.");
        garment = Buffer.from(String(g.data), "base64");
        if (garment.length > 6 * 1024 * 1024) throw new HttpError(400, "Şəkil çox böyükdür.");
      }
      const target = ["16:9", "9:16", "1:1", "4:5"].includes(req.body?.target) ? String(req.body.target) : "16:9";
      const def = IMAGE_TOOLS[tool];
      // Creem moderation (fails closed) + credit spend, exactly like a normal image
      const spend = await spendGeneration(user.id, def.credits, "image", `Image tool: ${def.label}`, {
        charge: (modId) => chargeCredits(user.id, def.credits, "image", modId),
        refund: () => refundCredits(user.id, def.credits, "image"),
      });
      const conv = await ensureConversation(user.id, req.body?.conversationId, def.label, req.body?.temporary === true);
      try {
        const out = await runImageTool(tool, src, { garment, target });
        recordAiUsage({ kind: "image_studio", model: def.endpoint(), units: 1, userId: user.id });
        const buf = Buffer.from(out.base64, "base64");
        const size = imageSize(buf);
        const mediaUrl = await saveMedia(user.id, out.mimeType, markAiGenerated(out.mimeType, out.base64));
        await addMessage(conv.id, { role: "user", content: String(req.body?.label ?? "").trim().slice(0, 60) || def.label, meta: { mode: "image", tool, ...(tool === "expand" ? { target } : {}) } });
        const msg = await addMessage(conv.id, {
          role: "assistant",
          kind: "image",
          content: "",
          mediaUrl,
          meta: { ...(size ? { aspectRatio: `${size.w}:${size.h}` } : {}), tool },
        });
        res.json({ conversationId: conv.id, title: conv.title, message: msg, credits: spend.credits });
      } catch (err) {
        recordError(`şəkil-alət-${tool}`, err);
        await spend.refund().catch((e) => recordError("şəkil-kredit", e));
        const e = toUserError(err);
        throw new HttpError(e.status, err instanceof Error && !e.code ? "Alət işləmədi, kreditlər geri qaytarıldı. Bir az sonra yenidən cəhd edin." : e.message, e.code);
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
      // Order: Motion (Meta Muse Video 2 via fal — #1 ranked, with sound) → Runway Gen-4.5 → refund. Google (Cinema,
      // ≈ $2 / 5 s) is in the auto chain ONLY when Motion is off (then auto is charged the Cinema price) — the
      // 30-credit auto price (owner 2026-12-25) is sized for Muse/Runway; Google stays available when picked by hand.
      const engine: string = VIDEO_ENGINES.has(req.body?.engine) ? req.body.engine : "auto";
      const available = {
        runway: s.engines.videoRunway && Boolean(config.runwayKey),
        cinema: s.engines.videoCinema,
        motion: s.engines.videoMotion && Boolean(config.falKey),
        fast: s.engines.videoFast,
      };
      const chain =
        engine === "auto"
          ? (available.motion ? (["motion", "runway"] as const) : (["cinema", "runway"] as const)).filter((e) => available[e])
          : [engine];
      const googleFirst = chain[0] === "cinema" || chain[0] === "fast";
      const enabled = engine === "auto" ? chain.length > 0 : engine === "motion" ? s.engines.videoMotion : available[engine as "cinema"];
      if (!enabled) throw new HttpError(403, "Bu video mühərriki hazırda söndürülüb.");

      const running = [...jobs.values()].filter((j) => j.userId === user.id && j.status === "running").length;
      if (running >= MAX_QUEUED) throw new HttpError(429, `Eyni anda ən çox ${MAX_QUEUED} video hazırlana bilər.`);

      const opts = {
        engine,
        prompt,
        aspectRatio: VIDEO_ASPECTS.has(req.body?.aspectRatio) ? req.body.aspectRatio : "16:9",
        duration: VIDEO_DURATIONS.has(req.body?.duration) ? req.body.duration : "5s",
        // Every video gets sound that fits it (owner 2026-12-22): soft music + effects unless "natural sound only".
        audio: req.body?.audio !== false,
        sound: (req.body?.sound === "ambient" ? "ambient" : "music") as "music" | "ambient",
        attachment: (isValidAttachment(req.body?.attachment) && isImageAttachment(req.body.attachment) ? req.body.attachment : null) as AttachmentPayload | null,
        userId: user.id,
      };
      // "Personajlarım": with the user's own people the video starts from a still made with their faces
      const cast = await castRefs(user.id, req.body?.cast, prompt);
      const narration = parseNarration(req.body?.narration);

      // Prices are per 5 seconds; a 10-second clip costs double (provider bills per second). Auto = the video price
      // (Muse/Runway); Google (picked by hand, or auto while Motion is off) = the Cinema price.
      // With people from "Personajlarım" the opening still is one extra picture (image price on top).
      const per5 = engine === "runway" ? s.pricing.runwayVideoCreditCost : googleFirst ? s.pricing.cinemaVideoCreditCost : s.pricing.videoCreditCost;
      const cost = per5 * (opts.duration === "10s" ? 2 : 1) + (cast.length ? s.pricing.imageCreditCost : 0);
      // Images and video are paid features (owner 2026-12-21: weak free results would put people off Flex).
      if (!isAdminEmail(user.email) && (await planOf(user)).id === "free") throw new HttpError(403, "Şəkil və video yaratmaq ödənişli planlardadır. Planı yüksəldin: Ayarlar → Abunəlik.", "PAID_ONLY");
      const spend = await spendGeneration(user.id, cost, "video", prompt, {
        charge: (modId) => chargeCredits(user.id, cost, "video", modId),
        refund: () => refundCredits(user.id, cost, "video"),
      });
      const credits = spend.credits;
      const conv = await ensureConversation(user.id, req.body?.conversationId, prompt, req.body?.temporary === true);
      await addMessage(conv.id, { role: "user", content: prompt, meta: { mode: "video", engine, ...(cast.length ? { cast: cast.map((c) => c.name) } : {}) } });

      const job: VideoJob = { id: crypto.randomUUID(), userId: user.id, status: "running", createdAt: Date.now() };
      jobs.set(job.id, job);
      jobRefunds.set(job.id, () => spend.refund());
      const secs = opts.duration === "10s" ? 10 : 5;
      await q(
        "insert into video_jobs (id, user_id, cost, via, conversation_id, prompt, secs, aspect, narration) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        [job.id, user.id, isAdminEmail(user.email) ? 0 : cost, spend.via, conv.id, prompt.slice(0, 500), secs, opts.aspectRatio, narration ? JSON.stringify(narration) : null]
      ).catch(() => {});
      const ctx: JobCtx = { id: job.id, userId: user.id, email: user.email, convId: conv.id, prompt, secs, extendSrc: null, aspect: opts.aspectRatio, narration };

      // Try each engine of the chain in turn; the first that delivers a video wins.
      const runChain = async (): Promise<{ mediaUrl: string; used: string }> => {
        let last: unknown = null;
        if (cast.length) {
          // opening frame with the user's people (their attached photo, if any, is used as the place/scene)
          const still = await generatePrimaryImage(castPrompt(cast, prompt, true), opts.aspectRatio, opts.attachment, cast.map((c) => c.attachment));
          recordAiUsage({ kind: "image", model: IMAGE_MODEL, units: 1, userId: user.id });
          opts.attachment = { mimeType: still.mimeType, data: still.base64 };
          opts.prompt = `${prompt}\nKeep the people exactly as they look in the first frame (same faces) for the whole video.`;
        }
        for (const e of chain) {
          if (cancelledJobs.has(job.id)) throw new Error("cancelled");
          try {
            return { mediaUrl: await runVideo({ ...opts, engine: e, onQueued: (st, rs) => saveQueued(job.id, st, rs) }), used: e };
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
      withSlot(user.id, runChain)
        .then(async ({ mediaUrl, used }) => {
          // Another instance (after a deploy) may already have picked this job up — only one finishes it.
          if (!(await claimJob(job.id, "running"))) return void jobs.delete(job.id);
          const done = await completeJob(ctx, mediaUrl, used, opts.duration);
          Object.assign(job, { status: "done", mediaUrl: done.mediaUrl, messageId: done.messageId });
        })
        .catch(async (err) => {
          job.status = "failed";
          if (cancelledJobs.has(job.id)) return void (job.error = "Video dayandırıldı.");
          job.error = failText(err, user.email);
          await failJob(job.id, job.error, "running", () => spend.refund());
        });

      res.status(202).json({ jobId: job.id, conversationId: conv.id, title: conv.title, credits });
    })
  );

  // Extend a finished video (owner 2026-12-22 'videonun arxasına əlavə'): its last frame starts a new Motion clip
  // (Muse Video 2 image-to-video) that continues the scene; the two parts are joined into one video (≤ 30 s in total).
  // ---- NARRATOR + SUBTITLES (owner 2026-12-24 'diktor səsi — problemsiz, universal') -------------------------------
  // A finished video of THIS user + the words to say → a NEW video message with the spoken voice (one of the 8 Flex
  // voices) laid over it, the clip's own sound kept softly underneath (or replaced) and burned-in subtitles timed per
  // line. The original stays. Text is screened by Creem moderation and costs VOICEOVER_CREDITS (refunded on failure).
  const ownVideo = async (userId: string, messageId: string) => {
    if (!UUID_RE.test(messageId)) throw new HttpError(400, "Yanlış sorğu.");
    const src = await one<{ media_url: string | null; conversation_id: string; created_at: string; plain: string | null }>(
      `select m.media_url, m.conversation_id, m.created_at, m.meta->>'plainUrl' as plain from messages m join conversations c on c.id = m.conversation_id
        where m.id = $1 and c.user_id = $2 and m.role = 'assistant' and m.kind = 'video'`,
      [messageId, userId]
    );
    // a video narrated at creation keeps its clean clip — a new narration starts from that, not over the old voice
    const srcId = src?.plain ? mediaIdOf(src.plain) : src?.media_url ? mediaIdOf(src.media_url) : null;
    const bytes = srcId ? await mediaBytes(srcId) : null;
    if (!src || !bytes) throw new HttpError(404, "Video tapılmadı.");
    return { ...src, bytes };
  };
  const promptBefore = async (convId: string, at: string) =>
    (await one<{ content: string }>(`select content from messages where conversation_id = $1 and role = 'user' and created_at <= $2 order by created_at desc limit 1`, [convId, at]))?.content ?? "";

  r.post(
    "/video/voiceover/script",
    requireUser,
    mediaLimiter,
    ah(async (req: AuthedRequest, res) => {
      const user = req.user!;
      await assertDailyMessages(user);
      const src = await ownVideo(user.id, String(req.body?.messageId ?? ""));
      const info = await probeClip(src.bytes);
      const lang = /^[a-z]{2}$/.test(String(req.body?.lang ?? "")) ? String(req.body.lang) : "az";
      const langName = (LANGUAGE_NAMES as Record<string, string>)[lang] ?? lang;
      const words = Math.max(6, Math.round(Math.min(info.duration, 30) * 2.3));
      const scene = (await promptBefore(src.conversation_id, src.created_at)).slice(0, 1200);
      const style = String(req.body?.style ?? "").trim().slice(0, 200);
      const prompt =
        `Write a voice-over narration in ${langName} for a ${Math.round(info.duration)}-second video.\n` +
        `The video shows: ${scene || "(no description)"}\n` +
        (style ? `Style the user wants: ${style}\n` : "") +
        `About ${words} words so it fits the video when read at a natural pace. Short, natural spoken sentences that fit what is on screen. ` +
        `No stage directions, no speaker names, no quotes, no emoji, no hashtags. Output ONLY the narration text.`;
      let text = "";
      for (const model of modelAttempts(CHAT_MODELS["flex-flash"].id)) {
        try {
          const g = await ai().models.generateContent({ model, contents: [{ role: "user", parts: [{ text: prompt }] }], config: { temperature: 0.8, abortSignal: AbortSignal.timeout(30_000) } });
          const u = g.usageMetadata;
          recordAiUsage({ kind: "chat", model, input: u?.promptTokenCount ?? 0, output: u?.candidatesTokenCount ?? 0, userId: user.id });
          text = String(g.text ?? "").replace(/^["'«»\s]+|["'«»\s]+$/g, "").trim();
          if (text) break;
        } catch (err) {
          if (!isRetryable(err)) {
            recordError("diktor-mətn", err);
            break;
          }
        }
      }
      if (!text) throw new HttpError(502, "Mətn yazıla bilmədi. Bir az sonra yenidən cəhd edin.");
      res.json({ text: text.slice(0, 1200), seconds: info.duration });
    })
  );

  r.post(
    "/video/voiceover",
    requireUser,
    mediaLimiter,
    ah(async (req: AuthedRequest, res) => {
      const user = req.user!;
      if (!isAdminEmail(user.email) && (await planOf(user)).id === "free") throw new HttpError(403, "Şəkil və video yaratmaq ödənişli planlardadır. Planı yüksəldin: Ayarlar → Abunəlik.", "PAID_ONLY");
      const messageId = String(req.body?.messageId ?? "");
      const src = await ownVideo(user.id, messageId);
      const text = String(req.body?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 1200);
      if (!text) throw new HttpError(400, "Diktorun deyəcəyi mətni yazın.");
      const lines = subtitleLines(text);
      if (lines.length > 18) throw new HttpError(400, "Mətn çox uzundur — qısaldın (təxminən 1 dəqiqəlik).");
      const voice = isVoiceName(req.body?.voice) ? req.body.voice : "Zephyr";
      const lang = /^[a-z]{2}$/.test(String(req.body?.lang ?? "")) ? String(req.body.lang) : "az";
      const subtitles = req.body?.subtitles !== false;
      const keepAudio = req.body?.keepAudio !== false;
      const spend = await spendGeneration(user.id, VOICEOVER_CREDITS, "video", text, {
        charge: (modId) => chargeCredits(user.id, VOICEOVER_CREDITS, "video", modId),
        refund: () => refundCredits(user.id, VOICEOVER_CREDITS, "video"),
      });
      try {
        const tts = await synthLines(lines, lang, voice, AbortSignal.timeout(120_000));
        recordAiUsage({ kind: "voice", model: "gemini-tts", units: tts.pcm.length / 2 / tts.rate / 60, userId: user.id });
        const out = await voiceOver(src.bytes, tts, { subtitles, keepAudio, fontsDir: nodePath.join(process.cwd(), "fonts") });
        const mediaUrl = await saveMedia(user.id, "video/mp4", out.data.toString("base64"));
        warmMedia(mediaUrl);
        await addMessage(src.conversation_id, { role: "user", content: text.slice(0, 300), meta: { mode: "video", voiceOf: messageId, voice, subtitles } });
        const msg = await addMessage(src.conversation_id, {
          role: "assistant",
          kind: "video",
          content: "",
          mediaUrl,
          meta: { aspectRatio: out.height > out.width ? "9:16" : out.height === out.width ? "1:1" : "16:9", voiceover: true, duration: Math.round(out.duration * 10) / 10 },
        });
        res.json({ conversationId: src.conversation_id, message: msg, credits: spend.credits });
      } catch (err) {
        recordError("diktor-səsi", err);
        await spend.refund().catch((e) => recordError("diktor-kredit", e));
        const e = toUserError(err);
        throw new HttpError(e.status, e.code ? e.message : "Səsləndirmə alınmadı, kreditlər geri qaytarıldı. Bir az sonra yenidən cəhd edin.", e.code);
      }
    })
  );

  r.post(
    "/video/extend",
    requireUser,
    mediaLimiter,
    ah(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const s = getSettings();
      if (!config.falKey || !s.engines.videoMotion) throw new HttpError(403, "Videonu uzatmaq hazırda mümkün deyil.");
      if (!isAdminEmail(user.email) && (await planOf(user)).id === "free") throw new HttpError(403, "Şəkil və video yaratmaq ödənişli planlardadır. Planı yüksəldin: Ayarlar → Abunəlik.", "PAID_ONLY");
      const messageId = String(req.body?.messageId ?? "");
      if (!UUID_RE.test(messageId)) throw new HttpError(400, "Yanlış sorğu.");
      const src = await one<{ media_url: string | null; conversation_id: string; created_at: string }>(
        `select m.media_url, m.conversation_id, m.created_at from messages m join conversations c on c.id = m.conversation_id
          where m.id = $1 and c.user_id = $2 and m.role = 'assistant' and m.kind = 'video'`,
        [messageId, user.id]
      );
      const srcId = src?.media_url ? mediaIdOf(src.media_url) : null;
      const srcBytes = srcId ? await mediaBytes(srcId) : null;
      if (!src || !srcId || !srcBytes) throw new HttpError(404, "Video tapılmadı.");
      const duration = req.body?.duration === "10s" ? "10s" : "5s";
      const secs = duration === "10s" ? 10 : 5;
      const info = await probeClip(srcBytes);
      if (info.duration + secs > 30.5) throw new HttpError(400, "Video ən çox 30 saniyə ola bilər.");
      const running = [...jobs.values()].filter((j) => j.userId === user.id && j.status === "running").length;
      if (running >= MAX_QUEUED) throw new HttpError(429, `Eyni anda ən çox ${MAX_QUEUED} video hazırlana bilər.`);

      // What happens next: the user's words, else "continue naturally"; the original prompt keeps the scene consistent.
      const orig = await one<{ content: string }>(
        `select content from messages where conversation_id = $1 and role = 'user' and created_at <= $2 order by created_at desc limit 1`,
        [src.conversation_id, src.created_at]
      );
      const wish = String(req.body?.prompt ?? "").trim().slice(0, 1500);
      const prompt =
        `${wish || "Continue the action naturally from this exact moment."}\n` +
        `Continue seamlessly from this exact frame: same scene, same people and objects, same lighting, colours and camera style, no cut.` +
        (orig?.content ? `\nOriginal scene: ${orig.content.slice(0, 800)}` : "");
      const cost = s.pricing.videoCreditCost * (secs / 5);
      const spend = await spendGeneration(user.id, cost, "video", wish || orig?.content || "extend", {
        charge: (modId) => chargeCredits(user.id, cost, "video", modId),
        refund: () => refundCredits(user.id, cost, "video"),
      });
      const frame = await lastFrame(srcBytes);
      await addMessage(src.conversation_id, { role: "user", content: wish ? `+${secs}s · ${wish}` : `+${secs}s`, meta: { mode: "video", extendOf: messageId } });

      const job: VideoJob = { id: crypto.randomUUID(), userId: user.id, status: "running", createdAt: Date.now() };
      jobs.set(job.id, job);
      jobRefunds.set(job.id, () => spend.refund());
      await q(
        "insert into video_jobs (id, user_id, cost, via, conversation_id, prompt, secs, extend_src, aspect) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        [job.id, user.id, isAdminEmail(user.email) ? 0 : cost, spend.via, src.conversation_id, (wish || orig?.content || "").slice(0, 500), secs, srcId, info.height > info.width ? "9:16" : "16:9"]
      ).catch(() => {});
      const ctx: JobCtx = { id: job.id, userId: user.id, email: user.email, convId: src.conversation_id, prompt: wish || orig?.content || "", secs, extendSrc: srcId, aspect: info.height > info.width ? "9:16" : "16:9" };
      withSlot(user.id, () => cancelledJobs.has(job.id) ? Promise.reject(new Error("cancelled")) : runVideo({
        engine: "motion",
        prompt,
        aspectRatio: info.height > info.width ? "9:16" : "16:9",
        duration,
        audio: true,
        sound: req.body?.sound === "ambient" ? "ambient" : "music",
        attachment: { mimeType: "image/png", data: frame.toString("base64") },
        userId: user.id,
        onQueued: (st, rs) => saveQueued(job.id, st, rs),
      }))
        .then(async (mediaUrl) => {
          if (!(await claimJob(job.id, "running"))) return void jobs.delete(job.id);
          const done = await completeJob(ctx, mediaUrl, "motion", duration);
          Object.assign(job, { status: "done", mediaUrl: done.mediaUrl, messageId: done.messageId });
        })
        .catch(async (err) => {
          job.status = "failed";
          if (cancelledJobs.has(job.id)) return void (job.error = "Video dayandırıldı.");
          job.error = failText(err, user.email);
          await failJob(job.id, job.error, "running", () => spend.refund());
        });
      res.status(202).json({ jobId: job.id, conversationId: src.conversation_id, credits: spend.credits, total: Math.round(info.duration + secs) });
    })
  );

  // Admin: fill the public gallery in one tap (owner 2026-12-22 'içi dolu olsun') — 8 short Motion videos + 8 Muse
  // images from ready prompts, saved in an admin chat "Flex nümunələr" and featured in their Explore groups. ≈ $3.3 of fal.
  r.post(
    "/showcase-seed",
    requireUser,
    requireAdmin,
    ah(async (req: AuthedRequest, res) => {
      if (!config.falKey) throw new HttpError(403, "FAL_KEY yoxdur.");
      if (seeding) return void res.json({ running: true });
      seeding = true;
      const user = req.user!;
      void seedShowcase(user.id).finally(() => (seeding = false));
      res.status(202).json({ started: true, total: SEED.length });
    })
  );

  // Stop a video that was started by mistake: fal is asked to cancel, the job never finishes, credits go back.
  r.post(
    "/video/:jobId/cancel",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const id = req.params.jobId;
      if (!UUID_RE.test(id)) throw new HttpError(404, "İş tapılmadı.");
      const row = await one<{ cost: number | string; via: string | null; fal_status: string | null }>(
        "select cost, via, fal_status from video_jobs where id = $1 and user_id = $2",
        [id, req.user!.id]
      );
      if (!row && !jobs.has(id)) throw new HttpError(404, "İş tapılmadı.");
      const upd = await q<{ id: string }>(
        "update video_jobs set status = 'cancelled', error = 'Dayandırıldı' where id = $1 and status in ('running', 'resuming') returning id",
        [id]
      ).catch(() => [] as Array<{ id: string }>);
      if (!upd.length) return void res.json({ ok: false }); // already finished (or finishing)
      cancelledJobs.add(id);
      const job = jobs.get(id);
      if (job) Object.assign(job, { status: "failed", error: "Video dayandırıldı." });
      if (row?.fal_status && isFal(row.fal_status))
        void fetch(row.fal_status.replace(/\/status\/?$/, "/cancel"), { method: "PUT", headers: falHeaders() }).catch(() => {});
      const refund = jobRefunds.get(id);
      const cost = Number(row?.cost ?? 0);
      if (refund) await refund().catch((e) => recordError("video-kredit", e));
      else if (cost > 0 && row?.via !== "creem") await refundCredits(req.user!.id, cost, "video").catch(() => {});
      else if (cost > 0) recordError("video-kredit", new Error(`Dayandırılan videonun krediti əl ilə qaytarılmalıdır: ${id}`));
      jobRefunds.delete(id);
      res.json({ ok: true });
    })
  );

  r.get(
    "/video/:jobId",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const job = jobs.get(req.params.jobId);
      // the finished message's meta tells the card whether the narrator was added (or why not)
      const metaOf = async (mid?: string | null) =>
        mid ? (await one<{ meta: Record<string, unknown> }>("select meta from messages where id = $1", [mid]).catch(() => null))?.meta ?? undefined : undefined;
      if (job && job.userId === req.user!.id)
        return void res.json({ status: job.status, mediaUrl: job.mediaUrl, messageId: job.messageId, error: job.error, meta: job.status === "done" ? await metaOf(job.messageId) : undefined });
      // Not in memory (server restarted): the saved row tells how it ended.
      if (!UUID_RE.test(req.params.jobId)) throw new HttpError(404, "İş tapılmadı.");
      const row = await one<{ status: string; media_url: string | null; message_id: string | null; error: string | null }>(
        "select status, media_url, message_id, error from video_jobs where id = $1 and user_id = $2",
        [req.params.jobId, req.user!.id]
      );
      if (!row) throw new HttpError(404, "İş tapılmadı.");
      res.json({ status: row.status === "done" || row.status === "failed" ? row.status : row.status === "cancelled" ? "failed" : "running", mediaUrl: row.media_url ?? undefined, messageId: row.message_id ?? undefined, error: row.status === "cancelled" ? "Video dayandırıldı." : row.error ?? undefined, meta: row.status === "done" ? await metaOf(row.message_id) : undefined });
    })
  );

  return r;
}

/** On boot (3 min later): videos that were still being made when the old server stopped. A Motion (fal) job keeps
 *  running at fal, so it is picked up and finished (owner 2026-12-22 'köklü düzəlt'); jobs of the other engines can't be
 *  resumed — they end with a clear message and the credits go back. */
export async function recoverVideoJobs(bootAt: Date): Promise<void> {
  const rows = await q<RecRow>(
    `select id, user_id, cost, via, conversation_id, prompt, secs, extend_src, fal_status, fal_response, aspect, narration
       from video_jobs where status = 'running' and created_at < $1`,
    [bootAt.toISOString()]
  ).catch(() => [] as RecRow[]);
  let resumed = 0;
  for (const r of rows) {
    const refund = () => refundJob(r);
    if (r.fal_status && r.fal_response && r.conversation_id && config.falKey) {
      const claimed = await q<{ id: string }>("update video_jobs set status = 'resuming' where id = $1 and status = 'running' returning id", [r.id]).catch(() => []);
      if (!claimed.length) continue;
      resumed++;
      const u = await one<{ email: string }>("select email from users where id = $1", [r.user_id]).catch(() => null);
      const ctx: JobCtx = { id: r.id, userId: r.user_id, email: u?.email ?? "", convId: r.conversation_id, prompt: r.prompt ?? "", secs: r.secs ?? 5, extendSrc: r.extend_src, aspect: r.aspect ?? undefined, narration: (r as { narration?: Narration | null }).narration ?? null };
      void (async () => {
        try {
          const url = await waitFal(r.fal_status!, r.fal_response!, 20 * 60_000);
          const mediaUrl = await saveFalVideo(r.user_id, url);
          if (!(await claimJob(r.id, "resuming"))) return;
          await completeJob(ctx, mediaUrl, "motion", `${ctx.secs}s`);
        } catch (err) {
          await failJob(r.id, failText(err, ctx.email), "resuming", refund);
        }
      })();
    } else {
      await failJob(r.id, "Server yeniləndi, video yarımçıq qaldı. Kredit geri qaytarıldı — yenidən cəhd edin.", "running", refund);
    }
  }
  if (rows.length) console.log(`[video] ${rows.length} unfinished job(s) after restart, ${resumed} resumed`);
  await q("delete from video_jobs where created_at < now() - interval '30 days'").catch(() => {});
}

interface RecRow {
  id: string;
  user_id: string;
  cost: number;
  via: string;
  conversation_id: string | null;
  prompt: string | null;
  secs: number | null;
  extend_src: string | null;
  fal_status: string | null;
  fal_response: string | null;
  aspect: string | null;
}

async function refundJob(r: { id: string; user_id: string; cost: number; via: string }) {
  if (r.cost > 0 && r.via === "local") await refundCredits(r.user_id, r.cost, "video").catch(() => {});
  else if (r.cost > 0) recordError("video-kredit", new Error(`Creem wallet: ${r.cost} credits to return manually to user ${r.user_id} (job ${r.id})`));
}

// ---- Several videos at once (owner 2026-12-22 'birdən çox video düzəldəndə xəta verməsin') -------------------------
// Up to MAX_PARALLEL of a user's videos render at the same time; the rest wait their turn (the card keeps showing
// progress) instead of failing. More than MAX_QUEUED in flight → a clear message.
const MAX_PARALLEL = 3;
const MAX_QUEUED = 8;
const activeSlots = new Map<string, number>();
const slotWaiters = new Map<string, Array<() => void>>();
/** Jobs the user stopped (owner 2026-12-22 'səhvən gedibsə dayandırmaq olsun') + how to give their credits back. */
const cancelledJobs = new Set<string>();
const jobRefunds = new Map<string, () => Promise<unknown>>();

async function withSlot<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  if ((activeSlots.get(userId) ?? 0) < MAX_PARALLEL) activeSlots.set(userId, (activeSlots.get(userId) ?? 0) + 1);
  else await new Promise<void>((resolve) => slotWaiters.set(userId, [...(slotWaiters.get(userId) ?? []), resolve]));
  try {
    return await fn();
  } finally {
    const next = slotWaiters.get(userId)?.shift();
    if (next) next(); // the slot passes straight to the next waiting video
    else activeSlots.set(userId, Math.max(0, (activeSlots.get(userId) ?? 1) - 1));
  }
}

// ---- Video job lifecycle (shared by the live path and the restart recovery) ----------------------------------

interface JobCtx {
  id: string;
  userId: string;
  email: string;
  convId: string;
  prompt: string;
  secs: number;
  /** Media id of the video this job continues (extend) — the result is that video + the new part. */
  extendSrc: string | null;
  /** "16:9" | "9:16" — saved on the message so the card has its final size from the first frame. */
  aspect?: string;
  /** Narrator asked for at creation time (owner 2026-12-24 'promptun səsləndirilməsi yeri') — added before the card is delivered. */
  narration?: Narration | null;
}

type Narration = { text: string; auto?: boolean; voice: string; lang: string; subtitles: boolean; keepAudio: boolean };

/** Reads a narration request from a body (null when empty / invalid). */
function parseNarration(raw: unknown): Narration | null {
  if (!raw || typeof raw !== "object") return null;
  const n = raw as Record<string, unknown>;
  const text = String(n.text ?? "").replace(/\s+/g, " ").trim().slice(0, 1200);
  const auto = n.auto === true && !text;
  if (!text && !auto) return null;
  if (text && subtitleLines(text).length > 18) throw new HttpError(400, "Mətn çox uzundur — qısaldın (təxminən 1 dəqiqəlik).");
  return {
    text,
    auto,
    voice: isVoiceName(n.voice) ? String(n.voice) : "Zephyr",
    lang: /^[a-z]{2}$/.test(String(n.lang ?? "")) ? String(n.lang) : "az",
    subtitles: n.subtitles !== false,
    keepAudio: n.keepAudio !== false,
  };
}

/** Flash writes ~2.3 words per second of the clip from the scene description. */
async function writeNarration(userId: string, scene: string, seconds: number, lang: string, style = ""): Promise<string> {
  const langName = (LANGUAGE_NAMES as Record<string, string>)[lang] ?? lang;
  const words = Math.max(6, Math.round(Math.min(seconds, 30) * 2.3));
  const prompt =
    `Write a voice-over narration in ${langName} for a ${Math.round(seconds)}-second video.\n` +
    `The video shows: ${scene || "(no description)"}\n` +
    (style ? `Style the user wants: ${style}\n` : "") +
    `About ${words} words so it fits the video when read at a natural pace. Short, natural spoken sentences that fit what is on screen. ` +
    `No stage directions, no speaker names, no quotes, no emoji, no hashtags. Output ONLY the narration text.`;
  for (const model of modelAttempts(CHAT_MODELS["flex-flash"].id)) {
    try {
      const g = await ai().models.generateContent({ model, contents: [{ role: "user", parts: [{ text: prompt }] }], config: { temperature: 0.8, abortSignal: AbortSignal.timeout(30_000) } });
      const u = g.usageMetadata;
      recordAiUsage({ kind: "chat", model, input: u?.promptTokenCount ?? 0, output: u?.candidatesTokenCount ?? 0, userId });
      const text = String(g.text ?? "").replace(/^["'«»\s]+|["'«»\s]+$/g, "").trim();
      if (text) return text.slice(0, 1200);
    } catch (err) {
      if (!isRetryable(err)) {
        recordError("diktor-mətn", err);
        break;
      }
    }
  }
  throw new Error("narration text could not be written");
}

/** Voice + subtitles over a finished clip; charges VOICEOVER_CREDITS (refunded on failure). Returns null when it fails. */
async function narrateClip(userId: string, clip: Buffer, n: Narration, scene: string): Promise<{ mediaUrl: string; duration: number; text: string } | { error: string }> {
  let spend: Awaited<ReturnType<typeof spendGeneration>> | null = null;
  try {
    let text = n.text;
    if (!text) text = await writeNarration(userId, scene, (await probeClip(clip)).duration, n.lang);
    const lines = subtitleLines(text).slice(0, 18);
    spend = await spendGeneration(userId, VOICEOVER_CREDITS, "video", text, {
      charge: (modId) => chargeCredits(userId, VOICEOVER_CREDITS, "video", modId),
      refund: () => refundCredits(userId, VOICEOVER_CREDITS, "video"),
    });
    const tts = await synthLines(lines, n.lang, n.voice, AbortSignal.timeout(120_000));
    recordAiUsage({ kind: "voice", model: "gemini-tts", units: tts.pcm.length / 2 / tts.rate / 60, userId });
    const out = await voiceOver(clip, tts, { subtitles: n.subtitles, keepAudio: n.keepAudio, fontsDir: nodePath.join(process.cwd(), "fonts") });
    const mediaUrl = await saveMedia(userId, "video/mp4", out.data.toString("base64"));
    return { mediaUrl, duration: Math.round(out.duration * 10) / 10, text };
  } catch (err) {
    recordError("diktor-avto", err);
    if (spend) await spend.refund().catch((e) => recordError("diktor-kredit", e));
    return { error: errorText(err).replace(/AIza[\w-]{20,}/g, "***").slice(0, 700) };
  }
}

async function saveQueued(id: string, statusUrl: string, responseUrl: string) {
  await q("update video_jobs set fal_status = $2, fal_response = $3, engine = 'motion' where id = $1", [id, statusUrl, responseUrl]);
}

/** Only one process may finish a job: move it from `from` to 'finishing'. No saved row = only we know it. */
async function claimJob(id: string, from: "running" | "resuming"): Promise<boolean> {
  const rows = await q<{ id: string }>("update video_jobs set status = 'finishing' where id = $1 and status = $2 returning id", [id, from]).catch(() => null);
  if (rows === null || rows.length) return true;
  const row = await one<{ status: string }>("select status from video_jobs where id = $1", [id]).catch(() => null);
  return !row;
}

const mediaIdOf = (url: string) => url.match(/\/api\/media\/([0-9a-f-]{36})/i)?.[1] ?? null;
async function mediaBytes(id: string): Promise<Buffer | null> {
  const row = await getMediaRow(id);
  return row?.data ?? null;
}

async function completeJob(ctx: JobCtx, mediaUrl: string, used: string, duration: string): Promise<{ mediaUrl: string; messageId: string }> {
  let finalUrl = mediaUrl;
  if (ctx.extendSrc) {
    // Extension: glue the new part to the end of the original clip (the original stays untouched in its message).
    const newId = mediaIdOf(mediaUrl);
    const [a, b] = await Promise.all([mediaBytes(ctx.extendSrc), newId ? mediaBytes(newId) : null]);
    if (a && b) {
      try {
        const joined = await concatClips(a, b);
        finalUrl = await saveMedia(ctx.userId, "video/mp4", joined.toString("base64"));
      } catch (e) {
        // never lose the paid new part: deliver it on its own and tell the admin
        recordError("video-uzat", e);
      }
    }
  }
  const secs = parseInt(duration, 10) || ctx.secs || 5;
  recordAiUsage({
    kind: used === "runway" ? "video_runway" : used === "motion" && config.falKey ? "video_fal" : "video_veo",
    model: used,
    units: used === "runway" ? (duration === "10s" ? 10 : 5) : secs,
    userId: ctx.userId,
  });
  // Narrator picked with the prompt: voice + subtitles go on before the card is delivered. The clean clip stays
  // in meta.plainUrl (a later 'Diktor səsi' starts from it); if narration fails the plain clip is delivered as usual.
  let voiced: { mediaUrl: string; duration: number; text: string } | null = null;
  let narrErr = "";
  if (ctx.narration) {
    const fid0 = mediaIdOf(finalUrl);
    const clip = fid0 ? await mediaBytes(fid0) : null;
    const r = clip ? await narrateClip(ctx.userId, clip, ctx.narration, ctx.prompt.slice(0, 1200)) : { error: "clip bytes not found" };
    if ("error" in r) narrErr = r.error;
    else voiced = r;
  }
  const plainUrl = finalUrl;
  if (voiced) finalUrl = voiced.mediaUrl;
  const msg = await addMessage(ctx.convId, {
    role: "assistant",
    kind: "video",
    content: "",
    mediaUrl: finalUrl,
    meta: {
      engine: used,
      ...(ctx.aspect ? { aspectRatio: ctx.aspect } : {}),
      ...(ctx.extendSrc ? { extended: true } : {}),
      ...(voiced ? { voiceover: true, plainUrl, narration: voiced.text.slice(0, 600), duration: voiced.duration } : ctx.narration ? { narrationFailed: true, narrationError: narrErr } : {}),
    },
  });
  await q("update video_jobs set status = 'done', media_url = $2, message_id = $3 where id = $1", [ctx.id, finalUrl, msg.id]).catch(() => {});
  // creator reward: a finished video with the same prompt as someone's live Lent post (not for extensions)
  if (!ctx.extendSrc) void rewardRemix(ctx.userId, ctx.prompt, ctx.id).catch(() => {});
  // Warm it up so the card opens at once: index moved to the front + cached + poster made.
  const fid = mediaIdOf(finalUrl);
  if (fid) void loadMedia(fid).then(() => ensurePoster(fid)).catch(() => {});
  void notify(ctx.userId, "🎬 Video hazırdır", ctx.prompt.slice(0, 120), `/#/c/${ctx.convId}`);
  void telegramVideoDone(ctx.id, finalUrl).catch((e) => recordError("telegram-media", e));
  return { mediaUrl: finalUrl, messageId: msg.id };
}

function failText(err: unknown, email: string): string {
  recordError("video", err);
  let t = toUserError(err).message;
  // Admins see the provider's own reason so a failure can be diagnosed from the phone (no secrets in it).
  if (isAdminEmail(email)) t += ` [${errorText(err).replace(/AIza[\w-]{20,}/g, "***").replace(/Key [\w:-]{16,}/g, "Key ***").slice(0, 700)}]`;
  return t;
}

/** Mark failed (only from the expected state) and give the credits back once. */
async function failJob(id: string, error: string, from: "running" | "resuming", refund: () => Promise<unknown>) {
  const rows = await q<{ id: string }>("update video_jobs set status = 'failed', error = $2 where id = $1 and status = $3 returning id", [id, error, from]).catch(() => null);
  let mine = rows === null || rows.length > 0;
  if (!mine) mine = !(await one<{ id: string }>("select id from video_jobs where id = $1", [id]).catch(() => null));
  if (mine) await refund().catch(() => {});
  if (mine) void telegramVideoFailed(id, error).catch(() => {});
}

// ---- Showcase seeding (admin) ------------------------------------------------------------------------------

let seeding = false;
const SEED: Array<{ kind: "video" | "image"; aspect: string; prompt: string; cat?: string }> = [
  { kind: "video", aspect: "9:16", cat: "fashion", prompt: "Cinematic fashion film. A tall model in a flowing silver satin dress stands on a Baku rooftop at golden hour, the Flame Towers glowing behind her. She slowly turns toward the camera, the wind lifts the fabric, then she holds a confident pose. Slow dolly-in, shallow depth of field, warm sunlight with soft lens flare, 35mm film look." },
  { kind: "video", aspect: "16:9", cat: "cars", prompt: "Two sleek sports cars, one matte black and one metallic red, race side by side on a wet mountain road at night. Low tracking shot just above the asphalt, headlights cutting through light rain, water spraying from the tires. The red car overtakes on a sharp curve. Neon reflections, motion blur, high contrast. Roaring engines and rising drums." },
  { kind: "video", aspect: "9:16", cat: "ads", prompt: "Luxury perfume commercial. A crystal perfume bottle rises slowly out of dark water, droplets falling in slow motion, golden light rays from above. The camera circles the bottle as it catches the light. Black background, premium studio lighting, ultra-detailed reflections. Deep water swell and a single elegant piano note." },
  { kind: "video", aspect: "16:9", cat: "nature", prompt: "A golden eagle glides over the snowy Caucasus mountains at sunset, drone shot following from behind, pink and orange sky, clouds below the peaks, epic and calm. The sound of wind and a soft orchestral swell." },
  { kind: "video", aspect: "16:9", cat: "chars", prompt: "A small cute robot with big round eyes reads a book by candlelight in an old wooden library, dust floating in warm light, it turns a page and smiles. Original 3D animation style, warm colours, cosy atmosphere, gentle music box melody." },
  { kind: "video", aspect: "9:16", cat: "ads", prompt: "Iced coffee commercial. Cold coffee is poured over ice into a tall glass, cream swirls in slow motion, condensation drops run down the glass, bright summer sunlight on a marble table. Energetic, fresh, premium. Ice clinking and an upbeat soft groove." },
  { kind: "video", aspect: "16:9", cat: "fashion", prompt: "1970s editorial fashion film. A young woman with slicked-back dark hair in an oversized rust-red wool coat sits on a blue carpet in an old room with floral wallpaper and a wooden dresser. Static camera from above at an angle. She slowly shifts her pose, leans back on one hand, turns her head and looks calmly into the lens. Soft window daylight, muted film colours, fine grain, high-fashion magazine mood. Quiet room tone and a slow minimal synth melody." },
  { kind: "video", aspect: "9:16", cat: "ads", prompt: "Authentic UGC-style skincare testimonial filmed on a phone. A young woman with loose messy hair stands by a white door in soft daylight, holds a plain white cream jar with no label next to her cheek and talks excitedly to the camera, then gently taps a little cream on her cheek and smiles. Handheld selfie framing, natural skin texture, no logos, no text, no brand names. Natural speaking voice with light room ambience." },
  { kind: "image", aspect: "3:4", cat: "fashion", prompt: "Editorial portrait of a young woman in a red wool coat sitting on a blue vintage carpet in an old apartment, soft window daylight, 1970s film photo look, natural skin texture, fashion magazine quality." },
  { kind: "image", aspect: "1:1", cat: "ads", prompt: "Luxury wristwatch with a dark green dial on a black volcanic stone, dramatic side light, tiny water droplets, deep shadows, premium product photography, no logo, no text." },
  { kind: "image", aspect: "16:9", cat: "nature", prompt: "Ancient Gobustan rock carvings in Azerbaijan at sunset, warm golden light, long shadows across the stone, wide landscape, documentary photography, ultra detailed." },
  { kind: "image", aspect: "3:4", cat: "chars", prompt: "A little snow fox in a snowy fairy-tale forest trying to catch falling snowflakes, soft glowing light, whimsical storybook illustration, original character, warm and magical." },
  { kind: "image", aspect: "16:9", cat: "cars", prompt: "A silver supercar parked on desert sand dunes at dusk, purple and orange sky, low angle, glossy reflections, cinematic automotive photography, no logos, no text." },
  { kind: "image", aspect: "3:4", cat: "ads", prompt: "Minimal skincare bottle on a pastel pink podium surrounded by fresh peonies and soft shadows, clean beauty advertising photo, soft daylight, no brand name." },
  { kind: "image", aspect: "3:4", cat: "nature", prompt: "Baku Old City narrow stone street at blue hour, warm lanterns glowing, ancient walls, a quiet cat on the steps, travel photography, cinematic colours." },
  { kind: "image", aspect: "1:1", cat: "ads", prompt: "Top-down food photography of Azerbaijani plov with saffron rice, dried fruits and chestnuts on a copper tray, rustic table, warm natural light, appetizing, magazine quality." },
];

async function seedShowcase(userId: string) {
  let made = 0;
  const failed: string[] = [];
  const conv = await ensureConversation(userId, null, "Flex nümunələr");
  for (const it of SEED) {
    try {
      let mediaUrl: string;
      // Every generation is screened first, the admin's own examples too (Creem: no unscreened image/video call).
      await moderatePrompt(it.prompt, `${userId}:seed-${it.kind}:${crypto.randomUUID()}`);
      if (it.kind === "image") {
        const img = await generateMuseImage(it.prompt, it.aspect);
        mediaUrl = await saveMedia(userId, img.mimeType, img.base64);
        recordAiUsage({ kind: "image_studio", model: "muse-image-2", units: 1, userId });
      } else {
        mediaUrl = await runVideo({ engine: "motion", prompt: it.prompt, aspectRatio: it.aspect, duration: "5s", audio: true, sound: "music", attachment: null, userId });
        recordAiUsage({ kind: "video_fal", model: "motion", units: 5, userId });
      }
      await addMessage(conv.id, { role: "user", content: it.prompt, meta: { mode: it.kind } });
      const msg = await addMessage(conv.id, { role: "assistant", kind: it.kind, content: "", mediaUrl, meta: { engine: it.kind === "video" ? "motion" : "muse", seeded: true, aspectRatio: it.aspect } });
      await q(
        "insert into showcase (message_id, kind, media_url, prompt, meta, category) values ($1, $2, $3, $4, '{}'::jsonb, $5) on conflict (message_id) do nothing",
        [msg.id, it.kind, mediaUrl, it.prompt, it.cat ?? guessCategory(it.prompt)]
      );
      made++;
    } catch (err) {
      failed.push(errorText(err).slice(0, 120));
      recordError("nümunə", err);
    }
  }
  void notify(userId, "✨ Nümunələr hazırdır", `${made} / ${SEED.length} nümunə Kəşf et-ə əlavə olundu${failed.length ? ` · ${failed.length} alınmadı` : ""}`, "/#/explore");
}
