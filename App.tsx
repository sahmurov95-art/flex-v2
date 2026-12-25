import { clearCache } from "./lib-swr";
import { Canvas } from "./ui-Canvas";
import { isCompact } from "./lib-device";
import { FileViewer } from "./ui-FileViewer";
import { lazy, startTransition, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Badge, useBadge, watchBadge } from "./lib-badge";
import { enterPage, swipedRecently, useSwipeNavigation } from "./lib-swipe";
const TAP_GLIDE = false;
import { cachedChat, loadChat, loadLibrary, recentChats } from "./lib-chatcache";
import { api, session } from "./lib-api";
import type { User } from "./lib-api";
import { useApp } from "./state";
// Signed in → start downloading the chat screen right away (in parallel with this file);
// signed out → the landing page. Each visitor only downloads what they will see first.
const loadChatScreen = () => import("./ui-Chat");
const loadLanding = () => import("./ui-Landing");
const loadAuth = () => import("./ui-AuthScreen");
if (session.token) void loadChatScreen();
else void Promise.all([loadLanding(), loadAuth()]);
const Chat = lazy(() => loadChatScreen().then((m) => ({ default: m.Chat })));
const Landing = lazy(() => loadLanding().then((m) => ({ default: m.Landing })));
const AuthScreen = lazy(() => loadAuth().then((m) => ({ default: m.AuthScreen })));
const ResetPassword = lazy(() => loadAuth().then((m) => ({ default: m.ResetPassword })));
import { FlexMark } from "./ui-Logo";
import { IconAlert, IconGhost, IconKeyboard, IconMegaphone, IconPlay, IconPlus, IconSidebar, IconWifiOff, IconX } from "./ui-Icons";
import { isSettingsSection } from "./lib-routes";
import type { SettingsSection } from "./lib-routes";
import { Sidebar } from "./ui-Sidebar";
import { PreviewOverlay } from "./ui-Preview";

// Rarely-needed screens load on demand so the chat opens fast.
const Settings = lazy(() => import("./ui-Settings").then((m) => ({ default: m.Settings })));
const VoiceOverlay = lazy(() => import("./ui-VoiceOverlay").then((m) => ({ default: m.VoiceOverlay })));
const ShareDialog = lazy(() => import("./ui-Share").then((m) => ({ default: m.ShareDialog })));
const SharedView = lazy(() => import("./ui-Share").then((m) => ({ default: m.SharedView })));
const ProjectPage = lazy(() => import("./ui-Projects").then((m) => ({ default: m.ProjectPage })));
const ProjectsPage = lazy(() => import("./ui-Projects").then((m) => ({ default: m.ProjectsPage })));
const FilesSheet = lazy(() => import("./ui-ChatTools").then((m) => ({ default: m.FilesSheet })));
const ChatMenu = lazy(() => import("./ui-ChatTools").then((m) => ({ default: m.ChatMenu })));
const OutlineSheet = lazy(() => import("./ui-ChatTools").then((m) => ({ default: m.OutlineSheet })));
const FindBar = lazy(() => import("./ui-ChatTools").then((m) => ({ default: m.FindBar })));
const UsageRing = lazy(() => import("./ui-ChatTools").then((m) => ({ default: m.UsageRing })));
const ExploreHome = lazy(() => import("./ui-Explore").then((m) => ({ default: m.ExploreHome })));
const LentPage = lazy(() => import("./ui-Lent").then((m) => ({ default: m.LentPage })));
const ToolsPage = lazy(() => import("./ui-Tools").then((m) => ({ default: m.ToolsPage })));
const TemplatesPage = lazy(() => import("./ui-Templates").then((m) => ({ default: m.TemplatesPage })));
const BasePage = lazy(() => import("./ui-Base").then((m) => ({ default: m.BasePage })));
const SavedPage = lazy(() => import("./ui-Saved").then((m) => ({ default: m.SavedPage })));
const GamesPage = lazy(() => import("./ui-Games").then((m) => ({ default: m.GamesPage })));
const GamePage = lazy(() => import("./ui-Games").then((m) => ({ default: m.GamePage })));
const ProfilePage = lazy(() => import("./ui-Profile").then((m) => ({ default: m.ProfilePage })));
const CreatePage = lazy(() => import("./ui-Create").then((m) => ({ default: m.CreatePage })));
const AllFilesPage = lazy(() => import("./ui-ChatTools").then((m) => ({ default: m.AllFilesPage })));
const LibraryPage = lazy(() => import("./ui-Library").then((m) => ({ default: m.LibraryPage })));
const JoinTeam = lazy(() => import("./ui-Teams").then((m) => ({ default: m.JoinTeam })));
const Onboarding = lazy(() => import("./ui-Onboarding").then((m) => ({ default: m.Onboarding })));
const needsOnboarding = () => {
  try {
    return !localStorage.getItem("flex.onboarded.v1");
  } catch {
    return false;
  }
};

