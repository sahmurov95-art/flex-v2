import { load as swrLoad, peek, prefetchSettings } from "./lib-swr";
import { deliverFile } from "./lib-files";
import { COMPACT_MQ, isCompact } from "./lib-device";
import { applyTextSize, getTextSize } from "./lib-ux";
import type { TextSize } from "./lib-ux";
import { SORTED_LANGUAGES } from "./lib-i18n";
import { Badge, useBadge } from "./lib-badge";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { api } from "./lib-api";
import type { User } from "./lib-api";
import type { TKey } from "./lib-i18n";
import { SoundsSection } from "./ui-Sounds";
import { ErrorsPanel } from "./ui-Errors";
import { SpeedPanel } from "./ui-Speed";
import { AdminTeams, TeamSection } from "./ui-Teams";
import { FinancePanel } from "./ui-Finance";
import { ServicesPanel } from "./ui-Services";
import { KnowledgePanel } from "./ui-Knowledge";
import { useApp } from "./state";
import type { Theme } from "./state";
import { AdminPanel } from "./ui-AdminPanel";
import { SystemStatus } from "./ui-System";
import { FlexMark } from "./ui-Logo";
import { LegalSection } from "./ui-Legal";
import { ConnectorsSection } from "./ui-Connectors";
import { CostsSection } from "./ui-Costs";
import { PlansSection } from "./ui-Plans";
import { UsageSection } from "./ui-ChatTools";
import { AdminPlans } from "./ui-AdminPlans";
import { SupportInbox } from "./ui-Inbox";
import { ContactForm } from "./ui-Landing";
import { NotificationsSection, TasksSection } from "./ui-Tasks";
import {
  IconArrowLeft,
  IconBell,
  IconCard,
  IconChat,
  IconChevronRight,
  IconClock,
  IconInfo,
  IconLock,
  IconMonitor,
  IconMoon,
  IconPalette,
  IconPlug,
  IconScale,
  IconServer,
  IconShield,
  IconSliders,
  IconSun,
  IconTrash,
  IconUser,
  IconUsers,
  IconWallet,
  IconZap,
  IconChart,
} from "./ui-Icons";

import type { SettingsSection } from "./lib-routes";
import { isSettingsSection } from "./lib-routes";
export type { SettingsSection };
export { isSettingsSection };

const SECTIONS: { id: SettingsSection; label: TKey; icon: typeof IconUser; admin?: boolean; hidden?: boolean }[] = [
  { id: "profile", label: "stProfile", icon: IconUser },
  { id: "appearance", label: "stAppearance", icon: IconPalette },
  { id: "personalization", label: "stPersonal", icon: IconSliders },
  { id: "account", label: "stAccount", icon: IconLock },
  { id: "credits", label: "stCredits", icon: IconCard },
  { id: "usage", label: "stUsage", icon: IconChart },
  { id: "connectors", label: "stConnectors", icon: IconPlug },
  { id: "privacy", label: "stPrivacy", icon: IconShield },
  { id: "legal", label: "stLegal", icon: IconScale },
  { id: "tasks", label: "stTasks", icon: IconClock },
  { id: "notifications", label: "stNotifications", icon: IconBell },
  { id: "team", label: "stTeam", icon: IconUsers },
  { id: "support", label: "stSupport", icon: IconChat },
  { id: "about", label: "stAbout", icon: IconInfo },
  { id: "admin", label: "stAdmin", icon: IconZap, admin: true },
  // Shown as tabs inside "Admin panel" (routes kept so links like #/settings/costs still work).
  { id: "system", label: "stSystem", icon: IconServer, admin: true, hidden: true },
  { id: "costs", label: "stCosts", icon: IconWallet, admin: true, hidden: true },
  { id: "plans", label: "stPlansAdmin", icon: IconZap, admin: true, hidden: true },
  { id: "inbox", label: "adminTabInbox", icon: IconChat, admin: true, hidden: true },
  { id: "errors", label: "adminTabErrors", icon: IconServer, admin: true, hidden: true },
  { id: "speed", label: "adminTabSpeed", icon: IconServer, admin: true, hidden: true },
  { id: "teams", label: "adminTabTeams", icon: IconUsers, admin: true, hidden: true },
  { id: "finance", label: "adminTabFinance", icon: IconWallet, admin: true, hidden: true },
  { id: "services", label: "adminTabServices", icon: IconServer, admin: true, hidden: true },
  { id: "knowledge", label: "adminTabKnowledge", icon: IconServer, admin: true, hidden: true },
];


