import { deliverFile, openViewer } from "./lib-files";
import { localizeServer, tNow } from "./lib-i18n";
/**
 * Chat header tools: usage ring (+ usage sheet), files in this chat (+ download all),
 * and the "⋯" menu (new chat, pin, find, outline, share, rename, project, archive, delete).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, session } from "./lib-api";
import type { Message } from "./lib-api";
import { useApp } from "./state";
import { isIosApp } from "./lib-native";
import {
  IconArchive,
  IconChevronRight,
  IconCode,
  IconDownload,
  IconFolder,
  IconPencil,
  IconPin,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconShare,
  IconTrash,
  IconVideo,
  IconX,
} from "./ui-Icons";

/* ───────── Usage ───────── */

interface Usage {
  plan: { id: string; name: string };
  unlimited: boolean;
  adminPreview?: boolean;
  daily: { used: number; limit: number; resetAt: string };
  week: { used: number };
  /** Claude-style cost windows: rolling 5-hour session, 7-day week, month (2026-12-22). */
  windows?: { session: { pct: number; resetAt: string | null }; week: { pct: number; resetAt: string | null }; month: { pct: number } } | null;
  credits: { left: number; monthly: number; refillAt: string; bought?: number; spent?: number };
  voice: { used: number; limit: number; resetAt: string };
}

let usageCache: Usage | null = null;
const usageSubs = new Set<(u: Usage) => void>();
let usageLoading: Promise<void> | null = null;
/** One shared fetch for the ring, the composer banner and Settings → Usage. */
export function loadUsage(): Promise<void> {
  if (usageLoading) return usageLoading;
  usageLoading = api<Usage>("/billing/usage")
    .then((r) => {
      usageCache = r;
      usageSubs.forEach((f) => f(r));
    })
    .catch(() => {})
    .finally(() => (usageLoading = null));
  return usageLoading;
}
function useUsage(tick = 0): Usage | null {
  const [u, setU] = useState<Usage | null>(usageCache);
  useEffect(() => {
    usageSubs.add(setU);
    return () => void usageSubs.delete(setU);
  }, []);
  useEffect(() => void loadUsage(), [tick]);
  return u;
}
const pct = (used: number, limit: number) => (limit > 0 ? Math.min(100, Math.max(0, Math.round((used / limit) * 100))) : 0);
/** Share of this month's credits (plan + bought) already spent — the credit meter and ring both use it. */
function creditPct(u: Usage): number {
  if (u.credits.spent === undefined) return u.credits.monthly > 0 ? pct(u.credits.monthly - Math.min(u.credits.left, u.credits.monthly), u.credits.monthly) : 0;
  const spent = u.credits.spent;
  return pct(spent, spent + u.credits.left);
}
/** The number shown in the ring: whichever limit is closest to running out. */
function headline(u: Usage): number {
  if (u.unlimited) return 0;
  const creditsUsed = creditPct(u);
  if (u.windows) return Math.max(u.windows.session.pct, u.windows.week.pct, creditsUsed);
  return Math.max(pct(u.daily.used, u.daily.limit), creditsUsed);
}
/** Flex "heat" colour: blue while there's plenty left → violet → magenta → red as it fills up. */
export const heat = (p: number, alpha = 1) => {
  const t = Math.max(0, Math.min(1, p / 100));
  const h = 212 + 148 * t; // 212 blue … 360 red (through violet / magenta)
  return `hsla(${Math.round(h % 360)}, ${Math.round(82 + 8 * t)}%, ${Math.round(62 - 6 * t)}%, ${alpha})`;
};

export function UsageRing({ tick }: { tick: number }) {
  const u = useUsage(tick);
  const [open, setOpen] = useState(false);
  const load = useCallback(() => void loadUsage(), []);
  if (!u || u.unlimited) return null;
  const p = headline(u);
  // Our own dial: 24 short ticks around the ring; used ticks glow from blue to red.
  const N = 24;
  const on = Math.round((p / 100) * N);
  return (
    <>
      <button className={`usage-ring${p >= 90 ? " hot" : ""}`} onClick={() => setOpen(true)} aria-label={`${p}%`} style={{ ["--heat" as string]: heat(p) }}>
        <svg width="34" height="34" viewBox="0 0 34 34">
          {Array.from({ length: N }, (_, i) => {
            const a = (i / N) * Math.PI * 2 - Math.PI / 2;
            const r1 = 12.2, r2 = 15.6;
            return (
              <line
                key={i}
                x1={17 + r1 * Math.cos(a)}
                y1={17 + r1 * Math.sin(a)}
                x2={17 + r2 * Math.cos(a)}
                y2={17 + r2 * Math.sin(a)}
                stroke={i < on ? heat(((i + 1) / N) * 100) : "var(--border-strong)"}
                strokeWidth="2.1"
                strokeLinecap="round"
              />
            );
          })}
        </svg>
        <span>{p}</span>
      </button>
      {open && <UsageSheet u={u} onReload={load} onClose={() => setOpen(false)} />}
    </>
  );
}

