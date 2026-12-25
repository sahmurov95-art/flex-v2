import { isAdminEmail } from "./server-config.ts";
import { createRequire } from "node:module";
import http from "http";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import { assertConfig, config } from "./server-config.ts";
import { migrate, q } from "./server-db.ts";
import { enabledPartnerModels } from "./server-providers.ts";
import { emailConfigured } from "./server-email.ts";
import { appleConfigured, githubLoginConfigured, requireUser, userFromToken } from "./server-auth.ts";
import { creemPortalRouter } from "./server-creem.ts";
import { getSettings, loadSettings } from "./server-settings.ts";
import { authRouter } from "./server-auth.ts";
import { chatRouter } from "./server-chat.ts";
import { mediaRouter, recoverVideoJobs } from "./server-media.ts";
import { setupTelegram, telegramRouter } from "./server-telegram.ts";
import { adminRouter } from "./server-admin.ts";
import { attachLive } from "./server-live.ts";
import { HttpError } from "./server-http.ts";
import { v1Router } from "./server-v1.ts";
import { recordError } from "./server-system.ts";
import { autoResolveErrors, errorsRouter } from "./server-errors.ts";
import { perfRouter } from "./server-perf.ts";
import { teamsRouter } from "./server-teams.ts";
import { gatewaysRouter } from "./server-gateways.ts";
import { jsonLdTag, llmsTxt, structuredData } from "./lib-seo.ts";
import { growthRouter, startGrowthJobs } from "./server-growth.ts";
import { castRouter } from "./server-cast.ts";
import { musicRouter, recoverMusicJobs } from "./server-music.ts";
import { gamePublicRouter, gamesRouter, recoverGames } from "./server-games.ts";
import { startAdminNotifyJobs } from "./server-adminnotify.ts";
import { servicesRouter } from "./server-services.ts";
import { financeRouter } from "./server-finance.ts";
import { connectorsRouter } from "./server-connectors.ts";
import { billingRouter, billingWebhookRouter, getBilling } from "./server-billing.ts";
import { feedRouter } from "./server-feed.ts";
import { rewardsRouter, startRewards } from "./server-rewards.ts";
import { startFeedModeration } from "./server-feedmod.ts";
import { startStorageGuard } from "./server-storageguard.ts";
import { showcaseRouter } from "./server-showcase.ts";
import { supportRouter } from "./server-support.ts";
import { memoryRouter } from "./server-memory.ts";
import { knowledgeRouter } from "./server-knowledge.ts";
import { filesRouter } from "./server-files.ts";
import { savedRouter } from "./server-saved.ts";
import { readAloudRouter } from "./server-readaloud.ts";
import { kbRouter } from "./server-kb.ts";
import { docsRouter } from "./server-docs.ts";
import { shareRouter } from "./server-share.ts";
import { projectsRouter } from "./server-projects.ts";
import { pushRouter } from "./server-push.ts";
import { startTaskRunner, tasksRouter } from "./server-tasks.ts";
import { i18nRouter, warmTranslations } from "./server-i18n.ts";
import { chatStreamsActive } from "./server-chat.ts";
import { Marked } from "marked";
import { LEGAL, LEGAL_DOCS, getLegalDoc } from "./lib-legal.ts";

// Flat layout: every file lives in the project root.
const root = path.dirname(fileURLToPath(import.meta.url));
const ROOT_ASSETS = ["og-image.png", "favicon.svg", "manifest.webmanifest", "icon-192.png", "icon-512.png", "apple-touch-icon.png", "sw.js", "splash-440x956@3-dark.png", "splash-440x956@3-light.png", "splash-402x874@3-dark.png", "splash-402x874@3-light.png", "splash-430x932@3-dark.png", "splash-430x932@3-light.png", "splash-393x852@3-dark.png", "splash-393x852@3-light.png", "splash-390x844@3-dark.png", "splash-390x844@3-light.png", "splash-428x926@3-dark.png", "splash-428x926@3-light.png", "splash-420x912@3-dark.png", "splash-420x912@3-light.png", "splash-375x812@3-dark.png", "splash-375x812@3-light.png", "splash-414x896@2-dark.png", "splash-414x896@2-light.png", "splash-414x896@3-dark.png", "splash-414x896@3-light.png", "splash-440x956@3-black.png", "splash-402x874@3-black.png", "splash-430x932@3-black.png", "splash-393x852@3-black.png", "splash-390x844@3-black.png", "splash-428x926@3-black.png", "splash-420x912@3-black.png", "splash-375x812@3-black.png", "splash-414x896@2-black.png", "splash-414x896@3-black.png"];

