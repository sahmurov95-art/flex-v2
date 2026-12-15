/**
 * Restore a Flex backup into the database (only if something was lost — never needed in normal use).
 *
 *   DATABASE_URL=… BACKUP_KEY=… npx tsx server-restore.ts flex-backup-2026-12-14.json.gz flex-chats-2026-12-14.flexbk
 *
 * Restore the account backup first, then the chat backup. Existing rows are kept (insert … on conflict do nothing),
 * so running it twice is safe. Restored users have no password: they sign in with Google / e-mail link or reset it.
 * BACKUP_KEY must be the value that was set when the backup was made (or AUTH_SESSION_SECRET if BACKUP_KEY wasn't set).
 */
import fs from "node:fs";
import { pool } from "./server-db.ts";
import { openBackup } from "./server-chatbackup.ts";

const ORDER = ["users", "teams", "team_members", "projects", "project_files", "conversations", "messages", "saved_items", "kb_files", "memories", "payments", "gateway_orders", "crypto_orders", "finance_entries", "settings"];
const IDENT = /^[a-z_][a-z0-9_]*$/;

async function restoreFile(path: string) {
  const { data } = openBackup(fs.readFileSync(path), process.env.BACKUP_KEY || process.env.AUTH_SESSION_SECRET);
  const tables = Object.keys(data).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  for (const table of tables) {
    const rows = data[table] ?? [];
    if (!IDENT.test(table) || rows.length === 0) continue;
    let added = 0;
    for (const row of rows) {
      const cols = Object.keys(row).filter((c) => IDENT.test(c));
      const vals = cols.map((c) => {
        const v = row[c];
        return v !== null && typeof v === "object" ? JSON.stringify(v) : v; // jsonb columns
      });
      const sql = `insert into ${table} (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) on conflict do nothing`;
      try {
        const r = await pool.query(sql, vals);
        added += r.rowCount ?? 0;
      } catch (e) {
        console.warn(`  ${table}: skipped a row — ${(e as Error).message}`);
      }
    }
    console.log(`${table}: ${added} restored / ${rows.length} in backup`);
  }
}

const files = process.argv.slice(2);
if (!files.length) {
  console.log("Usage: npx tsx server-restore.ts <backup file> [more files]");
  process.exit(1);
}
for (const f of files) {
  console.log(`— ${f}`);
  await restoreFile(f);
}
await pool.end();
