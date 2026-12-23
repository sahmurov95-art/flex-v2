import { one, q } from "./server-db.ts";
import { HttpError } from "./server-http.ts";
import { isAdminEmail } from "./server-config.ts";
import { objDelete, objEnabled, objGet, objPut } from "./server-objstore.ts";
import crypto from "node:crypto";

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

/**
 * Media files live in the S3 bucket when one is connected (server-objstore) — the database keeps only a small row
 * (mime, owner, storage_key, empty data). Without a bucket, or if the bucket refuses, the bytes go into the database
 * as before, so a save never fails because of storage.
 */
export async function saveMedia(userId: string, mimeType: string, base64: string): Promise<string> {
  if (objEnabled()) {
    const id = crypto.randomUUID();
    const key = `media/${id}`;
    try {
      await objPut(key, Buffer.from(base64, "base64"), mimeType);
      await q("insert into media (id, user_id, mime_type, data, storage_key) values ($1, $2, $3, ''::bytea, $4)", [id, userId, mimeType, key]);
      return `/api/media/${id}`;
    } catch (e) {
      console.error("[media] bucket save failed, keeping it in the database:", (e as Error).message);
    }
  }
  const row = await one<{ id: string }>(
    "insert into media (user_id, mime_type, data) values ($1, $2, decode($3, 'base64')) returning id",
    [userId, mimeType, base64]
  );
  return `/api/media/${row!.id}`;
}

/** One media file with its bytes (from the bucket or the database); `userId` limits it to the owner. */
export async function getMediaRow(id: string, userId?: string): Promise<{ mime_type: string; data: Buffer } | null> {
  const row = await one<{ mime_type: string; data: Buffer | null; storage_key: string | null }>(
    userId ? "select mime_type, data, storage_key from media where id = $1 and user_id = $2" : "select mime_type, data, storage_key from media where id = $1",
    userId ? [id, userId] : [id]
  );
  if (!row) return null;
  if (row.storage_key) {
    const data = await objGet(row.storage_key);
    return data ? { mime_type: row.mime_type, data } : null;
  }
  return { mime_type: row.mime_type, data: row.data ?? Buffer.alloc(0) };
}

/** Replace a file's bytes in place (same id, same place). */
export async function setMediaData(id: string, data: Buffer): Promise<void> {
  const row = await one<{ mime_type: string; storage_key: string | null }>("select mime_type, storage_key from media where id = $1", [id]);
  if (!row) return;
  if (row.storage_key) await objPut(row.storage_key, data, row.mime_type);
  else await q("update media set data = $1 where id = $2", [data, id]);
}

/** Delete a media row and its bucket object. `where` adds a condition (e.g. owner check) with $2… params. */
export async function deleteMedia(id: string, where = "", params: unknown[] = []): Promise<void> {
  const rows = await q<{ storage_key: string | null }>(`delete from media where id = $1 ${where} returning storage_key`, [id, ...params]);
  for (const r of rows) if (r.storage_key) await objDelete(r.storage_key).catch(() => {});
}

/**
 * Move old database files into the bucket in the background (biggest first — they free the most space), a few at a
 * time so the server stays fast. Runs until nothing is left; started on boot when a bucket is connected.
 */
let migrating = false;
export async function migrateMediaToBucket(onError: (e: unknown) => void): Promise<number> {
  if (migrating || !objEnabled()) return 0;
  migrating = true;
  let moved = 0;
  try {
    for (;;) {
      const batch = await q<{ id: string; mime_type: string; data: Buffer }>(
        "select id, mime_type, data from media where storage_key is null and length(data) > 0 order by length(data) desc limit 3"
      );
      if (!batch.length) break;
      for (const m of batch) {
        const key = `media/${m.id}`;
        await objPut(key, m.data, m.mime_type);
        await q("update media set storage_key = $2, data = ''::bytea where id = $1 and storage_key is null", [m.id, key]);
        moved++;
      }
      if (moved % 30 === 0) await q("vacuum media").catch(() => {}); // freed pages become reusable
      await new Promise((r) => setTimeout(r, 400));
    }
    if (moved) await q("vacuum media").catch(() => {});
  } catch (e) {
    onError(e);
  } finally {
    migrating = false;
  }
  return moved;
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
