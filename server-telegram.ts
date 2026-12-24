/**
 * Telegram bot (owner 2026-12-22 'platformaları Flex-ə bağlamaq'): people talk to Flex from Telegram.
 *  - Settings → Qoşulmalar → Telegram → "Qoş" opens t.me/<bot>?start=<one-time code> → the chat is linked to the account.
 *  - Linked chats: every text message is answered by Flex (Flash, same 5-hour/week limits, same identity rules), and the
 *    conversation is kept as one Flex chat "Telegram" so it also shows in the app.
 *  - Not linked: a short how-to-link reply. Groups are ignored (private chats only).
 * Env: TELEGRAM_BOT_TOKEN (from @BotFather). The webhook is registered on boot in production with a secret header.
 */
import crypto from "crypto";
import express from "express";
import type { Router } from "express";
import { ai, CHAT_MODELS, errorText, IDENTITY_RULES, toUserError } from "./server-ai.ts";
import { createSession, requireUser } from "./server-auth.ts";
import { detectMediaIntent } from "./lib-intent.ts";
import type { AuthedRequest, UserRow } from "./server-auth.ts";
import { assertDailyMessages } from "./server-billing.ts";
import { isAdminEmail } from "./server-config.ts";
import { config } from "./server-config.ts";
import { recordAiUsage } from "./server-costs.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError } from "./server-http.ts";
import { addMessage, ensureConversation, logUsage, recentMessages } from "./server-store.ts";
import { recordError } from "./server-system.ts";