interface Props {
  section: SettingsSection | null;
  onNavigate: (hash: string) => void;
  onLogout: () => void;
}

const isMobile = isCompact;

let listScroll = 0;

export function Settings({ section, onNavigate, onLogout }: Props) {
  const { t, user } = useApp();
  const [mobile, setMobile] = useState(isMobile);
  useEffect(() => {
    const mq = matchMedia(COMPACT_MQ);
    const on = () => setMobile(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  useEffect(() => prefetchSettings(), []);
  const sections = SECTIONS.filter((s) => (!s.admin || user?.isAdmin) && !s.hidden);
  // Desktop always shows a section; mobile shows the list until one is picked.
  const allowed = SECTIONS.filter((s) => !s.admin || user?.isAdmin);
  const active: SettingsSection | null = section && allowed.some((s) => s.id === section) ? section : mobile ? null : "profile";
  const inboxBadge = useBadge();
  const adminTab = active === "system" || active === "costs" || active === "plans" || active === "inbox" || active === "errors" || active === "speed" || active === "teams" || active === "finance" || active === "services" || active === "knowledge";
  const activeMeta = sections.find((s) => s.id === (adminTab ? "admin" : active));
  // Phones: the list and each section are separate scroll areas (keys above), so a section always opens at
  // its top and the list comes back exactly where it was — before, one scroller was shared and the scroll
  // offset of one screen leaked into the next (back from a scrolled section landed the list half off-screen).
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = listScroll;
  }, [mobile, active]);

  const nav = (
    <nav className="settings-nav">
      {sections.map((s) => (
        <button
          key={s.id}
          className={`settings-nav-item${active === s.id || (adminTab && s.id === "admin") ? " active" : ""}`}
          onClick={() => onNavigate(`/settings/${s.id}`)}
        >
          <s.icon size={18} />
          <span>{t(s.label)}</span>
          {s.id === "admin" && <Badge n={inboxBadge} className="end" />}
          <IconChevronRight size={16} className="chev" />
        </button>
      ))}
    </nav>
  );

  if (mobile && !active) {
    return (
      <div className="settings scroll" key="list" ref={listRef} onScroll={(e) => { listScroll = e.currentTarget.scrollTop; }}>
        <div className="settings-inner">
          <h1 className="settings-title">{t("settings")}</h1>
          <UserCard />
          {nav}
        </div>
      </div>
    );
  }

  return (
    <div className="settings scroll" key={mobile ? `d-${adminTab ? "admin" : active}` : "desk"}>
      <div
        className={`settings-inner${adminTab || active === "admin" ? " full" : active === "credits" ? " wide" : ""}`}
      >
        {!mobile && !(adminTab || active === "admin") && <h1 className="settings-title">{t("settings")}</h1>}
        {!mobile && (adminTab || active === "admin") && (
          <button className="settings-back cc-back" onClick={() => onNavigate("/settings")}>
            <IconArrowLeft size={18} /> {t("settings")}
          </button>
        )}
        <div className={`settings-grid${!mobile && (adminTab || active === "admin") ? " solo" : ""}`}>
          {!mobile && !(adminTab || active === "admin") && nav}
          <section className="settings-detail" key={adminTab || active === "admin" ? "admin" : active}>
            {mobile && (
              <button className="settings-back" onClick={() => onNavigate("/settings")}>
                <IconArrowLeft size={18} /> {t("settings")}
              </button>
            )}
            <h2 className="settings-h2">{activeMeta && t(activeMeta.label)}</h2>
            {active === "profile" && <ProfileSection />}
            {active === "appearance" && <AppearanceSection />}
            {active === "personalization" && <PersonalizationSection />}
            {active === "account" && <AccountSection onLogout={onLogout} />}
            {active === "credits" && <PlansSection />}
            {active === "usage" && <UsageSection />}
            {active === "connectors" && <ConnectorsSection />}
            {active === "privacy" && <PrivacySection onNavigate={onNavigate} />}
            {active === "legal" && <LegalSection />}
            {active === "tasks" && <TasksSection onNavigate={onNavigate} />}
            {active === "notifications" && <NotificationsSection />}
            {active === "team" && <TeamSection />}
            {active === "support" && <ContactForm compact defaultEmail={user?.email ?? ""} />}
            {active === "about" && <AboutSection />}
            {(active === "admin" || adminTab) && user?.isAdmin && (
              <>
                <AdminTabs active={active} onNavigate={onNavigate} />
                <AdminPane active={active}>
                {active === "admin" && <AdminPanel embedded onNavigate={onNavigate} />}
                {active === "system" && <SystemStatus />}
                {active === "costs" && <CostsSection />}
                {active === "plans" && <AdminPlans />}
                {active === "inbox" && <SupportInbox />}
                {active === "errors" && <ErrorsPanel />}
                {active === "speed" && <SpeedPanel />}
                {active === "teams" && <AdminTeams />}
                {active === "finance" && <FinancePanel />}
                {active === "services" && <ServicesPanel onNavigate={onNavigate} />}
                {active === "knowledge" && <KnowledgePanel />}
                </AdminPane>
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <div className="settings-row-label">{label}</div>
        {hint && <div className="settings-row-hint">{hint}</div>}
      </div>
      <div className="settings-row-control">{children}</div>
    </div>
  );
}

function Initial({ size = 40 }: { size?: number }) {
  const { user } = useApp();
  const initial = (user?.name || user?.email || "?").trim().charAt(0).toUpperCase();
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.4 }}>
      {user?.avatarUrl ? <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" /> : initial}
    </span>
  );
}

function UserCard() {
  const { user, t } = useApp();
  return (
    <div className="settings-usercard">
      <Initial size={48} />
      <div style={{ minWidth: 0 }}>
        <div className="name">{user?.name}</div>
        <div className="faint" style={{ fontSize: 13 }}>{user?.email}</div>
      </div>
      <span className="badge" style={{ marginLeft: "auto", display: "inline-flex", gap: 4, alignItems: "center" }}>
        <IconZap size={12} /> {user?.credits} {t("credits")}
      </span>
    </div>
  );
}

function ProfileSection() {
  const { t, user, setUser, toast } = useApp();
  const [name, setName] = useState(user?.name ?? "");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const r = await api<{ user: User }>("/auth/me", { method: "PATCH", body: { name } });
      setUser(r.user);
      toast(t("saved"));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="settings-card">
      <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 18 }}>
        <Initial size={56} />
        <div>
          <div style={{ fontWeight: 600 }}>{user?.name}</div>
          <div className="faint" style={{ fontSize: 13 }}>{user?.email}</div>
        </div>
      </div>
      <div className="field" style={{ marginTop: 0 }}>
        <label htmlFor="pname">{t("stFullName")}</label>
        <input id="pname" className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <span className="hint">{t("stNameHint")}</span>
      </div>
      <div style={{ marginTop: 14 }}>
        <button className="btn btn-primary" disabled={busy || !name.trim() || name.trim() === user?.name} onClick={save}>
          {t("save")}
        </button>
      </div>
    </div>
  );
}

