/**
 * Phone notifications for the owner (every admin in ADMIN_EMAILS with push turned on):
 *  - 💰 every sale (called from recordPayment)
 *  - 👤 new sign-ups (checked every 5 minutes; one combined notice when several arrive)
 *  - 🔔 a service payment due in 3 days / tomorrow / today / overdue (Admin → Xərclər subscriptions), once a day
 *  - 📊 morning summary at ~09:00 Baku: yesterday's sales, new users, active users, AI cost
 * State that must survive restarts (what was already sent) lives in settings key 'admin_notify'.
 */
import { config } from "./server-config.ts";
import { one, q } from "./server-db.ts";
import { notify } from "./server-push.ts";
import { aiCostBetween, paymentAlerts } from "./server-costs.ts";
import { financeReport } from "./server-finance.ts";

async function adminIds(): Promise<string[]> {
  if (!config.adminEmails.length) return [];
  return (await q<{ id: string }>("select id from users where lower(email) = any($1)", [config.adminEmails])).map((r) => r.id);
}

/**
 * Every owner notice has a type; Admin → Bu gün → 'Bildirişlər' switches each one (settings 'admin_notify_prefs',
 * all ON by default — owner 2026-12-25 'hər bir şeydə Flex mənə bildiriş göndərsin').
 */
