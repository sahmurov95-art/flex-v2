/**
 * Team plan for companies.
 * The admin creates a team (owner e-mail, plan, seats, months) after the company pays — by invoice /
 * bank transfer, which is how most Azerbaijani businesses buy. The owner invites colleagues by link
 * (and e-mail when RESEND_API_KEY is set); every member gets the team's plan until the team's end date.
 * Self-serve: a signed-in user can also buy a team by card (Creem, seat-based monthly subscription; price per
 * seat = the plan's monthly price) — Settings → Komanda. Renewals extend the team (teams.sub_id).
 * Tables live in server-db.ts (teams, team_members, team_invites, users.team_id).
 */
import crypto from "node:crypto";
import express from "express";
import type { Router } from "express";
import { one, q } from "./server-db.ts";
import { ah, HttpError, UUID_RE } from "./server-http.ts";
import { requireAdmin, requireUser } from "./server-auth.ts";
import type { AuthedRequest, UserRow } from "./server-auth.ts";
import { getBilling, grantPlan } from "./server-billing.ts";
import { createCreemOrder, creemCheckout, creemConfigured, creemSetSeats, ensureCreemWallet } from "./server-creem.ts";
import { teamHooks } from "./server-teamhooks.ts";
import type { TeamOrder } from "./server-teamhooks.ts";
import type { PlanId } from "./server-billing.ts";
import { actionMail, emailConfigured, sendEmail } from "./server-email.ts";
import { config } from "./server-config.ts";

