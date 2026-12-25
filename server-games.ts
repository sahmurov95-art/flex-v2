/**
 * Games — "Oyun" section (owner 2026-12-25 'insanlar istədiyi oyunu sözüylə, səslə dedikcə kodla yazsın').
 *
 * A game = ONE self-contained HTML file (canvas + plain JS, no network) written by Claude Opus (new game) and changed
 * by Claude Sonnet with small SEARCH/REPLACE patches (cheap, keeps the rest identical). Gemini Pro is the fallback when
 * no Anthropic key is set or Claude fails. Every version is kept (≤ 20) and can be restored.
 *
 * Safety: the game only ever runs inside <iframe sandbox="allow-scripts"> WITHOUT allow-same-origin (opaque origin —
 * no Flex cookies, token or storage) and with a CSP that blocks every network request (`secureGame`).
 * Price (owner 'nə çox baha, nə çox ucuz'): new game 18 credits (was 15 until 2026-12-25; Opus ≈ $0.21 avg / $0.37 worst), change 6 credits (was 5)
 * (Sonnet patch ≈ $0.05 avg) — a credit brings ≥ $0.029 (Plus yearly after chat budget) → profit on average for both.
 * Fixing a crash the game itself reported is free (≤ 3 per game per day). Credits go through Creem moderation +
 * wallet exactly like images (spendGeneration), refunded on failure.
 */
