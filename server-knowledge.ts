/**
 * Flex knowledge base ("Bilik bazası") — three parts, all privacy-safe:
 *
 *  1. Training set (training_examples): when a user who opted in ("Help improve Flex", OFF by default) gives an
 *     answer 👍, the question + answer are stored WITHOUT any user id, with emails / phones / cards / keys / links
 *     scrubbed. Admin can export it as JSONL to fine-tune Flex's own model later.
 *  2. Admin knowledge (knowledge, source 'admin'): facts and documents the owner adds (Flex, Viviinn, prices, FAQ).
 *     Every chat searches it and gives the best matches to the model.
 *  3. Learned knowledge (knowledge, source 'auto', status 'pending'): after an opted-in 👍, a small model extracts
 *     general, non-personal facts from the exchange. They wait in Admin → Bilik until the owner approves them —
 *     nothing reaches other users unreviewed, so no private data leaks and no wrong "facts" spread.
 */
import express from "express";
import type { Router } from "express";
import { one, q } from "./server-db.ts";
import { ah, HttpError } from "./server-http.ts";
import { requireAdmin, requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { ai, CHAT_MODELS, errorText } from "./server-ai.ts";
import { recordAiUsage } from "./server-costs.ts";

// ---------------------------------------------------------------------------
// Privacy helpers
// ---------------------------------------------------------------------------

/** Removes personal data that must never land in shared data: e-mails, phones, cards, IBANs, keys, link parameters. */
export function scrub(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
    .replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/g, "[iban]")
    .replace(/\b(?:\d[ -]?){13,19}\b/g, "[card]")
    .replace(/\+?\d[\d\s().-]{7,}\d/g, "[phone]")
    .replace(/\b(?:sk|pk|rk|ghp|gho|xox[abp]|AIza)[-_A-Za-z0-9]{12,}\b/g, "[key]")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[token]")
    .replace(/(https?:\/\/[^\s?#)]+)[?#][^\s)]*/g, "$1");
}

const SECRETISH = /password|parol|şifrə|пароль|passwort|\[card\]|\[iban\]|\[key\]/i;

async function optedIn(userId: string): Promise<boolean> {
  const r = await one<{ improve_opt_in: boolean }>("select improve_opt_in from users where id = $1", [userId]);
  return r?.improve_opt_in === true;
}

// ---------------------------------------------------------------------------
// 1 + 3: learn from a 👍 (only with consent)
// ---------------------------------------------------------------------------

/** Called after a feedback click. Never throws, never blocks the response. */
export async function learnFromFeedback(userId: string, messageId: string, value: number): Promise<void> {
  try {
    if (value !== 1 || !(await optedIn(userId))) return;
    const answer = await one<{ content: string; conversation_id: string; created_at: string; kind: string }>(
      `select m.content, m.conversation_id, m.created_at, m.kind from messages m
         join conversations c on c.id = m.conversation_id
        where m.id = $1 and m.role = 'assistant' and c.user_id = $2 and not c.temporary`,
      [messageId, userId]
    );
    if (!answer || answer.kind !== "text" || answer.content.length < 20) return;
    const question = await one<{ content: string }>(
      `select content from messages where conversation_id = $1 and role = 'user' and created_at < $2
        order by created_at desc limit 1`,
      [answer.conversation_id, answer.created_at]
    );
    if (!question?.content?.trim()) return;

    const prompt = scrub(question.content).slice(0, 4000);
    const reply = scrub(answer.content).slice(0, 12000);
    if (SECRETISH.test(prompt) || SECRETISH.test(reply)) return;
    const dup = await one("select 1 from training_examples where prompt = $1 and answer = $2", [prompt, reply]);
    if (!dup) await q("insert into training_examples (prompt, answer) values ($1, $2)", [prompt, reply]);

    await proposeFacts(prompt, reply);
  } catch (err) {
    console.warn("[knowledge] learn:", errorText(err).slice(0, 160));
  }
}

/** Asks a small model for general, durable, non-personal facts; stores them as 'pending' for the owner to review. */
async function proposeFacts(question: string, answer: string): Promise<void> {
  // Keep the review queue small and the cost tiny.
  const today = await one<{ n: number }>("select count(*)::int as n from knowledge where source = 'auto' and created_at > now() - interval '1 day'");
  if ((today?.n ?? 0) >= 40) return;
  const model = CHAT_MODELS["flex-flash"].id;
  const res = await ai().models.generateContent({
    model,
    contents: [
      {
        role: "user",
        parts: [
          {
            text:
              `From this Q&A, extract at most 2 GENERAL facts that would help answer OTHER people's questions later ` +
              `(how something works, a definition, a procedure, a stable fact about a public product or place).\n` +
              `Rules: NOTHING about the person asking, their family, work, plans, money, health or location; no names of private people; ` +
              `no secrets; nothing time-sensitive (prices, news, "today"); nothing that is just opinion. If unsure, return [].\n` +
              `Return JSON: [{"title": "short title", "content": "1-3 sentences, in the language of the Q&A"}]\n\n` +
              `Q: ${question.slice(0, 2000)}\nA: ${answer.slice(0, 4000)}`,
          },
        ],
      },
    ],
    config: { responseMimeType: "application/json", abortSignal: AbortSignal.timeout(20_000) },
  });
  const u = res.usageMetadata;
  recordAiUsage({ kind: "chat", model, input: u?.promptTokenCount ?? 0, output: u?.candidatesTokenCount ?? 0, userId: null });
  const list = JSON.parse(res.text ?? "[]") as Array<{ title?: unknown; content?: unknown }>;
  for (const f of Array.isArray(list) ? list.slice(0, 2) : []) {
    const title = scrub(String(f.title ?? "")).trim().slice(0, 120);
    const content = scrub(String(f.content ?? "")).trim().slice(0, 800);
    if (title.length < 3 || content.length < 15 || SECRETISH.test(content)) continue;
    const exists = await one("select 1 from knowledge where lower(title) = lower($1)", [title]);
    if (!exists) await q("insert into knowledge (title, content, status, source) values ($1, $2, 'pending', 'auto')", [title, content]);
  }
}

// ---------------------------------------------------------------------------
// 2: use approved knowledge in answers
// ---------------------------------------------------------------------------

/** Best approved entries for this question, as a system-prompt block ("" when nothing matches). */
export async function knowledgePrompt(question: string, opts: { limit?: number; maxChars?: number } = {}): Promise<string> {
  const limit = Math.min(10, opts.limit ?? 3);
  const maxChars = opts.maxChars ?? 2400;
  const words = [...new Set((question.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).slice(0, 14))];
  if (!words.length) return "";
  // Prefix match ("otel:*" also finds "otellər") so Azerbaijani/Turkish suffixes still match.
  const tsq = words.map((w) => `${w.slice(0, 7)}:*`).join(" | ");
  const rows = await q<{ id: string; title: string; content: string }>(
    `select id, title, content from knowledge
      where status = 'active' and to_tsvector('simple', title || ' ' || content) @@ to_tsquery('simple', $1)
      order by ts_rank(to_tsvector('simple', title || ' ' || content), to_tsquery('simple', $1)) desc
      limit $2`,
    [tsq, limit]
  );
  if (!rows.length) return "";
  void q("update knowledge set uses = uses + 1 where id = any($1::uuid[])", [rows.map((r) => r.id)]).catch(() => {});
  let text = "";
  for (const r of rows) {
    let add = `- ${r.title}: ${r.content}\n`;
    const room = maxChars - text.length;
    if (room < 200) break;
    if (add.length > room) add = add.slice(0, room - 2) + "…\n"; // a long entry (e.g. a whole policy) is cut, not dropped
    text += add;
  }
  return (
    "\n\nFLEX KNOWLEDGE BASE (verified by the Flex team; use it when it is relevant to the question, " +
    "and prefer it over your own memory for these topics; don't mention the knowledge base itself):\n" +
    text
  );
}

// ---------------------------------------------------------------------------
// Routes: /api/knowledge
// ---------------------------------------------------------------------------

export function knowledgeRouter(): Router {
  const r = express.Router();

  // The person's own consent switch (Settings → Privacy).
  r.get(
    "/consent",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      res.json({ improve: await optedIn(req.user!.id) });
    })
  );
  r.patch(
    "/consent",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      await q("update users set improve_opt_in = $1 where id = $2", [req.body?.improve === true, req.user!.id]);
      res.json({ ok: true });
    })
  );

  // ---- Admin ----
  r.get(
    "/admin",
    requireUser,
    requireAdmin,
    ah(async (_req, res) => {
      const items = await q("select id, title, content, status, source, uses, created_at, updated_at from knowledge order by (status = 'pending') desc, updated_at desc limit 500");
      const stats = await one<{ examples: number; optins: number }>(
        "select (select count(*)::int from training_examples) as examples, (select count(*)::int from users where improve_opt_in) as optins"
      );
      res.json({ items, examples: stats?.examples ?? 0, optins: stats?.optins ?? 0 });
    })
  );

  r.post(
    "/admin",
    requireUser,
    requireAdmin,
    ah(async (req, res) => {
      const title = String(req.body?.title ?? "").trim().slice(0, 120);
      const content = String(req.body?.content ?? "").trim().slice(0, 8000);
      if (title.length < 2 || content.length < 5) throw new HttpError(400, "Başlıq və mətn yazın.");
      const row = await one("insert into knowledge (title, content, status, source) values ($1, $2, 'active', 'admin') returning *", [title, content]);
      res.status(201).json(row);
    })
  );

  r.patch(
    "/admin/:id",
    requireUser,
    requireAdmin,
    ah(async (req, res) => {
      const status = ["active", "pending", "off"].includes(req.body?.status) ? req.body.status : null;
      const title = typeof req.body?.title === "string" ? req.body.title.trim().slice(0, 120) : null;
      const content = typeof req.body?.content === "string" ? req.body.content.trim().slice(0, 8000) : null;
      const row = await one(
        `update knowledge set status = coalesce($1, status), title = coalesce($2, title), content = coalesce($3, content), updated_at = now()
          where id = $4 returning *`,
        [status, title, content, req.params.id]
      );
      if (!row) throw new HttpError(404, "Tapılmadı.");
      res.json(row);
    })
  );

  r.delete(
    "/admin/:id",
    requireUser,
    requireAdmin,
    ah(async (req, res) => {
      await q("delete from knowledge where id = $1", [req.params.id]);
      res.json({ ok: true });
    })
  );

  // Training set export (JSONL, chat format) — for fine-tuning an own model later.
  r.get(
    "/admin/training.jsonl",
    requireUser,
    requireAdmin,
    ah(async (_req, res) => {
      const rows = await q<{ prompt: string; answer: string }>("select prompt, answer from training_examples order by id");
      res.setHeader("Content-Type", "application/jsonl; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="flex-training-${new Date().toISOString().slice(0, 10)}.jsonl"`);
      res.send(
        rows.map((r) => JSON.stringify({ messages: [{ role: "user", content: r.prompt }, { role: "assistant", content: r.answer }] })).join("\n")
      );
    })
  );

  r.delete(
    "/admin/training",
    requireUser,
    requireAdmin,
    ah(async (_req, res) => {
      await q("delete from training_examples");
      res.json({ ok: true });
    })
  );

  return r;
}
