/**
 * Growth & operations helpers:
 *  - Welcome e-mail: sent once, ~10 minutes after sign-up (any sign-in method), in the user's app language.
 *  - Visitor stats without cookies: one anonymous hash per visitor per day (IP + browser, salted with a
 *    key that changes every day, so the same person can't be linked across days). Kept 60 days.
 *  - Backups: a gzip JSON of accounts, plans, payments, teams, settings and finance (no chats, no media,
 *    no password hashes). Admin can download it any time; it is e-mailed to the admins every night.
 *  - Video posters: a small JPEG frame for each video (ffmpeg), so the Library grid loads fast.
 */
import { getMediaRow } from "./server-store.ts";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import express from "express";
import type { Request, Router } from "express";
import { config, isAdminEmail } from "./server-config.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError, UUID_RE } from "./server-http.ts";
import { requireAdmin, requireUser, userFromToken } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { actionMail, emailConfigured, noticeMail, sendEmail } from "./server-email.ts";
import { buildChatBackup, emailChatBackup } from "./server-chatbackup.ts";

// ---- Language the user's app is in (for e-mails) ------------------------------------------------

const LANGS = new Set(["az", "en", "tr", "ru"]);

// ---- Welcome e-mail ---------------------------------------------------------------------------------

const WELCOME: Record<string, { s: string; t: string; b: string; btn: string; f: string }> = {
  az: {
    s: "Flex-ə xoş gəldin",
    t: "Xoş gəldin! 👋",
    b: "Flex-də söhbət et, şəkil və video yarat, kod yaz və səslə danış — hamısı bir yerdə. Başlamaq üçün sadəcə bir sual yaz və ya yazı sahəsinin üstündəki Şəkil / Video / Kod rejimlərindən birini seç.",
    btn: "Flex-i aç",
    f: "Sualın olsa, bu məktuba cavab yaz — biz oxuyuruq.",
  },
  en: {
    s: "Welcome to Flex",
    t: "Welcome! 👋",
    b: "Chat, create images and video, write code and talk by voice — all in one place. To start, just ask a question or pick Image / Video / Code above the message box.",
    btn: "Open Flex",
    f: "Questions? Reply to this email — a real person reads it.",
  },
  tr: {
    s: "Flex'e hoş geldin",
    t: "Hoş geldin! 👋",
    b: "Sohbet et, görsel ve video oluştur, kod yaz ve sesle konuş — hepsi tek yerde. Başlamak için bir soru yaz veya mesaj kutusunun üstündeki Görsel / Video / Kod modlarından birini seç.",
    btn: "Flex'i aç",
    f: "Sorun mu var? Bu e-postayı yanıtla — biz okuyoruz.",
  },
  ru: {
    s: "Добро пожаловать во Flex",
    t: "Добро пожаловать! 👋",
    b: "Общайтесь, создавайте изображения и видео, пишите код и говорите голосом — всё в одном месте. Просто задайте вопрос или выберите режим Изображение / Видео / Код над полем ввода.",
    btn: "Открыть Flex",
    f: "Есть вопросы? Ответьте на это письмо — мы читаем.",
  },
};

async function sendWelcomeMails() {
  if (!emailConfigured()) return;
  const users = await q<{ id: string; email: string; lang: string | null }>(
    `select id, email, lang from users
      where welcome_sent_at is null and banned is not true
        and created_at < now() - interval '10 minutes' and created_at > now() - interval '3 days'
      order by created_at limit 20`
  );
  const origin = config.appUrl || "https://flexmind.app";
  for (const u of users) {
    // Claim first, so a restart in the middle can never send twice.
    const claimed = await one("update users set welcome_sent_at = now() where id = $1 and welcome_sent_at is null returning id", [u.id]);
    if (!claimed) continue;
    const lang = u.lang && LANGS.has(u.lang) ? u.lang : "en";
    const m = WELCOME[lang];
    const { html, text } = actionMail({ lang, title: m.t, body: m.b, button: m.btn, url: `${origin}/`, foot: m.f });
    await sendEmail(u.email, m.s, text, html);
  }
}

