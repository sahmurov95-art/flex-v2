import { useEffect, useState } from "react";
import { api, session } from "./lib-api";
import { useApp } from "./state";
import { IconDownload, IconPlus, IconTrash } from "./ui-Icons";

type Kind = "month" | "quarter" | "year";
interface Report {
  period: { kind: Kind; year: number; n: number; from: string; to: string; months: number };
  settings: { taxRatePct: number; dsmfMonthlyAzn: number; otherMonthlyAzn: number; usdAzn: number; cryptoFeePct: number; localFeePct?: number; paddleFeePct: number; paddleFeeFixedUsd: number };
  sales: { count: number; gross: number; salesTaxCollectedByPaddle: number; fees: number; feesEstimated: boolean; earnings: number; byProvider: Record<string, { count: number; gross: number; earnings: number }> };
  otherIncome: number;
  expenses: { total: number; ai: number; aiByKind: { label: string; cost: number }[]; subscriptions: number; subscriptionsPaid: { name: string; amount: number }[]; manual: number };
  tax: { baseUsd: number; baseAzn: number; simplifiedAzn: number; fixedAzn: number; totalAzn: number; totalUsd: number; declarationDue: string };
  profit: { usd: number; azn: number };
  entries: { id: string; day: string; kind: "income" | "expense"; category: string; amount: string; currency: string; note: string }[];
}

const MONTHS = ["Yanvar", "Fevral", "Mart", "Aprel", "May", "İyun", "İyul", "Avqust", "Sentyabr", "Oktyabr", "Noyabr", "Dekabr"];
const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const azn = (n: number) => `${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₼`;
const fmtDay = (d: string) => {
  const [y, m, dd] = d.split("-").map(Number);
  return `${dd} ${MONTHS[m - 1].toLowerCase()} ${y}`;
};

