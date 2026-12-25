import { useEffect, useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";
import { NotificationsSection } from "./ui-Tasks";

// Admin panel stays Azerbaijani on purpose (not translated).
const LABELS: [string, string, string][] = [
  ["sale", "💰 Satış", "Hər yeni plan, paket, illik ödəniş, avtomatik artırma"],
  ["refund", "💸 Geri ödəmə / chargeback", "Pul geri qaytarılanda və ya bank mübahisə açanda"],
  ["cancel", "🚪 Abunə ləğvi", "Müştəri abunəni ləğv edəndə"],
  ["upgrade", "⬆️ Plan dəyişikliyi", "Müştəri planını yüksəldəndə"],
  ["topup", "🔁 Avtomatik artırma alınmadı", "Müştərinin kartından ödəniş keçməyəndə"],
  ["signup", "👤 Yeni istifadəçi", "Qeydiyyatdan keçən hər kəs (5 dəqiqədə bir yoxlanır)"],
  ["error", "🐞 Xətalar", "Yeni xəta, düzəlmiş xəta yenidən çıxanda, təkrarlanan xəta (6 saatda bir)"],
  ["support", "✉️ Müraciətlər", "Dəstəyə yeni məktub (Flex və Viviinn)"],
  ["feed", "🎬 Lent", "Yoxlama tələb edən video, şikayətlər"],
  ["dues", "🔔 Xidmət ödənişləri", "Railway, fal, Google… ödəniş günü yaxınlaşanda"],
  ["summary", "📊 Səhər xülasəsi", "Hər gün ~09:00: satış, istifadəçilər, xərc"],
  ["tax", "🧾 Vergi xatırlatması", "Rüblük bəyannamə günləri"],
];

/** Admin → Bu gün → Bildirişlər: which owner notices reach the phone + a test push. */
export function AdminNotify() {
  const { toast } = useApp();
  const [prefs, setPrefs] = useState<Record<string, boolean> | null>(null);
  const [devices, setDevices] = useState(0);
  useEffect(() => {
    api<{ prefs: Record<string, boolean>; devices: number }>("/admin/notify-prefs")
      .then((r) => {
        setPrefs(r.prefs);
        setDevices(r.devices);
      })
      .catch(() => setPrefs({}));
  }, []);
  const flip = (k: string) => {
    if (!prefs) return;
    const next = { ...prefs, [k]: !prefs[k] };
    setPrefs(next);
    api("/admin/notify-prefs", { method: "PUT", body: { prefs: next } }).catch((e) => {
      setPrefs(prefs);
      toast((e as Error).message);
    });
  };
  const test = () =>
    api<{ devices: number }>("/admin/notify-test", { method: "POST" })
      .then((r) => {
        setDevices(r.devices);
        toast(r.devices ? `Göndərildi — ${r.devices} cihaz` : "Bu hesabda bildiriş açıq cihaz yoxdur — yuxarıdan aç");
      })
      .catch((e) => toast((e as Error).message));

  if (!prefs) return null;
  return (
    <div className="an-card">
      <div className="today-title">Bildirişlər</div>
      <p className="growth-note">Flex bunları telefonuna göndərir. Bildiriş açıq cihaz: <b>{devices}</b></p>
      <NotificationsSection />
      <button className="btn btn-secondary backup-btn" onClick={test}>
        Test bildirişi göndər
      </button>
      <div className="settings-card an-list">
        {LABELS.map(([k, label, hint]) => (
          <div key={k} className="an-row">
            <div className="an-text">
              <b>{label}</b>
              <span>{hint}</span>
            </div>
            <button className={`switch${prefs[k] !== false ? " on" : ""}`} role="switch" aria-checked={prefs[k] !== false} aria-label={label} onClick={() => flip(k)} />
          </div>
        ))}
      </div>
    </div>
  );
}
