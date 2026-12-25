/**
 * Partner chat models (Anthropic Claude, OpenAI GPT) next to Gemini.
 *
 * Off by default. A model is offered only when BOTH are true:
 *   1. its API key is set in Railway → Variables (ANTHROPIC_API_KEY / OPENAI_API_KEY), and
 *   2. the admin switched it on in Admin → Engines.
 * Plain REST + streaming (no SDK). Keys are never logged or returned.
 * These models answer text + images + PDFs; web search, Python and connector tools stay on Gemini.
 */
import { getSettings } from "./server-settings.ts";
import type { UsageKind } from "./server-costs.ts";

export type Provider = "anthropic" | "openai";

export interface PartnerModel {
  key: string; // what the client sends as `model`
  provider: Provider;
  id: string; // provider model id
  label: string;
  desc: { az: string; en: string };
  kind: UsageKind; // cost bucket
  engine: "chatClaude" | "chatOpenAI";
  proOnly?: boolean; // only the Pro plan (most expensive engines)
}

const env = (k: string, d: string) => process.env[k]?.trim() || d;
/** "claude-opus-5-5" → "Opus 5.5" (owner: names without the "Claude" prefix, like Claude's own picker) (label follows the real model id, also when it's overridden in Railway). */
const claudeLabel = (id: string, fallback: string) => {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-|$)/.exec(id);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? "." + m[3] : ""}` : fallback;
};

export const PARTNER_MODELS: PartnerModel[] = [
  {
    key: "claude-fable",
    provider: "anthropic",
    id: env("FLEX_MODEL_CLAUDE_FABLE", "claude-fable-5-2"),
    label: claudeLabel(env("FLEX_MODEL_CLAUDE_FABLE", "claude-fable-5-2"), "Fable"),
    desc: { az: "Ən çətin tapşırıqlarınız üçün · Pro", en: "For your hardest tasks · Pro" },
    kind: "chat_claude_fable",
    engine: "chatClaude",
    proOnly: true,
  },
  {
    key: "claude-opus",
    provider: "anthropic",
    id: env("FLEX_MODEL_CLAUDE_OPUS", "claude-opus-5-5"),
    label: claudeLabel(env("FLEX_MODEL_CLAUDE_OPUS", "claude-opus-5-5"), "Opus"),
    desc: { az: "Mürəkkəb işlər və gündəlik tapşırıqlar üçün", en: "For complex work and everyday tasks" },
    kind: "chat_claude_opus",
    engine: "chatClaude",
  },
  {
    key: "claude-sonnet",
    provider: "anthropic",
    id: env("FLEX_MODEL_CLAUDE", "claude-sonnet-5-5"),
    label: claudeLabel(env("FLEX_MODEL_CLAUDE", "claude-sonnet-5-5"), "Sonnet"),
    desc: { az: "Sadə tapşırıqlar üçün ən səmərəli", en: "Most efficient for simpler tasks" },
    kind: "chat_claude",
    engine: "chatClaude",
  },
  {
    key: "claude-haiku",
    provider: "anthropic",
    id: env("FLEX_MODEL_CLAUDE_HAIKU", "claude-haiku-5-5"),
    label: claudeLabel(env("FLEX_MODEL_CLAUDE_HAIKU", "claude-haiku-5-5"), "Haiku"),
    desc: { az: "Sürətli cavablar üçün ən sürətli", en: "Fastest for quick answers" },
    kind: "chat_claude_haiku",
    engine: "chatClaude",
  },
  {
    key: "gpt",
    provider: "openai",
    id: env("FLEX_MODEL_OPENAI", "gpt-6.3-astra"),
    label: gptLabel(env("FLEX_MODEL_OPENAI", "gpt-6.3-astra")),
    desc: { az: "OpenAI-nin ən güclü modeli — kod, sayt dizaynı, mürəkkəb işlər", en: "OpenAI's flagship — code, site design, hard work" },
    kind: "chat_openai",
    engine: "chatOpenAI",
    // $8 / $40 per 1M tokens — same price class as Fable, so the same plans (Pro / Max / Ultra)
    proOnly: true,
  },
];

/** 'gpt-6.3-astra' → 'GPT-6.3 Astra' (any later id set in FLEX_MODEL_OPENAI gets a readable name too). */
function gptLabel(id: string): string {
  const m = id.match(/^gpt-([\d.]+)(?:-(.+))?$/i);
  if (!m) return "GPT";
  return `GPT-${m[1]}${m[2] ? " " + m[2].replace(/-\d{6,}$/, "").replace(/\b\w/g, (c) => c.toUpperCase()) : ""}`;
}

const keyFor = (p: Provider) => (p === "anthropic" ? process.env.ANTHROPIC_API_KEY : process.env.OPENAI_API_KEY)?.trim() || "";

export const providerConfigured = (p: Provider) => Boolean(keyFor(p));

/** Enabled partner model for a client `model` value, or null. */
export function partnerModel(key: unknown): PartnerModel | null {
  const m = PARTNER_MODELS.find((x) => x.key === key);
  if (!m || !providerConfigured(m.provider)) return null;
  return getSettings().engines[m.engine] ? m : null;
}

/** Models to show in the picker (public config). */
export function enabledPartnerModels() {
  return PARTNER_MODELS.filter((m) => partnerModel(m.key)).map((m) => ({ key: m.key, label: m.label, provider: m.provider, desc: m.desc, proOnly: Boolean(m.proOnly) }));
}

// ---------------------------------------------------------------------------
// Streaming
// ---------------------------------------------------------------------------

type Part = { text?: string; inlineData?: { data: string; mimeType: string } };
type Turn = { role: string; parts: Part[] };

export interface StreamResult {
  input: number;
  output: number;
}

/** Reads a server-sent-events body and yields each `data:` payload. */
async function* sse(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, "");
      buf = buf.slice(i + 1);
      if (line.startsWith("data:")) yield line.slice(5).trim();
    }
  }
}

async function failure(res: Response, provider: string): Promise<Error> {
  let msg = "";
  try {
    const j = (await res.json()) as { error?: { message?: string } };
    msg = j.error?.message ?? "";
  } catch {
    /* not json */
  }
  return new Error(`${provider} ${res.status}${msg ? `: ${msg.slice(0, 200)}` : ""}`);
}

const fileNote = (mime: string) => `[Fayl (${mime}) bu modeldə oxuna bilmir]`;

function anthropicMessages(turns: Turn[]) {
  const out: Array<{ role: "user" | "assistant"; content: any[] }> = [];
  for (const t of turns) {
    const role = t.role === "model" || t.role === "assistant" ? "assistant" : "user";
    const content: any[] = [];
    for (const p of t.parts) {
      if (p.inlineData) {
        const { mimeType, data } = p.inlineData;
        if (role === "user" && /^image\/(png|jpe?g|gif|webp)$/.test(mimeType))
          content.push({ type: "image", source: { type: "base64", media_type: mimeType === "image/jpg" ? "image/jpeg" : mimeType, data } });
        else if (role === "user" && mimeType === "application/pdf") content.push({ type: "document", source: { type: "base64", media_type: mimeType, data } });
        else content.push({ type: "text", text: fileNote(mimeType) });
      } else if (p.text?.trim()) content.push({ type: "text", text: p.text });
    }
    if (!content.length) continue;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...content);
    else out.push({ role, content });
  }
  while (out.length && out[0].role !== "user") out.shift();
  return out;
}

function openaiMessages(system: string, turns: Turn[]) {
  const out: any[] = [{ role: "system", content: system }];
  for (const t of turns) {
    const role = t.role === "model" || t.role === "assistant" ? "assistant" : "user";
    if (role === "assistant") {
      const text = t.parts.map((p) => p.text ?? "").join("\n").trim();
      if (text) out.push({ role, content: text });
      continue;
    }
    const content: any[] = [];
    for (const p of t.parts) {
      if (p.inlineData) {
        const { mimeType, data } = p.inlineData;
        if (/^image\//.test(mimeType)) content.push({ type: "image_url", image_url: { url: `data:${mimeType};base64,${data}` } });
        else if (mimeType === "application/pdf") content.push({ type: "file", file: { filename: "file.pdf", file_data: `data:${mimeType};base64,${data}` } });
        else content.push({ type: "text", text: fileNote(mimeType) });
      } else if (p.text?.trim()) content.push({ type: "text", text: p.text });
    }
    if (content.length) out.push({ role, content });
  }
  return out;
}

/**
 * Streams one answer from a partner model. Calls onText for every chunk.
 * Throws on HTTP / stream errors (the caller falls back to Gemini if nothing was written yet).
 */
export async function streamPartner(
  m: PartnerModel,
  opts: { system: string; turns: Turn[]; signal: AbortSignal; deep: boolean; onText: (t: string) => void }
): Promise<StreamResult> {
  const key = keyFor(m.provider);
  if (!key) throw new Error(`${m.provider} key missing`);
  const usage = { input: 0, output: 0 };

  if (m.provider === "anthropic") {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: opts.signal,
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: m.id, max_tokens: opts.deep ? 32000 : 16000, system: opts.system, messages: anthropicMessages(opts.turns), stream: true }),
    });
    if (!res.ok || !res.body) throw await failure(res, "Anthropic");
    for await (const data of sse(res.body)) {
      let ev: any;
      try {
        ev = JSON.parse(data);
      } catch {
        continue;
      }
      if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta" && ev.delta.text) opts.onText(ev.delta.text);
      else if (ev.type === "message_start") usage.input = Number(ev.message?.usage?.input_tokens ?? 0);
      else if (ev.type === "message_delta") usage.output = Number(ev.usage?.output_tokens ?? usage.output);
      else if (ev.type === "error") throw new Error(`Anthropic: ${ev.error?.message ?? "stream error"}`);
    }
    return usage;
  }

  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    signal: opts.signal,
    headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ model: m.id, messages: openaiMessages(opts.system, opts.turns), stream: true, stream_options: { include_usage: true } }),
  });
  if (!res.ok || !res.body) throw await failure(res, "OpenAI");
  for await (const data of sse(res.body)) {
    if (data === "[DONE]") break;
    let ev: any;
    try {
      ev = JSON.parse(data);
    } catch {
      continue;
    }
    if (ev.error) throw new Error(`OpenAI: ${ev.error.message ?? "stream error"}`);
    const t = ev.choices?.[0]?.delta?.content;
    if (t) opts.onText(t);
    if (ev.usage) {
      usage.input = Number(ev.usage.prompt_tokens ?? 0);
      usage.output = Number(ev.usage.completion_tokens ?? 0);
    }
  }
  return usage;
}
