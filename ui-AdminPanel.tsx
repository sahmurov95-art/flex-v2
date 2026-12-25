import { useCallback, useEffect, useState } from "react";
import { copyText } from "./lib-ux";
import { AdminToday } from "./ui-AdminToday";
import type { ReactNode } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";
import { IconSearch } from "./ui-Icons";
import { AssistantProfileEditor } from "./ui-AssistantProfile";

interface AdminUser {
  id: string;
  name: string;
  email: string;
  credits: number;
  banned: boolean;
  created_at: string;
  chats: number;
}
interface Settings {
  pricing: { starterFreeCredits: number; imageCreditCost: number; videoCreditCost: number; runwayVideoCreditCost: number; cinemaVideoCreditCost?: number; musicCreditCost?: number; gameCreditCost?: number; gameEditCreditCost?: number };
  engines: Record<string, boolean>;
  announcement: { enabled: boolean; text: string };
}
interface State {
  stats: { users: number; newToday: number; active1?: number; active7?: number; active30?: number; paid?: number; freePool?: { spent: number; pool: number }; usage: Record<string, { total: number; last7: number }> };
  users: AdminUser[];
  settings: Settings;
}

const ENGINE_LABELS: Record<string, string> = {
  imagePrimary: "Flex Vision (şəkil)",
  imageStudio: "Vision Studio (FAL · FLUX.2 pro)",
  imageOpenAI: "GPT Image — ən güclü şəkil (OPENAI_API_KEY)",
  autoCode: "Kod/sayt sorğularında avtomatik Claude (Plus → Sonnet, Pro/Max → Opus)",
  videoCinema: "Video Cinema 1080p",
  videoMotion: "Video Motion (fal · Meta Muse Video 2)",
  videoFast: "Video Fast 720p",
  videoRunway: "Video Runway Gen-4.5 (RUNWAY_API_KEY)",
  voice: "Səsli söhbət",
  music: "Mahnı (fal · MiniMax Music)",
  games: "Oyunlar (Claude Opus/Sonnet, ehtiyat Gemini Pro)",
  autoTools: "Avto alətlər (veb axtarışı / Python sualdan özü seçilir)",
  chatClaude: "Claude modelləri (ANTHROPIC_API_KEY)",
  chatOpenAI: "OpenAI GPT (OPENAI_API_KEY)",
  googleConnectors: "Google Drive / Gmail / Təqvim qoşulması — Google yoxlaması bitəndən sonra aç (admin həmişə görür)",
};

/** Standalone page, or embedded inside Settings (no own scroll/title). */
function Wrap({ embedded, children }: { embedded: boolean; children: ReactNode }) {
  if (embedded) return <div className="admin-embedded">{children}</div>;
  return (
    <div className="admin scroll">
      <div className="admin-inner">
        <h1>Admin panel</h1>
        {children}
      </div>
    </div>
  );
}

