import { useEffect, useRef, useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";
import { IconX } from "./ui-Icons";

interface Profile {
  name: string;
  instructions: string;
  knowledge: string;
  strict: boolean;
  offTopicReply: string;
}

const VIVIINN_TEMPLATE: Profile = {
  name: "Vi",
  instructions:
    "Sən viviinn.com-un rəsmi köməkçisi Vi-sən. İstifadəçilərə otel, uçuş, transfer və tur seçimində, rezervasiya, ödəniş, ləğv və VIP üzvlük suallarında kömək edirsən. Qısa, səmimi və dəqiq cavab ver. Hər cavabın sonunda lazım olsa növbəti addımı təklif et (məsələn, axtarışa keçid və ya dəstəklə əlaqə).",
  knowledge: `# viviinn.com haqqında
viviinn — otellər, uçuşlar, transferlər və turlar bir yerdə. 38 dildə işləyir, 24/7 AI köməkçi Vi var.

# Xidmətlər
- Otellər: [necə axtarılır, hansı ölkələr, endirimlər]
- Uçuşlar: [hansı aviaşirkətlər, baqaj qaydaları]
- Transferlər: [hava limanı ↔ otel, qiymət necə hesablanır]
- Turlar: [hansı turlar var]

# Rezervasiya necə edilir
1. [addım]
2. [addım]

# Ödəniş
- Qəbul olunan kartlar/üsullar: [ ]
- Valyuta: [ ]

# Ləğv və geri qaytarma
- [qaydalar, müddətlər]

# VIP üzvlük
- [üstünlüklər, qiymət, necə qoşulmaq olar]

# Əlaqə və dəstək
- E-poçt: [ ]
- WhatsApp/telefon: [ ]
- İş saatları: [ ]

# Tez-tez verilən suallar
S: [sual]
C: [cavab]`,
  strict: true,
  offTopicReply: "Mən yalnız viviinn.com xidmətləri — otellər, uçuşlar, transferlər, turlar və rezervasiyalar barədə kömək edə bilərəm. Bununla bağlı sualınız varsa, məmnuniyyətlə kömək edərəm!",
};

/** Admin editor for the assistant a partner site (e.g. viviinn.com) gets through its API key. */
export function AssistantProfileEditor({ keyId, keyName, onClose }: { keyId: string; keyName: string; onClose: () => void }) {
  const { toast } = useApp();
  const [p, setP] = useState<Profile | null>(null);
  const [saving, setSaving] = useState(false);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<{ text: string; ms: number } | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    api<{ profile: Profile }>(`/admin/api-keys/${keyId}/profile`)
      .then((r) => setP(r.profile))
      .catch((e) => toast((e as Error).message));
  }, [keyId, toast]);

  // All hooks must run before the early return below (otherwise React crashes → black screen).
  const [voice, setVoice] = useState<{ state: string; lines: string[] } | null>(null);
  const callRef = useRef<{ stop: () => void } | null>(null);
  useEffect(() => () => callRef.current?.stop(), []);

  if (!p) return <div className="spinner" style={{ margin: 16 }} />;
  const set = (patch: Partial<Profile>) => setP({ ...p, ...patch });

  const save = async () => {
    setSaving(true);
    try {
      const r = await api<{ profile: Profile }>(`/admin/api-keys/${keyId}/profile`, { method: "PUT", body: p });
      setP(r.profile);
      toast("Yadda saxlanıldı — 1 dəqiqə ərzində saytda tətbiq olunur");
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    if (!question.trim()) return;
    setTesting(true);
    setAnswer(null);
    try {
      await api(`/admin/api-keys/${keyId}/profile`, { method: "PUT", body: p }); // test what is on screen
      setAnswer(await api<{ text: string; ms: number }>(`/admin/api-keys/${keyId}/test`, { body: { question } }));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setTesting(false);
    }
  };

  // Voice test: same embeddable client a partner site uses (/flex-voice.js).
  const voiceTest = async () => {
    if (callRef.current) {
      callRef.current.stop();
      callRef.current = null;
      return;
    }
    try {
      await api(`/admin/api-keys/${keyId}/profile`, { method: "PUT", body: p });
      const w = window as unknown as { FlexVoice?: { start: (o: Record<string, unknown>) => { stop: () => void } } };
      if (!w.FlexVoice)
        await new Promise<void>((ok, bad) => {
          const s = document.createElement("script");
          s.src = "/flex-voice.js";
          s.onload = () => ok();
          s.onerror = () => bad(new Error("flex-voice.js yüklənmədi"));
          document.head.appendChild(s);
        });
      const { token } = await api<{ token: string }>(`/admin/api-keys/${keyId}/voice-token`, { body: { language: "az" } });
      setVoice({ state: "connecting", lines: [] });
      callRef.current = w.FlexVoice!.start({
        token,
        url: `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/live`,
        onState: (state: string) => {
          setVoice((v) => ({ lines: v?.lines ?? [], state }));
          if (state === "closed" || state === "error") callRef.current = null;
        },
        onTranscript: (who: string, text: string) =>
          setVoice((v) => {
            const lines = [...(v?.lines ?? [])];
            const tag = who === "user" ? "Siz: " : `${p.name || "Vi"}: `;
            if (lines.length && lines[lines.length - 1].startsWith(tag)) lines[lines.length - 1] += text;
            else lines.push(tag + text);
            return { state: v?.state ?? "listening", lines: lines.slice(-8) };
          }),
        onError: (m: string) => toast(m),
      });
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const empty = !p.name && !p.instructions && !p.knowledge;

  return (
    <div className="card" style={{ padding: 16, display: "grid", gap: 14, marginTop: 12 }}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <strong>Asistent profili — “{keyName}” açarı</strong>
        <button className="icon-btn sm" onClick={onClose} aria-label="Bağla">
          <IconX size={16} />
        </button>
      </div>
      <p className="faint" style={{ margin: 0, fontSize: 13 }}>
        Bu açarla gələn bütün sorğulara (məsələn, viviinn.com-dan) bu profil tətbiq olunur. Asistent bilik bazasındakı məlumatla cavab
        verir, orada olmayanı uydurmur.
      </p>

      {empty && (
        <button className="btn btn-secondary" onClick={() => setP(VIVIINN_TEMPLATE)}>
          viviinn.com şablonu ilə doldur
        </button>
      )}

      <label className="field" style={{ marginTop: 0 }}>
        <span style={{ fontSize: 13, fontWeight: 500 }}>Asistentin adı</span>
        <input className="input" value={p.name} maxLength={60} placeholder="Vi" onChange={(e) => set({ name: e.target.value })} />
      </label>

      <label className="field" style={{ marginTop: 0 }}>
        <span style={{ fontSize: 13, fontWeight: 500 }}>Rolu və danışıq tərzi</span>
        <textarea className="input" rows={4} value={p.instructions} maxLength={8000} onChange={(e) => set({ instructions: e.target.value })} />
      </label>

      <label className="field" style={{ marginTop: 0 }}>
        <span style={{ fontSize: 13, fontWeight: 500 }}>Bilik bazası</span>
        <span className="hint">Xidmətlər, qiymətlər, qaydalar, əlaqə, tez-tez verilən suallar. Nə qədər dəqiq yazsan, cavablar o qədər doğru olar.</span>
        <textarea
          className="input"
          rows={14}
          value={p.knowledge}
          maxLength={60000}
          style={{ fontFamily: "var(--font-mono)", fontSize: 13 }}
          onChange={(e) => set({ knowledge: e.target.value })}
        />
        <span className="hint" style={{ textAlign: "right" }}>{p.knowledge.length.toLocaleString()} / 60 000</span>
      </label>

      <div className="setting-row" style={{ padding: 0, border: 0 }}>
        <div>
          <div>Yalnız bu mövzuda danışsın</div>
          <div className="faint" style={{ fontSize: 12.5 }}>Kənar suallara (kod, siyasət, ümumi biliklər...) cavab vermir</div>
        </div>
        <button className={`switch${p.strict ? " on" : ""}`} role="switch" aria-checked={p.strict} onClick={() => set({ strict: !p.strict })} />
      </div>

      {p.strict && (
        <label className="field" style={{ marginTop: 0 }}>
          <span style={{ fontSize: 13, fontWeight: 500 }}>Mövzudan kənar suala cavab</span>
          <input className="input" value={p.offTopicReply} maxLength={400} onChange={(e) => set({ offTopicReply: e.target.value })} />
          <span className="hint">İstifadəçinin dilinə avtomatik tərcümə olunur.</span>
        </label>
      )}

      <div>
        <button className="btn btn-primary" onClick={save} disabled={saving}>
          {saving ? <span className="spinner" /> : "Yadda saxla"}
        </button>
      </div>

      <div style={{ borderTop: "1px solid var(--border)", paddingTop: 14, display: "grid", gap: 10 }}>
        <strong style={{ fontSize: 14 }}>Sına</strong>
        <div className="row" style={{ flexWrap: "nowrap" }}>
          <input
            className="input"
            placeholder="Məsələn: Rezervasiyanı necə ləğv edim?"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && test()}
          />
          <button className="btn btn-secondary" onClick={test} disabled={testing || !question.trim()}>
            {testing ? <span className="spinner" /> : "Soruş"}
          </button>
        </div>
        {answer && (
          <div className="settings-card" style={{ whiteSpace: "pre-wrap", fontSize: 14 }}>
            {answer.text || "(boş cavab)"}
            <div className="faint" style={{ fontSize: 12, marginTop: 8 }}>{answer.ms} ms</div>
          </div>
        )}
        <div className="row" style={{ alignItems: "center", gap: 10 }}>
          <button className={`btn ${voice && voice.state !== "closed" && voice.state !== "error" ? "btn-primary" : "btn-secondary"}`} onClick={voiceTest}>
            {voice && voice.state !== "closed" && voice.state !== "error" ? "Zəngi bitir" : "🎙 Səslə sına"}
          </button>
          {voice && (
            <span className="faint" style={{ fontSize: 13 }}>
              {{ connecting: "qoşulur…", listening: "dinləyir — danışın", speaking: "danışır…", closed: "bitdi", error: "xəta" }[voice.state] ?? voice.state}
            </span>
          )}
        </div>
        {voice && voice.lines.length > 0 && (
          <div className="settings-card" style={{ fontSize: 14, display: "grid", gap: 6 }}>
            {voice.lines.map((l, i) => (
              <div key={i}>{l}</div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
