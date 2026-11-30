import { useCallback, useEffect, useState } from "react";
import { api, session } from "./lib-api";
import type { User } from "./lib-api";
import { useApp } from "./state";
import { AdminPanel } from "./ui-AdminPanel";
import { AuthScreen } from "./ui-AuthScreen";
import { Chat } from "./ui-Chat";
import { FlexMark } from "./ui-Logo";
import { IconMegaphone, IconPlus, IconSidebar, IconX } from "./ui-Icons";
import { SettingsModal } from "./ui-SettingsModal";
import { Sidebar } from "./ui-Sidebar";
import { VoiceOverlay } from "./ui-VoiceOverlay";

type Route = { name: "chat"; id: string | null } | { name: "admin" };

function parseRoute(): Route {
  const h = location.hash.replace(/^#/, "");
  if (h === "/admin") return { name: "admin" };
  const m = h.match(/^\/c\/([0-9a-f-]{36})$/i);
  return { name: "chat", id: m ? m[1] : null };
}

const isMobile = () => matchMedia("(max-width: 820px)").matches;

export function App() {
  const { user, setUser, config, t } = useApp();
  const [booting, setBooting] = useState(true);
  const [authError, setAuthError] = useState("");
  const [route, setRoute] = useState<Route>(parseRoute);
  const [sidebarOpen, setSidebarOpen] = useState(() => !isMobile());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [hideAnnouncement, setHideAnnouncement] = useState(false);

  // Boot: finish OAuth hand-off, then restore the session.
  useEffect(() => {
    (async () => {
      const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
      const code = hash.get("auth_code");
      const err = hash.get("auth_error");
      if (code || err) history.replaceState(null, "", location.pathname);
      if (err) setAuthError(err);
      try {
        if (code) {
          const r = await api<{ token: string; user: User }>("/auth/google/exchange", { body: { code } });
          session.set(r.token);
          setUser(r.user);
        } else if (session.token) {
          const r = await api<{ user: User }>("/auth/me");
          setUser(r.user);
        }
      } catch (e) {
        if (code) setAuthError((e as Error).message);
      } finally {
        setBooting(false);
      }
    })();
  }, [setUser]);

  useEffect(() => {
    const onHash = () => setRoute(parseRoute());
    const onLogout = () => setUser(null);
    window.addEventListener("hashchange", onHash);
    window.addEventListener("flex:logout", onLogout);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("flex:logout", onLogout);
    };
  }, [setUser]);

  const navigate = useCallback((path: string) => {
    if (path) location.hash = path;
    else history.pushState(null, "", location.pathname);
    setRoute(parseRoute());
    if (isMobile()) setSidebarOpen(false);
  }, []);

  // Created mid-stream: update the URL without remounting the chat.
  const onCreated = useCallback((id: string) => {
    history.replaceState(null, "", `#/c/${id}`);
    setRoute({ name: "chat", id });
  }, []);

  const logout = () => {
    session.clear();
    setSettingsOpen(false);
    setUser(null);
    history.replaceState(null, "", location.pathname);
    setRoute({ name: "chat", id: null });
  };

  if (booting) {
    return (
      <div style={{ height: "100%", display: "grid", placeItems: "center" }}>
        <FlexMark size={48} glow className="pulse" />
      </div>
    );
  }
  if (!user) return <AuthScreen initialError={authError} />;

  const activeId = route.name === "chat" ? route.id : null;

  return (
    <div className={`app ${sidebarOpen ? "sidebar-open" : "sidebar-closed"}`}>
      <Sidebar
        activeId={activeId}
        onNavigate={navigate}
        onClose={() => setSidebarOpen(false)}
        onOpenSettings={() => setSettingsOpen(true)}
        onLogout={logout}
      />
      <div className="backdrop" onClick={() => setSidebarOpen(false)} />

      <main className="main">
        <header className="topbar">
          {!sidebarOpen || isMobile() ? (
            <button className="icon-btn" onClick={() => setSidebarOpen(true)} aria-label="Menyu">
              <IconSidebar />
            </button>
          ) : (
            <span style={{ width: 36 }} />
          )}
          <div className="title">{route.name === "admin" ? t("admin") : title}</div>
          <button className="icon-btn" onClick={() => navigate("")} aria-label={t("newChat")} title={t("newChat")}>
            <IconPlus />
          </button>
        </header>

        {config?.announcement && !hideAnnouncement && (
          <div className="announcement">
            <IconMegaphone size={16} />
            <span style={{ flex: 1 }}>{config.announcement}</span>
            <button className="icon-btn sm" onClick={() => setHideAnnouncement(true)} aria-label="Bağla">
              <IconX size={14} />
            </button>
          </div>
        )}

        {route.name === "admin" && user.isAdmin ? (
          <AdminPanel />
        ) : (
          <Chat
            conversationId={activeId}
            onCreated={onCreated}
            onVoice={() => setVoiceOpen(true)}
            setTitle={setTitle}
          />
        )}
      </main>

      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} onLogout={logout} />}
      {voiceOpen && <VoiceOverlay onClose={() => setVoiceOpen(false)} />}
    </div>
  );
}
