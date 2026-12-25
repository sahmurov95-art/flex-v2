/**
 * Costs ("Xərclər") for the admin panel: what Flex spends, in one place.
 *
 *  - Every paid AI call is logged to `ai_usage` (tokens / images / video seconds / voice minutes — never content).
 *  - Unit prices are editable in the admin panel (defaults are rough estimates; copy real ones from each provider).
 *  - Fixed subscriptions (Railway, domain, …) are a manual list with next payment dates.
 *  - Live balances where the provider has an API (Runway credits).
 */
import { config } from "./server-config.ts";
import { one, q } from "./server-db.ts";
import { revenueThisMonth } from "./server-billing.ts";
import { CHAT_MODELS } from "./server-ai.ts";

export type UsageKind = "chat" | "api" | "image" | "image_studio" | "image_openai" | "video_veo" | "video_fal" | "video_runway" | "voice" | "api_voice" | "api_tts" | "chat_claude" | "chat_claude_opus" | "chat_claude_fable" | "chat_claude_haiku" | "chat_openai" | "music" | "game_opus" | "game_sonnet" | "game_gemini" | "search";

export function recordAiUsage(e: {
  kind: UsageKind;
  model?: string;
  input?: number; // tokens
  output?: number; // tokens (incl. thinking)
  units?: number; // images / video seconds / voice minutes
  userId?: string | null;
}): void {
  q(
    "insert into ai_usage (kind, model, input_tokens, output_tokens, units, user_id) values ($1, $2, $3, $4, $5, $6)",
    [e.kind, e.model ?? "", Math.round(e.input ?? 0), Math.round(e.output ?? 0), e.units ?? 0, e.userId ?? null]
  ).catch((err) => console.warn("[costs] usage log failed:", (err as Error).message));
}

/** Sum of Gemini usageMetadata objects (one per generate call). */
export function addTokens(acc: { input: number; output: number }, meta: any) {
  if (!meta) return;
  acc.input += Number(meta.promptTokenCount ?? 0);
  acc.output += Number(meta.candidatesTokenCount ?? 0) + Number(meta.thoughtsTokenCount ?? 0);
}

// ---------------------------------------------------------------------------
// Settings: prices + subscriptions (stored in `settings` under key "costs")
// ---------------------------------------------------------------------------

export interface Prices {
  textInputPerM: number; // $ per 1M input tokens (chat + api)
  textOutputPerM: number; // $ per 1M output tokens
  textProInPerM: number; // Flex Pro (Gemini Pro), $ per 1M input tokens — pricier than Flash
  textProOutPerM: number;
  image: number; // $ per image (Gemini)
  imageStudio: number; // $ per image (fal.ai)
  imageOpenAI: number; // $ per image (OpenAI GPT Image, medium quality)
  videoVeoPerSec: number;
  musicPerSong: number;
  searchPerQuery: number;
  videoFalPerSec: number;
  videoRunwayPerSec: number;
  voicePerMin: number;
  ttsPerMin: number; // Gemini TTS, $ per minute of generated audio
  claudeInPerM: number; // Claude Sonnet, $ per 1M input tokens
  claudeOutPerM: number;
  claudeOpusInPerM: number;
  claudeOpusOutPerM: number;
  claudeFableInPerM: number;
  claudeFableOutPerM: number;
  claudeHaikuInPerM: number;
  claudeHaikuOutPerM: number;
  openaiInPerM: number; // GPT, $ per 1M input tokens
  openaiOutPerM: number;
}

export interface Subscription {
  id: string;
  name: string;
  amount: number; // USD
  period: "month" | "year" | "usage" | "free";
  nextDate: string; // YYYY-MM-DD or ""
  url: string;
  note: string;
  /** auto = provider charges the card itself; manual = someone must pay; none = nothing set up yet */
  method: "auto" | "manual" | "none";
  /** Label only, e.g. "Visa •••• 4242" — never a full card number. */
  card: string;
  history: Array<{ date: string; amount: number }>;
}

export interface CostSettings {
  prices: Prices;
  subscriptions: Subscription[];
  /** Bumped when new default services are added, so existing installs get them once (deleted ones stay deleted). */
  defaultsVersion?: number;
}
const DEFAULTS_VERSION = 6;