function UsageSheet({ u, onReload, onClose }: { u: Usage; onReload: () => void; onClose: () => void }) {
  const { t } = useApp();
  return (
    <Sheet title={t("usage")} onClose={onClose} extra={<button className="sheet-x right" onClick={onReload} aria-label={t("refresh")}><IconRefresh size={18} /></button>}>
      <UsagePanel u={u} onLeave={onClose} />
    </Sheet>
  );
}

const fmtTime = (iso: string, withDay: boolean, lang: string) => {
  const d = new Date(iso);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (!withDay) return hm;
  const az = ["yan", "fev", "mar", "apr", "may", "iyn", "iyl", "avq", "sen", "okt", "noy", "dek"];
  const mon = lang === "az" ? az[d.getMonth()] : d.toLocaleString(lang, { month: "short" });
  return `${d.getDate()} ${mon}, ${hm}`;
};
/** "in 3 h 20 min" style countdown, like Claude's "Resets in …". */
function useResetIn() {
  const { t } = useApp();
  return (iso: string) => {
    const ms = Math.max(0, new Date(iso).getTime() - Date.now());
    const h = Math.floor(ms / 3_600_000);
    const m = Math.floor((ms % 3_600_000) / 60_000);
    if (h >= 48) return `${Math.round(h / 24)} ${t("usageDays")}`;
    return h > 0 ? `${h} ${t("usageHours")} ${m} ${t("usageMin")}` : `${Math.max(1, m)} ${t("usageMin")}`;
  };
}

/** Settings → Usage: always available (also for unlimited/admin accounts). */
export function UsageSection() {
  const { t } = useApp();
  const u = useUsage();
  useEffect(() => {
    const id = window.setInterval(() => void loadUsage(), 60_000);
    return () => window.clearInterval(id);
  }, []);
  if (!u) return <div className="usage-skel" />;
  return (
    <div className="usage-page">
      <p className="usage-intro">{t("usageIntro")}</p>
      {u.unlimited ? <div className="usage-card"><b>{t("usageUnlimited")}</b></div> : <UsagePanel u={u} />}
    </div>
  );
}

/** Small strip above the composer once 80 % of the 5-hour session (or the week) is used — like Claude. */
export function UsageBanner({ tick }: { tick: number }) {
  const { t, lang } = useApp();
  const resetIn = useResetIn();
  const u = useUsage(tick);
  if (!u || u.unlimited || u.adminPreview) return null;
  const w = u.windows;
  if (w) {
    const weekly = w.week.pct >= Math.max(80, w.session.pct);
    const p = weekly ? w.week.pct : w.session.pct;
    const at = weekly ? w.week.resetAt : w.session.resetAt;
    if (p < 80) return null;
    const out = p >= 100;
    const key = weekly ? (out ? "usageWeekOut" : "usageWeekNear") : out ? "usageSessionOut" : "usageSessionNear";
    return (
      <div className={`usage-banner${out ? " out" : ""}`}>
        <span>{t(key as never).replace("{p}", String(p)).replace("{t}", at ? resetIn(at) : "—")}</span>
        {!isIosApp() && u.plan.id !== "ultra" && <a href="#/settings/credits">{t("upgrade")}</a>}
      </div>
    );
  }
  if (u.daily.limit <= 0) return null;
  const left = Math.max(0, u.daily.limit - u.daily.used);
  if (u.daily.used / u.daily.limit < 0.8) return null;
  const when = fmtTime(u.daily.resetAt, false, lang);
  return (
    <div className={`usage-banner${left === 0 ? " out" : ""}`}>
      <span>{left === 0 ? t("usageBannerOut").replace("{t}", when) : t("usageBannerLeft").replace("{n}", String(left)).replace("{t}", when)}</span>
      {!isIosApp() && u.plan.id !== "ultra" && <a href="#/settings/credits">{t("upgrade")}</a>}
    </div>
  );
}

