import { forgetChat } from "./lib-chatcache";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

/** which app version each in-memory translation belongs to */
const dictVersion = new Map<string, string>();
import { api } from "./lib-api";
import type { AppConfig, Conversation, User } from "./lib-api";
import { detectLang, hasDict, isLang, isRtl, registerDict, translator } from "./lib-i18n";
import type { Lang, T } from "./lib-i18n";

export type Theme = "light" | "dark" | "black" | "system";

const read = (k: string, d: string) => {
  try {
    return localStorage.getItem(k) ?? d;
  } catch {
    return d;
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* ignore */
  }
};

interface Ctx {
  user: User | null;
  setUser: (u: User | null) => void;
  setCredits: (n: number) => void;
  config: AppConfig | null;
  lang: Lang;
  setLang: (l: Lang) => void;
  langAuto: boolean;
  t: T;
  theme: Theme;
  setTheme: (t: Theme) => void;
  instructions: string;
  setInstructions: (s: string) => void;
  conversations: Conversation[];
  refreshConversations: () => Promise<void>;
  upsertConversation: (c: Conversation) => void;
  removeConversation: (id: string) => void;
  toast: (msg: string) => void;
}

const AppCtx = createContext<Ctx | null>(null);

export function useApp(): Ctx {
  const c = useContext(AppCtx);
  if (!c) throw new Error("useApp outside provider");
  return c;
}