function AppearanceSection() {
  const { t, theme, setTheme, lang, setLang, langAuto } = useApp();
  const themes: [Theme, TKey, typeof IconSun][] = [
    ["light", "sLight", IconSun],
    ["dark", "sDark", IconMoon],
    ["black", "sBlack", IconMoon],
    ["system", "sSystem", IconMonitor],
  ];
  return (
    <>
      <div className="settings-label">{t("sTheme")}</div>
      <div className="theme-cards">
        {themes.map(([key, label, Icon]) => (
          <button key={key} className={`theme-card${theme === key ? " on" : ""}`} onClick={() => setTheme(key)}>
            <span className={`theme-preview ${key}`}>
              <span className="tp-side" />
              <span className="tp-main">
                <span className="tp-line" />
                <span className="tp-line short" />
                <span className="tp-input" />
              </span>
            </span>
            <span className="theme-name">
              <Icon size={14} /> {t(label)}
            </span>
          </button>
        ))}
      </div>
      <div className="settings-card" style={{ marginTop: 20 }}>
        <Row label={t("sLanguage")}>
<select className="input lang-select" value={langAuto ? "auto" : lang} onChange={(e) => setLang(e.target.value)} aria-label={t("sLanguage")}>
              <option value="auto">{t("langAuto")}</option>
              {SORTED_LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name}
                </option>
              ))}
            </select>
        </Row>
      </div>
      <TextSizeCard />
      <SoundsSection />
    </>
  );
}

