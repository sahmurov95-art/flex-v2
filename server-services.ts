/**
 * Admin → Xidmətlər: every outside service Flex depends on, in one list —
 * what it is for, whether it is switched on, what it costs, and whether it must be on automatic card payment
 * so Flex never stops because a bill was missed. Never returns secrets: only "configured yes/no".
 * Amounts and payment method come from Admin → Xərclər (server-costs.ts), keyed by `costId`.
 */
import { objEnabled } from "./server-objstore.ts";
import express from "express";
import type { Router } from "express";
import { config } from "./server-config.ts";
import { ah } from "./server-http.ts";
import { requireAdmin, requireUser, appleConfigured, githubLoginConfigured } from "./server-auth.ts";
import { getCostSettings } from "./server-costs.ts";
import { creemConfigured } from "./server-creem.ts";
import { localGateways } from "./server-gateways.ts";
import { emailConfigured } from "./server-email.ts";
import { githubConfigured, googleConfigured, notionConfigured } from "./server-connectors.ts";
import { getSettings } from "./server-settings.ts";

const env = (k: string) => Boolean(process.env[k]?.trim());

type Group = "core" | "ai" | "money" | "login" | "growth" | "future";
type Autopay =
  | "required" // unpaid → Flex stops or a core feature dies
  | "topup" // prepaid credits: turn on auto top-up while the engine is in use
  | "none"; // free, or the provider takes its fee from each sale

interface ServiceDef {
  id: string;
  name: string;
  group: Group;
  purpose: string;
  /** null = we can't tell from here (external account, nothing to configure on our side). */
  configured: () => boolean | null;
  optional?: boolean;
  autopay: Autopay;
  /** Shown when Admin → Xərclər has no amount for it. */
  costHint: string;
  costId?: string;
  url: string;
}

