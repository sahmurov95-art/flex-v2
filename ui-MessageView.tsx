import { VO_CREDITS, VO_VOICES, voLang } from "./lib-voiceover";
import { openCanvas } from "./ui-Canvas";
import { DocActions, ImageActions } from "./ui-DocActions";
import { deliverFile, shareFile } from "./lib-files";
import { fromEn, tNow } from "./lib-i18n";
import { saveSnippet } from "./lib-saved";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { MouseEvent } from "react";
import type * as React from "react";
import type { Message } from "./lib-api";
import { enhanceRendered, renderMarkdown, splitBlocks } from "./lib-markdown";
import { session } from "./lib-api";
import { useApp } from "./state";
import { FlexMark } from "./ui-Logo";
import { IconAlert, IconBookmark, IconBulb, IconChevronDown, IconSwap, IconCheck, IconCopy, IconDownload, IconGlobe, IconImage, IconMic, IconPencil, IconPlus, IconSparkle, IconRefresh, IconShare, IconSpeaker, IconStop, IconTextSelect, IconThumbDown, IconThumbUp, IconVideo, IconMusic, IconGamepad } from "./ui-Icons";
import { canSpeak, copyText, currentlySpeaking, haptic, plainForSpeech, speak } from "./lib-ux";
import { FileChip } from "./ui-Composer";
import { ProposalCard } from "./ui-Proposal";
import { FeatureToggle } from "./ui-Showcase";
import { MusicCard } from "./ui-Music";
import { useSwipeDown } from "./lib-swipedown";
import { InlineVideo } from "./ui-InlineVideo";
import { ShareFeedChip } from "./ui-Feed";
import { toJpeg } from "./ui-Cast";
import { api } from "./lib-api";
import type { Proposal } from "./ui-Proposal";


/** True while this message is being read aloud. */
function useSpeaking(id: string) {
  const [on, setOn] = useState(() => currentlySpeaking() === id);
  useEffect(() => {
    const h = (e: Event) => setOn((e as CustomEvent<string | null>).detail === id);
    window.addEventListener("flex:speaking", h);
    return () => window.removeEventListener("flex:speaking", h);
  }, [id]);
  return on;
}

/** Long press (phones): opens the message menu, like the Claude / iMessage apps. */
function useLongPress(onLong: () => void) {
  const timer = useRef(0);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const cancel = () => {
    window.clearTimeout(timer.current);
    start.current = null;
  };
  return {
    onTouchStart: (e: React.TouchEvent) => {
      if (e.touches.length !== 1 || (e.currentTarget as HTMLElement).classList.contains("selecting")) return;
      if ((e.target as HTMLElement).closest("a, button, video, input, textarea, .code-block, .media-card")) return;
      fired.current = false;
      start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      timer.current = window.setTimeout(() => {
        fired.current = true;
        haptic();
        onLong();
      }, 430);
    },
    onTouchMove: (e: React.TouchEvent) => {
      const s0 = start.current;
      if (s0 && Math.hypot(e.touches[0].clientX - s0.x, e.touches[0].clientY - s0.y) > 8) cancel();
    },
    onTouchEnd: (e: React.TouchEvent) => {
      cancel();
      if (fired.current) e.preventDefault(); // no click after the menu opened
    },
    onTouchCancel: cancel,
    onContextMenu: (e: React.MouseEvent) => {
      // Phones: our menu instead of the system one. Desktop right-click stays normal.
      if (matchMedia("(pointer: coarse)").matches && !(e.currentTarget as HTMLElement).classList.contains("selecting")) e.preventDefault();
    },
  };
}

type MenuItem = { icon: React.ReactNode; label: string; run: () => void; danger?: boolean };

