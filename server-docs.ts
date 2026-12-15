/**
 * Document tools that return a FILE:
 *   POST /api/docs/translate { mediaId, language } → the same Word / Excel / PowerPoint file, translated,
 *   with fonts, styles, tables, layout and pictures unchanged (only the text runs are replaced).
 * mediaId = the original Office file kept with the chat message (meta.originalUrl).
 */
import express from "express";
import type { Router } from "express";
import { CHAT_MODELS, LANGUAGE_NAMES } from "./server-ai.ts";
import { requireUser } from "./server-auth.ts";
import { assertDailyMessages } from "./server-billing.ts";
import { one } from "./server-db.ts";
import { officeKind, translateOffice } from "./server-docparse.ts";
import { ah, HttpError, rateLimit, UUID_RE } from "./server-http.ts";

export function docsRouter(): Router {
  const r = express.Router();
  r.use(requireUser);

  r.post(
    "/translate",
    rateLimit({ windowMs: 60_000, max: 6, key: (req) => `doctr:${req.ip}` }),
    ah(async (req, res) => {
      const id = String(req.body?.mediaId ?? "");
      const code = String(req.body?.language ?? "");
      const language = LANGUAGE_NAMES[code] ?? (code.length <= 40 && /^[\p{L} ()-]+$/u.test(code) ? code : "");
      if (!UUID_RE.test(id) || !language) throw new HttpError(400, "Yanlış sorğu.");
      await assertDailyMessages(req.user!);
      const row = await one<{ mime_type: string; data: Buffer }>("select mime_type, data from media where id = $1 and user_id = $2", [id, req.user!.id]);
      if (!row) throw new HttpError(404, "Fayl tapılmadı.");
      const kind = officeKind("", row.mime_type);
      if (!kind) throw new HttpError(415, "Bu fayl növü dəstəklənmir.");
      let out: Buffer;
      try {
        out = await translateOffice(kind, row.data, language, CHAT_MODELS["flex-flash"].id, req.user!.id);
      } catch {
        throw new HttpError(502, "Tərcümə alınmadı. Bir az sonra yenidən cəhd edin.");
      }
      res.setHeader("Content-Type", row.mime_type);
      res.setHeader("Cache-Control", "no-store");
      res.send(out);
    })
  );
  return r;
}