const SERVICES: ServiceDef[] = [
  // ---- Core: without these the site is down ----
  { id: "railway", name: "Railway", group: "core", purpose: "Flex-in serveri və verilənlər bazası (Postgres). Sayt burada işləyir.", configured: () => env("RAILWAY_ENVIRONMENT_NAME") || config.isProd, autopay: "required", costHint: "Hobby: ~$5/ay + istifadə", costId: "railway", url: "https://railway.com/account/billing" },
  { id: "cloudflare", name: "Cloudflare", group: "core", purpose: "flexmind.app domeni, DNS, saytın qorunması və support@ / info@ poçtunun Gmail-ə yönləndirilməsi.", configured: () => null, autopay: "required", costHint: "Domen ~$15/il (avto-yeniləmə açıq olsun)", costId: "domain", url: "https://dash.cloudflare.com/" },
  { id: "gemini", name: "Google Gemini API", group: "core", purpose: "Flex-in beyni: söhbət, şəkil, video (Veo), səsli rejim, tərcümələr.", configured: () => Boolean(config.geminiKey), autopay: "required", costHint: "İstifadəyə görə (aktivləşmə üçün $30 əvvəlcədən)", costId: "gemini", url: "https://console.cloud.google.com/billing" },
  { id: "resend", name: "Resend", group: "core", purpose: "E-poçt göndərmə: təsdiq, şifrə bərpası, sehrli link, xoş gəldin, gecəlik backup.", configured: () => emailConfigured(), autopay: "none", costHint: "3000 məktub/ay pulsuz, çox olsa $20/ay", costId: "resend", url: "https://resend.com/settings/billing" },
  { id: "github", name: "GitHub", group: "core", purpose: "Kodun saxlandığı yer; Railway hər yeniləməni buradan götürür. Həm də GitHub ilə giriş və qoşulma.", configured: () => githubLoginConfigured() || githubConfigured() || env("RAILWAY_GIT_REPO_NAME"), autopay: "none", costHint: "Pulsuz", costId: "github", url: "https://github.com/settings/billing" },

  // ---- AI engines (optional, prepaid) ----
  { id: "telegram", name: "Telegram bot", group: "ai", purpose: "Müştərilər Flex ilə Telegram-da yazışır (Ayarlar → Qoşulmalar → Telegram). Pulsuz.", configured: () => Boolean((process.env.TELEGRAM_BOT_TOKEN ?? "").trim()), optional: true, autopay: "none", costHint: "Pulsuz", url: "https://t.me/BotFather" },
  { id: "bucket", name: "Fayl anbarı (Railway Bucket / R2)", group: "core", purpose: "Şəkil və videolar burada saxlanır — verilənlər bazası yalnız mətn saxlayır və dolmur.", configured: () => objEnabled(), optional: true, autopay: "none", costHint: "$0.015 / GB-ay, trafik pulsuz", url: "https://railway.com/dashboard" },
  { id: "fal", name: "fal.ai", group: "ai", purpose: "Vision Studio şəkilləri (FLUX.2 pro) və Motion video (Meta Muse Video 2 — ən güclü, səsli; avtomatik rejimdə birinci).", configured: () => Boolean(config.falKey), optional: true, autopay: "topup", costHint: "İstifadəyə görə, kredit əvvəlcədən", costId: "fal", url: "https://fal.ai/dashboard/billing" },
  { id: "runway", name: "Runway", group: "ai", purpose: "Runway Gen-4.5 video mühərriki.", configured: () => Boolean(config.runwayKey), optional: true, autopay: "topup", costHint: "Kredit əvvəlcədən alınır", costId: "runway", url: "https://dev.runwayml.com/" },
  { id: "anthropic", name: "Anthropic (Claude)", group: "ai", purpose: "Pullu planlarda Claude Opus / Sonnet / Haiku, Pro-da Fable.", configured: () => env("ANTHROPIC_API_KEY") && getSettings().engines.chatClaude, optional: true, autopay: "topup", costHint: "Kredit əvvəlcədən alınır", costId: "anthropic", url: "https://platform.claude.com/settings/billing" },
  { id: "openai", name: "OpenAI (GPT)", group: "ai", purpose: "Ən güclü şəkil modeli (GPT Image) — açar qoyulan kimi əsas şəkil mühərriki olur; pullu planlarda GPT çat modeli (Mühərriklər → OpenAI GPT).", configured: () => env("OPENAI_API_KEY"), optional: true, autopay: "topup", costHint: "Kredit əvvəlcədən alınır", costId: "openai", url: "https://platform.openai.com/settings/organization/billing" },

  // ---- Money in ----
  { id: "creem", name: "Creem", group: "money", purpose: "Kartla ödəniş (bütün dünya, Apple/Google Pay), satıcı və vergi ödəyicisi onlardır. Hər satışdan komissiya tutulur.", configured: () => creemConfigured(), autopay: "none", costHint: "Hər satışdan 3.9% + $0.40 · çıxarış 1%", url: "https://www.creem.io/dashboard" },
  { id: "epoint", name: "Epoint / Payriff", group: "money", purpose: "Azərbaycan kartları ilə manatla ödəniş (Visa, Mastercard, Apple/Google Pay).", configured: () => localGateways().length > 0, optional: true, autopay: "none", costHint: "Hər ödənişdən müqavilədəki %", url: "https://epoint.az/" },

  // ---- Sign-in & connectors ----
  { id: "google-oauth", name: "Google ilə giriş", group: "login", purpose: "\"Google ilə daxil ol\" düyməsi (Google Cloud → OAuth).", configured: () => Boolean(config.googleClientId && config.googleClientSecret), autopay: "none", costHint: "Pulsuz", url: "https://console.cloud.google.com/auth/overview" },
  { id: "google-connector", name: "Google Drive / Gmail / Təqvim", group: "login", purpose: "İstifadəçinin Google fayllarını oxumaq. Google yoxlamasından sonra açılır.", configured: () => googleConfigured() && getSettings().engines.googleConnectors, optional: true, autopay: "none", costHint: "Pulsuz", url: "https://console.cloud.google.com/auth/verification" },
  { id: "notion", name: "Notion", group: "login", purpose: "Notion səhifələrini Flex-ə qoşmaq.", configured: () => notionConfigured(), optional: true, autopay: "none", costHint: "Pulsuz", url: "https://www.notion.so/my-integrations" },
  { id: "apple", name: "Apple ilə giriş", group: "login", purpose: "\"Apple ilə daxil ol\" — Apple Developer hesabı lazımdır.", configured: () => appleConfigured(), optional: true, autopay: "required", costHint: "$99/il (Apple Developer)", costId: "apple", url: "https://developer.apple.com/account" },

  // ---- Growth & monitoring (free) ----
  { id: "search-console", name: "Google Search Console", group: "growth", purpose: "Saytın Google axtarışında görünməsi, sitemap.", configured: () => true, autopay: "none", costHint: "Pulsuz", url: "https://search.google.com/search-console" },
  { id: "indexnow", name: "IndexNow (Bing, Yandex)", group: "growth", purpose: "Hər yeniləmədə səhifələr Bing-ə və Yandex-ə avtomatik bildirilir.", configured: () => config.isProd, autopay: "none", costHint: "Pulsuz", url: "https://www.indexnow.org/" },
  { id: "uptimerobot", name: "UptimeRobot", group: "growth", purpose: "Sayt dayananda sənə e-poçt göndərir (/api/status).", configured: () => null, autopay: "none", costHint: "Pulsuz", url: "https://dashboard.uptimerobot.com/" },

  // ---- Later ----
  { id: "googleplay", name: "Google Play Console", group: "future", purpose: "Android tətbiqi (native/).", configured: () => null, optional: true, autopay: "none", costHint: "Bir dəfə $25", costId: "googleplay", url: "https://play.google.com/console/signup" },
];

export function servicesRouter(): Router {
  const r = express.Router();
  r.get(
    "/admin/services",
    requireUser,
    requireAdmin,
    ah(async (_req, res) => {
      const costs = await getCostSettings();
      const items = SERVICES.map((s) => {
        const sub = s.costId ? costs.subscriptions.find((x) => x.id === s.costId) : undefined;
        let on: boolean | null = null;
        try {
          on = s.configured();
        } catch {
          on = null;
        }
        return {
          id: s.id,
          name: s.name,
          group: s.group,
          purpose: s.purpose,
          state: on === null ? "external" : on ? "on" : s.optional ? "optional" : "missing",
          autopay: s.autopay,
          cost: sub && sub.amount > 0 ? { amount: sub.amount, period: sub.period } : null,
          costHint: s.costHint,
          method: sub?.method ?? null, // auto | manual | none
          card: sub?.card || "",
          nextDate: sub?.nextDate || "",
          url: s.url,
        };
      });
      res.json({ items });
    })
  );
  return r;
}
