/**
 * "Personajlarım" — the user's own people for images and videos (owner 2026-12-22 'insanlar öz şəklini əlavə edib
 * film, reels, video, şəkil düzəldə bilsinlər; şəkillərin altına isimlərini qeyd etsinlər').
 *
 * A user keeps up to MAX_CAST photos, each with a name ("Anar", "Leyla", "Mən"). When an image or video is made, the
 * picked people (or every saved person whose name appears in the prompt) are sent to the image model as reference
 * photos with their names, so the result shows THEM. Videos first get a still made with those faces, which then
 * starts the video (image-to-video) — the same pipeline as "turn this photo into a video".
 *
 * Privacy: photos are the user's own data (deleted with the account, never shared, never used for training); the user
 * must confirm the people are themselves or have agreed — public figures and children without a parent are not allowed
 * (terms + privacy policy say so).
 */
import express from "express";
import type { Router } from "express";
import { one, q } from "./server-db.ts";
import { ah, HttpError, UUID_RE } from "./server-http.ts";
import { requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { saveMedia } from "./server-store.ts";
import { mediaBytesOfUrl } from "./server-media.ts";

export const MAX_CAST = 8;
/** At most this many people go into one picture (the image model keeps faces reliably up to ~4). */
export const MAX_REFS = 5; // Gemini image keeps up to 5 people consistent (owner 2026-12-23 "nə qədər mümkündürsə")

export interface CastRef {
  name: string;
  attachment: { mimeType: string; data: string };
}

interface CastRow {
  id: string;
  name: string;
  media_url: string;
  created_at: string;
}

const cleanName = (v: unknown) =>
  String(v ?? "")
    .replace(/[\u0000-\u001f<>]/g, "")
    .trim()
    .slice(0, 32);

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The reference photos for one generation: the ids the user picked, otherwise every saved person whose name is in the
 * prompt as a whole word ("Anar dənizdə üzür" → Anar). Returns [] when nobody fits.
 */
export async function castRefs(userId: string, ids: unknown, prompt: string): Promise<CastRef[]> {
  const rows = await q<CastRow>("select id, name, media_url, created_at from user_cast where user_id = $1 order by created_at", [userId]); // q() returns the rows array itself
  if (!rows.length) return [];
  const picked = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string" && UUID_RE.test(x)) : [];
  let use = picked.length ? rows.filter((r) => picked.includes(r.id)) : [];
  if (!use.length) {
    // whole word, with up to 4 letters of a suffix: "Anarın", "Leylanın", "Ali ilə" (az/tr endings)
    use = rows.filter((r) => r.name && new RegExp(`(^|[^\\p{L}\\p{N}])${esc(r.name)}\\p{L}{0,4}(?![\\p{L}\\p{N}])`, "iu").test(prompt));
  }
  const out: CastRef[] = [];
  for (const r of use.slice(0, MAX_REFS)) {
    const bytes = await mediaBytesOfUrl(r.media_url);
    if (bytes) out.push({ name: r.name, attachment: { mimeType: "image/jpeg", data: bytes.toString("base64") } });
  }
  return out;
}

/** The text that tells the image model who is who (photo N = name), kept in English for the model. */
export function castPrompt(refs: CastRef[], prompt: string, forVideo: boolean): string {
  const who = refs.map((r, i) => `Photo ${i + 1} is ${r.name}.`).join(" ");
  return (
    `Reference photos of real people are attached. ${who} ` +
    `Show these exact people: keep each person's face, facial features, skin tone, hair and body type identical to their photo, ` +
    `recognisable at a glance; only clothing, pose, setting and lighting may change to fit the scene. ` +
    `When the description names a person, use that person's photo. Photorealistic, natural proportions, no text or watermark.\n` +
    (forVideo ? "This is the opening frame of a cinematic video, composed so the action can start from it.\n" : "") +
    `Scene: ${prompt}`
  );
}

export function castRouter(): Router {
  const r = express.Router();

  r.get(
    "/cast",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const rows = await q<CastRow>("select id, name, media_url, created_at from user_cast where user_id = $1 order by created_at", [req.user!.id]); // q() returns the rows array itself
      res.json({ items: rows.map((x) => ({ id: x.id, name: x.name, url: x.media_url })), max: MAX_CAST });
    })
  );

  r.post(
    "/cast",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const user = req.user!;
      if (req.body?.consent !== true) throw new HttpError(400, "Şəklin sizə aid olduğunu və ya icazəniz olduğunu təsdiq edin.");
      const name = cleanName(req.body?.name);
      if (!name) throw new HttpError(400, "Ad yazın.");
      const mime = String(req.body?.mime ?? "");
      const data = String(req.body?.image ?? "");
      // the app always sends a resized JPEG (≤ 1280 px) made in the browser
      if (mime !== "image/jpeg" || !data) throw new HttpError(400, "Şəkil JPG formatında olmalıdır.");
      if (data.length > 6_000_000) throw new HttpError(413, "Şəkil çox böyükdür (ən çox 4 MB).");
      const count = await one<{ n: number }>("select count(*)::int as n from user_cast where user_id = $1", [user.id]);
      if ((count?.n ?? 0) >= MAX_CAST) throw new HttpError(400, `Ən çox ${MAX_CAST} nəfər əlavə etmək olar.`);
      const url = await saveMedia(user.id, mime, data);
      const row = await one<CastRow>(
        "insert into user_cast (user_id, name, media_url) values ($1, $2, $3) returning id, name, media_url, created_at",
        [user.id, name, url]
      );
      res.json({ item: { id: row!.id, name: row!.name, url: row!.media_url } });
    })
  );

  r.patch(
    "/cast/:id",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(404, "Tapılmadı.");
      const name = cleanName(req.body?.name);
      if (!name) throw new HttpError(400, "Ad yazın.");
      await q("update user_cast set name = $1 where id = $2 and user_id = $3", [name, req.params.id, req.user!.id]);
      res.json({ ok: true });
    })
  );

  r.delete(
    "/cast/:id",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(404, "Tapılmadı.");
      const row = await one<{ media_url: string }>(
        "delete from user_cast where id = $1 and user_id = $2 returning media_url",
        [req.params.id, req.user!.id]
      );
      // the photo itself goes too — a face should not stay on the server after the user removed it
      const mid = row?.media_url.match(/\/api\/media\/([0-9a-f-]{36})/)?.[1];
      if (mid) await q("delete from media where id = $1 and user_id = $2", [mid, req.user!.id]).catch(() => {});
      res.json({ ok: true });
    })
  );

  return r;
}
