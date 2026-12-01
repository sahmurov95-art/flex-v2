import { useEffect, useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";
import { IconCheck, IconTrash } from "./ui-Icons";

interface SupportMessage {
  id: string;
  user_id: string | null;
  email: string;
  message: string;
  page: string;
  status: "new" | "done";
  created_at: string;
}

/** Admin → Müraciətlər: messages sent from the landing page / Settings → Support. */
export function SupportInbox() {
  const { toast, lang } = useApp();
  const [items, setItems] = useState<SupportMessage[] | null>(null);

  const load = () =>
    api<{ items: SupportMessage[] }>("/support/admin")
      .then((r) => setItems(r.items))
      .catch((e) => toast((e as Error).message));
  useEffect(() => {
    load();
  }, []);

  const setStatus = async (m: SupportMessage, status: "new" | "done") => {
    setItems((list) => list?.map((x) => (x.id === m.id ? { ...x, status } : x)) ?? null);
    await api(`/support/admin/${m.id}`, { method: "PATCH", body: { status } }).catch((e) => toast((e as Error).message));
  };
  const remove = async (m: SupportMessage) => {
    setItems((list) => list?.filter((x) => x.id !== m.id) ?? null);
    await api(`/support/admin/${m.id}`, { method: "DELETE" }).catch((e) => toast((e as Error).message));
  };

  if (!items) return <div className="spinner" />;
  const unread = items.filter((m) => m.status === "new").length;
  return (
    <div>
      <p className="faint" style={{ marginTop: 0 }}>
        {items.length ? `${unread} yeni · cəmi ${items.length}` : "Hələ müraciət yoxdur."} — cavabı e-poçt ilə yazın.
      </p>
      {items.map((m) => (
        <div key={m.id} className={`inbox-item${m.status === "done" ? " done" : ""}`}>
          <div className="inbox-meta">
            {m.status === "new" && <span className="badge">Yeni</span>}
            <a href={`mailto:${m.email}?subject=${encodeURIComponent("Flex dəstək")}`}>{m.email}</a>
            <span>{new Date(m.created_at).toLocaleString(lang)}</span>
            {m.user_id && <span>· istifadəçi</span>}
            <span style={{ flex: 1 }} />
            <button className="icon-btn" title={m.status === "new" ? "Həll olundu" : "Yenidən aç"} onClick={() => setStatus(m, m.status === "new" ? "done" : "new")}>
              <IconCheck size={16} />
            </button>
            <button className="icon-btn" title="Sil" onClick={() => remove(m)}>
              <IconTrash size={16} />
            </button>
          </div>
          <pre>{m.message}</pre>
          {m.page && <div className="inbox-meta">{m.page}</div>}
        </div>
      ))}
    </div>
  );
}