function MessageMenu({ items, preview, onClose }: { items: MenuItem[]; preview: string; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return createPortal(
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet msg-menu" role="menu" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="msg-menu-preview">{plainForSpeech(preview).slice(0, 220)}</div>
        <div className="sheet-group">
          {items.map((it) => (
            <button
              key={it.label}
              role="menuitem"
              className={`sheet-row${it.danger ? " danger" : ""}`}
              onClick={() => {
                onClose();
                it.run();
              }}
            >
              <span className="msg-menu-icon">{it.icon}</span>
              <span className="sheet-text">
                <span className="sheet-title">{it.label}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>,
    document.body
  );
}

/** "Select text": makes this one message selectable (phones hide selection by default for the long-press menu). */
function selectAllIn(el: HTMLElement | null) {
  if (!el) return;
  el.classList.add("selecting");
  const target = el.querySelector(".md, .bubble") ?? el;
  requestAnimationFrame(() => {
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(target);
    sel?.removeAllRanges();
    sel?.addRange(range);
  });
  const off = () => {
    if (!window.getSelection()?.toString()) {
      el.classList.remove("selecting");
      document.removeEventListener("selectionchange", off);
    }
  };
  setTimeout(() => document.addEventListener("selectionchange", off), 400);
}

/** Opens model-written HTML/SVG in an isolated sandbox (no access to Flex, cookies or storage). */
function openPreview(code: string) {
  window.dispatchEvent(new CustomEvent("flex:preview", { detail: code }));
}

/** Handles the copy / preview buttons injected into rendered code blocks. */
/** Builds the Word/PDF/Excel/PowerPoint file on the server from the card's Markdown and downloads it. */
async function downloadFile(btn: HTMLElement) {
  const card = btn.closest(".file-card") as HTMLElement | null;
  if (!card?.dataset.file || btn.dataset.busy) return;
  const label = btn.querySelector("span");
  const prev = label?.textContent;
  btn.dataset.busy = "1";
  if (label) label.textContent = "…";
  try {
    const parsed = JSON.parse(decodeURIComponent(card.dataset.file)) as { type: string; name: string; content: string };
    const { name, content } = parsed;
    const type = btn.dataset.as || parsed.type;
    const r = await fetch("/api/files/render", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.token ?? ""}` },
      body: JSON.stringify({ type, name, content }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
    await deliverFile(await r.blob(), `${name}.${type}`);
    if (label) label.textContent = "✓";
  } catch (err) {
    if (label) label.textContent = tNow("error");
    window.dispatchEvent(new CustomEvent("flex:toast", { detail: (err as Error).message }));
  } finally {
    delete btn.dataset.busy;
    setTimeout(() => label && prev && (label.textContent = prev), 2000);
  }
}

function onMarkdownClick(e: MouseEvent<HTMLDivElement>) {
  const cv = (e.target as HTMLElement).closest("[data-canvas]") as HTMLElement | null;
  if (cv) {
    const card = cv.closest(".file-card") as HTMLElement | null;
    const msg = cv.closest("[data-mid]") as HTMLElement | null;
    if (card?.dataset.file) {
      const f = JSON.parse(decodeURIComponent(card.dataset.file)) as { type: "docx" | "pdf"; name: string; content: string };
      const idx = msg ? Array.from(msg.querySelectorAll(".file-card")).indexOf(card) : 0;
      openCanvas({ key: `${msg?.dataset.mid ?? "doc"}-${idx}`, title: f.name, type: f.type, content: f.content });
    }
    return;
  }
  const dl = (e.target as HTMLElement).closest("[data-download]") as HTMLElement | null;
  if (dl) {
    downloadFile(dl);
    return;
  }
  const ex = (e.target as HTMLElement).closest("[data-expand]") as HTMLElement | null;
  if (ex) {
    const block = ex.closest(".code-block");
    const open = !!block?.classList.toggle("open");
    const label = ex.querySelector("span");
    if (label) label.textContent = tNow(open ? "codeCollapse" : "codeShowAll");
    // folding back: keep the block's head on screen instead of leaving the reader far below it
    if (!open) block?.scrollIntoView({ block: "nearest" });
    return;
  }
  const pv = (e.target as HTMLElement).closest("[data-preview]") as HTMLElement | null;
  if (pv) {
    openPreview(pv.closest(".code-block")?.querySelector("code")?.textContent ?? "");
    return;
  }
  const btn = (e.target as HTMLElement).closest("[data-copy]") as HTMLElement | null;
  if (!btn) return;
  const code = btn.closest(".code-block")?.querySelector("code")?.textContent ?? "";
  copyText(code).then((ok) => {
    if (!ok) return;
    const label = btn.querySelector("span");
    if (label) {
      const prev = label.textContent;
      label.textContent = `${tNow("copied")} ✓`;
      btn.classList.add("copied");
      setTimeout(() => btn.classList.remove("copied"), 1500);
      setTimeout(() => (label.textContent = prev), 1500);
    }
  });
}


const MdBlock = memo(function MdBlock({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  const ref = useRef<HTMLDivElement>(null);
  // Math (KaTeX) and diagrams (Mermaid) load lazily; wait until streaming pauses before drawing.
  // Speed (owner 'daimi sürət'): drawing ran 250 ms after mount — in the middle of the screen change when a chat opened
  // (mermaid ≈ 150–200 ms long tasks at 4× CPU). Now: after the transition, in an idle slot, and diagrams only once they
  // are near the screen.
  useEffect(() => {
    if (!/class="(math|mermaid-block)/.test(html)) return;
    const el = ref.current;
    if (!el) return;
    let gone = false;
    let io: IntersectionObserver | null = null;
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    const draw = () => {
      if (gone) return;
      if (ric) ric(() => !gone && void enhanceRendered(el), { timeout: 1200 });
      else void enhanceRendered(el);
    };
    const tm = setTimeout(() => {
      if (gone) return;
      if (!/mermaid-block/.test(html) || typeof IntersectionObserver === "undefined") return draw();
      io = new IntersectionObserver(
        (es) => {
          if (es.some((e) => e.isIntersecting)) {
            io?.disconnect();
            draw();
          }
        },
        { rootMargin: "400px 0px" }
      );
      io.observe(el);
    }, 450);
    return () => {
      gone = true;
      clearTimeout(tm);
      io?.disconnect();
    };
  }, [html]);
  return <div ref={ref} className="md-b" dangerouslySetInnerHTML={{ __html: html }} />;
});

const Markdown = memo(function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => splitBlocks(text), [text]);
  return (
    <div className="md" onClick={onMarkdownClick}>
      {blocks.map((b, i) => (
        <MdBlock key={i} text={b} />
      ))}
    </div>
  );
});


/** Live progress while an image / video is being made (owner 2026-12-22 'donub qalmasın, iş getdiyi görünsün'):
 *  drifting colour light, a stage line that changes every few seconds, elapsed time and a bar that eases toward
 *  ~95 % over the usual duration (it never claims to be done before the result arrives). */
function MediaProgress({ kind, since, aspect, onStop, quick }: { kind: "image" | "video" | "audio"; since?: string; aspect?: unknown; onStop?: () => void; quick?: boolean }) {
  const { t } = useApp();
  const start = useRef(since ? Date.parse(since) || Date.now() : Date.now());
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, []);
  const sec = Math.max(0, Math.floor((now - start.current) / 1000));
  const expected = quick ? 25 : kind === "video" ? 120 : kind === "audio" ? 80 : 35; // Muse Video 2 ≈ 1–3 min, Muse Image 2 ≈ 30–45 s, song (lyrics + MiniMax) ≈ 1–1.5 min
  const pct = Math.min(95, Math.round(95 * (1 - Math.exp(-sec / (expected * 0.55)))));
  const stages = kind === "video" ? ["mpV1", "mpV2", "mpV3", "mpV4", "mpV5", "mpV6"] : kind === "audio" ? ["mpM1", "mpM2", "mpM3", "mpM4", "mpM5"] : ["mpI1", "mpI2", "mpI3", "mpI4"];
  const step = kind === "video" ? 12 : kind === "audio" ? 14 : 3.5;
  const stage = stages[Math.min(stages.length - 1, Math.floor(sec / step))];
  const clock = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
  return (
    <div className={`media-pending mp${kind === "audio" ? " mp-audio" : ""}`} style={kind === "audio" ? undefined : mediaBox(aspect, kind === "image" ? "1:1" : "16:9")} role="status" aria-live="polite">
      <div className="mp-glow" aria-hidden="true" />
      <div className="mp-center">
        <FlexMark size={26} className="mp-mark" />
        <div key={stage} className="mp-stage">{t(stage as never)}…</div>
        <div className="mp-sub">{kind === "video" ? t("videoPending") : kind === "audio" ? t("musicPending") : t("imagePending")}</div>
      </div>
      <div className="mp-foot">
        <div className="mp-bar"><span style={{ width: `${pct}%` }} /></div>
        <span className="mp-time">{clock}</span>
      </div>
      {/* started by mistake? (owner 2026-12-22 'səhvən gedibsə dayandırmaq olsun') */}
      {onStop && (
        <button type="button" className="mp-stop" onClick={onStop}>
          {t("mpStop")}
        </button>
      )}
    </div>
  );
}

interface Props {
  m: Message;
  isLast: boolean;
  streaming: boolean;
  onRetry?: (model?: string) => void;
  /** Edit & resend a user message (only offered for saved chat messages). */
  onEdit?: (m: Message, text: string) => void;
  onFeedback?: (m: Message, value: 1 | -1 | 0) => void;
}

function UserMessage({ m, onEdit }: { m: Message; onEdit?: Props["onEdit"] }) {
  const { t } = useApp();
  const ref = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.content);
  const [copied, setCopied] = useState(false);
  const fileName = m.localFile || (typeof m.meta?.fileName === "string" ? m.meta.fileName : "");
  const thumb = fileName ? "" : m.localAttachment || m.meta?.attachmentUrl;
  const save = () => {
    const text = draft.trim();
    if (!text) return;
    setEditing(false);
    if (text !== m.content) onEdit?.(m, text);
  };
  return (
    <div className="msg msg-user" ref={ref} data-mid={m.id}>
      {menu && (
        <MessageMenu
          preview={m.content}
          onClose={() => setMenu(false)}
          items={[
            { icon: <IconCopy size={18} />, label: t("copy"), run: () => void copyText(m.content) },
            { icon: <IconBookmark size={18} />, label: t("saveSnippet"), run: () => void saveSnippet(m.content, m.id) },
            ...(onEdit ? [{ icon: <IconPencil size={18} />, label: t("edit"), run: () => (setDraft(m.content), setEditing(true)) }] : []),
            { icon: <IconTextSelect size={18} />, label: t("selectText"), run: () => selectAllIn(ref.current) },
          ]}
        />
      )}
      {thumb && <img className="thumb" src={thumb} alt="" />}
      {thumb && m.role === "user" && !m.meta?.mode && <ImageActions />}
      {thumb && m.role === "user" && !m.meta?.mode && m.meta?.attachmentUrl && <ImageTools source={String(m.meta.attachmentUrl)} />}
      {fileName && <FileChip name={fileName} mime={m.meta?.fileMime as string | undefined} href={m.meta?.attachmentUrl} />}
      {fileName && m.meta?.attachmentUrl && (
        <DocActions
          fileName={fileName}
          fileMime={m.meta?.fileMime as string | undefined}
          originalUrl={m.meta?.originalUrl as string | undefined}
          originalMime={m.meta?.originalMime as string | undefined}
        />
      )}
      {m.meta?.mode && (
        <span className="mode-tag">
          {m.meta.mode === "image" ? <IconImage size={13} /> : m.meta.mode === "music" ? <IconMusic size={13} /> : <IconVideo size={13} />}
          {m.meta.mode === "image" ? t("createImage") : m.meta.mode === "music" ? t("createMusic") : t("createVideo")}
        </span>
      )}
      {editing ? (
        <div className="edit-box">
          <textarea
            className="input"
            autoFocus
            value={draft}
            rows={Math.min(10, Math.max(2, draft.split("\n").length))}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setEditing(false);
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && matchMedia("(hover: hover)").matches) {
                e.preventDefault();
                save();
              }
            }}
          />
          <div className="edit-actions">
            <button className="btn btn-secondary" onClick={() => (setEditing(false), setDraft(m.content))}>
              {t("cancel")}
            </button>
            <button className="btn btn-primary" onClick={save} disabled={!draft.trim()}>
              {t("sendEdit")}
            </button>
          </div>
        </div>
      ) : (
        <>
          {m.content && <div className="bubble">{m.content}</div>}
          {m.content && (
            <div className="msg-actions user">
              <button
                className="icon-btn sm"
                aria-label={t("copy")}
                title={copied ? t("copied") : t("copy")}
                onClick={async () => {
                  if (await copyText(m.content)) {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }
                }}
              >
                {copied ? <IconCheck size={15} /> : <IconCopy size={15} />}
              </button>
              {onEdit && (
                <button className="icon-btn sm" aria-label={t("edit")} title={t("edit")} onClick={() => (setDraft(m.content), setEditing(true))}>
                  <IconPencil size={15} />
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Final on-screen size of a picture/video card from its aspect ("16:9"), so it lands at full size at once —
 *  the progress box, the poster and the loaded media all take the same box (owner 2026-12-22 'birbaşa böyük düşsün'). */
function mediaBox(aspect: unknown, fallback: string): React.CSSProperties {
  const m = /^(\d+(?:\.\d+)?)[:/](\d+(?:\.\d+)?)$/.exec(String(aspect ?? fallback)) ?? /^(\d+):(\d+)$/.exec(fallback)!;
  const w = Number(m[1]);
  const h = Number(m[2]);
  return { aspectRatio: `${w} / ${h}`, width: `min(100%, ${Math.round((520 * w) / h)}px)` };
}

/** Save an image/video: phones get the share sheet first (→ "Save to Photos"), else the in-app viewer; computers download. */
async function saveMediaFile(url: string, name: string) {
  try {
    const blob = await (await fetch(url)).blob();
    const coarse = matchMedia("(pointer: coarse)").matches;
    if (coarse && (await shareFile(blob, name))) return;
    await deliverFile(blob, name);
  } catch {
    /* network error: nothing to save */
  }
}

/** Auto-detected paid video / song: one tap to confirm (owner 2026-12-25 — no surprise credit spends). */
function ConfirmMedia({ id, mode }: { id: string; mode: "video" | "music" | "game" }) {
  const { t, config } = useApp();
  const cost = mode === "music" ? config?.pricing?.musicCreditCost : mode === "game" ? config?.pricing?.gameCreditCost : config?.pricing?.videoCreditCost;
  const fire = (go: boolean) => window.dispatchEvent(new CustomEvent("flex:confirm-media", { detail: { id, go } }));
  return (
    <div className="confirm-media">
      <div className="cm-title">
        {mode === "music" ? <IconMusic size={18} /> : mode === "game" ? <IconGamepad size={18} /> : <IconVideo size={18} />}{" "}
        {mode === "music" ? t("confirmMusic") : mode === "game" ? t("confirmGame") : t("confirmVideo")}
      </div>
      <div className="cm-btns">
        <button type="button" className="btn btn-primary" onClick={() => fire(true)}>
          {t("confirmMake")}
          {cost ? ` · ${t("imageCost", { n: cost })}` : ""}
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => fire(false)}>
          {mode === "music" ? t("confirmJustLyrics") : t("confirmJustChat")}
        </button>
      </div>
    </div>
  );
}

/** "Yenidən yarat": the same prompt and mode again (a new take). */
/** fal-style image tools under a picture (owner 2026-12-23): remove background · HD · expand · try on clothes.
 *  Chat runs them via flex:image-tool (POST /api/image-tool, credits + Creem moderation like any image). */
const TOOL_COST = { bg: 1, upscale: 2, expand: 2, tryon: 6 } as const;
function ImageTools({ source }: { source: string }) {
  const { t, user, toast } = useApp();
  const [expand, setExpand] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const expandSwipe = useSwipeDown(() => setExpand(false), { grip: true });
  if (!user || (user.plan === "free" && !user.isAdmin) || !/\/api\/media\/[0-9a-f-]{36}/i.test(source)) return null;
  const run = (tool: keyof typeof TOOL_COST, label: string, extra?: Record<string, unknown>) =>
    window.dispatchEvent(new CustomEvent("flex:image-tool", { detail: { tool, source, label, ...extra } }));
  const chip = (tool: keyof typeof TOOL_COST, label: string, onClick: () => void) => (
    <button type="button" className="chip vx-btn" onClick={onClick}>
      {label} <span className="faint">· {t("itCost", { n: TOOL_COST[tool] })}</span>
    </button>
  );
  return (
    <div className="img-tools">
      {chip("bg", t("itBg"), () => run("bg", t("itBg")))}
      {chip("upscale", t("itUpscale"), () => run("upscale", t("itUpscale")))}
      {chip("expand", t("itExpand"), () => setExpand((v) => !v))}
      {chip("tryon", t("itTryon"), () => {
        toast(t("itTryonPick"));
        fileRef.current?.click();
      })}
      {expand && (
        <div className="img-tools-row sd-panel" ref={expandSwipe}>
          <span className="sd-grip" aria-hidden="true" />
          <span className="faint">{t("itExpandAsk")}</span>
          {(["16:9", "9:16", "1:1", "4:5"] as const).map((r) => (
            <button
              key={r}
              type="button"
              className="chip sm"
              onClick={() => {
                setExpand(false);
                run("expand", `${t("itExpand")} · ${r}`, { target: r });
              }}
            >
              {r}
            </button>
          ))}
        </div>
      )}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          try {
            const data = await toJpeg(f);
            run("tryon", t("itTryon"), { garment: { data, mimeType: "image/jpeg" } });
          } catch {
            toast(t("srv217"));
          }
        }}
      />
    </div>
  );
}

function RemakeChip({ messageId }: { messageId: string }) {
  const { t } = useApp();
  return (
    <button type="button" className="chip vx-btn" onClick={() => window.dispatchEvent(new CustomEvent("flex:remake", { detail: messageId }))}>
      <IconRefresh size={14} /> {t("remakeMedia")}
    </button>
  );
}

/** "Uzat": continue a finished video by +5 / +10 s (≤ 30 s in total); Chat runs it via the flex:extend event. */
function ExtendVideo({ messageId, length }: { messageId: string; length: number }) {
  const { t, user } = useApp();
  const [open, setOpen] = useState(false);
  const extendSwipe = useSwipeDown(() => setOpen(false), { grip: true });
  const [wish, setWish] = useState("");
  const left = 30 - length;
  // ONE calm move (owner 2026-12-22 'video uzadanda ekran yer dəyişir, qarışıqlıq düşür'): if the keyboard is up,
  // close it first and wait until iPhone has finished shrinking it — only then add the new card and glide to it.
  // Before, the keyboard drop, the panel closing and the glide to the new card all happened at once.
  const go = (duration: "5s" | "10s") => {
    const ae = document.activeElement as HTMLElement | null;
    const kb = !!ae && /^(INPUT|TEXTAREA)$/.test(ae.tagName);
    if (kb) ae!.blur();
    const prompt = wish.trim();
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent("flex:extend", { detail: { messageId, duration, prompt } }));
      setOpen(false);
      setWish("");
    }, kb ? 380 : 0);
  };
  if (!user || (user.plan === "free" && !user.isAdmin)) return null;
  return (
    <div className={`vx${open ? " open" : ""}`} ref={(el) => { if (el && open && !el.dataset.seen) { el.dataset.seen = "1"; window.setTimeout(() => el.scrollIntoView({ block: "center", behavior: "smooth" }), 60); } else if (el && !open) delete el.dataset.seen; }}>
      {!open ? (
        <button type="button" className="chip vx-btn" onClick={() => setOpen(true)}>
          <IconPlus size={14} /> {t("extendVideo")} · {Math.round(length)}s
        </button>
      ) : (
        <div className="vx-panel sd-panel" ref={extendSwipe}>
          <span className="sd-grip" aria-hidden="true" />
          <input value={wish} onChange={(e) => setWish(e.target.value)} placeholder={t("extendHint")} maxLength={1500} enterKeyHint="done"
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && (e.preventDefault(), (e.target as HTMLInputElement).blur())} />
          <div className="vx-row">
            <button type="button" className="chip" onClick={() => go("5s")}>
              +5s
            </button>
            {left >= 10 && (
              <button type="button" className="chip" onClick={() => go("10s")}>
                +10s
              </button>
            )}
            <button type="button" className="chip ghost" onClick={() => setOpen(false)}>
              {t("cancel")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---- NARRATOR (owner 2026-12-24 'diktor səsi — problemsiz, universal') ----------------------------------------------
// The 8 Flex voices (same ids/names as lib-voice VOICES — kept here so the chat chunk doesn't load the voice-mode code).
const lsGet = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const lsSet = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

function VoiceOver({ messageId }: { messageId: string }) {
  const { t, user, lang, toast } = useApp();
  const [open, setOpen] = useState(false);
  const voSwipe = useSwipeDown(() => setOpen(false), { grip: true });
  const [text, setText] = useState("");
  const [voice, setVoice] = useState(() => lsGet("flex.voVoice", "Zephyr"));
  const [subs, setSubs] = useState(() => lsGet("flex.voSubs", "1") === "1");
  const [keep, setKeep] = useState(() => lsGet("flex.voKeep", "1") === "1");
  const [writing, setWriting] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // opened from the Create screen ('Diktor səsi' → pick a video)
  useEffect(() => {
    try {
      if (sessionStorage.getItem("flex.openTool") === `voice:${messageId}`) {
        sessionStorage.removeItem("flex.openTool");
        setOpen(true);
        window.setTimeout(() => box.current?.scrollIntoView({ block: "center", behavior: "smooth" }), 450);
      }
    } catch { /* ignore */ }
  }, [messageId]);
  // the panel opens under the video — bring it fully into view (it was hidden under the message box at the bottom)
  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => box.current?.scrollIntoView({ block: "center", behavior: "smooth" }), 60);
    return () => clearTimeout(id);
  }, [open]);
  if (!user || (user.plan === "free" && !user.isAdmin)) return null;
  const write = async () => {
    setWriting(true);
    try {
      const r = await api<{ text: string }>("/video/voiceover/script", { body: { messageId, lang: voLang(text, lang), style: text.trim() && text.trim().length < 80 ? text.trim() : "" } });
      setText(r.text);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setWriting(false);
    }
  };
  const go = () => {
    const words = text.trim();
    if (!words) return toast(t("voNeedText"));
    lsSet("flex.voVoice", voice);
    lsSet("flex.voSubs", subs ? "1" : "0");
    lsSet("flex.voKeep", keep ? "1" : "0");
    const ae = document.activeElement as HTMLElement | null;
    const kb = !!ae && /^(INPUT|TEXTAREA)$/.test(ae.tagName);
    if (kb) ae!.blur();
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent("flex:voiceover", { detail: { messageId, text: words, voice, lang: voLang(words, lang), subtitles: subs, keepAudio: keep } }));
      setOpen(false);
      setText("");
    }, kb ? 380 : 0);
  };
  return (
    <div className={`vx vo${open ? " open" : ""}`} ref={box}>
      {!open ? (
        <button type="button" className="chip vx-btn" onClick={() => setOpen(true)}>
          <IconMic size={14} /> {t("voChip")}
        </button>
      ) : (
        <div className="vx-panel vo-panel sd-panel" ref={voSwipe}>
          <span className="sd-grip" aria-hidden="true" />
          <div className="vo-head">
            <strong>{t("voTitle")}</strong>
            <button type="button" className="chip vo-ai" disabled={writing} onClick={() => void write()}>
              <IconSparkle size={14} /> {writing ? t("voWriting") : t("voWrite")}
            </button>
          </div>
          <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={t("voPlaceholder")} maxLength={1200} rows={3} />
          <div className="vo-voices no-sheet-drag">
            {VO_VOICES.map(([id, name]) => (
              <button key={id} type="button" className={`chip${voice === id ? " on" : ""}`} aria-pressed={voice === id} onClick={() => setVoice(id)}>
                {name}
              </button>
            ))}
          </div>
          <div className="vx-row">
            <button type="button" className={`chip${subs ? " on" : ""}`} aria-pressed={subs} onClick={() => setSubs(!subs)}>
              {subs ? <IconCheck size={13} /> : null} {t("voSubs")}
            </button>
            <button type="button" className={`chip${keep ? " on" : ""}`} aria-pressed={keep} onClick={() => setKeep(!keep)}>
              {keep ? <IconCheck size={13} /> : null} {t("voKeep")}
            </button>
          </div>
          <div className="vx-row">
            <button type="button" className="btn-primary vo-go" disabled={!text.trim()} onClick={go}>
              {t("voGo")} · {t("itCost", { n: VO_CREDITS })}
            </button>
            <button type="button" className="chip ghost" onClick={() => setOpen(false)}>
              {t("cancel")}
            </button>
          </div>
          <span className="faint vo-note">{t("voNote")}</span>
        </div>
      )}
    </div>
  );
}

function MessageViewImpl({ m, isLast, streaming, onRetry, onEdit, onFeedback }: Props) {
  const { t, lang, user } = useApp();
  const [copied, setCopied] = useState(false);
  const speaking = useSpeaking(m.id);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  const [pickModel, setPickModel] = useState(false);
  const [vidLen, setVidLen] = useState(0);
  // older messages have no saved aspect: learn it once from the file (newer ones never resize)
  const [vidAr, setVidAr] = useState<string | null>(null);
  const [imgAr, setImgAr] = useState<string | null>(null);
  // Earlier answers kept on "regenerate": ‹ 1/2 › switches between them (null = latest).
  const versions = (Array.isArray(m.meta?.versions) ? m.meta.versions : []) as Array<{ content: string; meta?: { sources?: { url: string; title: string }[] } }>;
  const [ver, setVer] = useState<number | null>(null);
  useEffect(() => setVer(null), [versions.length, m.id]);

  if (m.role === "user") return <UserMessage m={m} onEdit={onEdit} />;
  const total = versions.length + 1;
  const idx = ver ?? total - 1;
  const old = idx < total - 1 ? versions[idx] : null;
  const shownContent = old ? old.content : m.content;
  const shownSources = old ? old.meta?.sources ?? [] : m.meta?.sources ?? [];
  const feedback = m.meta?.feedback as number | undefined;

  const waiting = m.pending && !m.content && m.kind === "text";

  return (
    <div className={`msg msg-assistant${isLast ? " last" : ""}${isLast && streaming ? " live" : ""}`} data-mid={m.id}>
      <FlexMark size={22} className={`mark${streaming && isLast ? " pulse" : ""}`} />
      {menu && (
        <MessageMenu
          preview={shownContent}
          onClose={() => setMenu(false)}
          items={[
            { icon: <IconCopy size={18} />, label: t("copy"), run: () => void copyText(shownContent) },
            ...(shownContent ? [{ icon: <IconBookmark size={18} />, label: t("saveSnippet"), run: () => void saveSnippet(shownContent, m.id) }] : []),
            ...(canSpeak()
              ? [{ icon: speaking ? <IconStop size={18} /> : <IconSpeaker size={18} />, label: speaking ? t("stopReading") : t("readAloud"), run: () => speak(m.id, shownContent, lang) }]
              : []),
            ...("share" in navigator
              ? [{ icon: <IconShare size={18} />, label: t("share"), run: () => void navigator.share({ text: shownContent }).catch(() => {}) }]
              : []),
            ...(isLast && onRetry
              ? [
                  { icon: <IconRefresh size={18} />, label: t("retry"), run: () => onRetry() },
                  { icon: <IconSwap size={18} />, label: t("retryOtherModel"), run: () => setPickModel(true) },
                ]
              : []),
            { icon: <IconTextSelect size={18} />, label: t("selectText"), run: () => selectAllIn(bodyRef.current) },
          ]}
        />
      )}
      <div className="msg-body" ref={bodyRef}>
        {Array.isArray(m.meta?.tools) && m.meta.tools.length > 0 && (
          <div className="tool-trail">
            {[...new Set(m.meta.tools as string[])].map((label, i, arr) => (
              <span key={label} className="tool-step">
                {m.pending && i === arr.length - 1 ? <span className="spinner xs" /> : <IconCheck size={13} />}
                {label}
              </span>
            ))}
          </div>
        )}
        {typeof m.meta?.thoughts === "string" && m.meta.thoughts.trim() && (
          <ThoughtBlock text={m.meta.thoughts} ms={m.meta.thinkMs as number | undefined} live={!!m.pending && !m.content} />
        )}
        {waiting && !(Array.isArray(m.meta?.tools) && m.meta.tools.length) && !(typeof m.meta?.thoughts === "string" && m.meta.thoughts) && (
          <div className="thinking">
            <FlexMark size={18} className="think-mark" />
            <span className="shimmer">{t("thinking")}…</span>
          </div>
        )}

        {m.kind === "image" &&
          (m.pending ? (
            <MediaProgress kind="image" since={m.created_at} aspect={m.meta?.aspectRatio} onStop={() => window.dispatchEvent(new CustomEvent("flex:media-stop", { detail: { id: m.id } }))} />
          ) : (
            m.media_url && (
              <div className="media-card fixed" style={mediaBox(m.meta?.aspectRatio ?? imgAr, "1:1")}>
                <img src={m.media_url} alt={m.content || ""} loading="lazy" decoding="async" onLoad={(e) => !m.meta?.aspectRatio && setImgAr(`${e.currentTarget.naturalWidth}:${e.currentTarget.naturalHeight}`)} />
                <button type="button" className="icon-btn dl" aria-label={t("download")} onClick={() => void saveMediaFile(m.media_url!, "flex-image.png")}>
                  <IconDownload size={17} />
                </button>
                <FeatureToggle messageId={m.id} />
              </div>
            )
          ))}
        {m.kind === "image" && !m.pending && m.media_url && !m.id.startsWith("local-") && <RemakeChip messageId={m.id} />}
        {m.kind === "image" && !m.pending && m.media_url && !m.id.startsWith("local-") && <ImageTools source={m.media_url} />}

        {m.kind === "text" && !m.pending && typeof m.meta?.confirmMedia === "string" && <ConfirmMedia id={m.id} mode={m.meta.confirmMedia as "video" | "music" | "game"} />}

        {m.kind === "audio" &&
          (m.pending ? (
            <MediaProgress kind="audio" since={m.created_at} onStop={() => window.dispatchEvent(new CustomEvent("flex:media-stop", { detail: { id: m.id } }))} />
          ) : (
            m.media_url && <MusicCard m={m} onDownload={() => void saveMediaFile(m.media_url!, `${String(m.meta?.title || "flex-song").replace(/[\\/:*?"<>|]+/g, "").slice(0, 60) || "flex-song"}.mp3`)} />
          ))}

        {m.kind === "video" &&
          (m.pending ? (
            <MediaProgress kind="video" quick={!!m.meta?.voiceover} since={m.created_at} aspect={m.meta?.aspectRatio} onStop={m.meta?.voiceover ? undefined : () => window.dispatchEvent(new CustomEvent("flex:media-stop", { detail: { id: m.id } }))} />
          ) : (
            m.media_url && (
              <>
                <div className="media-card fixed" style={mediaBox(m.meta?.aspectRatio ?? vidAr, "16:9")}>
                  <InlineVideo
                    src={m.media_url}
                    poster={m.media_url.startsWith("/api/media/") ? `${m.media_url}/poster?v=2` : undefined}
                    controls
                    onMeta={(v) => {
                      setVidLen(v.duration || 0);
                      if (!m.meta?.aspectRatio && v.videoWidth) setVidAr(`${v.videoWidth}:${v.videoHeight}`);
                    }}
                  />
                </div>
                {/* iPhone's own player buttons (sound, full screen) sit in the video's top corners — our buttons live
                    in their own row under the card so nothing overlaps (owner 2026-12-25 'düymələr üst-üstədir'). */}
                <div className="media-under">
                  <button type="button" className="chip dl-chip" onClick={() => void saveMediaFile(m.media_url!, "flex-video.mp4")}>
                    <IconDownload size={15} /> {t("download")}
                  </button>
                  <FeatureToggle messageId={m.id} />
                </div>
                {m.meta?.narrationFailed ? (
                  <p className="narr-failed">
                    {t("narrFailed")}
                    {user?.isAdmin && m.meta?.narrationError ? <span className="error-detail"> [{String(m.meta.narrationError)}]</span> : null}
                  </p>
                ) : null}
                {!m.id.startsWith("local-") && (
                  <div className="media-actions">
                    {vidLen > 0 && vidLen < 25.5 && <ExtendVideo messageId={m.id} length={vidLen} />}
                    <VoiceOver messageId={m.id} />
                    <RemakeChip messageId={m.id} />
                    <ShareFeedChip messageId={m.id} />
                  </div>
                )}
              </>
            )
          ))}

        {shownContent && <Markdown text={shownContent} />}

        {m.error && (
          <div className="error-card" style={{ marginTop: m.content ? 12 : 0 }}>
            <span className="error-ico"><IconAlert size={17} /></span>
            {(() => {
              // admins get the provider's raw reason in [brackets] — show it small under the human message
              const i = m.error.indexOf(" [");
              return i > 0 && m.error.endsWith("]") ? (
                <span className="error-txt">
                  {m.error.slice(0, i)}
                  <small className="error-detail">{m.error.slice(i + 2, -1)}</small>
                </span>
              ) : (
                <span className="error-txt">{m.error}</span>
              );
            })()}
          </div>
        )}

        {Array.isArray(m.meta?.proposals) &&
          (m.meta.proposals as Proposal[]).map((p) => (
            <ProposalCard key={`${p.repo}#${p.number}`} p={p} messageId={m.id.startsWith("local-") ? null : m.id} />
          ))}
        {!!shownSources.length && (
          <div className="sources">
            {shownSources.map((s) => (
              <a key={s.url} className="source" href={s.url} target="_blank" rel="noopener noreferrer" title={s.url}>
                <IconGlobe size={13} />
                <span>{s.title}</span>
              </a>
            ))}
          </div>
        )}

        {!m.pending && m.kind === "text" && (m.content || m.error) && (
          <div className="msg-actions">
            {total > 1 && (
              <span className="versions">
                <button className="icon-btn sm" aria-label="‹" disabled={idx === 0} onClick={() => setVer(idx - 1)}>
                  ‹
                </button>
                <span className="versions-n">
                  {idx + 1}/{total}
                </span>
                <button className="icon-btn sm" aria-label="›" disabled={idx === total - 1} onClick={() => setVer(idx + 1 === total - 1 ? null : idx + 1)}>
                  ›
                </button>
              </span>
            )}
            {m.content && (
              <button
                className="icon-btn sm"
                aria-label={t("copy")}
                title={copied ? t("copied") : t("copy")}
                onClick={async () => {
                  if (await copyText(m.content)) {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }
                }}
              >
                {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
              </button>
            )}
            {m.content && (
              <button className="icon-btn sm" aria-label={t("saveSnippet")} title={t("saveSnippet")} onClick={() => void saveSnippet(shownContent, m.id)}>
                <IconBookmark size={16} />
              </button>
            )}
            {m.content && canSpeak() && (
              <button
                className={`icon-btn sm${speaking ? " on" : ""}`}
                aria-label={speaking ? t("stopReading") : t("readAloud")}
                title={speaking ? t("stopReading") : t("readAloud")}
                onClick={() => speak(m.id, shownContent, lang)}
              >
                {speaking ? <IconStop size={16} /> : <IconSpeaker size={16} />}
              </button>
            )}
            {onFeedback && m.content && (
              <>
                <button
                  className={`icon-btn sm${feedback === 1 ? " on" : ""}`}
                  aria-label={t("good")}
                  title={t("good")}
                  onClick={() => onFeedback(m, feedback === 1 ? 0 : 1)}
                >
                  <IconThumbUp size={16} />
                </button>
                <button
                  className={`icon-btn sm${feedback === -1 ? " on" : ""}`}
                  aria-label={t("bad")}
                  title={t("bad")}
                  onClick={() => onFeedback(m, feedback === -1 ? 0 : -1)}
                >
                  <IconThumbDown size={16} />
                </button>
              </>
            )}
            {isLast && onRetry && (
              <>
                <button className="icon-btn sm" aria-label={t("retry")} title={t("retry")} onClick={() => onRetry()}>
                  <IconRefresh size={16} />
                </button>
                <button className="icon-btn sm" aria-label={t("retryOtherModel")} title={t("retryOtherModel")} onClick={() => setPickModel(true)}>
                  <IconSwap size={16} />
                </button>
              </>
            )}
            {pickModel && onRetry && (
              <RetryModelSheet current={(m.meta?.model as string) || ""} onPick={(k) => onRetry(k)} onClose={() => setPickModel(false)} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Only the message itself and its position/streaming state matter; callbacks are stable in Chat. */
export const MessageView = memo(
  MessageViewImpl,
  (a, b) =>
    a.m === b.m &&
    a.isLast === b.isLast &&
    (a.isLast ? a.streaming === b.streaming : true) &&
    a.onRetry === b.onRetry &&
    a.onEdit === b.onEdit &&
    a.onFeedback === b.onFeedback
);

/** Claude-style "Thought for 8 s" — collapsed by default; while thinking it shows the latest line live. */
function ThoughtBlock({ text, ms, live }: { text: string; ms?: number; live: boolean }) {
  const { t } = useApp();
  const [open, setOpen] = useState(false);
  const secs = ms ? Math.max(1, Math.round(ms / 1000)) : 0;
  // Gemini summaries start with a bold heading per step ("**Checking the facts**"); show the latest as the live label.
  const heads = [...text.matchAll(/\*\*([^*]{3,80})\*\*/g)].map((x) => x[1].trim());
  const label = live ? heads[heads.length - 1] || t("thinking") : secs ? t("thoughtFor", { s: String(secs) }) : t("thoughtDone");
  return (
    <div className={`thought${open ? " open" : ""}${live ? " live" : ""}`}>
      <button className="thought-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {live ? <FlexMark size={16} className="think-mark" /> : <IconBulb size={15} />}
        <span className={live ? "shimmer" : ""}>{label}{live ? "…" : ""}</span>
        <IconChevronDown size={14} className="thought-chev" />
      </button>
      {open && <div className="thought-body">{text.replace(/\*\*/g, "")}</div>}
    </div>
  );
}

/** "Retry with another model": Flex models + partner models the plan allows (the server checks again). */
function RetryModelSheet({ current, onPick, onClose }: { current: string; onPick: (key: string) => void; onClose: () => void }) {
  const { t, config, lang, user } = useApp();
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  const paid = !!user && (user.isAdmin || user.plan !== "free");
  const list: Array<[string, string, string]> = [
    ["flex-flash", t("modelFlash"), t("modelFlashDesc")],
    ...(paid ? ([["flex-pro", t("modelPro"), t("modelProDesc")]] as Array<[string, string, string]>) : []),
    ...(paid
      ? (config?.partnerModels ?? [])
          .filter((p) => !p.proOnly || user?.isAdmin || user?.plan === "pro" || user?.plan === "max" || user?.plan === "ultra")
          .map((p) => [p.key, p.label, lang === "az" ? p.desc.az : fromEn(p.desc.en, lang)] as [string, string, string])
      : []),
  ];
  return createPortal(
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={t("retryOtherModel")} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="sheet-head">
          <strong>{t("retryOtherModel")}</strong>
        </div>
        <div className="sheet-group">
          {list.map(([key, label, desc]) => (
            <button
              key={key}
              className="sheet-row"
              onClick={() => {
                onClose();
                onPick(key);
              }}
            >
              <span className="sheet-text">
                <span className="sheet-title">{label}</span>
                <span className="sheet-desc">{desc}</span>
              </span>
              {current === key && <IconCheck size={20} className="check" />}
            </button>
          ))}
        </div>
        {!paid && <p className="faint" style={{ fontSize: 13, margin: "10px 4px 0" }}>{t("retryOtherModelPaid")}</p>}
      </div>
    </div>,
    document.body
  );
}
