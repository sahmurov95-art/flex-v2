/**
 * "Oyunlar" (owner 2026-12-25): describe a game by text or voice → Flex writes it → play it right here (phone,
 * tablet, computer), change it by talking ("make it faster"), restore older versions, share a link anyone can play.
 * The game only runs inside <iframe sandbox="allow-scripts"> (no Flex cookies/storage, no network — server
 * `secureGame`). Crashes reported by the game get a free "Fix" button. No looping decoration: only the progress bar
 * moves while a game is being written.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./lib-api";
import { startDictation } from "./lib-dictation";
import { copyText } from "./lib-ux";
import { useApp } from "./state";
import { IconArrowUp, IconGamepad, IconMic, IconRefresh, IconShare, IconTrash, IconX } from "./ui-Icons";
import type { TKey } from "./lib-i18n";
import { localizeServer } from "./lib-i18n";

type Costs = { create: number; edit: number };
type GameItem = { id: string; title: string; prompt: string; version: number; status: string; error: string | null; share_id: string | null; plays: number; updated_at: string };
type Game = { id: string; title: string; prompt: string; version: number; status: string; error: string | null; shareId: string | null; plays: number; progress: number; play: string };

const IDEAS: TKey[] = ["gmIdea1", "gmIdea2", "gmIdea3", "gmIdea4", "gmIdea5", "gmIdea6"];

/** Text box with a microphone (dictation fills the box; the user still taps the button). */
function SpeakBox({ value, onChange, placeholder, rows, onSubmit, busy, button }: { value: string; onChange: (v: string) => void; placeholder: string; rows: number; onSubmit: () => void; busy: boolean; button: string }) {
  const { t, lang, toast } = useApp();
  const [dict, setDict] = useState<"idle" | "listening" | "processing">("idle");
  const ref = useRef<{ stop: () => void } | null>(null);
  const base = useRef("");
  useEffect(() => () => ref.current?.stop(), []);
  const mic = () => {
    if (dict === "listening") return ref.current?.stop();
    base.current = value.trim();
    ref.current = startDictation(lang, {
      onText: (s) => onChange(base.current ? `${base.current} ${s}` : s),
      onState: (s) => {
        setDict(s);
        if (s === "idle") ref.current = null;
      },
      onError: (m) => toast(m),
    });
  };
  return (
    <div className="gm-box">
      <textarea value={value} rows={rows} placeholder={placeholder} onChange={(e) => onChange(e.target.value.slice(0, 2000))} />
      <div className="gm-box-bar">
        <button type="button" className={`icon-btn mic-btn${dict !== "idle" ? " on" : ""}`} onClick={mic} aria-label={t("dictate")} disabled={dict === "processing"}>
          {dict === "processing" ? <span className="spinner xs" /> : <IconMic size={18} />}
        </button>
        <button type="button" className="btn btn-primary gm-go" onClick={onSubmit} disabled={busy || value.trim().length < 2}>
          {busy ? <span className="spinner xs" /> : <IconArrowUp size={16} />} {button}
        </button>
      </div>
    </div>
  );
}

