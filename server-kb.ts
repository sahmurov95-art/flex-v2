/**
 * Company knowledge base ("Baza", #/base): price lists, standard contracts, product info.
 * Files are read like project files (Office XML / Gemini OCR / text), indexed into doc_chunks with
 * kb_scope = 'u:<userId>' (personal) or 't:<teamId>' (team — the team owner edits, every member uses it).
 * Every chat (when users.kb_use is on) gets the most relevant excerpts via `kbPrompt` — always for
 * offer / contract / price questions, otherwise only when full-text search finds matching words.
 */
import express from "express";
import type { Router } from "express";
import { requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { errorText } from "./server-ai.ts";
import { planOf } from "./server-billing.ts";
import { one, q } from "./server-db.ts";
import { formatHits, ftsQuery, indexDocument, retrieve } from "./server-docparse.ts";
import { ah, HttpError, rateLimit, UUID_RE } from "./server-http.ts";
import { extractText } from "./server-projects.ts";

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_FILE_TEXT = 2_000_000;
const LIMITS = { free: 3, paid: 50, team: 200 };
const CATEGORIES = ["prices", "contracts", "products", "other"] as const;

/** Offer / contract / price / product questions always use the base. */
const KB_INTENT =
  /təklif|kommersiya|müqavil|qiymət|tarif|endirim|smeta|hesab-faktura|faktura|invoice|offer|proposal|quot|price|pricing|contract|agreement|discount|product|məhsul|xidmət|kataloq|catalog|şirkət(imiz)?|bizim|предложени|договор|цен|прайс|скидк|продукт|teklif|sözleşme|fiyat|ürün/i;

type Team = { id: string; name: string; role: string };
const teamOf = (userId: string) =>
  one<Team>("select t.id, t.name, m.role from teams t join team_members m on m.team_id = t.id where m.user_id = $1 and t.until > now()", [userId]);

async function scopesOf(userId: string): Promise<{ scopes: string[]; team: Team | null }> {
  const team = await teamOf(userId).catch(() => null);
  return { scopes: [`u:${userId}`, ...(team ? [`t:${team.id}`] : [])], team };
}

/**
 * System-prompt addition with the company base excerpts for this question ("" when the user has no base,
 * turned it off, or nothing relevant was found). `force` = always search (offer/contract templates).
 */
export async function kbPrompt(userId: string, question: string, force = false): Promise<string> {
  const u = await one<{ kb_use: boolean }>("select kb_use from users where id = $1", [userId]);
  if (!u?.kb_use || !question.trim()) return "";
  const { scopes } = await scopesOf(userId);
  const has = await one<{ n: number }>("select count(*)::int as n from kb_files where (team_id is null and owner_id = $1) or team_id = any($2::uuid[])", [
    userId,
    scopes.filter((s) => s.startsWith("t:")).map((s) => s.slice(2)),
  ]);
  if (!has?.n) return "";
  if (!force && !KB_INTENT.test(question)) {
    const tsq = ftsQuery(question);
    if (!tsq) return "";
    const hit = await one("select 1 from doc_chunks where kb_scope = any($1::text[]) and tsv @@ to_tsquery('simple', $2) limit 1", [scopes, tsq]).catch(() => null);
    if (!hit) return "";
  }
  const hits = await retrieve({ kbScopes: scopes }, question, { k: 10, maxChars: 14_000, userId, noFallback: !force });
  if (!hits.length) return "";
  return (
    "\n\nCOMPANY KNOWLEDGE BASE (the user's / their company's own files: price lists, standard contracts, product info). " +
    "When writing commercial offers, quotes, invoices, contracts or product descriptions, take prices, currencies, discounts, terms, clause wording, " +
    "company details and product names EXACTLY from these excerpts and mention which file they come from (e.g. 'qiymət cədvəli.xlsx-ə görə'). " +
    "Never invent a price, term or product that isn't there — if something needed is missing, leave ________ and say in one line what to add to the Base. " +
    "If an excerpt is not relevant to the question, ignore it silently.\n" +
    formatHits(hits)
  );
}

const fileCols = `id, name, mime, size, category, length(content)::int as chars, created_at as "createdAt", team_id is not null as team`;

export function kbRouter(): Router {
  const r = express.Router();
  r.use(requireUser);

  r.get(
    "/",
    ah(async (req: AuthedRequest, res) => {
      const userId = req.user!.id;
      const { team } = await scopesOf(userId);
      const files = await q(
        `select ${fileCols} from kb_files where (team_id is null and owner_id = $1) or ($2::uuid is not null and team_id = $2::uuid) order by created_at desc`,
        [userId, team?.id ?? null]
      );
      const u = await one<{ kb_use: boolean }>("select kb_use from users where id = $1", [userId]);
      const plan = await planOf(req.user!);
      res.json({
        files,
        use: u?.kb_use ?? true,
        team: team ? { name: team.name, canEdit: team.role === "owner" } : null,
        limit: plan.id === "free" ? LIMITS.free : LIMITS.paid,
        teamLimit: LIMITS.team,
      });
    })
  );

  r.patch(
    "/settings",
    ah(async (req: AuthedRequest, res) => {
      await q("update users set kb_use = $1 where id = $2", [!!req.body?.use, req.user!.id]);
      res.json({ ok: true });
    })
  );

  r.post(
    "/files",
    rateLimit({ windowMs: 60_000, max: 20, key: (req) => `kb:${(req as AuthedRequest).user!.id}` }),
    ah(async (req: AuthedRequest, res) => {
      const userId = req.user!.id;
      const toTeam = req.body?.scope === "team";
      const category = CATEGORIES.includes(req.body?.category) ? (req.body.category as string) : "other";
      const name = String(req.body?.name ?? "fayl").slice(0, 160);
      const mime = String(req.body?.mimeType ?? "application/octet-stream").slice(0, 120);
      const data = Buffer.from(typeof req.body?.data === "string" ? req.body.data : "", "base64");
      if (!data.length) throw new HttpError(400, "Fayl boşdur.");
      if (data.length > MAX_FILE_BYTES) throw new HttpError(413, "Fayl 8 MB-dan böyükdür.");

      let teamId: string | null = null;
      let limit: number;
      if (toTeam) {
        const team = await teamOf(userId);
        if (!team || team.role !== "owner") throw new HttpError(403, "Komanda bazasına yalnız komanda sahibi fayl əlavə edə bilər.");
        teamId = team.id;
        limit = LIMITS.team;
      } else {
        const plan = await planOf(req.user!);
        limit = plan.id === "free" ? LIMITS.free : LIMITS.paid;
      }
      const count = await one<{ n: number }>(
        teamId ? "select count(*)::int as n from kb_files where team_id = $1" : "select count(*)::int as n from kb_files where owner_id = $1 and team_id is null",
        [teamId ?? userId]
      );
      if ((count?.n ?? 0) >= limit) throw new HttpError(400, `Bazada ən çox ${limit} fayl ola bilər.`);

      let content: string;
      try {
        content = (await extractText(name, mime, data, userId)).slice(0, MAX_FILE_TEXT);
      } catch (err) {
        if (err instanceof HttpError) throw err;
        throw new HttpError(502, /RESOURCE_EXHAUSTED|429/.test(errorText(err)) ? "AI limiti dolub — faylı bir az sonra yükləyin." : "Faylı oxumaq alınmadı.");
      }
      if (!content.trim()) throw new HttpError(422, "Faylda oxunacaq mətn tapılmadı.");
      const f = await one<{ id: string }>(
        `insert into kb_files (owner_id, team_id, category, name, mime, size, content) values ($1, $2, $3, $4, $5, $6, $7) returning ${fileCols}`,
        [userId, teamId, category, name, mime, data.length, content]
      );
      // Index now (small files take a second) so the very next chat can use it; big files finish in the background.
      const job = indexDocument({ kbFileId: f!.id, kbScope: teamId ? `t:${teamId}` : `u:${userId}`, userId }, name, content).catch((e) =>
        console.warn("[kb] index", (e as Error).message)
      );
      if (content.length < 200_000) await job;
      res.status(201).json({ file: f });
    })
  );

  r.delete(
    "/files/:id",
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(404, "Fayl tapılmadı.");
      const userId = req.user!.id;
      const team = await teamOf(userId);
      const row = await one(
        `delete from kb_files where id = $1 and ((team_id is null and owner_id = $2) or ($3::uuid is not null and team_id = $3::uuid)) returning id`,
        [req.params.id, userId, team?.role === "owner" ? team.id : null]
      );
      if (!row) throw new HttpError(404, "Fayl tapılmadı.");
      res.json({ ok: true });
    })
  );

  // Text of one file (preview on the Base page).
  r.get(
    "/files/:id",
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(404, "Fayl tapılmadı.");
      const { team } = await scopesOf(req.user!.id);
      const f = await one<{ name: string; content: string }>(
        "select name, left(content, 60000) as content from kb_files where id = $1 and ((team_id is null and owner_id = $2) or ($3::uuid is not null and team_id = $3::uuid))",
        [req.params.id, req.user!.id, team?.id ?? null]
      );
      if (!f) throw new HttpError(404, "Fayl tapılmadı.");
      res.json(f);
    })
  );

  return r;
}
