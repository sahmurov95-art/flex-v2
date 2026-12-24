import { prefetchSettings } from "./lib-swr";
import { isIOS } from "./lib-device";
import { openViewer } from "./lib-files";
import { tNow } from "./lib-i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type * as React from "react";
import { Badge, useBadge } from "./lib-badge";
import { api } from "./lib-api";
import { prefetchChat } from "./lib-chatcache";
import type { Conversation } from "./lib-api";
import { useApp, useDismiss } from "./state";
import { playSound } from "./lib-sound";
import { isIosApp } from "./lib-native";
import { FlexMark } from "./ui-Logo";
import { IconGamepad, IconMusic, IconPlay as IconPlayNav, IconUser as IconUserNav, IconWand } from "./ui-Icons";
import { IconArchive, IconBookmark, IconCheck, IconChevronDown, IconClock, IconDownload, IconFile, IconFolder, IconGlobe, IconHelp, IconImage, IconLogout, IconPencil, IconPin, IconPlus, IconSearch, IconServer, IconSettings, IconShield, IconSidebar, IconTrash, IconVideo, IconX, IconZap, IconSparkle } from "./ui-Icons";
import { SORTED_LANGUAGES } from "./lib-i18n";

interface Props {
  activeId: string | null;
  onNavigate: (hash: string) => void;
  onClose: () => void;
  onOpenSettings: () => void;
  onLogout: () => void;
}

function groupByDate(list: Conversation[], t: ReturnType<typeof useApp>["t"]) {
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 86_400_000;
  const groups: { label: string; items: Conversation[] }[] = [
    { label: t("pinned"), items: [] },
    { label: t("today"), items: [] },
    { label: t("yesterday"), items: [] },
    { label: t("week"), items: [] },
    { label: t("older"), items: [] },
  ];
  for (const c of list) {
    if (c.archived) continue;
    const ts = new Date(c.updated_at).getTime();
    const g = c.pinned ? 0 : ts >= startToday ? 1 : ts >= startToday - day ? 2 : ts >= startToday - 7 * day ? 3 : 4;
    groups[g].items.push(c);
  }
  return groups.filter((g) => g.items.length);
}