const NOT_FOUND_HTML = `<!doctype html><html lang="az"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>404 · Flex</title><meta name="robots" content="noindex"><link rel="icon" href="/favicon.svg">
<style>
:root{color-scheme:light dark;--bg:#fafafa;--text:#1c1c1e;--muted:#6e6e75;--btn:#1c1c1e;--btnt:#ffffff}
@media(prefers-color-scheme:dark){:root{--bg:#1c1c1e;--text:#f5f5f7;--muted:#a0a0a7;--btn:#f5f5f7;--btnt:#1c1c1e}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;text-align:center;padding:24px;box-sizing:border-box}
.code{font:400 96px/1 Georgia,"Source Serif 4",serif;letter-spacing:-0.03em;margin:18px 0 6px;opacity:.9}
p{color:var(--muted);margin:6px 0}
a.btn{display:inline-block;margin-top:22px;padding:12px 22px;border-radius:999px;background:var(--btn);color:var(--btnt);text-decoration:none;font-weight:600}
</style></head><body><main>
<img src="/favicon.svg" width="48" height="48" alt="Flex">
<div class="code">404</div>
<p><strong style="color:var(--text)">Bu səhifə tapılmadı.</strong></p>
<p>This page doesn't exist.</p>
<a class="btn" href="/">Flex-ə qayıt · Back to Flex</a>
</main></body></html>`;

