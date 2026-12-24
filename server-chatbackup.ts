/**
 * Chat backups (encrypted).
 *
 * The nightly backup (server-growth.ts) keeps accounts, payments and settings but not chats. Railway Hobby has no
 * automatic database snapshots, so if the database is lost, users' chats would be gone. This makes a weekly
 * backup of chats, messages, projects and project files (text only — generated images/videos stay out, they're
 * too big), ENCRYPTED with AES-256-GCM, e-mailed to the admins (Monday ~03:00 Baku) and downloadable from
 * Admin → Sistem. Gmail only ever holds ciphertext: nobody can read users' chats from the mail.
 *
 * Key: BACKUP_KEY (Railway variable) if set, otherwise AUTH_SESSION_SECRET. Keep that value safe —
 * without it a backup can't be opened. Restore: `npx tsx server-restore.ts <file>` (see that file).
 *
 * File format: "FLEXBK1" | salt(16) | iv(12) | tag(16) | AES-256-GCM(gzip(JSON)).
 */
import crypto from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { config } from "./server-config.ts";
import { q } from "./server-db.ts";
import { emailConfigured, noticeMail, sendEmail } from "./server-email.ts";

const MAGIC = Buffer.from("FLEXBK1");

function secret(): string {
  return process.env.BACKUP_KEY || config.sessionSecret || "";
}

export function encryptBackup(plain: Buffer, pass = secret()): Buffer {
  if (!pass) throw new Error("No BACKUP_KEY / AUTH_SESSION_SECRET");
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(pass, salt, 32);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), body]);
}

export function decryptBackup(file: Buffer, pass = secret()): Buffer {
  if (!file.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("Not a Flex encrypted backup");
  let o = MAGIC.length;
  const salt = file.subarray(o, (o += 16));
  const iv = file.subarray(o, (o += 12));
  const tag = file.subarray(o, (o += 16));
  const key = crypto.scryptSync(pass, salt, 32);
  const d = crypto.createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(file.subarray(o)), d.final()]);
}

/** Read a backup file (plain .json.gz or encrypted .flexbk) → parsed JSON. */
export function openBackup(file: Buffer, pass?: string): { data: Record<string, Record<string, unknown>[]> } {
  const gz = file.subarray(0, MAGIC.length).equals(MAGIC) ? decryptBackup(file, pass) : file;
  return JSON.parse(gunzipSync(gz).toString("utf8"));
}

// Temporary chats are skipped (they are deleted after 24 h anyway). Order matters for restore (parents first).
const CHAT_TABLES: Array<[string, string]> = [
  ["projects", "select * from projects"],
  ["project_files", "select * from project_files"],
  ["conversations", "select * from conversations where temporary = false"],
  ["messages", "select m.* from messages m join conversations c on c.id = m.conversation_id where c.temporary = false"],
  ["saved_items", "select * from saved_items"],
  ["kb_files", "select * from kb_files"],
];

/** Pages through big tables so memory stays small. */
async function readAll(sql: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  const page = 5000;
  for (let off = 0; ; off += page) {
    const rows = await q<Record<string, unknown>>(`${sql} order by 1 limit ${page} offset ${off}`);
    out.push(...rows);
    if (rows.length < page) break;
  }
  return out;
}

export async function buildChatBackup(): Promise<{ file: Buffer; name: string; counts: Record<string, number> }> {
  const data: Record<string, unknown[]> = {};
  const counts: Record<string, number> = {};
  for (const [name, sql] of CHAT_TABLES) {
    try {
      data[name] = await readAll(sql);
    } catch {
      data[name] = [];
    }
    counts[name] = data[name].length;
  }
  const stamp = new Date().toISOString().slice(0, 10);
  const json = JSON.stringify({ app: "Flex", kind: "chats", createdAt: new Date().toISOString(), data });
  return { file: encryptBackup(gzipSync(json)), name: `flex-chats-${stamp}.flexbk`, counts };
}

const MAIL_LIMIT = 35 * 1024 * 1024; // Resend allows ~40 MB per e-mail

export async function emailChatBackup() {
  if (!emailConfigured() || config.adminEmails.length === 0 || !secret()) return;
  const { file, name, counts } = await buildChatBackup();
  const summary = Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(", ");
  const mb = (file.length / 1024 / 1024).toFixed(1);
  const big = noticeMail({
    title: `Həftəlik söhbət nüsxəsi çox böyükdür (${mb} MB)`,
    body: "E-poçtla göndərmək üçün çox böyükdür. Admin → Bu gün → “Söhbət nüsxəsini yüklə” ilə endirin.",
  });
  const day = name.slice(11, 21); // flex-chats-YYYY-MM-DD.flexbk
  const ok = noticeMail({
    title: `Həftəlik söhbət nüsxəsi — ${day}`,
    body: `Bütün söhbətlərin şifrələnmiş nüsxəsi əlavədədir (${mb} MB).`,
    rows: Object.entries(counts).map(([k, v]) => [({ projects: "Layihələr", project_files: "Layihə faylları", conversations: "Söhbətlər", messages: "Mesajlar", saved_items: "Yadda saxlananlar", kb_files: "Baza faylları" } as Record<string, string>)[k] ?? k, v] as [string, number]),
    note: "Faylı yalnız Railway-dəki BACKUP_KEY (yoxdursa AUTH_SESSION_SECRET) ilə açmaq olar. Yalnız nəsə itərsə bərpa üçündür. Məktubu silmə.",
  });
  for (const to of config.adminEmails) {
    if (file.length > MAIL_LIMIT) {
      await sendEmail(to, `Flex — söhbət nüsxəsi çox böyükdür (${mb} MB)`, big.text, big.html);
      continue;
    }
    await sendEmail(to, `Flex — həftəlik söhbət nüsxəsi ${day}`, ok.text, ok.html, [{ filename: name, content: file.toString("base64") }]);
  }
}
