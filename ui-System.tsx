import { useCallback, useEffect, useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";
import { IconRefresh } from "./ui-Icons";

type State = "ok" | "warn" | "down" | "off";
interface Component {
  id: string;
  name: string;
  role: string;
  provider: string;
  state: State;
  latencyMs?: number;
  details: { label: string; value: string }[];
}
interface Report {
  checkedAt: string;
  overall: State;
  components: Component[];
  errors: { t: string; where: string; message: string }[];
}

const STATE_TEXT: Record<State, string> = {
  ok: "İşləyir",
  warn: "Diqqət",
  down: "İşləmir",
  off: "Qoşulmayıb",
};
const OVERALL_TEXT: Record<State, string> = {
  ok: "Bütün sistemlər işləyir",
  warn: "Sistem işləyir, amma diqqət tələb edən hissə var",
  down: "Sistemin bir hissəsi işləmir",
  off: "—",
};

/** Admin → Sistem: live architecture map and health of every external service Flex depends on. */
export function SystemStatus() {
  const { toast } = useApp();
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (force = false) => {
      setBusy(true);
      try {
        setReport(await api<Report>(`/admin/system${force ? "?force=1" : ""}`));
      } catch (e) {
        toast((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [toast]
  );

  useEffect(() => {
    load();
    const id = setInterval(() => load(), 30_000);
    return () => clearInterval(id);
  }, [load]);

  if (!report) {
    return (
      <div style={{ display: "grid", placeItems: "center", padding: 40 }}>
        <div className="spinner" />
      </div>
    );
  }

  const byId = Object.fromEntries(report.components.map((c) => [c.id, c]));
  const node = (id: string, label: string, sub: string) => {
    const c = byId[id];
    return (
      <div className={`arch-node s-${c?.state ?? "off"}`}>
        <span className="dot" />
        <div>
          <div className="arch-label">{label}</div>
          <div className="arch-sub">{sub}</div>
        </div>
      </div>
    );
  };

  return (
    <div className="system">
      <div className={`system-banner s-${report.overall}`}>
        <span className="dot" />
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 600 }}>{OVERALL_TEXT[report.overall]}</div>
          <div className="faint" style={{ fontSize: 12.5 }}>
            Son yoxlama: {new Date(report.checkedAt).toLocaleTimeString("az-AZ")} · hər 30 saniyədən bir yenilənir
          </div>
        </div>
        <button className="icon-btn" onClick={() => load(true)} disabled={busy} aria-label="Yenilə" title="İndi yoxla">
          {busy ? <span className="spinner" /> : <IconRefresh size={18} />}
        </button>
      </div>

      <div className="settings-label" style={{ marginTop: 22 }}>Arxitektura</div>
      <div className="arch card">
        <div className="arch-row">
          {node("github", "GitHub", "kod")}
          <span className="arch-arrow">→</span>
          {node("server", "Railway · Flex server", "24/7")}
        </div>
        <div className="arch-row">
          <div className="arch-node s-ok">
            <span className="dot" />
            <div>
              <div className="arch-label">İstifadəçilər</div>
              <div className="arch-sub">sayt / telefon</div>
            </div>
          </div>
          {node("viviinn", "viviinn.com", "/v1/chat API")}
          <span className="arch-arrow">→</span>
          {node("server", "Flex server", "giriş · chat · media")}
        </div>
        <div className="arch-row">
          {node("server", "Flex server", "")}
          <span className="arch-arrow">→</span>
          {node("database", "Baza", byId.database?.provider ?? "")}
          {node("gemini", "Gemini AI", "chat · şəkil · video · səs")}
          {node("anthropic", "Claude", "Fable · Opus · Sonnet · Haiku")}
          {node("openai", "OpenAI", "GPT Image · GPT")}
          {node("runway", "Runway", "video · Gen-4.5")}
          {node("fal", "FAL", "istəyə bağlı")}
        </div>
      </div>

      <div className="settings-label" style={{ marginTop: 22 }}>Komponentlər</div>
      <div className="system-grid">
        {report.components.map((c) => (
          <div key={c.id} className="card system-card">
            <div className="system-card-head">
              <div>
                <div style={{ fontWeight: 600 }}>{c.name}</div>
                <div className="faint" style={{ fontSize: 12.5 }}>{c.provider}</div>
              </div>
              <span className={`status-pill s-${c.state}`}>
                <span className="dot" />
                {STATE_TEXT[c.state]}
                {c.latencyMs !== undefined && c.state !== "down" ? ` · ${c.latencyMs} ms` : ""}
              </span>
            </div>
            <div className="muted" style={{ fontSize: 13, margin: "8px 0 10px" }}>{c.role}</div>
            <dl className="kv">
              {c.details.map((d) => (
                <div key={d.label}>
                  <dt>{d.label}</dt>
                  <dd>{d.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>

      <div className="settings-label" style={{ marginTop: 22 }}>Son xətalar</div>
      <div className="card" style={{ padding: report.errors.length ? 0 : 16 }}>
        {report.errors.length === 0 ? (
          <span className="faint">Server işə düşəndən bəri xəta yoxdur.</span>
        ) : (
          report.errors.map((e, i) => (
            <div key={i} className="error-row">
              <span className="badge bad">{e.where}</span>
              <span className="faint" style={{ fontSize: 12 }}>{new Date(e.t).toLocaleString("az-AZ")}</span>
              <div style={{ width: "100%", fontSize: 13, fontFamily: "var(--font-mono)", wordBreak: "break-word" }}>{e.message}</div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
