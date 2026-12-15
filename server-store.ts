import { one, q } from "./server-db.ts";
import { HttpError } from "./server-http.ts";
import { isAdminEmail } from "./server-config.ts";

/** Admins (ADMIN_EMAILS) are never limited: their generations are logged for cost tracking but no credits are taken. */
async function isAdminUser(userId: string): Promise<boolean> {
  const u = await one<{ email: string }>("select email from users where id = $1", [userId]);
  return !!u && isAdminEmail(u.email);
}

// ---------------------------------------------------------------------------
// Credits — atomic charge / refund so balances can never go negative.
// ---------------------------------------------------------------------------

export async function chargeCredits(userId: string, amount: number, kind: string, moderationId?: string | null): Promise<number> {
  if (amount <= 0) {
    const row = await one<{ credits: number }>("select credits from users where id = $1", [userId]);
    return row?.credits ?? 0;
  }
  if (await isAdminUser(userId)) {
    await q("insert into usage_events (user_id, kind, credits, moderation_id) values ($1, $2, 0, $3)", [userId, kind, moderationId ?? null]);
    const me = await one<{ credits: number }>("select credits from users where id = $1", [userId]);
    return me?.credits ?? 0;
  }
  const row = await one<{ credits: number }>(
    "update users set credits = credits - $1 where id = $2 and credits >= $1 returning credits",
    [amount, userId]
  );
  if (!row) throw new HttpError(402, "Kifayət qədər kreditiniz yoxdur.", "INSUFFICIENT_CREDITS");
  await q("insert into usage_events (user_id, kind, credits, moderation_id) values ($1, $2, $3, $4)", [userId, kind, amount, moderationId ?? null]);
  return row.credits;
}

export async function refundCredits(userId: string, amount: number, kind: string): Promise<void> {
  if (amount <= 0 || (await isAdminUser(userId))) return;
  await q("update users set credits = credits + $1 where id = $2", [amount, userId]);
  await q("insert into usage_events (user_id, kind, credits) values ($1, $2, $3)", [userId, `${kind}_refund`, -amount]);
}

export const logUsage = (userId: string, kind: string) =>
  q("insert into usage_events (user_id, kind) values ($1, $2)", [userId, kind]);

// ---------------------------------------------------------------------------
// Media
// ---------------------------------------------------------------------------

export async function saveMedia(userId: string, mimeType: string, base64: string): Promise<string> {
  const row = await one<{ id: string }>(
    "insert into media (user_id, mime_type, data) values ($1, $2, decode($3, 'base64')) returning id",
    [userId, mimeType, base64]
  );
  return `/api/media/${row!.id}`;
}

// ---------------------------------------------------------------------------
// Conversations & messages
// ---------------------------------------------------------------------------

export interface MessageRow {
  id: string;
  role: "user" | "assistant";
  kind: "text" | "image" | "video";
  content: string;
  media_url: string | null;
  meta: Record<string, unknown>;
  created_at: string;
}

/** Returns an owned conversation id, creating one when none is given. */
export async function ensureConversation(
  userId: string,
  conversationId: unknown,
  titleSeed: string,
  temporary = false
): Promise<{ id: string; created: boolean; title: string; temporary: boolean }> {
  if (typeof conversationId === "string" && conversationId) {
    const conv = await one<{ id: string; title: string; temporary: boolean }>(
      "select id, title, temporary from conversations where id = $1 and user_id = $2",
      [conversationId, userId]
    );
    if (!conv) throw new HttpError(404, "Söhbət tapılmadı.");
    return { id: conv.id, created: false, title: conv.title, temporary: conv.temporary };
  }
  const title = makeTitle(titleSeed);
  const conv = await one<{ id: string }>(
    "insert into conversations (user_id, title, temporary) values ($1, $2, $3) returning id",
    [userId, title, temporary]
  );
  return { id: conv!.id, created: true, title, temporary };
}

export async function addMessage(
  conversationId: string,
  m: { role: "user" | "assistant"; kind?: string; content: string; mediaUrl?: string | null; meta?: object }
): Promise<MessageRow> {
  const row = await one<MessageRow>(
    `insert into messages (conversation_id, role, kind, content, media_url, meta)
     values ($1, $2, $3, $4, $5, $6) returning *`,
    [conversationId, m.role, m.kind ?? "text", m.content, m.mediaUrl ?? null, JSON.stringify(m.meta ?? {})]
  );
  await q("update conversations set updated_at = now() where id = $1", [conversationId]);
  return row!;
}

export const recentMessages = (conversationId: string, limit = 24) =>
  q<MessageRow>(
    `select * from (
       select * from messages where conversation_id = $1 order by created_at desc limit $2
     ) t order by created_at asc`,
    [conversationId, limit]
  );

function makeTitle(seed: string): string {
  const clean = seed.replace(/\s+/g, " ").trim();
  if (!clean) return "Yeni söhbət";
  return clean.length > 60 ? `${clean.slice(0, 57)}…` : clean;
}
