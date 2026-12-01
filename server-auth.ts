import crypto from "crypto";
import type { Request, Response, NextFunction, Router } from "express";
import express from "express";
import { config, isAdminEmail } from "./server-config.ts";
import { one, q } from "./server-db.ts";
import { getSettings } from "./server-settings.ts";
import { ah, HttpError, rateLimit } from "./server-http.ts";
import { refillCredits } from "./server-billing.ts";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string | null;
  google_sub: string | null;
  avatar_url: string | null;
  credits: number;
  banned: boolean;
  created_at: string;
  plan?: string | null;
  plan_until?: string | null;
  plan_period?: string | null;
  plan_portal?: string | null;
  credits_refill_at?: string | null;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  credits: number;
  isAdmin: boolean;
  plan: string;
  planUntil: string | null;
  planPeriod: string | null;
  planPortal: string | null;
}

export interface AuthedRequest extends Request {
  user?: UserRow;
}

export const toPublicUser = (u: UserRow): PublicUser => ({
  id: u.id,
  email: u.email,
  name: u.name,
  avatarUrl: u.avatar_url,
  credits: u.credits,
  isAdmin: isAdminEmail(u.email),
  plan: isAdminEmail(u.email)
    ? "pro"
    : u.plan && u.plan !== "free" && u.plan_until && new Date(u.plan_until).getTime() > Date.now() ? u.plan : "free",
  planUntil: u.plan_until ?? null,
  planPeriod: u.plan_period ?? null,
  planPortal: u.plan_portal ?? null,
});

