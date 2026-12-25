import { useEffect, useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";
import { IconCopy, IconTrash } from "./ui-Icons";
import { copyText } from "./lib-ux";

interface Group {
  route: string;
  device: string;
  n: number;
  shakes: number;
  freezes: number;
  vp: number;
  worst_shift: number;
  worst_frame: number;
  last: string;
}
interface Ev {
  id: string;
  at: string;
  route: string;
  from_route: string;
  device: string;
  swipe: boolean;
  max_shift: number;
  max_frame: number;
  vp_change: number;
  detail: { moves?: Record<string, number>; axis?: Record<string, string>; trace?: string; planned?: boolean; v?: number; w?: number; h?: number; slow?: number; admin?: boolean };
}
interface Data {
  groups: Group[];
  recent: Ev[];
  total: number;
  users: number;
}

const PART: Record<string, string> = {
  topbar: "üst panel",
  main: "səhifə",
  settings: "Ayarlar səhifəsi",
  section: "Ayarlar bölməsi",
  title: "başlıq",
  composer: "mesaj qutusu",
  sidebar: "menyu",
};

const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "indicə";
  if (m < 60) return `${m} dəq əvvəl`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} saat əvvəl`;
  return `${Math.round(h / 24)} gün əvvəl`;
};

/** One plain-language line: what went wrong on that screen change. */
function what(e: Ev) {
  const out: string[] = [];
  const moves = Object.entries(e.detail?.moves ?? {}).sort((a, b) => b[1] - a[1]);
  const dir = (k: string) => (e.detail?.axis?.[k] === "x" ? " sağa-sola" : e.detail?.axis?.[k] === "y" ? " yuxarı-aşağı" : "");
  if (e.max_shift > 4)
    out.push(`${e.detail?.planned ? "planlı hərəkət (menyu)" : "tərpəndi"}: ${moves.slice(0, 3).map(([k, v]) => `${PART[k] ?? k}${dir(k)} ${v}px`).join(", ")}`);
  if (e.max_frame > 120) out.push(`dondu ${e.max_frame} ms`);
  if (e.vp_change > 8) out.push(`ekran hündürlüyü ${e.vp_change}px dəyişdi (Safari paneli)`);
  return out.join(" · ");
}

/** Admin → Sürət: shakes / freezes measured on real phones after screen changes (lib-smooth). */
export function SpeedPanel() {
  const { toast } = useApp();
  const [days, setDays] = useState<1 | 7>(7);
  const [data, setData] = useState<Data | null>(null);
  const load = () =>
    api<Data>(`/perf/admin?days=${days}`)
      .then(setData)
      .catch((e) => toast((e as Error).message));
  useEffect(() => {
    load();
  }, [days]); // eslint-disable-line react-hooks/exhaustive-deps

  const copyAll = () => {
    if (!data) return;
    const g = data.groups.map((x) => `- ${x.route} · ${x.device}: ${x.n}× (titrəmə ${x.shakes}, donma ${x.freezes}, Safari paneli ${x.vp}; ən pis ${x.worst_shift}px / ${x.worst_frame} ms)`);
    const r = data.recent.slice(0, 20).map((e) => `- ${e.from_route} → ${e.route} · ${e.device}${e.swipe ? " · barmaqla" : ""} · ${what(e)} · ekran ${e.detail?.w}×${e.detail?.h}${e.detail?.trace ? ` · kadrlar ${e.detail.trace}` : ""}`);
    copyText(`Flex — real telefonlarda keçid ölçmələri (${days === 1 ? "24 saat" : "7 gün"}):\n\nEkranlar:\n${g.join("\n")}\n\nSon hadisələr:\n${r.join("\n")}`);
    toast("Kopyalandı — Claude-a yapışdır");
  };
  const clear = async () => {
    if (!confirm("Bütün ölçmələr silinsin?")) return;
    await api("/perf/admin", { method: "DELETE" }).catch((x) => toast((x as Error).message));
    load();
  };

  if (!data) return <div className="spinner" />;
  return (
    <div>
      <div className="err-head">
        <div className="err-stat">
          <b>{data.total}</b>
          <span>pis keçid</span>
        </div>
        <div className="err-stat">
          <b>{data.users}</b>
          <span>istifadəçi</span>
        </div>
        <div className="segmented sm">
          <button className={days === 1 ? "on" : ""} onClick={() => setDays(1)}>
            24 saat
          </button>
          <button className={days === 7 ? "on" : ""} onClick={() => setDays(7)}>
            7 gün
          </button>
        </div>
      </div>
      <p className="faint" style={{ margin: "4px 0 8px", fontSize: 13 }}>
        Hər ekran dəyişəndə müştərinin öz telefonunda 1 saniyə ölçülür: ekran hissəsi tərpənib dayandısa (titrəmə), kadr gecikdisə (donma) və ya Safari paneli
        ekran hündürlüyünü dəyişdisə, buraya düşür. Yalnız pis keçidlər göndərilir.
      </p>
      {data.total > 0 && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
          <button className="chip err-copy" onClick={copyAll}>
            <IconCopy size={14} /> Hamısını kopyala
          </button>
          <button className="chip err-copy" onClick={clear}>
            <IconTrash size={14} /> Təmizlə
          </button>
        </div>
      )}
      {data.total === 0 && <div className="tool-empty">Pis keçid yoxdur.</div>}
      {data.groups.map((x) => (
        <div key={x.route + x.device} className="inbox-item err-item">
          <div className="inbox-meta">
            <b style={{ color: "var(--text)" }}>{x.route}</b>
            <span>· {x.device}</span>
            <span style={{ flex: 1 }} />
            <span>{ago(x.last)}</span>
          </div>
          <div className="inbox-meta">
            {x.n}× · titrəmə {x.shakes} · donma {x.freezes} · Safari paneli {x.vp} · ən pis {x.worst_shift}px / {x.worst_frame} ms
          </div>
        </div>
      ))}
      {data.recent.length > 0 && <h3 className="settings-h3" style={{ marginTop: 16 }}>Son hadisələr</h3>}
      {data.recent.map((e) => (
        <div key={e.id} className="inbox-item err-item">
          <div className="inbox-meta">
            <span>
              {e.from_route} → <b style={{ color: "var(--text)" }}>{e.route}</b>
            </span>
            <span>· {e.device}</span>
            {e.swipe && <span>· barmaqla</span>}
            {e.detail?.admin && <span>· sən</span>}
            <span style={{ flex: 1 }} />
            <span>{ago(e.at)}</span>
          </div>
          <div className="err-msg" style={{ cursor: "default" }}>{what(e)}</div>
        </div>
      ))}
    </div>
  );
}