export function AdminPanel({ embedded = false, onNavigate }: { embedded?: boolean; onNavigate?: (h: string) => void }) {
  const { toast } = useApp();
  const [state, setState] = useState<State | null>(null);
  const [query, setQuery] = useState("");
  const [pricing, setPricing] = useState<Settings["pricing"] | null>(null);
  const [announcement, setAnnouncement] = useState({ enabled: false, text: "" });

  const load = useCallback(
    async (q = "") => {
      try {
        const s = await api<State>(`/admin/state?q=${encodeURIComponent(q)}`);
        setState(s);
        setPricing(s.settings.pricing);
        setAnnouncement(s.settings.announcement);
      } catch (e) {
        toast((e as Error).message);
      }
    },
    [toast]
  );

  useEffect(() => {
    load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const id = setTimeout(() => load(query), 300);
    return () => clearTimeout(id);
  }, [query]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveSettings = async (patch: Partial<Settings>) => {
    try {
      const r = await api<{ settings: Settings }>("/admin/settings", { method: "PUT", body: patch });
      setState((s) => (s ? { ...s, settings: r.settings } : s));
      toast("Yadda saxlanıldı");
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const adjust = async (u: AdminUser, delta: number) => {
    try {
      const r = await api<{ user: { credits: number } }>(`/admin/users/${u.id}/credits`, { body: { delta } });
      setState((s) => s && { ...s, users: s.users.map((x) => (x.id === u.id ? { ...x, credits: r.user.credits } : x)) });
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const toggleBan = async (u: AdminUser) => {
    try {
      await api(`/admin/users/${u.id}/ban`, { body: { banned: !u.banned } });
      setState((s) => s && { ...s, users: s.users.map((x) => (x.id === u.id ? { ...x, banned: !u.banned } : x)) });
    } catch (e) {
      toast((e as Error).message);
    }
  };

  if (!state || !pricing) {
    return (
      <div className={embedded ? "" : "admin"} style={{ display: "grid", placeItems: "center", padding: 32 }}>
        <div className="spinner" />
      </div>
    );
  }

  const usage = (k: string) => state.stats.usage[k] ?? { total: 0, last7: 0 };
  const stats = [
    { label: "İstifadəçilər", value: state.stats.users, delta: `+${state.stats.newToday} bu gün` },
    { label: "Chat sorğuları", value: usage("chat").total, delta: `${usage("chat").last7} son 7 gün` },
    { label: "Şəkillər", value: usage("image").total, delta: `${usage("image").last7} son 7 gün` },
    { label: "Videolar", value: usage("video").total, delta: `${usage("video").last7} son 7 gün` },
    { label: "Səsli sessiyalar", value: usage("voice").total, delta: `${usage("voice").last7} son 7 gün` },
  ];

  return (
    <Wrap embedded={embedded}>
        {onNavigate && <AdminToday newToday={state.stats.newToday} users={state.stats.users} stats={state.stats} onNavigate={onNavigate} />}

        <div className="stat-grid">
          {stats.map((s) => (
            <div className="stat" key={s.label}>
              <div className="label">{s.label}</div>
              <div className="value">{s.value.toLocaleString()}</div>
              <div className="delta">{s.delta}</div>
            </div>
          ))}
        </div>

        <h3>İstifadəçilər</h3>
        <div className="search-box" style={{ margin: "0 0 10px", maxWidth: 360 }}>
          <IconSearch size={15} />
          <input className="input" placeholder="E-poçt və ya ad" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="card table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Ad</th>
                <th>E-poçt</th>
                <th>Söhbət</th>
                <th>Kredit</th>
                <th>Qoşulub</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {state.users.map((u) => (
                <tr key={u.id}>
                  <td>{u.name}</td>
                  <td className="muted">{u.email}</td>
                  <td>{u.chats}</td>
                  <td>
                    <div className="row" style={{ flexWrap: "nowrap" }}>
                      <button className="icon-btn sm" onClick={() => adjust(u, -10)} aria-label="-10">
                        −
                      </button>
                      <span style={{ minWidth: 36, textAlign: "center" }}>{u.credits}</span>
                      <button className="icon-btn sm" onClick={() => adjust(u, 10)} aria-label="+10">
                        +
                      </button>
                      <button
                        className="btn btn-ghost"
                        style={{ height: 30, padding: "0 8px", fontSize: 13 }}
                        onClick={() => {
                          const v = Number(prompt("Neçə kredit əlavə edilsin? (mənfi = çıxılsın)", "50"));
                          if (Number.isInteger(v) && v !== 0) adjust(u, v);
                        }}
                      >
                        Dəyiş
                      </button>
                    </div>
                  </td>
                  <td className="faint">{new Date(u.created_at).toLocaleDateString()}</td>
                  <td>{u.banned ? <span className="badge bad">Dayandırılıb</span> : <span className="badge">Aktiv</span>}</td>
                  <td>
                    <button className={`btn btn-ghost${u.banned ? "" : " btn-danger"}`} style={{ height: 30, fontSize: 13 }} onClick={() => toggleBan(u)}>
                      {u.banned ? "Bərpa et" : "Dayandır"}
                    </button>
                  </td>
                </tr>
              ))}
              {state.users.length === 0 && (
                <tr>
                  <td colSpan={7} className="faint" style={{ textAlign: "center", padding: 24 }}>
                    İstifadəçi tapılmadı
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <h3>Qiymətlər (kredit)</h3>
        <div className="card" style={{ padding: 16 }}>
          <div className="row" style={{ gap: 16, alignItems: "flex-end" }}>
            {(
              [
                ["starterFreeCredits", "Yeni istifadəçiyə"],
                ["imageCreditCost", "1 şəkil"],
                ["videoCreditCost", "1 video (5 san)"],
                ["runwayVideoCreditCost", "1 Runway video (5 san)"],
                ["cinemaVideoCreditCost", "1 Google video, əl ilə seçiləndə (5 san)"],
                ["musicCreditCost", "1 mahnı"],
                ["gameCreditCost", "1 yeni oyun"],
                ["gameEditCreditCost", "1 oyun dəyişikliyi"],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="field" style={{ marginTop: 0, width: 150 }}>
                <span style={{ fontSize: 13 }}>{label}</span>
                <input
                  className="input"
                  type="number"
                  min={0}
                  value={pricing[k]}
                  onChange={(e) => setPricing({ ...pricing, [k]: Number(e.target.value) })}
                />
              </label>
            ))}
            <button className="btn btn-primary" onClick={() => saveSettings({ pricing })}>
              Yadda saxla
            </button>
          </div>
          <p className="faint" style={{ fontSize: 13, margin: "12px 0 0" }}>Chat bütün istifadəçilər üçün pulsuzdur.</p>
        </div>

        <h3>Mühərriklər</h3>
        <div className="card">
          {Object.entries(state.settings.engines).map(([k, on]) => (
            <div className="setting-row" key={k}>
              <span>{ENGINE_LABELS[k] ?? k}</span>
              <button
                className={`switch${on ? " on" : ""}`}
                role="switch"
                aria-checked={on}
                onClick={() => saveSettings({ engines: { ...state.settings.engines, [k]: !on } })}
              />
            </div>
          ))}
        </div>

        <h3>Tərcümələr</h3>
        <I18nStatus />
        <div className="card">
          <p className="faint" style={{ fontSize: 13, margin: "0 0 10px" }}>
            Azərbaycan və ingilis dili əl ilə yazılıb, qalan dillər avtomatik tərcümədir. Bir dildə səhv görsən, onu yenidən tərcümə etdir — bu dilin ilk açılışında yenidən hazırlanacaq.
          </p>
          <div className="i18n-reset">
            {["tr", "ru", "de", "fr", "es", "ar"].map((code) => (
              <button
                key={code}
                className="btn btn-secondary"
                onClick={async () => {
                  try {
                    await api("/i18n/admin/reset", { method: "POST", body: { lang: code } });
                    toast(`${code.toUpperCase()}: yenidən tərcümə olunacaq`);
                  } catch (e) {
                    toast((e as Error).message);
                  }
                }}
              >
                {code.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        <ApiKeys />

        <h3>Elan</h3>
        <div className="card" style={{ padding: 16, display: "grid", gap: 12 }}>
          <div className="row" style={{ justifyContent: "space-between" }}>
            <span>Bütün istifadəçilərə göstər</span>
            <button
              className={`switch${announcement.enabled ? " on" : ""}`}
              role="switch"
              aria-checked={announcement.enabled}
              onClick={() => setAnnouncement((a) => ({ ...a, enabled: !a.enabled }))}
            />
          </div>
          <input
            className="input"
            maxLength={280}
            placeholder="Məsələn: Yeni Flex Pro modeli artıq aktivdir!"
            value={announcement.text}
            onChange={(e) => setAnnouncement((a) => ({ ...a, text: e.target.value }))}
          />
          <div>
            <button className="btn btn-primary" onClick={() => saveSettings({ announcement })}>
              Yadda saxla
            </button>
          </div>
        </div>
    </Wrap>
  );
}

interface ApiKey {
  id: string;
  name: string;
  hint: string;
  created_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
}

/** Keys for the server-to-server /v1/chat API (e.g. viviinn.com Edge Function). */
function ApiKeys() {
  const { toast } = useApp();
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [name, setName] = useState("viviinn");
  const [fresh, setFresh] = useState<string | null>(null);
  const [editing, setEditing] = useState<ApiKey | null>(null);

  const load = useCallback(() => {
    api<{ keys: ApiKey[] }>("/admin/api-keys")
      .then((r) => setKeys(r.keys))
      .catch((e) => toast((e as Error).message));
  }, [toast]);
  useEffect(load, [load]);

  const create = async () => {
    try {
      const r = await api<{ key: string }>("/admin/api-keys", { body: { name: name.trim() || "default" } });
      setFresh(r.key);
      load();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const revoke = async (k: ApiKey) => {
    if (!confirm(`"${k.name}" (${k.hint}) açarı ləğv edilsin? Bu açarla gələn sorğular dərhal 401 alacaq.`)) return;
    try {
      await api(`/admin/api-keys/${k.id}`, { method: "DELETE" });
      load();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  return (
    <>
      <h3>API açarları (/v1/chat)</h3>
      <div className="card" style={{ padding: 16, display: "grid", gap: 12 }}>
        <div className="row">
          <input className="input" style={{ maxWidth: 240 }} placeholder="Açarın adı" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn btn-primary" onClick={create}>
            Yeni açar yarat
          </button>
        </div>
        {fresh && (
          <div className="error-card" style={{ borderColor: "var(--border-strong)", background: "var(--bg-active)", display: "grid", gap: 8 }}>
            <strong>Açar yalnız indi göstərilir — kopyalayıb Supabase Secrets-ə əlavə edin:</strong>
            <code style={{ wordBreak: "break-all", fontFamily: "var(--font-mono)", fontSize: 13 }}>{fresh}</code>
            <div className="row">
              <button
                className="btn btn-secondary"
                onClick={() => void copyText(fresh).then((ok) => ok && toast("Kopyalandı"))}
              >
                Kopyala
              </button>
              <button className="btn btn-ghost" onClick={() => setFresh(null)}>
                Gizlət
              </button>
            </div>
          </div>
        )}
        {keys.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Ad</th>
                  <th>Açar</th>
                  <th>Yaradılıb</th>
                  <th>Son istifadə</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {keys.map((k) => (
                  <tr key={k.id}>
                    <td>{k.name}</td>
                    <td style={{ fontFamily: "var(--font-mono)", fontSize: 13 }}>{k.hint}</td>
                    <td className="faint">{new Date(k.created_at).toLocaleDateString()}</td>
                    <td className="faint">{k.last_used_at ? new Date(k.last_used_at).toLocaleString() : "—"}</td>
                    <td>{k.revoked_at ? <span className="badge bad">Ləğv edilib</span> : <span className="badge">Aktiv</span>}</td>
                    <td>
                      {!k.revoked_at && (
                        <div className="row" style={{ flexWrap: "nowrap", gap: 4 }}>
                          <button className="btn btn-secondary" style={{ height: 30, fontSize: 13 }} onClick={() => setEditing(k)}>
                            Asistent
                          </button>
                          <button className="btn btn-ghost btn-danger" style={{ height: 30, fontSize: 13 }} onClick={() => revoke(k)}>
                            Ləğv et
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {editing && <AssistantProfileEditor key={editing.id} keyId={editing.id} keyName={editing.name} onClose={() => setEditing(null)} />}
      </div>
    </>
  );
}


/** How complete each automatic language is + one tap to finish them all now. */
function I18nStatus() {
  const { toast } = useApp();
  const [st, setSt] = useState<{ total: number; items: Array<{ lang: string; have: number }>; warming: boolean } | null>(null);
  const load = () => api<typeof st>("/i18n/admin/status").then((r) => setSt(r && Array.isArray(r.items) ? r : null)).catch(() => {});
  useEffect(() => {
    void load();
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, []);
  if (!st) return null;
  const items = [...st.items].sort((a, b) => a.have - b.have);
  const done = items.filter((i) => i.have >= st.total).length;
  return (
    <div className="card" style={{ padding: 14, marginBottom: 10 }}>
      <div className="row" style={{ justifyContent: "space-between", gap: 10 }}>
        <strong style={{ fontSize: 14 }}>
          {done}/{items.length} dil tam · {st.total} mətn
        </strong>
        <button
          className="btn btn-secondary"
          onClick={async () => {
            try {
              await api("/i18n/admin/warm", { method: "POST" });
              toast("Tərcümə başladı — bir neçə dəqiqə çəkə bilər");
              setTimeout(load, 3000);
            } catch (e) {
              toast((e as Error).message);
            }
          }}
        >
          {st.warming ? "Gedir…" : "İndi tamamla"}
        </button>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
        {items.map((i) => {
          const p = Math.floor((i.have / st.total) * 100);
          return (
            <span key={i.lang} className="chip" style={{ fontSize: 12, opacity: p >= 100 ? 0.6 : 1 }}>
              {i.lang.toUpperCase()} {p}%
            </span>
          );
        })}
      </div>
    </div>
  );
}
