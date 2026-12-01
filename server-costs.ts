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

export type UsageKind = "chat" | "api" | "image" | "image_studio" | "video_veo" | "video_fal" | "video_runway" | "voice" | "api_voice";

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
  image: number; // $ per image (Gemini)
  imageStudio: number; // $ per image (fal.ai)
  videoVeoPerSec: number;
  videoFalPerSec: number;
  videoRunwayPerSec: number;
  voicePerMin: number;
}

export interface Subscription {
  id: string;
  name: string;
  amount: number; // USD
  period: "month" | "year" | "usage" | "free";
  nextDate: string; // YYYY-MM-DD or ""
  url: string;
  note: string;
}

export interface CostSettings {
  prices: Prices;
  subscriptions: Subscription[];
}

const DEFAULT_PRICES: Prices = {
  textInputPerM: 0.5,
  textOutputPerM: 3,
  image: 0.04,
  imageStudio: 0.05,
  videoVeoPerSec: 0.4,
  videoFalPerSec: 0.08,
  videoRunwayPerSec: 0.12,
  voicePerMin: 0.05,
};

const DEFAULT_SUBS: Subscription[] = [
  { id: "railway", name: "Railway (server + baza)", amount: 5, period: "month", nextDate: "", url: "https://railway.com/account/billing", note: "Hobby plan; istifadə çox olsa artır" },
  { id: "gemini", name: "Google Gemini API", amount: 0, period: "usage", nextDate: "", url: "https://aistudio.google.com/usage", note: "Söhbət, şəkil, video, səs — aşağıdakı təxmin" },
  { id: "runway", name: "Runway (video)", amount: 0, period: "usage", nextDate: "", url: "https://dev.runwayml.com/", note: "Kredit alınır" },
  { id: "fal", name: "fal.ai (studio şəkil, video)", amount: 0, period: "usage", nextDate: "", url: "https://fal.ai/dashboard/billing", note: "" },
  { id: "domain", name: "Domen flexmind.app", amount: 15, period: "year", nextDate: "", url: "https://dash.cloudflare.com/", note: "Hələ alınmayıb" },
  { id: "github", name: "GitHub", amount: 0, period: "free", nextDate: "", url: "https://github.com/settings/billing", note: "" },
  { id: "supabase", name: "Supabase (viviinn)", amount: 0, period: "free", nextDate: "", url: "https://supabase.com/dashboard/org/_/billing", note: "Planınızı yazın" },
  { id: "cloudflare", name: "Cloudflare (viviinn)", amount: 0, period: "free", nextDate: "", url: "https://dash.cloudflare.com/", note: "" },
];

export async function getCostSettings(): Promise<CostSettings> {
  const row = await one<{ value: Partial<CostSettings> }>("select value from settings where key = 'costs'");
  return {
    prices: { ...DEFAULT_PRICES, ...(row?.value?.prices ?? {}) },
    subscriptions: row?.value?.subscriptions ?? DEFAULT_SUBS,
  };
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
  const subscriptions = Array.isArray(input.subscriptions)
    ? input.subscriptions.slice(0, 40).map((s, i) => ({
        id: txt(s.id, 40) || `s${Date.now()}${i}`,
        name: txt(s.name, 80) || "—",
        amount: num(s.amount),
        period: (["month", "year", "usage", "free"].includes(s.period) ? s.period : "month") as Subscription["period"],
        nextDate: /^\d{4}-\d{2}-\d{2}$/.test(String(s.nextDate)) ? String(s.nextDate) : "",
        url: /^https:\/\/[^\s]+$/.test(String(s.url)) ? txt(s.url, 300) : "",
        note: txt(s.note, 160),
      }))
    : current.subscriptions;
  const value: CostSettings = { prices, subscriptions };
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
  video_veo: "Video (Gemini Veo)",
  video_fal: "Video (fal.ai)",
  video_runway: "Video (Runway)",
  voice: "Səsli söhbət (Gemini Live)",
  api_voice: "viviinn səsli Vi (Gemini Live)",
};

const UNIT: Record<UsageKind, string> = {
  chat: "tokens",
  api: "tokens",
  image: "şəkil",
  image_studio: "şəkil",
  video_veo: "san",
  video_fal: "san",
  video_runway: "san",
  voice: "dəq",
  api_voice: "dəq",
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
    case "video_veo":
      return r.units * p.videoVeoPerSec;
    case "video_fal":
      return r.units * p.videoFalPerSec;
    case "video_runway":
      return r.units * p.videoRunwayPerSec;
    case "voice":
    case "api_voice":
      return r.units * p.voicePerMin;
  }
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
    creditsSpentByUsers: credits?.spent ?? 0,
    revenueMonth: 0, // no paid credits yet
    settings,
  };
}
