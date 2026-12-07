import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./lib-api";
import type { Conversation } from "./lib-api";
import { useApp, useDismiss } from "./state";
import { playSound } from "./lib-sound";
import { isIosApp } from "./lib-native";
import { FlexMark } from "./ui-Logo";
import { IconArchive, IconChevronDown, IconFolder, IconGrid, IconImage, IconLogout, IconPencil, IconPin, IconPlus, IconSearch, IconSettings, IconShield, IconSidebar, IconTrash, IconVideo, IconZap } from "./ui-Icons";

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
  const { t, user, conversations, upsertConversation, removeConversation, toast } = useApp();
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const menuRef = useDismiss(menuOpen, closeMenu);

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
      <div className="sidebar-head">
        <div className="brand">
          <FlexMark size={26} />
          Flex
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Paneli bağla">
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
        <button className="nav-item" onClick={() => onNavigate("/projects")}>
          <span className="new-dot ghost">
            <IconFolder size={15} />
          </span>
          {t("projects")}
        </button>
        <button className="nav-item" onClick={() => onNavigate("/?mode=image")}>
          <span className="new-dot ghost">
            <IconImage size={15} />
          </span>
          {t("navCreateImage")}
        </button>
        <button className="nav-item" onClick={() => onNavigate("/?mode=video")}>
          <span className="new-dot ghost">
            <IconVideo size={15} />
          </span>
          {t("navCreateVideo")}
        </button>
        <button className="nav-item" onClick={() => onNavigate("/library")}>
          <span className="new-dot ghost">
            <IconGrid size={15} />
          </span>
          {t("library")}
        </button>
      </div>

      <div className="search-box">
        <IconSearch size={15} />
        <input ref={searchRef} className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("search")} />
      </div>

      <nav className="history scroll">
        {groups.length === 0 && <div className="history-empty">{t("noChats")}</div>}
        {[...groups, ...(showArchived && archived.length ? [{ label: t("archived"), items: archived }] : [])].map((g) => (
          <div className="history-group" key={g.label}>
            <div className="history-label">{g.label}</div>
            {g.items.map((c) => (
              <div
                key={c.id}
                className={`history-item${c.id === activeId ? " active" : ""}`}
                onClick={() => editing !== c.id && onNavigate(`/c/${c.id}`)}
              >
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
                    <span className="actions">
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
                    </span>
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
            <div className="menu-label">{user?.email}</div>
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
              </button>
            )}
            <div className="menu-sep" />
            <button className="menu-item" onClick={onLogout}>
              <IconLogout size={17} /> {t("logout")}
            </button>
          </div>
        )}
        <button className="user-btn" onClick={() => setMenuOpen((o) => !o)}>
          <span className="avatar">{user?.avatarUrl ? <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" /> : initial}</span>
          <span className="user-meta">
            <span className="name">{user?.name}</span>
            <span className="sub">
              <IconZap size={12} /> {user?.credits ?? 0} {t("credits")}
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
    </aside>
  );
}
