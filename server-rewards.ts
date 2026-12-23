/**
 * Creator rewards (owner 2026-12-22 'insanlar Flex videolarından qazansın — amma çox dəqiq, qazancımızdan getməsin').
 * Rewards are LOCAL credits only (no cash), paid from a hard monthly budget:
 *  • Remix — a paying user finishes a video with the same prompt as your live Lent post → +10 credits to you
 *    (they spent 150+ credits on it; one reward per remixer → creator per day).
 *  • Views — every 1000 FINISHED views of your post by different signed-in viewers (not you) → +20 credits.
 *  • Referral — a friend who signed up with your link makes a real payment and keeps it for 7 days → +100 credits.
 * Safety: every reward has a unique ref (reward_events.ref) so it can never be paid twice; per-creator cap
 * 300 credits / month and a global cap 3000 credits / month (worst case ≈ $0.016 × 3000 ≈ $48); admins neither
 * earn nor trigger rewards; values can be changed in settings key 'rewards' without a deploy.
 */
import crypto from "node:crypto";
import express from "express";
import type { Router } from "express";
import { requireUser } from "./server-auth.ts";
import type { AuthedRequest } from "./server-auth.ts";
import { isAdminEmail } from "./server-config.ts";
import { one, q } from "./server-db.ts";
import { ah, rateLimit } from "./server-http.ts";
import { notify } from "./server-push.ts";
import { recordError } from "./server-system.ts";

type Cfg = { on: boolean; remix: number; views1000: number; referral: number; userMonth: number; globalMonth: number; refHoldDays: number };
const DEFAULTS: Cfg = { on: true, remix: 10, views1000: 20, referral: 100, userMonth: 300, globalMonth: 3000, refHoldDays: 7 };

let cfgCache: { at: number; v: Cfg } | null = null;
export async function rewardCfg(): Promise<Cfg> {
  if (cfgCache && Date.now() - cfgCache.at < 60_000) return cfgCache.v;
  const row = await one<{ value: Partial<Cfg> }>(`select value from settings where key = 'rewards'`).catch(() => null);
  const v = { ...DEFAULTS, ...(row?.value ?? {}) };
  cfgCache = { at: Date.now(), v };
  return v;
}

async function isAdminUser(userId: string): Promise<boolean> {
  const u = await one<{ email: string | null }>(`select email from users where id = $1`, [userId]).catch(() => null);
  return Boolean(u?.email && isAdminEmail(u.email));
}

/**
 * Pay a reward once (unique ref), inside the per-user and global monthly caps. Returns the credits actually given
 * (may be less than asked when a cap is nearly full, 0 when full / disabled / already paid).
 */
export async function grantReward(userId: string, kind: "remix" | "views" | "referral", credits: number, ref: string, why: string): Promise<number> {
  try {
    const cfg = await rewardCfg();
    if (!cfg.on || credits <= 0 || (await isAdminUser(userId))) return 0;
    const [u] = await q<{ n: string }>(
      `select coalesce(sum(credits), 0)::text as n from reward_events where user_id = $1 and created_at >= date_trunc('month', now())`,
      [userId]
    );
    const [g] = await q<{ n: string }>(`select coalesce(sum(credits), 0)::text as n from reward_events where created_at >= date_trunc('month', now())`);
    const give = Math.min(credits, cfg.userMonth - Number(u?.n ?? 0), cfg.globalMonth - Number(g?.n ?? 0));
    if (give <= 0) return 0;
    const row = await one<{ id: string }>(
      `insert into reward_events (user_id, kind, credits, ref) values ($1, $2, $3, $4) on conflict (ref) do nothing returning id`,
      [userId, kind, give, ref]
    );
    if (!row) return 0; // already paid
    await q(`update users set credits = credits + $2 where id = $1`, [userId, give]);
    void notify(userId, `+${give} kredit`, why, "/#/explore").catch(() => {});
    return give;
  } catch (e) {
    recordError("mükafat", e);
    return 0;
  }
}

/** Called when a video job finishes: the same prompt as someone else's live post = a remix → reward the creator. */
export async function rewardRemix(remixerId: string, prompt: string, jobId: string): Promise<void> {
  const p = prompt.trim();
  if (p.length < 12 || (await isAdminUser(remixerId))) return; // admins generate for free — no reward from them
  const post = await one<{ owner_id: string; message_id: string }>(
    `select owner_id, message_id from showcase where status = 'live' and kind = 'video' and owner_id is not null and owner_id <> $1
       and btrim(prompt) = $2 order by created_at asc limit 1`,
    [remixerId, p]
  ).catch(() => null);
  if (!post) return;
  const cfg = await rewardCfg();
  // one reward per remixer → creator per day, whatever the number of videos
  const day = new Date().toISOString().slice(0, 10);
  await grantReward(post.owner_id, "remix", cfg.remix, `remix:${remixerId}:${post.owner_id}:${day}`, "Videonun promptu ilə yeni video düzəldildi.");
  void jobId;
}