export function Sidebar({ activeId, onNavigate, onClose, onOpenSettings, onLogout }: Props) {
  const { t, user, conversations, upsertConversation, removeConversation, toast, lang, langAuto, setLang } = useApp();
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const inboxBadge = useBadge();
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const menuRef = useDismiss(menuOpen, closeMenu);

  const [moreOpen, setMoreOpen] = useState(() => {
    try {
      return localStorage.getItem("flex.navMore") === "1";
    } catch {
      return false;
    }
  });
  const toggleMore = () =>
    setMoreOpen((v) => {
      try {
        localStorage.setItem("flex.navMore", v ? "0" : "1");
      } catch {
        /* ignore */
      }
      return !v;
    });
  const searchRef = useRef<HTMLInputElement>(null);

  // Shortcuts: ⌘/Ctrl+K search chats, ⌘/Ctrl+Shift+O new chat.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (mod && e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        onNavigate("");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onNavigate]);

  const [showArchived, setShowArchived] = useState(false);

  // Project names for the small badge next to a chat title.
  const [projects, setProjects] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!user) return;
    api<{ projects: { id: string; name: string }[] }>("/projects")
      .then((r) => setProjects(Object.fromEntries((r.projects ?? []).map((p) => [p.id, p.name]))))
      .catch(() => {});
  }, [user?.id, conversations.length]);

  // Select several chats → archive or delete them together.
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const togglePick = (id: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const stopSelecting = () => {
    setSelecting(false);
    setPicked(new Set());
  };
  const bulkArchive = async () => {
    const list = conversations.filter((c) => picked.has(c.id));
    for (const c of list) upsertConversation({ ...c, archived: true, pinned: false });
    stopSelecting();
    const res = await Promise.allSettled(list.map((c) => api(`/conversations/${c.id}`, { method: "PATCH", body: { archived: true } })));
    if (res.some((r) => r.status === "rejected")) toast(t("error"));
    else toast(t("archivedToast"));
  };
  const bulkDelete = async () => {
    if (!picked.size || !confirm(`${t("deleteConfirm")} (${picked.size})`)) return;
    const ids = [...picked];
    for (const id of ids) removeConversation(id);
    if (activeId && picked.has(activeId)) onNavigate("");
    stopSelecting();
    const res = await Promise.allSettled(ids.map((id) => api(`/conversations/${id}`, { method: "DELETE" })));
    if (res.some((r) => r.status === "rejected")) toast(t("error"));
  };

  // Account menu: language picker and "install the app" help.
  const [langOpen, setLangOpen] = useState(false);
  const [installOpen, setInstallOpen] = useState(false);
  const standalone = typeof window !== "undefined" && (matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);
  const ios = isIOS();
  const planName = user?.plan && user.plan !== "free" ? user.plan.charAt(0).toUpperCase() + user.plan.slice(1) : "Free";
  const openPage = (path: string) => openViewer({ url: `${path}?lang=${lang === "az" ? "az" : "en"}`, name: "Flex", page: true });
  const toggleArchive = async (c: Conversation) => {
    upsertConversation({ ...c, archived: !c.archived, pinned: c.archived ? c.pinned : false });
    try {
      await api(`/conversations/${c.id}`, { method: "PATCH", body: { archived: !c.archived } });
      if (!c.archived) toast(t("archivedToast"));
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const togglePin = async (c: Conversation) => {
    upsertConversation({ ...c, pinned: !c.pinned });
    try {
      await api(`/conversations/${c.id}`, { method: "PATCH", body: { pinned: !c.pinned } });
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? conversations.filter((c) => c.title.toLowerCase().includes(q)) : conversations;
  }, [conversations, query]);
  const groups = useMemo(() => groupByDate(filtered, t), [filtered, t]);
  const archived = useMemo(() => filtered.filter((c) => c.archived), [filtered]);

  const commitRename = async (c: Conversation) => {
    const title = draft.trim();
    setEditing(null);
    if (!title || title === c.title) return;
    upsertConversation({ ...c, title });
    try {
      await api(`/conversations/${c.id}`, { method: "PATCH", body: { title } });
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const remove = async (c: Conversation) => {
    if (!confirm(t("deleteConfirm"))) return;
    removeConversation(c.id);
    if (c.id === activeId) onNavigate("");
    try {
      await api(`/conversations/${c.id}`, { method: "DELETE" });
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const initial = (user?.name || user?.email || "?").trim().charAt(0).toUpperCase();

  return (
    <aside className="sidebar">
      <SidebarResizer />
      <div className="sidebar-head">
        <div className="brand">
          <FlexMark size={26} />
          Flex
        </div>
        <button className="icon-btn" onClick={onClose} aria-label={t("closeSidebar")}>
          <IconSidebar />
        </button>
      </div>

      <div className="sidebar-actions">
        <button className="nav-item" onClick={() => (playSound("newChat"), onNavigate(""))}>
          <span className="new-dot">
            <IconPlus size={15} />
          </span>
          {t("newChat")}
        </button>
        <button className="nav-item" onClick={() => onNavigate("/explore")}>
          <span className="new-dot ghost">
            <IconSparkle size={15} />
          </span>
          {t("navExplore")}
        </button>
        <button className="nav-item" onClick={() => onNavigate("/create")}>
          <span className="new-dot ghost">
            <IconWand size={15} />
          </span>
          {t("crTitle")}
        </button>
        <button className="nav-item" onClick={() => onNavigate("/lent")}>
          <span className="new-dot ghost">
            <IconPlayNav size={14} />
          </span>
          {t("lentTitle")}
        </button>
        <button className="nav-item" onClick={() => onNavigate("/projects")}>
          <span className="new-dot ghost">
            <IconFolder size={15} />
          </span>
          {t("projects")}
        </button>
        {/* Everything else folds under one row (owner 2026-12-22 'menyu çox uzanmasın') — remembered per device. */}
        <button className={`nav-item nav-more${moreOpen ? " open" : ""}`} onClick={toggleMore} aria-expanded={moreOpen}>
          <span className="new-dot ghost">
            <IconChevronDown size={15} />
          </span>
          {moreOpen ? t("navLess") : t("navMore")}
        </button>
        <div className={`nav-more-list${moreOpen ? " open" : ""}`} inert={!moreOpen}>
          <div>
        <button className="nav-item" onClick={() => onNavigate(user && !user.isAdmin && user.plan === "free" ? "/settings/credits" : "/?mode=image")}>
          <span className="new-dot ghost">
            <IconImage size={15} />
          </span>
          {t("navCreateImage")}
        </button>
          <button className="nav-item" onClick={() => onNavigate(user && !user.isAdmin && user.plan === "free" ? "/settings/credits" : "/?mode=video")}>
          <span className="new-dot ghost">
            <IconVideo size={15} />
          </span>
          {t("navCreateVideo")}
        </button>
          <button className="nav-item" onClick={() => onNavigate(user && !user.isAdmin && user.plan === "free" ? "/settings/credits" : "/?mode=music")}>
          <span className="new-dot ghost">
            <IconMusic size={15} />
          </span>
          {t("navCreateMusic")}
        </button>
          <button className="nav-item" onClick={() => onNavigate("/games")}>
          <span className="new-dot ghost">
            <IconGamepad size={15} />
          </span>
          {t("navGames")}
        </button>
          <button className="nav-item" onClick={() => onNavigate("/base")}>
          <span className="new-dot ghost">
            <IconServer size={15} />
          </span>
          {t("kbTitle")}
        </button>
          <button className="nav-item" onClick={() => onNavigate("/templates")}>
          <span className="new-dot ghost">
            <IconPencil size={15} />
          </span>
          {t("tpTitle")}
        </button>
          <button className="nav-item" onClick={() => onNavigate("/tools")}>
          <span className="new-dot ghost">
            <IconFile size={15} />
          </span>
          {t("tlTitle")}
        </button>
          <button className="nav-item" onClick={() => onNavigate("/saved")}>
          <span className="new-dot ghost">
            <IconBookmark size={15} />
          </span>
          {t("savedTitle")}
        </button>
          <button className="nav-item" onClick={() => onNavigate("/files")}>
          <span className="new-dot ghost">
            <IconFile size={15} />
          </span>
          {t("allFiles")}
        </button>
          <button className="nav-item" onClick={() => onNavigate("/settings/tasks")}>
          <span className="new-dot ghost">
            <IconClock size={15} />
          </span>
          {t("stTasks")}
        </button>
          </div>
        </div>
      </div>

      <div className="search-box">
        <IconSearch size={15} />
        <input ref={searchRef} className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("search")} />
        {conversations.length > 1 && (
          <button className={`select-toggle${selecting ? " on" : ""}`} onClick={() => (selecting ? stopSelecting() : setSelecting(true))}>
            {selecting ? t("cancel") : t("selectChats")}
          </button>
        )}
      </div>
      {selecting && (
        <div className="bulk-bar">
          <span>{t("selectedN").replace("{n}", String(picked.size))}</span>
          {/* select every chat shown (owner 2026-12-22 'tümünü silmək istəyər') */}
          {(() => {
            const all = groups.flatMap((g) => g.items.map((c) => c.id));
            const allOn = all.length > 0 && all.every((id) => picked.has(id));
            return (
              <button type="button" className="chip sm select-all" disabled={!all.length} onClick={() => setPicked(allOn ? new Set() : new Set(all))}>
                {allOn ? t("selectNone") : t("selectAll")}
              </button>
            );
          })()}
          <button className="icon-btn sm" disabled={!picked.size} onClick={bulkArchive} aria-label={t("archive")} title={t("archive")}>
            <IconArchive size={16} />
          </button>
          <button className="icon-btn sm danger" disabled={!picked.size} onClick={bulkDelete} aria-label={t("delete")} title={t("delete")}>
            <IconTrash size={16} />
          </button>
        </div>
      )}

      <nav className="history scroll">
        {groups.length === 0 && <div className="history-empty">{t("noChats")}</div>}
        {[...groups, ...(showArchived && archived.length ? [{ label: t("archived"), items: archived }] : [])].map((g) => (
          <div className="history-group" key={g.label}>
            <div className="history-label">{g.label}</div>
            {g.items.map((c) => (
              <div
                key={c.id}
                className={`history-item${c.id === activeId ? " active" : ""}${selecting ? " selecting" : ""}${picked.has(c.id) ? " picked" : ""}`}
                onClick={() => (selecting ? togglePick(c.id) : editing !== c.id && onNavigate(`/c/${c.id}`))}
                onPointerDown={() => !selecting && prefetchChat(c.id)}
              >
                {selecting && (
                  <span className={`pick-box${picked.has(c.id) ? " on" : ""}`} aria-hidden>
                    {picked.has(c.id) && <IconCheck size={13} />}
                  </span>
                )}
                {editing === c.id ? (
                  <input
                    className="input"
                    autoFocus
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onBlur={() => commitRename(c)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitRename(c);
                      if (e.key === "Escape") setEditing(null);
                    }}
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  <>
                    <span className="title">{c.title || t("newChat")}</span>
                    {c.project_id && projects[c.project_id] && (
                      <span className="proj-badge" title={projects[c.project_id]}>
                        <IconFolder size={11} />
                        {projects[c.project_id]}
                      </span>
                    )}
                    {!selecting && <span className="actions">
                      <button
                        className={`icon-btn sm${c.pinned ? " on" : ""}`}
                        aria-label={c.pinned ? t("unpin") : t("pin")}
                        title={c.pinned ? t("unpin") : t("pin")}
                        onClick={(e) => {
                          e.stopPropagation();
                          togglePin(c);
                        }}
                      >
                        <IconPin size={15} />
                      </button>
                      <button
                        className="icon-btn sm"
                        aria-label={c.archived ? t("unarchive") : t("archive")}
                        title={c.archived ? t("unarchive") : t("archive")}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleArchive(c);
                        }}
                      >
                        <IconArchive size={15} />
                      </button>
                      <button
                        className="icon-btn sm"
                        aria-label={t("rename")}
                        onClick={(e) => {
                          e.stopPropagation();
                          setDraft(c.title);
                          setEditing(c.id);
                        }}
                      >
                        <IconPencil size={15} />
                      </button>
                      <button
                        className="icon-btn sm"
                        aria-label={t("delete")}
                        onClick={(e) => {
                          e.stopPropagation();
                          remove(c);
                        }}
                      >
                        <IconTrash size={15} />
                      </button>
                    </span>}
                  </>
                )}
              </div>
            ))}
          </div>
        ))}
        {archived.length > 0 && (
          <button className="history-archive-toggle" onClick={() => setShowArchived((v) => !v)}>
            <IconArchive size={14} />
            {showArchived ? t("hideArchived") : `${t("archived")} (${archived.length})`}
          </button>
        )}
      </nav>

      <div className="sidebar-foot pop-anchor" ref={menuRef}>
        {menuOpen && (
          <div className="popover up left" style={{ width: "calc(100% - 0px)" }}>
            <div className="menu-label">
              {user?.email}
              <span className={`plan-chip p-${user?.plan ?? "free"}`}>{planName}</span>
            </div>
            <button
              className="menu-item"
              onClick={() => {
                setMenuOpen(false);
                onNavigate("/profile");
              }}
            >
              <IconUserNav size={17} /> {t("prTitle")}
            </button>
            <button
              className="menu-item"
              onClick={() => {
                setMenuOpen(false);
                onOpenSettings();
              }}
            >
              <IconSettings size={17} /> {t("settings")}
            </button>
            {user?.isAdmin && (
              <button
                className="menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  onNavigate("/admin");
                }}
              >
                <IconShield size={17} /> {t("admin")}
                <Badge n={inboxBadge} className="end" />
              </button>
            )}
            <button className="menu-item" onClick={() => setLangOpen((v) => !v)}>
              <IconGlobe size={17} /> {t("sLanguage")}
              <span className="menu-value">{langAuto ? t("langAutoShort") : SORTED_LANGUAGES.find((l) => l.code === lang)?.name ?? lang}</span>
            </button>
            {langOpen && (
              <div className="menu-langs scroll">
                <button className={`menu-lang${langAuto ? " on" : ""}`} onClick={() => (setLang("auto"), setLangOpen(false), setMenuOpen(false))}>
                  {t("langAuto")}
                </button>
                {SORTED_LANGUAGES.map((l) => (
                  <button key={l.code} className={`menu-lang${!langAuto && l.code === lang ? " on" : ""}`} onClick={() => (setLang(l.code), setLangOpen(false), setMenuOpen(false))}>
                    {l.name}
                  </button>
                ))}
              </div>
            )}
            <button
              className="menu-item"
              onClick={() => {
                setMenuOpen(false);
                onNavigate("/settings/support");
              }}
            >
              <IconHelp size={17} /> {t("helpSupport")}
            </button>
            {!standalone && !isIosApp() && (
              <button className="menu-item" onClick={() => (setMenuOpen(false), setInstallOpen(true))}>
                <IconDownload size={17} /> {t("installApp")}
              </button>
            )}
            <div className="menu-sep" />
            <div className="menu-links">
              <button onClick={() => openPage("/about")}>{t("lpAbout")}</button>
              <button onClick={() => openPage("/terms")}>{t("authTerms")}</button>
              <button onClick={() => openPage("/privacy")}>{t("authPrivacy")}</button>
            </div>
            <div className="menu-sep" />
            <button className="menu-item" onClick={onLogout}>
              <IconLogout size={17} /> {t("logout")}
            </button>
          </div>
        )}
        <button className="user-btn" onClick={() => (prefetchSettings(), setMenuOpen((o) => !o))}>
          <span className="avatar badge-host">{user?.avatarUrl ? <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" /> : initial}<Badge n={menuOpen ? 0 : inboxBadge} className="corner" /></span>
          <span className="user-meta">
            <span className="name">{user?.name}</span>
            <span className="sub">
              {planName} · <IconZap size={12} /> {user?.credits ?? 0} {t("credits")}
            </span>
          </span>
          <IconChevronDown size={16} className="faint" />
        </button>
        {!user?.isAdmin && !isIosApp() && (
          <button className="upgrade-btn" onClick={() => onNavigate("/settings/credits")}>
            <IconZap size={14} />
            {user?.plan === "free" ? t("upgrade") : t("usageBuy")}
          </button>
        )}
      </div>
      {installOpen && (
        <div className="install-backdrop" onClick={() => setInstallOpen(false)}>
          <div className="install-card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <button className="icon-btn install-x" aria-label="×" onClick={() => setInstallOpen(false)}>
              <IconX size={18} />
            </button>
            <FlexMark size={40} />
            <h3>{t("installTitle")}</h3>
            <ol>
              {(ios ? [t("installIos1"), t("installIos2"), t("installIos3")] : [t("installAnd1"), t("installAnd2"), t("installAnd3")]).map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ol>
            <p className="faint">{t("installNote")}</p>
          </div>
        </div>
      )}
    </aside>
  );
}

const SB_KEY = "flex.sidebarW";
const SB_MIN = 220;
const SB_MAX = 460;
const SB_DEFAULT = 288;

/** Remembered width (computers only). */
export function applySidebarWidth() {
  try {
    const w = Number(localStorage.getItem(SB_KEY));
    if (w >= SB_MIN && w <= SB_MAX) document.documentElement.style.setProperty("--sidebar-w", `${w}px`);
  } catch {
    /* storage blocked */
  }
}

/** Drag the sidebar's right edge to resize it (like Claude on a computer); double-click resets. */
function SidebarResizer() {
  const start = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    document.documentElement.classList.add("sb-resizing");
    const move = (ev: PointerEvent) => {
      const w = Math.round(Math.min(SB_MAX, Math.max(SB_MIN, ev.clientX)));
      document.documentElement.style.setProperty("--sidebar-w", `${w}px`);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      document.documentElement.classList.remove("sb-resizing");
      const w = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--sidebar-w")) || SB_DEFAULT;
      try {
        localStorage.setItem(SB_KEY, String(w));
      } catch {
        /* ignore */
      }
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const reset = () => {
    document.documentElement.style.setProperty("--sidebar-w", `${SB_DEFAULT}px`);
    try {
      localStorage.removeItem(SB_KEY);
    } catch {
      /* ignore */
    }
  };
  return <div className="sb-resizer" onPointerDown={start} onDoubleClick={reset} role="separator" aria-orientation="vertical" aria-label={tNow("sidebarWidth")} />;
}
