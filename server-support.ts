/**
 * Support inbox: public contact form (landing page, Settings → Support) → admin "Müraciətlər" tab.
 * Public + rate-limited + honeypot. Messages are stored only so the admin can reply by e-mail.
 * AI replies: every new message gets a full, step-by-step draft answer (Gemini + the user's account facts +
 * plans/prices + refund policy + approved knowledge). The admin reads/edits it and sends it with one tap
 * (Resend, reply-to support@). Nothing is sent without the admin.
 */
import express from "express";
import type { Router } from "express";
import { requireAdmin, requireUser, userFromToken } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError, rateLimit, UUID_RE } from "./server-http.ts";
import { actionMail, sendEmail } from "./server-email.ts";
import { config } from "./server-config.ts";
import { ai, CHAT_MODELS, errorText } from "./server-ai.ts";
import { recordAiUsage } from "./server-costs.ts";
import { knowledgePrompt } from "./server-knowledge.ts";
import { getBilling, planOf } from "./server-billing.ts";
import { getLegalDoc } from "./lib-legal.ts";
import { notify } from "./server-push.ts";

/** Phone notification to every admin about a new message (opens Admin → Müraciətlər). */
async function pingAdmins(email: string, message: string, source = "flex") {
  if (!config.adminEmails.length) return;
  const admins = await q<{ id: string }>("select id from users where lower(email) = any($1)", [config.adminEmails]);
  const unread = await supportUnread();
  const tag = source === "viviinn" ? " — Viviinn" : "";
  for (const a of admins) void notify(a.id, `Yeni müraciət${tag} (${unread})`, `${email}: ${message.replace(/\s+/g, " ").slice(0, 120)}`, "/#/settings/inbox");
}

/** Viviinn replies go out under Viviinn's name (its domain must be verified in Resend). */
const viviinnBrand = () => ({
  from: process.env.VIVIINN_EMAIL_FROM?.trim() || "Viviinn <no-reply@viviinn.com>",
  replyTo: process.env.VIVIINN_REPLY_TO?.trim() || undefined,
  key: process.env.VIVIINN_RESEND_API_KEY?.trim() || undefined,
});

/**
 * A message from a partner site (Viviinn) through POST /v1/support: stored with its source, drafted with the
 * partner's own prompt, and announced to the owner. The partner site sends its own "we got it" reply.
 */
export async function receivePartnerSupport(p: { source: string; email: string; name?: string; message: string; page?: string; lang?: string }) {
  const row = await one<{ id: string }>(
    "insert into support_messages (email, name, message, page, lang, source) values ($1, $2, $3, $4, $5, $6) returning id",
    [p.email, p.name || null, p.message, p.page || null, p.lang || null, p.source]
  );
  if (row) void makeDraft(row.id);
  void pingAdmins(p.email, p.message, p.source).catch(() => {});
  return row?.id ?? null;
}

