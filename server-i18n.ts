/**
 * UI translations for languages other than az/en: translated once from the English source strings with
 * Gemini, validated (same keys, same {placeholders}), stored in `settings` as "i18n:<lang>" and served cached.
 */
import express from "express";
import type { Router } from "express";
import { ai, CHAT_MODELS, FALLBACK_MODELS, LANGUAGE_NAMES } from "./server-ai.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError } from "./server-http.ts";
import { requireAdmin, requireUser } from "./server-auth.ts";
import { LANGUAGES, SOURCE_DICT } from "./lib-i18n.ts";
import { storeError } from "./server-errors.ts";
import { I18N_SEED } from "./lib-i18n-seed.ts";

type Dict = Record<string, string>;
const memory = new Map<string, Dict>();
const inflight = new Map<string, Promise<Dict | null>>();
const SOURCE = SOURCE_DICT as unknown as Dict;
const KEYS = Object.keys(SOURCE);
const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join(",");

function validate(raw: unknown): Dict {
  const out: Dict = {};
  if (!raw || typeof raw !== "object") return out;
  for (const k of KEYS) {
    const v = (raw as Dict)[k];
    if (typeof v === "string" && v.trim() && v.length < 600 && placeholders(v) === placeholders(SOURCE[k])) out[k] = v;
  }
  return out;
}

