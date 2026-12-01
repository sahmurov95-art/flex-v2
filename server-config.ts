import "dotenv/config";
import crypto from "crypto";

const env = (name: string) => process.env[name]?.trim() || "";

export const config = {
  port: Number(process.env.PORT) || 3000,
  isProd: process.env.NODE_ENV === "production",
  appUrl: env("APP_URL").replace(/\/+$/, ""),
  databaseUrl: env("DATABASE_URL"),
  sessionSecret: env("AUTH_SESSION_SECRET"),
  geminiKey: env("GEMINI_API_KEY"),
  falKey: env("FAL_KEY"),
  runwayKey: env("RUNWAY_API_KEY") || env("RUNWAYML_API_SECRET"),
  googleClientId: env("GOOGLE_CLIENT_ID"),
  googleClientSecret: env("GOOGLE_CLIENT_SECRET"),
  adminEmails: env("ADMIN_EMAILS")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
};

/** Fails fast on missing production config instead of silently degrading. */
export function assertConfig(): void {
  const missing: string[] = [];
  if (!config.databaseUrl) missing.push("DATABASE_URL");
  if (!config.geminiKey) missing.push("GEMINI_API_KEY");

  if (!config.sessionSecret || config.sessionSecret.length < 32) {
    if (config.isProd) {
      missing.push("AUTH_SESSION_SECRET (min 32 simvol)");
    } else {
      config.sessionSecret = crypto.randomBytes(32).toString("hex");
      console.warn(
        "[config] AUTH_SESSION_SECRET yoxdur — müvəqqəti açar yaradıldı. Restartda sessiyalar silinəcək."
      );
    }
  }

  if (missing.length) {
    throw new Error(`Çatışmayan mühit dəyişənləri: ${missing.join(", ")}`);
  }
  if (config.adminEmails.length === 0) {
    console.warn("[config] ADMIN_EMAILS boşdur — admin paneli heç kimə açılmayacaq.");
  }
}

export const isAdminEmail = (email: string) =>
  config.adminEmails.includes(email.trim().toLowerCase());
