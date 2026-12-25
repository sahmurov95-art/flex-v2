import express from "express";
import { templatePrompt } from "./server-templates.ts";
import { kbPrompt } from "./server-kb.ts";
import { COMPARE_RE, diffTexts, digestDocument, formatHits, indexDocument, isIndexed, officeKind, parseOffice, retrieve, SUMMARY_RE } from "./server-docparse.ts";

/** How Flex works with attached documents (summaries, exact Q&A, comparisons, translations). */
const DOC_RULES =
  "\n\nDOCUMENTS: The user attached document(s). Answer from them, not from general knowledge, and point to where you found it " +
  "(file + page / sheet / slide / section / article). Quote exact numbers, dates, amounts and clause wording. If something isn't in the document, say so. " +
  "SUMMARY / KEY FACTS: start with a 2–3 sentence summary, then sections: Key points; Numbers & dates; Parties & obligations; Deadlines; Risks / unusual terms — skip empty ones. " +
  "COMPARISON: when an exact diff is provided, base the answer on it; show a table | Section | Old | New | What it means | and a short verdict of the most important changes; never invent differences. " +
  "TRANSLATION: translate everything, keep the structure exactly (headings, numbering, lists, tables, bold), don't summarise or add notes; if the user wants a file, " +
  "return it as a flexfile of the same type (docx for Word, xlsx for Excel, pptx for PowerPoint, pdf/docx for PDF).";
