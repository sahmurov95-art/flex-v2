import { useEffect, useState } from "react";
import { api } from "./lib-api";

interface Service {
  id: string;
  name: string;
  group: "core" | "ai" | "money" | "login" | "growth" | "future";
  purpose: string;
  state: "on" | "missing" | "optional" | "external";
  autopay: "required" | "topup" | "none";
  cost: { amount: number; period: string } | null;
  costHint: string;
  method: "auto" | "manual" | "none" | null;
  card: string;
  nextDate: string;
  url: string;
}

const GROUPS: [Service["group"], string][] = [
  ["core", "Əsas sistem — bunlar dayansa, Flex dayanır"],
  ["ai", "AI mühərrikləri (istəyə bağlı)"],
  ["money", "Ödəniş qəbulu"],
  ["login", "Giriş və qoşulmalar"],
  ["growth", "Axtarış və nəzarət (pulsuz)"],
  ["future", "Gələcək"],
];

const STATE: Record<Service["state"], [string, string]> = {
  on: ["İşləyir", "ok"],
  missing: ["Qoşulmayıb", "bad"],
  optional: ["Söndürülüb", "off"],
  external: ["Kənar hesab", "off"],
};

const periodText = (p: string) => (p === "month" ? "/ay" : p === "year" ? "/il" : "");

/** Admin → Xidmətlər: what Flex is built on, what it costs and what must be on auto-pay. */
export function ServicesPanel({ onNavigate }: { onNavigate: (path: string) => void }) {
  const [items, setItems] = useState<Service[] | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    api<{ items: Service[] }>("/admin/services")
      .then((r) => setItems(r.items))
      .catch((e) => setErr((e as Error).message));
  }, []);

  if (err) return <p className="faint">{err}</p>;
  if (!items) return <p className="faint">…</p>;

  const monthly = items.reduce((n, s) => n + (s.cost ? (s.cost.period === "year" ? s.cost.amount / 12 : s.cost.period === "month" ? s.cost.amount : 0) : 0), 0);
  const mustAuto = items.filter((s) => s.autopay === "required" && (s.state === "on" || s.state === "external"));
  const notAuto = mustAuto.filter((s) => s.method !== "auto");
  const topups = items.filter((s) => s.autopay === "topup" && s.state === "on");

  return (
    <div className="services">
      <div className="svc-summary">
        <div>
          <b>{items.filter((s) => s.state === "on").length}</b>
          <span>işləyir</span>
        </div>
        <div>
          <b>${monthly.toFixed(0)}</b>
          <span>sabit xərc / ay</span>
        </div>
        <div className={notAuto.length ? "warn" : ""}>
          <b>{notAuto.length}</b>
          <span>avto-ödənişsiz vacib xidmət</span>
        </div>
      </div>

      <div className={`svc-autopay${notAuto.length ? " warn" : ""}`}>
        <b>💳 Biznes kartını bunlara avto-ödənişlə qoş</b>
        <p>Bunların hesabı vaxtında ödənməsə, Flex dayanır və ya əsas funksiya sönür:</p>
        <ul>
          {mustAuto.map((s) => (
            <li key={s.id}>
              <a href={s.url} target="_blank" rel="noopener noreferrer">
                {s.name}
              </a>{" "}
              — {s.cost ? `$${s.cost.amount}${periodText(s.cost.period)}` : s.costHint}{" "}
              {s.method === "auto" ? <span className="svc-pill ok">avto ✓</span> : <span className="svc-pill bad">avto yoxdur</span>}
            </li>
          ))}
        </ul>
        {topups.length > 0 && (
          <p className="faint">
            Əvvəlcədən kredit alınanlar ({topups.map((s) => s.name).join(", ")}): onların panelində "auto top-up / auto-reload" aç, kredit bitəndə özü artırsın.
          </p>
        )}
        <p className="faint">
          Kartı bağladıqdan sonra <button className="link-btn" onClick={() => onNavigate("/settings/costs")}>Xərclər</button> bölməsində həmin xidmətdə "Avto" seç — burada yaşıl görünəcək. Tam kart nömrəsi heç yerdə saxlanmır.
        </p>
      </div>

      {GROUPS.map(([g, title]) => {
        const list = items.filter((s) => s.group === g);
        if (!list.length) return null;
        return (
          <section key={g}>
            <h3>{title}</h3>
            <div className="svc-list">
              {list.map((s) => (
                <a key={s.id} className="svc-card" href={s.url} target="_blank" rel="noopener noreferrer">
                  <div className="svc-top">
                    <b>{s.name}</b>
                    <span className={`svc-pill ${STATE[s.state][1]}`}>{STATE[s.state][0]}</span>
                  </div>
                  <p>{s.purpose}</p>
                  <div className="svc-meta">
                    <span>{s.cost ? `$${s.cost.amount}${periodText(s.cost.period)}` : s.costHint}</span>
                    {s.autopay === "required" && <span className={`svc-pill ${s.method === "auto" ? "ok" : "warn"}`}>{s.method === "auto" ? "avto-ödəniş ✓" : "avto-ödəniş vacib"}</span>}
                    {s.autopay === "topup" && s.state === "on" && <span className="svc-pill warn">auto top-up aç</span>}
                    {s.nextDate && <span>növbəti: {s.nextDate}</span>}
                  </div>
                </a>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
