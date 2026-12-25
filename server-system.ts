/**
 * Live system / architecture report for the admin panel.
 * Never returns secrets: only "configured yes/no", hosts, versions, latencies and counts.
 */
import { ai, CHAT_MODELS, IMAGE_MODEL, LIVE_MODELS, VIDEO_MODEL, errorText } from "./server-ai.ts";
import { config } from "./server-config.ts";
import { one, q } from "./server-db.ts";
import { getSettings } from "./server-settings.ts";

// ---------------------------------------------------------------------------
// Runtime signals collected by other modules
// ---------------------------------------------------------------------------

const startedAt = Date.now();
const recentErrors: { t: string; where: string; message: string }[] = [];

/** Keeps the last 20 server errors (redacted) for the admin panel. */
const CONTENT_REFUSAL = /prohibited content|content_policy_violation|flagged by a content checker|blocked due to (?:safety|content)/i;
export function recordError(where: string, err: unknown): void {
  const message = errorText(err)
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
    .replace(/(key|token|secret|password)=([^&\s]+)/gi, "$1=[gizli]")
    .slice(0, 240);
  recentErrors.unshift({ t: new Date().toISOString(), where, message });
  if (recentErrors.length > 20) recentErrors.length = 20;
  // A model refusing a user's prompt (safety filter) is not a bug — the user already sees the refusal; don't fill Admin → Xətalar.
  if (CONTENT_REFUSAL.test(message)) return;
  void import("./server-errors.ts").then((m) =>
    m.storeError({ source: "server", message: `${where}: ${message}`, stack: err instanceof Error ? err.stack ?? "" : "" })
  );
}

export const liveStatus: { model: string | null; at: string | null; lastError: string | null } = {
  model: null,
  at: null,
  lastError: null,
};

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

type State = "ok" | "warn" | "down" | "off";

interface Component {
  id: string;
  name: string;
  role: string;
  provider: string;
  state: State;
  latencyMs?: number;
  details: { label: string; value: string }[];
}

const withTimeout = <T,>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`timeout ${ms}ms`)), ms))]);

async function timed<T>(fn: () => Promise<T>, ms = 5000): Promise<{ ok: true; value: T; ms: number } | { ok: false; error: string; ms: number }> {
  const t = Date.now();
  try {
    const value = await withTimeout(fn(), ms);
    return { ok: true, value, ms: Date.now() - t };
  } catch (err) {
    return { ok: false, error: errorText(err), ms: Date.now() - t };
  }
}