/** "We got your message" — sent once per message so people know it didn't vanish. */
const RECEIVED: Record<string, { s: string; t: string; b: string; btn: string; f: string }> = {
  az: { s: "Müraciətinizi aldıq — Flex", t: "Mesajınız bizə çatdı", b: "Təşəkkür edirik! Müraciətinizi aldıq və adətən 24 saat ərzində cavab veririk. Əlavə məlumat yazmaq istəsəniz, bu məktuba cavab verin.", btn: "Flex-i aç", f: "Bu avtomatik təsdiq məktubudur." },
  en: { s: "We got your message — Flex", t: "Your message reached us", b: "Thank you! We received your message and usually reply within 24 hours. To add anything, just reply to this email.", btn: "Open Flex", f: "This is an automatic confirmation." },
  tr: { s: "Mesajınızı aldık — Flex", t: "Mesajınız bize ulaştı", b: "Teşekkürler! Mesajınızı aldık ve genellikle 24 saat içinde yanıtlıyoruz. Bir şey eklemek isterseniz bu e-postayı yanıtlayın.", btn: "Flex'i aç", f: "Bu otomatik bir onay e-postasıdır." },
  ru: { s: "Мы получили ваше сообщение — Flex", t: "Ваше сообщение у нас", b: "Спасибо! Мы получили ваше сообщение и обычно отвечаем в течение 24 часов. Чтобы что-то добавить, просто ответьте на это письмо.", btn: "Открыть Flex", f: "Это автоматическое подтверждение." },
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface SupportMessage {
  id: string;
  user_id: string | null;
  email: string;
  message: string;
  page: string;
  status: "new" | "done";
  created_at: string;
  lang?: string | null;
  source?: string | null; // 'flex' | 'viviinn'
  name?: string | null;
  draft?: string | null;
  analysis?: string | null;
  reply?: string | null;
  replied_at?: string | null;
}

const LANG_NAME: Record<string, string> = { az: "Azerbaijani", en: "English", tr: "Turkish", ru: "Russian" };

/** Facts about the sender's account, so the answer is about THEIR situation (never shown to anyone else). */
async function accountFacts(m: SupportMessage): Promise<string> {
  const u = await one<{ id: string; email: string; name: string; created_at: string; plan: string | null; plan_until: string | null; plan_period: string | null; plan_provider: string | null; credits: number; creem_credits: number | null; email_verified?: boolean }>(
    "select * from users where id = $1 or lower(email) = lower($2) order by (id = $1) desc limit 1",
    [m.user_id ?? "00000000-0000-0000-0000-000000000000", m.email]
  );
  if (!u) return "The sender has NO Flex account with this e-mail (maybe a visitor, or they signed up with another e-mail / Google / Apple).";
  const plan = await planOf(u as never);
  const pays = await q<{ provider: string; item: string; amount_cents: number; currency: string; created_at: string }>(
    "select provider, item, amount_cents, currency, created_at from payments where user_id = $1 order by created_at desc limit 5",
    [u.id]
  ).catch(() => []);
  return [
    `Account: signed up ${new Date(u.created_at).toISOString().slice(0, 10)}.`,
    `Plan: ${plan.name}${u.plan_until ? ` until ${new Date(u.plan_until).toISOString().slice(0, 10)}` : ""}${u.plan_provider ? ` (paid via ${u.plan_provider}${u.plan_period ? `, ${u.plan_period}` : ""})` : ""}.`,
    `Credits left: ${u.credits + Number(u.creem_credits ?? 0)}. Daily messages on this plan: ${plan.dailyMessages}.`,
    pays.length
      ? `Recent payments: ${pays.map((p) => `${new Date(p.created_at).toISOString().slice(0, 10)} ${p.provider} ${p.item} ${(p.amount_cents / 100).toFixed(2)} ${p.currency}`).join("; ")}.`
      : "No payments on record.",
  ].join("\n");
}

/** Full, helpful draft reply in the sender's language + a private analysis for the owner (always Azerbaijani). */
async function draftReply(m: SupportMessage): Promise<{ analysis: string; reply: string }> {
  if (m.source === "viviinn") return draftViviinn(m);
  const b = await getBilling();
  const plans = b.plans
    .filter((p) => p.enabled)
    .map((p) => `${p.name}: $${p.priceMonthUsd}/month or $${p.priceYearUsd}/year, ${p.monthlyCredits} credits/month, ${p.dailyMessages} messages/day, ${p.voiceMinutes} voice min/month`)
    .join("\n");
  const refund = getLegalDoc("refund-policy")?.body.en ?? "";
  const kb = await knowledgePrompt(m.message).catch(() => "");
  const lang = m.lang && LANG_NAME[m.lang] ? LANG_NAME[m.lang] : "the same language the customer wrote in";
  const system = [
    "You are the customer-support agent of Flex (https://flexmind.app), an AI assistant app (chat, images, video, voice, files) made in Baku by Sharif Shahmurov. You write the e-mail reply to a customer's message.",
    `Write in ${lang} (if the message is clearly in another language, use that language). Warm, professional, clear.`,
    "Give a COMPLETE answer that actually solves the problem: explain what is going on, then numbered step-by-step instructions with the exact menu path in the app (e.g. Settings → Plans, Settings → Privacy → Export data, the ⋯ menu in a chat). Add what to do if the steps don't help. Not a one-liner.",
    "Use the account facts to answer about THEIR situation (plan, credits, payments). Never reveal internal notes or anything about other users.",
    "Be honest. Never invent features, prices, dates, discounts or promises that aren't in the facts below. If you can't know something (a bug, a payment you can't see), say the team is checking and ask for the details you need (screenshot, device, approximate time, payment receipt).",
    "Payments: international card payments go through Creem (Merchant of Record) — refunds and invoices for those are handled per the refund policy; in Azerbaijan local cards via Epoint/Payriff. Cancel a subscription: Settings → Plans → Manage subscription.",
    "Legal / tax / privacy questions: answer from the policies only (terms, privacy, refund policy at flexmind.app), don't give personal legal advice; for data deletion point to Settings → Account → Delete account or say the team will do it on request.",
    "Plain text e-mail: no markdown symbols (#, **), short paragraphs, numbered steps as '1.' lines. End with a friendly sign-off from 'Flex support team' (translated). No subject line.",
    "",
    "ALSO write a PRIVATE ANALYSIS for the owner of Flex (a sole proprietor in Azerbaijan). It is never sent to the customer. ALWAYS in Azerbaijani, plain text, short lines:",
    "1) Nə istəyir — the customer's request/problem in one or two sentences.",
    "2) Səbəb — the most likely cause, based on the account facts (say clearly what you can and can't see).",
    "3) Sən nə etməlisən — numbered concrete steps for the owner inside Flex admin or the provider dashboards (e.g. Admin → İstifadəçilər to grant/extend a plan, Creem dashboard → Orders/Refund, Admin → Xətalar for a bug, check Railway logs), including what to verify before acting.",
    "4) Qayda / hüquq — what the terms, privacy policy (GDPR: data access/deletion within 30 days) and refund policy say about this case, and whether the customer is entitled to it. Not legal advice; say when a lawyer/accountant should be asked.",
    "5) Risk — fraud, chargeback, abuse or reputational risks, or 'yoxdur'.",
    "Return JSON only: {\"analysis\": \"...\", \"reply\": \"...\"}.",
  ].join("\n");
  const facts = `PLANS:\n${plans}\n\nREFUND POLICY (summary source):\n${refund.slice(0, 3500)}\n\n${kb ? `KNOWLEDGE BASE:\n${kb}\n\n` : ""}SENDER ACCOUNT:\n${await accountFacts(m)}\nPage they wrote from: ${m.page || "unknown"}`;
  return generateDraft(system, `${facts}\n\nCUSTOMER MESSAGE (from ${m.email}):\n"""${m.message}"""\n\nWrite the analysis and the reply.`);
}

/** Pro first; if it's out of quota or busy, the faster model. Returns {analysis, reply}. */
async function generateDraft(system: string, prompt: string): Promise<{ analysis: string; reply: string }> {
  let lastErr: unknown = null;
  for (const model of [CHAT_MODELS["flex-pro"].id, CHAT_MODELS["flex-flash"].id]) {
    try {
      const res = await ai().models.generateContent({
        model,
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        config: { systemInstruction: system, responseMimeType: "application/json", abortSignal: AbortSignal.timeout(60_000) },
      });
      const u = res.usageMetadata;
      recordAiUsage({ kind: "chat", model, input: u?.promptTokenCount ?? 0, output: u?.candidatesTokenCount ?? 0, userId: null });
      const raw = (res.text ?? "").trim();
      let j: { analysis?: unknown; reply?: unknown } = {};
      try {
        j = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ""));
      } catch {
        j = { reply: raw };
      }
      const clean = (v: unknown) => String(v ?? "").replace(/\*\*/g, "").trim();
      return { analysis: clean(j.analysis), reply: clean(j.reply) };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr ?? new Error("AI cavab vermədi");
}

/** Viviinn (travel platform): no Flex account facts; its own knowledge base entries carry the policies. */
async function draftViviinn(m: SupportMessage): Promise<{ analysis: string; reply: string }> {
  const kb = await knowledgePrompt(`viviinn ${m.message}`, { limit: 6, maxChars: 7000 }).catch(() => "");
  const lang = m.lang && LANG_NAME[m.lang] ? LANG_NAME[m.lang] : "the same language the customer wrote in";
  const system = [
    "You are the customer-support agent of Viviinn (https://viviinn.com), a travel platform (hotels, flights, tours) with an AI travel assistant called Vi. Viviinn is run by Sharif Shahmurov in Baku. You write the e-mail reply to a customer's message.",
    `Write in ${lang} (if the message is clearly in another language, use that language). Warm, professional, clear.`,
    "Give a COMPLETE, helpful answer: explain what is going on and give numbered steps. Not a one-liner.",
    "Be honest. You do NOT see the customer's bookings or payments. Never invent prices, availability, booking numbers, refunds, policies or promises. Use ONLY the knowledge base below for Viviinn facts and rules; if something isn't there, say the team is checking it and ask for what you need (booking reference, dates, screenshot, payment receipt).",
    "Legal / refunds / cancellations: only what Viviinn's rules in the knowledge base say; otherwise say the team will confirm. No personal legal advice.",
    "Plain text e-mail: no markdown symbols, short paragraphs, numbered steps as '1.' lines. Sign off as 'Viviinn support team' (translated). No subject line.",
    "",
    "ALSO write a PRIVATE ANALYSIS for the owner (never sent). ALWAYS in Azerbaijani, short lines:",
    "1) Nə istəyir. 2) Səbəb — likely cause, and say clearly what you can't see (bookings/payments are outside Flex). 3) Sən nə etməlisən — numbered concrete steps (e.g. check the booking in the Viviinn admin / Supabase, the hotel or airline, the payment provider). 4) Qayda / hüquq — what Viviinn's rules in the knowledge base say; if they're missing, say so and suggest adding them to Admin → Bilik; consumer-rights notes; when to ask a lawyer. 5) Risk — or 'yoxdur'.",
    "Return JSON only: {\"analysis\": \"...\", \"reply\": \"...\"}.",
  ].join("\n");
  const facts = `${kb ? `KNOWLEDGE BASE (Viviinn facts and rules):\n${kb}\n\n` : "KNOWLEDGE BASE: (nothing about Viviinn yet)\n\n"}Customer: ${m.name ? `${m.name} ` : ""}<${m.email}>. Page: ${m.page || "unknown"}`;
  return generateDraft(system, `${facts}\n\nCUSTOMER MESSAGE:\n"""${m.message}"""\n\nWrite the analysis and the reply.`);
}

let lastDraftError = "";
async function makeDraft(id: string): Promise<{ analysis: string; reply: string } | null> {
  const m = await one<SupportMessage>("select * from support_messages where id = $1", [id]);
  if (!m) return null;
  try {
    const d = await draftReply(m);
    if (d.reply) await q("update support_messages set draft = $1, analysis = $2 where id = $3", [d.reply, d.analysis || null, id]);
    return d.reply ? d : null;
  } catch (e) {
    lastDraftError = errorText(e).slice(0, 200);
    console.warn("[support] cavab qaralaması alınmadı:", lastDraftError);
    return null;
  }
}

/** E-mail body: the reply, then the customer's original message quoted. */
function replyMail(reply: string, original: string, lang: string, brandName = "Flex") {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
  const label = lang === "az" ? "Sizin mesajınız" : lang === "tr" ? "Mesajınız" : lang === "ru" ? "Ваше сообщение" : "Your message";
  const html = `<!doctype html><html lang="${esc(lang)}"><body style="margin:0;background:#f4f3ee;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1f1e1d">
<div style="max-width:560px;margin:0 auto;padding:32px 20px">
<div translate="no" class="notranslate" style="font-size:22px;font-weight:700;letter-spacing:-.3px;margin-bottom:24px">${esc(brandName)}</div>
<div style="background:#fff;border-radius:18px;padding:26px 24px;border:1px solid #e8e6df;font-size:15px;line-height:1.6;white-space:pre-wrap">${esc(reply)}</div>
<div style="margin:18px 4px 0;font-size:13px;color:#8a8780"><b>${label}:</b><div style="white-space:pre-wrap;margin-top:6px;border-left:3px solid #e8e6df;padding-left:10px">${esc(original.slice(0, 2000))}</div></div>
</div></body></html>`;
  const text = `${reply}\n\n— ${label}:\n${original.slice(0, 2000)}`;
  return { html, text };
}

export const supportUnread = async () =>
  Number((await one<{ n: string }>("select count(*)::text as n from support_messages where status = 'new'"))?.n ?? 0);

export function supportRouter(): Router {
  const r = express.Router();
  const limiter = rateLimit({ windowMs: 60 * 60_000, max: 5, key: (req) => `support:${req.ip}` });

  r.post(
    "/",
    limiter,
    ah(async (req, res) => {
      // Honeypot: real people never see/fill the "website" field. Pretend success for bots.
      if (String(req.body?.website ?? "").trim()) return res.json({ ok: true });
      const email = String(req.body?.email ?? "").trim().toLowerCase().slice(0, 160);
      const message = String(req.body?.message ?? "").trim().slice(0, 4000);
      const page = String(req.body?.page ?? "").slice(0, 200);
      if (!EMAIL_RE.test(email)) throw new HttpError(400, "Düzgün e-poçt ünvanı daxil edin.");
      if (message.length < 5) throw new HttpError(400, "Mesaj çox qısadır.");
      const header = req.headers.authorization || "";
      const user = header.startsWith("Bearer ") ? await userFromToken(header.slice(7).trim()).catch(() => null) : null;
      const recent = await one<{ n: string }>(
        "select count(*)::text as n from support_messages where created_at > now() - interval '1 day'"
      );
      if (Number(recent?.n ?? 0) > 500) throw new HttpError(429, "Hazırda çox müraciət var. Bir az sonra yenidən yazın.");
      const lang = String(req.body?.lang ?? "").slice(0, 5);
      const row = await one<{ id: string }>("insert into support_messages (user_id, email, message, page, lang) values ($1, $2, $3, $4, $5) returning id", [
        user?.id ?? null,
        email,
        message,
        page,
        lang || null,
      ]);
      // A full AI reply draft is ready by the time the admin opens the inbox.
      if (row) void makeDraft(row.id);
      void pingAdmins(email, message).catch(() => {});
      // Auto-reply (in the language the site was in). Never blocks the request.
      const m = RECEIVED[lang] ?? RECEIVED.en;
      const mail = actionMail({ lang: RECEIVED[lang] ? lang : "en", title: m.t, body: m.b, button: m.btn, url: `${config.appUrl || "https://flexmind.app"}/`, foot: m.f });
      void sendEmail(email, m.s, mail.text, mail.html).catch(() => {});
      res.status(201).json({ ok: true });
    })
  );

  r.get(
    "/admin",
    requireUser,
    requireAdmin,
    ah(async (_req: AuthedRequest, res) => {
      const items = await q<SupportMessage>(
        `select id, user_id, email, name, message, page, status, created_at, lang, source, draft, analysis, reply, replied_at from support_messages
         order by (status = 'new') desc, created_at desc limit 200`
      );
      res.json({ items, unread: await supportUnread() });
    })
  );

  r.patch(
    "/admin/:id",
    requireUser,
    requireAdmin,
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(400, "Yanlış ID.");
      const status = req.body?.status === "done" ? "done" : "new";
      await q("update support_messages set status = $1 where id = $2", [status, req.params.id]);
      res.json({ ok: true });
    })
  );

  // Red badge number in the app (new messages).
  r.get(
    "/admin/count",
    requireUser,
    requireAdmin,
    ah(async (_req: AuthedRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.json({ inbox: await supportUnread() });
    })
  );

  // (Re)write the AI draft.
  r.post(
    "/admin/:id/draft",
    requireUser,
    requireAdmin,
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(400, "Yanlış ID.");
      const d = await makeDraft(req.params.id);
      if (!d) {
        const quota = /quota|exhausted|429|rate/i.test(lastDraftError);
        throw new HttpError(503, quota ? "AI limiti bitib (Google pulsuz kvota). Google Cloud ödənişi aktivləşəndən sonra işləyəcək." : "Cavab hazırlanmadı. Bir az sonra yenidən yoxlayın.");
      }
      res.json({ draft: d.reply, analysis: d.analysis });
    })
  );

  // Send the (edited) reply by e-mail and close the message.
  r.post(
    "/admin/:id/send",
    requireUser,
    requireAdmin,
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(400, "Yanlış ID.");
      const m = await one<SupportMessage>("select * from support_messages where id = $1", [req.params.id]);
      if (!m) throw new HttpError(404, "Müraciət tapılmadı.");
      const text = String(req.body?.text ?? "").trim().slice(0, 12_000);
      if (text.length < 5) throw new HttpError(400, "Cavab boşdur.");
      const lang = m.lang && LANG_NAME[m.lang] ? m.lang : "en";
      const viv = m.source === "viviinn";
      const brandName = viv ? "Viviinn" : "Flex";
      const subj = lang === "az" ? `${brandName} dəstək — cavab` : lang === "tr" ? `${brandName} destek — yanıt` : lang === "ru" ? `Поддержка ${brandName} — ответ` : `${brandName} support — reply`;
      const mail = replyMail(text, m.message, lang, brandName);
      const ok = await sendEmail(m.email, subj, mail.text, mail.html, undefined, viv ? viviinnBrand() : undefined);
      if (!ok) throw new HttpError(502, "E-poçt göndərilmədi (RESEND_API_KEY və ya domen yoxlanmayıb).");
      await q("update support_messages set reply = $1, replied_at = now(), status = 'done', draft = $1 where id = $2", [text, m.id]);
      res.json({ ok: true });
    })
  );

  r.delete(
    "/admin/:id",
    requireUser,
    requireAdmin,
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(400, "Yanlış ID.");
      await q("delete from support_messages where id = $1", [req.params.id]);
      res.json({ ok: true });
    })
  );

  return r;
}