interface Team {
  id: string;
  name: string;
  owner_id: string;
  plan: PlanId;
  seats: number;
  until: string;
  created_at: string;
  sub_id?: string | null;
  provider?: string | null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const origin = (req: express.Request) => config.appUrl || `${req.protocol}://${req.get("host")}`;

async function teamOf(userId: string): Promise<Team | null> {
  return one<Team>("select t.* from teams t join team_members m on m.team_id = t.id where m.user_id = $1", [userId]);
}

/** Gives a user the team's plan (credits are added only when they join). */
async function applyTeamPlan(userId: string, t: Team, addCredits: boolean) {
  await grantPlan(userId, t.plan, new Date(t.until), { provider: "team", period: "team", addCredits });
  await q("update users set team_id = $1 where id = $2", [t.id, userId]);
}

/** Back to free — but only if the plan came from the team (a personal subscription stays). */
async function dropTeamPlan(userId: string) {
  await q(
    "update users set team_id = null, plan = case when plan_period = 'team' then 'free' else plan end, plan_until = case when plan_period = 'team' then null else plan_until end where id = $1",
    [userId]
  );
}

async function propagate(t: Team) {
  const members = await q<{ user_id: string }>("select user_id from team_members where team_id = $1", [t.id]);
  for (const m of members) await applyTeamPlan(m.user_id, t, false);
}

async function seatsUsed(teamId: string) {
  const [r] = await q<{ n: number }>(
    "select ((select count(*) from team_members where team_id = $1) + (select count(*) from team_invites where team_id = $1))::int as n",
    [teamId]
  );
  return r?.n ?? 0;
}

const MIN_SEATS = 2;
const MAX_SEATS = 100;

/** Paid team checkout → create the team (owner = buyer) or, if the buyer already owns one, add a month. */
async function fulfilTeamOrder(order: TeamOrder, extra?: { subId?: string }) {
  const plan = (order.item === "plus" ? "plus" : "pro") as PlanId;
  const seats = Math.max(MIN_SEATS, Math.min(MAX_SEATS, Math.round(Number(order.meta?.seats) || MIN_SEATS)));
  const name = String(order.meta?.name ?? "").trim().slice(0, 80) || "Komanda";
  const owned = await one<Team>("select * from teams where owner_id = $1", [order.user_id]);
  const until = new Date(Math.max(Date.now(), owned ? new Date(owned.until).getTime() : 0));
  until.setMonth(until.getMonth() + 1);
  if (owned) {
    const t = await one<Team>("update teams set plan = $1, seats = $2, until = $3, sub_id = coalesce($4, sub_id), provider = 'creem' where id = $5 returning *", [plan, seats, until.toISOString(), extra?.subId ?? null, owned.id]);
    await propagate(t!);
    return;
  }
  // The buyer may still be a member of someone else's team → leave it first.
  const other = await teamOf(order.user_id);
  if (other) await q("delete from team_members where team_id = $1 and user_id = $2", [other.id, order.user_id]);
  const t = await one<Team>(
    "insert into teams (name, owner_id, plan, seats, until, sub_id, provider) values ($1, $2, $3, $4, $5, $6, 'creem') returning *",
    [name, order.user_id, plan, seats, until.toISOString(), extra?.subId ?? null]
  );
  await q("insert into team_members (team_id, user_id, role) values ($1, $2, 'owner') on conflict do nothing", [t!.id, order.user_id]);
  await applyTeamPlan(order.user_id, t!, true);
}

/** Monthly renewal of a team subscription → extend the team to the new period end. */
async function renewTeam(subId: string, end: Date) {
  const t = await one<Team & { sub_id: string }>("select * from teams where sub_id = $1", [subId]);
  if (!t) return null;
  if (new Date(t.until).getTime() < end.getTime() - 86_400_000) {
    const u = await one<Team>("update teams set until = $1 where id = $2 returning *", [end.toISOString(), t.id]);
    await propagate(u!);
  }
  return { ownerId: t.owner_id, plan: t.plan };
}

export function teamsRouter(): Router {
  const r = express.Router();
  teamHooks.fulfil = fulfilTeamOrder;
  teamHooks.renew = renewTeam;

  // ---- Self-serve purchase (card, Creem) ----------------------------------

  /** What can be bought: plans with a seat price (= the plan's monthly price) — only when a product is set. */
  r.get(
    "/offer",
    ah(async (_req, res) => {
      const b = await getBilling();
      const plans = (["plus", "pro"] as const)
        .map((id) => {
          const p = b.plans.find((x) => x.id === id && x.enabled);
          const product = id === "plus" ? b.team.plusProduct : b.team.proProduct;
          return p && product ? { plan: id, name: p.name, seatUsd: p.priceMonthUsd } : null;
        })
        .filter(Boolean);
      res.json({ enabled: b.team.enabled && creemConfigured() && plans.length > 0, plans, minSeats: MIN_SEATS, maxSeats: MAX_SEATS });
    })
  );

  // Owner of a card-paid team changes the number of seats (Creem bills the difference with the next payment).
  r.post(
    "/seats",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const t = await one<Team>("select * from teams where owner_id = $1", [req.user!.id]);
      if (!t) throw new HttpError(404, "Komanda tapılmadı.");
      if (!t.sub_id) throw new HttpError(400, "Bu komanda hesab-faktura ilə ödənilib — yer sayını dəyişmək üçün bizə yazın.");
      const seats = Math.round(Number(req.body?.seats));
      if (!(seats >= MIN_SEATS && seats <= MAX_SEATS)) throw new HttpError(400, `Yer sayı ${MIN_SEATS}–${MAX_SEATS} olmalıdır.`);
      const used = await seatsUsed(t.id);
      if (seats < used) throw new HttpError(400, `İndi ${used} yer istifadədədir. Azaltmaq üçün əvvəl üzv və ya dəvət sil.`);
      if (seats === t.seats) return void res.json({ seats });
      if (!(await creemSetSeats(t.sub_id, seats))) throw new HttpError(502, "Ödəniş sistemi dəyişikliyi qəbul etmədi. Bir az sonra yenidən cəhd et.");
      await q("update teams set seats = $1 where id = $2", [seats, t.id]);
      res.json({ seats });
    })
  );

  r.post(
    "/checkout",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const b = await getBilling();
      if (!b.team.enabled || !creemConfigured()) throw new HttpError(503, "Komanda planını kartla almaq hələ aktiv deyil.");
      const planId = req.body?.plan === "plus" ? "plus" : "pro";
      const product = planId === "plus" ? b.team.plusProduct : b.team.proProduct;
      const plan = b.plans.find((x) => x.id === planId && x.enabled);
      if (!product || !plan) throw new HttpError(400, "Bu plan komanda üçün hələ satışda deyil.");
      const seats = Math.round(Number(req.body?.seats));
      if (!(seats >= MIN_SEATS && seats <= MAX_SEATS)) throw new HttpError(400, `Yer sayı ${MIN_SEATS}–${MAX_SEATS} olmalıdır.`);
      const name = String(req.body?.name ?? "").trim().slice(0, 80);
      if (!name) throw new HttpError(400, "Komandanın adını yazın.");
      const owned = await one<Team>("select * from teams where owner_id = $1", [req.user!.id]);
      if (owned && owned.sub_id) throw new HttpError(409, "Artıq komandanız var. Yer sayını dəyişmək üçün bizə yazın.");
      const total = Math.round(plan.priceMonthUsd * seats * 100) / 100;
      const orderId = await createCreemOrder(req.user!.id, "team", planId, "month", total, { name, seats });
      const { customerId } = await ensureCreemWallet(req.user!.id);
      const url = await creemCheckout({
        productId: product,
        orderId,
        email: req.user!.email,
        customerId,
        units: seats,
        successUrl: `${origin(req)}/#/settings/team?paid=1`,
        meta: { orderId, userId: req.user!.id, kind: "team", item: planId, period: "month", seats: String(seats) },
      });
      res.json({ url });
    })
  );

  // ---- Member / owner ------------------------------------------------------

  r.get(
    "/mine",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const t = await teamOf(req.user!.id);
      if (!t) return void res.json({ team: null });
      const isOwner = t.owner_id === req.user!.id;
      const members = await q(
        `select u.id, u.name, u.email, m.role, m.joined_at from team_members m join users u on u.id = m.user_id
         where m.team_id = $1 order by m.role desc, m.joined_at`,
        [t.id]
      );
      const invites = isOwner ? await q("select id, email, created_at from team_invites where team_id = $1 order by created_at desc", [t.id]) : [];
      res.json({ team: { id: t.id, name: t.name, plan: t.plan, seats: t.seats, until: t.until, card: Boolean(t.sub_id) }, isOwner, members, invites, seatsUsed: await seatsUsed(t.id) });
    })
  );

  r.post(
    "/invite",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const t = await teamOf(req.user!.id);
      if (!t || t.owner_id !== req.user!.id) throw new HttpError(403, "Yalnız komanda sahibi dəvət edə bilər.");
      const email = String(req.body?.email ?? "").trim().toLowerCase();
      if (!EMAIL_RE.test(email)) throw new HttpError(400, "Düzgün e-poçt ünvanı daxil edin.");
      if ((await seatsUsed(t.id)) >= t.seats) throw new HttpError(400, `Yer qalmayıb (${t.seats} nəfər). Daha çox yer üçün bizə yazın.`);
      const already = await one("select 1 from team_members m join users u on u.id = m.user_id where m.team_id = $1 and lower(u.email) = $2", [t.id, email]);
      if (already) throw new HttpError(409, "Bu şəxs artıq komandadadır.");
      const token = crypto.randomBytes(24).toString("base64url");
      await q(
        `insert into team_invites (team_id, email, token) values ($1, $2, $3)
         on conflict (team_id, email) do update set token = excluded.token, created_at = now()`,
        [t.id, email, token]
      );
      const link = `${origin(req)}/#/join/${token}`;
      let emailed = false;
      if (emailConfigured()) {
        const { html, text } = actionMail({
          lang: "az",
          title: `${t.name} səni Flex-ə dəvət edir`,
          body: `${req.user!.name} səni "${t.name}" komandasına dəvət etdi. Qoşulanda Flex ${t.plan === "pro" ? "Pro" : "Plus"} planı pulsuz aktiv olur.`,
          button: "Komandaya qoşul",
          url: link,
          foot: "Bu dəvəti gözləmirdinsə, məktuba fikir vermə.",
        });
        emailed = await sendEmail(email, `${t.name} — Flex komandasına dəvət`, text, html);
      }
      res.json({ link, emailed });
    })
  );

  r.delete(
    "/invite/:id",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const t = await teamOf(req.user!.id);
      if (!t || t.owner_id !== req.user!.id) throw new HttpError(403, "İcazə yoxdur.");
      await q("delete from team_invites where id = $1 and team_id = $2", [req.params.id, t.id]);
      res.json({ ok: true });
    })
  );

  r.delete(
    "/members/:userId",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const t = await teamOf(req.user!.id);
      if (!t || t.owner_id !== req.user!.id) throw new HttpError(403, "İcazə yoxdur.");
      if (req.params.userId === t.owner_id) throw new HttpError(400, "Sahib özünü silə bilməz.");
      const del = await one("delete from team_members where team_id = $1 and user_id = $2 returning user_id", [t.id, req.params.userId]);
      if (del) await dropTeamPlan(req.params.userId);
      res.json({ ok: true });
    })
  );

  r.post(
    "/leave",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const t = await teamOf(req.user!.id);
      if (!t) return void res.json({ ok: true });
      if (t.owner_id === req.user!.id) throw new HttpError(400, "Sahib komandadan çıxa bilməz. Bizə yazın.");
      await q("delete from team_members where team_id = $1 and user_id = $2", [t.id, req.user!.id]);
      await dropTeamPlan(req.user!.id);
      res.json({ ok: true });
    })
  );

  // ---- Joining by link -----------------------------------------------------

  r.get(
    "/join/:token",
    ah(async (req, res) => {
      const inv = await one<{ email: string; name: string; plan: string }>(
        "select i.email, t.name, t.plan from team_invites i join teams t on t.id = i.team_id where i.token = $1",
        [req.params.token]
      );
      if (!inv) throw new HttpError(404, "Dəvət tapılmadı və ya artıq istifadə olunub.");
      res.json({ team: inv.name, plan: inv.plan, email: inv.email });
    })
  );

  r.post(
    "/join/:token",
    requireUser,
    ah(async (req: AuthedRequest, res) => {
      const inv = await one<{ id: string; email: string; team_id: string }>("select id, email, team_id from team_invites where token = $1", [req.params.token]);
      if (!inv) throw new HttpError(404, "Dəvət tapılmadı və ya artıq istifadə olunub.");
      if (inv.email !== req.user!.email.toLowerCase())
        throw new HttpError(403, `Bu dəvət ${inv.email} üçündür. Həmin e-poçtla daxil olun.`);
      const current = await teamOf(req.user!.id);
      if (current && current.id !== inv.team_id) throw new HttpError(409, "Artıq başqa komandadasınız. Əvvəlcə ondan çıxın.");
      const t = await one<Team>("select * from teams where id = $1", [inv.team_id]);
      if (!t || new Date(t.until).getTime() < Date.now()) throw new HttpError(410, "Bu komandanın planının vaxtı bitib.");
      await q("insert into team_members (team_id, user_id, role) values ($1, $2, 'member') on conflict do nothing", [t.id, req.user!.id]);
      await q("delete from team_invites where id = $1", [inv.id]);
      await applyTeamPlan(req.user!.id, t, true);
      const user = await one<UserRow>("select * from users where id = $1", [req.user!.id]);
      res.json({ ok: true, team: t.name, credits: user?.credits });
    })
  );

  // ---- Admin ---------------------------------------------------------------

  r.get(
    "/admin",
    requireUser,
    requireAdmin,
    ah(async (_req, res) => {
      const teams = await q(
        `select t.*, u.email as owner_email,
           (select count(*) from team_members m where m.team_id = t.id)::int as members
         from teams t join users u on u.id = t.owner_id order by t.created_at desc`
      );
      res.json({ teams });
    })
  );

  r.post(
    "/admin",
    requireUser,
    requireAdmin,
    ah(async (req, res) => {
      const name = String(req.body?.name ?? "").trim().slice(0, 80);
      const ownerEmail = String(req.body?.ownerEmail ?? "").trim().toLowerCase();
      const plan = String(req.body?.plan ?? "pro") as PlanId;
      const seats = Math.round(Number(req.body?.seats));
      const months = Math.round(Number(req.body?.months));
      if (!name || !["plus", "pro"].includes(plan) || !(seats >= 2 && seats <= 500) || !(months >= 1 && months <= 36))
        throw new HttpError(400, "Ad, plan, 2–500 yer və 1–36 ay lazımdır.");
      const owner = await one<UserRow>("select * from users where lower(email) = $1", [ownerEmail]);
      if (!owner) throw new HttpError(404, "Sahib əvvəlcə Flex-də qeydiyyatdan keçməlidir.");
      if (await teamOf(owner.id)) throw new HttpError(409, "Bu istifadəçi artıq bir komandadadır.");
      const until = new Date();
      until.setMonth(until.getMonth() + months);
      const t = await one<Team>("insert into teams (name, owner_id, plan, seats, until) values ($1, $2, $3, $4, $5) returning *", [name, owner.id, plan, seats, until.toISOString()]);
      await q("insert into team_members (team_id, user_id, role) values ($1, $2, 'owner')", [t!.id, owner.id]);
      await applyTeamPlan(owner.id, t!, true);
      res.json({ team: t });
    })
  );

  r.patch(
    "/admin/:id",
    requireUser,
    requireAdmin,
    ah(async (req, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(400, "Yanlış id.");
      const t = await one<Team>("select * from teams where id = $1", [req.params.id]);
      if (!t) throw new HttpError(404, "Komanda tapılmadı.");
      const seats = req.body?.seats !== undefined ? Math.round(Number(req.body.seats)) : t.seats;
      const plan = (req.body?.plan ?? t.plan) as PlanId;
      const addMonths = Math.round(Number(req.body?.addMonths ?? 0));
      if (!(seats >= 2 && seats <= 500) || !["plus", "pro"].includes(plan) || !(addMonths >= 0 && addMonths <= 36)) throw new HttpError(400, "Yanlış dəyərlər.");
      const until = new Date(Math.max(Date.now(), new Date(t.until).getTime()));
      if (addMonths) until.setMonth(until.getMonth() + addMonths);
      const updated = await one<Team>("update teams set seats = $1, plan = $2, until = $3 where id = $4 returning *", [seats, plan, (addMonths ? until : new Date(t.until)).toISOString(), t.id]);
      await propagate(updated!);
      res.json({ team: updated });
    })
  );

  r.delete(
    "/admin/:id",
    requireUser,
    requireAdmin,
    ah(async (req, res) => {
      if (!UUID_RE.test(req.params.id)) throw new HttpError(400, "Yanlış id.");
      const members = await q<{ user_id: string }>("select user_id from team_members where team_id = $1", [req.params.id]);
      await q("delete from teams where id = $1", [req.params.id]);
      for (const m of members) await dropTeamPlan(m.user_id);
      res.json({ ok: true });
    })
  );

  return r;
}