const env = (k: string) => process.env[k]?.trim() || "";
const fmtBytes = (n: number) =>
  n > 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`;
const fmtUptime = (ms: number) => {
  const m = Math.floor(ms / 60000);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  return d ? `${d} gün ${h} saat` : h ? `${h} saat ${m % 60} dəq` : `${m} dəq`;
};

function dbProvider(): string {
  try {
    const host = new URL(config.databaseUrl).hostname;
    if (host.endsWith(".railway.internal") || host.includes("rlwy.net")) return "Railway Postgres";
    if (host.includes("supabase")) return "Supabase Postgres";
    return host;
  } catch {
    return "Postgres";
  }
}

let cache: { at: number; report: unknown } | null = null;

export async function systemReport(force = false): Promise<unknown> {
  if (!force && cache && Date.now() - cache.at < 15_000) return cache.report;

  const mem = process.memoryUsage();
  const commit = env("RAILWAY_GIT_COMMIT_SHA");
  const repo = env("RAILWAY_GIT_REPO_OWNER") && env("RAILWAY_GIT_REPO_NAME") ? `${env("RAILWAY_GIT_REPO_OWNER")}/${env("RAILWAY_GIT_REPO_NAME")}` : "";

  // Partner keys are checked with the free "list models" call (no tokens, no cost), so a wrong key shows red.
  const anthropicKey = env("ANTHROPIC_API_KEY") ? process.env.ANTHROPIC_API_KEY!.trim() : "";
  const openaiKey = env("OPENAI_API_KEY") ? process.env.OPENAI_API_KEY!.trim() : "";
  const probe = (url: string, headers: Record<string, string>) =>
    timed(async () => {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(6000) });
      if (!r.ok) throw new Error(`${r.status} ${(await r.text().catch(() => "")).slice(0, 120)}`);
      return true;
    }, 6000);
  const [anthropic, openai] = await Promise.all([
    anthropicKey ? probe("https://api.anthropic.com/v1/models?limit=1", { "x-api-key": anthropicKey, "anthropic-version": "2023-06-01" }) : Promise.resolve(null),
    openaiKey ? probe("https://api.openai.com/v1/models", { Authorization: `Bearer ${openaiKey}` }) : Promise.resolve(null),
  ]);
  const eng = getSettings().engines;

  const [dbPing, dbStats, gemini, keys] = await Promise.all([
    timed(() => q("select 1")),
    timed(async () => {
      const [v] = await q<{ v: string; size: string; media: string }>(
        `select split_part(version(), ' ', 2) as v,
                pg_database_size(current_database())::text as size,
                pg_total_relation_size('media')::text as media`
      );
      const [c] = await q<{ users: number; convs: number; msgs: number; files: number; bucket_files: number }>(
        `select (select count(*)::int from users) as users,
                (select count(*)::int from conversations) as convs,
                (select count(*)::int from messages) as msgs,
                (select count(*)::int from media) as files,
                (select count(*)::int from media where storage_key is not null) as bucket_files`
      );
      return { ...v, ...c };
    }),
    config.geminiKey ? timed(() => ai().models.get({ model: CHAT_MODELS["flex-flash"].id }), 6000) : Promise.resolve(null),
    timed(() =>
      one<{ active: number; revoked: number; last: string | null }>(
        `select count(*) filter (where revoked_at is null)::int as active,
                count(*) filter (where revoked_at is not null)::int as revoked,
                max(last_used_at)::text as last
         from api_keys`
      )
    ),
  ]);

  const components: Component[] = [
    {
      id: "server",
      name: "Flex server",
      role: "Sayt, giriş, chat, şəkil/video, səs, admin və /v1 API",
      provider: env("RAILWAY_SERVICE_NAME") ? "Railway" : "Node.js",
      state: "ok",
      details: [
        { label: "İşləmə müddəti", value: fmtUptime(Date.now() - startedAt) },
        { label: "Yaddaş (RAM)", value: fmtBytes(mem.rss) },
        { label: "Node.js", value: process.version },
        { label: "Mühit", value: env("RAILWAY_ENVIRONMENT_NAME") || (config.isProd ? "production" : "development") },
        { label: "Region", value: env("RAILWAY_REPLICA_REGION") || "—" },
        { label: "Domen", value: env("RAILWAY_PUBLIC_DOMAIN") || config.appUrl || "—" },
      ],
    },
    {
      id: "github",
      name: "GitHub",
      role: "Kodun saxlandığı yer — yükləmə avtomatik deploy edir",
      provider: "GitHub → Railway",
      state: commit ? "ok" : "warn",
      details: [
        { label: "Repo", value: repo || "—" },
        { label: "Branch", value: env("RAILWAY_GIT_BRANCH") || "—" },
        { label: "Son commit", value: commit ? commit.slice(0, 7) : "—" },
        { label: "Commit mesajı", value: env("RAILWAY_GIT_COMMIT_MESSAGE").slice(0, 80) || "—" },
      ],
    },
    {
      id: "database",
      name: "Baza",
      role: "İstifadəçilər, söhbətlər, mesajlar, şəkil/videolar, API açarları",
      provider: dbProvider(),
      state: dbPing.ok ? (dbPing.ms > 300 ? "warn" : "ok") : "down",
      latencyMs: dbPing.ms,
      details: dbStats.ok
        ? [
            { label: "Postgres versiyası", value: dbStats.value.v },
            { label: "Baza həcmi", value: fmtBytes(Number(dbStats.value.size)) },
            { label: "Media həcmi", value: fmtBytes(Number(dbStats.value.media)) },
            { label: "İstifadəçi / söhbət / mesaj", value: `${dbStats.value.users} / ${dbStats.value.convs} / ${dbStats.value.msgs}` },
            { label: "Fayllar (şəkil/video)", value: String(dbStats.value.files) },
          ]
        : [{ label: "Xəta", value: dbPing.ok ? "Statistika alınmadı" : (dbPing as { error: string }).error }],
    },
    {
      id: "gemini",
      name: "Gemini AI",
      role: "Chat, şəkil, video və səs modelləri",
      provider: "Google AI Studio",
      state: !gemini ? "down" : gemini.ok ? (gemini.ms > 2500 ? "warn" : "ok") : "down",
      latencyMs: gemini?.ms,
      details: [
        { label: "API açarı", value: config.geminiKey ? "Quraşdırılıb" : "YOXDUR" },
        { label: "Flex Flash", value: CHAT_MODELS["flex-flash"].id },
        { label: "Flex Pro", value: CHAT_MODELS["flex-pro"].id },
        { label: "Şəkil", value: IMAGE_MODEL },
        { label: "Video", value: VIDEO_MODEL },
        { label: "Səs (aktiv)", value: liveStatus.model ? `${liveStatus.model}` : `hələ qoşulmayıb (növbə: ${LIVE_MODELS.join(", ")})` },
        ...(gemini && !gemini.ok ? [{ label: "Xəta", value: gemini.error.slice(0, 160) }] : []),
        ...(liveStatus.lastError ? [{ label: "Səs xətası", value: liveStatus.lastError.slice(0, 160) }] : []),
      ],
    },
    {
      id: "fal",
      name: "FAL (Studio/Motion)",
      role: "Əlavə şəkil (Vision Studio) və video (Motion) mühərrikləri",
      provider: "fal.ai",
      state: config.falKey ? "ok" : "off",
      details: [{ label: "API açarı", value: config.falKey ? "Quraşdırılıb" : "Qoşulmayıb (istəyə bağlı)" }],
    },
    {
      id: "anthropic",
      name: "Claude (Anthropic)",
      role: "Tərəfdaş çat modelləri: Fable 5.2 (Pro), Opus 5.5, Sonnet 5.5, Haiku 5.5 — pullu planlarda",
      provider: "Anthropic API",
      state: !anthropic ? "off" : !anthropic.ok ? "down" : eng.chatClaude ? "ok" : "warn",
      latencyMs: anthropic?.ok ? anthropic.ms : undefined,
      details: [
        { label: "API açarı", value: !anthropicKey ? "Qoşulmayıb (ANTHROPIC_API_KEY)" : anthropic?.ok ? "Quraşdırılıb, işləyir" : "Quraşdırılıb, amma işləmir" },
        { label: "Mühərrik", value: eng.chatClaude ? "Açıq" : "Söndürülüb — Admin → Mühərriklər → Claude modelləri" },
        ...(anthropic && !anthropic.ok ? [{ label: "Xəta", value: anthropic.error.slice(0, 160) }] : []),
      ],
    },
    {
      id: "openai",
      name: "OpenAI",
      role: "Ən güclü şəkil (GPT Image) və pullu planlarda GPT çat",
      provider: "OpenAI API",
      state: !openai ? "off" : !openai.ok ? "down" : "ok",
      latencyMs: openai?.ok ? openai.ms : undefined,
      details: [
        { label: "API açarı", value: !openaiKey ? "Qoşulmayıb (OPENAI_API_KEY)" : openai?.ok ? "Quraşdırılıb, işləyir" : "Quraşdırılıb, amma işləmir" },
        { label: "GPT Image", value: eng.imageOpenAI !== false ? "Açıq" : "Söndürülüb" },
        { label: "GPT çat", value: eng.chatOpenAI ? "Açıq" : "Söndürülüb" },
        ...(openai && !openai.ok ? [{ label: "Xəta", value: openai.error.slice(0, 160) }] : []),
      ],
    },
    {
      id: "runway",
      name: "Runway",
      role: "Ən güclü video mühərriki (Gen-4.5): mətndən və şəkildən video",
      provider: "Runway API",
      state: config.runwayKey ? "ok" : "off",
      details: [
        { label: "API açarı", value: config.runwayKey ? "Quraşdırılıb" : "Qoşulmayıb (RUNWAY_API_KEY)" },
        { label: "Model", value: process.env.RUNWAY_MODEL?.trim() || "gen4.5" },
      ],
    },
    {
      id: "auth",
      name: "Giriş sistemi",
      role: "E-poçt/şifrə və Google ilə giriş, sessiyalar",
      provider: "Flex (daxili)",
      state: config.sessionSecret ? (config.googleClientId ? "ok" : "warn") : "down",
      details: [
        { label: "Sessiya açarı", value: env("AUTH_SESSION_SECRET") ? "Quraşdırılıb" : "Müvəqqəti (restartda sıfırlanır)" },
        { label: "Google ilə giriş", value: config.googleClientId && config.googleClientSecret ? "Aktiv" : "Qoşulmayıb" },
        { label: "Adminlər", value: String(config.adminEmails.length) },
        { label: "APP_URL", value: config.appUrl || "Təyin edilməyib" },
      ],
    },
    {
      id: "viviinn",
      name: "viviinn.com API",
      role: "Supabase Edge Function → POST /v1/chat",
      provider: "Server-to-server",
      state: keys.ok && keys.value && keys.value.active > 0 ? "ok" : "off",
      details: keys.ok && keys.value
        ? [
            { label: "Aktiv açarlar", value: String(keys.value.active) },
            { label: "Ləğv edilmiş", value: String(keys.value.revoked) },
            { label: "Son sorğu", value: keys.value.last ? new Date(keys.value.last).toLocaleString("az-AZ") : "Hələ olmayıb" },
            { label: "Ünvan", value: `${config.appUrl || (env("RAILWAY_PUBLIC_DOMAIN") ? `https://${env("RAILWAY_PUBLIC_DOMAIN")}` : "")}/v1/chat` },
          ]
        : [{ label: "Vəziyyət", value: "Açar yoxdur" }],
    },
  ];

  const report = {
    checkedAt: new Date().toISOString(),
    overall: components.some((c) => c.state === "down") ? "down" : components.some((c) => c.state === "warn") ? "warn" : "ok",
    components,
    errors: recentErrors.slice(0, 10),
  };
  cache = { at: Date.now(), report };
  return report;
}
