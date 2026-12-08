import { useEffect, useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";

interface Entry {
  id: string;
  title: string;
  content: string;
  status: "active" | "pending" | "off";
  source: "admin" | "auto";
  uses: number;
  updated_at: string;
}

/** Admin → Bilik: Flex's knowledge base (owner's facts + learned facts waiting for approval) and the training set. */
export function KnowledgePanel() {
  const { toast } = useApp();
  const [data, setData] = useState<{ items: Entry[]; examples: number; optins: number } | null>(null);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const fail = (e: unknown) => toast((e as Error).message);
  const load = () => api<{ items: Entry[]; examples: number; optins: number }>("/knowledge/admin").then(setData).catch(fail);
  useEffect(() => {
    load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!data) return <p className="faint">Yüklənir…</p>;
  const pending = data.items.filter((i) => i.status === "pending");
  const rest = data.items.filter((i) => i.status !== "pending");

  const save = async () => {
    try {
      if (editing) await api(`/knowledge/admin/${editing}`, { method: "PATCH", body: { title, content } });
      else await api("/knowledge/admin", { body: { title, content } });
      setTitle("");
      setContent("");
      setEditing(null);
      toast("Yadda saxlanıldı ✓");
      load();
    } catch (e) {
      fail(e);
    }
  };
  const setStatus = (id: string, status: Entry["status"]) => api(`/knowledge/admin/${id}`, { method: "PATCH", body: { status } }).then(load).catch(fail);
  const remove = (id: string) => api(`/knowledge/admin/${id}`, { method: "DELETE" }).then(load).catch(fail);

  const exportJsonl = async () => {
    try {
      const token = localStorage.getItem("flex.token") || "";
      const r = await fetch("/api/knowledge/admin/training.jsonl", { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) throw new Error("Yüklənmədi.");
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `flex-training-${new Date().toISOString().slice(0, 10)}.jsonl`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) {
      fail(e);
    }
  };

  const card = (i: Entry) => (
    <div key={i.id} className="kb-item">
      <div className="kb-head">
        <b>{i.title}</b>
        <span className={`kb-tag ${i.status}`}>
          {i.status === "pending" ? "Təsdiq gözləyir" : i.status === "active" ? "Aktiv" : "Söndürülüb"} · {i.source === "auto" ? "öyrənilib" : "sən"}
          {i.uses ? ` · ${i.uses} dəfə istifadə` : ""}
        </span>
      </div>
      <p>{i.content}</p>
      <div className="kb-actions">
        {i.status !== "active" && (
          <button className="btn btn-primary btn-sm" onClick={() => setStatus(i.id, "active")}>
            {i.status === "pending" ? "Təsdiqlə" : "Aç"}
          </button>
        )}
        {i.status === "active" && (
          <button className="btn btn-secondary btn-sm" onClick={() => setStatus(i.id, "off")}>
            Söndür
          </button>
        )}
        <button
          className="btn btn-secondary btn-sm"
          onClick={() => {
            setEditing(i.id);
            setTitle(i.title);
            setContent(i.content);
            window.scrollTo({ top: 0, behavior: "smooth" });
          }}
        >
          Düzəlt
        </button>
        <button className="btn btn-secondary btn-danger btn-sm" onClick={() => remove(i.id)}>
          {i.status === "pending" ? "Rədd et" : "Sil"}
        </button>
      </div>
    </div>
  );

  return (
    <div className="kb">
      <div className="settings-card kb-intro">
        <p style={{ margin: 0 }}>
          Flex hər cavabda buradakı <b>aktiv</b> bilikləri axtarır və uyğun olanı istifadə edir. Söhbətlərdən öyrənilən biliklər əvvəl
          <b> təsdiq gözləyir</b> — sən təsdiqləməsən, heç kimə göstərilmir.
        </p>
      </div>

      <div className="settings-card kb-form">
        <input className="input" placeholder="Başlıq (məs. Viviinn-də ləğv qaydası)" value={title} onChange={(e) => setTitle(e.target.value)} />
        <textarea className="input" rows={4} placeholder="Mətn: Flex bunu bilsin və istifadə etsin…" value={content} onChange={(e) => setContent(e.target.value)} />
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn btn-primary" disabled={title.trim().length < 2 || content.trim().length < 5} onClick={save}>
            {editing ? "Yadda saxla" : "Bilik əlavə et"}
          </button>
          {editing && (
            <button
              className="btn btn-secondary"
              onClick={() => {
                setEditing(null);
                setTitle("");
                setContent("");
              }}
            >
              Ləğv et
            </button>
          )}
        </div>
      </div>

      {pending.length > 0 && (
        <>
          <h3>Təsdiq gözləyir ({pending.length})</h3>
          {pending.map(card)}
        </>
      )}

      <h3>Bilik bazası ({rest.length})</h3>
      {rest.length ? rest.map(card) : <p className="faint">Hələ bilik yoxdur. Yuxarıdan əlavə et.</p>}

      <h3>Öyrənmə dəsti</h3>
      <div className="settings-card kb-train">
        <p style={{ margin: 0 }}>
          <b>{data.examples}</b> nümunə · <b>{data.optins}</b> istifadəçi razılıq verib. Razılıq verənlərin 👍 bəyəndiyi cavablar adsız
          (e-poçt, telefon, kart silinmiş) toplanır — gələcəkdə öz modelini öyrətmək üçün.
        </p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className="btn btn-secondary" disabled={!data.examples} onClick={exportJsonl}>
            JSONL yüklə
          </button>
          <button
            className="btn btn-secondary btn-danger"
            disabled={!data.examples}
            onClick={() => {
              if (confirm("Bütün öyrənmə nümunələri silinsin?")) api("/knowledge/admin/training", { method: "DELETE" }).then(load).catch(fail);
            }}
          >
            Hamısını sil
          </button>
        </div>
      </div>
    </div>
  );
}
