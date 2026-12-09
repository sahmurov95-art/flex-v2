/**
 * Notifications: an in-app list + Web Push to the phone/computer (works for the iPhone home-screen app too).
 *
 * Pushes carry no payload (so no payload encryption is needed): the service worker wakes up, asks
 * /api/push/pending which notifications are waiting for its subscription, and shows them.
 * VAPID keys come from VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY, or are generated once and kept in the DB.
 */
import express from "express";
import type { Router } from "express";
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "crypto";
import type { KeyObject } from "crypto";
import { requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { one, q } from "./server-db.ts";
import { ah, HttpError, rateLimit } from "./server-http.ts";
import { config } from "./server-config.ts";

interface Vapid {
  publicKey: string; // base64url, uncompressed P-256 point (65 bytes)
  privateKey: KeyObject;
}
let vapid: Vapid | null = null;

const b64u = (b: Buffer) => b.toString("base64url");

async function getVapid(): Promise<Vapid> {
  if (vapid) return vapid;
  const envPub = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPriv = process.env.VAPID_PRIVATE_KEY?.trim();
  let jwk: { x: string; y: string; d: string } | null = null;
  if (envPub && envPriv) {
    const raw = Buffer.from(envPub, "base64url");
    jwk = { x: b64u(raw.subarray(1, 33)), y: b64u(raw.subarray(33, 65)), d: envPriv };
  } else {
    const row = await one<{ value: { x: string; y: string; d: string } }>("select value from settings where key = 'vapid'");
    if (row?.value?.d) jwk = row.value;
    else {
      const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      const j = privateKey.export({ format: "jwk" }) as { x: string; y: string; d: string };
      jwk = { x: j.x, y: j.y, d: j.d };
      await q("insert into settings (key, value) values ('vapid', $1) on conflict (key) do nothing", [JSON.stringify(jwk)]);
      // Another instance may have won the race: re-read.
      const again = await one<{ value: { x: string; y: string; d: string } }>("select value from settings where key = 'vapid'");
      if (again?.value?.d) jwk = again.value;
    }
  }
  const privateKey = createPrivateKey({ key: { kty: "EC", crv: "P-256", ...jwk }, format: "jwk" });
  const pub = createPublicKey(privateKey).export({ format: "jwk" }) as { x: string; y: string };
  const publicKey = b64u(Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, "base64url"), Buffer.from(pub.y, "base64url")]));
  vapid = { publicKey, privateKey };
  return vapid;
}

function vapidJwt(endpoint: string, key: KeyObject): string {
  const aud = new URL(endpoint).origin;
  const header = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(
    Buffer.from(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: `mailto:${process.env.VAPID_CONTACT || "support@flexmind.app"}` }))
  );
  const sig = sign("sha256", Buffer.from(`${header}.${claims}`), { key, dsaEncoding: "ieee-p1363" });
  return `${header}.${claims}.${b64u(sig)}`;
}

async function pushTo(endpoint: string): Promise<boolean> {
  const v = await getVapid();
  try {
    const r = await fetch(endpoint, {
      method: "POST",
      headers: { TTL: "86400", Urgency: "normal", Authorization: `vapid t=${vapidJwt(endpoint, v.privateKey)}, k=${v.publicKey}`, "Content-Length": "0" },
      signal: AbortSignal.timeout(10_000),
    });
    if (r.status === 404 || r.status === 410) {
      await q("delete from push_subscriptions where endpoint = $1", [endpoint]);
      return false;
    }
    if (!r.ok) console.warn(`[push] ${r.status} from ${new URL(endpoint).host}`);
    return r.ok;
  } catch (err) {
    console.warn("[push] send failed:", (err as Error).message);
    return false;
  }
}

/** Saves a notification for the user and wakes their devices. Never throws. */
export async function notify(userId: string, title: string, body: string, url = "/"): Promise<void> {
  try {
    await q("insert into notifications (user_id, title, body, url) values ($1, $2, $3, $4)", [userId, title.slice(0, 120), body.slice(0, 300), url.slice(0, 300)]);
    const subs = await q<{ endpoint: string }>("select endpoint from push_subscriptions where user_id = $1", [userId]);
    await Promise.all(subs.map((s) => pushTo(s.endpoint)));
  } catch (err) {
    console.warn("[push] notify failed:", (err as Error).message);
  }
}

const isPushEndpoint = (s: unknown): s is string => {
  if (typeof s !== "string" || s.length > 1000) return false;
  try {
    const u = new URL(s);
    return u.protocol === "https:";
  } catch {
    return false;
  }
};

export function pushRouter(): Router {
  const r = express.Router();
  const pendingLimit = rateLimit({ windowMs: 60_000, max: 30, key: (req) => `push:${req.ip}` });

  r.get(
    "/key",
    ah(async (_req, res) => {
      res.json({ publicKey: (await getVapid()).publicKey });
    })
  );

  r.post(
    "/subscribe",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const endpoint = req.body?.endpoint;
      if (!isPushEndpoint(endpoint)) throw new HttpError(400, "Yanlış abunəlik.");
      await q(
        `insert into push_subscriptions (user_id, endpoint) values ($1, $2)
         on conflict (endpoint) do update set user_id = excluded.user_id`,
        [req.user!.id, endpoint]
      );
      res.json({ ok: true });
    })
  );

  r.delete(
    "/subscribe",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      await q("delete from push_subscriptions where user_id = $1 and endpoint = $2", [req.user!.id, String(req.body?.endpoint ?? "")]);
      res.json({ ok: true });
    })
  );

  // Called by the service worker (no token there): the subscription endpoint itself identifies the device.
  r.post(
    "/pending",
    pendingLimit,
    ah(async (req, res) => {
      const endpoint = req.body?.endpoint;
      if (!isPushEndpoint(endpoint)) return res.json({ items: [] });
      const sub = await one<{ user_id: string; email: string }>("select s.user_id, u.email from push_subscriptions s join users u on u.id = s.user_id where s.endpoint = $1", [endpoint]);
      if (!sub) return res.json({ items: [] });
      // Home-screen icon number for admins: new support messages.
      const isAdmin = config.adminEmails.includes(String(sub.email).toLowerCase());
      const badge = isAdmin ? Number((await one<{ n: string }>("select count(*)::text as n from support_messages where status = 'new'"))?.n ?? 0) : undefined;
      const items = await q<{ id: string; title: string; body: string; url: string }>(
        `update notifications set pushed_at = now()
          where id in (select id from notifications where user_id = $1 and pushed_at is null and created_at > now() - interval '2 days'
                       order by created_at desc limit 3)
          returning id, title, body, url`,
        [sub.user_id]
      );
      // Several devices/subscriptions of the same person (phone app + Safari + an old install) all get woken.
      // The first one takes the new items; the others repeat the latest one with the SAME id (= same tag), so
      // the phone replaces it quietly instead of ringing a second "Yeni bildiriş var".
      if (!items.length) {
        const recent = await q<{ id: string; title: string; body: string; url: string }>(
          `select id, title, body, url from notifications where user_id = $1 and created_at > now() - interval '3 minutes'
            order by created_at desc limit 1`,
          [sub.user_id]
        );
        return void res.json({ items: recent, badge, repeat: true });
      }
      res.json({ items, badge });
    })
  );

  r.post(
    "/test",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      await notify(req.user!.id, "Flex", "Bildirişlər işləyir ✓", "/");
      res.json({ ok: true });
    })
  );

  return r;
}
