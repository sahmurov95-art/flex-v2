import { useEffect, useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";

interface Plan {
  id: "free" | "plus" | "pro" | "max" | "ultra";
  name: string;
  tagline: string;
  priceMonthUsd: number;
  priceYearUsd: number;
  priceMonthAzn: number;
  priceYearAzn: number;
  monthlyCredits: number;
  dailyMessages: number;
  proModel: boolean;
  voiceMinutes: number;
  usageCapUsd: number;
  poolUsd?: number;
  features: string[];
  priceIdMonth: string;
  priceIdYear: string;
  enabled: boolean;
}
interface Pack {
  id: string;
  credits: number;
  priceUsd: number;
  priceAzn: number;
  priceId: string;
  enabled: boolean;
}
interface TeamOffer {
  enabled: boolean;
  plusProduct: string;
  proProduct: string;
}
interface State {
  settings: { plans: Plan[]; packs: Pack[]; team?: TeamOffer; autoTopup?: boolean };
  creem?: boolean;
  creemTest?: boolean;
  subscribers: { plus: number; pro: number; max?: number; ultra?: number };
  revenueMonth: number;
}

const NUM: Array<[keyof Plan, string]> = [
  ["priceMonthUsd", "Ay, $"],
  ["priceYearUsd", "İl, $"],
  ["priceMonthAzn", "Ay, ₼"],
  ["priceYearAzn", "İl, ₼"],
  ["monthlyCredits", "Kredit / ay"],
  ["dailyMessages", "Mesaj / gün"],
  ["voiceMinutes", "Səs dəq / ay"],
  ["usageCapUsd", "AI büdcəsi $ / ay (çat+səs)"],
];

/** Settings → Planlar (admin): prices, limits, Lemon Squeezy variant IDs, manual plan grants. */
export function AdminPlans() {
  const { toast, config } = useApp();
  const [s, setS] = useState<State | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [packs, setPacks] = useState<Pack[]>([]);
  const [team, setTeam] = useState<TeamOffer>({ enabled: false, plusProduct: "", proProduct: "" });
  const [autoTopup, setAutoTopup] = useState(false);
  const [grant, setGrant] = useState({ email: "", plan: "plus", months: 1 });

  const load = () =>
    api<State>("/billing/admin")
      .then((r) => {
        setS(r);
        setPlans(r.settings.plans);
        setPacks(r.settings.packs);
        if (r.settings.team) setTeam(r.settings.team);
        setAutoTopup(Boolean(r.settings.autoTopup));
      })
      .catch((e) => toast((e as Error).message));
  useEffect(() => {
    load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    try {
      await api("/billing/admin", { method: "PUT", body: { plans, packs, team, autoTopup } });
      toast("Yadda saxlanıldı");
      load();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const doGrant = async () => {
    try {
      await api("/billing/admin/grant", { method: "POST", body: grant });
      toast(grant.months === 0 ? "Plan götürüldü" : `${grant.email}: ${grant.plan} — ${grant.months} ay`);
    } catch (e) {
      toast((e as Error).message);
    }
  };

  if (!s) return <div className="spinner" style={{ margin: 24 }} />;
  const patch = (i: number, p: Partial<Plan>) => setPlans((l) => l.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const pr = config?.pricing;

  return (
    <div className="costs">
      <div className="stat-grid">
        <div className="stat">
          <div className="label">Abunəçilər</div>
          <div className="value">{s.subscribers.plus + s.subscribers.pro + (s.subscribers.max ?? 0) + (s.subscribers.ultra ?? 0)}</div>
          <div className="delta">Plus {s.subscribers.plus} · Pro {s.subscribers.pro} · Max {s.subscribers.max ?? 0} · Ultra {s.subscribers.ultra ?? 0}</div>
        </div>
        <div className="stat">
          <div className="label">Gəlir bu ay</div>
          <div className="value">${s.revenueMonth.toFixed(2)}</div>
          <div className="delta">kartla ödənişlər</div>
        </div>
        <div className="stat">
          <div className="label">Kartla ödəniş</div>
          <div className="value" style={{ fontSize: 18 }}>{s.creem ? (s.creemTest ? "Test rejimi" : "Aktiv ✓") : "Qoşulmayıb"}</div>
          <div className="delta">Creem (bütün dünya, kart) · Epoint (AZN)</div>
        </div>
      </div>

      {!s.creem && (
        <div className="cost-alert soft">
          Kartla satış üçün Railway → Variables-a <code>CREEM_API_KEY</code> və <code>CREEM_WEBHOOK_SECRET</code> əlavə edin
          (Creem-də webhook ünvanı: <code>https://flexmind.app/api/billing/webhook/creem</code>) və aşağıda hər plan üçün Creem “Product ID” (prod_…) yazın. O vaxta qədər istifadəçilər planları görür, düymə “Tezliklə” göstərir; planı əllə verə bilərsiniz.
        </div>
      )}

      <h3>Planlar</h3>
      <div className="admin-plans">
        {plans.map((p, i) => {
          const creditValue = p.monthlyCredits ? p.priceMonthUsd / p.monthlyCredits : 0;
          return (
            <div className="settings-card admin-plan" key={p.id}>
              <div className="cost-head">
                <input className="input" style={{ fontWeight: 600, maxWidth: 160 }} value={p.name} onChange={(e) => patch(i, { name: e.target.value })} />
                {p.id !== "free" && (
                  <label className="faint" style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
                    <input type="checkbox" checked={p.enabled} onChange={(e) => patch(i, { enabled: e.target.checked })} /> satışda
                  </label>
                )}
              </div>
              <input className="input" value={p.tagline} placeholder="Qısa təsvir" onChange={(e) => patch(i, { tagline: e.target.value })} />
              <div className="price-grid">
                {NUM.filter(([k]) => p.id !== "free" || !String(k).startsWith("price")).map(([k, label]) => (
                  <label key={k}>
                    <span>{label}</span>
                    <input className="input" type="number" min="0" step="0.01" value={p[k] as number} onChange={(e) => patch(i, { [k]: Number(e.target.value) } as Partial<Plan>)} />
                  </label>
                ))}
                {p.id === "free" && (
                  <label>
                    <span>Bütün pulsuz istifadəçilər üçün ümumi büdcə $ / ay (0 = pulsuz rejim bağlı)</span>
                    <input className="input" type="number" min="0" step="1" value={p.poolUsd ?? 20} onChange={(e) => patch(i, { poolUsd: Number(e.target.value) })} />
                  </label>
                )}
                <label>
                  <span>Flex Pro</span>
                  <select className="input" value={p.proModel ? "1" : "0"} onChange={(e) => patch(i, { proModel: e.target.value === "1" })}>
                    <option value="1">var</option>
                    <option value="0">yox</option>
                  </select>
                </label>
                {p.id !== "free" && (
                  <>
                    <label>
                      <span>Product ID — aylıq (prod_…)</span>
                      <input className="input" value={p.priceIdMonth} onChange={(e) => patch(i, { priceIdMonth: e.target.value })} />
                    </label>
                    <label>
                      <span>Product ID — illik (prod_…)</span>
                      <input className="input" value={p.priceIdYear} onChange={(e) => patch(i, { priceIdYear: e.target.value })} />
                    </label>
                  </>
                )}
              </div>
              <label className="faint" style={{ fontSize: 13, display: "grid", gap: 4 }}>
                Üstünlüklər (hər sətir bir bənd)
                <textarea className="input" rows={4} value={p.features.join("\n")} onChange={(e) => patch(i, { features: e.target.value.split("\n") })} />
              </label>
              {p.id !== "free" && pr && creditValue > 0 && (
                <div className="faint" style={{ fontSize: 12.5 }}>
                  1 kredit ≈ ${creditValue.toFixed(3)} · şəkil ≈ ${(creditValue * pr.imageCreditCost).toFixed(2)} · video ≈ ${(creditValue * pr.videoCreditCost).toFixed(2)} gəlir
                  {creditValue * pr.videoCreditCost < 0.65 && <span style={{ color: "#d4483f" }}> — Runway ehtiyatı (≈ $0.60) bundan çoxdur, video kredit qiymətini artırın</span>}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <h3>Kredit paketləri</h3>
      <div className="settings-card cost-table">
        {packs.map((pk, i) => (
          <div className="sub-edit pack-edit" key={pk.id}>
            <input className="input" type="number" value={pk.credits} onChange={(e) => setPacks((l) => l.map((x, j) => (j === i ? { ...x, credits: Number(e.target.value) } : x)))} placeholder="Kredit" />
            <input className="input" type="number" step="0.01" value={pk.priceUsd} onChange={(e) => setPacks((l) => l.map((x, j) => (j === i ? { ...x, priceUsd: Number(e.target.value) } : x)))} placeholder="$" />
            <input className="input" type="number" step="0.01" value={pk.priceAzn} onChange={(e) => setPacks((l) => l.map((x, j) => (j === i ? { ...x, priceAzn: Number(e.target.value) } : x)))} placeholder="₼" />
            <input className="input" value={pk.priceId} onChange={(e) => setPacks((l) => l.map((x, j) => (j === i ? { ...x, priceId: e.target.value } : x)))} placeholder="Product ID (prod_…)" />
            <label className="faint" style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
              <input type="checkbox" checked={pk.enabled} onChange={(e) => setPacks((l) => l.map((x, j) => (j === i ? { ...x, enabled: e.target.checked } : x)))} /> satışda
            </label>
          </div>
        ))}
      </div>
      <h3>Komanda planı (kartla, nəfər başına)</h3>
      <div className="settings-card" style={{ display: "grid", gap: 8 }}>
        <p className="faint" style={{ margin: 0, fontSize: 13 }}>
          Creem-də hər plan üçün <b>aylıq abunə</b> məhsulu yarat: qiymət = 1 nəfərin aylıq qiyməti (Plus/Pro ilə eyni). Kredit çatdırılması əlavə etmə — komanda üzvlərinə kreditləri Flex verir. Nəfər sayını müştəri özü seçir, Creem qiyməti ona vurur.
        </p>
        <input className="input" value={team.plusProduct} onChange={(e) => setTeam((x) => ({ ...x, plusProduct: e.target.value }))} placeholder="Komanda Plus — Product ID (prod_…)" />
        <input className="input" value={team.proProduct} onChange={(e) => setTeam((x) => ({ ...x, proProduct: e.target.value }))} placeholder="Komanda Pro — Product ID (prod_…)" />
        <label className="faint" style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
          <input type="checkbox" checked={team.enabled} onChange={(e) => setTeam((x) => ({ ...x, enabled: e.target.checked }))} /> satışda (Ayarlar → Komanda-da görünür)
        </label>
      </div>
      <h3>Creem yoxlaması — test generasiyası</h3>
      <div className="settings-card" style={{ display: "grid", gap: 8 }}>
        <p className="faint" style={{ margin: 0, fontSize: 13 }}>
          Creem öz “generation” wallet-indən moderasiyalı bir xərc görmək istəyir. 1) Bu düymə sənin Creem wallet-inə 20 pulsuz test krediti qoyur. 2) Sonra Flex-də adi bir <b>şəkil</b> yarat — prompt Creem moderasiyasından keçir və 4 kredit wallet-dən moderation id ilə çıxılır.
        </p>
        <button
          className="btn btn-secondary"
          onClick={async () => {
            try {
              const r = await api<{ balance: number | null }>("/admin/creem-test-credits", { method: "POST" });
              toast(`Creem wallet: ${r.balance ?? "?"} kredit — indi bir şəkil yarat`);
            } catch (e) {
              toast((e as Error).message);
            }
          }}
        >
          Wallet-ə 20 test krediti qoy
        </button>
      </div>
      <h3>Müştərinin avtomatik kredit artırması</h3>
      <div className="settings-card" style={{ display: "grid", gap: 8 }}>
        <p className="faint" style={{ margin: 0, fontSize: 13 }}>
          Müştəri Ayarlar → Kreditlər-də özü açır: kreditlər seçdiyi həddən aşağı düşəndə seçdiyi paket kartından avtomatik alınır (aylıq maksimumu özü qoyur). Əvvəlcə <b>support@creem.io</b>-ya yazıb “card-on-file charges” açdırın və paket məhsullarında <b>Auto top-ups</b>-ı yandırın (həddi boş saxlayın — həddi Flex özü yoxlayır). Creem icazə verməmiş bunu açmayın.
        </p>
        <label className="faint" style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
          <input type="checkbox" checked={autoTopup} onChange={(e) => setAutoTopup(e.target.checked)} /> müştərilərə göstər
        </label>
      </div>
      <button className="btn btn-primary" style={{ marginTop: 14 }} onClick={save}>
        Planları yadda saxla
      </button>

      <h3>Plan ver (əllə)</h3>
      <div className="settings-card" style={{ display: "grid", gap: 8 }}>
        <p className="faint" style={{ margin: 0, fontSize: 13 }}>Bank köçürməsi, hədiyyə və ya test üçün. Plan dərhal aktivləşir və aylıq kreditlər əlavə olunur. “0 ay” planı götürür.</p>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <input className="input" style={{ flex: "2 1 200px" }} placeholder="istifadəçinin e-poçtu" value={grant.email} onChange={(e) => setGrant({ ...grant, email: e.target.value })} />
          <select className="input" style={{ flex: "1 1 90px" }} value={grant.plan} onChange={(e) => setGrant({ ...grant, plan: e.target.value })}>
            <option value="plus">Plus</option>
            <option value="pro">Pro</option>
            <option value="max">Max</option>
            <option value="ultra">Ultra</option>
          </select>
          <input className="input" style={{ flex: "0 1 80px" }} type="number" min="0" max="36" value={grant.months} onChange={(e) => setGrant({ ...grant, months: Number(e.target.value) })} />
          <button className="btn btn-secondary" disabled={!grant.email.includes("@")} onClick={doGrant}>
            Ver
          </button>
        </div>
      </div>
    </div>
  );
}