function TextSizeCard() {
  const { t } = useApp();
  const [size, setSize] = useState<TextSize>(getTextSize);
  const opts: Array<[TextSize, TKey]> = [
    ["s", "textSmall"],
    ["m", "textMedium"],
    ["l", "textLarge"],
  ];
  return (
    <div className="settings-card" style={{ marginTop: 14 }}>
      <Row label={t("textSize")}>
        <div className="segmented text-size-seg" role="radiogroup" aria-label={t("textSize")}>
          {opts.map(([key, label]) => (
            <button
              key={key}
              role="radio"
              aria-checked={size === key}
              className={size === key ? "on" : ""}
              onClick={() => {
                setSize(key);
                applyTextSize(key);
              }}
            >
              <span className={`ts-a ts-${key}`}>A</span> {t(label)}
            </button>
          ))}
        </div>
      </Row>
    </div>
  );
}

function PersonalizationSection() {
  const { t, instructions, setInstructions, toast } = useApp();
  const [draft, setDraft] = useState(instructions);
  return (
    <div className="settings-card">
      <div className="field" style={{ marginTop: 0 }}>
        <label htmlFor="instr">{t("sInstructions")}</label>
        <span className="hint">{t("sInstructionsHint")}</span>
        <textarea id="instr" className="input" rows={6} maxLength={2000} value={draft} onChange={(e) => setDraft(e.target.value)} />
        <span className="hint" style={{ textAlign: "right" }}>{draft.length} / 2000</span>
      </div>
      <button
        className="btn btn-primary"
        disabled={draft === instructions}
        onClick={() => {
          setInstructions(draft.trim());
          toast(t("saved"));
        }}
      >
        {t("save")}
      </button>
      <MemorySection />
    </div>
  );
}

interface MemoryItem {
  id: string;
  content: string;
  created_at: string;
}

