/**
 * API key management for /v1/chat.
 *
 *   npm run keys -- create viviinn     # prints the new key ONCE
 *   npm run keys -- list
 *   npm run keys -- revoke <id | hint | name>
 */
import { migrate, pool } from "./server-db.ts";
import { createApiKey, listApiKeys, revokeApiKey } from "./server-v1.ts";

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  await migrate();

  if (cmd === "create") {
    const { id, key } = await createApiKey(arg || "default");
    console.log(`\nYeni açar yaradıldı (id: ${id})\n\n  ${key}\n\nBu açar yalnız indi göstərilir — dərhal təhlükəsiz yerdə saxlayın.\n`);
  } else if (cmd === "list") {
    const keys = await listApiKeys();
    if (!keys.length) console.log("Açar yoxdur.");
    for (const k of keys) {
      const status = k.revoked_at ? "LƏĞV EDİLİB" : "aktiv";
      const used = k.last_used_at ? new Date(k.last_used_at).toISOString() : "-";
      console.log(`${k.id}  ${k.hint}  ${k.name.padEnd(16)}  ${status.padEnd(12)}  son istifadə: ${used}`);
    }
  } else if (cmd === "revoke" && arg) {
    const n = await revokeApiKey(arg);
    console.log(n ? `${n} açar ləğv edildi (30 saniyə ərzində qüvvəyə minir).` : "Aktiv açar tapılmadı.");
  } else {
    console.log("İstifadə: npm run keys -- create <ad> | list | revoke <id|hint|ad>");
    process.exitCode = 1;
  }
  await pool.end();
}

main().catch(async (err) => {
  console.error("Xəta:", err instanceof Error ? err.message : err);
  await pool.end().catch(() => {});
  process.exit(1);
});