function UsagePanel({ u, onLeave }: { u: Usage; onLeave?: () => void }) {
  const { t, lang } = useApp();
  const fmt = (iso: string, withDay: boolean) => fmtTime(iso, withDay, lang);
  const resetIn = useResetIn();
  const dailyP = pct(u.daily.used, u.daily.limit);
  const creditsP = creditPct(u);
  const voiceP = pct(u.voice.used, u.voice.limit);
  // Simple projection: at today's pace, will the daily limit run out before it resets?
  const hoursGone = Math.max(1, new Date().getUTCHours() + new Date().getUTCMinutes() / 60);
  const hoursLeft = (new Date(u.daily.resetAt).getTime() - Date.now()) / 3_600_000;
  const projected = u.daily.used + (u.daily.used / hoursGone) * hoursLeft;
  // limits are 5-hour / weekly cost windows now — say which one is full and when it resets
  // (owner 2026-12-25: the old 'today's message limit' text showed for a full WEEKLY limit)
  const warn = u.windows
    ? u.windows.week.pct >= 100
      ? t("usageWeekOut", { t: resetIn(u.windows.week.resetAt || new Date().toISOString()) })
      : u.windows.session.pct >= 100
        ? t("usageSessionOut", { t: resetIn(u.windows.session.resetAt || new Date().toISOString()) })
        : null
    : dailyP >= 100
      ? t("usageOut")
      : projected >= u.daily.limit && u.daily.used >= 3
        ? t("usageWarn")
        : null;
  const goUpgrade = () => {
    onLeave?.();
    location.hash = "/settings/credits";
  };
  return (
    <>
      {u.adminPreview && <div className="usage-note">{t("usageAdminNote")}</div>}
      {warn && <div className="usage-warn">{warn}</div>}
      <div className="usage-plan-head"><span>{t("usagePlan")}</span><b>{localizeServer(u.plan.name)}</b></div>
      {u.windows ? (
        <>
          <Bar
            label={t("usageSession")}
            p={u.windows.session.pct}
            sub={u.windows.session.resetAt && u.windows.session.pct > 0 ? `${t("usageResetsIn")} ${resetIn(u.windows.session.resetAt)} (${fmt(u.windows.session.resetAt, false)})` : t("usageSessionIdle")}
          />
          <Bar
            label={t("usageWeekly")}
            p={u.windows.week.pct}
            sub={u.windows.week.resetAt && u.windows.week.pct > 0 ? `${t("usageResetsIn")} ${resetIn(u.windows.week.resetAt)} (${fmt(u.windows.week.resetAt, true)})` : t("usageWeekIdle")}
          />
        </>
      ) : (
        <Bar label={t("usageToday")} p={dailyP} sub={`${u.daily.used} / ${u.daily.limit} ${t("usageMsgs")} · ${t("usageResetsIn")} ${resetIn(u.daily.resetAt)} (${fmt(u.daily.resetAt, false)})`} />
      )}
      <div className="sheet-label">{t("usageMonthly")}</div>
      <Bar label={t("usageCredits")} p={creditsP} sub="">
        <div className="cred-lines">
          <div className="cred-balance">{t("credBalance", { n: u.credits.left })}</div>
          {u.credits.monthly > 0 && (
            <div>
              <span>{t("credPlanLine", { n: u.credits.monthly })}</span>
              <span>{t("credNext", { d: fmt(u.credits.refillAt, true) })}</span>
            </div>
          )}
          {(u.credits.bought ?? 0) > 0 && (
            <div>
              <span>{t("credBoughtLine")}</span>
              <span>+{u.credits.bought}</span>
            </div>
          )}
          {u.credits.spent !== undefined && (
            <div>
              <span>{t("credSpentLine")}</span>
              <span>{u.credits.spent}</span>
            </div>
          )}
          <div className="cred-note">{t("credKeepNote")}</div>
        </div>
      </Bar>
      {u.voice.limit > 0 && <Bar label={t("usageVoice")} p={voiceP} sub={`${u.voice.used} / ${u.voice.limit} ${t("usageMin")} · ${t("usageResets")} ${fmt(u.voice.resetAt, true)}`} />}
      {!u.windows && <div className="usage-week">{t("usageWeek")}: {u.week.used}</div>}
      {!isIosApp() && <button className="usage-upgrade" onClick={goUpgrade}>
        <IconPlus size={18} />
        <span>{u.plan.id === "free" ? t("upgrade") : t("usageBuy")}</span>
        <span className="usage-plan">{localizeServer(u.plan.name)}</span>
      </button>}
    </>
  );
}

function Bar({ label, p, sub, children }: { label: string; p: number; sub: string; children?: React.ReactNode }) {
  // Segmented "cells" meter: each lit cell takes the heat colour of its position, so the bar turns from blue to red as it fills.
  const N = 20;
  const lit = p > 0 ? Math.max(1, Math.round((p / 100) * N)) : 0;
  return (
    <div className="usage-card flex-meter" style={{ ["--heat" as string]: heat(p) }}>
      <div className="usage-row">
        <b>{label}</b>
        <span className="meter-pct">{p}%</span>
      </div>
      <div className="meter-cells" role="meter" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100}>
        {Array.from({ length: N }, (_, i) => (
          <i key={i} style={i < lit ? { background: heat(((i + 1) / N) * 100), boxShadow: `0 0 8px ${heat(((i + 1) / N) * 100, 0.45)}` } : undefined} />
        ))}
      </div>
      <div className="usage-sub">{sub}</div>
      {children}
    </div>
  );
}

/* ───────── Shared sheet ───────── */

function Sheet({ title, onClose, extra, children, footer }: { title: string; onClose: () => void; extra?: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet tool-sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="sheet-head">
          <button className="sheet-x" onClick={onClose} aria-label="×">
            <IconX size={18} />
          </button>
          <h3>{title}</h3>
          {extra}
        </div>
        <div className="tool-body">{children}</div>
        {footer}
      </div>
    </div>
  );
}

