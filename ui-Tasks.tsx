import { load as swrLoad, peek, put } from "./lib-swr";
import { isIOS } from "./lib-device";
import { useEffect, useState } from "react";
import { api } from "./lib-api";
import { useApp } from "./state";
import { IconPlus, IconRefresh, IconTrash } from "./ui-Icons";

/* ------------------------------------------------------------------ Notifications */

const urlB64ToUint8 = (b64: string) => {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};
const pushSupported = () => typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const isIos = isIOS;
const standalone = () => matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

export function NotificationsSection() {
  const { t, toast } = useApp();
  const [state, setState] = useState<"loading" | "on" | "off" | "denied" | "unsupported" | "ios-install">("loading");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      if (!pushSupported()) return setState(isIos() && !standalone() ? "ios-install" : "unsupported");
      if (Notification.permission === "denied") return setState("denied");
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      setState(sub && Notification.permission === "granted" ? "on" : "off");
    })().catch(() => setState("off"));
  }, []);

  const enable = async () => {
    setBusy(true);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") return setState(perm === "denied" ? "denied" : "off");
      const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      await navigator.serviceWorker.ready;
      const { publicKey } = await api<{ publicKey: string }>("/push/key");
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(publicKey) }));
      await api("/push/subscribe", { body: { endpoint: sub.endpoint } });
      setState("on");
      await api("/push/test", { method: "POST" });
      toast(t("notifOnToast"));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const disable = async () => {
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await api("/push/subscribe", { method: "DELETE", body: { endpoint: sub.endpoint } }).catch(() => {});
        await sub.unsubscribe();
      }
      setState("off");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-card">
      <p style={{ marginTop: 0 }}>{t("notifText")}</p>
      {state === "ios-install" && <p className="faint">{t("notifIosInstall")}</p>}
      {state === "unsupported" && <p className="faint">{t("notifUnsupported")}</p>}
      {state === "denied" && <p className="faint">{t("notifDenied")}</p>}
      {(state === "on" || state === "off") && (
        <div className="row" style={{ gap: 10 }}>
          {state === "off" ? (
            <button className="btn btn-primary" disabled={busy} onClick={enable}>
              {t("notifEnable")}
            </button>
          ) : (
            <>
              <span className="pill-on">✓ {t("notifIsOn")}</span>
              <button className="btn btn-secondary" disabled={busy} onClick={() => api("/push/test", { method: "POST" }).then(() => toast(t("notifSent")))}>
                {t("notifTest")}
              </button>
              <button className="btn btn-ghost" disabled={busy} onClick={disable}>
                {t("notifDisable")}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Scheduled tasks */

interface Task {
  id: string;
  title: string;
  prompt: string;
  schedule: "daily" | "weekdays" | "weekly" | "once";
  hour: number;
  minute: number;
  weekday: number | null;
  tz: string;
  research: boolean;
  enabled: boolean;
  conversationId: string | null;
  lastRunAt: string | null;
  lastError: string | null;
  nextRunAt: string | null;
}

const EMPTY = { title: "", prompt: "", schedule: "daily" as Task["schedule"], time: "09:00", weekday: 1, research: true };
const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Baku";

export function TasksSection({ onNavigate }: { onNavigate: (h: string) => void }) {
  const { t, toast } = useApp();
  const [tasks, setTasks] = useState<Task[] | null>(() => peek<{ tasks: Task[] }>("/tasks")?.tasks ?? null);
  const [limit, setLimit] = useState(() => peek<{ limit: number }>("/tasks")?.limit ?? 1);
  const [form, setForm] = useState<typeof EMPTY | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    swrLoad<{ tasks: Task[]; limit: number }>("/tasks")
      .then((r) => (setTasks(r.tasks), setLimit(r.limit)))
      .catch((e) => toast((e as Error).message));
  }, []);

  useEffect(() => {
    if (tasks) put("/tasks", { tasks, limit }); // next opening starts from what is on screen now
  }, [tasks, limit]);

  const days = [t("dSun"), t("dMon"), t("dTue"), t("dWed"), t("dThu"), t("dFri"), t("dSat")];
  const when = (x: Task) => {
    const time = `${String(x.hour).padStart(2, "0")}:${String(x.minute).padStart(2, "0")}`;
    if (x.schedule === "weekdays") return `${t("schWeekdays")} · ${time}`;
    if (x.schedule === "weekly") return `${days[x.weekday ?? 1]} · ${time}`;
    if (x.schedule === "once") return `${t("schOnce")} · ${time}`;
    return `${t("schDaily")} · ${time}`;
  };
  const fmtWhen = (iso: string) => {
    const d = new Date(iso);
    const p2 = (n: number) => String(n).padStart(2, "0");
    return `${days[d.getDay()]}, ${p2(d.getDate())}.${p2(d.getMonth() + 1)} · ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  };
  const replace = (x: Task) => setTasks((l) => (l ?? []).map((y) => (y.id === x.id ? x : y)));

  const save = async () => {
    if (!form) return;
    const [hour, minute] = form.time.split(":").map(Number);
    setBusy("new");
    try {
      const r = await api<{ task: Task }>("/tasks", {
        body: { title: form.title, prompt: form.prompt, schedule: form.schedule, hour, minute, weekday: form.weekday, research: form.research, tz: tz() },
      });
      setTasks((l) => [...(l ?? []), r.task]);
      setForm(null);
      toast(t("saved"));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const ideas = [t("taskIdea1"), t("taskIdea2"), t("taskIdea3")];

  return (
    <div>
      <p className="faint" style={{ marginTop: 0 }}>{t("tasksHint")}</p>
      {!tasks ? (
        <div className="spinner" />
      ) : (
        <div className="task-list">
          {tasks.map((x) => (
            <div key={x.id} className={`task${x.enabled ? "" : " off"}`}>
              <div className="task-main">
                <b>{x.title}</b>
                <span className="faint">{when(x)}{x.research ? ` · ${t("research")}` : ""}</span>
                <span className="task-prompt">{x.prompt}</span>
                {x.lastError && <span className="task-err">⚠ {x.lastError.slice(0, 140)}</span>}
                <span className="faint task-small">
                  {x.nextRunAt ? `${t("taskNext")}: ${fmtWhen(x.nextRunAt)}` : t("taskPaused")}
                  {x.conversationId && (
                    <>
                      {" · "}
                      <a href={`#/c/${x.conversationId}`} onClick={(e) => (e.preventDefault(), onNavigate(`/c/${x.conversationId}`))}>
                        {t("taskResults")}
                      </a>
                    </>
                  )}
                </span>
              </div>
              <div className="task-actions">
                <button
                  className={`switch${x.enabled ? " on" : ""}`}
                  role="switch"
                  aria-checked={x.enabled}
                  onClick={async () => {
                    try {
                      replace((await api<{ task: Task }>(`/tasks/${x.id}`, { method: "PATCH", body: { enabled: !x.enabled, tz: x.tz } })).task);
                    } catch (e) {
                      toast((e as Error).message);
                    }
                  }}
                />
                <button
                  className="icon-btn sm"
                  title={t("taskRunNow")}
                  aria-label={t("taskRunNow")}
                  disabled={busy === x.id}
                  onClick={async () => {
                    setBusy(x.id);
                    try {
                      replace((await api<{ task: Task }>(`/tasks/${x.id}/run`, { method: "POST" })).task);
                      toast(t("taskDone"));
                    } catch (e) {
                      toast((e as Error).message);
                    } finally {
                      setBusy(null);
                    }
                  }}
                >
                  {busy === x.id ? <span className="spinner xs" /> : <IconRefresh size={15} />}
                </button>
                <button
                  className="icon-btn sm"
                  aria-label={t("delete")}
                  onClick={async () => {
                    if (!confirm(t("taskDeleteConfirm"))) return;
                    setTasks((l) => (l ?? []).filter((y) => y.id !== x.id));
                    await api(`/tasks/${x.id}`, { method: "DELETE" }).catch(() => {});
                  }}
                >
                  <IconTrash size={15} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {form ? (
        <div className="settings-card task-form">
          <label className="field" style={{ marginTop: 0 }}>
            <span>{t("taskName")}</span>
            <input className="input" value={form.title} maxLength={80} placeholder={t("taskNamePh")} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </label>
          <label className="field">
            <span>{t("taskPrompt")}</span>
            <textarea className="input" rows={4} maxLength={4000} value={form.prompt} placeholder={t("taskPromptPh")} onChange={(e) => setForm({ ...form, prompt: e.target.value })} />
          </label>
          <div className="task-ideas">
            {ideas.map((i) => (
              <button key={i} className="chip" onClick={() => setForm({ ...form, prompt: i, title: form.title || i.split(/[,.:]/)[0].slice(0, 40) })}>
                {i}
              </button>
            ))}
          </div>
          <div className="task-when">
            <select className="input" value={form.schedule} onChange={(e) => setForm({ ...form, schedule: e.target.value as Task["schedule"] })}>
              <option value="daily">{t("schDaily")}</option>
              <option value="weekdays">{t("schWeekdays")}</option>
              <option value="weekly">{t("schWeekly")}</option>
              <option value="once">{t("schOnce")}</option>
            </select>
            {form.schedule === "weekly" && (
              <select className="input" value={form.weekday} onChange={(e) => setForm({ ...form, weekday: Number(e.target.value) })}>
                {days.map((d, i) => (
                  <option key={i} value={i}>
                    {d}
                  </option>
                ))}
              </select>
            )}
            <input className="input" type="time" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value || "09:00" })} />
          </div>
          <label className="row" style={{ gap: 10, marginTop: 12 }}>
            <button className={`switch${form.research ? " on" : ""}`} role="switch" aria-checked={form.research} onClick={() => setForm({ ...form, research: !form.research })} />
            <span>{t("taskResearch")}</span>
          </label>
          <div className="row" style={{ gap: 8, marginTop: 14 }}>
            <button className="btn btn-primary" disabled={busy === "new" || !form.title.trim() || form.prompt.trim().length < 5} onClick={save}>
              {t("save")}
            </button>
            <button className="btn btn-ghost" onClick={() => setForm(null)}>
              {t("cancel")}
            </button>
          </div>
          <p className="faint task-small">{t("taskTz", { tz: tz() })}</p>
        </div>
      ) : (
        tasks &&
        (tasks.length < limit ? (
          <button className="btn btn-secondary" style={{ marginTop: 12 }} onClick={() => setForm(EMPTY)}>
            <IconPlus size={16} /> {t("taskNew")}
          </button>
        ) : (
          <p className="faint" style={{ marginTop: 12 }}>
            {limit === 1 ? t("taskLimitFree") : t("taskLimit")}{" "}
            {limit === 1 && (
              <a href="#/settings/credits" onClick={(e) => (e.preventDefault(), onNavigate("/settings/credits"))}>
                {t("cnUpgrade")}
              </a>
            )}
          </p>
        ))
      )}
    </div>
  );
}
