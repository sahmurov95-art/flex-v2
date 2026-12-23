/**
 * Projects: a folder of chats with its own instructions and knowledge files.
 * Every chat inside a project gets the project's instructions + file contents in its system prompt.
 * Files are stored as extracted text (PDF/images via Gemini, DOCX via its XML, text files as-is).
 */
import { assertAiBudget } from "./server-billing.ts";
import express from "express";
import type { Router } from "express";
import { ai, CHAT_MODELS, errorText } from "./server-ai.ts";
import { requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { recordAiUsage } from "./server-costs.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError, UUID_RE } from "./server-http.ts";
import { formatHits, indexDocument, isIndexed, officeKind, parseOffice, retrieve } from "./server-docparse.ts";

const MAX_PROJECTS = 100;
const MAX_FILES = 20;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_FILE_TEXT = 2_000_000; // big files are searched with RAG, not pasted whole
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

export async function extractText(name: string, mime: string, data: Buffer, userId: string): Promise<string> {
  if (mime.startsWith("text/") || mime === "application/json" || TEXT_EXT.test(name)) return data.toString("utf8");
  const office = officeKind(name, mime);
  if (office) return parseOffice(office, data); // Word, Excel (every sheet), PowerPoint (slides + notes)
  if (mime === "application/pdf" || mime.startsWith("image/")) {
    await assertAiBudget(userId); // OCR costs money: same limits as chat (free pool included)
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
                "Extract ALL text of this file faithfully, in its original language, as Markdown — this is OCR: also read scanned " +
                "pages, photos of documents and handwriting. Keep headings, lists and tables (as Markdown tables). For PDFs start every " +
                "page with a line '--- Page N ---'. For pictures or charts, describe what they show in one or two sentences. No commentary.",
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
  throw new HttpError(415, "Bu fayl növü dəstəklənmir. PDF, Word, Excel, PowerPoint, şəkil və ya mətn faylı yükləyin.");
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
export async function projectPrompt(conversationId: string, question = ""): Promise<string> {
  const p = await one<{ id: string; name: string; instructions: string; user_id: string }>(
    `select p.id, p.name, p.instructions, p.user_id from conversations c join projects p on p.id = c.project_id where c.id = $1`,
    [conversationId]
  );
  if (!p) return "";
  const files = await q<{ id: string; name: string; content: string }>(
    "select id, name, content from project_files where project_id = $1 order by created_at asc",
    [p.id]
  );
  const total = files.reduce((n, f) => n + f.content.length, 0);
  let knowledge = "";
  if (total <= MAX_PROJECT_CONTEXT) {
    // Small enough: the model reads every file in full (most accurate).
    knowledge = files.map((f) => `<file name="${f.name.replace(/"/g, "'")}">\n${f.content}\n</file>`).join("\n");
  } else {
    // Too big to read whole: search the files for the parts that answer this question (RAG).
    for (const f of files) if (!(await isIndexed({ projectFileId: f.id }))) await indexDocument({ projectFileId: f.id, projectId: p.id, userId: p.user_id }, f.name, f.content);
    const hits = await retrieve({ projectId: p.id }, question || "overview summary main points", { k: 18, maxChars: 60_000, userId: p.user_id });
    knowledge =
      `(The files are large: ${Math.round(total / 1000)}k characters. Below are the excerpts that best match the user's question. ` +
      `Files in the project: ${files.map((f) => f.name).join(", ")}. If the answer isn't in these excerpts, say so and suggest a more specific question.)\n` +
      formatHits(hits);
  }
  return (
    `\n\nThis chat belongs to the user's project "${p.name}".` +
    (p.instructions.trim() ? `\nProject instructions (follow them):\n${p.instructions.trim()}` : "") +
    (knowledge
      ? `\nProject knowledge files — use them as the primary source when relevant; name the file (and page / sheet / slide / section) you used:\n${knowledge}`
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
      // Index for search (RAG) in the background — used when the project's files are too big to give whole.
      void indexDocument({ projectFileId: (f as { id: string }).id, projectId: p.id, userId: req.user!.id }, name, content).catch((e) =>
        console.warn("[rag] index", (e as Error).message)
      );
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
