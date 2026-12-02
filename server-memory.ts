/**
 * Memory: short facts Flex remembers about a user across chats (name, work, preferences, ongoing projects).
 * - After every 3rd user message in a chat, a cheap background call extracts new facts / outdated ones.
 * - Facts are injected into the system prompt of every new chat.
 * - Users see, delete or switch off memory in Settings → Personalization.
 */
import express from "express";
import type { Router } from "express";
import { ai, CHAT_MODELS, errorText } from "./server-ai.ts";
import { requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { recordAiUsage } from "./server-costs.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError, UUID_RE } from "./server-http.ts";

const MAX_MEMORIES = 40;
const MAX_LEN = 220;

interface MemoryRow {
  id: string;
  content: string;
  created_at: string;
}

export async function memoryEnabled(userId: string): Promise<boolean> {
  const r = await one<{ memory_enabled: boolean }>("select memory_enabled from users where id = $1", [userId]);
  return r?.memory_enabled !== false;
}

/** Text block for the system prompt ("" when memory is off or empty). */
export async function memoryPrompt(userId: string): Promise<string> {
  if (!(await memoryEnabled(userId))) return "";
  const rows = await q<MemoryRow>("select id, content, created_at from memories where user_id = $1 order by created_at asc limit $2", [
    userId,
    MAX_MEMORIES,
  ]);
  if (!rows.length) return "";
  return (
    "\n\nWhat you remember about this user from earlier chats (use naturally when relevant; never list it unprompted; " +
    "if the user says something here is wrong, believe the user):\n" +
    rows.map((r) => `- ${r.content}`).join("\n")
  );
}

/**
 * Background: look at the latest exchange and update the memory list. Never throws, never blocks the reply.
 * Runs only every 3rd user message per chat (or when the user explicitly asks Flex to remember something).
 */
export async function updateMemory(userId: string, conversationId: string, lastUser: string, lastReply: string): Promise<void> {
  try {
    if (!lastUser.trim() || !(await memoryEnabled(userId))) return;
    const explicit = /yadda saxla|xatırla|unutma|remember|запомни|hatırla|unut|forget/i.test(lastUser);
    const n = await one<{ n: string }>("select count(*)::text as n from messages where conversation_id = $1 and role = 'user'", [conversationId]);
    if (!explicit && Number(n?.n ?? 0) % 3 !== 1) return; // 1st, 4th, 7th … message

    const recent = await q<{ role: string; content: string }>(
      "select role, content from messages where conversation_id = $1 order by created_at desc limit 6",
      [conversationId]
    );
    const existing = await q<MemoryRow>("select id, content, created_at from memories where user_id = $1 order by created_at asc", [userId]);
    const transcript = recent
      .reverse()
      .map((m) => `${m.role === "user" ? "USER" : "ASSISTANT"}: ${m.content.slice(0, 1500)}`)
      .join("\n");

    const prompt =
      `You maintain a short long-term memory about a user of an AI assistant.\n` +
      `Existing memories (id: text):\n${existing.map((m) => `${m.id}: ${m.content}`).join("\n") || "(none)"}\n\n` +
      `Latest conversation:\n${transcript}\n\n` +
      `Return JSON {"add": string[], "remove": string[]}.\n` +
      `- "add": NEW durable facts worth remembering for future chats: name, job, location, family, goals, ongoing projects, ` +
      `tools they use, writing/answer preferences, language preference, or anything the user explicitly asked to remember. ` +
      `One short sentence each, written in the user's language, max 200 characters. Do not repeat existing memories.\n` +
      `- "remove": ids of existing memories that are now wrong or the user asked to forget.\n` +
      `- NEVER store passwords, card numbers, API keys, health diagnoses, or other secrets. Skip one-off task details.\n` +
      `- If nothing is worth remembering, return {"add": [], "remove": []}.`;

    const model = CHAT_MODELS["flex-flash"].id;
    const res = await ai().models.generateContent({
      model,
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      config: { responseMimeType: "application/json", abortSignal: AbortSignal.timeout(20_000) },
    });
    const u = res.usageMetadata;
    recordAiUsage({ kind: "chat", model, input: u?.promptTokenCount ?? 0, output: u?.candidatesTokenCount ?? 0, userId });

    const parsed = JSON.parse(res.text ?? "{}") as { add?: unknown; remove?: unknown };
    const ids = new Set(existing.map((m) => m.id));
    const remove = Array.isArray(parsed.remove) ? parsed.remove.filter((x): x is string => typeof x === "string" && ids.has(x)) : [];
    if (remove.length) await q("delete from memories where user_id = $1 and id = any($2::uuid[])", [userId, remove]);

    const SECRET = /\b(?:\d[ -]?){13,19}\b|sk-[A-Za-z0-9]{10,}|password|parol|şifrə|пароль/i;
    const have = new Set(existing.map((m) => m.content.toLowerCase()));
    const add = (Array.isArray(parsed.add) ? parsed.add : [])
      .filter((x): x is string => typeof x === "string")
      .map((x) => x.trim().slice(0, MAX_LEN))
      .filter((x) => x.length > 3 && !SECRET.test(x) && !have.has(x.toLowerCase()))
      .slice(0, 5);
    for (const content of add) await q("insert into memories (user_id, content) values ($1, $2)", [userId, content]);

    // Keep the newest MAX_MEMORIES.
    await q(
      `delete from memories where user_id = $1 and id not in (
         select id from memories where user_id = $1 order by created_at desc limit $2)`,
      [userId, MAX_MEMORIES]
    );
  } catch (err) {
    if (!/RESOURCE_EXHAUSTED|429/.test(errorText(err))) console.warn("[memory] update failed:", errorText(err).slice(0, 200));
  }
}

export function memoryRouter(): Router {
  const r = express.Router();

  r.get(
    "/",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const items = await q<MemoryRow>("select id, content, created_at from memories where user_id = $1 order by created_at desc", [req.user!.id]);
      res.json({ enabled: await memoryEnabled(req.user!.id), items });
    })
  );

  r.patch(
    "/",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      await q("update users set memory_enabled = $1 where id = $2", [req.body?.enabled !== false, req.user!.id]);
      res.json({ ok: true });
    })
  );

  r.post(
    "/",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const content = String(req.body?.content ?? "").trim().slice(0, MAX_LEN);
      if (content.length < 2) throw new HttpError(400, "Boş ola bilməz.");
      const row = await one<MemoryRow>("insert into memories (user_id, content) values ($1, $2) returning id, content, created_at", [req.user!.id, content]);
      res.status(201).json(row);
    })
  );

  r.delete(
    "/:id",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      if (req.params.id === "all") await q("delete from memories where user_id = $1", [req.user!.id]);
      else {
        if (!UUID_RE.test(req.params.id)) throw new HttpError(400, "Yanlış ID.");
        await q("delete from memories where user_id = $1 and id = $2", [req.user!.id, req.params.id]);
      }
      res.json({ ok: true });
    })
  );

  return r;
}