function applyTheme(theme: Theme) {
  // "black" = the dark theme with a pure-black (OLED) background: data-theme stays "dark" so every dark rule applies.
  const resolved = theme === "system" ? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark") : theme;
  document.documentElement.dataset.theme = resolved === "black" ? "dark" : resolved;
  if (resolved === "black") document.documentElement.dataset.oled = "1";
  else delete document.documentElement.dataset.oled;
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => {
    m.removeAttribute("media");
    m.content = resolved === "light" ? "#FAFAFA" : resolved === "black" ? "#000000" : "#1C1C1E";
  });
  // Launch screen (iPhone home-screen app) follows Flex's theme too — see index.html and server-index.ts.
  try {
    document.cookie = `flex_theme=${resolved}; path=/; max-age=31536000; SameSite=Lax; Secure`;
  } catch {
    /* cookies blocked */
  }
  document.querySelectorAll<HTMLLinkElement>('link[rel="apple-touch-startup-image"]').forEach((l) => {
    l.href = (l.getAttribute("href") ?? "").replace(/-(dark|light|black)\.png$/, `-${resolved}.png`);
  });
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  // Last known config first (banners, models, prices), so the first frame already looks final; refreshed below.
  const [config, setConfig] = useState<AppConfig | null>(() => {
    try {
      return JSON.parse(localStorage.getItem("flex.config.v1") || "null");
    } catch {
      return null;
    }
  });
  const [lang, setLangState] = useState<Lang>(() => {
    const saved = read("flex.lang", "");
    return saved && isLang(saved) ? saved : detectLang();
  });
  const [langAuto, setLangAuto] = useState(() => !read("flex.lang", ""));
  const [dictTick, setDictTick] = useState(0);
  const [theme, setThemeState] = useState<Theme>(() => read("flex.theme", "system") as Theme);
  const [instructions, setInstr] = useState(() => read("flex.instructions", ""));
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimer = useRef<number>(0);

  useEffect(() => {
    api<AppConfig>("/config")
      .then((c) => {
        setConfig(c);
        try {
          localStorage.setItem("flex.config.v1", JSON.stringify(c));
        } catch {
          /* ignore */
        }
      })
      .catch(() => {});
  }, []);

  // Let the server know the app language (used for e-mails such as the welcome mail).
  useEffect(() => {
    if (!user?.id) return;
    const k = `flex.lang.sent.${user.id}`;
    if (read(k, "") === lang) return;
    api("/auth/lang", { method: "POST", body: { lang } })
      .then(() => write(k, lang))
      .catch(() => {});
  }, [user?.id, lang]);

  useEffect(() => {
    applyTheme(theme);
    if (theme !== "system") return;
    const mq = matchMedia("(prefers-color-scheme: light)");
    const on = () => applyTheme("system");
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = isRtl(lang) ? "rtl" : "ltr";
    // AI-translated UI strings: cached in the browser, fetched once per language and app version.
    // A dict already in memory is only enough when it belongs to THIS app version: the app starts with a cached
    // config (old version) → old dict, and when the fresh config arrived the early return kept the old dict, so
    // strings added in the new version stayed English (owner 2026-12-22 'My people' on a Turkish phone).
    const ver = config?.version ?? "dev";
    if (hasDict(lang) && dictVersion.get(lang) === ver) return;
    const key = `flex.i18n.${lang}`;
    try {
      const cached = JSON.parse(localStorage.getItem(key) || "null");
      if (cached?.dict && cached.v === ver) {
        registerDict(lang, cached.dict);
        dictVersion.set(lang, ver);
        setDictTick((n) => n + 1);
        return;
      }
    } catch {
      /* ignore */
    }
    let alive = true;
    let timer = 0;
    // Show a cached (maybe older / partial) translation at once, then fetch. If the server's translation is
    // still incomplete (AI busy), try again a few times so nothing stays in English.
    try {
      const old = JSON.parse(localStorage.getItem(key) || "null");
      if (old?.dict) {
        registerDict(lang, old.dict);
        setDictTick((n) => n + 1);
      }
    } catch {
      /* ignore */
    }
    const load = (attempt: number) => {
      fetch(`/api/i18n/${encodeURIComponent(lang)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (!alive || !j?.dict) return;
          registerDict(lang, j.dict);
          if (j.complete) dictVersion.set(lang, ver);
          try {
            localStorage.setItem(key, JSON.stringify({ v: j.complete ? ver : "partial", dict: j.dict }));
          } catch {
            /* ignore */
          }
          setDictTick((n) => n + 1);
          if (!j.complete && attempt < 12) timer = window.setTimeout(() => load(attempt + 1), Math.min(120_000, 15_000 * 2 ** attempt));
        })
        .catch(() => {
          if (alive && attempt < 8) timer = window.setTimeout(() => load(attempt + 1), 30_000);
        });
    };
    load(0);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [lang, config?.version]);

  const refreshConversations = useCallback(async () => {
    try {
      const r = await api<{ conversations: Conversation[] }>("/conversations");
      setConversations(r.conversations);
    } catch {
      /* handled globally */
    }
  }, []);

  useEffect(() => {
    if (user) refreshConversations();
    else setConversations([]);
  }, [user?.id, refreshConversations]);

  const value = useMemo<Ctx>(
    () => ({
      user,
      setUser,
      setCredits: (n) => setUser((u) => (u ? { ...u, credits: n } : u)),
      config,
      lang,
      setLang: (l) => {
        // "auto" forgets the choice and follows the device language again.
        write("flex.lang", l === "auto" ? "" : l);
        setLangState(l === "auto" ? detectLang() : l);
        setLangAuto(l === "auto");
      },
      langAuto,
      t: translator(lang),
      theme,
      setTheme: (t) => {
        write("flex.theme", t);
        // Cross-fade colours for a moment instead of an abrupt flip.
        document.documentElement.classList.add("theme-anim");
        setTimeout(() => document.documentElement.classList.remove("theme-anim"), 450);
        setThemeState(t);
      },
      instructions,
      setInstructions: (s) => {
        write("flex.instructions", s);
        setInstr(s);
      },
      conversations,
      refreshConversations,
      upsertConversation: (c) =>
        setConversations((list) => [c, ...list.filter((x) => x.id !== c.id)]),
      removeConversation: (id) => {
        forgetChat(id);
        setConversations((list) => list.filter((x) => x.id !== id));
      },
      toast: (msg) => {
        setToastMsg(msg);
        window.clearTimeout(toastTimer.current);
        toastTimer.current = window.setTimeout(() => setToastMsg(null), 2600);
      },
    }),
    [user, config, lang, langAuto, dictTick, theme, instructions, conversations, refreshConversations]
  );

  // Non-React code (e.g. buttons inside rendered Markdown) can show a toast via window events.
  useEffect(() => {
    const on = (e: Event) => {
      const msg = String((e as CustomEvent).detail ?? "");
      if (!msg) return;
      setToastMsg(msg);
      window.clearTimeout(toastTimer.current);
      toastTimer.current = window.setTimeout(() => setToastMsg(null), 2600);
    };
    window.addEventListener("flex:toast", on);
    return () => window.removeEventListener("flex:toast", on);
  }, []);

  return (
    <AppCtx.Provider value={value}>
      {children}
      {/* body portal: inside #root (position:fixed in the home-screen app) a toast sat UNDER the Lent/feed (z 900) and was invisible */}
      {toastMsg && createPortal(<div className="toast toast-top" role="status">{toastMsg}</div>, document.body)}
    </AppCtx.Provider>
  );
}

/** Closes a popover on outside click / Escape. */
export function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);
  return ref;
}