import crypto from "crypto";
import express from "express";
import type { Router } from "express";
import { ai, CHAT_MODELS, LANGUAGE_NAMES, modelAttempts } from "./server-ai.ts";
import { requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { isAdminEmail } from "./server-config.ts";
import { planOf } from "./server-billing.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError, rateLimit, UUID_RE } from "./server-http.ts";
import { getSettings } from "./server-settings.ts";
import { spendGeneration } from "./server-creem.ts";
import { chargeCredits, refundCredits } from "./server-store.ts";
import { recordError } from "./server-system.ts";
import { recordAiUsage } from "./server-costs.ts";
import { PARTNER_MODELS, providerConfigured, streamPartner } from "./server-providers.ts";

const MAX_HTML = 400_000; // chars
const KEEP_VERSIONS = 20;
const FIXES_PER_DAY = 3;

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

function gameRules(lang: string): string {
  const langName = (LANGUAGE_NAMES as Record<string, string>)[lang] ?? lang;
  return `You are Flex Games, an expert HTML5 game developer. You make complete, polished, fun browser games that work perfectly on the first try on phones AND computers.

OUTPUT: ONE complete HTML document and nothing else — start with <!DOCTYPE html>, end with </html>. No explanations, no markdown fences.

HARD RULES (the game runs in a locked sandbox):
- Plain HTML + CSS + JavaScript in inline <style>/<script> tags. No external files, libraries, fonts, images or CDNs. No ES modules (no import/export).
- No network: never use fetch, XMLHttpRequest, WebSocket, EventSource.
- Never use localStorage, sessionStorage, cookies or indexedDB (keep the best score in a variable). Never use alert/confirm/prompt.
- Graphics: draw everything with <canvas> 2D (shapes, gradients, shadows, particles) or DOM/CSS; emoji are allowed as sprites. Make it look modern and colourful, with juice (particles, screen shake, smooth easing).
- Sound: tiny effects synthesised with the Web Audio API, created only after the first tap/key press; a mute button in a corner.
- Phone first: <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">, the game fills the whole window (100vw × 100dvh, no scrollbars, body margin 0, overflow hidden), redraws on resize, uses devicePixelRatio for sharp graphics, touch-action:none and user-select:none on the game area, preventDefault on touch moves.
- Controls work on BOTH: touch (big on-screen buttons, swipe, tap or drag — whatever fits the game; buttons ≥ 56 px, semi-transparent, never covering the action) AND keyboard (arrows/WASD/space) and mouse.
- Game loop with requestAnimationFrame and delta time (same speed at 60 and 120 Hz); pause automatically when the page is hidden.
- Structure: start screen (game title, one-line how-to-play, big "Play" button), the game, score/level on screen, difficulty that rises slowly, game-over screen with score, best score and "Play again". A pause button.
- All visible texts in ${langName}. The <title> is the game's short name.
- Original content only: if the user names a famous game or character, make an ORIGINAL game with similar gameplay and your own characters and name. Family friendly: no gore, no sexual content, no real people.
- Clean, well-structured code under ~60 KB. Test every code path in your head: no undefined variables, no missing functions, no syntax errors.`;
}

function editRules(lang: string): string {
  const langName = (LANGUAGE_NAMES as Record<string, string>)[lang] ?? lang;
  return `You change an existing HTML5 game exactly as the user asks. Keep everything else working and identical. Texts the player sees stay in ${langName} (unless asked otherwise).
The same sandbox rules apply: no network, no external files, no localStorage/sessionStorage/cookies, no alert/confirm/prompt, no ES modules; phone touch controls + keyboard must keep working.

ANSWER FORMAT — only SEARCH/REPLACE blocks, nothing else:
<<<<<<< SEARCH
(exact lines copied from the current file, enough to be unique)
=======
(the new lines)
>>>>>>> REPLACE
Use as many blocks as needed, in file order. SEARCH text must match the file EXACTLY (spaces included).
If the change rewrites most of the game, instead answer with the COMPLETE new HTML document (start with <!DOCTYPE html>).
Double-check: no undefined variables, no syntax errors.`;
}

// ---------------------------------------------------------------------------
// HTML helpers
// ---------------------------------------------------------------------------

function extractHtml(out: string): string | null {
  const s = out.replace(/\r/g, "");
  const start = s.search(/<!DOCTYPE html|<html[\s>]/i);
  const end = s.toLowerCase().lastIndexOf("</html>");
  if (start < 0 || end < start) return null;
  return s.slice(start, end + 7).trim();
}

/** Applies SEARCH/REPLACE blocks; null when a block doesn't match (the caller then asks for the whole file). */
export function applyPatches(html: string, out: string): string | null {
  const re = /<<<<<<< SEARCH\n([\s\S]*?)\n=======\n([\s\S]*?)\n?>>>>>>> REPLACE/g;
  const blocks = [...out.replace(/\r/g, "").matchAll(re)];
  if (!blocks.length) return null;
  let cur = html;
  const norm = (x: string) => x.split("\n").map((l) => l.trimEnd()).join("\n");
  for (const [, search, replace] of blocks) {
    const i = cur.indexOf(search);
    if (i >= 0) {
      cur = cur.slice(0, i) + replace + cur.slice(i + search.length);
      continue;
    }
    // tolerate trailing-space differences: compare line by line with trimEnd
    const n = norm(cur);
    const ns = norm(search);
    const j = n.indexOf(ns);
    if (j < 0 || !ns.trim()) return null;
    cur = n.slice(0, j) + replace + n.slice(j + ns.length);
  }
  return cur;
}

/** Syntax check of every inline script (compiles, never runs). Returns the first error or null. */
export function checkScripts(html: string): string | null {
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let n = 0;
  for (const m of html.matchAll(re)) {
    n++;
    const attrs = m[1] ?? "";
    if (/\bsrc\s*=/.test(attrs)) return "External script files are not allowed.";
    if (/type\s*=\s*["']?module/i.test(attrs)) return "ES modules are not allowed.";
    if (/type\s*=/.test(attrs) && !/javascript/i.test(attrs)) continue;
    try {
      new Function(m[2]); // eslint-disable-line no-new-func — parse only
    } catch (e) {
      return `Script ${n}: ${(e as Error).message}`;
    }
  }
  if (!n) return "The game has no script.";
  return null;
}

const titleOf = (html: string) => (/<title>([^<]{1,80})<\/title>/i.exec(html)?.[1] ?? "").trim();

/** What actually runs: blocks every request, swaps storage for memory, reports crashes to Flex. */
export function secureGame(html: string): string {
  const head =
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; worker-src blob:">` +
    `<script>(function(){function s(m,l){try{parent.postMessage({flexGame:"error",msg:String(m||"").slice(0,300),line:l||0},"*")}catch(e){}}` +
    `addEventListener("error",function(e){s(e.message,e.lineno)});addEventListener("unhandledrejection",function(e){s(e.reason&&e.reason.message||e.reason)});` +
    `function M(){var d={};return{getItem:function(k){return k in d?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}}` +
    `try{Object.defineProperty(window,"localStorage",{value:M()});Object.defineProperty(window,"sessionStorage",{value:M()})}catch(e){}` +
    `window.alert=function(){};window.confirm=function(){return true};window.prompt=function(){return null};` +
    `addEventListener("load",function(){try{parent.postMessage({flexGame:"ready"},"*")}catch(e){}})})();</script>` +
    (/<meta[^>]+name=["']viewport/i.test(html) ? "" : `<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">`);
  const m = /<head[^>]*>/i.exec(html);
  if (m) return html.slice(0, m.index + m[0].length) + head + html.slice(m.index + m[0].length);
  return head + html;
}

// ---------------------------------------------------------------------------
// Model calls (streamed — Opus needs ~1–2 min for a whole game)
// ---------------------------------------------------------------------------

const progress = new Map<string, number>(); // game id → characters received
const deadlines = new Map<string, number>(); // game id → whole-job deadline (all model calls together ≤ 8 min)
const JOB_MS = 8 * 60_000;
const claude = (key: string) => (providerConfigured("anthropic") && getSettings().engines.games !== false ? PARTNER_MODELS.find((m) => m.key === key) ?? null : null);

async function write(gameId: string, userId: string, tier: "big" | "small", system: string, user: string): Promise<string> {
  const left = (deadlines.get(gameId) ?? Date.now() + JOB_MS) - Date.now();
  if (left < 15_000) throw new Error("Game job took too long.");
  const signal = AbortSignal.timeout(left);
  let out = "";
  const onText = (t: string) => {
    out += t;
    progress.set(gameId, out.length);
  };
  const m = claude(tier === "big" ? "claude-opus" : "claude-sonnet");
  if (m) {
    try {
      const u = await streamPartner(m, { system, turns: [{ role: "user", parts: [{ text: user }] }], signal, deep: false, onText });
      recordAiUsage({ kind: tier === "big" ? "game_opus" : "game_sonnet", model: m.id, input: u.input, output: u.output, userId });
      if (out.trim()) return out;
    } catch (err) {
      recordError("oyun-claude", err);
      out = "";
    }
  }
  // Fallback: Flex Pro (Gemini)
  let last: unknown = null;
  for (const model of modelAttempts(CHAT_MODELS["flex-pro"].id)) {
    out = "";
    try {
      const stream = await ai().models.generateContentStream({
        model,
        contents: [{ role: "user", parts: [{ text: user }] }],
        config: { systemInstruction: system, maxOutputTokens: 32000, temperature: tier === "big" ? 0.8 : 0.3, abortSignal: signal },
      });
      let usage: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number } | undefined;
      for await (const ch of stream) {
        const t = ch.text;
        if (t) onText(t);
        if (ch.usageMetadata) usage = ch.usageMetadata;
      }
      recordAiUsage({ kind: "game_gemini", model, input: usage?.promptTokenCount ?? 0, output: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0), userId });
      if (out.trim()) return out;
    } catch (err) {
      last = err;
    }
  }
  throw last instanceof Error ? last : new Error("Game engine returned nothing.");
}

/** A whole new file from the model (also used when patches don't apply). */
async function fullFile(gameId: string, userId: string, tier: "big" | "small", system: string, user: string): Promise<string> {
  const out = await write(gameId, userId, tier, system, user);
  const html = extractHtml(out);
  if (!html) throw new Error(`No HTML in the answer: ${out.slice(0, 200)}`);
  return html;
}

/** Change the game: patches first (cheap), the whole file if they don't apply. */
async function change(gameId: string, userId: string, html: string, instruction: string, lang: string): Promise<string> {
  const user = `CURRENT GAME FILE:\n${html}\n\nCHANGE REQUESTED BY THE PLAYER:\n${instruction}`;
  const out = await write(gameId, userId, "small", editRules(lang), user);
  const whole = /^\s*(<!DOCTYPE html|<html[\s>])/i.test(out) ? extractHtml(out) : null;
  if (whole) return whole;
  const patched = applyPatches(html, out);
  if (patched) return patched;
  progress.set(gameId, 0);
  return fullFile(gameId, userId, "small", gameRules(lang), `${user}\n\nReturn the COMPLETE updated HTML document.`);
}

/** Compile-check; one free automatic repair if a script doesn't parse. */
async function verified(gameId: string, userId: string, html: string, lang: string): Promise<string> {
  const err = checkScripts(html);
  if (!err) return html;
  const fixed = await change(gameId, userId, html, `The game does not start because of this JavaScript error — fix it (and anything related) without changing the gameplay: ${err}`, lang);
  const again = checkScripts(fixed);
  if (again) throw new Error(`Game code still broken: ${again}`);
  return fixed;
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

interface GameRow {
  id: string;
  user_id: string;
  title: string;
  prompt: string;
  html: string;
  version: number;
  status: string;
  error: string | null;
  share_id: string | null;
  pending_cost: number;
  pending_via: string | null;
  fixes: number;
  fixes_day: string | null;
  plays: number;
  created_at: string;
  updated_at: string;
}

const refunds = new Map<string, () => Promise<void>>();

async function giveBack(g: Pick<GameRow, "id" | "user_id" | "pending_cost" | "pending_via">): Promise<void> {
  const fn = refunds.get(g.id);
  refunds.delete(g.id);
  if (!g.pending_cost) return;
  if (fn) return void (await fn().catch((e) => recordError("oyun-kredit", e)));
  if (g.pending_via === "local") return void (await refundCredits(g.user_id, g.pending_cost, "game").catch((e) => recordError("oyun-kredit", e)));
  recordError("oyun-kredit", new Error(`Creem wallet refund needed: user ${g.user_id}, ${g.pending_cost} credits, game ${g.id}`));
}

function failText(err: unknown, email: string, firstVersion: boolean): string {
  const base = firstVersion ? "Oyun yaradılmadı, kreditlər geri qaytarıldı. Təsviri dəyişib yenidən cəhd edin." : "Dəyişiklik alınmadı, oyun əvvəlki kimi qaldı, kreditlər geri qaytarıldı.";
  return isAdminEmail(email) && err instanceof Error ? `${base} [${err.message.slice(0, 300)}]` : base;
}

async function saveVersion(g: Pick<GameRow, "id">, html: string, note: string, fromWorking = true): Promise<void> {
  if (html.length > MAX_HTML) throw new Error("Game file too large.");
  const row = await one<{ version: number }>(
    `update games set html = $2, version = version + 1, title = coalesce(nullif($3, ''), title), status = 'ready', error = null,
            pending_cost = 0, pending_via = null, updated_at = now() where id = $1 and ($4::boolean is false or status = 'working') returning version`,
    [g.id, html, titleOf(html), fromWorking]
  );
  if (!row) return;
  await q("insert into game_versions (game_id, version, html, note) values ($1, $2, $3, $4) on conflict do nothing", [g.id, row.version, html, note.slice(0, 300)]);
  await q("delete from game_versions where game_id = $1 and version <= $2", [g.id, row.version - KEEP_VERSIONS]);
}

function runJob(g: GameRow, email: string, lang: string, task: { kind: "new" } | { kind: "edit" | "fix"; instruction: string }): void {
  progress.set(g.id, 0);
  deadlines.set(g.id, Date.now() + JOB_MS);
  void (async () => {
    try {
      let html =
        task.kind === "new"
          ? await fullFile(g.id, g.user_id, "big", gameRules(lang), `Make this game:\n${g.prompt}`)
          : await change(g.id, g.user_id, g.html, task.instruction, lang);
      html = await verified(g.id, g.user_id, html, lang);
      await saveVersion(g, html, task.kind === "new" ? g.prompt : task.instruction);
      refunds.delete(g.id);
    } catch (err) {
      recordError("oyun", err);
      const first = g.version === 0;
      await q(`update games set status = $2, error = $3, pending_cost = 0, pending_via = null, updated_at = now() where id = $1 and status = 'working'`, [g.id, first ? "failed" : "ready", failText(err, email, first)]).catch(() => {});
      await giveBack(g);
    } finally {
      progress.delete(g.id);
      deadlines.delete(g.id);
    }
  })();
}

/** After a restart: a game that was being written can't be resumed (the model call died) — give the credits back. */
export async function recoverGames(bootAt: Date): Promise<void> {
  // jobs of the old instance may still finish during a graceful deploy — only touch ones older than the job limit
  const rows = await q<GameRow>("select * from games where status = 'working' and updated_at < $1", [new Date(Math.min(bootAt.getTime(), Date.now() - JOB_MS - 60_000)).toISOString()]).catch(() => [] as GameRow[]);
  for (const g of rows) {
    const first = g.version === 0;
    const hit = await q<{ id: string }>("update games set status = $2, error = $3, pending_cost = 0, pending_via = null where id = $1 and status = 'working' returning id", [
      g.id,
      first ? "failed" : "ready",
      "Server yeniləndi, iş yarımçıq qaldı. Kredit geri qaytarıldı — yenidən cəhd edin.",
    ]);
    if (hit.length) await giveBack(g);
  }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

const pickLang = (v: unknown): string => (typeof v === "string" && /^[a-z]{2}(-[A-Za-z]{2})?$/.test(v) ? v : "az");
const LIST_COLS = "id, title, prompt, version, status, error, share_id, plays, created_at, updated_at";

async function assertPaid(user: { email: string }): Promise<void> {
  if (getSettings().engines.games === false) throw new HttpError(403, "Oyun yaratmaq hazırda söndürülüb.", "GAMES_OFF");
  if (!isAdminEmail(user.email) && (await planOf(user as never)).id === "free")
    throw new HttpError(403, "Oyun yaratmaq ödənişli planlardadır. Planı yüksəldin: Ayarlar → Abunəlik.", "PAID_ONLY");
}

async function mine(req: AuthedRequest): Promise<GameRow> {
  if (!UUID_RE.test(req.params.id)) throw new HttpError(404, "Oyun tapılmadı.");
  const g = await one<GameRow>("select * from games where id = $1 and user_id = $2", [req.params.id, req.user!.id]);
  if (!g) throw new HttpError(404, "Oyun tapılmadı.");
  return g;
}

function view(g: GameRow) {
  return {
    id: g.id,
    title: g.title,
    prompt: g.prompt,
    version: g.version,
    status: g.status,
    error: g.error,
    shareId: g.share_id,
    plays: g.plays,
    updatedAt: g.updated_at,
    progress: progress.get(g.id) ?? 0,
    play: g.html ? secureGame(g.html) : "",
  };
}

export function gamesRouter(): Router {
  const r = express.Router();
  const limiter = rateLimit({ windowMs: 60_000, max: 8, key: (req) => `game:${(req as AuthedRequest).user?.id}` });
  const costs = () => ({ create: Math.max(0, Math.round(getSettings().pricing.gameCreditCost ?? 18)), edit: Math.max(0, Math.round(getSettings().pricing.gameEditCreditCost ?? 6)) });

  r.get(
    "/games",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const rows = await q(`select ${LIST_COLS} from games where user_id = $1 and status <> 'failed' order by updated_at desc limit 100`, [req.user!.id]);
      res.json({ games: rows, costs: costs() });
    })
  );

  r.post(
    "/games",
    requireUser,
    limiter,
    ah(async (req: AuthedRequest, res) => {
      const user = req.user!;
      await assertPaid(user);
      const prompt = String(req.body?.prompt ?? "").trim().slice(0, 2000);
      if (prompt.length < 3) throw new HttpError(400, "Necə oyun olsun? Bir neçə söz yazın.");
      const busy = await one<{ n: number }>("select count(*)::int as n from games where user_id = $1 and status = 'working'", [user.id]);
      if ((busy?.n ?? 0) >= 2) throw new HttpError(429, "Eyni anda ən çox 2 oyun hazırlana bilər.");
      const count = await one<{ n: number }>("select count(*)::int as n from games where user_id = $1", [user.id]);
      if ((count?.n ?? 0) >= 200) throw new HttpError(400, "Ən çox 200 oyun saxlamaq olar — köhnələrdən birini silin.");
      const cost = costs().create;
      const spend = await spendGeneration(user.id, cost, "game", `Game: ${prompt}`, {
        charge: (modId) => chargeCredits(user.id, cost, "game", modId),
        refund: () => refundCredits(user.id, cost, "game"),
      });
      const id = crypto.randomUUID();
      const g = await one<GameRow>(
        `insert into games (id, user_id, title, prompt, status, pending_cost, pending_via) values ($1, $2, $3, $4, 'working', $5, $6) returning *`,
        [id, user.id, prompt.slice(0, 60), prompt, cost, spend.via]
      );
      refunds.set(id, spend.refund);
      runJob(g!, user.email, pickLang(req.body?.lang), { kind: "new" });
      res.json({ game: view(g!), credits: spend.credits });
    })
  );

  r.get(
    "/games/:id",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      res.json({ game: view(await mine(req)), costs: costs() });
    })
  );

  r.post(
    "/games/:id/edit",
    requireUser,
    limiter,
    ah(async (req: AuthedRequest, res) => {
      const user = req.user!;
      await assertPaid(user);
      const g = await mine(req);
      if (g.status !== "ready" || !g.html) throw new HttpError(409, "Oyun hələ hazırlanır — bir az gözləyin.");
      const instruction = String(req.body?.instruction ?? "").trim().slice(0, 1500);
      if (instruction.length < 2) throw new HttpError(400, "Nəyi dəyişək? Yazın və ya deyin.");
      const cost = costs().edit;
      const spend = await spendGeneration(user.id, cost, "game", `Game change: ${instruction}`, {
        charge: (modId) => chargeCredits(user.id, cost, "game", modId),
        refund: () => refundCredits(user.id, cost, "game"),
      });
      const up = await one<GameRow>("update games set status = 'working', error = null, pending_cost = $2, pending_via = $3, updated_at = now() where id = $1 and status = 'ready' returning *", [g.id, cost, spend.via]);
      if (!up) {
        await spend.refund().catch(() => {});
        throw new HttpError(409, "Oyun hələ hazırlanır — bir az gözləyin.");
      }
      refunds.set(g.id, spend.refund);
      runJob(up, user.email, pickLang(req.body?.lang), { kind: "edit", instruction });
      res.json({ game: view(up), credits: spend.credits });
    })
  );

  /** A crash the game reported itself → fixed for free (≤ 3 per game per day). */
  r.post(
    "/games/:id/fix",
    requireUser,
    limiter,
    ah(async (req: AuthedRequest, res) => {
      const user = req.user!;
      await assertPaid(user);
      const g = await mine(req);
      if (g.status !== "ready" || !g.html) throw new HttpError(409, "Oyun hələ hazırlanır — bir az gözləyin.");
      const today = new Date().toISOString().slice(0, 10);
      const used = String(g.fixes_day ?? "").slice(0, 10) === today ? g.fixes : 0;
      if (used >= FIXES_PER_DAY) throw new HttpError(429, "Bu oyun üçün bu günkü pulsuz düzəlişlər bitdi — dəyişiklik kimi yazın.");
      const error = String(req.body?.error ?? "").trim().slice(0, 400);
      if (!error) throw new HttpError(400, "Xəta tapılmadı.");
      const up = await one<GameRow>(
        "update games set status = 'working', error = null, pending_cost = 0, pending_via = null, fixes = $2, fixes_day = $3, updated_at = now() where id = $1 and status = 'ready' returning *",
        [g.id, used + 1, today]
      );
      if (!up) throw new HttpError(409, "Oyun hələ hazırlanır — bir az gözləyin.");
      runJob(up, user.email, pickLang(req.body?.lang), {
        kind: "fix",
        instruction: `The game crashes while playing with this error — fix the cause without changing the gameplay or look: ${error}`,
      });
      res.json({ game: view(up) });
    })
  );

  r.get(
    "/games/:id/versions",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const g = await mine(req);
      const rows = await q("select version, note, created_at from game_versions where game_id = $1 order by version desc", [g.id]);
      res.json({ versions: rows, current: g.version });
    })
  );

  r.post(
    "/games/:id/restore",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const g = await mine(req);
      if (g.status === "working") throw new HttpError(409, "Oyun hələ hazırlanır — bir az gözləyin.");
      const v = await one<{ html: string; version: number }>("select html, version from game_versions where game_id = $1 and version = $2", [g.id, Number(req.body?.version)]);
      if (!v) throw new HttpError(404, "Versiya tapılmadı.");
      await saveVersion(g, v.html, `↺ v${v.version}`, false);
      const fresh = await one<GameRow>("select * from games where id = $1", [g.id]);
      res.json({ game: view(fresh!) });
    })
  );

  r.patch(
    "/games/:id",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const g = await mine(req);
      const title = String(req.body?.title ?? "").trim().slice(0, 60);
      if (title) await q("update games set title = $2 where id = $1", [g.id, title]);
      res.json({ ok: true });
    })
  );

  r.delete(
    "/games/:id",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const g = await mine(req);
      if (g.status === "working") throw new HttpError(409, "Oyun hələ hazırlanır — bir az gözləyin.");
      await q("delete from games where id = $1", [g.id]);
      res.json({ ok: true });
    })
  );

  /** Public link: anyone can play (no account), the game still runs in the sandbox. */
  r.post(
    "/games/:id/share",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const g = await mine(req);
      if (!g.html) throw new HttpError(409, "Oyun hələ hazırlanır — bir az gözləyin.");
      const on = req.body?.on !== false;
      const shareId = on ? g.share_id ?? crypto.randomBytes(8).toString("base64url") : null;
      await q("update games set share_id = $2 where id = $1", [g.id, shareId]);
      res.json({ shareId });
    })
  );

  return r;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** GET /g/<shareId> — a small page that runs the shared game full screen (sandboxed) with a 'Made with Flex' bar. */
export function gamePublicRouter(): Router {
  const r = express.Router();
  r.get(
    "/g/:sid",
    ah(async (req, res) => {
      const sid = String(req.params.sid);
      const g = /^[A-Za-z0-9_-]{8,24}$/.test(sid) ? await one<GameRow>("select * from games where share_id = $1 and html <> ''", [sid]) : null;
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Robots-Tag", "noindex");
      if (!g) return void res.status(404).type("html").send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Flex</title><body style="font:16px -apple-system,system-ui,sans-serif;background:#1c1c1e;color:#fff;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center">Oyun tapılmadı · Game not found<br><br><a href="/" style="color:#a78bfa">flexmind.app</a></div>`);
      void q("update games set plays = plays + 1 where id = $1", [g.id]).catch(() => {});
      const title = esc(g.title || "Flex game");
      res.type("html").send(`<!doctype html><html lang="az"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<meta name="theme-color" content="#000"><title>${title} · Flex</title>
<meta property="og:title" content="${title} — Flex ilə yaradılıb"><meta property="og:image" content="/og-image.png">
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden;font:14px -apple-system,system-ui,sans-serif}
iframe{position:fixed;inset:0 0 40px 0;width:100%;height:calc(100% - 40px - env(safe-area-inset-bottom));border:0;background:#000}
.bar{position:fixed;left:0;right:0;bottom:0;height:calc(40px + env(safe-area-inset-bottom));padding-bottom:env(safe-area-inset-bottom);display:flex;align-items:center;justify-content:center;gap:8px;color:#d4d4d8;background:#111}
.bar a{color:#fff;text-decoration:none;font-weight:600;background:linear-gradient(135deg,#8b5cf6,#3b82f6);padding:6px 12px;border-radius:999px}</style></head>
<body><iframe sandbox="allow-scripts allow-pointer-lock" allow="autoplay; fullscreen" srcdoc="${esc(secureGame(g.html))}" title="${title}"></iframe>
<div class="bar"><span>Flex ilə yaradılıb</span><a href="/#/games">Sən də oyun yarat</a></div></body></html>`);
    })
  );
  return r;
}