/** Hourly: views milestones + matured referrals. */
async function sweep(): Promise<void> {
  const cfg = await rewardCfg();
  if (!cfg.on) return;
  // views: finished views by distinct signed-in viewers, not the creator; one reward per 1000
  const posts = await q<{ message_id: string; owner_id: string; n: number }>(
    `select s.message_id, s.owner_id, count(distinct v.viewer)::int as n
       from showcase s join feed_views v on v.message_id = s.message_id
      where s.status = 'live' and s.owner_id is not null and v.completed and v.viewer like 'u:%' and v.viewer <> 'u:' || s.owner_id::text
      group by s.message_id, s.owner_id having count(distinct v.viewer) >= 1000`
  );
  for (const p of posts) {
    const milestones = Math.floor(p.n / 1000);
    for (let m = 1; m <= milestones; m++) {
      await grantReward(p.owner_id, "views", cfg.views1000, `views:${p.message_id}:${m}`, `Videon ${m * 1000} tam baxışa çatdı.`);
    }
  }
  // referrals: friend's first real payment is ≥ hold days old and no refund/dispute since
  const refs = await q<{ id: string; referred_by: string }>(
    `select u.id, u.referred_by from users u
      where u.referred_by is not null
        and exists (select 1 from payments p where p.user_id = u.id and p.amount_cents > 0 and p.kind not in ('refund','dispute')
                     and p.created_at < now() - ($1 || ' days')::interval)
        and not exists (select 1 from payments p where p.user_id = u.id and p.kind in ('refund','dispute'))
        and not exists (select 1 from reward_events r where r.ref = 'ref:' || u.id::text)
      limit 200`,
    [String(cfg.refHoldDays)]
  );
  for (const r of refs) await grantReward(r.referred_by, "referral", cfg.referral, `ref:${r.id}`, "Dəvət etdiyin dost Flex planı aldı.");
}

export function startRewards(): void {
  const run = () => void sweep().catch((e) => recordError("mükafat", e));
  setTimeout(run, 5 * 60_000);
  setInterval(run, 60 * 60_000);
}

const codeOf = (userId: string) => crypto.createHash("sha256").update(`ref:${userId}`).digest("base64url").replace(/[^a-zA-Z0-9]/g, "").slice(0, 8);

export function rewardsRouter(): Router {
  const r = express.Router();
  const claimLimiter = rateLimit({ windowMs: 60_000, max: 5, key: (req) => `refclaim:${(req as AuthedRequest).user?.id ?? req.ip}` });

  // my invite link + what I earned this month
  r.get(
    "/me",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const uid = req.user!.id;
      let row = await one<{ ref_code: string | null }>(`select ref_code from users where id = $1`, [uid]);
      if (!row?.ref_code) {
        const code = codeOf(uid);
        await q(`update users set ref_code = $2 where id = $1 and ref_code is null`, [uid, code]).catch(() => {});
        row = { ref_code: code };
      }
      const cfg = await rewardCfg();
      const [m] = await q<{ n: string }>(`select coalesce(sum(credits), 0)::text as n from reward_events where user_id = $1 and created_at >= date_trunc('month', now())`, [uid]);
      const [f] = await q<{ n: string }>(`select count(*)::text as n from users where referred_by = $1`, [uid]);
      const recent = await q(`select kind, credits, created_at from reward_events where user_id = $1 order by created_at desc limit 10`, [uid]);
      res.json({ code: row.ref_code, month: Number(m?.n ?? 0), cap: cfg.userMonth, friends: Number(f?.n ?? 0), rules: { remix: cfg.remix, views1000: cfg.views1000, referral: cfg.referral }, on: cfg.on, recent });
    })
  );

  // a new account that arrived with ?ref=CODE — only within a day of sign-up, never yourself, only once
  r.post(
    "/claim",
    requireUser,
    claimLimiter,
    ah(async (req: AuthedRequest, res) => {
      const code = String(req.body?.code ?? "").replace(/[^a-zA-Z0-9]/g, "").slice(0, 16);
      if (!code) return void res.json({ ok: false });
      const owner = await one<{ id: string }>(`select id from users where ref_code = $1`, [code]);
      if (!owner || owner.id === req.user!.id) return void res.json({ ok: false });
      const done = await q(
        `update users set referred_by = $2 where id = $1 and referred_by is null and created_at > now() - interval '1 day' returning id`,
        [req.user!.id, owner.id]
      );
      res.json({ ok: done.length > 0 });
    })
  );
  return r;
}