async function main() {
  assertConfig();
  await migrate();
  await loadSettings();
  // Videos left unfinished by the previous server: closed + refunded 3 min after boot (the old instance keeps
  // running during a Railway deploy and may still finish them — only jobs older than this boot are touched).
  const bootAt = new Date();
  setTimeout(() => void recoverVideoJobs(bootAt), 3 * 60_000);
  setTimeout(() => void recoverMusicJobs(bootAt), 2 * 60_000);
  setTimeout(() => void recoverGames(bootAt), 10 * 60_000);
  // Fixed errors turn green by themselves (server-fixes.ts) + quiet ones after 3 days; re-checked every 6 h.
  setTimeout(() => void autoResolveErrors(bootAt), 60_000);
  setInterval(() => void autoResolveErrors(bootAt), 6 * 3600_000).unref?.();
  startFeedModeration();
  startStorageGuard();
  startRewards();
  setTimeout(() => void setupTelegram(), 15_000); // Telegram bot webhook (only when TELEGRAM_BOT_TOKEN is set)

  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  // Once APP_URL points at the custom domain (e.g. https://flexmind.app), people opening the old
  // *.up.railway.app address are sent there. API calls (/v1, /api) keep working on both hosts,
  // so partner integrations such as viviinn never break during the move.
  const canonicalHost = config.appUrl ? new URL(config.appUrl).host : "";
  app.use((req, res, next) => {
    if (
      canonicalHost &&
      req.method === "GET" &&
      req.hostname.endsWith(".up.railway.app") &&
      !/^\/(v1|api|health)(\/|$)/.test(req.path)
    ) {
      return res.redirect(301, config.appUrl + req.originalUrl);
    }
    next();
  });
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    next();
  });
  // Public server-to-server API (/health, /v1/chat) — own parser, limits and error format.
  app.use(v1Router());

  app.use(creemPortalRouter(requireUser));
  app.use(billingWebhookRouter()); // raw body for the signature check — must come before the JSON parser
  app.use("/api", express.json({ limit: "12mb" }));
  // API answers are personal and change all the time: no browser/HTTP cache unless a route sets its own header
  // (iPhone Safari served an old GET /api/cast after a save, so a new person didn't show up).
  app.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  // For uptime monitors (UptimeRobot etc.): also checks the database. 503 when something is down.
  app.get("/api/status", async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      await Promise.race([q("select 1"), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 4000))]);
      res.json({ ok: true, db: "ok" });
    } catch {
      res.status(503).json({ ok: false, db: "down" });
    }
  });
  app.get("/api/config", (_req, res) => {
    const s = getSettings();
    res.json({
      googleAuth: Boolean(config.googleClientId && config.googleClientSecret),
      studioImages: Boolean(config.falKey) && s.engines.imageStudio,
      runwayVideo: Boolean(config.runwayKey) && s.engines.videoRunway,
      partnerModels: enabledPartnerModels(),
      email: emailConfigured(),
      appleAuth: appleConfigured(),
      githubAuth: githubLoginConfigured(),
      pricing: s.pricing,
      engines: s.engines,
      announcement: s.announcement.enabled && s.announcement.text ? s.announcement.text : null,
      version: (process.env.RAILWAY_GIT_COMMIT_SHA || "dev").slice(0, 7),
    });
  });

  app.use("/api/auth", authRouter());
  app.use("/api/admin", adminRouter());
  app.use("/api/connectors", connectorsRouter());
  app.use("/api/billing", gatewaysRouter());
  app.use("/api", growthRouter());
  app.use("/api", castRouter());
  app.use("/api", musicRouter());
  app.use("/api", gamesRouter());
  app.use(gamePublicRouter());
  app.use("/api", servicesRouter());
  app.use("/api/billing", billingRouter());
  app.use("/api/showcase", showcaseRouter());
  app.use("/api/feed", feedRouter());
  app.use("/api/rewards", rewardsRouter());
  app.use("/api/support", supportRouter());
  app.use("/api/memory", memoryRouter());
  app.use("/api/knowledge", knowledgeRouter());
  app.use("/api/files", filesRouter());
  app.use("/api/saved", savedRouter());
  app.use("/api/tts", readAloudRouter());
  app.use("/api/kb", kbRouter());
  app.use("/api/docs", docsRouter());
  // pdf.js worker (Tools → sign/stamp page previews). Served from node_modules, cached for a day.
  app.get("/pdf.worker.mjs", (_req, res) => {
    try {
      const file = createRequire(import.meta.url).resolve("pdfjs-dist/build/pdf.worker.min.mjs");
      res.setHeader("Content-Type", "text/javascript; charset=utf-8");
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.sendFile(file);
    } catch {
      res.status(404).end();
    }
  });
  app.use("/api/projects", projectsRouter());
  app.use("/api/push", pushRouter());
  app.use("/api/tasks", tasksRouter());
  app.use("/api/errors", errorsRouter());
  app.use("/api/perf", perfRouter());
  app.use("/api/teams", teamsRouter());
  app.use("/api/finance", financeRouter());
  app.use("/api", shareRouter());
  app.use("/api/i18n", i18nRouter());
  app.use("/api", telegramRouter());
  app.use("/api", mediaRouter());
  app.use("/api", chatRouter());
  app.use("/api", (_req, res) => res.status(404).json({ error: "Tapılmadı." }));

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }
    console.error("[server]", err);
    recordError("server", err);
    // Admins see the real reason in [brackets] (rendered small under the error card); everyone else the plain text.
    // (the error can happen before requireUser set req.user — e.g. a database hiccup while reading the session — so the
    // token is looked up here once more; if that fails too, nobody gets the detail)
    void (async () => {
      let email = (req as Request & { user?: { email?: string } }).user?.email;
      if (!email) {
        const h = req.headers.authorization || "";
        if (h.startsWith("Bearer ")) email = (await userFromToken(h.slice(7).trim()).catch(() => null))?.email;
      }
      const detail = email && isAdminEmail(email) ? ` [${(err instanceof Error ? err.message : String(err)).slice(0, 300)}]` : "";
      if (!res.headersSent) res.status(500).json({ error: `Server xətası. Yenidən cəhd edin.${detail}` });
    })();
  });

  // Embeddable voice client for partner sites (viviinn → Vi talks with Flex's voice).
  app.get("/flex-voice.js", (_req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "public, max-age=300");
    res.type("application/javascript").sendFile(path.join(root, "flex-voice.js"));
  });

  // SEO: robots.txt + sitemap.xml (public pages only; the app itself lives behind login).
  const baseUrl = (req: express.Request) => config.appUrl || `${req.protocol}://${req.get("host")}`;
  app.get("/robots.txt", (req, res) => {
    res.type("text/plain").send(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /v1/\nDisallow: /pay\nSitemap: ${baseUrl(req)}/sitemap.xml\n`);
  });
  app.get("/sitemap.xml", (req, res) => {
    const b = baseUrl(req);
    const urls = ["/", "/pricing", ...LEGAL_DOCS.map((d) => `/${d.id}`)];
    res.type("application/xml").send(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${b}${u}</loc></url>`).join("")}</urlset>`
    );
  });

  // Public legal pages (no login) — link these in the Google OAuth consent screen / app stores.
  const md = new Marked({ gfm: true });
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  // Structured data with live plan prices (cached 10 min).
  let seoCache = { at: 0, tag: "" };
  const seoTag = async () => {
    if (Date.now() - seoCache.at < 600_000 && seoCache.tag) return seoCache.tag;
    let low = 0,
      high = 0;
    try {
      const paid = (await getBilling()).plans.filter((p) => p.enabled).map((p) => p.priceMonthUsd);
      low = Math.min(...paid, 0);
      high = Math.max(...paid, 0);
    } catch {
      /* db not ready — prices stay 0 */
    }
    seoCache = { at: Date.now(), tag: jsonLdTag(structuredData({ low, high })) };
    return seoCache.tag;
  };
  // IndexNow (Bing, Yandex, Seznam…): the key is public by design — it only proves we own the site.
  // On each production boot we tell them our public pages changed, so no Bing Webmaster login is needed.
  const INDEXNOW_KEY = "70c0c5c8c0050346a1994371c32fe18c";
  app.get(`/${INDEXNOW_KEY}.txt`, (_req, res) => res.type("text/plain").send(INDEXNOW_KEY));
  if (config.isProd && config.appUrl) {
    setTimeout(() => {
      const host = new URL(config.appUrl).host;
      fetch("https://api.indexnow.org/indexnow", {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({
          host,
          key: INDEXNOW_KEY,
          keyLocation: `${config.appUrl}/${INDEXNOW_KEY}.txt`,
          urlList: ["/", "/pricing", ...LEGAL_DOCS.map((d) => `/${d.id}`), "/llms.txt"].map((u) => `${config.appUrl}${u}`),
        }),
        signal: AbortSignal.timeout(15_000),
      })
        .then((r) => console.log(`[indexnow] ${r.status}`))
        .catch((e) => console.warn("[indexnow]", (e as Error).message));
    }, 60_000); // after the new version is live
  }

  app.get("/llms.txt", (_req, res) => {
    res.setHeader("Cache-Control", "public, max-age=300");
    res.type("text/plain").send(llmsTxt());
  });

  // Public pricing page (no login, no JavaScript) — for customers, search engines and the payment provider's website review.
  app.get("/pricing", async (req, res) => {
    const lang = req.query.lang === "en" ? "en" : "az";
    const b = await getBilling().catch(() => null);
    const en = lang === "en";
    const pr = getSettings().pricing;
    const usd = (n: number) => (n > 0 ? `$${n}` : en ? "Free" : "Pulsuz");
    const rows = (b?.plans ?? [])
      .filter((p) => p.enabled)
      .map(
        (p) =>
          `| **${p.name}** | ${usd(p.priceMonthUsd)}${p.priceMonthUsd ? (en ? " / month" : " / ay") : ""} | ${p.priceYearUsd ? `$${p.priceYearUsd}${en ? " / year" : " / il"}` : "—"} | ${p.monthlyCredits} |`
      )
      .join("\n");
    const packs = (b?.packs ?? []).filter((p) => p.enabled).map((p) => `| ${p.credits} ${en ? "credits" : "kredit"} | $${p.priceUsd} |`).join("\n");
    const body = en
      ? `Flex is an AI assistant: chat, images, short videos, code and document analysis. Start free; upgrade any time.\n\n## Plans\n\n| Plan | Monthly | Yearly | Credits / month |\n|---|---|---|---|\n${rows}\n\nCredits are used for images (${pr.imageCreditCost} credits each) and videos (${pr.videoCreditCost} credits per 5 seconds). Chat has rolling 5-hour and weekly usage limits that grow with the plan. Paid plans renew automatically and can be cancelled at any time in Settings.\n\n## Credit packs (one-time)\n\n| Pack | Price |\n|---|---|\n${packs}\n\nPrices are in USD; local taxes (VAT) may be added at checkout. Payments are processed by Creem (creem.io), our Merchant of Record. See the [Refund policy](/refund-policy?lang=en) and [Terms](/terms?lang=en).\n\n[Start free →](/)`
      : `Flex süni intellekt köməkçisidir: söhbət, şəkil, qısa video, kod və sənəd təhlili. Pulsuz başlayın, istədiyiniz vaxt keçin.\n\n## Planlar\n\n| Plan | Aylıq | İllik | Kredit / ay |\n|---|---|---|---|\n${rows}\n\nKreditlər şəkil (hər biri ${pr.imageCreditCost} kredit) və video (hər 5 saniyəsi ${pr.videoCreditCost} kredit) üçün istifadə olunur. Söhbətin 5 saatlıq və həftəlik istifadə limitləri plana görə artır. Pullu planlar avtomatik yenilənir və istənilən vaxt Ayarlardan ləğv edilə bilər.\n\n## Kredit paketləri (birdəfəlik)\n\n| Paket | Qiymət |\n|---|---|\n${packs}\n\nQiymətlər ABŞ dolları ilədir; ödəniş zamanı yerli vergi (ƏDV) əlavə oluna bilər. Ödənişləri satıcı (Merchant of Record) kimi Creem (creem.io) emal edir. [Geri qaytarma siyasəti](/refund-policy) və [Şərtlər](/terms).\n\n[Pulsuz başla →](/)`;
    const title = en ? "Pricing" : "Qiymətlər";
    const other = en ? `<a href="/pricing">Azərbaycanca</a>` : `<a href="/pricing?lang=en">English</a>`;
    res.setHeader("Cache-Control", "public, max-age=600");
    res.type("html").send(`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · ${LEGAL.product}</title><link rel="icon" href="/favicon.svg"><link rel="canonical" href="${baseUrl(req)}/pricing${en ? "?lang=en" : ""}">
<meta name="description" content="${en ? "Flex plans and prices: Free, Plus, Pro, Max and Ultra, plus one-time credit packs." : "Flex planları və qiymətləri: Free, Plus, Pro, Max, Ultra və birdəfəlik kredit paketləri."}">
<style>
:root{color-scheme:light dark;--bg:#fafafa;--text:#1c1c1e;--muted:#6e6e75;--border:#e5e5e8}
@media(prefers-color-scheme:dark){:root{--bg:#262624;--text:#f5f4ef;--muted:#a6a39a;--border:#3a3936}}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif}
main{max-width:760px;margin:0 auto;padding:28px 20px 64px}
header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:18px}
.brand{display:flex;align-items:center;gap:8px;font-weight:600;color:inherit;text-decoration:none}
h1{font:400 32px/1.2 Georgia,"Source Serif 4",serif;margin:0 0 12px}h2{font-size:18px;margin:30px 0 8px}
a{color:inherit}table{border-collapse:collapse;width:100%;font-size:14px}td,th{border-bottom:1px solid var(--border);padding:8px 6px;text-align:left}
header>a:last-child{color:var(--muted);font-size:14px}
</style></head><body><main>
<header><a class="brand" href="/"><img src="/favicon.svg" width="24" height="24" alt="">${LEGAL.product}</a>${other}</header>
<h1>${title}</h1>
${md.parse(body) as string}
</main></body></html>`);
  });

  app.get(LEGAL_DOCS.map((d) => `/${d.id}`), async (req, res) => {
    const doc = getLegalDoc(req.path.slice(1))!;
    const lang = req.query.lang === "en" ? "en" : "az";
    const nav = LEGAL_DOCS.map((d) => `<a href="/${d.id}${lang === "en" ? "?lang=en" : ""}"${d.id === doc.id ? ' class="on"' : ""}>${esc(d.title[lang])}</a>`).join("");
    const other = lang === "en" ? `<a href="/${doc.id}">Azərbaycanca</a>` : `<a href="/${doc.id}?lang=en">English</a>`;
    res.setHeader("Cache-Control", "public, max-age=600");
    res.type("html").send(`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(doc.title[lang])} · ${LEGAL.product}</title><link rel="icon" href="/favicon.svg">
<link rel="canonical" href="${baseUrl(req)}/${doc.id}${lang === "en" ? "?lang=en" : ""}"><meta name="description" content="${esc(doc.summary[lang])}">
${doc.id === "about" ? await seoTag() : ""}
<style>
:root{color-scheme:light dark;--bg:#fafafa;--text:#1c1c1e;--muted:#6e6e75;--border:#e5e5e8}
@media(prefers-color-scheme:dark){:root{--bg:#262624;--text:#f5f4ef;--muted:#a6a39a;--border:#3a3936}}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif}
main{max-width:720px;margin:0 auto;padding:28px 20px 64px}
header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:18px}
.brand{display:flex;align-items:center;gap:8px;font-weight:600;color:inherit;text-decoration:none}
nav{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:24px}
nav a{padding:5px 11px;border:1px solid var(--border);border-radius:999px;color:var(--muted);text-decoration:none;font-size:13px}
nav a.on{color:var(--text);border-color:var(--text)}
h1{font:400 32px/1.2 Georgia,"Source Serif 4",serif;margin:0 0 4px}
h2{font-size:18px;margin:30px 0 8px}.date{color:var(--muted);font-size:14px;margin-bottom:20px}
a{color:inherit}table{border-collapse:collapse;width:100%;font-size:14px}td,th{border-bottom:1px solid var(--border);padding:8px 6px;text-align:left}
header>a:last-child{color:var(--muted);font-size:14px}
</style></head><body><main>
<header><a class="brand" href="/"><img src="/favicon.svg" width="24" height="24" alt="">${LEGAL.product}</a>${other}</header>
<nav>${nav}</nav>
<h1>${esc(doc.title[lang])}</h1><div class="date">${lang === "en" ? "Last updated" : "Son yenilənmə"}: ${LEGAL.updated[lang]}</div>
${md.parse(doc.body[lang]) as string}
</main></body></html>`);
  });

  const server = http.createServer(app);
  attachLive(server);
  startTaskRunner();
  startGrowthJobs();
  // Translate new UI strings for languages already in use (2 min after boot, in the background).
  if (config.isProd) setTimeout(() => void warmTranslations(), 20_000);
  startAdminNotifyJobs();

  if (!config.isProd) {
    const { createServer } = await import("vite");
    const vite = await createServer({
      root,
      server: { middlewareMode: true, hmr: process.env.DISABLE_HMR !== "true" ? { server } : false },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const dist = path.join(root, "dist");
    for (const name of ROOT_ASSETS) {
      app.get(`/${name}`, (_req, res) =>
        res.sendFile(path.join(root, name), { maxAge: name === "manifest.webmanifest" || name === "sw.js" ? 0 : "1d" })
      );
    }
    if (fs.existsSync(dist)) {
      // index.html must never be cached: it points at the new hashed assets after every deploy,
      // so the home-screen app always picks up the latest version on the next launch.
      const noCache = (res: Response) => res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      app.use(
        express.static(dist, {
          index: false,
          maxAge: "1h",
          setHeaders: (res, file) => {
            if (file.endsWith(".html")) noCache(res as unknown as Response);
          },
        })
      );
      app.use("/assets", express.static(path.join(dist, "assets"), { immutable: true, maxAge: "1y" }));
      const indexHtml = fs.readFileSync(path.join(dist, "index.html"), "utf8");
      // Build id = the hashed main script name; the app compares it on resume and reloads itself after a deploy.
      const buildId = /<script[^>]*type="module"[^>]*src="([^"]+)"/.exec(indexHtml)?.[1] ?? "";
      app.get("/api/version", (_req, res) => {
        noCache(res);
        res.json({ build: buildId });
      });
      // The app uses #/ routes, so the only real page paths are "/" and shared chats "/s/<id>".
      // Anything else gets a proper 404 (good for SEO: no endless duplicate copies of the home page).
      const SPA_PATH = /^\/(?:index\.html)?$|^\/s\/[A-Za-z0-9_-]{10,40}\/?$/;
      app.get("*", async (req, res) => {
        noCache(res);
        if (!SPA_PATH.test(req.path)) return void res.status(404).type("html").send(NOT_FOUND_HTML);
        // iPhone takes the home-screen launch image from this HTML and picks it by the PHONE's light/dark mode.
        // The app stores its own theme in a tiny "flex_theme" cookie, so we hand iOS only that theme's images.
        const theme = /(?:^|;\s*)flex_theme=(dark|light|black)\b/.exec(String(req.headers.cookie ?? ""))?.[1];
        let html = indexHtml.replace("<!--SEO-->", await seoTag().catch(() => ""));
        if (theme) {
          html = html.replace(/(splash-[^"]+)-(?:dark|light|black)\.png/g, `$1-${theme}.png`);
          // Open in the theme the user picked, from the very first frame.
          html = html.replace('data-theme="dark">', theme === "black" ? 'data-theme="dark" data-oled="1">' : `data-theme="${theme}">`);
          const tc = theme === "light" ? "#FAFAFA" : theme === "black" ? "#000000" : "#1C1C1E";
          html = html.replace(/<meta name="theme-color" content="#[0-9A-Fa-f]{6}" media="[^"]*" \/>/g, `<meta name="theme-color" content="${tc}" />`);
        }
        res.type("html").send(html);
      });
    }
  }

  server.listen(config.port, "0.0.0.0", () => console.log(`Flex → http://localhost:${config.port}`));
  // Graceful deploys (owner 2026-12-22 'Load failed'): on SIGTERM stop taking new requests and let answers that are
  // still being written finish (up to ~110 s, Railway drainingSeconds = 120) before exiting.
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    server.close();
    const started = Date.now();
    const tick = () => {
      if (chatStreamsActive() === 0 || Date.now() - started > 110_000) process.exit(0);
      setTimeout(tick, 500);
    };
    tick();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  process.on("unhandledRejection", (err) => {
    console.error("[unhandledRejection]", err);
    recordError("process", err);
  });
  process.on("uncaughtException", (err) => {
    console.error("[uncaughtException]", err);
    recordError("crash", err);
    setTimeout(() => process.exit(1), 800); // let the report land; Railway restarts the service
  });
}

main().catch((err) => {
  console.error("Server başlamadı:", err);
  process.exit(1);
});
