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
  for (const model of [CHAT_MODELS["flex-flash"].id, ...FALLBACK_MODELS]) {
    try {
      const r = await ai().models.generateContent({
        model,
        contents: prompt,
        config: { responseMimeType: "application/json", temperature: 0.2 },
      });
      return validate(JSON.parse(r.text ?? "{}"));
    } catch (e) {
      console.warn(`[i18n] ${lang} via ${model}: ${(e as Error).message.slice(0, 120)}`);
    }
  }
  return {};
}

async function buildDict(lang: string): Promise<Dict | null> {
  const row = await one<{ value: Dict }>("select value from settings where key = $1", [`i18n:${lang}`]);
  const stored = validate(row?.value);
  const missing = KEYS.filter((k) => !stored[k]);
  if (!missing.length) return stored;
  const result: Dict = { ...stored };
  for (let i = 0; i < missing.length; i += 60) {
    const chunk = Object.fromEntries(missing.slice(i, i + 60).map((k) => [k, SOURCE[k]]));
    Object.assign(result, await translateChunk(lang, chunk));
  }
  if (Object.keys(result).length > Object.keys(stored).length) {
    await q(`insert into settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value`, [
      `i18n:${lang}`,
      JSON.stringify(result),
    ]);
  }
  return result;
}

/**
 * After each deploy new UI strings appear. Translate them for every language people already use, in the
 * background (one language at a time), so nobody sees English leftovers. Retries hourly while anything is missing.
 */
let warming = false;
export async function warmTranslations(): Promise<void> {
  if (warming) return;
  warming = true;
  try {
    const rows = await q<{ key: string }>("select key from settings where key like 'i18n:%'");
    let missingAny = false;
    for (const { key } of rows) {
      const lang = key.slice(5);
      if (!LANGUAGES.some((l) => l.code === lang) || lang === "az" || lang === "en") continue;
      if (memory.get(lang) && Object.keys(memory.get(lang)!).length === KEYS.length) continue;
      const dict = await buildDict(lang);
      if (dict && Object.keys(dict).length === KEYS.length) memory.set(lang, dict);
      else missingAny = true;
    }
    if (missingAny) setTimeout(() => void warmTranslations(), 60 * 60_000);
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
  r.get(
    "/:lang",
    ah(async (req, res) => {
      const lang = String(req.params.lang);
      if (!LANGUAGES.some((l) => l.code === lang) || lang === "az" || lang === "en") throw new HttpError(404, "Dil tapılmadı.");
      let dict = memory.get(lang);
      if (!dict) {
        if (!inflight.has(lang)) inflight.set(lang, buildDict(lang).finally(() => inflight.delete(lang)));
        dict = (await inflight.get(lang)) ?? {};
        if (Object.keys(dict).length === KEYS.length) memory.set(lang, dict);
      }
      const complete = Object.keys(dict).length === KEYS.length;
      res.setHeader("Cache-Control", complete ? "public, max-age=3600" : "no-store");
      res.json({ lang, complete, dict });
    })
  );
  return r;
}