export const NOTIFY_TYPES = ["sale", "refund", "cancel", "upgrade", "topup", "signup", "error", "support", "feed", "dues", "summary", "tax"] as const;
export type NotifyType = (typeof NOTIFY_TYPES)[number];
let prefsCache: { at: number; v: Partial<Record<NotifyType, boolean>> } | null = null;
export async function notifyPrefs(): Promise<Record<NotifyType, boolean>> {
  if (!prefsCache || Date.now() - prefsCache.at > 60_000) {
    const row = await one<{ value: Partial<Record<NotifyType, boolean>> }>("select value from settings where key = 'admin_notify_prefs'").catch(() => null);
    prefsCache = { at: Date.now(), v: row?.value ?? {} };
  }
  return Object.fromEntries(NOTIFY_TYPES.map((t) => [t, prefsCache!.v[t] !== false])) as Record<NotifyType, boolean>;
}
export async function setNotifyPrefs(v: Partial<Record<NotifyType, boolean>>): Promise<void> {
  const clean = Object.fromEntries(NOTIFY_TYPES.filter((t) => typeof v[t] === "boolean").map((t) => [t, v[t]]));
  await q(`insert into settings (key, value) values ('admin_notify_prefs', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(clean)]);
  prefsCache = null;
}
export async function notifyOn(type: NotifyType): Promise<boolean> {
  return (await notifyPrefs())[type];
}

export async function notifyAdmins(title: string, body: string, url = "/#/settings/admin", type?: NotifyType): Promise<void> {
  try {
    if (type && !(await notifyOn(type))) return;
    for (const id of await adminIds()) void notify(id, title, body, url);
  } catch (e) {
    console.warn("[admin-notify]", (e as Error).message);
  }
}

const money = (cents: number, cur: string) => {
  const v = (cents / 100).toFixed(2).replace(/\.00$/, "");
  return cur.toUpperCase() === "USD" ? `$${v}` : cur.toUpperCase() === "AZN" ? `${v} ₼` : `${v} ${cur.toUpperCase()}`;
};

const ITEM: Record<string, string> = { plus: "Plus plan", pro: "Pro plan", "team-plus": "Komanda Plus", "team-pro": "Komanda Pro" };

/** 💰 New sale — call only for a NEW payment (not a webhook retry). Never throws. */
export async function notifySale(p: { userId: string | null; provider: string; kind: string; item: string; amountCents: number; currency: string }) {
  try {
    if (config.adminEmails.length === 0) return;
    const u = p.userId ? await one<{ email: string }>("select email from users where id = $1", [p.userId]) : null;
    const what = p.kind === "pack" ? `${p.item.replace(/^c/, "")} kredit paketi` : ITEM[p.item] ?? p.item;
    await notifyAdmins(`💰 Yeni satış — ${money(p.amountCents, p.currency)}`, `${what}${u ? ` · ${u.email}` : ""} · ${p.provider}${p.kind === "pack" && /^auto:/.test(String((p as { ref?: string }).ref ?? "")) ? " · avtomatik artırma" : ""}`, "/#/settings/finance", "sale");
  } catch (e) {
    console.warn("[admin-notify] sale:", (e as Error).message);
  }
}

/** 💸 Refund / ⚠️ chargeback (negative payments row). */
export async function notifyRefund(p: { userId: string | null; kind: string; item: string; amountCents: number; currency: string }) {
  try {
    const u = p.userId ? await one<{ email: string }>("select email from users where id = $1", [p.userId]) : null;
    const dispute = p.kind === "dispute";
    await notifyAdmins(
      `${dispute ? "⚠️ Chargeback" : "💸 Geri ödəmə"} — ${money(Math.abs(p.amountCents), p.currency)}`,
      `${ITEM[p.item] ?? p.item}${u ? ` · ${u.email}` : ""} · plan bağlandı${dispute ? " · Creem panelində cavab ver" : ""}`,
      "/#/settings/finance",
      "refund"
    );
  } catch (e) {
    console.warn("[admin-notify] sale:", (e as Error).message);
  }
}

// ---- persisted state ---------------------------------------------------------------------------

interface State {
  usersSince?: string; // ISO time of the newest user already announced
  digestDay?: string; // YYYY-MM-DD (Baku) of the last morning summary
  dueSent?: Record<string, string>; // subscription id → "YYYY-MM-DD|days" already announced
  taxSent?: string; // "YYYY-MM-DD" of the last tax reminder
}

// ---- 🧾 quarterly tax declaration -----------------------------------------------------------------

/** Jan/Apr/Jul/Oct on the 10th, 17th and 20th (~10:00 Baku): declare the previous quarter by the 20th. */
async function checkTax(s: State) {
  const today = bakuDay();
  const [y, m, d] = today.split("-").map(Number);
  if (![1, 4, 7, 10].includes(m) || ![10, 17, 20].includes(d) || bakuHour() < 10 || s.taxSent === today) return;
  s.taxSent = today;
  const q = m === 1 ? 4 : (m - 1) / 3;
  const year = m === 1 ? y - 1 : y;
  const rep = await financeReport("quarter", year, q);
  const left = 20 - d;
  const when = left === 0 ? "bu gün son gündür" : `${left} gün qalıb`;
  await notifyAdmins(
    `🧾 Vergi bəyannaməsi — ${q}-ci rüb (${when})`,
    `Gəlir ${rep.tax.baseAzn.toFixed(2)} ₼ · vergi ≈ ${rep.tax.totalAzn.toFixed(2)} ₼ · son tarix 20.${String(m).padStart(2, "0")}.${y}`,
    "/#/settings/finance",
    "tax"
  );
}

async function getState(): Promise<State> {
  const row = await one<{ value: State }>("select value from settings where key = 'admin_notify'");
  return row?.value ?? {};
}
async function saveState(s: State) {
  await q(`insert into settings (key, value) values ('admin_notify', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(s)]);
}

const bakuDay = (d = new Date()) => new Date(d.getTime() + 4 * 3_600_000).toISOString().slice(0, 10);
const bakuHour = (d = new Date()) => new Date(d.getTime() + 4 * 3_600_000).getUTCHours();

// ---- 👤 new users -------------------------------------------------------------------------------

async function checkNewUsers(s: State) {
  const since = s.usersSince ?? new Date().toISOString();
  const rows = await q<{ email: string; created_at: string }>(
    "select email, created_at from users where created_at > $1 order by created_at limit 50",
    [since]
  );
  if (!s.usersSince) s.usersSince = since; // first run: start counting from now
  if (!rows.length) return;
  s.usersSince = new Date(rows[rows.length - 1].created_at).toISOString();
  const today = Number((await one<{ n: string }>("select count(*)::text as n from users where created_at >= (date_trunc('day', now() + interval '4 hours') - interval '4 hours')"))?.n ?? 0);
  if (rows.length === 1) await notifyAdmins(`👤 Yeni istifadəçi (bu gün ${today})`, rows[0].email, "/#/settings/admin", "signup");
  else await notifyAdmins(`👤 ${rows.length} yeni istifadəçi (bu gün ${today})`, rows.slice(0, 4).map((r) => r.email).join(", ") + (rows.length > 4 ? " …" : ""), "/#/settings/admin", "signup");
}

