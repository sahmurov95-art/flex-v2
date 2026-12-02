import { useEffect, useState } from "react";
import { api } from "./lib-api";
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
export function AdminToday({ newToday, users, onNavigate }: { newToday: number; users: number; onNavigate: (h: string) => void }) {
  const [costs, setCosts] = useState<Costs | null>(null);
  const [inbox, setInbox] = useState<number | null>(null);
  useEffect(() => {
    api<Costs>("/admin/costs").then(setCosts).catch(() => {});
    api<{ unread?: number; items?: { status: string }[] }>("/support/admin")
      .then((r) => setInbox(r.unread ?? (r.items ?? []).filter((m) => m.status === "new").length))
      .catch(() => {});
  }, []);
  const spend = costs ? costs.fixedMonthly + costs.variableProjected : 0;
  const net = costs ? costs.revenueMonth - spend : 0;
  const alerts = costs ? costs.alerts.length + costs.missing.length : 0;
  const tiles = [
    { icon: IconUser, label: "Yeni istifadəçi (bu gün)", value: `+${newToday}`, sub: `cəmi ${users}`, to: "/settings/admin" },
    { icon: IconWallet, label: "Bu ay gəlir", value: costs ? usd(costs.revenueMonth) : "…", sub: "Paddle satışları", to: "/settings/plans" },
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
    </div>
  );
}
