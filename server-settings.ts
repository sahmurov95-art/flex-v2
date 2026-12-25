import { one, q } from "./server-db.ts";

export interface AppSettings {
  pricing: {
    starterFreeCredits: number;
    imageCreditCost: number;
    videoCreditCost: number;
    runwayVideoCreditCost: number;
    /** Google video picked BY HAND (Cinema / Fast; ≈ $2 per 5 s) — auto mode never uses Google when Motion is on */
    cinemaVideoCreditCost: number;
    /** credits per generated song (MiniMax Music ≈ $0.15) */
    musicCreditCost: number;
    /** credits per new game (Claude Opus ≈ $0.21) and per change (Claude Sonnet patch ≈ $0.05) */
    gameCreditCost: number;
    gameEditCreditCost: number;
    /** one-time pricing migrations already applied (1 = video 150 → 75, 2 = video → 30, both 2026-12-25) */
    pricingRev: number;
  };
  engines: {
    imagePrimary: boolean;
    imageStudio: boolean;
    /** OpenAI GPT Image as the main image engine (only when OPENAI_API_KEY is set); Google stays the fallback. */
    imageOpenAI: boolean;
    /** Code / website requests on paid plans go to Claude automatically (Plus → Sonnet, Pro/Max → Opus). */
    autoCode: boolean;
    videoCinema: boolean;
    videoMotion: boolean;
    videoFast: boolean;
    videoRunway: boolean;
    voice: boolean;
    /** Songs (MiniMax Music on fal) */
    music: boolean;
    /** Games (Claude Opus/Sonnet, Gemini Pro fallback) */
    games: boolean;
    /** Web search / Python chosen automatically from the question (2026-12-25) */
    autoTools: boolean;
    chatClaude: boolean;
    chatOpenAI: boolean;
    /** Google Drive / Gmail / Calendar connector for everyone (admins always see it). Turn on after Google's verification. */
    googleConnectors: boolean;
  };
  announcement: { enabled: boolean; text: string };
}

const DEFAULTS: AppSettings = {
  pricing: { starterFreeCredits: 0, imageCreditCost: 4, videoCreditCost: 30, runwayVideoCreditCost: 60, cinemaVideoCreditCost: 150, musicCreditCost: 20, gameCreditCost: 18, gameEditCreditCost: 6, pricingRev: 0 },
  engines: {
    imagePrimary: true,
    imageStudio: true,
    imageOpenAI: true,
    autoCode: true,
    videoCinema: true,
    videoMotion: true,
    videoFast: true,
    videoRunway: true,
    voice: true,
    music: true,
    games: true,
    autoTools: true,
    // Partner chat models: off until the admin turns them on (and the API key is set).
    chatClaude: false,
    chatOpenAI: false,
    googleConnectors: false,
  },
  announcement: { enabled: false, text: "" },
};

let cache: AppSettings = structuredClone(DEFAULTS);

export const getSettings = (): AppSettings => cache;

export async function loadSettings(): Promise<void> {
  const row = await one<{ value: Partial<AppSettings> }>(
    "select value from settings where key = 'app'"
  );
  cache = merge(DEFAULTS, row?.value ?? {});
  // One-time migration: the old launch defaults (8 / 20 credits per video) were far below what a video
  // costs us (Veo ≈ $0.40/s). Lift them to the new per-5-second defaults unless the admin chose others.
  let migrated = false;
  // Earlier defaults (8 → 100 per video, 2 per image) left little or negative margin; move them to the current defaults.
  if (cache.pricing.videoCreditCost === 8 || cache.pricing.videoCreditCost === 100) (cache.pricing.videoCreditCost = DEFAULTS.pricing.videoCreditCost), (migrated = true);
  // 2026-12-21 loss-proofing: image 3 → 4 (GPT Image ≈ $0.05), Runway 40 → 60 per 5 s (≈ $0.60) unless the admin chose others.
  if (cache.pricing.imageCreditCost === 2 || cache.pricing.imageCreditCost === 3) (cache.pricing.imageCreditCost = DEFAULTS.pricing.imageCreditCost), (migrated = true);
  // Free plan has no images/video any more → no welcome credits (was 25).
  if (cache.pricing.starterFreeCredits === 25) (cache.pricing.starterFreeCredits = DEFAULTS.pricing.starterFreeCredits), (migrated = true);
  if (cache.pricing.runwayVideoCreditCost === 20 || cache.pricing.runwayVideoCreditCost === 40) (cache.pricing.runwayVideoCreditCost = DEFAULTS.pricing.runwayVideoCreditCost), (migrated = true);
  // 2026-12-25 (owner 'keyfiyyət ölməsin, çox baha olmasın, biz də uduzmayaq'): the 150 credits per 5 s were sized
  // for the Google fallback (≈ $2 / 5 s); the first engine is Muse Video 2 (≈ $0.40 / 5 s) → 75 credits, so a plan
  // gives twice the videos. Applied ONCE (pricingRev), so a price the admin sets later is never overwritten.
  if (cache.pricing.pricingRev < 1) {
    if (cache.pricing.videoCreditCost === 150) cache.pricing.videoCreditCost = 75;
    cache.pricing.pricingRev = 1;
    migrated = true;
  }
  // 2026-12-25 later (owner 'çox baha olmasın, qazanaq, münasib qiymət'): 30 credits per 5 s (≈ $1.50 for a pack
  // customer, ≥ $0.87 on the cheapest credit) — safe because auto mode no longer falls back to Google (≈ $2 / 5 s):
  // Motion (Muse ≈ $0.40) → Runway (≈ $0.60) → refund. Google only when picked by hand, at cinemaVideoCreditCost.
  if (cache.pricing.pricingRev < 2) {
    if (cache.pricing.videoCreditCost === 75 || cache.pricing.videoCreditCost === 150) cache.pricing.videoCreditCost = 30;
    cache.pricing.pricingRev = 2;
    migrated = true;
  }
  // 2026-12-25 evening (owner 'hansı qalxmalıdı qaldır'): games were the only thin margin (new game worst ≈ $0.37 vs
  // 15 × $0.0255 = $0.38 on the cheapest credit) → 18 / 6. Once; prices the admin set by hand stay.
  if (cache.pricing.pricingRev < 3) {
    if (cache.pricing.gameCreditCost === 15) cache.pricing.gameCreditCost = 18;
    if (cache.pricing.gameEditCreditCost === 5) cache.pricing.gameEditCreditCost = 6;
    cache.pricing.pricingRev = 3;
    migrated = true;
  }
  if (migrated) await saveSettings({});
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  cache = merge(cache, patch);
  await q(
    `insert into settings (key, value) values ('app', $1)
     on conflict (key) do update set value = excluded.value`,
    [JSON.stringify(cache)]
  );
  return cache;
}

/** Shallow-per-section merge that only accepts known keys with the right primitive type. */
function merge(base: AppSettings, patch: Partial<AppSettings>): AppSettings {
  const out = structuredClone(base);
  for (const section of ["pricing", "engines", "announcement"] as const) {
    const incoming = patch?.[section] as Record<string, unknown> | undefined;
    if (!incoming || typeof incoming !== "object") continue;
    const target = out[section] as Record<string, unknown>;
    for (const [k, v] of Object.entries(incoming)) {
      if (!(k in target) || typeof v !== typeof target[k]) continue;
      if (typeof v === "number") {
        if (!Number.isFinite(v) || v < 0 || v > 10_000) continue;
        target[k] = Math.round(v);
      } else if (typeof v === "string") {
        target[k] = v.trim().slice(0, 280);
      } else {
        target[k] = v;
      }
    }
  }
  return out;
}
