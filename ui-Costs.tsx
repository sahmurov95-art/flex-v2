import { useEffect, useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";
import { IconPlus, IconTrash } from "./ui-Icons";

interface Prices {
  textInputPerM: number;
  textOutputPerM: number;
  textProInPerM: number;
  textProOutPerM: number;
  image: number;
  imageStudio: number;
  imageOpenAI: number;
  videoVeoPerSec: number;
  videoFalPerSec: number;
  videoRunwayPerSec: number;
  musicPerSong?: number;
  searchPerQuery?: number;
  voicePerMin: number;
  ttsPerMin: number;
  claudeInPerM: number;
  claudeOutPerM: number;
  claudeOpusInPerM: number;
  claudeOpusOutPerM: number;
  claudeFableInPerM: number;
  claudeFableOutPerM: number;
  claudeHaikuInPerM: number;
  claudeHaikuOutPerM: number;
  openaiInPerM: number;
  openaiOutPerM: number;
}
interface Subscription {
  id: string;
  name: string;
  amount: number;
  period: "month" | "year" | "usage" | "free";
  nextDate: string;
  url: string;
  note: string;
  method: "auto" | "manual" | "none";
  card: string;
  history: Array<{ date: string; amount: number }>;
}
interface Report {
  alerts: Array<{ id: string; name: string; amount: number; days: number; url: string; method: string; nextDate: string }>;
  missing: string[];
  month: string;
  variableMonth: number;
  variableProjected: number;
  fixedMonthly: number;
  breakdown: Array<{ kind: string; label: string; unit: string; calls: number; input: number; output: number; units: number; cost: number }>;
  days: Array<{ day: string; cost: number }>;
  balances: { runwayCredits: number | null };
  creditsSpentByUsers: number;
  revenueMonth: number;
  settings: { prices: Prices; subscriptions: Subscription[] };
}

const usd = (n: number) => (n < 10 ? `$${n.toFixed(2)}` : `$${Math.round(n).toLocaleString()}`);
const fmtN = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : `${Math.round(n * 10) / 10}`);
const PERIOD: Record<Subscription["period"], string> = { month: "ayda", year: "ildə", usage: "istifadəyə görə", free: "pulsuz" };
const METHOD: Record<Subscription["method"], string> = { auto: "Avtomatik (kartdan)", manual: "Əllə ödənilir", none: "Ödəniş qoşulmayıb" };

const PRICE_FIELDS: Array<[keyof Prices, string]> = [
  ["textInputPerM", "Mətn — giriş, 1M token"],
  ["textOutputPerM", "Mətn — çıxış, 1M token"],
  ["textProInPerM", "Flex Pro — giriş, 1M token"],
  ["textProOutPerM", "Flex Pro — çıxış, 1M token"],
  ["image", "Şəkil (Gemini), 1 ədəd"],
  ["imageStudio", "Studio şəkil (fal.ai), 1 ədəd"],
  ["imageOpenAI", "Şəkil (OpenAI GPT Image), 1 ədəd"],
  ["videoVeoPerSec", "Video Veo, 1 saniyə"],
  ["videoFalPerSec", "Video fal.ai, 1 saniyə"],
  ["videoRunwayPerSec", "Video Runway, 1 saniyə"],
  ["musicPerSong", "Mahnı (fal · MiniMax), 1 ədəd"],
  ["searchPerQuery", "Veb axtarışı (Google), 1 sorğu"],
  ["voicePerMin", "Səsli söhbət, 1 dəqiqə"],
  ["ttsPerMin", "Mətndən səsə (TTS), 1 dəqiqə"],
  ["claudeInPerM", "Claude Sonnet — giriş, 1M token"],
  ["claudeOutPerM", "Claude Sonnet — çıxış, 1M token"],
  ["claudeOpusInPerM", "Claude Opus — giriş, 1M token"],
  ["claudeOpusOutPerM", "Claude Opus — çıxış, 1M token"],
  ["claudeFableInPerM", "Claude Fable — giriş, 1M token"],
  ["claudeFableOutPerM", "Claude Fable — çıxış, 1M token"],
  ["claudeHaikuInPerM", "Claude Haiku — giriş, 1M token"],
  ["claudeHaikuOutPerM", "Claude Haiku — çıxış, 1M token"],
  ["openaiInPerM", "OpenAI GPT — giriş, 1M token"],
  ["openaiOutPerM", "OpenAI GPT — çıxış, 1M token"],
];

