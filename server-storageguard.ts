/**
 * Never a full database again (owner 2026-12-23 'birdə bu problem olmasın — müştəri olanda biabır olarıq'):
 * 1. When an S3 bucket is connected, old pictures/videos are moved out of Postgres in the background (biggest first),
 *    new ones go straight to the bucket (saveMedia) — the database then holds only text.
 * 2. Every hour the database size is compared with the volume (DB_VOLUME_MB, default 5000): at 75 % the admins get a
 *    push + Admin → Xətalar 'disk' (once per 12 h), at 90 % again with 'təcili'.
 */
import { one } from "./server-db.ts";
import { notifyAdmins } from "./server-adminnotify.ts";
import { recordError } from "./server-system.ts";
import { migrateMediaToBucket } from "./server-store.ts";
import { objEnabled } from "./server-objstore.ts";

let lastWarn = 0;
async function checkDisk(): Promise<void> {
  const row = await one<{ bytes: string }>("select pg_database_size(current_database())::text as bytes").catch(() => null);
  if (!row) return;
  const usedMb = Number(row.bytes) / 1024 / 1024;
  const limitMb = Number(process.env.DB_VOLUME_MB) || 5000;
  const pct = Math.round((usedMb / limitMb) * 100);
  if (pct < 75 || Date.now() - lastWarn < 12 * 3600_000) return;
  lastWarn = Date.now();
  const urgent = pct >= 90;
  const msg = `Verilənlər bazası ${Math.round(usedMb)} MB / ${limitMb} MB (${pct} %)${objEnabled() ? "" : " — fayl anbarı (Bucket) qoşulmayıb"}`;
  recordError("disk", new Error(msg));
  await notifyAdmins(urgent ? "⚠️ Disk dolmaq üzrədir — təcili" : "Disk dolur", msg).catch(() => {});
}

async function migrate(): Promise<void> {
  const moved = await migrateMediaToBucket((e) => recordError("fayl-anbarı", e));
  if (moved) console.log(`[storage] moved ${moved} media files to the bucket`);
}

export function startStorageGuard(): void {
  setTimeout(() => void checkDisk(), 90_000);
  setInterval(() => void checkDisk(), 3600_000);
  if (!objEnabled()) return;
  setTimeout(() => void migrate(), 60_000);
  setInterval(() => void migrate(), 30 * 60_000); // picks up anything saved to the database while the bucket was down
}
