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
  lang?: string | null;
  source?: string | null;
  name?: string | null;
  draft?: string | null;
  analysis?: string | null;
  reply?: string | null;
  replied_at?: string | null;
}

/** Admin → Müraciətlər: messages sent from the landing page / Settings → Support. */
export function SupportInbox() {
  const { toast, lang } = useApp();
  const [items, setItems] = useState<SupportMessage[] | null>(null);
  const [filter, setFilter] = useState<"all" | "flex" | "viviinn">("all");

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
    window.dispatchEvent(new Event("flex:inbox-changed"));
  };
  const remove = async (m: SupportMessage) => {
    setItems((list) => list?.filter((x) => x.id !== m.id) ?? null);
    await api(`/support/admin/${m.id}`, { method: "DELETE" }).catch((e) => toast((e as Error).message));
    window.dispatchEvent(new Event("flex:inbox-changed"));
  };

  if (!items) return <div className="spinner" />;
  const src = (m: SupportMessage) => (m.source === "viviinn" ? "viviinn" : "flex");
  const shown = filter === "all" ? items : items.filter((m) => src(m) === filter);
  const unread = shown.filter((m) => m.status === "new").length;
  const newOf = (f: "flex" | "viviinn") => items.filter((m) => src(m) === f && m.status === "new").length;
  return (
    <div>
      <div className="segmented inbox-filter" role="tablist">
        {(
          [
            ["all", "Hamısı", items.filter((m) => m.status === "new").length],
            ["flex", "Flex", newOf("flex")],
            ["viviinn", "Viviinn", newOf("viviinn")],
          ] as const
        ).map(([k, label, n]) => (
          <button key={k} role="tab" aria-selected={filter === k} className={filter === k ? "on" : ""} onClick={() => setFilter(k)}>
            {label}
            {n > 0 && <span className="red-badge inline">{n}</span>}
          </button>
        ))}
      </div>
      <p className="faint" style={{ marginTop: 0 }}>
        {shown.length ? `${unread} yeni · cəmi ${shown.length}` : filter === "viviinn" ? "Viviinn-dən hələ müraciət yoxdur. Viviinn-in əlaqə forması qoşulanda burada görünəcək." : "Hələ müraciət yoxdur."} — Flex hər müraciətə cavab hazırlayır; oxu, düzəlt, göndər.
      </p>
      {shown.map((m) => (
        <div key={m.id} className={`inbox-item${m.status === "done" ? " done" : ""}`}>
          <div className="inbox-meta">
            {m.status === "new" && <span className="badge">Yeni</span>}
            {src(m) === "viviinn" && <span className="badge src-viv">Viviinn</span>}
            {m.name && <b>{m.name}</b>}
            <a href={`mailto:${m.email}?subject=${encodeURIComponent(src(m) === "viviinn" ? "Viviinn dəstək" : "Flex dəstək")}`}>{m.email}</a>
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
          <ReplyBox m={m} onSent={(text) => setItems((l) => l?.map((x) => (x.id === m.id ? { ...x, status: "done", reply: text, draft: text, replied_at: new Date().toISOString() } : x)) ?? null)} />
        </div>
      ))}
    </div>
  );
}

/** AI draft → edit → send. Nothing goes out without the admin's tap. */
function ReplyBox({ m, onSent }: { m: SupportMessage; onSent: (text: string) => void }) {
  const { toast, lang } = useApp();
  const [text, setText] = useState(m.reply ?? m.draft ?? "");
  const [analysis, setAnalysis] = useState(m.analysis ?? "");
  const [open, setOpen] = useState(m.status === "new" && !m.reply);
  const [busy, setBusy] = useState<"" | "draft" | "send">("");
  if (m.reply && !open)
    return (
      <div className="inbox-reply sent">
        <div className="inbox-meta">✓ Cavab göndərilib{m.replied_at ? ` · ${new Date(m.replied_at).toLocaleString(lang)}` : ""}</div>
        <pre>{m.reply}</pre>
      </div>
    );
  if (!open)
    return (
      <button className="btn btn-secondary sm" style={{ marginTop: 8 }} onClick={() => setOpen(true)}>
        Cavab yaz
      </button>
    );
  const regen = async () => {
    setBusy("draft");
    try {
      const r = await api<{ draft: string; analysis?: string }>(`/support/admin/${m.id}/draft`, { method: "POST" });
      setText(r.draft);
      setAnalysis(r.analysis ?? "");
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const send = async () => {
    if (!confirm(`Cavab ${m.email} ünvanına göndərilsin?`)) return;
    setBusy("send");
    try {
      await api(`/support/admin/${m.id}/send`, { method: "POST", body: { text } });
      toast("Cavab göndərildi");
      onSent(text);
      window.dispatchEvent(new Event("flex:inbox-changed"));
      setOpen(false);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  return (
    <div className="inbox-reply">
      {analysis && (
        <details className="inbox-analysis" open>
          <summary>🔍 Flex-in təhlili — yalnız sənə görünür</summary>
          <pre>{analysis}</pre>
        </details>
      )}
      <div className="inbox-meta">
        <b>Müştəriyə cavab</b>
        <span style={{ flex: 1 }} />
        <button className="btn btn-secondary sm" disabled={!!busy} onClick={regen}>
          {busy === "draft" ? "Yazılır…" : text ? "Yenidən yaz" : "Cavab hazırla"}
        </button>
      </div>
      <textarea
        className="input inbox-draft"
        value={text}
        placeholder={busy === "draft" ? "Flex cavab hazırlayır…" : "Cavab hələ hazır deyil — “Cavab hazırla” düyməsini bas."}
        onChange={(e) => setText(e.target.value)}
        rows={Math.min(18, Math.max(6, text.split("\n").length + 1))}
      />
      <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
        <button className="btn btn-primary" disabled={!!busy || text.trim().length < 5} onClick={send}>
          {busy === "send" ? "Göndərilir…" : "Göndər"}
        </button>
        <button className="btn btn-secondary" disabled={!!busy} onClick={() => setOpen(false)}>
          Bağla
        </button>
      </div>
    </div>
  );
}