/* ───────── Files in this chat ───────── */

type FileItem =
  | { kind: "media"; name: string; ext: string; type: "image" | "video"; url: string }
  | { kind: "upload"; name: string; ext: string; url: string }
  | { kind: "code"; name: string; ext: string; lang: string; text: string }
  | { kind: "doc"; name: string; ext: string; content: string };

const LANG_EXT: Record<string, string> = {
  python: "py", py: "py", javascript: "js", js: "js", typescript: "ts", ts: "ts", tsx: "tsx", jsx: "jsx", json: "json",
  html: "html", xml: "xml", css: "css", bash: "sh", sh: "sh", shell: "sh", sql: "sql", java: "java", kotlin: "kt",
  swift: "swift", go: "go", rust: "rs", c: "c", cpp: "cpp", csharp: "cs", php: "php", ruby: "rb", yaml: "yml", yml: "yml", markdown: "md", md: "md",
};
const extOf = (url: string, fallback: string) => (url.split("?")[0].match(/\.([a-z0-9]{2,5})$/i)?.[1] || fallback).toLowerCase();
const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 102.4) / 10} kB` : `${Math.round(n / 104857.6) / 10} MB`);

export function collectFiles(messages: Message[]): FileItem[] {
  const out: FileItem[] = [];
  let img = 0, vid = 0, code = 0;
  for (const m of messages) {
    if (m.media_url && (m.kind === "image" || m.kind === "video")) {
      const n = m.kind === "image" ? ++img : ++vid;
      out.push({ kind: "media", type: m.kind, url: m.media_url, ext: extOf(m.media_url, m.kind === "image" ? "png" : "mp4"), name: `${tNow(m.kind === "image" ? "mediaImage" : "mediaVideo")} ${n}` });
    }
    const att = m.meta?.attachmentUrl;
    if (typeof att === "string" && att) {
      const nm = typeof m.meta?.fileName === "string" ? (m.meta.fileName as string) : "";
      out.push({ kind: "upload", url: att, ext: extOf(nm || att, "bin"), name: (nm || `Fayl`).replace(/\.[a-z0-9]{2,5}$/i, "") });
    }
    if (m.role !== "assistant" || !m.content) continue;
    for (const mm of m.content.matchAll(/!\[[^\]]*\]\((\/[^)\s]+)\)/g)) {
      out.push({ kind: "media", type: "image", url: mm[1], ext: extOf(mm[1], "png"), name: `${tNow("mediaImage")} ${++img}` });
    }
    for (const b of m.content.matchAll(/```([\w+-]*)[^\n]*\n([\s\S]*?)```/g)) {
      const lang = (b[1] || "").toLowerCase();
      if (lang === "flexfile") {
        const text = b[2];
        const nl = text.indexOf("\n");
        try {
          const head = JSON.parse(nl < 0 ? text : text.slice(0, nl)) as { type?: string; name?: string };
          const type = String(head.type || "").toLowerCase();
          if (!["docx", "pdf", "xlsx", "pptx"].includes(type)) continue;
          out.push({ kind: "doc", ext: type, name: String(head.name || "Flex").replace(/\.(docx|pdf|xlsx|pptx)$/i, ""), content: nl < 0 ? "" : text.slice(nl + 1).replace(/^---\s*\n/, "") });
        } catch {
          /* incomplete */
        }
        continue;
      }
      if (lang === "mermaid" || b[2].trim().split("\n").length < 3) continue; // skip diagrams and one-liners
      const ext = LANG_EXT[lang] || "txt";
      // Name code after what it defines (useDebounce.tsx), otherwise "Kod 1".
      const def = b[2].match(/(?:function|class|def|fn|func|interface|struct)\s+([A-Za-z_]\w{2,40})/) || b[2].match(/(?:const|let|var)\s+([A-Za-z_]\w{2,40})\s*=/);
      ++code;
      out.push({ kind: "code", lang: lang || "text", ext, text: b[2], name: def ? def[1] : `Kod ${code}` });
    }
  }
  return out.reverse(); // newest first
}

async function fileBlob(f: FileItem): Promise<Blob> {
  if (f.kind === "code") return new Blob([f.text], { type: "text/plain" });
  if (f.kind === "doc") {
    const r = await fetch("/api/files/render", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.token ?? ""}` },
      body: JSON.stringify({ type: f.ext, name: f.name, content: f.content }),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.blob();
  }
  const r = await fetch(f.url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.blob();
}

function saveBlob(blob: Blob, filename: string) {
  void deliverFile(blob, filename); // phones: Flex's own viewer / share sheet — never a dead-end tab
}

const fileName = (f: FileItem) => `${f.name.replace(/[\\/:*?"<>|]+/g, "-")}.${f.ext}`;