type Route =
  | { name: "chat"; id: string | null; projectId?: string | null; mode?: "image" | "video" | "music" | null }
  | { name: "settings"; section: SettingsSection | null }
  | { name: "projects" }
  | { name: "library" }
  | { name: "files" }
  | { name: "saved" }
  | { name: "create" }
  | { name: "profile" }
  | { name: "templates" }
  | { name: "base" }
  | { name: "tools" }
  | { name: "explore" }
  | { name: "lent" }
  | { name: "games" }
  | { name: "game"; id: string }
  | { name: "project"; id: string };

function parseRoute(): Route {
  const [h, query = ""] = location.hash.replace(/^#/, "").split("?");
  if (h === "/projects") return { name: "projects" };
  if (h === "/library") return { name: "library" };
  if (h === "/files") return { name: "files" };
  if (h === "/saved") return { name: "saved" };
  if (h === "/create") return { name: "create" };
  if (h === "/profile") return { name: "profile" };
  if (h === "/templates") return { name: "templates" };
  if (h === "/base") return { name: "base" };
  if (h === "/tools") return { name: "tools" };
  if (h === "/explore") return { name: "explore" };
  if (h === "/lent") return { name: "lent" };
  if (h === "/games") return { name: "games" };
  const gm = h.match(/^\/game\/([0-9a-f-]{36})$/i);
  if (gm) return { name: "game", id: gm[1] };
  const pm = h.match(/^\/p\/([0-9a-f-]{36})$/i);
  if (pm) return { name: "project", id: pm[1] };
  if (h === "/admin") return { name: "settings", section: "admin" };
  if (h === "/settings") return { name: "settings", section: null };
  const sm = h.match(/^\/settings\/([a-z]+)$/);
  if (sm) return { name: "settings", section: isSettingsSection(sm[1]) ? sm[1] : null };
  const m = h.match(/^\/c\/([0-9a-f-]{36})$/i);
  const qs = new URLSearchParams(query);
  const projectId = qs.get("project");
  const mode = qs.get("mode");
  return {
    name: "chat",
    id: m ? m[1] : null,
    projectId: projectId && /^[0-9a-f-]{36}$/i.test(projectId) ? projectId : null,
    mode: mode === "image" || mode === "video" || mode === "music" ? mode : null,
  };
}

const USER_CACHE = "flex.user.v1";
function readCachedUser(): User | null {
  try {
    const raw = localStorage.getItem(USER_CACHE);
    return raw ? (JSON.parse(raw) as User) : null;
  } catch {
    return null;
  }
}

const IconFilesInline = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
    <rect x="8" y="3" width="12" height="15" rx="2.5" />
    <path d="M16 18v1a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h2" />
  </svg>
);
const IconMoreInline = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
    <circle cx="5" cy="12" r="1.7" />
    <circle cx="12" cy="12" r="1.7" />
    <circle cx="19" cy="12" r="1.7" />
  </svg>
);

const isMobile = isCompact;

