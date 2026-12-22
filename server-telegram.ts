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
import { requireUser } from "./server-auth.ts";
import type { AuthedRequest, UserRow } from "./server-auth.ts";
import { assertDailyMessages } from "./server-billing.ts";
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

async function send(chatId: number, text: string) {
  const t = plain(text) || "—";
  for (let i = 0; i < t.length; i += 4000) await tg("sendMessage", { chat_id: chatId, text: t.slice(i, i + 4000), disable_web_page_preview: true });
}

const HELP_AZ =
  "Salam! Mən Flex-əm. Burada mənimlə Flex hesabın vasitəsilə yazışa bilərsən.\n\n" +
  "Qoşmaq üçün: flexmind.app → Ayarlar → Qoşulmalar → Telegram → «Qoş».\n\n" +
  "Hello! I'm Flex. Link your account: flexmind.app → Settings → Connections → Telegram → Connect.";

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
  if (!user || user.banned) return send(chatId, HELP_AZ);
  if (/^\/(help|start)\b/.test(text)) return send(chatId, "Sualını yaz, cavab verim. /new — yeni söhbət.\nJust write your question. /new — new chat.");
  if (/^\/new\b/.test(text)) {
    await q("update users set telegram_conv_id = null where id = $1", [user.id]);
    return send(chatId, "🆕 Yeni söhbət başladı. / New chat started.");
  }
  if (!text) return send(chatId, "Hələlik yalnız mətn mesajlarını oxuyuram. Şəkil, video və fayllar üçün flexmind.app-dan istifadə et.\nFor now I read text only — use flexmind.app for images, video and files.");
  if (flood(chatId)) return;

  try {
    await assertDailyMessages(user); // daily backstop + 5-hour / week / month windows
  } catch (e) {
    return send(chatId, e instanceof HttpError ? e.message : "Limit doldu. / Limit reached.");
  }
  void tg("sendChatAction", { chat_id: chatId, action: "typing" });

  // One Flex chat per Telegram link (visible in the app as "Telegram …").
  let convId = user.telegram_conv_id;
  if (convId && !(await one("select 1 from conversations where id = $1 and user_id = $2", [convId, user.id]))) convId = null;
  if (!convId) {
    const c = await ensureConversation(user.id, null, `Telegram · ${text}`);
    convId = c.id;
    await q("update users set telegram_conv_id = $1 where id = $2", [convId, user.id]);
  }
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
          "No tables, no code fences unless code is asked. For images, video, documents or files, say they can do it at flexmind.app.\n" +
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