// ---- 🔔 service payments due --------------------------------------------------------------------

async function checkDue(s: State) {
  const { alerts } = await paymentAlerts();
  const day = bakuDay();
  s.dueSent ??= {};
  for (const a of alerts) {
    // Announce at 3 days, 1 day, the day itself, and every day while overdue — each once.
    if (!(a.days === 3 || a.days === 1 || a.days <= 0)) continue;
    const key = `${day}|${a.days}`;
    if (s.dueSent[a.id] === key) continue;
    s.dueSent[a.id] = key;
    const when = a.days > 1 ? `${a.days} gün sonra` : a.days === 1 ? "sabah" : a.days === 0 ? "bu gün" : `${-a.days} gün gecikib`;
    await notifyAdmins(`🔔 ${a.name}: $${a.amount} — ${when}`, a.method === "none" ? "Ödəniş üsulu qoşulmayıb — əllə ödə." : "Kartda kifayət qədər pul olsun.", "/#/settings/costs", "dues");
  }
}

// ---- 📊 morning summary --------------------------------------------------------------------------

async function morningDigest(s: State) {
  const today = bakuDay();
  if (s.digestDay === today || bakuHour() < 9) return;
  s.digestDay = today;
  // "Yesterday" in Baku time.
  const end = new Date(Date.parse(today + "T00:00:00Z") - 4 * 3_600_000);
  const start = new Date(end.getTime() - 86_400_000);
  const sales = await one<{ n: string; usd: string; azn: string }>(
    `select count(*)::text as n,
            coalesce(sum(amount_cents) filter (where upper(currency) = 'USD'), 0)::text as usd,
            coalesce(sum(amount_cents) filter (where upper(currency) = 'AZN'), 0)::text as azn
       from payments where created_at >= $1 and created_at < $2`,
    [start.toISOString(), end.toISOString()]
  );
  const users = await one<{ n: string }>("select count(*)::text as n from users where created_at >= $1 and created_at < $2", [start.toISOString(), end.toISOString()]);
  const active = await one<{ n: string }>(
    "select count(distinct user_id)::text as n from ai_usage where created_at >= $1 and created_at < $2 and user_id is not null",
    [start.toISOString(), end.toISOString()]
  );
  const cost = await aiCostBetween(start, end).catch(() => ({ total: 0 }));
  const inbox = await one<{ n: string }>("select count(*)::text as n from support_messages where status = 'new'");
  const n = Number(sales?.n ?? 0);
  const income = [Number(sales?.usd ?? 0) ? money(Number(sales!.usd), "USD") : "", Number(sales?.azn ?? 0) ? money(Number(sales!.azn), "AZN") : ""].filter(Boolean).join(" + ") || "$0";
  const parts = [
    `Satış: ${n} (${income})`,
    `Yeni istifadəçi: ${users?.n ?? 0}`,
    `Aktiv: ${active?.n ?? 0}`,
    `AI xərci: $${cost.total.toFixed(2)}`,
  ];
  if (Number(inbox?.n ?? 0)) parts.push(`Cavabsız müraciət: ${inbox!.n}`);
  await notifyAdmins("📊 Dünənki xülasə", parts.join(" · "), "/#/settings/admin", "summary");
}

// ---- scheduler ----------------------------------------------------------------------------------

let started = false;
let running = false;
export function startAdminNotifyJobs() {
  if (started || !config.isProd) return;
  started = true;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const s = await getState();
      await checkNewUsers(s).catch((e) => console.warn("[admin-notify] users:", (e as Error).message));
      await checkDue(s).catch((e) => console.warn("[admin-notify] due:", (e as Error).message));
      await checkTax(s).catch((e) => console.warn("[admin-notify] tax:", (e as Error).message));
      await morningDigest(s).catch((e) => console.warn("[admin-notify] digest:", (e as Error).message));
      await saveState(s);
    } catch (e) {
      console.warn("[admin-notify]", (e as Error).message);
    } finally {
      running = false;
    }
  };
  setTimeout(tick, 30_000);
  setInterval(tick, 5 * 60_000);
}