export function App() {
  const { user, setUser, config, t, toast, lang, conversations } = useApp();
  const [booting, setBooting] = useState(true);
  const [tool, setTool] = useState<null | "files" | "menu" | "outline" | "find">(null);
  const [usageTick, setUsageTick] = useState(0);
  // invite link (?ref=CODE): remembered until the person is signed in, then claimed once (server checks: new
  // account only, never yourself)
  useEffect(() => {
    try {
      const m = location.search.match(/[?&]ref=([A-Za-z0-9]{4,16})/);
      if (m) localStorage.setItem("flex.ref", m[1]);
    } catch {}
  }, []);
  useEffect(() => {
    if (!user) return;
    let code: string | null = null;
    try {
      code = localStorage.getItem("flex.ref");
    } catch {}
    if (!code) return;
    void api("/rewards/claim", { method: "POST", body: { code } })
      .catch(() => {})
      .finally(() => {
        try {
          localStorage.removeItem("flex.ref");
        } catch {}
      });
  }, [user]);
  useEffect(() => {
    const bump = () => setUsageTick((n) => n + 1);
    window.addEventListener("flex:usage", bump);
    return () => window.removeEventListener("flex:usage", bump);
  }, []);
  const [authError, setAuthError] = useState("");
  const [authMode, setAuthMode] = useState<"login" | "signup" | null>(() =>
    location.hash.startsWith("#/login") ? "login" : location.hash.startsWith("#/signup") ? "signup" : null
  );
  const [route, setRoute] = useState<Route>(parseRoute);
  const fwdStack = useRef<string[]>([]);
  const keepFwd = useRef(false);
  const swipingBack = useRef(false);
  const libFrom = useRef("");
  // Closing the Lent returns to wherever you opened it from (a chat, Explore, the menu…).
  const lastNonLent = useRef("");
  const readReset = () => location.hash.match(/^#\/reset\/([\w.-]+)$/)?.[1] ?? null;
  const [resetToken, setResetToken] = useState<string | null>(readReset);
  useEffect(() => {
    const on = () => setResetToken(readReset());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  // Team invite link (#/join/<token>): kept through sign-up / sign-in in sessionStorage.
  const readJoin = () => {
    const m = location.hash.match(/^#\/join\/([\w-]+)$/);
    try {
      if (m) {
        sessionStorage.setItem("flex.join", m[1]);
        history.replaceState(null, "", location.pathname + "#/");
        return m[1];
      }
      return sessionStorage.getItem("flex.join");
    } catch {
      return m?.[1] ?? null;
    }
  };
  const [joinToken, setJoinToken] = useState<string | null>(readJoin);
  useEffect(() => {
    const on = () => {
      if (/^#\/join\//.test(location.hash)) setJoinToken(readJoin());
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const [verifySent, setVerifySent] = useState(false);
  // Back from the confirmation link (#/?verified=1): thank the user and refresh the profile.
  useEffect(() => {
    const m = location.hash.match(/verified=([01])/);
    if (!m) return;
    history.replaceState(null, "", location.pathname + "#/");
    if (m[1] === "1") {
      toast(t("emailVerified"));
      if (session.token) api<{ user: User }>("/auth/me").then((r) => setUser(r.user)).catch(() => {});
    } else toast(t("verifyLinkBad"));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Signed in + app opened on the plain home ("/") → Explore is the main page (owner 2026-12-22). A prompt kept from
  // the signed-out page (flex.compose) goes straight to the chat in its mode instead.
  const launched = useRef(false);
  useEffect(() => {
    if (!user || launched.current) return;
    launched.current = true;
    if (location.hash && !/^#(\/?|\/login.*|\/signup.*)$/.test(location.hash)) return;
    let job: { mode?: string } | null = null;
    try {
      job = JSON.parse(sessionStorage.getItem("flex.compose") || "null");
    } catch {
      job = null;
    }
    if (job) {
      if (job.mode === "image" || job.mode === "video" || job.mode === "music") {
        history.replaceState(null, "", `#/?mode=${job.mode}`);
        setRoute(parseRoute());
      }
      return;
    }
    // Owner 2026-12-22: the app opens on the chat (centre); menu on the right swipe, Lent on the left swipe.
  }, [user]); // eslint-disable-line react-hooks/exhaustive-deps
  // Phones/tablets: tell once that the Lent is one swipe away.
  useEffect(() => {
    if (route.name !== "chat" || !user || !isMobile()) return;
    let seen = "1";
    try {
      seen = localStorage.getItem("flex.lentHint") ?? "";
    } catch {
      /* ignore */
    }
    if (seen) return;
    const tm = window.setTimeout(() => {
      try {
        localStorage.setItem("flex.lentHint", "1");
      } catch {
        /* ignore */
      }
      toast(t("lentSwipeHint"));
    }, 2500);
    return () => window.clearTimeout(tm);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.name, user?.id]);
  useEffect(() => {
    if (route.name !== "lent") lastNonLent.current = (location.hash || "#/").replace(/^#/, "").replace(/^\/$/, "");
  }, [route]);
  const routeKey = route.name === "chat" ? `chat:${route.id}` : route.name === "game" ? `game:${route.id}` : route.name;
  useEffect(() => setTool(null), [routeKey]);
  useEffect(() => setUsageTick((n) => n + 1), [user?.credits]);
  const [sidebarOpen, setSidebarOpen] = useState(() => !isMobile());
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [onboarding, setOnboarding] = useState(needsOnboarding);
  // Public shared chat (/s/<id>) is readable without an account.
  const sharedId = location.pathname.match(/^\/s\/([A-Za-z0-9_-]{10,40})\/?$/)?.[1] ?? null;
  const [title, setTitle] = useState("");
  const [hideAnnouncement, setHideAnnouncement] = useState(false);
  // Admin-only: payments due within 7 days / overdue (Settings → Xərclər). Hidden for the day once closed.
  // Remembered from last time, so the banner is there from the first frame (no content jumping down on open).
  const [payAlerts, setPayAlerts] = useState<Array<{ id: string; name: string; amount: number; days: number; url: string; method: string }>>(() => {
    try {
      return JSON.parse(localStorage.getItem("flex.payAlerts.last") || "[]");
    } catch {
      return [];
    }
  });
  const payKey = `flex.payAlerts.${new Date().toISOString().slice(0, 10)}`;
  const [hidePay, setHidePay] = useState(() => {
    try {
      return localStorage.getItem(payKey) === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => watchBadge(!!user?.isAdmin), [user?.isAdmin]);
  const inboxBadge = useBadge();
  useEffect(() => {
    if (!user?.isAdmin) return;
    api<{ alerts: typeof payAlerts }>("/admin/payment-alerts")
      .then((r) => {
        setPayAlerts(r.alerts);
        try {
          localStorage.setItem("flex.payAlerts.last", JSON.stringify(r.alerts));
        } catch {
          /* ignore */
        }
      })
      .catch(() => {});
  }, [user?.isAdmin, route.name]); // eslint-disable-line react-hooks/exhaustive-deps

  // Remember the signed-in profile for an instant next launch; forget it on sign-out.
  useEffect(() => {
    if (booting) return;
    try {
      if (user) localStorage.setItem(USER_CACHE, JSON.stringify(user));
      else localStorage.removeItem(USER_CACHE);
    } catch {
      /* private mode */
    }
  }, [user, booting]);

  // Boot: finish OAuth hand-off, then restore the session.
  useEffect(() => {
    (async () => {
      const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
      const code = hash.get("auth_code");
      const err = hash.get("auth_error");
      const magic = hash.get("magic");
      if (code || err || magic) history.replaceState(null, "", location.pathname);
      if (err) setAuthError(err);
      try {
        if (code || magic) {
          const r = code
            ? await api<{ token: string; user: User }>("/auth/google/exchange", { body: { code } })
            : await api<{ token: string; user: User }>("/auth/magic/consume", { body: { token: magic } });
          session.set(r.token);
          setUser(r.user);
        } else if (session.token) {
          // Open instantly with the last known profile, then refresh it quietly (like a native app).
          const cached = readCachedUser();
          if (cached) {
            setUser(cached);
            setBooting(false);
          }
          const r = await api<{ user: User }>("/auth/me");
          setUser(r.user);
        }
      } catch (e) {
        if (code || magic) setAuthError((e as Error).message);
      } finally {
        setBooting(false);
      }
    })();
  }, [setUser]);

  useEffect(() => {
    // Route changes are transitions (owner 2026-12-25 'keçiddə titrəmə'): when the next screen's lazy code isn't
    // ready yet React keeps the OLD screen on view instead of hiding it behind an empty Suspense fallback
    // (measured: 3 blank frames on the first tap into Settings at 4× CPU → now 0).
    const onHash = () => startTransition(() => setRoute(parseRoute()));
    const onLogout = () => setUser(null);
    window.addEventListener("hashchange", onHash);
    window.addEventListener("flex:logout", onLogout);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("flex:logout", onLogout);
    };
  }, [setUser]);

  const navigate = useCallback((path: string) => {
    // Any normal navigation forgets the "forward" trail; a swipe-forward keeps the rest of it.
    if (!keepFwd.current && !swipingBack.current) fwdStack.current = [];
    keepFwd.current = false;
    if (path) location.hash = path;
    else history.pushState(null, "", location.pathname);
    startTransition(() => setRoute(parseRoute()));
    // Phone: let the new screen paint first (still behind the menu), THEN slide the menu away — doing both in
    // the same frame dropped frames and the screen looked like it shook (owner 2026-12-21).
    if (isMobile()) requestAnimationFrame(() => requestAnimationFrame(() => setSidebarOpen(false)));
  }, []);

  // Tap navigation glides in (phones/tablets): deeper = from the right, back = from the left. Skipped when a swipe
  // already animated the change, when the menu is open (its own slide reveals the new screen), on the first
  // render, and between chats (a chat id appearing mid-stream must not move the screen).
  const sidebarOpenRef = useRef(sidebarOpen);
  sidebarOpenRef.current = sidebarOpen;
  const prevNav = useRef<{ key: string; depth: number; chat: boolean } | null>(null);
  const navKey = `${routeKey}|${route.name === "settings" ? route.section ?? "" : ""}`;
  useLayoutEffect(() => {
    const depth = route.name === "chat" ? 0 : (route.name === "settings" && route.section) || route.name === "project" || route.name === "game" ? 2 : 1;
    const cur = { key: navKey, depth, chat: route.name === "chat" };
    const prev = prevNav.current;
    prevNav.current = cur;
    if (!prev || prev.key === navKey || !isMobile() || route.name === "lent") return;
    if (prev.chat && cur.chat) return;
    if (sidebarOpenRef.current || swipedRecently()) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // TAP GLIDE OFF (owner 2026-12-25 'keçiddə titrəmə — ümumiyyətlə ləğv et'): on a first visit the new screen
    // painted in place for 3–4 frames (lazy code / data), then the glide threw it 8 % right and back = 49→0→37→16 px
    // shake. Screens opened by a tap now appear in place in one frame; finger swipes keep their own motion.
    if (TAP_GLIDE) enterPage(depth < prev.depth ? "back" : "forward");
  }, [navKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // While the menu slides (open or close) glass blur is switched off everywhere — it is the costliest thing
  // to repaint and made the slide judder.
  useLayoutEffect(() => {
    const de = document.documentElement;
    de.classList.add("sb-moving");
    const id = window.setTimeout(() => de.classList.remove("sb-moving"), 420);
    return () => window.clearTimeout(id);
  }, [sidebarOpen]);

  // Speed: while the menu is open the user is about to tap a chat — pre-render the last messages of recent chats
  // (Markdown + code highlighting) in idle slices, so opening one doesn't freeze the screen change.
  useEffect(() => {
    if (!sidebarOpen) return;
    const id = window.setTimeout(async () => {
      // The top three chats of the list are fetched too (once — they stay cached), so even a first tap is light.
      const top = conversations.slice(0, 3).map((c) => c.id).filter((cid) => !cachedChat(cid));
      await Promise.all(top.map((cid) => loadChat(cid).catch(() => null)));
      const texts = recentChats(8).flatMap((e) => e.messages.slice(-6).filter((m) => m.role === "assistant" && m.content).map((m) => m.content));
      if (texts.length) void import("./lib-markdown").then((m) => m.warmMarkdown(texts)).catch(() => {});
    }, 450);
    return () => window.clearTimeout(id);
  }, [sidebarOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  // Created mid-stream: update the URL without remounting the chat.
  const onCreated = useCallback((id: string) => {
    history.replaceState(null, "", `#/c/${id}`);
    // Keep project/mode so the chat's key stays the same and the stream isn't remounted.
    setRoute((r) => ({ name: "chat", id, projectId: r.name === "chat" ? r.projectId : null, mode: r.name === "chat" ? r.mode : null }));
  }, []);

  const logout = () => {
    session.clear();
    clearCache();
    setUser(null);
    history.replaceState(null, "", location.pathname);
    setRoute({ name: "chat", id: null });
  };

  // Swipe back / forward between screens (a chat keeps swipe-right for the menu).
  const parentOf = (r: Route): string | null =>
    r.name === "settings"
      ? r.section ? "/settings" : ""
      : r.name === "project" ? "/projects"
      : r.name === "projects" ? ""
      : r.name === "library" ? libFrom.current
      : r.name === "files" ? ""
      : r.name === "saved" ? ""
      : r.name === "create" ? ""
      : r.name === "profile" ? ""
      : r.name === "games" ? ""
      : r.name === "game" ? "/games"
      : r.name === "templates" ? ""
      : r.name === "base" ? ""
      : r.name === "tools" ? ""
      : r.name === "explore" ? libFrom.current // Explore ⇄ chat: swipe right goes back to the chat you came from
      : null;
  const swipeBack = () => {
    const parent = parentOf(route);
    if (parent === null) return;
    fwdStack.current.push(location.hash || "#/");
    swipingBack.current = true;
    navigate(parent);
    swipingBack.current = false;
  };
  const swipeForward = () => {
    // In a chat swipe left ALWAYS opens Explore (owner 2026-12-22: after Settings → back to the chat, swiping again
    // re-opened Settings from the forward stack instead of the usual screen). The forward stack is for other screens.
    if (route.name === "chat" || route.name === "explore") fwdStack.current = [];
    const next = fwdStack.current.pop();
    if (!next) {
      // Any chat: swipe left opens Explore (owner 2026-12-22 'daimi keçid olsun' — the separate Library screen is gone;
      // your own images/videos are Explore's 'Mənimkilər' tab). Swipe right on Explore comes back to this chat.
      // Owner 2026-12-22 'ortada söhbət, sağda menyu, solda Lent': swipe left in a chat opens the Lent (shared videos)
      // straight away; swiping right in the Lent (or ✕) brings you back to this chat. Explore stays in the menu.
      // Owner 2026-12-22 (2nd pass): a row of screens — [menu] ← chat → Explore (home) → Lent (videos).
      // Swipe left in a chat = Explore, swipe left again on Explore = Lent; swipe right walks back.
      if (route.name === "chat") {
        libFrom.current = (location.hash || "#/").replace(/^#/, "").replace(/^\/$/, "");
        navigate("/explore");
      } else if (route.name === "explore") navigate("/lent");
      return;
    }
    keepFwd.current = true;
    navigate(next.replace(/^#/, "") || "");
  };
  // Preload the screens people open next (Settings, Library, Projects, chat tools, voice) once the app is idle,
  // so the first tap shows the screen instantly instead of a blank frame while its code downloads.
  useEffect(() => {
    if (!user) return;
    const warm = () => {
      import("./ui-ChatTools");
      import("./ui-Settings");
      import("./ui-Library");
      import("./ui-Projects");
      import("./ui-VoiceOverlay");
      // every screen the menu can open — no blank frame while a screen's code downloads (owner 'yanıb sönmə olmasın')
      import("./ui-Explore");
      import("./ui-Lent");
      import("./ui-Tools");
      import("./ui-Templates");
      import("./ui-Base");
      import("./ui-Saved");
      import("./ui-Create");
      import("./ui-Profile");
      import("./ui-Games");
      import("./ui-Share");
    };
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
    const id = w.requestIdleCallback ? w.requestIdleCallback(warm, { timeout: 4000 }) : window.setTimeout(warm, 2500);
    return () => (w.requestIdleCallback ? (window as unknown as { cancelIdleCallback: (n: number) => void }).cancelIdleCallback(id) : clearTimeout(id));
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Warm the most recent chats in the background, so opening one shows it at once (no grey placeholders).
  const recentKey = conversations.slice(0, 6).map((c) => c.id).join(",");
  useEffect(() => {
    if (!user || !recentKey) return;
    const ids = recentKey.split(",");
    let i = 0;
    let timer = 0;
    const next = () => {
      if (i >= ids.length) return;
      const id = ids[i++];
      if (!cachedChat(id)) loadChat(id).catch(() => {});
      timer = window.setTimeout(next, 400); // gently, one at a time
    };
    timer = window.setTimeout(next, 1800);
    window.setTimeout(() => loadLibrary().catch(() => {}), 1200);
    return () => window.clearTimeout(timer);
  }, [user?.id, recentKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // On the sign-in screen, fetch the chat screen in the background so it opens at once after login.
  useEffect(() => {
    if (!user && authMode) void loadChatScreen();
  }, [user, authMode]);

  // Temporary-chat switch in the top bar (state lives in the chat screen).
  const [tempOn, setTempOn] = useState(false);
  useEffect(() => {
    const h = (e: Event) => setTempOn(Boolean((e as CustomEvent<boolean>).detail));
    window.addEventListener("flex:temp", h);
    return () => window.removeEventListener("flex:temp", h);
  }, []);

  // Offline bar: shown while the connection is gone, then a short "back online".
  const [net, setNet] = useState<"on" | "off" | "back">(() => (navigator.onLine === false ? "off" : "on"));
  useEffect(() => {
    let tm = 0;
    const off = () => (window.clearTimeout(tm), setNet("off"));
    const on = () => {
      setNet((v) => (v === "off" ? "back" : v));
      tm = window.setTimeout(() => setNet("on"), 2200);
    };
    window.addEventListener("offline", off);
    window.addEventListener("online", on);
    return () => {
      window.removeEventListener("offline", off);
      window.removeEventListener("online", on);
      window.clearTimeout(tm);
    };
  }, []);

  // Desktop keyboard shortcuts: ⌘/Ctrl+/ shows the list, ⌘/Ctrl+Shift+S toggles the sidebar.
  const [keysOpen, setKeysOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key === "/") {
        e.preventDefault();
        setKeysOpen((v) => !v);
      } else if (mod && e.shiftKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      } else if (e.key === "Escape") setKeysOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const K = mac ? "⌘" : "Ctrl";

  useSwipeNavigation({
    sidebarOpen: sidebarOpen && isMobile(),
    setSidebarOpen,
    canGoBack: parentOf(route) !== null,
    onBack: swipeBack,
    canGoForward: fwdStack.current.length > 0 || route.name === "chat" || route.name === "explore",
    onForward: swipeForward,
  });

  if (sharedId) return <Suspense fallback={null}><SharedView shareId={sharedId} /></Suspense>;
  if (resetToken)
    return (
      <Suspense fallback={null}>
        <ResetPassword
          token={resetToken}
          onDone={() => {
            setResetToken(null);
            history.replaceState(null, "", location.pathname + "#/");
          }}
        />
      </Suspense>
    );
  if (booting) {
    return (
      // Plain app colour first; the logo only appears if starting takes noticeably long.
      <div className="boot">
        <FlexMark size={48} glow className="pulse" />
      </div>
    );
  }
  if (!user) {
    if (!authMode && !authError && !joinToken)
      return (
        <Suspense fallback={null}>
          <Landing onAuth={(m) => { setAuthMode(m); window.scrollTo(0, 0); }} />
        </Suspense>
      );
    return (
      <Suspense fallback={null}>
        <AuthScreen
          key={authMode || "login"}
          initialError={authError}
          initialMode={authMode || (joinToken ? "signup" : "login")}
          onBack={() => { setAuthMode(null); setAuthError(""); }}
        />
      </Suspense>
    );
  }

  if (joinToken)
    return (
      <Suspense fallback={null}>
        <JoinTeam
          token={joinToken}
          onDone={() => {
            try {
              sessionStorage.removeItem("flex.join");
            } catch {
              /* ignore */
            }
            setJoinToken(null);
          }}
        />
      </Suspense>
    );

  const activeId = route.name === "chat" ? route.id : null;

  return (
    <div className={`app ${sidebarOpen ? "sidebar-open" : "sidebar-closed"}`} data-plan={user.plan}>
      <Sidebar
        activeId={activeId}
        onNavigate={navigate}
        onClose={() => setSidebarOpen(false)}
        onOpenSettings={() => navigate("/settings")}
        onLogout={logout}
      />
      <div className="backdrop" onClick={() => setSidebarOpen(false)} />
      {net !== "on" && (
        <div className={`net-bar ${net}`} role="status">
          {net === "off" ? <IconWifiOff size={15} /> : null} {net === "off" ? t("offlineNow") : t("backOnline")}
        </div>
      )}
      {keysOpen && (
        <div className="sheet-backdrop" onClick={() => setKeysOpen(false)}>
          <div className="sheet keys-sheet" role="dialog" aria-label={t("shortcuts")} onClick={(e) => e.stopPropagation()}>
            <div className="sheet-head">
              <button className="icon-btn sheet-x" onClick={() => setKeysOpen(false)} aria-label="×">
                <IconX size={18} />
              </button>
              <h3>
                <IconKeyboard size={18} /> {t("shortcuts")}
              </h3>
            </div>
            <div className="keys-list">
              {(
                [
                  [`${K} Shift O`, t("scNew")],
                  [`${K} K`, t("scSearch")],
                  [`${K} Shift S`, t("scSidebar")],
                  [`${K} Shift C`, t("scCopy")],
                  ["Esc", t("scStop")],
                  [`${K} /`, t("scHelp")],
                ] as const
              ).map(([keys, label]) => (
                <div key={label} className="keys-row">
                  <span>{label}</span>
                  <span className="keys">
                    {keys.split(" ").map((k) => (
                      <kbd key={k}>{k}</kbd>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      <main className="main" data-screen={route.name === "settings" ? `s-${route.section ?? ""}` : route.name}>
        <header className="topbar">
          {!sidebarOpen || isMobile() ? (
            <button className="icon-btn badge-host" onClick={() => setSidebarOpen(true)} aria-label={t("menu")}>
              <IconSidebar />
              <Badge n={inboxBadge} className="corner" />
            </button>
          ) : (
            <span style={{ width: 36 }} />
          )}
          <div className="title">{route.name === "settings" || route.name === "projects" || route.name === "library" || route.name === "files" || route.name === "saved" || route.name === "create" || route.name === "games" || route.name === "game" || route.name === "profile" || route.name === "tools" || route.name === "explore" || route.name === "lent" ? "" : title}</div>
          {route.name === "chat" && (
            // computers have no swipe: the Lent sits in the top bar (phones/tablets swipe left)
            <button className="icon-btn lent-top" onClick={() => navigate("/lent")} aria-label={t("lentTitle")} title={t("lentTitle")}>
              <IconPlay size={17} />
            </button>
          )}
          {route.name === "chat" && (
            <Suspense fallback={null}>
              <UsageRing tick={usageTick} />
            </Suspense>
          )}
          {route.name === "chat" && route.id ? (
            <div className="topbar-pill">
              <button className="icon-btn" onClick={() => setTool("files")} aria-label={t("chatFiles")} title={t("chatFiles")}>
                <IconFilesInline />
              </button>
              <button className="icon-btn" onClick={() => setTool("menu")} aria-label="⋯" title="⋯">
                <IconMoreInline />
              </button>
            </div>
          ) : route.name === "chat" ? (
            // A new chat is already open here, so "+" would do nothing: the temporary-chat switch sits in its place.
            <button
              className={`icon-btn temp-top${tempOn ? " on" : ""}`}
              onClick={() => window.dispatchEvent(new Event("flex:temp-toggle"))}
              aria-pressed={tempOn}
              aria-label={t("tempChat")}
              title={t("tempChat")}
            >
              <IconGhost />
            </button>
          ) : (
            <button className="icon-btn" onClick={() => navigate("")} aria-label={t("newChat")} title={t("newChat")}>
              <IconPlus />
            </button>
          )}
        </header>
        {route.name === "chat" && route.id && tool && (
          <Suspense fallback={null}>
            {tool === "files" && <FilesSheet conversationId={route.id} onClose={() => setTool(null)} />}
            {tool === "outline" && <OutlineSheet onClose={() => setTool(null)} />}
            {tool === "find" && <FindBar onClose={() => setTool(null)} />}
            {tool === "menu" && (
              <ChatMenu
                conversationId={route.id}
                onClose={() => setTool(null)}
                onNew={() => navigate("")}
                onShare={() => setShareOpen(true)}
                onFind={() => setTimeout(() => setTool("find"), 0)}
                onOutline={() => setTimeout(() => setTool("outline"), 0)}
                onDeleted={() => navigate("")}
              />
            )}
          </Suspense>
        )}
        {shareOpen && route.name === "chat" && route.id && (
          <Suspense fallback={null}>
            <ShareDialog conversationId={route.id} onClose={() => setShareOpen(false)} />
          </Suspense>
        )}

        {payAlerts.length > 0 && !hidePay && !(route.name === "settings" && route.section === "costs") && (
          <div className="announcement pay-alert">
            <IconAlert size={16} />
            <span style={{ flex: 1 }}>
              {payAlerts
                .slice(0, 2)
                .map((a) => `${a.name}: $${a.amount} — ${a.days < 0 ? `${-a.days} gün gecikib` : a.days === 0 ? "bu gün" : `${a.days} gün sonra`}${a.method === "auto" ? " (avtomatik)" : ""}`)
                .join(" · ")}
            </span>
            <button className="btn btn-secondary sm" onClick={() => navigate("/settings/costs")}>
              Bax
            </button>
            <button
              className="icon-btn sm"
              onClick={() => {
                setHidePay(true);
                try {
                  localStorage.setItem(payKey, "1");
                } catch {
                  /* ignore */
                }
              }}
              aria-label={t("close")}
            >
              <IconX size={14} />
            </button>
          </div>
        )}

        {config?.email && user && !user.emailVerified && !user.isAdmin && (
          <div className="announcement">
            <IconAlert size={16} />
            <span style={{ flex: 1 }}>{verifySent ? t("verifySent") : t("verifyBanner")}</span>
            {!verifySent && (
              <button
                className="btn btn-secondary sm"
                onClick={() =>
                  api("/auth/verify/resend", { body: { lang } })
                    .then(() => setVerifySent(true))
                    .catch((e) => toast((e as Error).message))
                }
              >
                {t("verifyResend")}
              </button>
            )}
          </div>
        )}

        {config?.announcement && !hideAnnouncement && (
          <div className="announcement">
            <IconMegaphone size={16} />
            <span style={{ flex: 1 }}>{config.announcement}</span>
            <button className="icon-btn sm" onClick={() => setHideAnnouncement(true)} aria-label={t("close")}>
              <IconX size={14} />
            </button>
          </div>
        )}

        {route.name === "settings" ? (
          <Suspense fallback={<div className="lazy-fallback" />}>
            <Settings section={route.section} onNavigate={navigate} onLogout={logout} />
          </Suspense>
        ) : route.name === "lent" ? (
          <Suspense fallback={<div className="feed-root" />}>
            <LentPage
              onClose={() => navigate(lastNonLent.current)}
              onUse={(prompt) => {
                try {
                  sessionStorage.setItem("flex.exPrefill", JSON.stringify({ text: prompt, mode: "video" }));
                } catch {
                  /* ignore */
                }
                navigate("/explore");
              }}
              onMake={() => navigate("/?mode=video")}
            />
          </Suspense>
        ) : route.name === "explore" ? (
          <Suspense fallback={<div className="lazy-fallback" />}>
            <div className="scroll ex-page">
              <ExploreHome
                loggedIn
                onNavigate={(path) => (path === "voice" ? setVoiceOpen(true) : navigate(path))}
                onStart={(text, mode, opts) => {
                  const paidMedia = mode === "image" || mode === "video";
                  if (paidMedia && user && !user.isAdmin && user.plan === "free") {
                    try {
                      sessionStorage.setItem("flex.planFocus", "plus");
                    } catch {
                      /* ignore */
                    }
                    return navigate("/settings/credits");
                  }
                  try {
                    sessionStorage.setItem("flex.compose", JSON.stringify({ text, mode, opts }));
                  } catch {
                    /* ignore */
                  }
                  navigate(paidMedia ? `/?mode=${mode}` : "");
                }}
              />
            </div>
          </Suspense>
        ) : route.name === "tools" ? (
          <Suspense fallback={<div className="lazy-fallback" />}>
            <ToolsPage />
          </Suspense>
        ) : route.name === "base" ? (
          <Suspense fallback={<div className="lazy-fallback" />}>
            <BasePage onNavigate={navigate} />
          </Suspense>
        ) : route.name === "templates" ? (
          <Suspense fallback={<div className="lazy-fallback" />}>
            <TemplatesPage onNavigate={navigate} />
          </Suspense>
        ) : route.name === "profile" ? (
          <Suspense fallback={<div className="lazy-fallback" />}>
            <ProfilePage onNavigate={navigate} />
          </Suspense>
        ) : route.name === "games" ? (
          <Suspense fallback={<div className="lazy-fallback" />}>
            <GamesPage onNavigate={navigate} />
          </Suspense>
        ) : route.name === "game" ? (
          <Suspense fallback={<div className="lazy-fallback" />}>
            <GamePage key={route.id} id={route.id} onNavigate={navigate} />
          </Suspense>
        ) : route.name === "create" ? (
          <Suspense fallback={<div className="lazy-fallback" />}>
            <CreatePage onNavigate={navigate} />
          </Suspense>
        ) : route.name === "saved" ? (
          <Suspense fallback={<div className="lazy-fallback" />}>
            <SavedPage onNavigate={navigate} />
          </Suspense>
        ) : route.name === "files" ? (
          <Suspense fallback={<div className="lazy-fallback" />}>
            <AllFilesPage onNavigate={navigate} />
          </Suspense>
        ) : route.name === "library" ? (
          <Suspense fallback={<div className="lazy-fallback" />}>
            <LibraryPage onNavigate={navigate} />
          </Suspense>
        ) : route.name === "projects" ? (
          <Suspense fallback={<div className="lazy-fallback" />}>
            <ProjectsPage onNavigate={navigate} />
          </Suspense>
        ) : route.name === "project" ? (
          <Suspense fallback={<div className="lazy-fallback" />}>
            <ProjectPage id={route.id} onNavigate={navigate} setTitle={setTitle} />
          </Suspense>
        ) : (
          <Suspense fallback={null}>
            <Chat
              key={route.projectId ? `p-${route.projectId}` : route.mode ? `m-${route.mode}` : undefined}
              projectId={route.id ? null : route.projectId ?? null}
              startMode={route.id ? null : route.mode ?? null}
              conversationId={activeId}
              onCreated={onCreated}
              onVoice={() => setVoiceOpen(true)}
              setTitle={setTitle}
            />
          </Suspense>
        )}
      </main>
      <Canvas />

      <Suspense fallback={null}>
        {voiceOpen && <VoiceOverlay onClose={() => setVoiceOpen(false)} />}
        {onboarding && <Onboarding onDone={() => setOnboarding(false)} />}
      </Suspense>
      <PreviewOverlay />
      <FileViewer />
    </div>
  );
}