/** Admin → Maliyyə: income, costs, estimated tax and profit, computed from Flex's own data. */
export function FinancePanel() {
  const { toast } = useApp();
  const now = new Date();
  const [kind, setKind] = useState<Kind>("month");
  const [year, setYear] = useState(now.getFullYear());
  const [n, setN] = useState(now.getMonth() + 1);
  const [rep, setRep] = useState<Report | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [entry, setEntry] = useState({ kind: "expense", day: now.toISOString().slice(0, 10), amount: "", currency: "USD", category: "", note: "" });

  const load = () =>
    api<Report>(`/finance/report?kind=${kind}&year=${year}&n=${n}`)
      .then(setRep)
      .catch((e) => toast((e as Error).message));
  useEffect(() => {
    load();
  }, [kind, year, n]); // eslint-disable-line react-hooks/exhaustive-deps

  const switchKind = (k: Kind) => {
    setKind(k);
    setN(k === "quarter" ? Math.floor(now.getMonth() / 3) + 1 : k === "month" ? now.getMonth() + 1 : 1);
  };
  const step = (d: number) => {
    if (kind === "year") return setYear((y) => y + d);
    const max = kind === "quarter" ? 4 : 12;
    let nn = n + d,
      yy = year;
    if (nn < 1) (nn = max), yy--;
    if (nn > max) (nn = 1), yy++;
    setN(nn);
    setYear(yy);
  };
  const label = kind === "year" ? `${year}` : kind === "quarter" ? `${n}-ci rüb ${year}` : `${MONTHS[n - 1]} ${year}`;

  const saveSettings = async (patch: Partial<Report["settings"]>) => {
    try {
      await api("/finance/settings", { method: "PUT", body: patch });
      load();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const addEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api("/finance/entries", { body: { ...entry, amount: Number(entry.amount) } });
      setEntry({ ...entry, amount: "", category: "", note: "" });
      toast("Əlavə olundu");
      load();
    } catch (err) {
      toast((err as Error).message);
    }
  };
  const exportCsv = async () => {
    const r = await fetch(`/api/finance/export.csv?kind=${kind}&year=${year}&n=${n}`, { headers: { Authorization: `Bearer ${session.token ?? ""}` } });
    if (!r.ok) return toast("Yüklənmədi");
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = `flex-maliyye-${rep?.period.from ?? year}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  return (
    <div className="fin">
      <div className="fin-period">
        <div className="segmented sm">
          {(["month", "quarter", "year"] as const).map((k) => (
            <button key={k} className={kind === k ? "on" : ""} onClick={() => switchKind(k)}>
              {k === "month" ? "Ay" : k === "quarter" ? "Rüb" : "İl"}
            </button>
          ))}
        </div>
        <div className="fin-nav">
          <button className="icon-btn" onClick={() => step(-1)} aria-label="Əvvəlki">‹</button>
          <b>{label}</b>
          <button className="icon-btn" onClick={() => step(1)} aria-label="Növbəti">›</button>
        </div>
      </div>

      {!rep ? (
        <div className="spinner" />
      ) : (
        <>
          <div className={`fin-hero${rep.profit.usd < 0 ? " neg" : ""}`}>
            <span>Xalis mənfəət</span>
            <b>{usd(rep.profit.usd)}</b>
            <em>{azn(rep.profit.azn)}</em>
          </div>

          <div className="fin-grid">
            <div className="stat">
              <span>Bizə çatan gəlir</span>
              <b>{usd(rep.sales.earnings + rep.otherIncome)}</b>
              <small>{rep.sales.count} satış</small>
            </div>
            <div className="stat">
              <span>Xərclər</span>
              <b>{usd(rep.expenses.total)}</b>
              <small>AI {usd(rep.expenses.ai)}</small>
            </div>
            <div className="stat">
              <span>Vergi (təxmini)</span>
              <b>{azn(rep.tax.totalAzn)}</b>
              <small>bəyannamə: {fmtDay(rep.tax.declarationDue)}-dək</small>
            </div>
          </div>

          <div className="settings-label" style={{ marginTop: 20 }}>Gəlir</div>
          <div className="settings-card fin-table">
            <Row k="Müştərilərin ödədiyi (cəmi)" v={usd(rep.sales.gross)} />
            <Row k="Satış vergisi — Creem ödəyir, bizim deyil" v={`− ${usd(rep.sales.salesTaxCollectedByPaddle)}`} muted />
            <Row k={`Komissiyalar${rep.sales.feesEstimated ? " (qismən təxmini)" : ""}`} v={`− ${usd(rep.sales.fees)}`} muted />
            <Row k="Bizə çatan (Creem + yerli kart)" v={usd(rep.sales.earnings)} strong />
            {rep.otherIncome > 0 && <Row k="Digər gəlir (əl ilə)" v={usd(rep.otherIncome)} />}
          </div>

          <div className="settings-label" style={{ marginTop: 20 }}>Xərclər</div>
          <div className="settings-card fin-table">
            {rep.expenses.aiByKind.map((x) => (
              <Row key={x.label} k={x.label} v={usd(x.cost)} />
            ))}
            {rep.expenses.subscriptionsPaid.map((x) => (
              <Row key={x.name} k={`${x.name} (ödənilib)`} v={usd(x.amount)} />
            ))}
            {rep.expenses.manual > 0 && <Row k="Digər xərclər (əl ilə)" v={usd(rep.expenses.manual)} />}
            {rep.expenses.total === 0 && <Row k="Bu dövrdə xərc yoxdur" v="—" muted />}
            <Row k="Cəmi xərc" v={usd(rep.expenses.total)} strong />
          </div>

          <div className="settings-label" style={{ marginTop: 20 }}>Vergi (sadələşdirilmiş, təxmini)</div>
          <div className="settings-card fin-table">
            <Row k={`Vergi bazası (${rep.settings.usdAzn} ₼/$)`} v={azn(rep.tax.baseAzn)} />
            <Row k={`Sadələşdirilmiş vergi ${rep.settings.taxRatePct}%`} v={azn(rep.tax.simplifiedAzn)} />
            {rep.tax.fixedAzn > 0 && <Row k={`DSMF və digər sabit (${rep.period.months} ay)`} v={azn(rep.tax.fixedAzn)} />}
            <Row k="Cəmi ödəniləcək" v={azn(rep.tax.totalAzn)} strong />
          </div>
          <p className="faint fin-note">
            Hesablama Flex-in öz məlumatlarından avtomatik aparılır: satışlar, AI xərcləri, "Ödənişlər"də ödənildi kimi qeyd etdiyin abunələr və əl ilə yazdığın
            gəlir/xərclər. Vergi dərəcəsi və DSMF məbləği aşağıda dəyişdirilə bilər — dəqiq rəqəmləri mühasib və ya vergi orqanı ilə yoxla.
          </p>

          <div className="fin-actions">
            <button className="btn btn-secondary" onClick={exportCsv}>
              <IconDownload size={16} /> Mühasib üçün CSV
            </button>
            <button className="btn btn-secondary" onClick={() => setShowSettings((v) => !v)}>
              Vergi ayarları
            </button>
          </div>

          {showSettings && (
            <div className="settings-card fin-settings">
              <Num label="Sadələşdirilmiş vergi, %" value={rep.settings.taxRatePct} onSave={(v) => saveSettings({ taxRatePct: v })} />
              <Num label="DSMF (sosial sığorta), ₼/ay" value={rep.settings.dsmfMonthlyAzn} onSave={(v) => saveSettings({ dsmfMonthlyAzn: v })} />
              <Num label="Digər sabit (sığorta, mühasib), ₼/ay" value={rep.settings.otherMonthlyAzn} onSave={(v) => saveSettings({ otherMonthlyAzn: v })} />
              <Num label="Məzənnə, ₼ / $1" value={rep.settings.usdAzn} onSave={(v) => saveSettings({ usdAzn: v })} />
              <Num label="Kripto komissiyası, %" value={rep.settings.cryptoFeePct} onSave={(v) => saveSettings({ cryptoFeePct: v })} />
              <Num label="Yerli kart (Epoint/Payriff) komissiyası, % — müqavilədəki rəqəm" value={rep.settings.localFeePct ?? 2} onSave={(v) => saveSettings({ localFeePct: v })} />
            </div>
          )}

          <div className="settings-label" style={{ marginTop: 22 }}>Əl ilə gəlir / xərc</div>
          <form className="settings-card fin-entry" onSubmit={addEntry}>
            <div className="segmented sm">
              <button type="button" className={entry.kind === "expense" ? "on" : ""} onClick={() => setEntry({ ...entry, kind: "expense" })}>Xərc</button>
              <button type="button" className={entry.kind === "income" ? "on" : ""} onClick={() => setEntry({ ...entry, kind: "income" })}>Gəlir</button>
            </div>
            <div className="fin-entry-row">
              <input className="input" type="date" value={entry.day} onChange={(e) => setEntry({ ...entry, day: e.target.value })} required />
              <input className="input" inputMode="decimal" placeholder="Məbləğ" value={entry.amount} onChange={(e) => setEntry({ ...entry, amount: e.target.value.replace(",", ".") })} required />
              <select className="input" value={entry.currency} onChange={(e) => setEntry({ ...entry, currency: e.target.value })}>
                <option>USD</option>
                <option>AZN</option>
              </select>
            </div>
            <input className="input" placeholder="Nə üçün? (məs. bank xidməti, reklam, mühasib)" value={entry.category} onChange={(e) => setEntry({ ...entry, category: e.target.value })} />
            <button className="btn btn-primary">
              <IconPlus size={16} /> Əlavə et
            </button>
          </form>
          {rep.entries.length > 0 && (
            <div className="settings-card fin-table" style={{ marginTop: 10 }}>
              {rep.entries.map((e) => (
                <div className="fin-row" key={e.id}>
                  <span>
                    {fmtDay(e.day)} · {e.category || (e.kind === "income" ? "Gəlir" : "Xərc")}
                  </span>
                  <b className={e.kind === "income" ? "pos" : ""}>
                    {e.kind === "income" ? "+" : "−"} {Number(e.amount).toFixed(2)} {e.currency}
                  </b>
                  <button className="icon-btn sm" aria-label="Sil" onClick={() => api(`/finance/entries/${e.id}`, { method: "DELETE" }).then(load)}>
                    <IconTrash size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Row({ k, v, strong, muted }: { k: string; v: string; strong?: boolean; muted?: boolean }) {
  return (
    <div className={`fin-row${strong ? " strong" : ""}${muted ? " muted" : ""}`}>
      <span>{k}</span>
      <b>{v}</b>
    </div>
  );
}

function Num({ label, value, onSave }: { label: string; value: number; onSave: (v: number) => void }) {
  const [v, setV] = useState(String(value));
  useEffect(() => setV(String(value)), [value]);
  return (
    <label className="fin-num">
      <span>{label}</span>
      <input
        className="input"
        inputMode="decimal"
        value={v}
        onChange={(e) => setV(e.target.value.replace(",", "."))}
        onBlur={() => Number(v) !== value && Number.isFinite(Number(v)) && onSave(Number(v))}
      />
    </label>
  );
}