// ---------------------------------------------------------------------------
// Passwords & tokens
// ---------------------------------------------------------------------------

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(":");
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, "hex");
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function sign(purpose: string, payload: string): string {
  return crypto.createHmac("sha256", config.sessionSecret).update(`${purpose}:${payload}`).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function createSignedToken(purpose: string, data: Record<string, unknown>, ttlMs: number): string {
  const payload = Buffer.from(JSON.stringify({ ...data, exp: Date.now() + ttlMs })).toString("base64url");
  return `${payload}.${sign(purpose, payload)}`;
}

function readSignedToken<T>(purpose: string, token: string): (T & { exp: number }) | null {
  const [payload, sig] = token.split(".");
  if (!payload || !sig || !safeEqual(sig, sign(purpose, payload))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (typeof data.exp !== "number" || data.exp <= Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

const SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
export const createSession = (u: UserRow) => createSignedToken("session", { sub: u.id }, SESSION_TTL);

/** Resolves a bearer/session token to an active (non-banned) user. */
export async function userFromToken(token: string): Promise<UserRow | null> {
  const claims = readSignedToken<{ sub: string }>("session", token);
  if (!claims || typeof claims.sub !== "string") return null;
  const user = await one<UserRow>("select * from users where id = $1", [claims.sub]);
  if (!user || user.banned) return null;
  return user;
}

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------

export const requireUser = ah(async (req: AuthedRequest, _res: Response, next: NextFunction) => {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) throw new HttpError(401, "Daxil olmaq tələb olunur.", "UNAUTHENTICATED");
  const user = await userFromToken(token);
  if (!user) throw new HttpError(401, "Sessiya bitib. Yenidən daxil olun.", "UNAUTHENTICATED");
  req.user = user;
  next();
});

export function requireAdmin(req: AuthedRequest, _res: Response, next: NextFunction) {
  if (!req.user || !isAdminEmail(req.user.email)) {
    next(new HttpError(403, "Bu bölmə yalnız admin üçündür."));
    return;
  }
  next();
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function appOrigin(req: Request): string {
  if (config.appUrl) return config.appUrl;
  const proto = req.get("x-forwarded-proto")?.split(",")[0]?.trim() || req.protocol;
  return `${proto}://${req.get("host")}`;
}

/** One-time codes that hand a fresh session from the OAuth redirect back to the SPA. */
const pendingExchanges = new Map<string, { token: string; expiresAt: number }>();

const DISPOSABLE_DOMAINS = new Set([
  "mailinator.com", "guerrillamail.com", "guerrillamail.info", "sharklasers.com", "10minutemail.com", "temp-mail.org",
  "tempmail.com", "yopmail.com", "trashmail.com", "getnada.com", "dispostable.com", "maildrop.cc", "throwawaymail.com",
  "fakeinbox.com", "mintemail.com", "emailondeck.com", "tempail.com", "mohmal.com", "moakt.com", "spamgourmet.com",
]);

export function authRouter(): Router {
  const r = express.Router();
  const authLimiter = rateLimit({ windowMs: 15 * 60_000, max: 20, key: (req) => `auth:${req.ip}` });
  // Anti-abuse: each new account gets free starter credits, so cap successful e-mail sign-ups per IP per day.
  const SIGNUPS_PER_IP_DAY = 3;
  const signupsByIp = new Map<string, number[]>();
  const recentSignups = (ip: string) => {
    const since = Date.now() - 24 * 3600_000;
    const list = (signupsByIp.get(ip) ?? []).filter((t) => t > since);
    signupsByIp.set(ip, list);
    if (signupsByIp.size > 50_000) signupsByIp.clear();
    return list;
  };

  r.post(
    "/signup",
    authLimiter,
    ah(async (req, res) => {
      const email = String(req.body?.email ?? "").trim().toLowerCase();
      const password = String(req.body?.password ?? "");
      const name = String(req.body?.name ?? "").trim().slice(0, 80) || email.split("@")[0];

      if (!EMAIL_RE.test(email) || email.length > 160) throw new HttpError(400, "Düzgün e-poçt ünvanı daxil edin.");
      if (password.length < 8 || password.length > 128) throw new HttpError(400, "Şifrə 8–128 simvol olmalıdır.");

      const exists = await one("select 1 from users where email = $1", [email]);
      if (exists) throw new HttpError(409, "Bu e-poçtla hesab artıq var. Daxil olun.");
      const domain = email.split("@")[1] ?? "";
      if (DISPOSABLE_DOMAINS.has(domain)) throw new HttpError(400, "Müvəqqəti e-poçt ünvanları qəbul edilmir.");
      const ip = String(req.ip ?? "");
      if (recentSignups(ip).length >= SIGNUPS_PER_IP_DAY)
        throw new HttpError(429, "Bu şəbəkədən bu gün çox hesab yaradılıb. Sabah yenidən cəhd edin və ya Google ilə daxil olun.");

      const user = await one<UserRow>(
        `insert into users (email, name, password_hash, credits) values ($1, $2, $3, $4) returning *`,
        [email, name, hashPassword(password), getSettings().pricing.starterFreeCredits]
      );
      recentSignups(ip).push(Date.now());
      res.status(201).json({ token: createSession(user!), user: toPublicUser(user!) });
    })
  );

  r.post(
    "/login",
    authLimiter,
    ah(async (req, res) => {
      const email = String(req.body?.email ?? "").trim().toLowerCase();
      const password = String(req.body?.password ?? "");
      const user = await one<UserRow>("select * from users where email = $1", [email]);
      if (!user || !user.password_hash || !verifyPassword(password, user.password_hash)) {
        throw new HttpError(401, "E-poçt və ya şifrə yanlışdır.");
      }
      if (user.banned) throw new HttpError(403, "Bu hesab dayandırılıb.");
      res.json({ token: createSession(user), user: toPublicUser(user) });
    })
  );

  r.get(
    "/me",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      res.json({ user: toPublicUser(await refillCredits(req.user!)) });
    })
  );

  r.patch(
    "/me",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const name = String(req.body?.name ?? "").trim().slice(0, 80);
      if (!name) throw new HttpError(400, "Ad boş ola bilməz.");
      const user = await one<UserRow>("update users set name = $1 where id = $2 returning *", [name, req.user!.id]);
      res.json({ user: toPublicUser(user!) });
    })
  );

  // Permanent account deletion. Cascades to conversations, messages and media; usage stats keep no user link.
  r.delete(
    "/me",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const email = String(req.body?.email ?? "").trim().toLowerCase();
      if (email !== req.user!.email.toLowerCase()) throw new HttpError(400, "E-poçt uyğun gəlmir.");
      await q("delete from users where id = $1", [req.user!.id]);
      res.json({ ok: true });
    })
  );

  // Redirect-based Google OAuth: works inside iOS home-screen apps where popups break.
  r.get("/google/start", (req, res) => {
    if (!config.googleClientId || !config.googleClientSecret) {
      res.status(503).send("Google ilə giriş qurulmayıb.");
      return;
    }
    const state = createSignedToken("oauth", { n: crypto.randomBytes(12).toString("hex") }, 10 * 60_000);
    const params = new URLSearchParams({
      client_id: config.googleClientId,
      redirect_uri: `${appOrigin(req)}/api/auth/google/callback`,
      response_type: "code",
      scope: "openid email profile",
      prompt: "select_account",
      state,
    });
    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
  });

  r.get(
    "/google/callback",
    ah(async (req, res) => {
      const fail = (reason: string) => res.redirect(`/#auth_error=${encodeURIComponent(reason)}`);
      const code = typeof req.query.code === "string" ? req.query.code : "";
      const state = typeof req.query.state === "string" ? req.query.state : "";
      if (!code || !state || !readSignedToken("oauth", state)) return fail("Giriş təsdiqlənmədi.");

      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: config.googleClientId,
          client_secret: config.googleClientSecret,
          redirect_uri: `${appOrigin(req)}/api/auth/google/callback`,
          grant_type: "authorization_code",
        }),
      });
      if (!tokenRes.ok) return fail("Google ilə giriş alınmadı.");
      const { access_token } = (await tokenRes.json()) as { access_token?: string };
      if (!access_token) return fail("Google ilə giriş alınmadı.");

      const profileRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { Authorization: `Bearer ${access_token}` },
      });
      if (!profileRes.ok) return fail("Google profili yüklənmədi.");
      const p = (await profileRes.json()) as {
        sub?: string;
        email?: string;
        email_verified?: boolean;
        name?: string;
        picture?: string;
      };
      const email = (p.email || "").trim().toLowerCase();
      if (!email || !p.email_verified) return fail("Təsdiqlənmiş Google e-poçtu tələb olunur.");

      const avatar = p.picture && /^https:\/\//.test(p.picture) ? p.picture : null;
      const user = await one<UserRow>(
        `insert into users (email, name, google_sub, avatar_url, credits)
         values ($1, $2, $3, $4, $5)
         on conflict (email) do update
           set google_sub = excluded.google_sub,
               avatar_url = coalesce(excluded.avatar_url, users.avatar_url)
         returning *`,
        [email, (p.name || email.split("@")[0]).slice(0, 80), p.sub ?? null, avatar, getSettings().pricing.starterFreeCredits]
      );
      if (!user || user.banned) return fail("Bu hesab dayandırılıb.");

      const now = Date.now();
      for (const [k, v] of pendingExchanges) if (v.expiresAt <= now) pendingExchanges.delete(k);
      const exchange = crypto.randomBytes(24).toString("hex");
      pendingExchanges.set(exchange, { token: createSession(user), expiresAt: now + 60_000 });
      res.redirect(`/#auth_code=${exchange}`);
    })
  );

  r.post(
    "/google/exchange",
    authLimiter,
    ah(async (req, res) => {
      const code = String(req.body?.code ?? "");
      const entry = pendingExchanges.get(code);
      pendingExchanges.delete(code);
      if (!entry || entry.expiresAt <= Date.now()) throw new HttpError(401, "Giriş vaxtı bitdi. Yenidən cəhd edin.");
      const user = await userFromToken(entry.token);
      if (!user) throw new HttpError(401, "Giriş alınmadı.");
      res.json({ token: entry.token, user: toPublicUser(user) });
    })
  );

  return r;
}