const DEFAULT_PRICES: Prices = {
  textInputPerM: 0.5,
  textOutputPerM: 3,
  textProInPerM: 2,
  textProOutPerM: 12,
  image: 0.04,
  imageStudio: 0.03,
  imageOpenAI: 0.05,
  videoVeoPerSec: 0.4,
  videoFalPerSec: 0.08, // Meta Muse Video 2 on fal (2026-12-22; Seedance 2.5 was 0.47)
  videoRunwayPerSec: 0.12,
  musicPerSong: 0.15, // MiniMax Music 2.6 on fal (2026-12-25)
  searchPerQuery: 0.014, // Gemini Google Search grounding: $14 / 1000 queries after 5000 free a month (counted from the first, to stay safe)
  voicePerMin: 0.05,
  ttsPerMin: 0.02,
  claudeInPerM: 2,
  claudeOutPerM: 10,
  claudeOpusInPerM: 4,
  claudeOpusOutPerM: 20,
  claudeFableInPerM: 8,
  claudeFableOutPerM: 40,
  claudeHaikuInPerM: 0.1,
  claudeHaikuOutPerM: 0.5,
  openaiInPerM: 8, // GPT-6.3 Astra (OpenAI flagship, Dec 2026)
  openaiOutPerM: 40,
};

const DEFAULT_SUBS: Subscription[] = [
  { id: "railway", name: "Railway (server + baza)", amount: 5, period: "month", nextDate: "2026-12-31", url: "https://railway.com/account/billing", note: "Sınaq ~31 dekabrda bitir — Hobby plana keçin, yoxsa Flex dayanır", method: "none", card: "", history: [] },
  { id: "gemini", name: "Google Gemini API", amount: 0, period: "usage", nextDate: "", url: "https://console.cloud.google.com/billing", note: "Söhbət, şəkil, video, səs — kart qoşulmalıdır (2FA lazımdır). Hər ay kartdan avtomatik çəkilir", method: "none", card: "", history: [] },
  { id: "creem", name: "Creem (satış, gəlir)", amount: 0, period: "usage", nextDate: "", url: "https://www.creem.io/dashboard/balance", note: "Ödəniş tələb etmir: hər satışdan 3.9% + $0.40 tutulur, qalanı banka köçürülür", method: "auto", card: "", history: [] },
  { id: "email", name: "E-poçt support@flexmind.app", amount: 0, period: "free", nextDate: "", url: "https://dash.cloudflare.com/", note: "Domen alınanda pulsuz yönləndirmə (Gmail-ə)", method: "none", card: "", history: [] },
  { id: "apple", name: "Apple Developer (iPhone/iPad tətbiqi)", amount: 99, period: "year", nextDate: "", url: "https://developer.apple.com/programs/enroll/", note: "Gələcək: App Store-da Flex tətbiqi, telefon ekranını paylaşmaq üçün", method: "none", card: "", history: [] },
  { id: "googleplay", name: "Google Play Console (Android tətbiqi)", amount: 25, period: "usage", nextDate: "", url: "https://play.google.com/console/signup", note: "Gələcək: bir dəfəlik $25 qeydiyyat haqqı", method: "none", card: "", history: [] },
  { id: "bank", name: "Bank hesabı (FS, USD)", amount: 0, period: "month", nextDate: "", url: "", note: "Creem köçürmələri üçün. Aylıq xidmət haqqını yazın", method: "none", card: "", history: [] },
  { id: "runway", name: "Runway (video)", amount: 0, period: "usage", nextDate: "", url: "https://dev.runwayml.com/", note: "Kredit alınır", method: "none", card: "", history: [] },
  { id: "fal", name: "fal.ai (studio şəkil, video)", amount: 0, period: "usage", nextDate: "", url: "https://fal.ai/dashboard/billing", note: "", method: "none", card: "", history: [] },
  { id: "domain", name: "Domen flexmind.app", amount: 15, period: "year", nextDate: "", url: "https://dash.cloudflare.com/", note: "Hələ alınmayıb", method: "none", card: "", history: [] },
  { id: "anthropic", name: "Anthropic (Claude modelləri)", amount: 0, period: "usage", nextDate: "", url: "https://platform.claude.com/settings/billing", note: "İstəyə bağlı: ANTHROPIC_API_KEY + Admin → Mühərriklər. Kredit əvvəlcədən alınır", method: "none", card: "", history: [] },
  { id: "openai", name: "OpenAI (GPT)", amount: 0, period: "usage", nextDate: "", url: "https://platform.openai.com/settings/organization/billing", note: "İstəyə bağlı: OPENAI_API_KEY + Admin → Mühərriklər. Kredit əvvəlcədən alınır", method: "none", card: "", history: [] },
  { id: "resend", name: "Resend (e-poçt göndərmə)", amount: 0, period: "free", nextDate: "", url: "https://resend.com/settings/billing", note: "3000 məktub/ay pulsuz. RESEND_API_KEY Railway-də", method: "none", card: "", history: [] },
  { id: "github", name: "GitHub", amount: 0, period: "free", nextDate: "", url: "https://github.com/settings/billing", note: "", method: "none", card: "", history: [] },
  { id: "supabase", name: "Supabase (viviinn)", amount: 0, period: "free", nextDate: "", url: "https://supabase.com/dashboard/org/_/billing", note: "Planınızı yazın", method: "none", card: "", history: [] },
  { id: "cloudflare", name: "Cloudflare (viviinn)", amount: 0, period: "free", nextDate: "", url: "https://dash.cloudflare.com/", note: "", method: "none", card: "", history: [] },
];