const token = () => (process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
export const telegramConfigured = () => Boolean(token());
const secret = () => crypto.createHash("sha256").update(`${token()}:${process.env.AUTH_SESSION_SECRET ?? "flex"}`).digest("hex").slice(0, 48);

async function tg<T = unknown>(method: string, body: unknown): Promise<T | null> {
  try {
    const r = await fetch(`https://api.telegram.org/bot${token()}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const j = (await r.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string } | null;
    if (!j?.ok) {
      console.warn(`[telegram] ${method}: ${j?.description ?? r.status}`);
      return null;
    }
    return j.result ?? null;
  } catch (e) {
    console.warn(`[telegram] ${method}:`, (e as Error).message);
    return null;
  }
}

let botName: string | null = null;
async function botUsername(): Promise<string | null> {
  if (botName) return botName;
  const me = await tg<{ username?: string }>("getMe", {});
  botName = me?.username ?? null;
  return botName;
}

/** Register the webhook (prod boot). Telegram sends the secret back in X-Telegram-Bot-Api-Secret-Token. */
export async function setupTelegram(): Promise<void> {
  if (!telegramConfigured() || !config.isProd || !config.appUrl) return;
  await tg("setWebhook", { url: `${config.appUrl}/api/telegram/webhook`, secret_token: secret(), allowed_updates: ["message"], drop_pending_updates: false });
  await tg("setMyCommands", {
    commands: [
      { command: "new", description: "Yeni söhbət / New chat" },
      { command: "sekil", description: "Şəkil yarat / Create an image" },
      { command: "video", description: "Video yarat / Create a video" },
      { command: "help", description: "Kömək / Help" },
    ],
  });
}

/** Model Markdown → plain Telegram text (no parse_mode, so nothing can break the message). */
function plain(md: string): string {
  return md
    .replace(/```flexfile[\s\S]*?```/g, "")
    .replace(/```[a-z0-9+-]*\n?/gi, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/^\s*[-*]\s+/gm, "• ")
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, "$1 ($2)")
    .trim();
}

async function send(chatId: number, text: string, button?: { text: string; url: string }) {
  const t = plain(text) || "—";
  for (let i = 0; i < t.length; i += 4000) {
    const last = i + 4000 >= t.length;
    await tg("sendMessage", {
      chat_id: chatId,
      text: t.slice(i, i + 4000),
      disable_web_page_preview: true,
      ...(button && last ? { reply_markup: { inline_keyboard: [[button]] } } : {}),
    });
  }
}

const linkButton = () => ({ text: "🔗 Flex hesabını bağla / Link account", url: `${config.appUrl || "https://flexmind.app"}/#/settings/connectors` });

const HELP_AZ =
  "Salam! Mən Flex-əm. Burada mənimlə yazışa, şəkil və video yarada bilərsən.\n\n" +
  "Başlamaq üçün aşağıdakı düyməyə bas: flexmind.app-da daxil ol → Ayarlar → Qoşulmalar → Telegram → «Qoş».\n\n" +
  "Hello! I'm Flex — chat, images and videos right here. Tap the button below, sign in at flexmind.app → Settings → Connections → Telegram → Connect.";

const HOWTO =
  "Sualını yaz, cavab verim.\n" +
  "🎨 Şəkil: «şəkil: dəniz kənarında qırmızı maşın» və ya /sekil …\n" +
  "🎬 Video: «video: …» və ya /video … (5 s, şaquli)\n" +
  "Şəkil və video Flex hesabındakı kreditlərlə işləyir. /new — yeni söhbət.\n\n" +
  "Ask anything. Image: /sekil … · Video: /video … (uses your Flex credits). /new — new chat.";

// Small per-chat flood guard (Telegram retries + people pasting many messages).
const recent = new Map<number, number[]>();
function flood(chatId: number): boolean {
  const now = Date.now();
  const arr = (recent.get(chatId) ?? []).filter((t) => now - t < 60_000);
  arr.push(now);
  recent.set(chatId, arr);
  return arr.length > 20;
}

export async function handleTelegramUpdate(update: { message?: { chat?: { id: number; type?: string }; text?: string; from?: { username?: string; first_name?: string } } }) {
  const msg = update.message;
  const chatId = msg?.chat?.id;
  if (!msg || !chatId || msg.chat?.type !== "private") return;
  const text = (msg.text ?? "").trim();

  // /start <code> → link this chat to the Flex account that made the code.
  const start = text.match(/^\/start(?:\s+([A-Za-z0-9_-]{8,64}))?$/);
  if (start) {
    if (start[1]) {
      const link = await one<{ user_id: string }>("select user_id from telegram_links where code = $1 and expires_at > now()", [start[1]]);
      await q("delete from telegram_links where code = $1", [start[1]]); // one-time
      if (link) {
        await q("update users set telegram_chat_id = null where telegram_chat_id = $1", [chatId]);
        await q("update users set telegram_chat_id = $1, telegram_username = $2 where id = $3", [chatId, msg.from?.username ?? msg.from?.first_name ?? null, link.user_id]);
        return send(chatId, "✅ Hesabın qoşuldu! İndi istənilən sualını yaz.\n✅ Your account is linked — ask me anything.");
      }
      return send(chatId, "Bu link köhnəlib. Ayarlardan yenisini al.\nThis link has expired — get a new one in Settings.");
    }
  }
  const user = await one<UserRow & { telegram_conv_id: string | null }>("select * from users where telegram_chat_id = $1", [chatId]);
  if (!user || user.banned) return send(chatId, HELP_AZ, user ? undefined : linkButton());
  if (/^\/(help|start)\b/.test(text)) return send(chatId, HOWTO);
  if (/^\/new\b/.test(text)) {
    await q("update users set telegram_conv_id = null where id = $1", [user.id]);
    return send(chatId, "🆕 Yeni söhbət başladı. / New chat started.");
  }
  if (!text) return send(chatId, "Hələlik yalnız mətn mesajlarını oxuyuram. Şəkil, video və fayllar üçün flexmind.app-dan istifadə et.\nFor now I read text only — use flexmind.app for images, video and files.");
  if (flood(chatId)) return;

  // Images / videos: "/sekil …", "/video …", "şəkil: …", "video: …" or a plain "çək / draw / create a video of …".
  const cmd = text.match(/^\/(sekil|şəkil|image|video)(?:@\w+)?\s*([\s\S]*)$/i) ?? text.match(/^(şəkil|sekil|image|video)\s*:\s*([\s\S]+)$/i);
  const kind: "image" | "video" | null = cmd ? (/video/i.test(cmd[1]) ? "video" : "image") : detectMediaIntent(text);
  if (kind) {
    const prompt = (cmd ? cmd[2] : text).trim();
    if (!prompt) return send(chatId, kind === "video" ? "Videonu təsvir et: /video dənizdə gün batımı, dalğalar\nDescribe it: /video sunset over the sea" : "Şəkli təsvir et: /sekil qarlı dağda kiçik ev\nDescribe it: /sekil a small house on a snowy mountain");
    return makeMedia(user, chatId, kind, prompt.slice(0, 2000), await convFor(user, prompt));
  }

  try {
    await assertDailyMessages(user); // daily backstop + 5-hour / week / month windows
  } catch (e) {
    return send(chatId, e instanceof HttpError ? e.message : "Limit doldu. / Limit reached.");
  }
  void tg("sendChatAction", { chat_id: chatId, action: "typing" });

  const convId = await convFor(user, text);
  const history = await recentMessages(convId, 16);
  await addMessage(convId, { role: "user", content: text, meta: { via: "telegram" } });

  const model = CHAT_MODELS["flex-flash"].id;
  try {
    const r = await ai().models.generateContent({
      model,
      contents: [
        ...history.filter((m) => m.content).map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: String(m.content).slice(0, 8000) }] })),
        { role: "user", parts: [{ text }] },
      ],
      config: {
        systemInstruction:
          "You are Flex answering inside Telegram. Reply in the user's language, concise and well structured for a phone (short paragraphs, simple bullet lines). " +
          "No tables, no code fences unless code is asked. Images and videos can be made right here: tell them to write '/sekil <description>' or '/video <description>' (paid plans, Flex credits). For documents or files, say they can do it at flexmind.app.\n" +
          IDENTITY_RULES,
        abortSignal: AbortSignal.timeout(90_000),
      },
    });
    const u = r.usageMetadata;
    recordAiUsage({ kind: "chat", model, input: u?.promptTokenCount ?? 0, output: u?.candidatesTokenCount ?? 0, userId: user.id });
    await logUsage(user.id, "chat");
    const answer = (r.text ?? "").trim() || "—";
    await addMessage(convId, { role: "assistant", content: answer, meta: { model: "flex-flash", via: "telegram" } });
    await send(chatId, answer);
  } catch (e) {
    recordError("telegram", e);
    console.warn("[telegram] answer:", errorText(e).slice(0, 200));
    await send(chatId, toUserError(e).message);
  }
}