// ---- Anonymous visitor counting -------------------------------------------------------------------

const BOT_UA = /bot|crawl|spider|slurp|facebookexternalhit|whatsapp|telegram|preview|headless|lighthouse|monitor|curl|wget|python|axios|node-fetch/i;

/** OLD server-side count (every HTML load of "/") — no longer called: it counted scanners with browser-like
 *  user agents, the owner's own devices and every mobile-network IP change as new visitors (owner 2026-12-22
 *  asked whether 37/day was real). Kept only for reference; real visitors come from the /visit beacon below. */
export function recordVisit(req: Request) {
  const ua = String(req.get("user-agent") ?? "");
  if (!ua || BOT_UA.test(ua) || req.get("x-purpose") === "preview" || req.get("sec-purpose")?.includes("prefetch")) return;
  const day = new Date().toISOString().slice(0, 10);
  const salt = crypto.createHmac("sha256", config.sessionSecret || "flex").update(`visit:${day}`).digest();
  const hash = crypto.createHmac("sha256", salt).update(`${req.ip ?? ""}|${ua}`).digest("base64url").slice(0, 22);
  q("insert into visits (day, hash) values ($1, $2) on conflict do nothing", [day, hash]).catch(() => {});
}

// ---- Backups --------------------------------------------------------------------------------------

const BACKUP_TABLES: Array<[string, string]> = [
  // Password hashes and session versions stay out of backups.
  ["users", "select id, email, name, credits, plan, plan_until, plan_period, plan_provider, plan_sub_id, team_id, email_verified, banned, lang, created_at from users"],
  ["payments", "select * from payments"],
  ["gateway_orders", "select * from gateway_orders"],
  ["crypto_orders", "select * from crypto_orders"],
  ["teams", "select * from teams"],
  ["team_members", "select * from team_members"],
  ["memories", "select * from memories"],
  ["finance_entries", "select * from finance_entries"],
  ["settings", "select key, value from settings where key not like 'i18n:%'"],
];

export async function buildBackup(): Promise<{ file: Buffer; name: string; counts: Record<string, number> }> {
  const data: Record<string, unknown[]> = {};
  const counts: Record<string, number> = {};
  for (const [name, sql] of BACKUP_TABLES) {
    try {
      data[name] = await q(sql);
    } catch {
      data[name] = []; // table may not exist yet on a fresh database
    }
    counts[name] = data[name].length;
  }
  const stamp = new Date().toISOString().slice(0, 10);
  const json = JSON.stringify({ app: "Flex", createdAt: new Date().toISOString(), note: "Accounts, plans, payments, teams, memories, settings, finance. No chats, media or passwords.", data });
  return { file: gzipSync(json), name: `flex-backup-${stamp}.json.gz`, counts };
}

async function emailBackup() {
  if (!emailConfigured() || config.adminEmails.length === 0) return;
  const { file, name, counts } = await buildBackup();
  if (file.length > 20 * 1024 * 1024) return console.warn("[backup] too large for e-mail; download it from Admin");
  const LABELS: Record<string, string> = { users: "İstifadəçilər", payments: "Ödənişlər", gateway_orders: "Kart sifarişləri (₼)", crypto_orders: "Kripto sifarişləri (köhnə)", teams: "Komandalar", team_members: "Komanda üzvləri", memories: "Yaddaş qeydləri", finance_entries: "Maliyyə qeydləri", settings: "Ayarlar" };
  const day = name.slice(12, 22); // flex-backup-YYYY-MM-DD.json.gz
  const mail = noticeMail({
    title: `Gecə nüsxəsi — ${day}`,
    body: "Flex-in gündəlik ehtiyat nüsxəsi əlavədədir: hesablar, planlar, ödənişlər, komandalar və ayarlar.",
    rows: Object.entries(counts).map(([k, v]) => [LABELS[k] ?? k, v] as [string, number]),
    note: "Söhbətlər, şəkil/videolar və parollar bu nüsxədə yoxdur. Faylı açmaq lazım deyil — yalnız nəsə itərsə bərpa üçün istifadə olunur. Məktubu silmə.",
  });
  for (const to of config.adminEmails) {
    await sendEmail(to, `Flex — gecə nüsxəsi ${day}`, mail.text, mail.html, [
      { filename: name, content: file.toString("base64") },
    ]);
  }
}

