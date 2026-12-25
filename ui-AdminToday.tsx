import { AdminNotify } from "./ui-AdminNotify";
import { deliverFile } from "./lib-files";
import { useEffect, useState } from "react";
import { api, session } from "./lib-api";
import { IconAlert, IconChat, IconUser, IconWallet } from "./ui-Icons";

interface Costs {
  fixedMonthly: number;
  variableProjected: number;
  revenueMonth: number;
  alerts: unknown[];
  missing: unknown[];
}

const usd = (n: number) => `${n < 0 ? "−" : ""}$${Math.abs(n).toFixed(2)}`;

/** Admin command center: today at a glance. Every tile jumps to the tab that handles it. */
type UserStats = { active1?: number; active7?: number; active30?: number; paid?: number; freePool?: { spent: number; pool: number } };
export function AdminToday({ newToday, users, stats = {}, onNavigate }: { newToday: number; users: number; stats?: UserStats; onNavigate: (h: string) => void }) {
  const [costs, setCosts] = useState<Costs | null>(null);
  const [inbox, setInbox] = useState<number | null>(null);
  const [growth, setGrowth] = useState<{ day: string; visitors: number; signups: number }[] | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api<{ days: { day: string; visitors: number; signups: number }[] }>("/admin/growth").then((r) => setGrowth(r.days)).catch(() => {});
    api<Costs>("/admin/costs").then(setCosts).catch(() => {});
    api<{ unread?: number; items?: { status: string }[] }>("/support/admin")
      .then((r) => setInbox(r.unread ?? (r.items ?? []).filter((m) => m.status === "new").length))
      .catch(() => {});
  }, []);
  const spend = costs ? costs.fixedMonthly + costs.variableProjected : 0;
  const net = costs ? costs.revenueMonth - spend : 0;
  const alerts = costs ? costs.alerts.length + costs.missing.length : 0;
  const todayVisitors = growth?.[growth.length - 1]?.visitors ?? null;
  const maxBar = Math.max(1, ...(growth ?? []).map((d) => d.visitors));
  const week = (growth ?? []).slice(-7);
  const weekV = week.reduce((n, d) => n + d.visitors, 0);
  const weekS = week.reduce((n, d) => n + d.signups, 0);

  // Download a backup (accounts, plans, payments, teams, settings, finance — no chats or passwords).
  const backup = async (kind: "" | "chats" = "") => {
    setSaving(true);
    try {
      const t = session.token;
      const r = await fetch(kind ? "/api/admin/backup/chats" : "/api/admin/backup", { headers: t ? { Authorization: `Bearer ${t}` } : {} });
      if (!r.ok) throw new Error(String(r.status));
      await deliverFile(await r.blob(), kind ? `flex-chats-${new Date().toISOString().slice(0, 10)}.flexbk` : `flex-backup-${new Date().toISOString().slice(0, 10)}.json.gz`);
    } catch {
      alert("Ehtiyat nüsxə yüklənmədi.");
    } finally {
      setSaving(false);
    }
  };

  const tiles = [
    { icon: IconUser, label: "Ziyarətçi (bu gün)", value: todayVisitors === null ? "…" : String(todayVisitors), sub: `7 gün: ${weekV} ziyarətçi · ${weekS} qeydiyyat`, to: "/settings/admin" },
    { icon: IconUser, label: "İstifadəçilər (cəmi)", value: String(users), sub: `bu gün +${newToday} · ödənişli ${stats.paid ?? 0}`, to: "/settings/admin" },
    { icon: IconUser, label: "Aktiv istifadəçi (bu gün)", value: String(stats.active1 ?? 0), sub: `7 gün: ${stats.active7 ?? 0} · 30 gün: ${stats.active30 ?? 0}`, to: "/settings/admin" },
    ...(stats.freePool
      ? [
          {
            icon: IconWallet,
            label: "Pulsuz istifadəçilər (bu ay)",
            value: `$${stats.freePool.spent.toFixed(2)} / $${stats.freePool.pool}`,
            sub: stats.freePool.pool <= 0 ? "pulsuz rejim bağlıdır" : stats.freePool.spent >= stats.freePool.pool ? "büdcə doldu — pulsuz rejim ay sonuna qədər dayanıb" : `qalıb $${Math.max(0, stats.freePool.pool - stats.freePool.spent).toFixed(2)}`,
            to: "/settings/plans",
            tone: stats.freePool.spent >= stats.freePool.pool * 0.8 ? "warn" : "",
          },
        ]
      : []),
    { icon: IconWallet, label: "Bu ay gəlir", value: costs ? usd(costs.revenueMonth) : "…", sub: "Creem + kart satışları", to: "/settings/plans" },
    { icon: IconWallet, label: "Bu ay xərc (proqnoz)", value: costs ? usd(spend) : "…", sub: `xalis ${costs ? usd(net) : "…"}`, to: "/settings/costs", tone: costs && net < 0 ? "bad" : "" },
    { icon: IconChat, label: "Yeni müraciət", value: inbox === null ? "…" : String(inbox), sub: "dəstək qutusu", to: "/settings/inbox", tone: inbox ? "warn" : "" },
    { icon: IconAlert, label: "Xəbərdarlıq", value: costs ? String(alerts) : "…", sub: alerts ? "ödəniş / kart" : "hər şey qaydasındadır", to: "/settings/costs", tone: alerts ? "warn" : "" },
  ];
  return (
    <div className="today">
      <div className="today-title">Bu gün</div>
      <div className="today-grid">
        {tiles.map((x) => (
          <button key={x.label} className={`today-tile${x.tone ? ` ${x.tone}` : ""}`} onClick={() => onNavigate(x.to)}>
            <span className="today-label">
              <x.icon size={14} /> {x.label}
            </span>
            <span className="today-value">{x.value}</span>
            <span className="today-sub">{x.sub}</span>
          </button>
        ))}
      </div>
      {growth && (
        <div className="growth">
          <div className="growth-head">
            <span>Son 14 gün</span>
            <span className="growth-legend">
              <i className="v" /> ziyarətçi <i className="s" /> qeydiyyat
            </span>
          </div>
          <div className="growth-bars">
            {growth.map((d) => (
              <div key={d.day} className="growth-col" title={`${d.day}: ${d.visitors} ziyarətçi, ${d.signups} qeydiyyat`}>
                <div className="bar v" style={{ height: `calc((100% - 20px) * ${d.visitors / maxBar})` }} />
                <div className="bar s" style={{ height: `calc((100% - 20px) * ${Math.min(d.signups, d.visitors || d.signups) / maxBar})` }} />
                <span className="growth-day">{d.day.slice(8)}</span>
              </div>
            ))}
          </div>
          <p className="growth-note">Kukisiz, anonim sayılır: botlar sayılmır.</p>
        </div>
      )}
      <button className="btn btn-secondary backup-btn" disabled={saving} onClick={() => backup()}>
        {saving ? <span className="spinner xs" /> : "⬇︎"} Ehtiyat nüsxəni yüklə
      </button>
      <p className="growth-note">Hesablar, planlar, ödənişlər, komandalar, ayarlar və maliyyə (söhbətlər və parollar daxil deyil). Hər gecə avtomatik admin e-poçtuna da göndərilir.</p>
      <button className="btn btn-secondary backup-btn" disabled={saving} onClick={() => backup("chats")}>
        {saving ? <span className="spinner xs" /> : "⬇︎"} Söhbət nüsxəsini yüklə
      </button>
      <p className="growth-note">Söhbətlər, layihələr və fayllar — şifrələnmiş (yalnız Railway-dəki BACKUP_KEY ilə açılır). Hər bazar ertəsi ~03:00 admin e-poçtuna da göndərilir. Şəkil və videolar daxil deyil.</p>
      <AdminNotify />
    </div>
  );
}
