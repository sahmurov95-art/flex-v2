/**
 * Projects: a folder of chats with its own instructions and knowledge files.
 * Every chat inside a project gets the project's instructions + file contents in its system prompt.
 * Files are stored as extracted text (PDF/images via Gemini, DOCX via its XML, text files as-is).
 */
import express from "express";
import type { Router } from "express";
import { ai, CHAT_MODELS, errorText } from "./server-ai.ts";
import { requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { recordAiUsage } from "./server-costs.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError, UUID_RE } from "./server-http.ts";

const MAX_PROJECTS = 100;
const MAX_FILES = 20;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_FILE_TEXT = 200_000;
/** Total knowledge injected into each chat (≈ 40k tokens). */
export const MAX_PROJECT_CONTEXT = 160_000;

interface ProjectRow {
  id: string;
  name: string;
  instructions: string;
  created_at: string;
  updated_at: string;
}

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|html?|css|js|jsx|ts|tsx|py|java|kt|swift|go|rs|rb|php|c|cc|cpp|h|hpp|cs|sql|sh|ini|toml|env|log)$/i;

async function extractText(name: string, mime: string, data: Buffer, userId: string): Promise<string> {
  if (mime.startsWith("text/") || mime === "application/json" || TEXT_EXT.test(name)) return data.toString("utf8");
  if (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || /\.docx$/i.test(name)) {
    const JSZip = (await import("jszip")).default;
    const zip = await JSZip.loadAsync(data);
    const xml = (await zip.file("word/document.xml")?.async("string")) ?? "";
    return xml
      .replace(/<\/w:p>/g, "\n")
      .replace(/<w:tab\/>/g, "\t")
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  if (mime === "application/pdf" || mime.startsWith("image/")) {
    const model = CHAT_MODELS["flex-flash"].id;
    const res = await ai().models.generateContent({
      model,
      contents: [
        {
          role: "user",
          parts: [
            { inlineData: { mimeType: mime, data: data.toString("base64") } },
            {
              text:
                "Extract ALL text content of this file faithfully, in its original language, as Markdown " +
                "(keep headings, lists and tables). For images or charts, describe what they show in one or two sentences. No commentary.",
            },
          ],
        },
      ],
      config: { abortSignal: AbortSignal.timeout(120_000) },
    });
    const u = res.usageMetadata;
    recordAiUsage({ kind: "chat", model, input: u?.promptTokenCount ?? 0, output: u?.candidatesTokenCount ?? 0, userId });
    return (res.text ?? "").trim();
  }
  throw new HttpError(415, "Bu fayl növü dəstəklənmir. PDF, Word, şəkil və ya mətn faylı yükləyin.");
}

async function ownProject(userId: string, id: string): Promise<ProjectRow> {
  if (!UUID_RE.test(id)) throw new HttpError(404, "Layihə tapılmadı.");
  const p = await one<ProjectRow>("select id, name, instructions, created_at, updated_at from projects where id = $1 and user_id = $2", [id, userId]);
  if (!p) throw new HttpError(404, "Layihə tapılmadı.");
  return p;
}

/** Validates that a project belongs to the user (for new chats created inside it). */
export async function userProjectId(userId: string, id: unknown): Promise<string | null> {
  if (typeof id !== "string" || !UUID_RE.test(id)) return null;
  const p = await one<{ id: string }>("select id from projects where id = $1 and user_id = $2", [id, userId]);
  return p?.id ?? null;
}

/** System-prompt block for a chat that lives in a project ("" otherwise). */
export async function projectPrompt(conversationId: string): Promise<string> {
  const p = await one<{ id: string; name: string; instructions: string }>(
    `select p.id, p.name, p.instructions from conversations c join projects p on p.id = c.project_id where c.id = $1`,
    [conversationId]
  );
  if (!p) return "";
  const files = await q<{ name: string; content: string }>("select name, content from project_files where project_id = $1 order by created_at asc", [p.id]);
  let budget = MAX_PROJECT_CONTEXT;
  const parts: string[] = [];
  for (const f of files) {
    if (budget <= 0) break;
    const text = f.content.slice(0, budget);
    budget -= text.length;
    parts.push(`<file name="${f.name.replace(/"/g, "'")}">\n${text}\n</file>`);
  }
  return (
    `\n\nThis chat belongs to the user's project "${p.name}".` +
    (p.instructions.trim() ? `\nProject instructions (follow them):\n${p.instructions.trim()}` : "") +
    (parts.length
      ? `\nProject knowledge files — use them as the primary source when relevant and mention the file name you used:\n${parts.join("\n")}`
      : "")
  );
}

export function projectsRouter(): Router {
  const r = express.Router();
  r.use(requireUser);

  r.get(
    "/",
    ah(async (req: AuthedRequest, res) => {
      const projects = await q(
        `select p.id, p.name, p.instructions, p.updated_at,
                (select count(*)::int from conversations c where c.project_id = p.id) as chats,
                (select count(*)::int from project_files f where f.project_id = p.id) as files
           from projects p where p.user_id = $1 order by p.updated_at desc`,
        [req.user!.id]
      );
      res.json({ projects });
    })
  );

  r.post(
    "/",
    ah(async (req: AuthedRequest, res) => {
      const name = String(req.body?.name ?? "").trim().slice(0, 80);
      if (!name) throw new HttpError(400, "Layihənin adını yazın.");
      const n = await one<{ n: number }>("select count(*)::int as n from projects where user_id = $1", [req.user!.id]);
      if ((n?.n ?? 0) >= MAX_PROJECTS) throw new HttpError(400, "Layihə limiti dolub.");
      const instructions = String(req.body?.instructions ?? "").slice(0, 8000);
      const p = await one<ProjectRow>(
        "insert into projects (user_id, name, instructions) values ($1, $2, $3) returning id, name, instructions, created_at, updated_at",
        [req.user!.id, name, instructions]
      );
      res.status(201).json({ project: p });
    })
  );

  r.get(
    "/:id",
    ah(async (req: AuthedRequest, res) => {
      const p = await ownProject(req.user!.id, req.params.id);
      const files = await q(
        "select id, name, mime, size, length(content)::int as chars, created_at from project_files where project_id = $1 order by created_at asc",
        [p.id]
      );
      const conversations = await q(
        "select id, title, updated_at, pinned, archived from conversations where project_id = $1 and user_id = $2 order by updated_at desc limit 200",
        [p.id, req.user!.id]
      );
      res.json({ project: p, files, conversations });
    })
  );

  r.patch(
    "/:id",
    ah(async (req: AuthedRequest, res) => {
      const p = await ownProject(req.user!.id, req.params.id);
      const name = req.body?.name !== undefined ? String(req.body.name).trim().slice(0, 80) : p.name;
      if (!name) throw new HttpError(400, "Ad boş ola bilməz.");
      const instructions = req.body?.instructions !== undefined ? String(req.body.instructions).slice(0, 8000) : p.instructions;
      await q("update projects set name = $1, instructions = $2, updated_at = now() where id = $3", [name, instructions, p.id]);
      res.json({ ok: true });
    })
  );

  r.delete(
    "/:id",
    ah(async (req: AuthedRequest, res) => {
      const p = await ownProject(req.user!.id, req.params.id);
      // Chats are kept (they just leave the project).
      await q("delete from projects where id = $1", [p.id]);
      res.json({ ok: true });
    })
  );

  r.post(
    "/:id/files",
    ah(async (req: AuthedRequest, res) => {
      const p = await ownProject(req.user!.id, req.params.id);
      const name = String(req.body?.name ?? "fayl").slice(0, 160);
      const mime = String(req.body?.mimeType ?? "application/octet-stream").slice(0, 120);
      const b64 = typeof req.body?.data === "string" ? req.body.data : "";
      const data = Buffer.from(b64, "base64");
      if (!data.length) throw new HttpError(400, "Fayl boşdur.");
      if (data.length > MAX_FILE_BYTES) throw new HttpError(413, "Fayl 8 MB-dan böyükdür.");
      const count = await one<{ n: number }>("select count(*)::int as n from project_files where project_id = $1", [p.id]);
      if ((count?.n ?? 0) >= MAX_FILES) throw new HttpError(400, `Bir layihədə ən çox ${MAX_FILES} fayl ola bilər.`);
      let content: string;
      try {
        content = (await extractText(name, mime, data, req.user!.id)).slice(0, MAX_FILE_TEXT);
      } catch (err) {
        if (err instanceof HttpError) throw err;
        throw new HttpError(502, /RESOURCE_EXHAUSTED|429/.test(errorText(err)) ? "AI limiti dolub — faylı bir az sonra yükləyin." : "Faylı oxumaq alınmadı.");
      }
      if (!content.trim()) throw new HttpError(422, "Faylda oxunacaq mətn tapılmadı.");
      const f = await one(
        "insert into project_files (project_id, name, mime, size, content) values ($1, $2, $3, $4, $5) returning id, name, mime, size, length(content)::int as chars, created_at",
        [p.id, name, mime, data.length, content]
      );
      await q("update projects set updated_at = now() where id = $1", [p.id]);
      res.status(201).json({ file: f });
    })
  );

  r.delete(
    "/:id/files/:fid",
    ah(async (req: AuthedRequest, res) => {
      const p = await ownProject(req.user!.id, req.params.id);
      if (!UUID_RE.test(req.params.fid)) throw new HttpError(404, "Fayl tapılmadı.");
      await q("delete from project_files where id = $1 and project_id = $2", [req.params.fid, p.id]);
      res.json({ ok: true });
    })
  );

  // Move an existing chat into / out of a project.
  r.post(
    "/:id/conversations/:cid",
    ah(async (req: AuthedRequest, res) => {
      const p = await ownProject(req.user!.id, req.params.id);
      if (!UUID_RE.test(req.params.cid)) throw new HttpError(404, "Söhbət tapılmadı.");
      await q("update conversations set project_id = $1 where id = $2 and user_id = $3", [p.id, req.params.cid, req.user!.id]);
      res.json({ ok: true });
    })
  );

  return r;
}