/** Settings → Personalization → Memory: what Flex remembers across chats. */
function MemorySection() {
  const { t, toast } = useApp();
  const [data, setData] = useState<{ enabled: boolean; items: MemoryItem[] } | null>(null);
  const [draft, setDraft] = useState("");
  useEffect(() => {
    api<{ enabled: boolean; items: MemoryItem[] }>("/memory")
      .then(setData)
      .catch(() => setData({ enabled: true, items: [] }));
  }, []);
  if (!data) return null;
  const fail = (e: unknown) => toast((e as Error).message);
  return (
    <div style={{ marginTop: 26 }}>
      <Row label={t("memTitle")} hint={t("memHint")}>
        <button
          className={`switch${data.enabled ? " on" : ""}`}
          role="switch"
          aria-checked={data.enabled}
          aria-label={t("memOn")}
          onClick={() => {
            const enabled = !data.enabled;
            setData({ ...data, enabled });
            api("/memory", { method: "PATCH", body: { enabled } }).catch(fail);
          }}
        />
      </Row>
      {data.enabled && (
        <>
          <div className="mem-list">
            {data.items.length === 0 && <p className="faint" style={{ fontSize: 14 }}>{t("memEmpty")}</p>}
            {data.items.map((m) => (
              <div key={m.id} className="mem-item">
                <span>{m.content}</span>
                <button
                  className="icon-btn sm"
                  aria-label={t("delete")}
                  onClick={() => {
                    setData({ ...data, items: data.items.filter((x) => x.id !== m.id) });
                    api(`/memory/${m.id}`, { method: "DELETE" }).catch(fail);
                  }}
                >
                  <IconTrash size={15} />
                </button>
              </div>
            ))}
          </div>
          <form
            className="row"
            style={{ flexWrap: "nowrap", marginTop: 10 }}
            onSubmit={async (e) => {
              e.preventDefault();
              if (!draft.trim()) return;
              try {
                const row = await api<MemoryItem>("/memory", { body: { content: draft } });
                setData((d) => (d ? { ...d, items: [row, ...d.items] } : d));
                setDraft("");
              } catch (err) {
                fail(err);
              }
            }}
          >
            <input className="input" value={draft} maxLength={220} placeholder={t("memAddPh")} onChange={(e) => setDraft(e.target.value)} />
            <button className="btn btn-secondary" disabled={!draft.trim()}>
              {t("memAdd")}
            </button>
          </form>
          {data.items.length > 0 && (
            <button
              className="btn btn-ghost btn-danger"
              style={{ marginTop: 10 }}
              onClick={() => {
                if (!confirm(t("memClearConfirm"))) return;
                setData({ ...data, items: [] });
                api("/memory/all", { method: "DELETE" }).catch(fail);
              }}
            >
              {t("memClear")}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function AccountSection({ onLogout }: { onLogout: () => void }) {
  const { t, user, toast } = useApp();
  const [busy, setBusy] = useState(false);
  return (
    <div className="settings-card">
      <Row label={t("stEmail")}>
        <span className="muted">{user?.email}</span>
      </Row>
      <Row label={t("logout")}>
        <button className="btn btn-secondary" onClick={onLogout}>
          {t("logout")}
        </button>
      </Row>
      <Row label={t("stDeleteAccount")} hint={t("stDeleteAccountHint")}>
        <button
          className="btn btn-ghost btn-danger"
          disabled={busy}
          onClick={async () => {
            const typed = prompt(t("stDeleteAccountPrompt"));
            if (typed === null) return;
            if (typed.trim().toLowerCase() !== (user?.email ?? "").toLowerCase()) return toast(t("stDeleteAccountMismatch"));
            setBusy(true);
            try {
              await api("/auth/me", { method: "DELETE", body: { email: typed.trim() } });
              toast(t("stAccountDeleted"));
              onLogout();
            } catch (e) {
              toast((e as Error).message);
              setBusy(false);
            }
          }}
        >
          {t("delete")}
        </button>
      </Row>
    </div>
  );
}

/** "Help improve Flex": OFF by default; when on, 👍-rated answers are kept anonymously (see server-knowledge). */
function ImproveSwitch() {
  const { t, toast } = useApp();
  const [on, setOn] = useState<boolean | null>(() => peek<{ improve: boolean }>("/knowledge/consent")?.improve ?? null);
  useEffect(() => {
    swrLoad<{ improve: boolean }>("/knowledge/consent")
      .then((r) => setOn(r.improve))
      .catch(() => setOn(false));
  }, []);
  if (on === null) return null;
  return (
    <div className="settings-card" style={{ marginTop: 14 }}>
      <Row label={t("improveTitle")} hint={t("improveHint")}>
        <button
          className={`switch${on ? " on" : ""}`}
          role="switch"
          aria-checked={on}
          aria-label={t("improveTitle")}
          onClick={() => {
            const next = !on;
            setOn(next);
            api("/knowledge/consent", { method: "PATCH", body: { improve: next } }).catch((e) => {
              setOn(!next);
              toast((e as Error).message);
            });
          }}
        />
      </Row>
    </div>
  );
}

function PrivacySection({ onNavigate }: { onNavigate: (h: string) => void }) {
  const { t, toast, refreshConversations } = useApp();
  const [busy, setBusy] = useState(false);
  return (
    <>
      <div className="settings-card" style={{ display: "grid", gap: 10 }}>
        <p style={{ margin: 0 }}>{t("stPrivacyText1c")}</p>
        <p className="muted" style={{ margin: 0 }}>{t("stPrivacyText2")}</p>
      </div>
      <ImproveSwitch />
      <div className="settings-card" style={{ marginTop: 14 }}>
        <Row label={t("exportData")} hint={t("exportDataHint")}>
          <button
            className="btn btn-secondary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const token = localStorage.getItem("flex.token") || "";
                const r = await fetch("/api/export", { headers: { Authorization: `Bearer ${token}` } });
                if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Error");
                await deliverFile(await r.blob(), `flex-data-${new Date().toISOString().slice(0, 10)}.json`);
              } catch (e) {
                toast((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {t("download")}
          </button>
        </Row>
        <Row label={t("stDeleteAll")}>
          <button
            className="btn btn-secondary btn-danger"
            disabled={busy}
            onClick={async () => {
              if (!confirm(t("stDeleteAllConfirm"))) return;
              setBusy(true);
              try {
                await api("/conversations", { method: "DELETE" });
                await refreshConversations();
                toast(t("stDeleted"));
                onNavigate("/settings/privacy");
              } catch (e) {
                toast((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {t("delete")}
          </button>
        </Row>
      </div>
    </>
  );
}

function AboutSection() {
  const { t, config } = useApp();
  return (
    <div className="settings-card" style={{ display: "flex", alignItems: "center", gap: 16 }}>
      <FlexMark size={48} glow />
      <div>
        <div style={{ fontFamily: "var(--font-serif)", fontSize: 22 }}>Flex</div>
        <div className="faint" style={{ fontSize: 13 }}>
          {t("stVersion")} 1.2 · {config?.version ?? "—"}
        </div>
      </div>
    </div>
  );
}

const ADMIN_TABS = ["admin", "plans", "services", "knowledge", "finance", "costs", "inbox", "teams", "errors", "speed", "system"] as const;
const ADMIN_TAB_LABEL: Record<(typeof ADMIN_TABS)[number], TKey> = {
  admin: "adminTabManage",
  plans: "adminTabPlans",
  services: "adminTabServices",
  knowledge: "adminTabKnowledge",
  finance: "adminTabFinance",
  costs: "adminTabCosts",
  inbox: "adminTabInbox",
  teams: "adminTabTeams",
  errors: "adminTabErrors",
  speed: "adminTabSpeed",
  system: "adminTabSystem",
};

/** Admin tab bar: stays mounted between tabs; a pill glides to the active tab and the bar scrolls smoothly. */
function AdminTabs({ active, onNavigate }: { active: string | null; onNavigate: (to: string) => void }) {
  const { t } = useApp();
  const bar = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null);
  const inbox = useBadge();
  const first = useRef(true);
  useLayoutEffect(() => {
    const el = bar.current?.querySelector<HTMLButtonElement>("button.on");
    if (!el || !bar.current) return;
    setPill({ x: el.offsetLeft, w: el.offsetWidth });
    el.scrollIntoView({ block: "nearest", inline: "center", behavior: first.current ? "auto" : "smooth" });
    first.current = false;
  }, [active, inbox]);
  return (
    <div className="admin-tabs segmented glide" ref={bar}>
      {pill && <span className="tab-pill" style={{ transform: `translateX(${pill.x}px)`, width: pill.w }} aria-hidden />}
      {ADMIN_TABS.map((id) => (
        <button key={id} className={active === id ? "on" : ""} onClick={() => active !== id && onNavigate(`/settings/${id}`)}>
          {t(ADMIN_TAB_LABEL[id])}
          {id === "inbox" && <Badge n={inbox} className="inline" />}
        </button>
      ))}
    </div>
  );
}

/** Admin content: slides in from the side of the tab you moved to (right tab → from the right). */
function AdminPane({ active, children }: { active: string | null; children: ReactNode }) {
  const idx = ADMIN_TABS.indexOf((active ?? "admin") as (typeof ADMIN_TABS)[number]);
  const prev = useRef(idx);
  const dirRef = useRef("");
  if (idx !== prev.current) {
    // decided once per tab change (kept for later re-renders so the running slide isn't cut off)
    dirRef.current = idx > prev.current ? " from-r" : " from-l";
    prev.current = idx;
  }
  const dir = dirRef.current;
  return (
    <div className="admin-pane-wrap">
      <div className={`admin-pane${dir}`} key={active ?? "admin"}>
        {children}
      </div>
    </div>
  );
}
