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
import { one, q } from "./server-db.ts";
import { ai } from "./server-ai.ts";
import { recordAiUsage } from "./server-costs.ts";
import { planOf } from "./server-billing.ts";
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
  // ---- Canvas (live document editor) ------------------------------------------------------------
  const KEY_RE = /^[\w:-]{1,120}$/;

  r.get(
    "/canvas/:key",
    ah(async (req, res) => {
      if (!KEY_RE.test(req.params.key)) throw new HttpError(400, "Yanlış sorğu.");
      const row = await one<{ title: string; content: string; updated_at: string }>(
        "select title, content, updated_at from canvases where user_id = $1 and key = $2",
        [req.user!.id, req.params.key]
      );
      res.json({ canvas: row ?? null });
    })
  );

  r.put(
    "/canvas/:key",
    express.json({ limit: "2mb" }),
    ah(async (req, res) => {
      if (!KEY_RE.test(req.params.key)) throw new HttpError(400, "Yanlış sorğu.");
      const title = String(req.body?.title ?? "").slice(0, 200);
      const content = String(req.body?.content ?? "").slice(0, 1_000_000);
      await q(
        `insert into canvases (user_id, key, title, content) values ($1, $2, $3, $4)
         on conflict (user_id, key) do update set title = excluded.title, content = excluded.content, updated_at = now()`,
        [req.user!.id, req.params.key, title, content]
      );
      res.json({ ok: true });
    })
  );

  /** Rewrite a selected part of a canvas document ("more formal", "shorter", "make a table", or any instruction). */
  r.post(
    "/rewrite",
    rateLimit({ windowMs: 60_000, max: 30, key: (req) => `rewrite:${req.ip}` }),
    express.json({ limit: "1mb" }),
    ah(async (req, res) => {
      const text = String(req.body?.text ?? "").slice(0, 40_000);
      const instruction = String(req.body?.instruction ?? "").trim().slice(0, 1000);
      const context = String(req.body?.context ?? "").slice(0, 30_000);
      if (!text.trim() || !instruction) throw new HttpError(400, "Yanlış sorğu.");
      await assertDailyMessages(req.user!);
      const plan = await planOf(req.user!);
      const model = (plan.proModel ? CHAT_MODELS["flex-pro"] : CHAT_MODELS["flex-flash"]).id;
      const prompt =
        "You are editing ONE part of a document inside a document editor.\n" +
        `Instruction: ${instruction}\n\n` +
        "Rules: return ONLY the new Markdown that replaces the selected part — no explanations, no code fences, no quotes around it. " +
        "Keep the document's language (unless the instruction asks to translate), its terminology and numbering style. " +
        "Use Markdown structure where it fits: headings (#), lists, **bold**, tables (| a | b |). Never invent facts, numbers or names that aren't in the text or context.\n\n" +
        (context ? `Document (for context only, do not rewrite it):\n<document>\n${context}\n</document>\n\n` : "") +
        `Selected part to rewrite:\n<selected>\n${text}\n</selected>`;
      let out = "";
      try {
        const r2 = await ai().models.generateContent({ model, contents: [{ role: "user", parts: [{ text: prompt }] }], config: { abortSignal: AbortSignal.timeout(90_000) } });
        const u = r2.usageMetadata;
        recordAiUsage({ kind: "chat", model, input: u?.promptTokenCount ?? 0, output: u?.candidatesTokenCount ?? 0, userId: req.user!.id });
        out = (r2.text ?? "").trim().replace(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/, "$1").trim();
      } catch {
        throw new HttpError(502, "AI cavab vermədi. Bir az sonra yenidən cəhd edin.");
      }
      if (!out) throw new HttpError(502, "AI cavab vermədi. Bir az sonra yenidən cəhd edin.");
      res.json({ markdown: out });
    })
  );
  return r;
}