/** Card label only ("Visa •••• 4242"). Anything that looks like a full card number is refused. */
function cardLabel(v: unknown): string {
  const s = String(v ?? "").trim().slice(0, 30);
  if (/\d[\d\s-]{7,}\d/.test(s)) return ""; // 8+ digits in a row → not a label, don't store it
  return s;
}

const withDefaults = (s: Partial<Subscription>): Subscription =>
  ({ method: "none", card: "", history: [], ...s }) as Subscription;

export async function getCostSettings(): Promise<CostSettings> {
  const row = await one<{ value: Partial<CostSettings> }>("select value from settings where key = 'costs'");
  let subscriptions = (row?.value?.subscriptions ?? DEFAULT_SUBS).map(withDefaults);
  if (row?.value?.subscriptions && (row.value.defaultsVersion ?? 1) < DEFAULTS_VERSION) {
    const have = new Set(subscriptions.map((s) => s.id));
    subscriptions = [...subscriptions, ...DEFAULT_SUBS.filter((d) => !have.has(d.id))];
    // Old Gemini link only showed usage; point "Ödə" at the billing page.
    subscriptions = subscriptions.map((s) => (s.id === "gemini" && s.url === "https://aistudio.google.com/usage" ? { ...s, url: "https://console.cloud.google.com/billing" } : s));
  }
  // Paddle and crypto (NOWPayments) were removed on 2026-12-10.
  subscriptions = subscriptions.filter((s) => s.id !== "paddle" && s.id !== "nowpayments");
  return {
    prices: (() => {
      const pr = { ...DEFAULT_PRICES, ...(row?.value?.prices ?? {}) };
      // 2026-12-22: fal video = Muse Video 2 ($0.08/s) — the Seedance 2.5 estimate (0.47) is stale.
      if (pr.videoFalPerSec === 0.47) pr.videoFalPerSec = DEFAULT_PRICES.videoFalPerSec;
      if (pr.imageStudio === 0.05) pr.imageStudio = DEFAULT_PRICES.imageStudio;
      // 2026-12-25: GPT = GPT-6.3 Astra ($8 / $40) — the old GPT-5.5 estimate (5 / 30) is stale.
      if (pr.openaiInPerM === 5 && pr.openaiOutPerM === 30) (pr.openaiInPerM = 8), (pr.openaiOutPerM = 40);
      return pr;
    })(),
    subscriptions,
    defaultsVersion: DEFAULTS_VERSION,
  };
}

/** "Ödənildi": log the payment and move the next due date one period ahead. */
export async function markPaid(id: string): Promise<void> {
  const cs = await getCostSettings();
  const s = cs.subscriptions.find((x) => x.id === id);
  if (!s) throw new Error("Tapılmadı.");
  const today = new Date().toISOString().slice(0, 10);
  s.history = [...s.history, { date: today, amount: s.amount }].slice(-24);
  if (s.nextDate && (s.period === "month" || s.period === "year")) {
    const d = new Date(s.nextDate + "T00:00:00Z");
    do {
      if (s.period === "month") d.setUTCMonth(d.getUTCMonth() + 1);
      else d.setUTCFullYear(d.getUTCFullYear() + 1);
    } while (d.toISOString().slice(0, 10) <= today);
    s.nextDate = d.toISOString().slice(0, 10);
  }
  await saveCostSettings(cs);
}