/** One Flex chat per Telegram link (visible in the app as "Telegram …"). */
async function convFor(user: UserRow & { telegram_conv_id: string | null }, text: string): Promise<string> {
  let convId = user.telegram_conv_id;
  if (convId && !(await one("select 1 from conversations where id = $1 and user_id = $2", [convId, user.id]))) convId = null;
  if (!convId) {
    const c = await ensureConversation(user.id, null, `Telegram · ${text}`);
    convId = c.id;
    user.telegram_conv_id = convId;
    await q("update users set telegram_conv_id = $1 where id = $2", [convId, user.id]);
  }
  return convId;
}

/** Calls Flex's own image/video API as this user, so Telegram gets exactly the same rules as the app:
 *  paid plans only, Creem moderation, credits (refunded on failure), limits, saved in the chat. Nothing is sold in Telegram. */
async function inner<T>(user: UserRow, path: string, body: unknown): Promise<T> {
  const r = await fetch(`http://127.0.0.1:${config.port}/api${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${createSession(user)}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(200_000),
  });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new HttpError(r.status, j.error || "Xəta baş verdi. / Something went wrong.");
  return j;
}

const absUrl = (u: string) => (/^https?:/.test(u) ? u : `${config.appUrl || "https://flexmind.app"}${u}`);

async function makeMedia(user: UserRow, chatId: number, kind: "image" | "video", prompt: string, convId: string) {
  try {
    if (kind === "image") {
      void tg("sendChatAction", { chat_id: chatId, action: "upload_photo" });
      await send(chatId, "🎨 Şəkil hazırlanır (~30 s)… / Creating your image…");
      const r = await inner<{ message?: { media_url?: string | null; mediaUrl?: string } }>(user, "/image", { prompt, conversationId: convId });
      const url = r.message?.media_url ?? r.message?.mediaUrl; // the API returns the saved row (media_url)
      if (!url) throw new Error("no media");
      const ok = await tg("sendPhoto", { chat_id: chatId, photo: absUrl(url), caption: prompt.slice(0, 900) });
      if (!ok) await send(chatId, `✅ ${absUrl(url)}`);
      return;
    }
    const r = await inner<{ jobId?: string }>(user, "/video", { prompt, aspectRatio: "9:16", duration: "5s", conversationId: convId });
    if (!r.jobId) throw new Error("no job");
    // the finished (or failed) job is sent from server-media via telegramVideoDone / telegramVideoFailed — survives restarts
    await q("update video_jobs set tg_chat = $2 where id = $1", [r.jobId, chatId]);
    await send(chatId, "🎬 Video hazırlanır, adətən 1–3 dəqiqə. Hazır olanda buraya göndərəcəm.\n🎬 Your video is being made (1–3 min) — I'll send it here.");
  } catch (e) {
    if (!(e instanceof HttpError)) recordError("telegram-media", e);
    let t = e instanceof HttpError ? e.message : toUserError(e).message;
    if (isAdminEmail(user.email)) t += ` [${errorText(e).slice(0, 300)}]`; // the owner sees the real reason
    await send(chatId, t);
  }
}

/** Called by server-media when a video job ends: if it was started from Telegram, deliver it there. */
export async function telegramVideoDone(jobId: string, mediaUrl: string) {
  if (!telegramConfigured()) return;
  const row = await one<{ tg_chat: string | null; prompt: string | null }>("select tg_chat, prompt from video_jobs where id = $1", [jobId]).catch(() => null);
  if (!row?.tg_chat) return;
  const chatId = Number(row.tg_chat);
  void tg("sendChatAction", { chat_id: chatId, action: "upload_video" });
  const ok = await tg("sendVideo", { chat_id: chatId, video: absUrl(mediaUrl), caption: String(row.prompt ?? "").slice(0, 900), supports_streaming: true });
  if (!ok) await send(chatId, `🎬 Video hazırdır / Your video is ready: ${absUrl(mediaUrl)}`);
}

export async function telegramVideoFailed(jobId: string, error: string) {
  if (!telegramConfigured()) return;
  const row = await one<{ tg_chat: string | null }>("select tg_chat from video_jobs where id = $1", [jobId]).catch(() => null);
  if (row?.tg_chat) await send(Number(row.tg_chat), `⚠️ ${error}\nKreditlər geri qaytarıldı. / Credits were returned.`);
}

export function telegramRouter(): Router {
  const r = express.Router();

  // Telegram → Flex. Always 200 fast (Telegram retries otherwise); the answer is sent separately.
  r.post("/telegram/webhook", (req, res) => {
    if (!telegramConfigured() || req.get("x-telegram-bot-api-secret-token") !== secret()) return void res.status(401).end();
    res.json({ ok: true });
    void handleTelegramUpdate(req.body ?? {}).catch((e) => recordError("telegram", e));
  });

  // App: status / link / unlink.
  r.get(
    "/telegram",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const u = await one<{ telegram_chat_id: string | null; telegram_username: string | null }>("select telegram_chat_id, telegram_username from users where id = $1", [req.user!.id]);
      res.json({ available: telegramConfigured(), connected: Boolean(u?.telegram_chat_id), account: u?.telegram_username ?? null, bot: telegramConfigured() ? await botUsername() : null });
    })
  );
  r.post(
    "/telegram/link",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      if (!telegramConfigured()) throw new HttpError(503, "Telegram hələ qoşulmayıb.");
      const bot = await botUsername();
      if (!bot) throw new HttpError(502, "Telegram cavab vermir. Bir az sonra yenidən cəhd edin.");
      const code = crypto.randomBytes(18).toString("base64url");
      await q("delete from telegram_links where user_id = $1 or expires_at < now()", [req.user!.id]);
      await q("insert into telegram_links (code, user_id, expires_at) values ($1, $2, now() + interval '15 minutes')", [code, req.user!.id]);
      res.json({ url: `https://t.me/${bot}?start=${code}` });
    })
  );
  r.delete(
    "/telegram",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      await q("update users set telegram_chat_id = null, telegram_username = null, telegram_conv_id = null where id = $1", [req.user!.id]);
      res.json({ ok: true });
    })
  );
  return r;
}
