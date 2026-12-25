import { useEffect, useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";
import { IconCheck, IconCopy, IconTrash } from "./ui-Icons";
import { copyText } from "./lib-ux";

interface ErrorRow {
  id: string;
  source: "server" | "client";
  message: string;
  stack: string;
  url: string;
  user_agent: string;
  count: number;
  users: number;
  resolved: boolean;
  first_seen: string;
  last_seen: string;
  resolved_by?: "admin" | "fix" | "quiet" | null;
  resolved_at?: string | null;
  fix_note?: string | null;
  reopened?: number;
}

const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "indicə";
  if (m < 60) return `${m} dəq əvvəl`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} saat əvvəl`;
  return `${Math.round(h / 24)} gün əvvəl`;
};

const device = (ua: string) =>
  /iPhone|iPad/.test(ua) ? "iPhone" : /Android/.test(ua) ? "Android" : /Mac OS/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : ua ? "Brauzer" : "";

/** Admin → Xətalar: grouped server and browser errors. */
export function ErrorsPanel() {
  const { toast } = useApp();
  const [showResolved, setShowResolved] = useState(false);
  const [data, setData] = useState<{ errors: ErrorRow[]; open: number; today: number } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = () =>
    api<{ errors: ErrorRow[]; open: number; today: number }>(`/errors${showResolved ? "?resolved=1" : ""}`)
      .then(setData)
      .catch((e) => toast((e as Error).message));
  useEffect(() => {
    load();
  }, [showResolved]); // eslint-disable-line react-hooks/exhaustive-deps

  const resolve = async (e: ErrorRow) => {
    setData((d) => (d ? { ...d, errors: d.errors.filter((x) => x.id !== e.id), open: d.open - (e.resolved ? -1 : 1) } : d));
    await api(`/errors/${e.id}`, { method: "PATCH", body: { resolved: !e.resolved } }).catch((x) => toast((x as Error).message));
  };
  const remove = async (e: ErrorRow) => {
    setData((d) => (d ? { ...d, errors: d.errors.filter((x) => x.id !== e.id) } : d));
    await api(`/errors/${e.id}`, { method: "DELETE" }).catch((x) => toast((x as Error).message));
  };

  // One tap → every open error as plain text, to paste into a chat with Claude for fixing (no ids, already redacted).
  const copyAll = () => {
    const list = (data?.errors ?? []).map((e, i) => {
      const frame = (e.stack.split("\n").find((l) => /at |@/.test(l)) ?? "").trim();
      return `${i + 1}. [${e.source === "server" ? "Server" : "Sayt"}] ${e.count}× · ${e.users} istifadəçi · ${ago(e.last_seen)}${device(e.user_agent) ? " · " + device(e.user_agent) : ""}${e.reopened ? ` · yenidən çıxıb ${e.reopened}×` : ""}\n   ${e.message}${e.url ? `\n   Səhifə: ${e.url}` : ""}${frame ? `\n   ${frame}` : ""}`;
    });
    copyText(`Flex — açıq xətalar (${list.length}):\n\n${list.join("\n\n")}`);
    toast("Kopyalandı — Claude-a yapışdır");
  };

  if (!data) return <div className="spinner" />;
  return (
    <div>
      <div className="err-head">
        <div className="err-stat">
          <b>{data.open}</b>
          <span>açıq xəta</span>
        </div>
        <div className="err-stat">
          <b>{data.today}</b>
          <span>son 24 saatda</span>
        </div>
        <div className="segmented sm">
          <button className={!showResolved ? "on" : ""} onClick={() => setShowResolved(false)}>
            Açıq
          </button>
          <button className={showResolved ? "on" : ""} onClick={() => setShowResolved(true)}>
            Həll olunub
          </button>
        </div>
      </div>
      <p className="faint" style={{ margin: "4px 0 8px", fontSize: 13 }}>
        Eyni xətalar qruplaşdırılır. Düzəldilən xəta növbəti yeniləmədən sonra özü yaşıl olur; 3 gün təkrarlanmayan da. Yenidən çıxsa geri qayıdır və telefonuna bildiriş gəlir.
      </p>
      {!showResolved && data.errors.length > 0 && (
        <button className="chip err-copy" onClick={copyAll}>
          <IconCopy size={14} /> Hamısını kopyala
        </button>
      )}
      {data.errors.length === 0 && <div className="tool-empty">{showResolved ? "Həll olunmuş xəta yoxdur." : "Xəta yoxdur."}</div>}
      {data.errors.map((e) => (
        <div key={e.id} className={`inbox-item err-item${e.resolved ? " done" : ""}`}>
          <div className="inbox-meta">
            <span className={`badge ${e.source === "server" ? "srv" : "cli"}`}>{e.source === "server" ? "Server" : "Sayt"}</span>
            <span>
              {e.count}× · {e.users} istifadəçi · {ago(e.last_seen)}
            </span>
            {device(e.user_agent) && <span>· {device(e.user_agent)}</span>}
            {!e.resolved && (e.reopened ?? 0) > 0 && <span className="badge err-back">Yenidən çıxdı</span>}
            {e.resolved && (
              <span className={`badge err-fixed${e.resolved_by === "fix" ? " strong" : ""}`}>
                <IconCheck size={12} /> {e.resolved_by === "fix" ? "Düzəldi" : e.resolved_by === "quiet" ? "Təkrarlanmır" : "Həll olunub"}
              </span>
            )}
            <span style={{ flex: 1 }} />
            <button className="icon-btn" title={e.resolved ? "Yenidən aç" : "Həll olundu"} onClick={() => resolve(e)}>
              <IconCheck size={16} />
            </button>
            <button className="icon-btn" title="Sil" onClick={() => remove(e)}>
              <IconTrash size={16} />
            </button>
          </div>
          <button className="err-msg" onClick={() => setOpenId(openId === e.id ? null : e.id)}>
            {e.message}
          </button>
          {e.resolved && e.fix_note && <div className="err-note">{e.fix_note}</div>}
          {openId === e.id && (
            <>
              {e.url && <div className="inbox-meta">Səhifə: {e.url}</div>}
              <div className="inbox-meta">İlk dəfə: {new Date(e.first_seen).toLocaleString()}</div>
              {e.stack && <pre className="err-stack">{e.stack}</pre>}
            </>
          )}
        </div>
      ))}
    </div>
  );
}
