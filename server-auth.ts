import crypto from "crypto";
import type { Request, Response, NextFunction, Router } from "express";
import express from "express";
import { config, isAdminEmail } from "./server-config.ts";
import { one, q } from "./server-db.ts";
import { getSettings } from "./server-settings.ts";
import { ah, HttpError, rateLimit } from "./server-http.ts";
import { actionMail, emailConfigured, sendEmail } from "./server-email.ts";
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
  email_verified?: boolean;
  session_version?: number;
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
  emailVerified: boolean;
}

export interface AuthedRequest extends Request {
  user?: UserRow;
}

export const toPublicUser = (u: UserRow): PublicUser => ({
  id: u.id,
  email: u.email,
  name: u.name,
  avatarUrl: u.avatar_url,
  credits: u.credits + Number((u as { creem_credits?: number }).creem_credits ?? 0),
  isAdmin: isAdminEmail(u.email),
  plan: isAdminEmail(u.email)
    ? "pro"
    : u.plan && u.plan !== "free" && u.plan_until && new Date(u.plan_until).getTime() > Date.now() ? u.plan : "free",
  planUntil: u.plan_until ?? null,
  planPeriod: u.plan_period ?? null,
  planPortal: u.plan_portal ?? null,
  emailVerified: Boolean(u.email_verified || u.google_sub),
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
export const createSession = (u: UserRow) => createSignedToken("session", { sub: u.id, v: u.session_version ?? 0 }, SESSION_TTL);

/** Resolves a bearer/session token to an active (non-banned) user. */
export async function userFromToken(token: string): Promise<UserRow | null> {
  const claims = readSignedToken<{ sub: string; v?: number }>("session", token);
  if (!claims || typeof claims.sub !== "string") return null;
  const user = await one<UserRow>("select * from users where id = $1", [claims.sub]);
  if (!user || user.banned) return null;
  // A password reset bumps session_version and signs out every other device.
  if ((claims.v ?? 0) !== (user.session_version ?? 0)) return null;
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

// ---------------------------------------------------------------------------
// Password reset & e-mail confirmation
// ---------------------------------------------------------------------------

type MailLang = "az" | "en" | "tr" | "ru";
const mailLang = (v: unknown): MailLang => (v === "az" || v === "tr" || v === "ru" ? v : "en");
const MAIL = {
  reset: {
    az: { s: "Flex şifrəsini yenilə", t: "Şifrəni yenilə", b: "Flex hesabın üçün şifrə yeniləmə istənildi. Link 1 saat etibarlıdır.", btn: "Yeni şifrə qoy", f: "Bunu sən istəməmisənsə, məktuba fikir vermə — şifrən dəyişməyəcək." },
    en: { s: "Reset your Flex password", t: "Reset your password", b: "Someone asked to reset the password for your Flex account. The link works for 1 hour.", btn: "Set a new password", f: "If this wasn't you, ignore this email — your password stays the same." },
    tr: { s: "Flex şifreni sıfırla", t: "Şifreni sıfırla", b: "Flex hesabın için şifre sıfırlama istendi. Bağlantı 1 saat geçerli.", btn: "Yeni şifre belirle", f: "Bunu sen istemediysen bu e-postayı yok say — şifren değişmez." },
    ru: { s: "Сброс пароля Flex", t: "Сброс пароля", b: "Запрошен сброс пароля для вашего аккаунта Flex. Ссылка действует 1 час.", btn: "Задать новый пароль", f: "Если это были не вы, просто проигнорируйте письмо — пароль не изменится." },
  },
  verify: {
    az: { s: "E-poçtunu təsdiqlə — Flex", t: "Xoş gəldin!", b: "Flex hesabını aktivləşdirmək üçün e-poçt ünvanını təsdiqlə.", btn: "E-poçtu təsdiqlə", f: "Qeydiyyatdan keçməmisənsə, bu məktuba fikir vermə." },
    en: { s: "Confirm your email — Flex", t: "Welcome!", b: "Confirm your email address to finish setting up your Flex account.", btn: "Confirm email", f: "If you didn't sign up, you can ignore this email." },
    tr: { s: "E-postanı doğrula — Flex", t: "Hoş geldin!", b: "Flex hesabını tamamlamak için e-posta adresini doğrula.", btn: "E-postayı doğrula", f: "Kayıt olmadıysan bu e-postayı yok sayabilirsin." },
    ru: { s: "Подтвердите e-mail — Flex", t: "Добро пожаловать!", b: "Подтвердите адрес почты, чтобы завершить настройку аккаунта Flex.", btn: "Подтвердить e-mail", f: "Если вы не регистрировались, проигнорируйте письмо." },
  },
} as const;

/** Reset links die after one use: they carry a fingerprint of the current password hash. */
const pwFingerprint = (u: UserRow) => crypto.createHash("sha256").update(`${u.password_hash ?? ""}:${u.session_version ?? 0}`).digest("base64url").slice(0, 16);

async function sendVerifyMail(u: UserRow, origin: string, lang: MailLang) {
  const token = createSignedToken("verify", { sub: u.id, email: u.email }, 7 * 24 * 3600_000);
  const m = MAIL.verify[lang];
  const { html, text } = actionMail({ lang, title: m.t, body: m.b, button: m.btn, url: `${origin}/api/auth/verify?token=${token}`, foot: m.f });
  return sendEmail(u.email, m.s, text, html);
}

const MAIL_MAGIC = {
  az: { s: "Flex-ə daxil ol", t: "Daxil olmaq üçün link", b: "Flex-ə daxil olmaq üçün düyməyə bas. Link 15 dəqiqə etibarlıdır. Hesabın yoxdursa, avtomatik yaradılacaq.", btn: "Flex-ə daxil ol", f: "Bunu sən istəməmisənsə, məktuba fikir vermə." },
  en: { s: "Sign in to Flex", t: "Your sign-in link", b: "Tap the button to sign in to Flex. The link works for 15 minutes. If you don't have an account yet, one will be created.", btn: "Sign in to Flex", f: "If this wasn't you, ignore this email." },
  tr: { s: "Flex'e giriş yap", t: "Giriş bağlantın", b: "Flex'e giriş yapmak için butona dokun. Bağlantı 15 dakika geçerli. Hesabın yoksa otomatik oluşturulur.", btn: "Flex'e giriş yap", f: "Bunu sen istemediysen bu e-postayı yok say." },
  ru: { s: "Вход в Flex", t: "Ссылка для входа", b: "Нажмите кнопку, чтобы войти в Flex. Ссылка действует 15 минут. Если аккаунта нет, он будет создан.", btn: "Войти в Flex", f: "Если это были не вы, проигнорируйте письмо." },
} as const;

const env2 = (k: string) => process.env[k]?.trim() || "";
export const appleConfigured = () => Boolean(env2("APPLE_SERVICES_ID") && env2("APPLE_TEAM_ID") && env2("APPLE_KEY_ID") && env2("APPLE_PRIVATE_KEY"));
export const githubLoginConfigured = () => Boolean(env2("GITHUB_CLIENT_ID") && env2("GITHUB_CLIENT_SECRET"));

/** Apple's client_secret is a short-lived ES256 JWT signed with the .p8 key. */
function appleClientSecret(): string {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = b64({ alg: "ES256", kid: env2("APPLE_KEY_ID") });
  const body = b64({ iss: env2("APPLE_TEAM_ID"), iat: now, exp: now + 300, aud: "https://appleid.apple.com", sub: env2("APPLE_SERVICES_ID") });
  const pem = env2("APPLE_PRIVATE_KEY").replace(/\\n/g, "\n");
  const sig = crypto.sign("sha256", Buffer.from(`${head}.${body}`), { key: pem, dsaEncoding: "ieee-p1363" }).toString("base64url");
  return `${head}.${body}.${sig}`;
}

/** Creates or finds the user for a verified e-mail and hands a session to the app via a one-time code. */
async function upsertVerifiedUser(p: { email: string; name?: string | null; avatar: string | null; googleSub?: string | null }) {
  return one<UserRow>(
    `insert into users (email, name, google_sub, avatar_url, credits, email_verified)
     values ($1, $2, $3, $4, $5, true)
     on conflict (email) do update
       set google_sub = coalesce(excluded.google_sub, users.google_sub),
           avatar_url = coalesce(excluded.avatar_url, users.avatar_url),
           email_verified = true
     returning *`,
    [p.email, (p.name || p.email.split("@")[0]).slice(0, 80), p.googleSub ?? null, p.avatar, getSettings().pricing.starterFreeCredits]
  );
}

async function finishOAuth(
  res: Response,
  p: { email: string; name?: string | null; avatar: string | null; googleSub?: string | null },
  status = 302
) {
  const user = await upsertVerifiedUser(p);
  if (!user || user.banned) return void res.redirect(status, `/#auth_error=${encodeURIComponent("Bu hesab dayandırılıb.")}`);
  const now = Date.now();
  for (const [k, v] of pendingExchanges) if (v.expiresAt <= now) pendingExchanges.delete(k);
  const exchange = crypto.randomBytes(24).toString("hex");
  pendingExchanges.set(exchange, { token: createSession(user), expiresAt: now + 60_000 });
  res.redirect(status, `/#auth_code=${exchange}`);
}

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
      void sendVerifyMail(user!, appOrigin(req), mailLang(req.body?.lang));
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

  // Forgot password: always answers OK so nobody can probe which e-mails have accounts.
  const forgotByEmail = new Map<string, number[]>();
  r.post(
    "/forgot",
    authLimiter,
    ah(async (req, res) => {
      if (!emailConfigured()) throw new HttpError(503, "E-poçt xidməti hələ qoşulmayıb. support@flexmind.app ünvanına yazın.");
      const email = String(req.body?.email ?? "").trim().toLowerCase();
      if (!EMAIL_RE.test(email)) throw new HttpError(400, "Düzgün e-poçt ünvanı daxil edin.");
      const hour = Date.now() - 3600_000;
      const sent = (forgotByEmail.get(email) ?? []).filter((t) => t > hour);
      const user = await one<UserRow>("select * from users where email = $1", [email]);
      if (user && !user.banned && sent.length < 3) {
        sent.push(Date.now());
        forgotByEmail.set(email, sent);
        if (forgotByEmail.size > 20_000) forgotByEmail.clear();
        const token = createSignedToken("reset", { sub: user.id, fp: pwFingerprint(user) }, 3600_000);
        const lang = mailLang(req.body?.lang);
        const m = MAIL.reset[lang];
        const { html, text } = actionMail({ lang, title: m.t, body: m.b, button: m.btn, url: `${appOrigin(req)}/#/reset/${token}`, foot: m.f });
        await sendEmail(user.email, m.s, text, html);
      }
      res.json({ ok: true });
    })
  );

  r.post(
    "/reset",
    authLimiter,
    ah(async (req, res) => {
      const token = String(req.body?.token ?? "");
      const password = String(req.body?.password ?? "");
      if (password.length < 8 || password.length > 128) throw new HttpError(400, "Şifrə 8–128 simvol olmalıdır.");
      const claims = readSignedToken<{ sub: string; fp: string }>("reset", token);
      const user = claims ? await one<UserRow>("select * from users where id = $1", [claims.sub]) : null;
      if (!claims || !user || claims.fp !== pwFingerprint(user)) throw new HttpError(400, "Link etibarsızdır və ya vaxtı keçib. Yenisini istəyin.");
      if (user.banned) throw new HttpError(403, "Bu hesab dayandırılıb.");
      // Reaching this link proves the inbox, so the e-mail is confirmed too.
      const updated = await one<UserRow>(
        "update users set password_hash = $1, session_version = session_version + 1, email_verified = true where id = $2 returning *",
        [hashPassword(password), user.id]
      );
      res.json({ token: createSession(updated!), user: toPublicUser(updated!) });
    })
  );

  r.get(
    "/verify",
    ah(async (req, res) => {
      const claims = readSignedToken<{ sub: string; email: string }>("verify", String(req.query.token ?? ""));
      if (claims) await q("update users set email_verified = true where id = $1 and email = $2", [claims.sub, claims.email]);
      res.redirect(`/#/?verified=${claims ? 1 : 0}`);
    })
  );

  r.post(
    "/verify/resend",
    requireUser,
    authLimiter,
    ah(async (req: AuthedRequest, res) => {
      if (!emailConfigured()) throw new HttpError(503, "E-poçt xidməti hələ qoşulmayıb.");
      if (req.user!.email_verified) return void res.json({ ok: true });
      const ok = await sendVerifyMail(req.user!, appOrigin(req), mailLang(req.body?.lang));
      if (!ok) throw new HttpError(502, "Məktub göndərilmədi. Bir az sonra yenidən cəhd edin.");
      res.json({ ok: true });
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
      await finishOAuth(res, { email, name: p.name, avatar, googleSub: p.sub ?? null });
    })
  );

  // ---- GitHub sign-in (same OAuth app as the GitHub connector) ----
  const ghId = () => process.env.GITHUB_CLIENT_ID?.trim() || "";
  const ghSecret = () => process.env.GITHUB_CLIENT_SECRET?.trim() || "";
  r.get("/github/start", (req, res) => {
    if (!ghId() || !ghSecret()) return void res.status(503).send("GitHub ilə giriş qurulmayıb.");
    const state = createSignedToken("oauth", { n: crypto.randomBytes(12).toString("hex") }, 10 * 60_000);
    const params = new URLSearchParams({
      client_id: ghId(),
      redirect_uri: `${appOrigin(req)}/api/auth/github/callback`,
      scope: "read:user user:email",
      state,
      allow_signup: "true",
    });
    res.redirect(`https://github.com/login/oauth/authorize?${params}`);
  });

  r.get(
    "/github/callback",
    ah(async (req, res) => {
      const fail = (reason: string) => res.redirect(`/#auth_error=${encodeURIComponent(reason)}`);
      const code = typeof req.query.code === "string" ? req.query.code : "";
      const state = typeof req.query.state === "string" ? req.query.state : "";
      if (!code || !state || !readSignedToken("oauth", state)) return fail("Giriş təsdiqlənmədi.");
      const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ client_id: ghId(), client_secret: ghSecret(), code, redirect_uri: `${appOrigin(req)}/api/auth/github/callback` }),
      });
      const { access_token } = (await tokenRes.json().catch(() => ({}))) as { access_token?: string };
      if (!access_token) return fail("GitHub ilə giriş alınmadı.");
      const gh = { Authorization: `Bearer ${access_token}`, Accept: "application/vnd.github+json", "User-Agent": "Flex" };
      const [pr, er] = await Promise.all([fetch("https://api.github.com/user", { headers: gh }), fetch("https://api.github.com/user/emails", { headers: gh })]);
      const prof = (await pr.json().catch(() => ({}))) as { name?: string; login?: string; avatar_url?: string };
      const emails = (await er.json().catch(() => [])) as { email: string; primary: boolean; verified: boolean }[];
      const primary = Array.isArray(emails) ? emails.find((e) => e.primary && e.verified) ?? emails.find((e) => e.verified) : null;
      if (!primary) return fail("GitHub hesabında təsdiqlənmiş e-poçt tapılmadı.");
      await finishOAuth(res, { email: primary.email.toLowerCase(), name: prof.name || prof.login, avatar: prof.avatar_url ?? null });
    })
  );

  // ---- Sign in with Apple (web) ----
  // Needs APPLE_SERVICES_ID, APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY (.p8 contents) from developer.apple.com.
  r.get("/apple/start", (req, res) => {
    if (!appleConfigured()) return void res.status(503).send("Apple ilə giriş qurulmayıb.");
    const state = createSignedToken("oauth", { n: crypto.randomBytes(12).toString("hex") }, 10 * 60_000);
    const params = new URLSearchParams({
      client_id: env2("APPLE_SERVICES_ID"),
      redirect_uri: `${appOrigin(req)}/api/auth/apple/callback`,
      response_type: "code",
      response_mode: "form_post",
      scope: "name email",
      state,
    });
    res.redirect(`https://appleid.apple.com/auth/authorize?${params}`);
  });

  r.post(
    "/apple/callback",
    express.urlencoded({ extended: false, limit: "64kb" }),
    ah(async (req, res) => {
      const fail = (reason: string) => res.redirect(303, `/#auth_error=${encodeURIComponent(reason)}`);
      const code = String(req.body?.code ?? "");
      const state = String(req.body?.state ?? "");
      if (!code || !state || !readSignedToken("oauth", state)) return fail("Giriş təsdiqlənmədi.");
      const tokenRes = await fetch("https://appleid.apple.com/auth/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: env2("APPLE_SERVICES_ID"),
          client_secret: appleClientSecret(),
          code,
          grant_type: "authorization_code",
          redirect_uri: `${appOrigin(req)}/api/auth/apple/callback`,
        }),
      });
      const { id_token } = (await tokenRes.json().catch(() => ({}))) as { id_token?: string };
      if (!id_token) return fail("Apple ilə giriş alınmadı.");
      // The id_token comes straight from Apple's token endpoint over TLS, authenticated with our secret.
      let claims: { email?: string; email_verified?: boolean | string; aud?: string; iss?: string } = {};
      try {
        claims = JSON.parse(Buffer.from(id_token.split(".")[1], "base64url").toString("utf8"));
      } catch {
        return fail("Apple ilə giriş alınmadı.");
      }
      if (claims.iss !== "https://appleid.apple.com" || claims.aud !== env2("APPLE_SERVICES_ID")) return fail("Apple cavabı yoxlanılmadı.");
      const email = String(claims.email ?? "").toLowerCase();
      if (!email || !(claims.email_verified === true || claims.email_verified === "true")) return fail("Apple e-poçtu təsdiqlənməyib.");
      // Apple sends the name only on the very first sign-in, as JSON in the form body.
      let name = "";
      try {
        const u = JSON.parse(String(req.body?.user ?? "{}")) as { name?: { firstName?: string; lastName?: string } };
        name = [u.name?.firstName, u.name?.lastName].filter(Boolean).join(" ");
      } catch {
        /* no name */
      }
      await finishOAuth(res, { email, name, avatar: null }, 303);
    })
  );

  // ---- Magic link: sign in (or sign up) with just an e-mail ----
  const magicUsed = new Set<string>();
  r.post(
    "/magic",
    authLimiter,
    ah(async (req, res) => {
      if (!emailConfigured()) throw new HttpError(503, "E-poçt xidməti hələ qoşulmayıb.");
      const email = String(req.body?.email ?? "").trim().toLowerCase();
      if (!EMAIL_RE.test(email) || email.length > 160) throw new HttpError(400, "Düzgün e-poçt ünvanı daxil edin.");
      if (DISPOSABLE_DOMAINS.has(email.split("@")[1] ?? "")) throw new HttpError(400, "Müvəqqəti e-poçt ünvanları qəbul edilmir.");
      const hour = Date.now() - 3600_000;
      const sent = (forgotByEmail.get(`m:${email}`) ?? []).filter((t) => t > hour);
      if (sent.length < 4) {
        sent.push(Date.now());
        forgotByEmail.set(`m:${email}`, sent);
        const lang = mailLang(req.body?.lang);
        const token = createSignedToken("magic", { email, n: crypto.randomBytes(8).toString("hex"), ip: String(req.ip ?? "") }, 15 * 60_000);
        const m = MAIL_MAGIC[lang];
        const { html, text } = actionMail({ lang, title: m.t, body: m.b, button: m.btn, url: `${appOrigin(req)}/api/auth/magic?token=${token}`, foot: m.f });
        await sendEmail(email, m.s, text, html);
      }
      res.json({ ok: true });
    })
  );

  // The e-mail link only hands the token to the app; nothing is spent here.
  // Mail scanners (Outlook, corporate gateways) open links in advance but don't run JavaScript,
  // so the one-time link survives until the person actually opens it.
  r.get("/magic", (req, res) => {
    const token = String(req.query.token ?? "");
    res.redirect(`/#magic=${encodeURIComponent(token)}`);
  });

  r.post(
    "/magic/consume",
    authLimiter,
    ah(async (req, res) => {
      const claims = readSignedToken<{ email: string; n: string; ip: string }>("magic", String(req.body?.token ?? ""));
      if (!claims || magicUsed.has(claims.n)) throw new HttpError(400, "Link etibarsızdır və ya vaxtı keçib. Yenisini istəyin.");
      const exists = await one("select 1 from users where email = $1", [claims.email]);
      if (!exists && recentSignups(claims.ip).length >= SIGNUPS_PER_IP_DAY)
        throw new HttpError(429, "Bu şəbəkədən bu gün çox hesab yaradılıb. Sabah yenidən cəhd edin.");
      magicUsed.add(claims.n);
      if (magicUsed.size > 50_000) magicUsed.clear();
      if (!exists) recentSignups(claims.ip).push(Date.now());
      const user = await upsertVerifiedUser({ email: claims.email, name: null, avatar: null });
      if (!user || user.banned) throw new HttpError(403, "Bu hesab dayandırılıb.");
      res.json({ token: createSession(user), user: toPublicUser(user) });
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