async function translateChunk(lang: string, chunk: Dict): Promise<Dict> {
  const name = LANGUAGE_NAMES[lang] ?? lang;
  const prompt =
    `Translate the VALUES of this JSON object (UI strings of "Flex", an AI assistant app) from English into ${name} (${lang}).\n` +
    `Rules: keep every key unchanged; keep placeholders like {terms} or {n} exactly; keep the brand names Flex, Flex Pro, Flex Flash, GitHub, Google, Runway untranslated; ` +
    `natural, concise app-UI wording a native speaker would expect (as in the ChatGPT or Claude apps in that language); same punctuation style. ` +
    `Use the polite/formal "you" where the language has one, short button labels (1–3 words), and the common local terms for: chat, prompt, credits, plan, subscription, upload, download, settings, sign in, sign out. ` +
    `Do not add explanations, quotes or emojis that are not in the source. Return ONLY the JSON object.\n\n` +
    JSON.stringify(chunk);
  let lastErr = "";
  // Free-tier Gemini allows only a few requests a minute: on 429 wait and try the same chunk again.
  for (let round = 0; round < 3; round++) {
    let limited = false;
    for (const model of [CHAT_MODELS["flex-flash"].id, ...FALLBACK_MODELS]) {
      try {
        const r = await ai().models.generateContent({
          model,
          contents: prompt,
          config: { responseMimeType: "application/json", temperature: 0.2 },
        });
        const out = validate(JSON.parse(r.text ?? "{}"));
        if (Object.keys(out).length) return out;
        lastErr = `${model}: empty/invalid JSON`;
      } catch (e) {
        lastErr = `${model}: ${(e as Error).message.slice(0, 200)}`;
        if (/429|RESOURCE_EXHAUSTED|quota|rate/i.test(lastErr)) limited = true;
        console.warn(`[i18n] ${lang} via ${lastErr}`);
      }
    }
    if (!limited) break;
    await sleep(35_000 * (round + 1));
  }
  reportFail(lang, lastErr);
  return {};
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lastReport = 0;
function reportFail(lang: string, reason: string) {
  if (Date.now() - lastReport < 60 * 60_000) return;
  lastReport = Date.now();
  void storeError({ source: "server", message: `tərcümə: ${lang} — ${reason}` }).catch(() => {});
}

async function buildDict(lang: string): Promise<Dict | null> {
  const row = await one<{ value: Dict }>("select value from settings where key = $1", [`i18n:${lang}`]);
  // Hand-checked translations shipped with the app fill gaps first (no AI call needed for them).
  const stored = { ...validate(I18N_SEED[lang]), ...validate(row?.value) };
  const missing = KEYS.filter((k) => !stored[k]);
  if (!missing.length) return stored;
  const result: Dict = { ...stored };
  // Saved after EVERY chunk (owner 2026-12-22 'hər yer bütün dillərə'): frequent deploys used to restart the
  // process before a language finished, and everything translated so far was thrown away.
  for (let i = 0; i < missing.length; i += 80) {
    if (i) await sleep(3_000); // stay under per-minute limits
    const chunk = Object.fromEntries(missing.slice(i, i + 80).map((k) => [k, SOURCE[k]]));
    const got = await translateChunk(lang, chunk);
    if (!Object.keys(got).length) continue;
    Object.assign(result, got);
    await q(
      `insert into settings (key, value) values ($1, $2::jsonb)
         on conflict (key) do update set value = settings.value || excluded.value`,
      [`i18n:${lang}`, JSON.stringify(got)]
    ).catch((e) => console.warn("[i18n] save:", (e as Error).message));
  }
  return result;
}

/**
 * After each deploy new UI strings appear. Translate them for every language people already use, in the
 * background (one language at a time), so nobody sees English leftovers. Retries hourly while anything is missing.
 */
let warming = false;
let warmRuns = 0;
export async function warmTranslations(): Promise<void> {
  if (warming) return;
  warming = true;
  try {
    // Languages already used + seeded ones; the ones with most users first.
    const rows = await q<{ key: string }>("select key from settings where key like 'i18n:%'");
    const counts = await q<{ lang: string; n: string }>(
      "select lang, count(*)::text as n from users where lang is not null group by lang"
    ).catch(() => [] as Array<{ lang: string; n: string }>);
    const weight = new Map(counts.map((c) => [c.lang, Number(c.n)]));
    const langs = [...new Set([...rows.map((r) => r.key.slice(5)), ...Object.keys(I18N_SEED)])].sort(
      (a, b) => (weight.get(b) ?? 0) - (weight.get(a) ?? 0)
    );
    let missingAny = false;
    for (const lang of langs) {
      if (!LANGUAGES.some((l) => l.code === lang) || lang === "az" || lang === "en") continue;
      if (memory.get(lang) && Object.keys(memory.get(lang)!).length === KEYS.length) continue;
      const dict = await buildDict(lang);
      if (dict && Object.keys(dict).length === KEYS.length) memory.set(lang, dict);
      else missingAny = true;
    }
    // Every 15 min for the first day after a deploy, then hourly, until every language is complete.
    if (missingAny) setTimeout(() => void warmTranslations(), (++warmRuns < 96 ? 15 : 60) * 60_000);
  } catch (e) {
    console.warn("[i18n] warm:", (e as Error).message);
  } finally {
    warming = false;
  }
}

export function i18nRouter(): Router {
  const r = express.Router();
  // Admin: throw away a language's cached translation so it is translated again (with the current rules).
  r.post(
    "/admin/reset",
    requireUser,
    requireAdmin,
    ah(async (req, res) => {
      const lang = String(req.body?.lang ?? "");
      if (!LANGUAGES.some((l) => l.code === lang) || lang === "az" || lang === "en") throw new HttpError(400, "Dil tapılmadı.");
      await q("delete from settings where key = $1", [`i18n:${lang}`]);
      memory.delete(lang);
      res.json({ ok: true });
    })
  );
  // Admin: how complete each language is (Admin → Tərcümələr).
  r.get(
    "/admin/status",
    requireUser,
    requireAdmin,
    ah(async (_req, res) => {
      const rows = await q<{ key: string; value: Dict }>("select key, value from settings where key like 'i18n:%'");
      const byLang = new Map(rows.map((r) => [r.key.slice(5), r.value]));
      const langs = LANGUAGES.map((l) => l.code).filter((c) => c !== "az" && c !== "en");
      const items = langs
        .map((lang) => ({ lang, have: Object.keys({ ...validate(I18N_SEED[lang]), ...validate(byLang.get(lang)) }).length }))
        .filter((x) => x.have > 0 || byLang.has(x.lang));
      res.json({ total: KEYS.length, items, warming });
    })
  );
  // Admin: finish every used language now (instead of waiting for the next background run).
  r.post(
    "/admin/warm",
    requireUser,
    requireAdmin,
    ah(async (_req, res) => {
      void warmTranslations();
      res.json({ ok: true, warming: true });
    })
  );
  r.get(
    "/:lang",
    ah(async (req, res) => {
      const lang = String(req.params.lang);
      if (!LANGUAGES.some((l) => l.code === lang) || lang === "az" || lang === "en") throw new HttpError(404, "Dil tapılmadı.");
      let dict = memory.get(lang);
      if (!dict) {
        // Answer at once with what is stored (+ shipped seed); translate the rest in the background —
        // the client asks again a few times while `complete` is false.
        const row = await one<{ value: Dict }>("select value from settings where key = $1", [`i18n:${lang}`]);
        dict = { ...validate(I18N_SEED[lang]), ...validate(row?.value) };
        if (Object.keys(dict).length === KEYS.length) memory.set(lang, dict);
        else if (!inflight.has(lang))
          inflight.set(
            lang,
            buildDict(lang)
              .then((d) => {
                if (d && Object.keys(d).length === KEYS.length) memory.set(lang, d);
                return d;
              })
              .finally(() => inflight.delete(lang))
          );
      }
      const complete = Object.keys(dict).length === KEYS.length;
      res.setHeader("Cache-Control", complete ? "public, max-age=3600" : "no-store");
      res.json({ lang, complete, dict });
    })
  );
  return r;
}