export function GamesPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { t, lang, toast, user, setCredits } = useApp();
  const [list, setList] = useState<GameItem[] | null>(null);
  const [costs, setCosts] = useState<Costs>({ create: 15, edit: 5 });
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const paid = !!user && (user.plan !== "free" || user.isAdmin);

  const toPlans = () => {
    try {
      sessionStorage.setItem("flex.planFocus", "plus");
    } catch {
      /* ignore */
    }
    onNavigate("/settings/credits");
  };

  const create = useCallback(
    async (text: string) => {
      if (!paid) return toPlans();
      if (text.trim().length < 3) return;
      setBusy(true);
      try {
        const r = await api<{ game: Game; credits: number }>("/games", { body: { prompt: text.trim(), lang } });
        setCredits(r.credits);
        onNavigate(`/game/${r.game.id}`);
      } catch (e) {
        toast((e as Error).message);
        setBusy(false);
      }
    },
    [paid, lang] // eslint-disable-line react-hooks/exhaustive-deps
  );

  useEffect(() => {
    api<{ games: GameItem[]; costs: Costs }>("/games")
      .then((r) => {
        setList(r.games);
        if (r.costs) setCosts(r.costs);
      })
      .catch(() => setList([]));
    // "Make a game" confirmed in a chat → start it here at once
    let pre = "";
    try {
      pre = sessionStorage.getItem("flex.gamePrompt") ?? "";
      sessionStorage.removeItem("flex.gamePrompt");
    } catch {
      /* ignore */
    }
    if (pre) {
      setPrompt(pre);
      void create(pre);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="scroll gm-page">
      <div className="gm-inner">
        <div className="gm-hero">
          <div className="gm-hero-ico" aria-hidden="true">
            <IconGamepad size={28} />
          </div>
          <h1>{t("gmTitle")}</h1>
          <p>{t("gmSub")}</p>
        </div>
        <SpeakBox
          value={prompt}
          onChange={setPrompt}
          rows={3}
          placeholder={t("gmPlaceholder")}
          busy={busy}
          onSubmit={() => void create(prompt)}
          button={paid ? `${t("gmCreate")} · ${t("imageCost", { n: costs.create })}` : `${t("gmCreate")} · ${t("plusBadge")}`}
        />
        <div className="gm-ideas">
          {IDEAS.map((k) => (
            <button key={k} type="button" className="chip gm-idea" onClick={() => setPrompt(t(k))}>
              {t(k)}
            </button>
          ))}
        </div>
        <p className="gm-note">{t("gmNote")}</p>

        <h2 className="gm-h2">{t("gmMine")}</h2>
        {list === null ? (
          <div className="gm-empty">
            <span className="spinner" />
          </div>
        ) : list.length === 0 ? (
          <div className="gm-empty">{t("gmEmpty")}</div>
        ) : (
          <div className="gm-list">
            {list.map((g) => (
              <button key={g.id} type="button" className="gm-card" onClick={() => onNavigate(`/game/${g.id}`)}>
                <span className="gm-card-ico" aria-hidden="true">
                  <IconGamepad size={20} />
                </span>
                <span className="gm-card-txt">
                  <span className="gm-card-title">{g.title || g.prompt}</span>
                  <span className="gm-card-sub">
                    {g.status === "working" ? t("gmWorking") : `v${g.version}`}
                    {g.share_id ? ` · ${t("gmShared")}` : ""}
                    {g.plays ? ` · ${t("gmPlays", { n: g.plays })}` : ""}
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function GamePage({ id, onNavigate }: { id: string; onNavigate: (path: string) => void }) {
  const { t, lang, toast, setCredits } = useApp();
  const [g, setG] = useState<Game | null>(null);
  const [costs, setCosts] = useState<Costs>({ create: 15, edit: 5 });
  const [missing, setMissing] = useState(false);
  const [change, setChange] = useState("");
  const [busy, setBusy] = useState(false);
  const [crash, setCrash] = useState("");
  const [full, setFull] = useState(false);
  const [runKey, setRunKey] = useState(0);
  const [versions, setVersions] = useState<{ version: number; note: string; created_at: string }[] | null>(null);
  const [since, setSince] = useState(Date.now());
  const [now, setNow] = useState(Date.now());
  const frame = useRef<HTMLIFrameElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ game: Game; costs: Costs }>(`/games/${id}`);
      setG((old) => {
        if (old && old.version !== r.game.version) setCrash("");
        return r.game;
      });
      if (r.costs) setCosts(r.costs);
    } catch {
      setMissing(true);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const working = g?.status === "working";
  useEffect(() => {
    if (!working) return;
    setSince((s) => (Date.now() - s > 5000 ? Date.now() : s));
    const poll = window.setInterval(() => void load(), 2000);
    const tick = window.setInterval(() => setNow(Date.now()), 500);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(tick);
    };
  }, [working, load]);

  // crashes reported by the game itself (only from OUR frame)
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      const d = e.data as { flexGame?: string; msg?: string; line?: number } | null;
      if (d?.flexGame === "error" && d.msg && !/ResizeObserver loop/i.test(d.msg)) setCrash((c) => c || `${d.msg}${d.line ? ` (line ${d.line})` : ""}`);
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, []);

  // full screen: Esc / back gesture closes it
  useEffect(() => {
    if (!full) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && setFull(false);
    history.pushState({ gmFull: 1 }, "");
    const pop = () => setFull(false);
    window.addEventListener("keydown", key);
    window.addEventListener("popstate", pop);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("popstate", pop);
      if (history.state?.gmFull) history.back();
    };
  }, [full]);

  if (missing)
    return (
      <div className="scroll gm-page">
        <div className="gm-inner gm-empty">
          {t("gmNotFound")}
          <br />
          <button type="button" className="btn btn-secondary" onClick={() => onNavigate("/games")}>
            {t("gmTitle")}
          </button>
        </div>
      </div>
    );
  if (!g)
    return (
      <div className="scroll gm-page">
        <div className="gm-inner gm-empty">
          <span className="spinner" />
        </div>
      </div>
    );

  const send = async () => {
    const text = change.trim();
    if (text.length < 2 || busy || working) return;
    setBusy(true);
    try {
      const r = await api<{ game: Game; credits: number }>(`/games/${g.id}/edit`, { body: { instruction: text, lang } });
      setCredits(r.credits);
      setG(r.game);
      setSince(Date.now());
      setChange("");
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const fix = async () => {
    const err = crash;
    setCrash("");
    try {
      const r = await api<{ game: Game }>(`/games/${g.id}/fix`, { body: { error: err, lang } });
      setG(r.game);
      setSince(Date.now());
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const share = async () => {
    try {
      const r = await api<{ shareId: string }>(`/games/${g.id}/share`, { body: { on: true } });
      setG({ ...g, shareId: r.shareId });
      const url = `${location.origin}/g/${r.shareId}`;
      const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void> };
      if (nav.share && matchMedia("(pointer: coarse)").matches) await nav.share({ title: g.title, url }).catch(() => {});
      else if (await copyText(url)) toast(t("gmLinkCopied"));
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const showVersions = async () => {
    if (versions) return setVersions(null);
    try {
      const r = await api<{ versions: { version: number; note: string; created_at: string }[] }>(`/games/${g.id}/versions`);
      setVersions(r.versions);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const restore = async (v: number) => {
    try {
      const r = await api<{ game: Game }>(`/games/${g.id}/restore`, { body: { version: v } });
      setG(r.game);
      setVersions(null);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const rename = async () => {
    const title = window.prompt(t("gmRename"), g.title)?.trim();
    if (!title) return;
    setG({ ...g, title });
    void api(`/games/${g.id}`, { method: "PATCH", body: { title } }).catch(() => {});
  };
  const remove = async () => {
    if (!window.confirm(t("gmDeleteAsk"))) return;
    try {
      await api(`/games/${g.id}`, { method: "DELETE" });
      onNavigate("/games");
    } catch (e) {
      toast((e as Error).message);
    }
  };

  // progress: characters written so far against the usual size (new game ≈ 32k chars, change ≈ 6k), never 100 %
  const first = g.version === 0;
  const sec = Math.max(0, Math.floor((now - since) / 1000));
  const byChars = g.progress ? Math.min(0.95, g.progress / (first ? 32000 : 6000)) : 0;
  const byTime = Math.min(0.9, 1 - Math.exp(-sec / (first ? 70 : 20)));
  const pct = Math.round(100 * Math.max(byChars, byTime * 0.6));
  const stage: TKey = first ? (sec < 8 ? "gmStage1" : g.progress < 8000 ? "gmStage2" : g.progress < 24000 ? "gmStage3" : "gmStage4") : "gmStageEdit";
  const clock = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;

  return (
    <div className="scroll gm-page">
      <div className="gm-inner">
        <div className="gm-head">
          <button type="button" className="gm-title" onClick={rename}>
            {g.title || g.prompt}
          </button>
          {g.version > 0 && <span className="gm-ver">v{g.version}</span>}
        </div>

        <div className={`gm-stage${full ? " full" : ""}`}>
          {g.play ? (
            <iframe
              key={`${g.version}-${runKey}`}
              ref={frame}
              title={g.title}
              sandbox="allow-scripts allow-pointer-lock"
              allow="autoplay; fullscreen"
              srcDoc={g.play}
            />
          ) : (
            <div className="gm-wait">
              <div className="gm-wait-stage">{t(stage)}…</div>
              <div className="gm-wait-sub">{t("gmWaitSub")}</div>
              <div className="mp-bar">
                <span style={{ width: `${pct}%` }} />
              </div>
              <span className="mp-time">{clock}</span>
            </div>
          )}
          {full && (
            <button type="button" className="gm-full-x" onClick={() => setFull(false)} aria-label={t("close")}>
              <IconX size={18} />
            </button>
          )}
        </div>

        {g.error && <p className="gm-err">{localizeServer(g.error)}</p>}
        {crash && !working && (
          <div className="gm-crash">
            <span>{t("gmCrash")}</span>
            <button type="button" className="btn btn-primary" onClick={fix}>
              {t("gmFixFree")}
            </button>
          </div>
        )}
        {working && g.play && (
          <div className="gm-editing">
            <span>{t("gmStageEdit")}…</span>
            <div className="mp-bar">
              <span style={{ width: `${pct}%` }} />
            </div>
          </div>
        )}

        {g.play && (
          <div className="gm-tools">
            <button type="button" className="chip" onClick={() => setFull(true)}>
              {t("gmFull")}
            </button>
            <button type="button" className="chip" onClick={() => (setCrash(""), setRunKey((k) => k + 1))}>
              <IconRefresh size={14} /> {t("gmRestart")}
            </button>
            <button type="button" className="chip" onClick={share}>
              <IconShare size={14} /> {t("share")}
            </button>
            <button type="button" className={`chip${versions ? " on" : ""}`} onClick={showVersions}>
              {t("gmVersions")}
            </button>
            <button type="button" className="chip" onClick={remove} aria-label={t("delete")}>
              <IconTrash size={14} />
            </button>
          </div>
        )}
        {versions && (
          <div className="gm-versions">
            {versions.map((v) => (
              <button key={v.version} type="button" className={`gm-v${v.version === g.version ? " cur" : ""}`} onClick={() => v.version !== g.version && restore(v.version)} disabled={working}>
                <b>v{v.version}</b>
                <span>{v.note}</span>
                {v.version === g.version ? <em>{t("gmCurrent")}</em> : <em>{t("gmRestore")}</em>}
              </button>
            ))}
          </div>
        )}

        {g.play && (
          <>
            <h2 className="gm-h2">{t("gmChangeTitle")}</h2>
            <SpeakBox
              value={change}
              onChange={setChange}
              rows={2}
              placeholder={t("gmChangePh")}
              busy={busy || working}
              onSubmit={send}
              button={`${t("gmChange")} · ${t("imageCost", { n: costs.edit })}`}
            />
          </>
        )}
        {g.shareId && (
          <p className="gm-note">
            {t("gmShareNote")}{" "}
            <button
              type="button"
              className="gm-unshare"
              onClick={() => void api(`/games/${g.id}/share`, { body: { on: false } }).then(() => (setG({ ...g, shareId: null }), toast(t("gmUnshared")))).catch((e) => toast((e as Error).message))}
            >
              {t("gmUnshare")}
            </button>
          </p>
        )}
      </div>
    </div>
  );
}