// ---- Video posters (Library thumbnails) -----------------------------------------------------------

function run(cmd: string, args: string[]) {
  return new Promise<void>((resolve, reject) => execFile(cmd, args, { timeout: 20_000 }, (err) => (err ? reject(err) : resolve())));
}

function runOut(cmd: string, args: string[]) {
  return new Promise<string>((resolve, reject) =>
    execFile(cmd, args, { timeout: 20_000, maxBuffer: 4 << 20 }, (err, stdout, stderr) => (err ? reject(err) : resolve(`${stdout}${stderr}`)))
  );
}

/** Poster v2 (owner 2026-12-23 'video ilk qaralmasın'): many AI clips open on a dark/black frame, and a frame at
 *  0.3 s made a BLACK cover. Brightness (YAVG) is measured at 4 frames/s over the first 3 s; the first frame that is
 *  clearly visible (≥ 40/255) wins, else the brightest one. */
async function makePoster(video: Buffer): Promise<Buffer | null> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "flexposter-"));
  try {
    const src = path.join(dir, "in.mp4");
    const out = path.join(dir, "out.jpg");
    await fs.writeFile(src, video);
    let at = 0.3;
    try {
      const log = await runOut("ffmpeg", ["-v", "error", "-t", "3", "-i", src, "-an", "-vf", "fps=4,scale=96:-2,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-", "-f", "null", "-"]);
      const frames: Array<{ t: number; y: number }> = [];
      let t = -1;
      for (const line of log.split("\n")) {
        const m = /pts_time:([\d.]+)/.exec(line);
        if (m) t = Number(m[1]);
        const y = /YAVG=([\d.]+)/.exec(line);
        if (y && t >= 0) frames.push({ t, y: Number(y[1]) });
      }
      const ok = frames.find((f) => f.t >= 0.2 && f.y >= 40);
      const best = ok || frames.slice().sort((a, b) => b.y - a.y)[0];
      if (best) at = Math.max(0.05, best.t);
    } catch {
      /* keep 0.3 s */
    }
    await run("ffmpeg", ["-v", "error", "-ss", at.toFixed(2), "-i", src, "-frames:v", "1", "-vf", "scale=720:-2", "-q:v", "4", "-y", out]);
    return await fs.readFile(out);
  } catch {
    return null;
  } finally {
    fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Make (once) and store the poster of a video; safe to call many times. */
const posterBusy = new Map<string, Promise<Buffer | null>>();
export function ensurePoster(id: string): Promise<Buffer | null> {
  let p = posterBusy.get(id);
  if (!p) {
    p = (async () => {
      const have = await one<{ data: Buffer }>("select data from media_posters where media_id = $1 and v >= 2", [id]);
      if (have) return have.data;
      const v = await getMediaRow(id);
      if (!v || !v.mime_type.startsWith("video/")) return null;
      const jpg = await makePoster(v.data);
      if (jpg) await q("insert into media_posters (media_id, data, v) values ($1, $2, 2) on conflict (media_id) do update set data = excluded.data, v = 2, created_at = now()", [id, jpg]);
      return jpg;
    })().finally(() => posterBusy.delete(id));
    posterBusy.set(id, p);
  }
  return p;
}

// ---- Routes & timers ------------------------------------------------------------------------------

export function growthRouter(): Router {
  const r = express.Router();

  // REAL visitor beacon: sent by the app itself after 2 s on a visible page (bots without JS never send it),
  // once per device per day (random device id kept on the device, hashed with a daily salt → not trackable).
  // Admins are not counted.
  r.post(
    "/visit",
    ah(async (req, res) => {
      res.json({ ok: true });
      const ua = String(req.get("user-agent") ?? "");
      const d = String(req.body?.d ?? "");
      if (!ua || BOT_UA.test(ua) || !/^[A-Za-z0-9_-]{16,64}$/.test(d)) return;
      const auth = String(req.headers.authorization ?? "");
      if (auth.startsWith("Bearer ")) {
        const u = await userFromToken(auth.slice(7).trim()).catch(() => null);
        if (u && isAdminEmail(u.email)) return;
      }
      const day = new Date().toISOString().slice(0, 10);
      const salt = crypto.createHmac("sha256", config.sessionSecret || "flex").update(`visit:${day}`).digest();
      const hash = crypto.createHmac("sha256", salt).update(`dev|${d}`).digest("base64url").slice(0, 22);
      q("insert into visits (day, hash) values ($1, $2) on conflict do nothing", [day, hash]).catch(() => {});
    })
  );

  // The app tells us its UI language (used for e-mails).
  r.post(
    "/auth/lang",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const lang = String(req.body?.lang ?? "").slice(0, 8);
      await q("update users set lang = $1 where id = $2", [lang, req.user!.id]);
      res.json({ ok: true });
    })
  );

  // Admin: visitors and sign-ups per day (last 14 days).
  r.get(
    "/admin/growth",
    requireUser,
    requireAdmin,
    ah(async (_req, res) => {
      const rows = await q<{ day: string; visitors: number; signups: number }>(
        `with days as (select generate_series(current_date - 13, current_date, interval '1 day')::date as day)
         select to_char(d.day, 'YYYY-MM-DD') as day,
                (select count(*)::int from visits v where v.day = d.day) as visitors,
                (select count(*)::int from users u where u.created_at::date = d.day) as signups
           from days d order by d.day`
      );
      res.json({ days: rows });
    })
  );

  // Admin: download a backup now.
  r.get(
    "/admin/backup",
    requireUser,
    requireAdmin,
    ah(async (_req, res) => {
      const { file, name } = await buildBackup();
      res.setHeader("Content-Type", "application/gzip");
      res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
      res.setHeader("Cache-Control", "no-store");
      res.send(file);
    })
  );

  // Admin: download the encrypted chat backup now.
  r.get(
    "/admin/backup/chats",
    requireUser,
    requireAdmin,
    ah(async (_req, res) => {
      const { file, name } = await buildChatBackup();
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
      res.setHeader("Cache-Control", "no-store");
      res.send(file);
    })
  );

  // Poster frame for a video (public like the video itself; cached in the database after the first request).
  r.get(
    "/media/:id/poster",
    ah(async (req, res) => {
      const id = req.params.id;
      if (!UUID_RE.test(id)) throw new HttpError(404, "Tapılmadı.");
      const poster = await ensurePoster(id);
      if (!poster) throw new HttpError(404, "Tapılmadı.");
      res.setHeader("Content-Type", "image/jpeg");
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      res.send(poster);
    })
  );

  return r;
}

let started = false;
export function startGrowthJobs() {
  if (started) return;
  started = true;
  // Welcome mails every 5 minutes.
  setInterval(() => sendWelcomeMails().catch((e) => console.warn("[welcome]", (e as Error).message)), 5 * 60_000);
  // Every hour: prune old visit hashes; once a night (~03:00 Baku = 23:00 UTC) e-mail the backup.
  let lastBackupDay = "";
  setInterval(() => {
    q("delete from visits where day < current_date - 60").catch(() => {});
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    if (config.isProd && now.getUTCHours() === 23 && lastBackupDay !== day) {
      lastBackupDay = day;
      emailBackup().catch((e) => console.warn("[backup]", (e as Error).message));
      // Sunday 23:00 UTC = Monday ~03:00 Baku: weekly encrypted chat backup.
      if (now.getUTCDay() === 0) emailChatBackup().catch((e) => console.warn("[chat-backup]", (e as Error).message));
    }
  }, 60 * 60_000);
}
