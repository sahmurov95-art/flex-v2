import http from "http";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import { assertConfig, config } from "./server-config.ts";
import { migrate } from "./server-db.ts";
import { getSettings, loadSettings } from "./server-settings.ts";
import { authRouter } from "./server-auth.ts";
import { chatRouter } from "./server-chat.ts";
import { mediaRouter } from "./server-media.ts";
import { adminRouter } from "./server-admin.ts";
import { attachLive } from "./server-live.ts";
import { HttpError } from "./server-http.ts";
import { v1Router } from "./server-v1.ts";
import { recordError } from "./server-system.ts";

// Flat layout: every file lives in the project root.
const root = path.dirname(fileURLToPath(import.meta.url));
const ROOT_ASSETS = ["favicon.svg", "manifest.webmanifest", "icon-192.png", "icon-512.png", "apple-touch-icon.png"];

async function main() {
  assertConfig();
  await migrate();
  await loadSettings();

  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    next();
  });
  // Public server-to-server API (/health, /v1/chat) — own parser, limits and error format.
  app.use(v1Router());

  app.use("/api", express.json({ limit: "12mb" }));

  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  app.get("/api/config", (_req, res) => {
    const s = getSettings();
    res.json({
      googleAuth: Boolean(config.googleClientId && config.googleClientSecret),
      studioImages: Boolean(config.falKey) && s.engines.imageStudio,
      runwayVideo: Boolean(config.runwayKey) && s.engines.videoRunway,
      pricing: s.pricing,
      engines: s.engines,
      announcement: s.announcement.enabled && s.announcement.text ? s.announcement.text : null,
      version: (process.env.RAILWAY_GIT_COMMIT_SHA || "dev").slice(0, 7),
    });
  });

  app.use("/api/auth", authRouter());
  app.use("/api/admin", adminRouter());
  app.use("/api", mediaRouter());
  app.use("/api", chatRouter());
  app.use("/api", (_req, res) => res.status(404).json({ error: "Tapılmadı." }));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }
    console.error("[server]", err);
    recordError("server", err);
    if (!res.headersSent) res.status(500).json({ error: "Server xətası. Yenidən cəhd edin." });
  });

  const server = http.createServer(app);
  attachLive(server);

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
        res.sendFile(path.join(root, name), { maxAge: name === "manifest.webmanifest" ? 0 : "1d" })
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
      app.get("*", (_req, res) => {
        noCache(res);
        res.sendFile(path.join(dist, "index.html"));
      });
    }
  }

  server.listen(config.port, "0.0.0.0", () => console.log(`Flex → http://localhost:${config.port}`));
}

main().catch((err) => {
  console.error("Server başlamadı:", err);
  process.exit(1);
});