import { markAiGenerated } from "./lib-aimark.ts";
import type { Router, Response } from "express";
import { ThinkingLevel } from "@google/genai";
import { ai, CHAT_MODELS, errorText, IDENTITY_RULES, isRetryable, LANGUAGE_NAMES, modelAttempts, markModelSick, sleep, toUserError } from "./server-ai.ts";
import type { ChatModelKey } from "./server-ai.ts";
import { requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { ah, HttpError, isImageAttachment, isValidAttachment, rateLimit, UUID_RE } from "./server-http.ts";
import { one, q } from "./server-db.ts";
import { addMessage, ensureConversation, getMediaRow, logUsage, recentMessages, saveMedia } from "./server-store.ts";
import type { MessageRow } from "./server-store.ts";
import { connectorHint, connectorTools } from "./server-connectors.ts";
import { addTokens, recordAiUsage } from "./server-costs.ts";
import { partnerModel, streamPartner } from "./server-providers.ts";
import { getSettings } from "./server-settings.ts";
import { memoryPrompt, updateMemory } from "./server-memory.ts";
import { knowledgePrompt, learnFromFeedback } from "./server-knowledge.ts";
import { selfDocPrompt } from "./server-selfdoc.ts";
import { isAdminEmail } from "./server-config.ts";
import { projectPrompt, userProjectId } from "./server-projects.ts";
import { assertDailyMessages, budgetError, planOf, usageBudget } from "./server-billing.ts";
import type { Proposal } from "./server-connectors.ts";
import { recordError } from "./server-system.ts";

function systemPrompt(opts: {
  modelLabel: string;
  language: string;
  custom: string;
  think: boolean;
  research: boolean;
  code: boolean;
  analyze?: boolean;
}): string {
  const lines = [
    `You are Flex (${opts.modelLabel}), a thoughtful, precise and warm AI assistant.`,
    IDENTITY_RULES,
    `The user's interface language is ${opts.language}. Reply in ${opts.language} unless the user writes in or asks for another language.`,
    "Be direct: lead with the answer, keep it as long as needed and no longer. Use Markdown (headings, lists, tables, fenced code with language tags) when it helps readability.",
    "If you are not sure about something, say so instead of guessing.",
    "Math renders with KaTeX: use $...$ inline and $$...$$ on its own lines for display formulas. Diagrams render from ```mermaid code blocks (flowchart, sequence, gantt, mindmap…) — use one when a picture explains structure or flow better than text.",
    ...(opts.analyze
      ? [
          "Analysis mode: you can run Python (numpy, pandas, matplotlib…). Use it for calculations, data analysis of pasted/attached data and charts (plot with matplotlib; the image appears in the chat). Explain the result briefly after running.",
        ]
      : []),
    "If the user wants something done regularly or later (\"every morning…\", \"remind me…\"), tell them they can set it up in Settings → Scheduled tasks (Flex runs it automatically and sends a notification).",
    "You CAN create downloadable files. When the user asks you to MAKE / PREPARE / DRAFT a document — even without saying 'file' — e.g. a contract, agreement, " +
      "invoice, offer, CV, cover letter, official letter, application, report, plan, policy, minutes, certificate, budget, price list, schedule, table of data, " +
      "presentation or slides — deliver it as a file: Word (docx) for documents (pdf if they say PDF), Excel (xlsx) for tables/budgets/data/calculations, " +
      "PowerPoint (pptx) for presentations/slides. Make it complete and professional: real structure (numbered clauses for contracts with parties, subject, " +
      "rights and duties, payment, term, termination, liability, disputes, signatures; blank fields as ________ where the user must fill in names/dates), no placeholders like 'lorem'. " +
      "If they ask for N slides, make exactly N content slides. Excel: correct formulas for totals/averages (=SUM, =AVERAGE…), one table per sheet. " +
      "If key details are missing, make sensible professional defaults and say in one line which fields to check. " +
      "When the user asks for a Word document, PDF, Excel spreadsheet or PowerPoint presentation (or a report/CV/letter/table/slides they want as a file), " +
      "write ONE fenced block with language `flexfile`: first line a JSON header {\"type\":\"docx\"|\"pdf\"|\"xlsx\"|\"pptx\",\"name\":\"short file name\"}, then the full content in Markdown. " +
      "docx/pdf: headings, paragraphs, lists, tables; for official letters/applications start the top-right addressee paragraph with {right} (lines end with two spaces) and centre the title as `## {center} TITLE`. xlsx: one Markdown table per sheet (a heading above names the sheet; numbers as plain numbers; formulas start with =, e.g. =SUM(B2:B9)). " +
      "pptx: '# Title' + subtitle line for the cover, then '## Slide title' per slide with 3–6 short bullets (tables allowed). Write the complete content — never placeholders. " +
      "Before the block, one short sentence; after it, nothing long. The app shows a download card; never say you cannot create files.",
  ];
  if (opts.code)
    lines.push(
      "Coding mode: act as a senior engineer. Give complete, runnable, production-quality code in fenced blocks with language tags, then a short explanation. When the user asks for a web page, UI, animation or browser game, deliver ONE self-contained file in a single ```html block (inline CSS/JS, no external files except CDN links) so it can be previewed live in the app. " +
        "After the code, when the user is building a website, app, bot or game (not for a small snippet or a one-line fix), add a short practical section 'Next steps' in the user's language, tailored to THIS project and to a beginner: " +
        "how to run or test it; where to publish it (e.g. GitHub Pages / Netlify / Vercel for static sites, Railway / Render for apps with a server — name the simplest fitting option first, with the free tier if one exists, and never invent prices); " +
        "what else the project needs if it grows (domain, database, sign-in, payments, backups) and only the items that really apply; and 2–4 key safety points (keys and passwords never in the code — use environment variables, HTTPS, input validation). " +
        "Keep it to a few short bullets; offer to do the next step. If the user connected GitHub in Flex, mention that Flex can put the files into their repository as a change they approve."
    );
  if (opts.think) lines.push("Reason carefully through edge cases before answering.");
  if (opts.research)
    lines.push("Research mode: use search grounding to verify current facts and structure findings clearly.");
  if (opts.custom) lines.push(`\nUser preferences (follow when reasonable):\n${opts.custom}`);
  return lines.join("\n");
}

/** Answer styles picked in the model sheet ("Üslub"). */
const STYLE_RULES: Record<string, string> = {
  concise: "ANSWER STYLE: concise. Give the shortest complete answer: lead with the answer, no preamble, few words, short lists only when needed.",
  detailed: "ANSWER STYLE: detailed. Explain thoroughly with structure (headings, steps, examples) and cover the important nuances.",
  formal: "ANSWER STYLE: formal. Use a polite, professional, business tone; no slang or emojis.",
  simple: "ANSWER STYLE: simple. Explain as to a beginner: plain everyday words, short sentences, a simple example; avoid jargon.",
};

/** A request for code or a website (az / tr / en) — routed to the strongest coding model on paid plans. */
const CODE_INTENT =
  /```|\bkod\w*|\bcode\b|\bcoding\b|\bpro[gq]ram(?:la|ç|ı|i)\w*|\bpro[gq]ram\s+(?:yaz|düzəlt|yarat|qur|yap)\w*|\bscript\b|\bhtml\b|\bcss\b|\bjavascript\b|\btypescript\b|\bpython\b|\breact\b|\bnext\.?js\b|\bnode\.?js\b|\bsql\b|\bdebug\w*|\bbugs?(?![a-zA-ZğüşıöçəĞÜŞİÖÇƏ])|\balgoritm\w*|\balgorithm\w*|\bapi\b|(?:veb\s*)?sayt\w*\s+(?:düzəlt|yığ|yarat|qur|hazırla|yaz)\w*|(?:web\s*)?site(?:si)?\s+(?:yap|oluştur|kur|hazırla)\w*|(?:build|make|create|code)\s+(?:me\s+)?(?:a\s+|an\s+)?(?:website|web\s*site|landing\s*page|web\s*app|app)\b|\bwebsite\b|\blanding\s*page\b|\b(?:telegram\s+|whatsapp\s+|discord\s+|chat\s*)?bot\w*\s+(?:yaz|düzəlt|yarat|qur|hazırla|yığ|yap|oluştur|kur|write|build|make|create)\w*|(?:write|build|make|create)\s+(?:me\s+)?(?:a\s+)?(?:telegram\s+|discord\s+|chat\s*)?bot\b|\b(?:mobil\s+)?(?:tətbiq|uygulama)\s+(?:yaz|düzəlt|yarat|qur|hazırla|yap|oluştur)\w*/i;

/**
 * AUTO TOOLS (owner 2026-12-25 'müştəri seçməsin, özü avto işləsin'): the customer no longer has to turn on
 * 'Veb araması' / 'Analiz' — a question about NOW (news, prices, rates, weather, today, latest, who is the current …)
 * gets Google Search grounding by itself, and a request to calculate / chart / analyse data (or a spreadsheet/CSV sent
 * with the message) gets the Python sandbox. Gemini can't mix the two with each other or with connector tools, so
 * only one is chosen; code/site requests stay with the auto coder; a partner model picked by the user stays as is.
 */
const WEB_INTENT = new RegExp(
  [
    // az
    "bu\\s*g[üu]n|bu\\s*g[üu]nk[üu]|indi(?:ki)?\\b|hal-hazırda|hazırda|son\\s+(?:xəbər|vəziyyət|məlumat|qiymət|versiya|nəticə)|xəbər(?:lər)?\\b|məzənnə|kurs(?:u)?\\s+(?:nə|neçə)|hava\\s+(?:necə|neçə|proqnoz)|hava\\s+proqnozu|qiyməti?\\s+(?:nə|neçə|nədir)|neçəyədir|nə\\s+vaxt\\s+(?:çıxır|çıxacaq|başlayır|olacaq)|hesab(?:ı)?\\s+nədir|kim\\s+qazandı|nəticəsi\\s+nə|direktoru\\s+kimdir|prezidenti\\s+kimdir|nazir(?:i)?\\s+kimdir|ən\\s+son|yeni\\s+çıxan|bu\\s+il(?:in)?\\b|bu\\s+həftə|bu\\s+ay\\b",
    // tr
    "bugün|şu\\s*an|güncel|son\\s+dakika|haber(?:ler)?|döviz|kur(?:u)?\\s+ne|hava\\s+durumu|fiyatı\\s+ne|kaç\\s+para|kim\\s+kazandı|maç\\s+sonucu|en\\s+son|bu\\s+yıl|bu\\s+hafta",
    // en
    "\\btoday\\b|\\bright\\s+now\\b|\\bcurrent(?:ly)?\\b|\\blatest\\b|\\bnews\\b|\\bweather\\b|exchange\\s+rate|\\bprice\\s+of\\b|how\\s+much\\s+(?:is|does|are)|\\bstock\\b|who\\s+won|\\bscore\\b|this\\s+(?:year|week|month)|\\b20(?:2[5-9])\\b|release\\s+date|\\bupcoming\\b",
    // ru
    "сегодня|сейчас|последн(?:ие|яя|ий)|новост|курс\\s+(?:доллара|евро|валют|маната)|погода|сколько\\s+стоит|кто\\s+выиграл|в\\s+этом\\s+году",
  ].join("|"),
  "iu"
);
const CALC_INTENT =
  /hesabla|hesablama|hesab\s+et|qrafik|diaqram|statistika|ortalama|cəmlə|cəmi\s+nə|faiz(?:i)?\s+(?:hesabla|nə|neçə)|kredit\s+(?:hesabla|faiz)|analiz\s+et|təhlil\s+et|hesapla|grafik|ortalama|istatistik|analiz\s+et|\bcalculate\b|\bcompute\b|\bchart\b|\bgraph\b|\bplot\b|\baverage\b|\bmedian\b|\bstatistic|analy[sz]e\s+(?:the\s+)?(?:data|numbers|file|table|sales)|посчитай|рассчитай|график|диаграмм|статистик|среднее/iu;
const TOOLISH = /github|\brepo\b|pull request|\bcommit\b|notion|google\s*(?:drive|docs|sheets|calendar)|gmail|təqvim|calendar/i;

export function chatRouter(): Router {
  const r = express.Router();
  r.use(requireUser);
  // Temporary chats disappear 24 hours after their last message.
  const sweep = () => void q("delete from conversations where temporary and updated_at < now() - interval '24 hours'").catch(() => {});
  setTimeout(sweep, 60_000);
  setInterval(sweep, 60 * 60_000).unref?.();

  // ---- All files: documents, code and uploads across every chat --------------
  r.get(
    "/files",
    ah(async (req: AuthedRequest, res) => {
      const rows = await q(
        `select m.id, m.conversation_id, coalesce(nullif(c.title, ''), '') as conversation_title,
                m.role, m.kind, m.content, m.media_url, m.meta, m.created_at
           from messages m join conversations c on c.id = m.conversation_id
          where c.user_id = $1
            and ((m.meta ? 'attachmentUrl') or (m.role = 'assistant' and m.content like '%' || chr(96) || chr(96) || chr(96) || '%'))
          order by m.created_at desc limit 400`,
        [req.user!.id]
      );
      res.json({ messages: rows });
    })
  );

  // ---- Library: every image / video Flex made for this user -----------------
  r.get(
    "/library",
    ah(async (req: AuthedRequest, res) => {
      const kind = req.query.kind === "image" || req.query.kind === "video" ? String(req.query.kind) : null;
      const rows = await q(
        `select m.id, m.kind, m.media_url, m.created_at, m.conversation_id,
                coalesce((select u.content from messages u
                           where u.conversation_id = m.conversation_id and u.role = 'user' and u.created_at <= m.created_at
                           order by u.created_at desc limit 1), '') as prompt
           from messages m join conversations c on c.id = m.conversation_id
          where c.user_id = $1 and m.role = 'assistant' and m.kind in ('image', 'video') and m.media_url is not null
            and ($2::text is null or m.kind = $2)
          order by m.created_at desc limit 300`,
        [req.user!.id, kind]
      );
      res.json({ items: rows });
    })
  );

  // ---- Conversations -------------------------------------------------------

  r.get(
    "/conversations",
    ah(async (req: AuthedRequest, res) => {
      const rows = await q(
        `select id, title, updated_at, pinned, archived, project_id from conversations
         where user_id = $1 and not temporary order by pinned desc, updated_at desc limit 300`,
        [req.user!.id]
      );
      res.json({ conversations: rows });
    })
  );

  // Settings → Privacy → "Download my data": everything we keep about the user, as one JSON file (GDPR art. 15/20).
  r.get(
    "/export",
    ah(async (req: AuthedRequest, res) => {
      const uid = req.user!.id;
      const user = await one(
        "select id, email, name, credits, plan, plan_until, plan_period, created_at, memory_enabled from users where id = $1",
        [uid]
      );
      const conversations = await q<{ id: string; title: string; created_at: string; updated_at: string; pinned: boolean; archived: boolean }>(
        "select id, title, created_at, updated_at, pinned, archived from conversations where user_id = $1 order by created_at asc",
        [uid]
      );
      const messages = await q<{ conversation_id: string; role: string; kind: string; content: string; media_url: string | null; created_at: string }>(
        `select m.conversation_id, m.role, m.kind, m.content, m.media_url, m.created_at
           from messages m join conversations c on c.id = m.conversation_id
          where c.user_id = $1 order by m.created_at asc`,
        [uid]
      );
      const memories = await q("select content, created_at from memories where user_id = $1 order by created_at asc", [uid]);
      const payments = await q("select provider, kind, item, amount_cents, currency, created_at from payments where user_id = $1 order by created_at asc", [uid]).catch(() => []);
      const byConv = new Map<string, typeof messages>();
      for (const m of messages) (byConv.get(m.conversation_id) ?? byConv.set(m.conversation_id, []).get(m.conversation_id)!).push(m);
      const origin = `${req.protocol}://${req.get("host")}`;
      const data = {
        exportedAt: new Date().toISOString(),
        user,
        memories,
        payments,
        conversations: conversations.map((c) => ({
          ...c,
          messages: (byConv.get(c.id) ?? []).map(({ conversation_id: _c, media_url, ...m }) => ({
            ...m,
            ...(media_url ? { media_url: media_url.startsWith("/") ? origin + media_url : media_url } : {}),
          })),
        })),
      };
      res
        .set({
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="flex-data-${new Date().toISOString().slice(0, 10)}.json"`,
          "Cache-Control": "no-store",
        })
        .send(JSON.stringify(data, null, 2));
    })
  );

  // Settings → Privacy → "delete all chats"
  r.delete(
    "/conversations",
    ah(async (req: AuthedRequest, res) => {
      const rows = await q("delete from conversations where user_id = $1 returning id", [req.user!.id]);
      res.json({ ok: true, deleted: rows.length });
    })
  );

  r.get(
    "/conversations/:id",
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(404, "Söhbət tapılmadı.");
      const conv = await one("select id, title, pinned, archived, project_id from conversations where id = $1 and user_id = $2", [
        req.params.id,
        req.user!.id,
      ]);
      if (!conv) throw new HttpError(404, "Söhbət tapılmadı.");
      const messages = await q<MessageRow>(
        "select * from messages where conversation_id = $1 order by created_at asc limit 500",
        [req.params.id]
      );
      res.json({ conversation: conv, messages });
    })
  );

  r.patch(
    "/conversations/:id",
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(404, "Söhbət tapılmadı.");
      if (typeof req.body?.archived === "boolean") {
        await q("update conversations set archived = $1, pinned = case when $1 then false else pinned end where id = $2 and user_id = $3", [
          req.body.archived,
          req.params.id,
          req.user!.id,
        ]);
      }
      if (req.body?.projectId !== undefined) {
        const pid = req.body.projectId;
        if (pid !== null && (typeof pid !== "string" || !UUID_RE.test(pid))) throw new HttpError(400, "Layihə tapılmadı.");
        if (pid && !(await one("select id from projects where id = $1 and user_id = $2", [pid, req.user!.id])))
          throw new HttpError(404, "Layihə tapılmadı.");
        await q("update conversations set project_id = $1 where id = $2 and user_id = $3", [pid, req.params.id, req.user!.id]);
      }
      if (typeof req.body?.pinned === "boolean") {
        await q("update conversations set pinned = $1 where id = $2 and user_id = $3", [req.body.pinned, req.params.id, req.user!.id]);
      }
      if (req.body?.title !== undefined) {
        const title = String(req.body.title).trim().slice(0, 120);
        if (!title) throw new HttpError(400, "Başlıq boş ola bilməz.");
        await q("update conversations set title = $1 where id = $2 and user_id = $3", [title, req.params.id, req.user!.id]);
      }
      res.json({ ok: true });
    })
  );

  r.delete(
    "/conversations/:id",
    ah(async (req: AuthedRequest, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(404, "Söhbət tapılmadı.");
      await q("delete from conversations where id = $1 and user_id = $2", [req.params.id, req.user!.id]);
      res.json({ ok: true });
    })
  );

  // Dictation fallback: short voice note → text (browsers without built-in speech recognition, iPhone home-screen app).
  const transcribeLimiter = rateLimit({ windowMs: 60_000, max: 20, key: (req) => `stt:${(req as AuthedRequest).user!.id}` });
  r.post(
    "/transcribe",
    transcribeLimiter,
    ah(async (req: AuthedRequest, res) => {
      const data = String(req.body?.data ?? "");
      const raw = String(req.body?.mimeType ?? "audio/mp4").split(";")[0].toLowerCase();
      if (!data || data.length > 10_000_000 || !/^audio\/(mp4|m4a|aac|webm|ogg|wav|mpeg|mp3|x-m4a)$/.test(raw)) throw new HttpError(400, "Səs yazısı qəbul olunmadı.");
      const mimeType = raw === "audio/x-m4a" || raw === "audio/m4a" ? "audio/mp4" : raw;
      const language = LANGUAGE_NAMES[String(req.body?.language ?? "")] ?? "the speaker's language";
      let lastErr: unknown;
      for (const model of modelAttempts(CHAT_MODELS["flex-flash"].id)) {
        try {
          const r2 = await ai().models.generateContent({
            model,
            contents: [
              {
                role: "user",
                parts: [
                  { inlineData: { data, mimeType } },
                  {
                    text:
                      `Transcribe this voice message exactly as spoken (expected language: ${language}; keep the original language if different). ` +
                      "Add normal punctuation. Output ONLY the transcript text, nothing else. If there is no speech, output nothing.",
                  },
                ],
              },
            ],
            config: { temperature: 0 },
          });
          const tokens = { input: 0, output: 0 };
          addTokens(tokens, r2.usageMetadata);
          recordAiUsage({ kind: "chat", model, input: tokens.input, output: tokens.output, userId: req.user!.id });
          return res.json({ text: (r2.text ?? "").trim() });
        } catch (err) {
          lastErr = err;
          if (!isRetryable(err)) break;
        }
      }
      const e = toUserError(lastErr);
      throw new HttpError(e.status, e.message, e.code);
    })
  );

  // 👍 / 👎 on an answer (stored on the message; 0 clears it).
  r.patch(
    "/messages/:id/feedback",
    ah(async (req: AuthedRequest, res) => {
      const v = Number(req.body?.value);
      if (!UUID_RE.test(req.params.id) || ![1, -1, 0].includes(v)) throw new HttpError(400, "Yanlış sorğu.");
      const row = await one(
        `update messages m set meta = case when $1 = 0 then m.meta - 'feedback' else jsonb_set(m.meta, '{feedback}', to_jsonb($1::int)) end
         from conversations c
         where m.id = $2 and m.role = 'assistant' and c.id = m.conversation_id and c.user_id = $3
         returning m.id`,
        [v, req.params.id, req.user!.id]
      );
      if (!row) throw new HttpError(404, "Mesaj tapılmadı.");
      void learnFromFeedback(req.user!.id, req.params.id, v); // only with the person's consent; see server-knowledge
      res.json({ ok: true });
    })
  );

  // ---- Streaming chat ------------------------------------------------------

  const chatLimiter = rateLimit({ windowMs: 60_000, max: 30, key: (req) => `chat:${(req as AuthedRequest).user!.id}` });

  r.post(
    "/chat",
    chatLimiter,
    ah(async (req: AuthedRequest, res: Response) => {
      const user = req.user!;
      const body = req.body ?? {};
      const content = typeof body.content === "string" ? body.content.slice(0, 32_000) : "";
      let attachment = isValidAttachment(body.attachment) ? body.attachment : null;
      if (!content.trim() && !attachment) throw new HttpError(400, "Mesaj boşdur.");
      // Word / Excel / PowerPoint: read the structure (headings, tables, sheets, slides) into text once, here.
      let officeOriginal: { data: string; mimeType: string } | null = null;
      if (attachment) {
        const kind = officeKind(String(attachment.name ?? ""), attachment.mimeType);
        if (kind) {
          officeOriginal = { data: attachment.data, mimeType: attachment.mimeType }; // kept for format-preserving translation
          const text = await parseOffice(kind, Buffer.from(attachment.data, "base64")).catch(() => "");
          if (!text.trim()) throw new HttpError(422, "Faylı oxumaq alınmadı. Fayl zədələnib və ya şifrəlidir.");
          attachment = { ...attachment, mimeType: "text/plain", data: Buffer.from(text, "utf8").toString("base64") };
        }
      }

      const code = Boolean(body.code);
      await assertDailyMessages(user);
      const plan = await planOf(user);
      if (code && plan.id === "free") throw new HttpError(403, "Kod rejimi ödənişli planlardadır. Planı yüksəldin: Ayarlar → Abunəlik.", "PAID_ONLY");
      // Monthly AI budget (loss guard): past 60 % only the cheap Flex Flash, at 100 % chat waits for next month.
      const aiBudget = await usageBudget(user);
      if (aiBudget.state === "over") throw budgetError(aiBudget);
      const economy = aiBudget.state === "economy";
      const wantsPro = code || body.model === "flex-pro";
      // Flex Pro is a paid feature: free users quietly get Flex Flash.
      const modelKey: ChatModelKey = wantsPro && plan.proModel && !economy ? "flex-pro" : "flex-flash";
      const model = CHAT_MODELS[modelKey];
      // Effort (thinking depth): fast / balanced / deep / max. Deep & max are paid; old clients send think=true.
      const EFFORTS = ["fast", "balanced", "deep", "max"] as const;
      type Effort = (typeof EFFORTS)[number];
      let effort: Effort = EFFORTS.includes(body.effort) ? body.effort : body.think ? "max" : "balanced";
      if ((effort === "deep" || effort === "max") && (!plan.proModel || economy)) effort = "balanced";
      const think = effort === "deep" || effort === "max";
      // Picked by the customer (+ menu) or chosen automatically (AUTO TOOLS above).
      const pickedSearch = Boolean(body.research);
      const sheetSent = /\.(xlsx|xls|csv|tsv)$/i.test(String(attachment?.name ?? ""));
      const codeAsk = code || CODE_INTENT.test(content);
      const autoOk = !pickedSearch && !body.analyze && !body.template && !TOOLISH.test(content) && !codeAsk && getSettings().engines.autoTools !== false;
      const autoCalc = autoOk && (CALC_INTENT.test(content) || (sheetSent && content.length > 0));
      const autoWeb = autoOk && !autoCalc && WEB_INTENT.test(content);
      const research = pickedSearch; // full research mode (deep thinking + search) only when picked
      const webSearch = pickedSearch || autoWeb;
      // Python sandbox (Gemini code execution). Can't be combined with web search or connector tools.
      const analyze = (Boolean(body.analyze) || autoCalc) && !webSearch;
      const regenerate = Boolean(body.regenerate);
      // Partner model (Claude / GPT): paid plans only, plain chat (search / Python stay on Gemini).
      const picked = plan.proModel && !pickedSearch && !body.analyze && !economy ? partnerModel(body.model) : null;
      const chosen = picked && picked.proOnly && plan.id !== "pro" && plan.id !== "max" && plan.id !== "ultra" ? null : picked; // Fable: Pro / Max / Ultra
      // Best tool for the job (owner 2026-12-21): a paid user asks for code / a website and did NOT pick a partner model
      // themselves → the strongest coder answers automatically: Plus → Sonnet, Pro/Max → Opus (Fable only when picked —
      // it would empty the user's AI budget in a few messages). GitHub/repo work stays on Gemini (connector tools).
      const autoCoder =
        !chosen &&
        plan.proModel &&
        !economy &&
        !webSearch &&
        !analyze &&
        getSettings().engines.autoCode !== false &&
        (code || CODE_INTENT.test(content)) &&
        !/github|\brepo\b|pull request|\bcommit\b/i.test(content)
          ? partnerModel(plan.id === "pro" || plan.id === "max" || plan.id === "ultra" ? "claude-opus" : "claude-sonnet") ?? partnerModel("claude-sonnet")
          : null;
      const partner = chosen ?? autoCoder;

      let userMessageId: string | null = null;
      const fileName = attachment?.name ? String(attachment.name).replace(/[\r\n]/g, " ").slice(0, 120) : "";
      const conv = await ensureConversation(user.id, body.conversationId, content || fileName || "Şəkil", body.temporary === true);
      if (conv.created) {
        const pid = await userProjectId(user.id, body.projectId);
        if (pid) await q("update conversations set project_id = $1 where id = $2", [pid, conv.id]);
      }

      // Persist the user's turn (unless regenerating the last answer).
      // Earlier answers to the same question, kept so the user can flip between versions (‹ 1/2 ›).
      let prevVersions: Array<{ content: string; meta: Record<string, unknown> }> = [];
      if (regenerate) {
        const gone = await q<{ content: string; meta: Record<string, unknown> | null }>(
          `delete from messages where id = (
             select id from messages where conversation_id = $1 order by created_at desc limit 1
           ) and role = 'assistant' returning content, meta`,
          [conv.id]
        );
        if (gone[0]) {
          const { versions, ...rest } = (gone[0].meta ?? {}) as { versions?: typeof prevVersions } & Record<string, unknown>;
          prevVersions = [...(Array.isArray(versions) ? versions : []), { content: gone[0].content, meta: rest }].slice(-9);
        }
      } else if (typeof body.editMessageId === "string" && UUID_RE.test(body.editMessageId)) {
        // Edit & resend: drop the edited turn and everything after it, keep its attachment.
        const old = await one<MessageRow>(
          "select * from messages where id = $1 and conversation_id = $2 and role = 'user'",
          [body.editMessageId, conv.id]
        );
        if (!old) throw new HttpError(404, "Mesaj tapılmadı.");
        await q("delete from messages where conversation_id = $1 and created_at >= $2", [conv.id, old.created_at]);
        const keep = (({ attachmentUrl, fileName, fileMime, originalUrl, originalMime }) => ({ attachmentUrl, fileName, fileMime, originalUrl, originalMime }))(old.meta as Record<string, unknown>);
        const meta = Object.fromEntries(Object.entries(keep).filter(([, v]) => v !== undefined));
        if (meta.attachmentUrl && !meta.fileMime) {
          const id = String(meta.attachmentUrl).split("/").pop() ?? "";
          const img = UUID_RE.test(id)
            ? await getMediaRow(id, user.id)
            : null;
          if (img) attachment = { data: img.data.toString("base64"), mimeType: img.mime_type };
        }
        userMessageId = (await addMessage(conv.id, { role: "user", content, meta })).id;
      } else {
        const attachmentUrl = attachment ? await saveMedia(user.id, attachment.mimeType, attachment.data) : null;
        const originalUrl = officeOriginal ? await saveMedia(user.id, officeOriginal.mimeType, officeOriginal.data) : null;
        userMessageId = (await addMessage(conv.id, {
          role: "user",
          content,
          meta: attachmentUrl
            ? isImageAttachment(attachment)
              ? { attachmentUrl }
              : {
                  attachmentUrl,
                  fileName: fileName || "fayl",
                  fileMime: attachment!.mimeType,
                  ...(originalUrl ? { originalUrl, originalMime: officeOriginal!.mimeType } : {}),
                }
            : {},
        })).id;
      }

      const history = await recentMessages(conv.id);
      const turns = history.filter((m) => m.kind === "text" && (m.content || m.meta?.attachmentUrl || m === history[history.length - 1]));

      // Documents stay readable for the whole conversation (follow-up questions about the same PDF),
      // so the 3 most recent ones are re-attached from storage. Images only ride on the newest turn.
      const docTurns = turns.filter((m) => m.role === "user" && typeof m.meta?.fileMime === "string").slice(-3);
      const docData = new Map<string, { data: string; mimeType: string }>();
      let budget = 18_000_000; // Gemini inline request limit is ~20 MB; newest documents win.
      for (const m of [...docTurns].reverse()) {
        const id = String(m.meta.attachmentUrl ?? "").split("/").pop() ?? "";
        if (!UUID_RE.test(id)) continue;
        const row = await getMediaRow(id, user.id);
        if (!row) continue;
        const data = row.data.toString("base64");
        if (data.length > budget) continue;
        budget -= data.length;
        docData.set(m.id, { data, mimeType: row.mime_type });
      }

      // Big text documents (long Word files, big spreadsheets, scanned books…): instead of cutting them off,
      // index them once and give the model the parts that answer THIS question (RAG), plus the beginning.
      const BIG_DOC = 120_000;
      const docText = new Map<string, string>();
      for (const m of docTurns) {
        const doc = docData.get(m.id);
        if (!doc || doc.mimeType !== "text/plain") continue;
        const text = Buffer.from(doc.data, "base64").toString("utf8");
        const name = String(m.meta.fileName ?? "fayl");
        if (text.length <= BIG_DOC) {
          docText.set(m.id, `[Əlavə olunmuş fayl: ${name}]\n${text}\n[Faylın sonu]`);
          continue;
        }
        const mediaId = String(m.meta.attachmentUrl ?? "").split("/").pop() ?? "";
        if (SUMMARY_RE.test(content)) {
          // Summary of a huge document: a digest of the WHOLE text (map-reduce), not just a few excerpts.
          try {
            const digest = await digestDocument({ mediaId, userId: user.id }, name, text, CHAT_MODELS["flex-flash"].id);
            docText.set(
              m.id,
              `[Əlavə olunmuş böyük fayl: ${name} — ${Math.round(text.length / 1000)}k simvol. Bütün faylın hissə-hissə xülasəsi aşağıdadır; ondan istifadə et.]\n${digest}\n[Faylın sonu]`
            );
            continue;
          } catch {
            /* fall back to excerpts */
          }
        }
        try {
          if (!(await isIndexed({ mediaId }))) await indexDocument({ mediaId, userId: user.id }, name, text);
          const hits = await retrieve({ mediaIds: [mediaId] }, content || "summary overview main points", { k: 14, maxChars: 45_000, userId: user.id });
          docText.set(
            m.id,
            `[Əlavə olunmuş böyük fayl: ${name} — ${Math.round(text.length / 1000)}k simvol. Aşağıda faylın əvvəli və bu suala ən uyğun hissələri var. ` +
              `Cavabda hansı hissədən (section/part) götürdüyünü qeyd et; burada olmayan bir şey soruşulsa, bunu de.]\n` +
              `<beginning>\n${text.slice(0, 6000)}\n</beginning>\n${formatHits(hits)}\n[Faylın sonu]`
          );
        } catch {
          docText.set(m.id, `[Əlavə olunmuş fayl: ${name}]\n${text.slice(0, 300_000)}\n[Faylın sonu]`);
        }
      }

      // Comparing two documents: give the model an exact paragraph-level diff so changed numbers and clauses
      // are found precisely, not guessed.
      let diffNote = "";
      const textDocs = docTurns.filter((m) => docData.get(m.id)?.mimeType === "text/plain");
      if (COMPARE_RE.test(content) && textDocs.length >= 2) {
        const [older, newer] = textDocs.slice(-2);
        const ta = Buffer.from(docData.get(older.id)!.data, "base64").toString("utf8");
        const tb = Buffer.from(docData.get(newer.id)!.data, "base64").toString("utf8");
        diffNote =
          `[Dəqiq fərqlər (proqramla hesablanıb): "${String(older.meta.fileName ?? "1")}" (köhnə) → "${String(newer.meta.fileName ?? "2")}" (yeni)]\n` +
          diffTexts(ta, tb) +
          "\n[Fərqlərin sonu]";
      }

      // Follow-ups about a photo sent a moment ago ("Excel-ə çevir", "mətni çıxar", "bu nədir?"): re-attach the newest
      // image from the last 2 user turns when this turn has none, so the model still sees it.
      let prevImage: { id: string; data: string; mimeType: string } | null = null;
      if (!attachment) {
        const lastUsers = turns.filter((m) => m.role === "user").slice(-3, -1);
        const imgTurn = [...lastUsers].reverse().find((m) => m.meta?.attachmentUrl && !m.meta?.fileMime);
        const id = imgTurn ? String(imgTurn.meta.attachmentUrl).split("/").pop() ?? "" : "";
        if (imgTurn && UUID_RE.test(id)) {
          const row = await getMediaRow(id, user.id);
          if (row && /^image\//.test(row.mime_type) && row.data.length < 8_000_000) prevImage = { id: imgTurn.id, data: row.data.toString("base64"), mimeType: row.mime_type };
        }
      }

      const contents = turns.map((m, i, arr) => {
        const parts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }> = [];
        const doc = docData.get(m.id);
        if (doc) {
          const name = String(m.meta.fileName ?? "fayl");
          if (doc.mimeType === "text/plain") {
            parts.push({ text: docText.get(m.id) ?? `[Əlavə olunmuş fayl: ${name}]` });
          } else {
            parts.push({ text: `[Əlavə olunmuş fayl: ${name}]` });
            parts.push({ inlineData: doc });
          }
        } else if (attachment && isImageAttachment(attachment) && i === arr.length - 1 && m.role === "user") {
          parts.push({ inlineData: { data: attachment.data, mimeType: attachment.mimeType } });
        } else if (prevImage && prevImage.id === m.id) {
          parts.push({ inlineData: { data: prevImage.data, mimeType: prevImage.mimeType } });
        }
        if (diffNote && i === arr.length - 1 && m.role === "user") parts.push({ text: diffNote });
        parts.push({ text: m.content || (m.meta?.fileMime ? "Bu faylı təhlil et." : "(şəkil)") });
        return { role: m.role === "assistant" ? "model" : "user", parts };
      });

      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders();

      const send = (payload: object) => {
        if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(payload)}\n\n`);
      };
      res.on("error", () => {}); // a dropped phone connection must never crash the request
      send({ type: "meta", conversationId: conv.id, title: conv.title, created: conv.created, userMessageId });

      // The connection dropping (phone locked, weak LTE, app in the background, a deploy) does NOT stop the answer
      // any more (owner 2026-12-22 'Load failed'): it keeps generating and is saved, and the app picks it up when it
      // reconnects. Only the stop button (POST /api/chat/stop) aborts.
      const abort = new AbortController();
      runningChats.set(conv.id, abort);
      activeStreams++;

      let full = "";
      let searchQueries = 0; // Google Search grounding is billed per query ($14 / 1000 after the free 5000 a month)
      const sources = new Map<string, string>();
      const toolsUsed: string[] = [];
      // "Thought for 8 s": the model's thought summaries (Gemini includeThoughts) + how long it thought.
      let thoughts = "";
      let thinkStart = 0;
      let thinkMs = 0;
      const proposals: Proposal[] = [];
      const tokens = { input: 0, output: 0 };
      let usedModel = model.id;
      // Connected accounts (GitHub …) become function-calling tools. Google Search mode can't be mixed with them.
      // Connectors (GitHub) are a paid feature: free users keep chatting, just without repo tools.
      const paidConnectors = plan.id !== "free";
      // Everything the system prompt needs is fetched IN PARALLEL (it used to be one after another and
      // delayed the first word): connectors, memory, admin knowledge, project files, company base.
      const wantHint = !webSearch && !partner && paidConnectors;
      const [toolkit, memText, knowText, projText, kbText, hintText] = await Promise.all([
        webSearch || analyze || partner || !paidConnectors ? null : connectorTools(user.id).catch(() => null),
        conv.temporary ? "" : memoryPrompt(user.id).catch(() => ""),
        knowledgePrompt(content).catch(() => ""),
        projectPrompt(conv.id, content).catch(() => ""),
        kbPrompt(user.id, content, String(body.template ?? "").startsWith("kb:")).catch(() => ""),
        wantHint ? connectorHint(user.id).catch(() => "") : "",
      ]);
      // A short everyday question doesn't need long thinking: low thinking = first words come much sooner.
      const quick =
        effort === "balanced" && !research && !analyze && !code && !attachment && !docTurns.length && !body.template && content.length < 280;
      const convo: Array<{ role: string; parts: any[] }> = contents.map((c) => ({ ...c, parts: [...c.parts] }));
      try {
        const instruction =
          systemPrompt({
            modelLabel: model.label,
            language: LANGUAGE_NAMES[body.language] ?? "Azerbaijani",
            custom:
              (typeof body.instructions === "string" ? body.instructions.trim().slice(0, 2000) : "") +
              (STYLE_RULES[body.style as string] ? `\n${STYLE_RULES[body.style as string]}` : ""),
            think,
            research,
            code: code || codeAsk,
            analyze,
          }) +
          (docTurns.length ? DOC_RULES : "") +
          templatePrompt(body.template) +
          memText +
          knowText +
          (isAdminEmail(user.email) ? selfDocPrompt(content) : "") +
          projText +
          kbText +
          (toolkit ? `\n\n${toolkit.prompt}` : wantHint ? `\n\n${hintText}` : "") +
          (partner
            ? `\n\nENGINE: In this chat the user chose ${partner.provider === "anthropic" ? `Claude ${partner.label} (Anthropic)` : `${partner.label} (OpenAI)`} as Flex's engine. Don't mention the engine, Claude, Anthropic or OpenAI on your own. Only if the user directly asks which model or technology is answering, say honestly and briefly which one it is. Web search and file tools aren't available with this engine; suggest switching to Flex for live web results.`
            : "");

        // Partner model first; if it fails before writing anything, Flex quietly answers with Gemini.
        let partnerDone = false;
        if (partner) {
          try {
            const u = await streamPartner(partner, {
              system: instruction,
              turns: convo,
              signal: abort.signal,
              deep: think,
              onText: (text) => {
                full += text;
                send({ type: "delta", text });
              },
            });
            recordAiUsage({ kind: partner.kind, model: partner.id, input: u.input, output: u.output, userId: user.id });
            usedModel = partner.id;
            partnerDone = true;
          } catch (err) {
            if (abort.signal.aborted || full) throw err;
            console.warn(`[chat] ${partner.provider} cavab vermədi (${errorText(err).slice(0, 160)}), Gemini ilə davam...`);
          }
        }

        for (let round = 0; round < (partnerDone ? 0 : 8); round++) {
          let calls: Array<{ name: string; args: Record<string, unknown>; id?: string }> = [];
          let modelParts: any[] = [];
          // Try the chosen model, retry once, then fall back to backup models if Google is overloaded.
          const attempts = modelAttempts(model.id);
          for (let i = 0; i < attempts.length; i++) {
            const modelId = attempts[i];
            const before = full.length;
            let usage: unknown = null;
            calls = [];
            modelParts = [];
            // Watchdog: if Google sends nothing at all for a while, give up on this model and try the next one
            // (before, a hung request left the user staring at an empty answer).
            const watch = new AbortController();
            let stalled = false;
            const wd = setTimeout(() => {
              stalled = true;
              watch.abort();
            }, think || research ? 60_000 : 25_000);
            try {
              const stream = await ai().models.generateContentStream({
                model: modelId,
                contents: convo,
                config: {
                  abortSignal: AbortSignal.any([abort.signal, watch.signal]),
                  systemInstruction: instruction,
                  thinkingConfig: {
                    includeThoughts: true,
                    ...(research || effort === "max"
                      ? { thinkingLevel: ThinkingLevel.XHIGH }
                      : effort === "deep"
                        ? { thinkingLevel: ThinkingLevel.HIGH }
                        : effort === "fast" || quick
                          ? { thinkingLevel: ThinkingLevel.LOW }
                          : {}),
                  },
                  ...(webSearch ? { tools: [{ googleSearch: {} }] } : {}),
                  ...(analyze ? { tools: [{ codeExecution: {} }] } : {}),
                  ...(toolkit ? { tools: [{ functionDeclarations: toolkit.declarations as any }] } : {}),
                },
              });

              for await (const chunk of stream) {
                clearTimeout(wd);
                if (chunk.usageMetadata) usage = chunk.usageMetadata;
                if (abort.signal.aborted) break;
                // Thought summaries come as parts marked `thought` (chunk.text leaves them out).
                for (const p of chunk.candidates?.[0]?.content?.parts ?? []) {
                  if (p.thought && p.text && thoughts.length < 6000) {
                    if (!thinkStart) thinkStart = Date.now();
                    thoughts += p.text;
                    send({ type: "thought", text: p.text });
                  }
                }
                const text = chunk.text;
                if (text) {
                  if (thinkStart && !thinkMs) thinkMs = Date.now() - thinkStart;
                  full += text;
                  send({ type: "delta", text });
                }
                // Keep the model's raw parts (incl. thought signatures) to send back with tool results.
                for (const p of chunk.candidates?.[0]?.content?.parts ?? []) {
                  modelParts.push(p);
                  if (p.thought) continue;
                  // Code execution: show the code, its output and any chart it drew, inline in the answer.
                  let extra = "";
                  if (p.executableCode?.code) extra = `\n\n\`\`\`python\n${p.executableCode.code.trim()}\n\`\`\`\n`;
                  else if (p.codeExecutionResult) {
                    const out = (p.codeExecutionResult.output ?? "").trim();
                    if (out) extra = `\n\`\`\`output\n${out.slice(0, 6000)}\n\`\`\`\n\n`;
                  } else if (p.inlineData?.data && /^image\//.test(p.inlineData.mimeType ?? "")) {
                    const url = await saveMedia(user.id, p.inlineData.mimeType!, markAiGenerated(p.inlineData.mimeType!, p.inlineData.data!)).catch(() => "");
                    if (url) extra = `\n\n![](${url})\n\n`;
                  }
                  if (extra) {
                    full += extra;
                    send({ type: "delta", text: extra });
                  }
                  if (p.functionCall?.name) calls.push({ name: p.functionCall.name, args: (p.functionCall.args ?? {}) as Record<string, unknown>, id: p.functionCall.id });
                }
                const gq = chunk.candidates?.[0]?.groundingMetadata?.webSearchQueries;
                if (gq?.length) searchQueries = Math.max(searchQueries, gq.length);
                for (const g of chunk.candidates?.[0]?.groundingMetadata?.groundingChunks ?? []) {
                  if (g.web?.uri && !sources.has(g.web.uri)) sources.set(g.web.uri, g.web.title || g.web.uri);
                }
              }
              clearTimeout(wd);
              addTokens(tokens, usage);
              usedModel = modelId;
              break;
            } catch (e) {
              clearTimeout(wd);
              const err = stalled && !abort.signal.aborted ? new Error(`UNAVAILABLE: ${modelId} cavab vermədi (vaxt bitdi)`) : e;
              addTokens(tokens, usage);
              const last = i === attempts.length - 1;
              if (abort.signal.aborted || full.length > before || last || !isRetryable(err)) throw err;
              console.warn(`[chat] ${modelId} cavab vermədi (${errorText(err).slice(0, 120)}), növbəti cəhd...`);
              // Quota (429), a missing model (404) or a hang won't clear in a second: skip straight to the next
              // model and remember it as sick so the next messages don't wait on it again.
              const et = errorText(err);
              const sickFor = stalled ? 120_000 : /RESOURCE_EXHAUSTED|\b429\b/i.test(et) ? 60_000 : /\b404\b|NOT_FOUND|not found/i.test(et) ? 30 * 60_000 : 0;
              if (sickFor) {
                markModelSick(modelId, sickFor);
                while (attempts[i + 1] === modelId) i++;
              } else if (attempts[i + 1] === modelId) await sleep(900);
            }
          }

          if (!toolkit || !calls.length || abort.signal.aborted) break;
          if (full && !/\s$/.test(full)) {
            full += "\n\n";
            send({ type: "delta", text: "\n\n" });
          }
          convo.push({ role: "model", parts: modelParts });
          const responses: any[] = [];
          for (const c of calls.slice(0, 6)) {
            const label = toolkit.labelFor(c.name);
            toolsUsed.push(label);
            send({ type: "tool", label });
            const out = await toolkit.run(c.name, c.args);
            if (out.proposal) {
              proposals.push(out.proposal);
              send({ type: "proposal", proposal: out.proposal });
            }
            responses.push({ functionResponse: { name: c.name, ...(c.id ? { id: c.id } : {}), response: out.response } });
          }
          convo.push({ role: "user", parts: responses });
        }

        const sourceList = [...sources].slice(0, 8).map(([url, title]) => ({ url, title }));
        if (full.trim() || proposals.length) {
          const saved = await addMessage(conv.id, {
            role: "assistant",
            content: full.trim() ? full : "Dəyişiklik hazırdır.",
            meta: {
              model: partnerDone && partner ? partner.key : modelKey,
              ...(sourceList.length ? { sources: sourceList } : {}),
              ...(toolsUsed.length ? { tools: [...new Set(toolsUsed)] } : {}),
              ...(thoughts.trim() ? { thoughts: thoughts.trim().slice(0, 6000), thinkMs: thinkMs || (thinkStart ? Date.now() - thinkStart : 0) } : {}),
              ...(proposals.length ? { proposals } : {}),
              ...(prevVersions.length ? { versions: prevVersions } : {}),
            },
          });
          send({ type: "done", messageId: saved.id, sources: sourceList, versions: prevVersions.length ? prevVersions : undefined });
          if (!research && !conv.temporary) void updateMemory(user.id, conv.id, content, full);
        } else {
          send({ type: "done" });
        }
        await logUsage(user.id, "chat");
        if (!partnerDone) recordAiUsage({ kind: "chat", model: usedModel, input: tokens.input, output: tokens.output, userId: user.id });
        if (searchQueries) recordAiUsage({ kind: "search", model: "google-search", units: searchQueries, userId: user.id });
      } catch (err) {
        if (abort.signal.aborted) {
          // User pressed stop: keep what was generated so far.
          if (full.trim() || proposals.length)
            await addMessage(conv.id, { role: "assistant", content: full || "…", meta: { model: modelKey, stopped: true, ...(proposals.length ? { proposals } : {}) } });
        } else {
          recordError("chat", err);
          const e = toUserError(err);
          send({ type: "error", error: e.message, code: e.code });
        }
      } finally {
        if (runningChats.get(conv.id) === abort) runningChats.delete(conv.id);
        activeStreams--;
        if (!res.writableEnded && !res.destroyed) res.end();
      }
    })
  );

  // Stop button: abort the answer being written for this chat (the stream dropping alone never does).
  r.post(
    "/chat/stop",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const id = String(req.body?.conversationId ?? "");
      if (UUID_RE.test(id)) {
        const own = await one<{ id: string }>("select id from conversations where id = $1 and user_id = $2", [id, req.user!.id]);
        if (own) runningChats.get(id)?.abort();
      }
      res.json({ ok: true });
    })
  );

  return r;
}

const runningChats = new Map<string, AbortController>();
let activeStreams = 0;
/** Answers still being written (graceful shutdown waits for them). */
export const chatStreamsActive = () => activeStreams;