/** Payments due within 7 days or overdue — shown as a banner to admins. */
export async function paymentAlerts() {
  const cs = await getCostSettings();
  const today = Date.parse(new Date().toISOString().slice(0, 10) + "T00:00:00Z");
  const alerts = cs.subscriptions
    .filter((s) => s.nextDate && s.period !== "free" && s.period !== "usage")
    .map((s) => ({ id: s.id, name: s.name, amount: s.amount, url: s.url, method: s.method, nextDate: s.nextDate, days: Math.round((Date.parse(s.nextDate + "T00:00:00Z") - today) / 86_400_000) }))
    .filter((a) => a.days <= 7)
    .sort((a, b) => a.days - b.days);
  const missing = cs.subscriptions.filter((s) => s.period !== "free" && s.method === "none").map((s) => s.name);
  return { alerts, missing };
}

const num = (v: unknown, max = 100_000) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= max ? Math.round(n * 10_000) / 10_000 : 0;
};
const txt = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);

export async function saveCostSettings(input: Partial<CostSettings>): Promise<CostSettings> {
  const current = await getCostSettings();
  const prices = { ...current.prices };
  for (const k of Object.keys(DEFAULT_PRICES) as (keyof Prices)[]) {
    if (input.prices && k in input.prices) prices[k] = num((input.prices as any)[k], 1000);
  }
  const subscriptions: Subscription[] = Array.isArray(input.subscriptions)
    ? input.subscriptions.slice(0, 40).map((s, i) => ({
        id: txt(s.id, 40) || `s${Date.now()}${i}`,
        name: txt(s.name, 80) || "—",
        amount: num(s.amount),
        period: (["month", "year", "usage", "free"].includes(s.period) ? s.period : "month") as Subscription["period"],
        nextDate: /^\d{4}-\d{2}-\d{2}$/.test(String(s.nextDate)) ? String(s.nextDate) : "",
        url: /^https:\/\/[^\s]+$/.test(String(s.url)) ? txt(s.url, 300) : "",
        note: txt(s.note, 160),
        method: (["auto", "manual", "none"].includes(s.method) ? s.method : "none") as Subscription["method"],
        card: cardLabel(s.card),
        history: Array.isArray(s.history)
          ? s.history.slice(-24).map((h) => ({ date: /^\d{4}-\d{2}-\d{2}$/.test(String(h?.date)) ? String(h.date) : "", amount: num(h?.amount) })).filter((h) => h.date)
          : current.subscriptions.find((c) => c.id === s.id)?.history ?? [],
      }))
    : current.subscriptions;
  const value: CostSettings = { prices, subscriptions, defaultsVersion: DEFAULTS_VERSION };
  await q(
    `insert into settings (key, value) values ('costs', $1) on conflict (key) do update set value = excluded.value`,
    [JSON.stringify(value)]
  );
  return value;
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const LABELS: Record<UsageKind, string> = {
  chat: "Söhbət (Gemini)",
  api: "viviinn API (Gemini)",
  image: "Şəkil (Gemini)",
  image_studio: "Studio şəkil (fal.ai)",
  image_openai: "Şəkil (OpenAI GPT Image)",
  video_veo: "Video (Gemini Veo)",
  video_fal: "Video (fal.ai)",
  video_runway: "Video (Runway)",
  voice: "Səsli söhbət (Gemini Live)",
  api_voice: "viviinn səsli Vi (Gemini Live)",
  api_tts: "viviinn mətndən səsə (Gemini TTS)",
  chat_claude: "Söhbət (Claude Sonnet)",
  chat_claude_opus: "Söhbət (Claude Opus)",
  chat_claude_fable: "Söhbət (Claude Fable)",
  chat_claude_haiku: "Söhbət (Claude Haiku)",
  chat_openai: "Söhbət (OpenAI GPT)",
  music: "Mahnı (fal.ai)",
  game_opus: "Oyun yaratma (Claude Opus)",
  game_sonnet: "Oyun dəyişikliyi (Claude Sonnet)",
  game_gemini: "Oyun (Flex Pro / Gemini)",
  search: "Veb axtarışı (Google)",
};

const UNIT: Record<UsageKind, string> = {
  chat: "tokens",
  api: "tokens",
  image: "şəkil",
  image_studio: "şəkil",
  image_openai: "şəkil",
  video_veo: "san",
  video_fal: "san",
  video_runway: "san",
  voice: "dəq",
  api_voice: "dəq",
  api_tts: "dəq",
  chat_claude: "tokens",
  chat_claude_opus: "tokens",
  chat_claude_fable: "tokens",
  chat_claude_haiku: "tokens",
  chat_openai: "tokens",
  music: "mahnı",
  game_opus: "tokens",
  game_sonnet: "tokens",
  game_gemini: "tokens",
  search: "sorğu",
};

function costOf(kind: UsageKind, r: { input: number; output: number; units: number }, p: Prices): number {
  switch (kind) {
    case "chat":
    case "api":
      return (r.input / 1e6) * p.textInputPerM + (r.output / 1e6) * p.textOutputPerM;
    case "image":
      return r.units * p.image;
    case "image_studio":
      return r.units * p.imageStudio;
    case "image_openai":
      return r.units * p.imageOpenAI;
    case "video_veo":
      return r.units * p.videoVeoPerSec;
    case "video_fal":
      return r.units * p.videoFalPerSec;
    case "video_runway":
      return r.units * p.videoRunwayPerSec;
    case "music":
      return r.units * (p.musicPerSong ?? 0.15);
    case "game_opus":
      return (r.input / 1e6) * p.claudeOpusInPerM + (r.output / 1e6) * p.claudeOpusOutPerM;
    case "game_sonnet":
      return (r.input / 1e6) * p.claudeInPerM + (r.output / 1e6) * p.claudeOutPerM;
    case "search":
      return r.units * (p.searchPerQuery ?? 0.014);
    case "game_gemini":
      return (r.input / 1e6) * (p.textProInPerM ?? 2) + (r.output / 1e6) * (p.textProOutPerM ?? 12);
    case "voice":
    case "api_voice":
      return r.units * p.voicePerMin;
    case "api_tts":
      return r.units * p.ttsPerMin;
    case "chat_claude":
      return (r.input / 1e6) * p.claudeInPerM + (r.output / 1e6) * p.claudeOutPerM;
    case "chat_claude_opus":
      return (r.input / 1e6) * p.claudeOpusInPerM + (r.output / 1e6) * p.claudeOpusOutPerM;
    case "chat_claude_fable":
      return (r.input / 1e6) * (p.claudeFableInPerM ?? 8) + (r.output / 1e6) * (p.claudeFableOutPerM ?? 40);
    case "chat_claude_haiku":
      return (r.input / 1e6) * (p.claudeHaikuInPerM ?? 0.1) + (r.output / 1e6) * (p.claudeHaikuOutPerM ?? 0.5);
    case "chat_openai":
      return (r.input / 1e6) * p.openaiInPerM + (r.output / 1e6) * p.openaiOutPerM;
  }
}

// ---------------------------------------------------------------------------
// Per-user monthly AI cost (chat + voice) — the base of the plan budget guard (Plan.usageCapUsd in server-billing).
// Images/videos are left out: they are paid with credits, which are budgeted on their own.
// ---------------------------------------------------------------------------
const BUDGET_KINDS: UsageKind[] = ["chat", "chat_claude", "chat_claude_opus", "chat_claude_fable", "chat_claude_haiku", "chat_openai", "voice", "search"];
const userCostCache = new Map<string, { at: number; usd: number }>();

export async function userMonthCostUsd(userId: string): Promise<number> {
  const hit = userCostCache.get(userId);
  if (hit && Date.now() - hit.at < 30_000) return hit.usd;
  const p = (await getCostSettings()).prices;
  const rows = await q<{ kind: UsageKind; model: string; input: string; output: string; units: string }>(
    `select kind, model, coalesce(sum(input_tokens), 0)::text as input, coalesce(sum(output_tokens), 0)::text as output,
            coalesce(sum(units), 0)::text as units
       from ai_usage
      where user_id = $1 and kind = any($2::text[]) and created_at >= date_trunc('month', now())
      group by kind, model`,
    [userId, BUDGET_KINDS]
  );
  const pro = CHAT_MODELS["flex-pro"].id;
  let usd = 0;
  for (const r of rows) {
    const v = { input: Number(r.input), output: Number(r.output), units: Number(r.units) };
    // Gemini Pro costs several times Flash — price it as Pro so the budget is not underestimated.
    if (r.kind === "chat" && r.model === pro) usd += (v.input / 1e6) * (p.textProInPerM ?? 2) + (v.output / 1e6) * (p.textProOutPerM ?? 12);
    else usd += costOf(r.kind, v, p);
  }
  userCostCache.set(userId, { at: Date.now(), usd });
  if (userCostCache.size > 5000) userCostCache.clear();
  return usd;
}

/**
 * Claude-style rolling windows (owner 2026-12-22): this user's chat + voice cost in the last 5 hours ("session") and
 * the last 7 days ("week"), plus the oldest usage time in each window — the window frees up 5 h / 7 d after that.
 * Same pricing as userMonthCostUsd. Cached 20 s per user.
 */
const windowCache = new Map<string, { at: number; v: WindowUsage }>();
export interface WindowUsage { sessionUsd: number; sessionOldest: number | null; weekUsd: number; weekOldest: number | null }
export async function userWindowUsage(userId: string): Promise<WindowUsage> {
  const hit = windowCache.get(userId);
  if (hit && Date.now() - hit.at < 20_000) return hit.v;
  const p = (await getCostSettings()).prices;
  const rows = await q<{ kind: UsageKind; model: string; recent: boolean; input: string; output: string; units: string; oldest: string }>(
    `select kind, model, (created_at >= now() - interval '5 hours') as recent,
            coalesce(sum(input_tokens), 0)::text as input, coalesce(sum(output_tokens), 0)::text as output,
            coalesce(sum(units), 0)::text as units, min(created_at)::text as oldest
       from ai_usage
      where user_id = $1 and kind = any($2::text[]) and created_at >= now() - interval '7 days'
      group by kind, model, recent`,
    [userId, BUDGET_KINDS]
  );
  const pro = CHAT_MODELS["flex-pro"].id;
  const v: WindowUsage = { sessionUsd: 0, sessionOldest: null, weekUsd: 0, weekOldest: null };
  for (const r of rows) {
    const x = { input: Number(r.input), output: Number(r.output), units: Number(r.units) };
    const usd = r.kind === "chat" && r.model === pro ? (x.input / 1e6) * (p.textProInPerM ?? 2) + (x.output / 1e6) * (p.textProOutPerM ?? 12) : costOf(r.kind, x, p);
    const t = Date.parse(r.oldest);
    v.weekUsd += usd;
    if (Number.isFinite(t)) v.weekOldest = v.weekOldest === null ? t : Math.min(v.weekOldest, t);
    if (r.recent) {
      v.sessionUsd += usd;
      if (Number.isFinite(t)) v.sessionOldest = v.sessionOldest === null ? t : Math.min(v.sessionOldest, t);
    }
  }
  windowCache.set(userId, { at: Date.now(), v });
  if (windowCache.size > 5000) windowCache.clear();
  return v;
}

/**
 * Everything free-plan users cost us this month (chat, voice, images, video), all together — the "free pool".
 * Admins and users with an active paid plan are left out. Cached for 2 minutes.
 */
let freePoolCache: { at: number; usd: number } | null = null;
export async function freeUsersMonthCostUsd(): Promise<number> {
  if (freePoolCache && Date.now() - freePoolCache.at < 120_000) return freePoolCache.usd;
  const p = (await getCostSettings()).prices;
  const rows = await q<{ kind: UsageKind; model: string; input: string; output: string; units: string }>(
    `select a.kind, a.model, coalesce(sum(a.input_tokens), 0)::text as input, coalesce(sum(a.output_tokens), 0)::text as output,
            coalesce(sum(a.units), 0)::text as units
       from ai_usage a join users u on u.id = a.user_id
      where a.created_at >= date_trunc('month', now())
        and not (u.plan <> 'free' and u.plan_until is not null and u.plan_until > now())
        and lower(u.email) <> all($1::text[])
      group by a.kind, a.model`,
    [config.adminEmails.length ? config.adminEmails : [""]]
  );
  const pro = CHAT_MODELS["flex-pro"].id;
  let usd = 0;
  for (const r of rows) {
    const v = { input: Number(r.input), output: Number(r.output), units: Number(r.units) };
    if (r.kind === "chat" && r.model === pro) usd += (v.input / 1e6) * (p.textProInPerM ?? 2) + (v.output / 1e6) * (p.textProOutPerM ?? 12);
    else usd += costOf(r.kind, v, p);
  }
  freePoolCache = { at: Date.now(), usd };
  return usd;
}

async function runwayBalance(): Promise<number | null> {
  if (!config.runwayKey) return null;
  try {
    const res = await fetch("https://api.dev.runwayml.com/v1/organization", {
      headers: { Authorization: `Bearer ${config.runwayKey}`, "X-Runway-Version": "2024-11-06" },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { creditBalance?: number };
    return typeof j.creditBalance === "number" ? j.creditBalance : null;
  } catch {
    return null;
  }
}

export async function costReport() {
  const settings = await getCostSettings();
  const p = settings.prices;

  const rows = await q<{ kind: UsageKind; month: boolean; calls: number; input: string; output: string; units: string }>(
    `select kind, (created_at >= date_trunc('month', now())) as month, count(*)::int as calls,
            sum(input_tokens)::text as input, sum(output_tokens)::text as output, sum(units)::text as units
     from ai_usage where created_at >= least(date_trunc('month', now()), now() - interval '30 days')
     group by kind, month`
  );
  const daily = await q<{ day: string; kind: UsageKind; input: string; output: string; units: string }>(
    `select to_char(date_trunc('day', created_at), 'YYYY-MM-DD') as day, kind,
            sum(input_tokens)::text as input, sum(output_tokens)::text as output, sum(units)::text as units
     from ai_usage where created_at >= now() - interval '14 days' group by 1, 2`
  );

  const breakdown = (Object.keys(LABELS) as UsageKind[]).map((kind) => {
    const m = rows.filter((r) => r.kind === kind && r.month);
    const agg = m.reduce(
      (a, r) => ({ calls: a.calls + r.calls, input: a.input + Number(r.input), output: a.output + Number(r.output), units: a.units + Number(r.units) }),
      { calls: 0, input: 0, output: 0, units: 0 }
    );
    return { kind, label: LABELS[kind], unit: UNIT[kind], ...agg, cost: costOf(kind, agg, p) };
  });
  const variableMonth = breakdown.reduce((n, b) => n + b.cost, 0);

  const days: { day: string; cost: number }[] = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    const cost = daily
      .filter((r) => r.day === d)
      .reduce((n, r) => n + costOf(r.kind, { input: Number(r.input), output: Number(r.output), units: Number(r.units) }, p), 0);
    days.push({ day: d, cost });
  }

  // Projection: month-to-date spend scaled to the full month.
  const now = new Date();
  const dayOfMonth = now.getUTCDate();
  const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  const fixedMonthly = settings.subscriptions.reduce(
    (n, s) => n + (s.period === "month" ? s.amount : s.period === "year" ? s.amount / 12 : 0),
    0
  );

  const [credits] = await q<{ spent: number }>(
    `select coalesce(sum(credits), 0)::int as spent from usage_events
     where created_at >= date_trunc('month', now()) and kind in ('image', 'video', 'image_refund', 'video_refund')`
  );

  return {
    currency: "USD",
    month: now.toISOString().slice(0, 7),
    variableMonth,
    // Spent so far + (average of the last 7 days) × days left this month.
    variableProjected: variableMonth + (days.slice(-7).reduce((n, d) => n + d.cost, 0) / 7) * (daysInMonth - dayOfMonth),
    fixedMonthly,
    breakdown,
    days,
    balances: { runwayCredits: await runwayBalance() },
    ...(await paymentAlerts()),
    creditsSpentByUsers: credits?.spent ?? 0,
    revenueMonth: await revenueThisMonth(),
    settings,
  };
}

/** AI spend (USD) between two dates, priced with the current price list. */
export async function aiCostBetween(from: Date, to: Date): Promise<{ total: number; byKind: { kind: UsageKind; label: string; cost: number }[] }> {
  const p = (await getCostSettings()).prices;
  const rows = await q<{ kind: UsageKind; input: string; output: string; units: string }>(
    `select kind, sum(input_tokens)::text as input, sum(output_tokens)::text as output, sum(units)::text as units
     from ai_usage where created_at >= $1 and created_at < $2 group by kind`,
    [from.toISOString(), to.toISOString()]
  );
  const byKind = rows
    .filter((r) => r.kind in LABELS)
    .map((r) => ({ kind: r.kind, label: LABELS[r.kind], cost: costOf(r.kind, { input: Number(r.input), output: Number(r.output), units: Number(r.units) }, p) }))
    .filter((r) => r.cost > 0)
    .sort((a, b) => b.cost - a.cost);
  return { total: byKind.reduce((n, r) => n + r.cost, 0), byKind };
}