function daysUntil(date: string) {
  if (!date) return null;
  return Math.ceil((new Date(date + "T00:00:00").getTime() - Date.now()) / 86_400_000);
}

/** Settings → Xərclər (admin): everything Flex costs, in one place. */
export function CostsSection() {
  const { toast } = useApp();
  const [r, setR] = useState<Report | null>(null);
  const [subs, setSubs] = useState<Subscription[]>([]);
  const [prices, setPrices] = useState<Prices | null>(null);
  const [editing, setEditing] = useState(false);
  const [showPrices, setShowPrices] = useState(false);

  const apply = (rep: Report) => {
    setR(rep);
    setSubs(rep.settings.subscriptions);
    setPrices(rep.settings.prices);
  };

  useEffect(() => {
    api<Report>("/admin/costs").then(apply).catch((e) => toast((e as Error).message));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (patch: { subscriptions?: Subscription[]; prices?: Prices }) => {
    try {
      apply(await api<Report>("/admin/costs", { method: "PUT", body: patch }));
      toast("Yadda saxlanıldı");
      setEditing(false);
    } catch (e) {
      toast((e as Error).message);
    }
  };

  if (!r || !prices) return <div className="spinner" style={{ margin: 24 }} />;

  const total = r.fixedMonthly + r.variableProjected;
  const maxDay = Math.max(0.01, ...r.days.map((d) => d.cost));
  const upcoming = subs
    .filter((s) => s.period === "month" || s.period === "year")
    .map((s) => ({ s, d: daysUntil(s.nextDate) }))
    .filter((x) => x.d !== null && x.d <= 14)
    .sort((a, b) => a.d! - b.d!);

  const markPaid = async (s: Subscription) => {
    if (!confirm(`${s.name}: $${s.amount} ödənildi kimi qeyd edilsin?${s.nextDate ? " Növbəti tarix avtomatik irəli çəkiləcək." : ""}`)) return;
    try {
      apply(await api<Report>(`/admin/costs/${encodeURIComponent(s.id)}/paid`, { method: "POST" }));
      toast("Qeyd edildi");
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const patchSub = (i: number, p: Partial<Subscription>) => setSubs((list) => list.map((s, j) => (j === i ? { ...s, ...p } : s)));

  return (
    <div className="costs">
      <div className="stat-grid">
        <div className="stat">
          <div className="label">Bu ay təxmini cəmi</div>
          <div className="value">{usd(total)}</div>
          <div className="delta">sabit {usd(r.fixedMonthly)} + istifadə {usd(r.variableProjected)}</div>
        </div>
        <div className="stat">
          <div className="label">AI istifadəsi (indiyədək)</div>
          <div className="value">{usd(r.variableMonth)}</div>
          <div className="delta">{r.month} · ay sonuna proqnoz {usd(r.variableProjected)}</div>
        </div>
        <div className="stat">
          <div className="label">Gəlir bu ay</div>
          <div className="value">{usd(r.revenueMonth)}</div>
          <div className="delta">
            {r.revenueMonth > 0 ? "Satışlar (haqlardan əvvəl)" : "satış hələ yoxdur"} · istifadəçilər {r.creditsSpentByUsers} kredit xərcləyib
          </div>
        </div>
        <div className="stat">
          <div className="label">Xalis (gəlir − xərc)</div>
          <div className="value" style={{ color: r.revenueMonth - total < 0 ? "var(--danger)" : "var(--success)" }}>{r.revenueMonth - total < 0 ? "−" : ""}{usd(Math.abs(r.revenueMonth - total))}</div>
          <div className="delta">bu ay, təxmini</div>
        </div>
        {r.balances.runwayCredits !== null && (
          <div className="stat">
            <div className="label">Runway balansı</div>
            <div className="value">{r.balances.runwayCredits.toLocaleString()}</div>
            <div className="delta">kredit (canlı)</div>
          </div>
        )}
      </div>

      {upcoming.length > 0 && (
        <div className="cost-alert">
          {upcoming.map(({ s, d }) => (
            <div key={s.id} className="cost-alert-row">
              <span>
                <strong>{s.name}</strong> — {usd(s.amount)} · {d! < 0 ? `${-d!} gün gecikib!` : d === 0 ? "bu gün" : `${d} gün sonra`} ({s.nextDate})
                {s.method === "auto" ? " · avtomatik çəkiləcək" : ""}
              </span>
              <span style={{ display: "flex", gap: 6 }}>
                {s.url && (
                  <a className="btn btn-secondary sm" href={s.url} target="_blank" rel="noreferrer">Ödə</a>
                )}
                <button className="btn btn-secondary sm" onClick={() => markPaid(s)}>✓ Ödənildi</button>
              </span>
            </div>
          ))}
        </div>
      )}
      {r.missing.length > 0 && (
        <div className="cost-alert soft">
          Ödəniş üsulu qeyd olunmayıb: <strong>{r.missing.join(", ")}</strong>. Hər xidmətin öz saytında kartı qoşub avtomatik ödənişi açın, sonra burada
          “Redaktə et” → “Avtomatik” seçin.
        </div>
      )}

      <h3>Son 14 gün (AI istifadəsi)</h3>
      <div className="cost-bars" role="img" aria-label="Gündəlik xərc">
        {r.days.map((d) => (
          <div key={d.day} className="cost-bar" title={`${d.day}: ${usd(d.cost)}`}>
            <span style={{ height: `${Math.max(2, (d.cost / maxDay) * 100)}%` }} />
            <em>{d.day.slice(8)}</em>
          </div>
        ))}
      </div>

      <h3>Bu ay nəyə xərclənir</h3>
      <div className="settings-card cost-table">
        {r.breakdown.map((b) => (
          <div className="cost-row" key={b.kind}>
            <span className="cost-name">{b.label}</span>
            <span className="faint cost-qty">
              {b.unit === "tokens" ? `${b.calls} sorğu · ${fmtN(b.input + b.output)} token` : `${fmtN(b.units)} ${b.unit}`}
            </span>
            <span className="cost-val">{usd(b.cost)}</span>
          </div>
        ))}
      </div>

      <div className="cost-head">
        <h3>Abunəliklər və ödənişlər</h3>
        {editing ? (
          <span style={{ display: "flex", gap: 8 }}>
            <button className="btn btn-ghost" onClick={() => (setSubs(r.settings.subscriptions), setEditing(false))}>Ləğv et</button>
            <button className="btn btn-primary" onClick={() => save({ subscriptions: subs })}>Yadda saxla</button>
          </span>
        ) : (
          <button className="btn btn-secondary" onClick={() => setEditing(true)}>Redaktə et</button>
        )}
      </div>
      <div className="settings-card cost-table">
        {subs.map((s, i) =>
          editing ? (
            <div className="sub-edit" key={s.id}>
              <input className="input" value={s.name} onChange={(e) => patchSub(i, { name: e.target.value })} placeholder="Ad" />
              <input className="input" type="number" min="0" step="0.01" value={s.amount} onChange={(e) => patchSub(i, { amount: Number(e.target.value) })} placeholder="$" />
              <select className="input" value={s.period} onChange={(e) => patchSub(i, { period: e.target.value as Subscription["period"] })}>
                {Object.entries(PERIOD).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
              <input className="input" type="date" value={s.nextDate} onChange={(e) => patchSub(i, { nextDate: e.target.value })} />
              <input className="input" value={s.url} onChange={(e) => patchSub(i, { url: e.target.value })} placeholder="https://… (ödəniş səhifəsi)" />
              <input className="input" value={s.note} onChange={(e) => patchSub(i, { note: e.target.value })} placeholder="Qeyd" />
              <select className="input" value={s.method} onChange={(e) => patchSub(i, { method: e.target.value as Subscription["method"] })}>
                {Object.entries(METHOD).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
              <input
                className="input"
                value={s.card}
                maxLength={30}
                onChange={(e) => patchSub(i, { card: e.target.value })}
                placeholder="Kart adı: Visa •••• 4242 (tam nömrə YOX)"
              />
              <button className="icon-btn" aria-label="Sil" onClick={() => setSubs((l) => l.filter((_, j) => j !== i))}>
                <IconTrash size={16} />
              </button>
            </div>
          ) : (
            <div className="cost-row" key={s.id}>
              <span className="cost-name">
                {s.url ? (
                  <a href={s.url} target="_blank" rel="noreferrer">{s.name}</a>
                ) : (
                  s.name
                )}
                {s.note && <span className="faint cost-note">{s.note}</span>}
              </span>
              <span className="faint cost-qty">
                {PERIOD[s.period]}
                {s.nextDate ? ` · növbəti ${s.nextDate}` : ""}
                {s.period !== "free" && (
                  <span className={`pay-method ${s.method}`}>
                    {METHOD[s.method]}
                    {s.card ? ` · ${s.card}` : ""}
                  </span>
                )}
                {s.history.length > 0 && <span>son ödəniş {s.history[s.history.length - 1].date}</span>}
              </span>
              <span className="cost-val">
                {s.period === "usage" ? "—" : s.period === "free" ? "$0" : usd(s.amount)}
                {s.period !== "free" && (
                  <span className="cost-actions">
                    {s.url && (
                      <a className="btn btn-secondary sm" href={s.url} target="_blank" rel="noreferrer">
                        {s.id === "creem" ? "Bax" : "Ödə"}
                      </a>
                    )}
                    {(s.period === "month" || s.period === "year") && s.method !== "auto" && (
                      <button className="btn btn-ghost sm" title="Ödənildi kimi qeyd et" onClick={() => markPaid(s)}>
                        ✓
                      </button>
                    )}
                  </span>
                )}
              </span>
            </div>
          )
        )}
        {editing && (
          <button
            className="btn btn-ghost"
            style={{ margin: 8 }}
            onClick={() =>
              setSubs((l) => [...l, { id: `s${Date.now()}`, name: "", amount: 0, period: "month", nextDate: "", url: "", note: "", method: "none", card: "", history: [] }])
            }
          >
            <IconPlus size={15} /> Əlavə et
          </button>
        )}
      </div>

      <div className="cost-head">
        <h3>Qiymətlər (USD)</h3>
        <button className="btn btn-ghost" onClick={() => setShowPrices((v) => !v)}>{showPrices ? "Gizlət" : "Göstər"}</button>
      </div>
      {showPrices && (
        <div className="settings-card">
          <p className="faint" style={{ marginTop: 0, fontSize: 13 }}>
            Təxmini hesab bu qiymətlərlə aparılır. Dəqiq rəqəmləri hər provayderin qiymət səhifəsindən köçürün (Google AI Studio, Runway, fal.ai).
          </p>
          <div className="price-grid">
            {PRICE_FIELDS.map(([k, label]) => (
              <label key={k}>
                <span>{label}</span>
                <input className="input" type="number" min="0" step="0.001" value={prices[k]} onChange={(e) => setPrices({ ...prices, [k]: Number(e.target.value) })} />
              </label>
            ))}
          </div>
          <button className="btn btn-primary" style={{ marginTop: 12 }} onClick={() => save({ prices })}>Yadda saxla</button>
        </div>
      )}
      <p className="faint" style={{ fontSize: 12.5 }}>
        AI xərcləri Flex-in öz qeydlərindən hesablanan təxmindir; rəsmi məbləğ provayderin hesab-fakturasındadır. Qeydlərə yalnız say və token miqdarı yazılır, mesajların mətni yox.
      </p>
    </div>
  );
}