export function FilesSheet({ conversationId, onClose }: { conversationId: string; onClose: () => void }) {
  const { t, toast } = useApp();
  const [files, setFiles] = useState<FileItem[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    api<{ messages: Message[] }>(`/conversations/${conversationId}`)
      .then((r) => setFiles(collectFiles(r.messages)))
      .catch(() => setFiles([]));
  }, [conversationId]);

  const open = async (f: FileItem, i: number) => {
    if (f.kind === "media" || f.kind === "upload") {
      if (f.kind === "media" || /^(png|jpe?g|webp|gif|mp4|webm|pdf)$/.test(f.ext)) {
        openViewer({ url: f.url, name: fileName(f) });
        return;
      }
    }
    setBusy(String(i));
    try {
      saveBlob(await fileBlob(f), fileName(f));
    } catch {
      toast(t("error"));
    } finally {
      setBusy(null);
    }
  };

  const downloadAll = async () => {
    if (!files?.length) return;
    setBusy("all");
    try {
      const { default: JSZip } = await import("jszip");
      const zip = new JSZip();
      const used = new Set<string>();
      for (const f of files) {
        let n = fileName(f);
        for (let k = 2; used.has(n); k++) n = `${f.name} (${k}).${f.ext}`;
        used.add(n);
        try {
          zip.file(n, await fileBlob(f));
        } catch {
          /* skip files that can't be fetched */
        }
      }
      saveBlob(await zip.generateAsync({ type: "blob" }), "flex-files.zip");
    } catch {
      toast(t("error"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Sheet
      title={t("chatFiles")}
      onClose={onClose}
      footer={
        files && files.length > 1 ? (
          <button className="files-all" onClick={downloadAll} disabled={busy === "all"}>
            <IconDownload size={18} />
            <span>{busy === "all" ? "…" : t("downloadAll")}</span>
          </button>
        ) : null
      }
    >
      {files === null ? (
        <div className="tool-empty">…</div>
      ) : files.length === 0 ? (
        <div className="tool-empty">{t("noChatFiles")}</div>
      ) : (
        <div className="files-list">
          {files.map((f, i) => (
            <button key={i} className={`file-row k-${f.kind === "media" ? f.type : f.kind}`} onClick={() => open(f, i)} disabled={busy === String(i)}>
              <span className="file-thumb">
                {f.kind === "media" && f.type === "image" ? (
                  <img src={f.url} alt="" loading="lazy" />
                ) : f.kind === "media" ? (
                  <IconVideo size={22} />
                ) : f.kind === "code" ? (
                  <IconCode size={22} />
                ) : f.kind === "upload" && /^(png|jpe?g|webp|gif)$/.test(f.ext) ? (
                  <img src={f.url} alt="" loading="lazy" />
                ) : (
                  <IconImageOrDoc />
                )}
              </span>
              <span className="file-text">
                <b>{f.name}</b>
                <span>
                  {f.kind === "code"
                    ? `${t("fkCode")} · ${f.ext.toUpperCase()} · ${fmtSize(new Blob([f.text]).size)}`
                    : f.kind === "doc"
                      ? `${t("fkDoc")} · ${f.ext.toUpperCase()}`
                      : f.kind === "media"
                        ? `${f.type === "image" ? t("fkImage") : t("fkVideo")} · ${f.ext.toUpperCase()}`
                        : `${t("fkUpload")} · ${f.ext.toUpperCase()}`}
                </span>
              </span>
              {busy === String(i) ? <span className="file-busy">…</span> : <IconChevronRight size={18} />}
            </button>
          ))}
        </div>
      )}
    </Sheet>
  );
}

/* ───────── All files (every chat) ───────── */

type ListedFile = FileItem & { conversationId: string; conversationTitle: string; at: string };

/** Every document, code file and upload from all chats, newest first. Images and videos live in the Library. */
export function AllFilesPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { t, toast } = useApp();
  const [files, setFiles] = useState<ListedFile[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  useEffect(() => {
    api<{ messages: (Message & { conversation_id: string; conversation_title: string })[] }>("/files")
      .then((r) => {
        const out: ListedFile[] = [];
        for (const m of r.messages)
          for (const f of collectFiles([m]))
            if (f.kind !== "media") out.push({ ...f, conversationId: m.conversation_id, conversationTitle: m.conversation_title, at: m.created_at });
        setFiles(out);
      })
      .catch(() => setFiles([]));
  }, []);

  const shown = (files ?? []).filter((f) => !query.trim() || `${f.name} ${f.conversationTitle}`.toLowerCase().includes(query.trim().toLowerCase()));

  const open = async (f: ListedFile, i: number) => {
    if (f.kind === "upload" && /^(png|jpe?g|webp|gif|mp4|webm|pdf)$/.test(f.ext)) {
      openViewer({ url: f.url, name: fileName(f) });
      return;
    }
    setBusy(String(i));
    try {
      saveBlob(await fileBlob(f), fileName(f));
    } catch {
      toast(t("error"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="settings scroll">
      <div className="settings-inner allfiles">
        <h1 className="settings-title">{t("allFiles")}</h1>
        {files && files.length > 6 && (
          <input className="input allfiles-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("search")} />
        )}
        {files === null ? (
          <div className="tool-empty">…</div>
        ) : shown.length === 0 ? (
          <div className="lib-empty">
            <p>{files.length ? t("noResults") : t("allFilesEmpty")}</p>
          </div>
        ) : (
          <div className="files-list">
            {shown.map((f, i) => (
              <div key={i} className="allfiles-row">
                <button className={`file-row k-${f.kind}`} onClick={() => open(f, i)} disabled={busy === String(i)}>
                  <span className="file-thumb">
                    {f.kind === "code" ? (
                      <IconCode size={22} />
                    ) : f.kind === "upload" && /^(png|jpe?g|webp|gif)$/.test(f.ext) ? (
                      <img src={f.url} alt="" loading="lazy" />
                    ) : (
                      <IconImageOrDoc />
                    )}
                  </span>
                  <span className="file-text">
                    <b>{f.name}</b>
                    <span>
                      {(f.kind === "code" ? t("fkCode") : f.kind === "doc" ? t("fkDoc") : t("fkUpload")) + ` · ${f.ext.toUpperCase()}`}
                      {f.conversationTitle ? ` · ${f.conversationTitle}` : ""}
                    </span>
                  </span>
                  {busy === String(i) ? <span className="file-busy">…</span> : <IconDownload size={17} />}
                </button>
                <button className="icon-btn allfiles-chat" aria-label={t("libOpenChat")} title={t("libOpenChat")} onClick={() => onNavigate(`/c/${f.conversationId}`)}>
                  <IconChevronRight size={18} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

const IconImageOrDoc = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5zM14 3v5h5" />
  </svg>
);

/* ───────── Find in chat ───────── */

export function FindBar({ onClose }: { onClose: () => void }) {
  const { t } = useApp();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Range[]>([]);
  const [idx, setIdx] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const hl = (globalThis as unknown as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;

  useEffect(() => {
    const term = q.trim().toLowerCase();
    const ranges: Range[] = [];
    if (term.length >= 2) {
      const root = document.querySelector(".thread-inner");
      if (root) {
        const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const text = (n.textContent || "").toLowerCase();
          for (let i = text.indexOf(term); i >= 0; i = text.indexOf(term, i + term.length)) {
            const r = document.createRange();
            r.setStart(n, i);
            r.setEnd(n, i + term.length);
            ranges.push(r);
            if (ranges.length > 500) break;
          }
        }
      }
    }
    setHits(ranges);
    setIdx(0);
    if (hl && HighlightCtor) {
      hl.set("flex-find", new HighlightCtor(...ranges));
    }
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const r = hits[idx];
    if (!r) return;
    if (hl && HighlightCtor) hl.set("flex-find-current", new HighlightCtor(r));
    (r.startContainer.parentElement as HTMLElement | null)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [hits, idx]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(
    () => () => {
      hl?.delete("flex-find");
      hl?.delete("flex-find-current");
    },
    [] // eslint-disable-line react-hooks/exhaustive-deps
  );

  const step = (d: number) => hits.length && setIdx((i) => (i + d + hits.length) % hits.length);
  return (
    <div className="find-bar">
      <IconSearch size={17} />
      <input
        ref={input}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={t("findInChat")}
        onKeyDown={(e) => {
          if (e.key === "Enter") step(e.shiftKey ? -1 : 1);
          if (e.key === "Escape") onClose();
        }}
      />
      <span className="find-count">{q.trim().length >= 2 ? `${hits.length ? idx + 1 : 0}/${hits.length}` : ""}</span>
      <button className="icon-btn sm" onClick={() => step(-1)} aria-label="↑">
        <span className="find-arrow up" />
      </button>
      <button className="icon-btn sm" onClick={() => step(1)} aria-label="↓">
        <span className="find-arrow" />
      </button>
      <button className="icon-btn sm" onClick={onClose} aria-label="×">
        <IconX size={16} />
      </button>
    </div>
  );
}

/* ───────── Outline ───────── */

export function OutlineSheet({ onClose }: { onClose: () => void }) {
  const { t } = useApp();
  const items = useMemo(() => {
    const els = Array.from(document.querySelectorAll<HTMLElement>(".thread-inner .msg-user"));
    return els
      .map((el) => {
        const b = el.querySelector(".bubble") as HTMLElement | null;
        const chip = el.querySelector(".file-name, .mode-tag") as HTMLElement | null;
        return { el, text: ((b?.innerText || chip?.innerText || "").trim().replace(/\s+/g, " ")).slice(0, 140) };
      })
      .filter((x) => x.text);
  }, []);
  return (
    <Sheet title={t("outline")} onClose={onClose}>
      {items.length === 0 ? (
        <div className="tool-empty">{t("outlineEmpty")}</div>
      ) : (
        <div className="sheet-group outline-list">
          {items.map((it, i) => (
            <button
              key={i}
              className="sheet-row"
              onClick={() => {
                onClose();
                setTimeout(() => it.el.scrollIntoView({ block: "start", behavior: "smooth" }), 60);
              }}
            >
              <span className="outline-n">{i + 1}</span>
              <span className="sheet-text">
                <span className="sheet-desc outline-text">{it.text}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </Sheet>
  );
}

/* ───────── "⋯" menu ───────── */

interface ConvInfo {
  id: string;
  title: string;
  pinned?: boolean;
  project_id?: string | null;
}

export function ChatMenu({
  conversationId,
  onClose,
  onNew,
  onShare,
  onFind,
  onOutline,
  onDeleted,
}: {
  conversationId: string;
  onClose: () => void;
  onNew: () => void;
  onShare: () => void;
  onFind: () => void;
  onOutline: () => void;
  onDeleted: () => void;
}) {
  const { t, toast, refreshConversations } = useApp();
  const [info, setInfo] = useState<ConvInfo | null>(null);
  const [mode, setMode] = useState<"menu" | "rename" | "project">("menu");
  const [name, setName] = useState("");
  const [projects, setProjects] = useState<{ id: string; name: string }[] | null>(null);
  const [msgs, setMsgs] = useState<Message[]>([]);

  useEffect(() => {
    api<{ conversation: ConvInfo; messages?: Message[] }>(`/conversations/${conversationId}`)
      .then((r) => {
        setInfo(r.conversation);
        setName(r.conversation.title);
        setMsgs(r.messages ?? []);
      })
      .catch(() => {});
  }, [conversationId]);

  const patch = async (body: Record<string, unknown>, done: string) => {
    try {
      await api(`/conversations/${conversationId}`, { method: "PATCH", body });
      await refreshConversations();
      toast(done);
      onClose();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const del = async () => {
    if (!confirm(t("deleteConfirm"))) return;
    try {
      await api(`/conversations/${conversationId}`, { method: "DELETE" });
      await refreshConversations();
      onClose();
      onDeleted();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const openProjects = () => {
    setMode("project");
    api<{ projects: { id: string; name: string }[] }>("/projects")
      .then((r) => setProjects(r.projects))
      .catch(() => setProjects([]));
  };

  if (mode === "rename")
    return (
      <Sheet title={t("rename")} onClose={onClose}>
        <form
          className="rename-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) patch({ title: name.trim() }, t("saved"));
          }}
        >
          <input className="input" autoFocus value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
          <button className="btn btn-primary" type="submit" disabled={!name.trim()}>
            {t("save")}
          </button>
        </form>
      </Sheet>
    );

  if (mode === "project")
    return (
      <Sheet title={t("addToProject")} onClose={onClose}>
        {projects === null ? (
          <div className="tool-empty">…</div>
        ) : projects.length === 0 ? (
          <div className="tool-empty">
            {t("noProjects")}
            <button
              className="btn btn-secondary"
              style={{ marginTop: 12 }}
              onClick={() => {
                onClose();
                location.hash = "/projects";
              }}
            >
              {t("projects")}
            </button>
          </div>
        ) : (
          <div className="sheet-group">
            {info?.project_id && (
              <button className="sheet-row" onClick={() => patch({ projectId: null }, t("saved"))}>
                <IconX size={18} />
                <span className="sheet-text">
                  <span className="sheet-title">{t("removeFromProject")}</span>
                </span>
              </button>
            )}
            {projects.map((p) => (
              <button key={p.id} className="sheet-row" onClick={() => patch({ projectId: p.id }, `${t("addedTo")} ${p.name}`)}>
                <IconFolder size={18} />
                <span className="sheet-text">
                  <span className="sheet-title">{p.name}</span>
                </span>
                {info?.project_id === p.id && <span className="check">✓</span>}
              </button>
            ))}
          </div>
        )}
      </Sheet>
    );

  const Item = ({ icon, label, onClick, danger }: { icon: React.ReactNode; label: string; onClick: () => void; danger?: boolean }) => (
    <button className={`cm-item${danger ? " danger" : ""}`} onClick={onClick}>
      {icon}
      <span>{label}</span>
    </button>
  );

  return (
    <div className="cm-backdrop" onClick={onClose}>
      <div className="chat-menu" role="menu" onClick={(e) => e.stopPropagation()}>
        <Item icon={<IconPencil size={20} />} label={t("newChat")} onClick={() => (onClose(), onNew())} />
        <div className="cm-sep" />
        <Item
          icon={<IconPin size={20} />}
          label={info?.pinned ? t("unpin") : t("pin")}
          onClick={() => patch({ pinned: !info?.pinned }, info?.pinned ? t("unpinnedDone") : t("pinnedDone"))}
        />
        <div className="cm-sep" />
        <Item icon={<IconSearch size={20} />} label={t("findInChat")} onClick={() => (onClose(), onFind())} />
        <Item icon={<IconListIcon />} label={t("outline")} onClick={() => (onClose(), onOutline())} />
        <Item icon={<IconShare size={20} />} label={t("share")} onClick={() => (onClose(), onShare())} />
        <Item
          icon={<IconDownload size={20} />}
          label={t("exportMd")}
          onClick={() => (onClose(), exportMarkdown(info?.title || "Flex", msgs, t("you")).catch((e) => toast((e as Error).message)))}
        />
        <Item
          icon={<IconFileIcon />}
          label={t("exportPdf")}
          onClick={() => (onClose(), exportPdf(info?.title || "Flex", msgs, t("you")).catch((e) => toast((e as Error).message)))}
        />
        <Item icon={<IconPencil size={20} />} label={t("rename")} onClick={() => setMode("rename")} />
        <Item icon={<IconFolder size={20} />} label={t("addToProject")} onClick={openProjects} />
        <Item icon={<IconArchive size={20} />} label={t("archive")} onClick={() => patch({ archived: true }, t("archivedDone")).then(onDeleted)} />
        <div className="cm-sep" />
        <Item icon={<IconTrash size={20} />} label={t("delete")} onClick={del} danger />
      </div>
    </div>
  );
}

const IconListIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
    <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />
  </svg>
);

export const IconFiles = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
    <rect x="8" y="3" width="12" height="15" rx="2.5" />
    <path d="M16 18v1a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h2" />
  </svg>
);

export const IconMore = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
    <circle cx="5" cy="12" r="1.7" />
    <circle cx="12" cy="12" r="1.7" />
    <circle cx="19" cy="12" r="1.7" />
  </svg>
);

const IconFileIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5M9 13h6M9 17h4" />
  </svg>
);

const exportName = (title: string, ext: string) => `${(title || "Flex").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 60) || "Flex"}.${ext}`;

/** Text answers and the user's turns; generated media become links. */
function transcript(messages: Message[], you: string): Array<{ who: string; text: string }> {
  return messages
    .filter((m) => !m.pending)
    .map((m) => {
      const media = m.media_url ? `\n\n${m.kind === "video" ? "🎬" : "🖼"} ${new URL(m.media_url, location.origin).href}` : "";
      return { who: m.role === "user" ? you : "Flex", text: `${m.content || ""}${media}`.trim() };
    })
    .filter((x) => x.text);
}

/** Save (or share, on phones) a file. */
async function saveFile(name: string, type: string, data: string) {
  await deliverFile(new Blob([data], { type }), name);
}

async function exportMarkdown(title: string, messages: Message[], you: string) {
  const body = transcript(messages, you)
    .map((x) => `### ${x.who}\n\n${x.text}`)
    .join("\n\n---\n\n");
  await saveFile(exportName(title, "md"), "text/markdown", `# ${title}\n\n${body}\n`);
}

/** A clean printable page → the system print dialog ("Save as PDF" / Share → Save to Files on iPhone). */
async function exportPdf(title: string, messages: Message[], you: string) {
  const { renderMarkdown } = await import("./lib-markdown");
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const rows = transcript(messages, you)
    .map((x) => `<section class="${x.who === "Flex" ? "ai" : "me"}"><h3>${esc(x.who)}</h3><div>${x.who === "Flex" ? renderMarkdown(x.text) : esc(x.text).replace(/\n/g, "<br>")}</div></section>`)
    .join("");
  const html = `<!doctype html><html lang="${document.documentElement.lang || "az"}"><head><meta charset="utf-8"><title>${esc(title)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font:15px/1.6 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1c1c1e;max-width:720px;margin:32px auto;padding:0 20px}
h1{font-size:24px;margin:0 0 4px}.date{color:#8a8780;font-size:13px;margin-bottom:24px}h3{font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:#8a8780;margin:0 0 6px}
section{padding:14px 0;border-top:1px solid #e8e6df;break-inside:avoid-page}section.me div{background:#f4f3ee;border-radius:12px;padding:10px 14px}
pre{background:#f6f6f4;border-radius:8px;padding:10px;overflow:auto;white-space:pre-wrap;font-size:13px}code{font-size:13px}img{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:4px 8px}
button,.code-actions{display:none!important}@media print{body{margin:0}}</style></head>
<body><h1>${esc(title)}</h1><div class="date">Flex · ${new Date().toLocaleString()}</div>${rows}</body></html>`;
  // A hidden frame keeps the app as it is; its print dialog saves the PDF.
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0";
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(html);
  doc.close();
  await new Promise((r) => setTimeout(r, 400));
  frame.contentWindow!.focus();
  frame.contentWindow!.print();
  setTimeout(() => frame.remove(), 60_000);
}
