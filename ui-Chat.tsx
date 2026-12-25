import { takeNarr } from "./lib-voiceover";
import { setMusic, takeMusic } from "./lib-music";
import { detectMediaIntent } from "./lib-intent";
import { getCastSelection } from "./ui-Cast";
import { localizeServer } from "./lib-i18n";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, ApiError, streamChat } from "./lib-api";
import type { Message } from "./lib-api";
import { greetingKey } from "./lib-i18n";
import { ProjectChip } from "./ui-Projects";
import { useApp } from "./state";
import { playSound } from "./lib-sound";
import { Composer } from "./ui-Composer";
import { UsageBanner } from "./ui-ChatTools";
import type { Attachment, ComposerOptions } from "./ui-Composer";
import { MessageView } from "./ui-MessageView";
import { cachedChat, loadChat, rememberChat } from "./lib-chatcache";
import { FlexMark } from "./ui-Logo";
import { IconArrowDown, IconBookmark, IconCode, IconGhost, IconImage, IconPencil, IconQuote, IconSparkle } from "./ui-Icons";
import { saveSnippet, takeJump } from "./lib-saved";
import { copyText, getStyle, haptic, stopSpeaking } from "./lib-ux";
import { ShowcaseGallery } from "./ui-Showcase";

interface Props {
  conversationId: string | null;
  /** Called when the server creates a conversation so the URL can follow without reloading. */
  onCreated: (id: string) => void;
  onVoice: () => void;
  setTitle: (t: string) => void;
  /** New chat started from a project page: the server files it under that project. */
  projectId?: string | null;
  /** New chat opened from "Create image / video" in the menu. */
  startMode?: "image" | "video" | "music" | null;
}

const DEFAULT_OPTS: ComposerOptions = {
  mode: "chat",
  model: "flex-flash",
  effort: "balanced",
  think: false,
  research: false,
  analyze: false,
  code: false,
  aspectRatio: "1:1",
  videoAspect: "16:9",
  duration: "5s",
  videoEngine: "auto",
  videoSound: "music",
};

let tempId = 0;
const localId = () => `local-${++tempId}`;
/** Temporary chats opened in this tab: shown with a banner, never cached on the device or listed. */
const tempChats = new Set<string>();
/** Same messages (ids + content) → keep the current array so nothing re-renders or jumps. */
const sameThread = (a: Message[], b: Message[]) =>
  a.length === b.length && a.every((m, i) => m.id === b[i].id && m.content === b[i].content);

/** fetch failed below HTTP (Safari "Load failed", Chrome "Failed to fetch", Firefox "NetworkError…"). */
function isNetworkError(e: unknown): boolean {
  if (e instanceof ApiError) return false;
  const m = String((e as Error)?.message ?? e);
  return e instanceof TypeError || /load failed|failed to fetch|networkerror|network connection was lost|network error/i.test(m);
}

/** Video jobs that are still running, per conversation — several per chat (survives leaving the chat / reloading). */
type VideoJob = { jobId: string; at: number };
function videoJobs(): Record<string, VideoJob[]> {
  try {
    const raw = JSON.parse(localStorage.getItem("flex.videoJobs") || "{}") as Record<string, VideoJob | VideoJob[]>;
    const all: Record<string, VideoJob[]> = {};
    // forget jobs older than 30 min (the server gives up long before that); old format = one job per chat
    for (const [k, v] of Object.entries(raw)) {
      const list = (Array.isArray(v) ? v : [v]).filter((j) => j && Date.now() - j.at < 30 * 60_000);
      if (list.length) all[k] = list;
    }
    return all;
  } catch {
    return {};
  }
}
function saveVideoJob(conv: string, jobId: string) {
  try {
    const all = videoJobs();
    all[conv] = [...(all[conv] ?? []).filter((j) => j.jobId !== jobId), { jobId, at: Date.now() }];
    localStorage.setItem("flex.videoJobs", JSON.stringify(all));
  } catch {
    /* private mode */
  }
}
function dropVideoJob(conv: string, jobId?: string) {
  try {
    const all = videoJobs();
    const left = jobId ? (all[conv] ?? []).filter((j) => j.jobId !== jobId) : [];
    if (left.length) all[conv] = left;
    else delete all[conv];
    localStorage.setItem("flex.videoJobs", JSON.stringify(all));
  } catch {
    /* ignore */
  }
}

export function Chat({ conversationId, onCreated, onVoice, setTitle, projectId = null, startMode = null }: Props) {
  const { t, lang, instructions, user, setCredits, upsertConversation, conversations, toast, config } = useApp();
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [opts, setOpts] = useState<ComposerOptions>(() => {
    try {
      const effort = localStorage.getItem("flex.effort") as ComposerOptions["effort"] | null;
      return {
        ...DEFAULT_OPTS,
        model: (localStorage.getItem("flex.model") as ComposerOptions["model"]) || "flex-flash",
        effort: effort && ["fast", "balanced", "deep", "max"].includes(effort) ? effort : "balanced",
        videoSound: localStorage.getItem("flex.videoSound") === "ambient" ? "ambient" : "music",
        ...(startMode ? { mode: startMode } : {}),
      };
    } catch {
      return DEFAULT_OPTS;
    }
  });
  const [prefill, setPrefill] = useState<{ text: string; n: number } | null>(null);
  // Temporary chat (ghost button on a new chat): not listed, no memory, deleted after 24 h.
  const [tempMode, setTempMode] = useState(false);
  const isTemp = tempMode || (!!conversationId && tempChats.has(conversationId));
  // The ghost button lives in the top bar (App); it toggles this new chat.
  useEffect(() => {
    const h = () => {
      if (convRef.current || projectId) return;
      haptic();
      setTempMode((v) => !v);
    };
    window.addEventListener("flex:temp-toggle", h);
    return () => window.removeEventListener("flex:temp-toggle", h);
  }, [projectId]);
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("flex:temp", { detail: tempMode }));
  }, [tempMode]);

  const convRef = useRef<string | null>(conversationId);
  const createdHere = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Opening a chat draws only the last few messages in the first frame (owner 2026-12-23 'keçiddə ilişmə'):
  // formulas, diagrams and code in a long thread took ~0.35 s on a phone and froze the screen change. Older
  // messages are added above in small idle-time batches; the view is kept exactly where it is while they arrive.
  const [renderFrom, setRenderFrom] = useState<number>(Infinity);
  const anchor = useRef<{ el: Element; top: number } | null>(null);
  const stickRef = useRef(true);
  const [showDown, setShowDown] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem("flex.model", opts.model);
      localStorage.setItem("flex.effort", opts.effort);
      localStorage.setItem("flex.videoSound", opts.videoSound);
    } catch {
      /* ignore */
    }
  }, [opts.model, opts.effort, opts.videoSound]);

  // Video engine defaults to "auto": the server picks the strongest engine that works right now (owner 2026-12-21).

  // Load a conversation when the route changes (skip the one we just created mid-stream).
  useEffect(() => {
    convRef.current = conversationId;
    stopSpeaking();
    if (conversationId && createdHere.current === conversationId) return;
    if (!conversationId || !tempChats.has(conversationId)) setTempMode(false);
    createdHere.current = null;
    abortRef.current?.abort();
    if (!conversationId) {
      setMessages([]);
      setTitle("");
      return;
    }
    let cancelled = false;
    setRenderFrom(Infinity);
    // Opened before (or prefetched on touch): show it instantly, refresh quietly in the background.
    const hit = cachedChat(conversationId);
    stickRef.current = true;
    anchorRef.current = false;
    anchoredFor.current = null;
    if (hit) {
      setMessages(hit.messages);
      setTitle(hit.title);
      setLoading(false);
    } else {
      setLoading(true);
      setMessages([]);
    }
    loadChat(conversationId)
      .then((r) => {
        if (cancelled) return;
        setMessages((cur) => (hit && sameThread(cur, r.messages) ? cur : r.messages));
        setTitle(r.title);
        // a video still being made for this chat → show its progress card again and keep polling
        for (const job of videoJobs()[conversationId] ?? [])
          api<{ status: string }>(job.jobId.startsWith("m:") ? `/music/${job.jobId.slice(2)}` : `/video/${job.jobId}`)
            .then((st) => {
              if (cancelled || convRef.current !== conversationId) return;
              if (st.status !== "running" && st.status !== "pending" && st.status !== "queued") {
                dropVideoJob(conversationId, job.jobId);
                if (st.status === "done") void loadChat(conversationId).then((x) => !cancelled && setMessages(x.messages));
                return;
              }
              const cardId = localId();
              const song = job.jobId.startsWith("m:");
              setMessages((cur) => [...cur, { id: cardId, role: "assistant", kind: song ? "audio" : "video", content: "", media_url: null, meta: {}, pending: true, created_at: new Date(job.at).toISOString() }]);
              void (song ? pollMusic(job.jobId, conversationId, cardId) : pollVideo(job.jobId, conversationId, cardId)).catch(() => {});
            })
            .catch(() => dropVideoJob(conversationId, job.jobId));
      })
      .catch((e) => !cancelled && !hit && toast((e as Error).message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [conversationId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Document quick actions (summary / key facts / compare / translate) send a ready prompt.
  const sendRef = useRef<(text: string, extra?: Record<string, unknown>) => void>(() => {});
  // Narrator chosen with the prompt (Explore video box) — sent with the next video once, then cleared.
  const narrRef = useRef<Record<string, unknown> | null>(null);
  const takeNarration = () => {
    const n = narrRef.current;
    narrRef.current = null;
    return n ?? takeNarr(lang);
  };
  // Templates / voice-to-document open a new chat that sends a ready message (sessionStorage flex.compose).
  useEffect(() => {
    if (conversationId) return;
    let job: { text?: string; template?: string; mode?: string; opts?: Partial<ComposerOptions> } | null = null;
    try {
      job = JSON.parse(sessionStorage.getItem("flex.compose") || "null");
      sessionStorage.removeItem("flex.compose");
    } catch {
      job = null;
    }
    if (!job) return;
    const j = job;
    // Explore's size / length / sound picks carry over (also when the chat was only opened to write there).
    const o = j.opts ?? {};
    const pick: Partial<ComposerOptions> = {};
    if (typeof o.aspectRatio === "string" && ["1:1", "16:9", "9:16", "4:3", "3:4"].includes(o.aspectRatio)) pick.aspectRatio = o.aspectRatio;
    if (o.videoAspect === "16:9" || o.videoAspect === "9:16") pick.videoAspect = o.videoAspect;
    if (o.duration === "5s" || o.duration === "10s") pick.duration = o.duration;
    if (o.videoSound === "music" || o.videoSound === "ambient") pick.videoSound = o.videoSound;
    // narrator picked in Explore's video box → goes with the next video of this chat
    if (typeof o.narration === "string") {
      try {
        narrRef.current = JSON.parse(o.narration);
      } catch {
        narrRef.current = null;
      }
    }
    if (Object.keys(pick).length) setOpts((cur) => ({ ...cur, ...pick }));
    if (!j.text) return;
    // Explore → "Kod" mode asks for code (paid plans; the server routes code to the auto-coder).
    const extra = j.template ? { template: j.template } : j.mode === "code" && user && user.plan !== "free" ? { code: true } : {};
    setTimeout(() => sendRef.current(j.text!, extra), 80); // no cleanup: StrictMode re-runs effects
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const on = (e: Event) => sendRef.current(String((e as CustomEvent<string>).detail ?? ""));
    window.addEventListener("flex:send", on);
    return () => window.removeEventListener("flex:send", on);
  }, []);

  // Opened from Saved → scroll to that message and flash it.
  const jumpRef = useRef<string | null>(null);
  useEffect(() => {
    jumpRef.current = conversationId ? takeJump() : null;
  }, [conversationId]);
  useEffect(() => {
    const id = jumpRef.current;
    if (!id || !messages.length) return;
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-mid="${id}"]`);
    if (!el) {
      // an older message that is not drawn yet (chats open with the last few) → draw from it, then jump
      const idx = messages.findIndex((m) => m.id === id);
      if (idx >= 0) setRenderFrom(0); // draw everything at once (no batches moving the page during the jump)
      return;
    }
    jumpRef.current = null;
    stickRef.current = false;
    requestAnimationFrame(() => {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      el.classList.add("jump-hl");
      setTimeout(() => el.classList.remove("jump-hl"), 2400);
    });
  }, [messages, renderFrom]);

  // Keep the cache in step with what is on screen (new messages, finished answers).
  useEffect(() => {
    if (conversationId && !loading && messages.length && !tempChats.has(conversationId)) rememberChat(conversationId, { title: cachedChat(conversationId)?.title ?? "", messages });
  }, [conversationId, loading, messages]);

  // The skeleton only appears when loading is actually slow, so quick switches never flash it.
  const [showSkel, setShowSkel] = useState(false);
  useEffect(() => {
    if (!loading) return setShowSkel(false);
    const t = window.setTimeout(() => setShowSkel(true), 1200);
    return () => window.clearTimeout(t);
  }, [loading]);

  useEffect(() => {
    const c = conversations.find((x) => x.id === conversationId);
    if (c) setTitle(c.title);
  }, [conversations, conversationId, setTitle]);

  // Claude-style calm thread (owner 2026-12-21 'mesaj gələndə titrəyir, gözüm ağrıyır'): after sending, the
  // user's message glides to the top once and the answer writes into the empty space below it — the screen does
  // NOT follow every new line. A spacer keeps that space so nothing jumps; it shrinks as the answer grows.
  // Opening a chat still lands at the bottom (stickRef).
  const anchorRef = useRef(false);
  const anchoredFor = useRef<Element | null>(null);
  const spacerRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const sp = spacerRef.current;
    if (!el || !sp) return;
    if (anchorRef.current) {
      const users = el.querySelectorAll(".msg-user");
      const u = users[users.length - 1] as HTMLElement | undefined;
      if (!u) return;
      // never collapse the spacer first: a shorter page would clamp scrollTop and make the screen jump
      const top = u.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 10;
      const below = el.scrollHeight - sp.offsetHeight - top;
      sp.style.height = `${Math.max(0, el.clientHeight - below)}px`;
      if (anchoredFor.current !== u) {
        anchoredFor.current = u;
        el.scrollTo({ top, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      }
      return;
    }
    sp.style.height = "0px";
    if (stickRef.current) el.scrollTop = el.scrollHeight;
  }, [messages]);
  // Opening a chat must land on the LAST message (owner 2026-12-22 'ortalardan başlamasın'): pictures, videos,
  // formulas and diagrams finish loading after the first scroll and push the bottom down — keep following the bottom
  // while they grow, until the user scrolls up or sends (anchor mode).
  // Only right after a chat opens (≤ 4 s) and only until the finger touches the screen — following the bottom any
  // longer fought the user's own scrolling and made the thread shake (owner 2026-12-22 'çox titrəyir').
  const followUntil = useRef(0);
  useEffect(() => {
    followUntil.current = Date.now() + 4000;
  }, [conversationId]);
  useEffect(() => {
    const el = scrollRef.current;
    const inner = el?.firstElementChild;
    if (!el || !inner || typeof ResizeObserver === "undefined") return;
    const stopFollow = () => (followUntil.current = 0);
    el.addEventListener("touchstart", stopFollow, { passive: true });
    el.addEventListener("wheel", stopFollow, { passive: true });
    const ro = new ResizeObserver(() => {
      if (Date.now() < followUntil.current && stickRef.current && !anchorRef.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(inner);
    return () => {
      ro.disconnect();
      el.removeEventListener("touchstart", stopFollow);
      el.removeEventListener("wheel", stopFollow);
    };
  }, []);

  const pendingText = useRef("");
  const flushRaf = useRef(0);
  const drainWaiters = useRef<(() => void)[]>([]);
  const appendText = (add: string) =>
    patchLast((m) => ({
      ...m,
      content: m.content + add,
      // the answer started → thinking is over: freeze "Thought for N s"
      meta: m.meta.thinkStartedAt && !m.meta.thinkMs ? { ...m.meta, thinkMs: Date.now() - (m.meta.thinkStartedAt as number) } : m.meta,
    }));
  const releaseWaiters = () => {
    const w = drainWaiters.current;
    drainWaiters.current = [];
    w.forEach((f) => f());
  };
  /** Typewriter: the model sends big chunks; reveal them a few letters per frame so the text flows instead of jumping
   *  (owner 2026-12-21 'yazılar axıcı gəlmir'). Speed grows with the backlog, so it never falls far behind. */
  const revealTick = () => {
    flushRaf.current = 0;
    const buf = pendingText.current;
    if (!buf) return releaseWaiters();
    let n = document.hidden ? buf.length : buf.length > 1500 ? Math.ceil(buf.length / 14) : Math.min(24, Math.max(2, Math.ceil(buf.length / 20)));
    if (n < buf.length) {
      const c = buf.charCodeAt(n - 1);
      if (c >= 0xd800 && c <= 0xdbff) n++; // don't split an emoji
    }
    pendingText.current = buf.slice(n);
    appendText(buf.slice(0, n));
    flushRaf.current = requestAnimationFrame(revealTick);
  };
  /** Applies buffered streamed text immediately (before error/tool events, on stop). */
  const flushPending = () => {
    if (flushRaf.current) cancelAnimationFrame(flushRaf.current);
    flushRaf.current = 0;
    const add = pendingText.current;
    pendingText.current = "";
    if (add) appendText(add);
    releaseWaiters();
  };
  /** Resolves when the typewriter has shown everything (instantly if the page is hidden). */
  const waitDrained = () =>
    new Promise<void>((resolve) => {
      if (!pendingText.current || document.hidden) {
        flushPending();
        return resolve();
      }
      drainWaiters.current.push(resolve);
      if (!flushRaf.current) flushRaf.current = requestAnimationFrame(revealTick);
    });
  /** Patch one card by id (several videos can be in progress at once — never "the last message"). */
  const patchById = (id: string, fn: (m: Message) => Message) =>
    setMessages((list) => list.map((m) => (m.id === id ? fn(m) : m)));
  const patchLast = (fn: (m: Message) => Message) =>
    setMessages((list) => {
      const copy = list.slice();
      copy[copy.length - 1] = fn(copy[copy.length - 1]);
      return copy;
    });

  const adoptConversation = (id: string, title: string, created: boolean) => {
    if (!created) return;
    convRef.current = id;
    createdHere.current = id;
    if (tempMode) tempChats.add(id);
    else upsertConversation({ id, title, updated_at: new Date().toISOString() });
    setTitle(title);
    onCreated(id);
  };

  const touchConversation = () => {
    const id = convRef.current;
    const c = conversations.find((x) => x.id === id);
    if (c && !(id && tempChats.has(id))) upsertConversation({ ...c, updated_at: new Date().toISOString() });
  };

  const errorText = (e: unknown) => {
    if (e instanceof ApiError && e.code === "INSUFFICIENT_CREDITS") return `${t("outOfCredits")}. ${e.message}`;
    return (e as Error).message || t("error");
  };

  // ---- Chat ----------------------------------------------------------------

  /** After a dropped stream: re-read the chat every 3 s (≤ 3 min) until the server has saved the answer. */
  const recoverAnswer = async (conv: string): Promise<boolean> => {
    const lastUser = [...messages].reverse().find((m) => m.role === "user")?.content ?? null;
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      if (convRef.current !== conv) return true; // user moved on; the saved answer shows when they come back
      try {
        const r = await api<{ conversation: { title: string }; messages: Message[] }>(`/conversations/${conv}`);
        const last = r.messages[r.messages.length - 1];
        if (last?.role === "assistant" && (lastUser === null || r.messages.some((m) => m.role === "user" && m.content === lastUser))) {
          if (convRef.current === conv) setMessages(r.messages);
          rememberChat(conv, { title: r.conversation.title, messages: r.messages });
          return true;
        }
      } catch {
        /* still offline — keep waiting */
      }
    }
    return false;
  };

  const runChat = async (body: Record<string, unknown>) => {
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setBusy(true);
    anchorRef.current = true;
    stickRef.current = false;
    try {
      await streamChat(
        {
          ...body,
          conversationId: convRef.current,
          projectId: convRef.current ? undefined : projectId ?? undefined,
          model: (body.model as string | undefined) ?? opts.model,
          think: opts.think,
          effort: opts.effort,
          research: opts.research,
          analyze: opts.analyze,
          code: opts.code,
          language: lang,
          instructions,
          style: getStyle(),
          temporary: isTemp,
        },
        (ev) => {
          // "done" only touches id/meta, so the typewriter keeps revealing the tail; everything else flushes first.
          if (ev.type !== "delta" && ev.type !== "done") flushPending();
          if (ev.type === "done") {
            window.dispatchEvent(new Event("flex:usage"));
            playSound("replyDone");
            haptic();
          } else if (ev.type === "error") playSound("error");
          if (ev.type === "meta") {
            adoptConversation(ev.conversationId, ev.title, ev.created);
            // Swap the optimistic id of the user turn for the saved one so it can be edited later.
            if (ev.userMessageId)
              setMessages((list) => {
                const copy = list.slice();
                const i = copy.length - 2;
                if (copy[i]?.role === "user") copy[i] = { ...copy[i], id: ev.userMessageId! };
                return copy;
              });
          }
          else if (ev.type === "proposal")
            patchLast((m) => ({ ...m, meta: { ...m.meta, proposals: [...((m.meta.proposals as unknown[]) ?? []), ev.proposal] } }));
          else if (ev.type === "thought")
            patchLast((m) => ({
              ...m,
              meta: { ...m.meta, thoughts: String(m.meta.thoughts ?? "") + ev.text, thinkStartedAt: (m.meta.thinkStartedAt as number) ?? Date.now() },
            }))
          else if (ev.type === "tool")
            patchLast((m) => ({ ...m, meta: { ...m.meta, tools: [...((m.meta.tools as string[]) ?? []), ev.label] } }));
          else if (ev.type === "delta") {
            pendingText.current += ev.text;
            if (!flushRaf.current) flushRaf.current = requestAnimationFrame(revealTick);
          }
          else if (ev.type === "done")
            patchLast((m) => ({
              ...m,
              id: ev.messageId || m.id,
              pending: false,
              meta: { ...m.meta, sources: ev.sources, ...(ev.versions ? { versions: ev.versions } : {}) },
            }));
          else if (ev.type === "error") patchLast((m) => ({ ...m, pending: false, error: ev.error }));
        },
        ctrl.signal
      );
      // Stay busy until the last letters are on screen, so a new message can't land in the middle of the reveal.
      if (ctrl.signal.aborted) flushPending();
      else await waitDrained();
    } catch (e) {
      flushPending();
      // Connection lost while the answer was being written ("Load failed" on iPhone: weak LTE, app in the background,
      // a deploy): the server keeps writing and saves it — wait for it instead of showing an error.
      const conv = convRef.current;
      if (!ctrl.signal.aborted && conv && isNetworkError(e)) {
        patchLast((m) => ({ ...m, pending: true, meta: { ...m.meta, reconnecting: true } }));
        const ok = await recoverAnswer(conv);
        if (ok) return void setBusy(false);
      }
      if (!ctrl.signal.aborted) playSound("error");
      patchLast((m) => ({ ...m, pending: false, error: isNetworkError(e) ? t("netLost") : errorText(e) }));
    } finally {
      patchLast((m) => (m.pending ? { ...m, pending: false } : m));
      setBusy(false);
      abortRef.current = null;
      touchConversation();
    }
  };

  // ---- Image ---------------------------------------------------------------

  const runImage = async (prompt: string, attachment: Attachment | null) => {
    setBusy(true);
    const ctrl = new AbortController();
    imageAbort.current = ctrl;
    try {
      const r = await api<{ conversationId: string; title: string; message: Message; credits: number }>("/image", {
        signal: ctrl.signal,
        body: {
          prompt,
          aspectRatio: opts.aspectRatio,
          conversationId: convRef.current,
          temporary: isTemp,
          cast: getCastSelection(),
          attachment: attachment ? { data: attachment.data, mimeType: attachment.mimeType } : undefined,
        },
      });
      adoptConversation(r.conversationId, r.title, !convRef.current);
      setCredits(r.credits);
      patchLast(() => r.message);
      playSound("mediaReady");
    } catch (e) {
      if ((e as Error).name === "AbortError") patchLast((m) => ({ ...m, kind: "text", pending: false, content: t("mediaStopped") }));
      else {
        playSound("error");
        patchLast((m) => ({ ...m, kind: "text", pending: false, error: errorText(e) }));
      }
    } finally {
      imageAbort.current = null;
      setBusy(false);
      touchConversation();
    }
  };

  // ---- Video (async job + polling) -------------------------------------------

  /** Polls a video job until done/failed. Leaving the chat stops polling; the job is remembered (saveVideoJob), so
   *  coming back shows the live progress card again instead of an empty spot (owner 2026-12-22). */
  const pollVideo = async (jobId: string, owner: string, cardId: string) => {
    cardJobs.current.set(cardId, jobId);
    for (;;) {
      await new Promise((res) => setTimeout(res, 4000));
      if (stoppedCards.current.has(cardId)) return;
      let s: { status: string; mediaUrl?: string; messageId?: string; error?: string };
      try {
        s = await api<{ status: string; mediaUrl?: string; messageId?: string; error?: string }>(`/video/${jobId}`);
      } catch (e) {
        if (convRef.current !== owner) return;
        // A network blip (phone locked, weak signal, server restarting) must not kill the progress card — try again.
        // 404 = the server no longer knows the job (restarted mid-job): reload the chat once to pick up a finished video.
        if (e instanceof ApiError && e.status === 404) {
          dropVideoJob(owner, jobId);
          s = { status: "failed", error: "Video yaradılmadı. Təsviri dəyişib yenidən cəhd edin." };
        } else continue;
      }
      if (convRef.current !== owner) return; // user navigated away; result is saved server-side
      if (s.status === "done") {
        dropVideoJob(owner, jobId);
        patchById(cardId, (m) => ({ ...m, id: s.messageId || m.id, pending: false, media_url: s.mediaUrl ?? null, meta: { ...(m.meta ?? {}), ...((s as { meta?: Record<string, unknown> }).meta ?? {}) } }));
        playSound("mediaReady");
        return;
      }
      if (s.status === "failed") {
        dropVideoJob(owner, jobId);
        playSound("error");
        patchById(cardId, (m) => ({ ...m, kind: "text", pending: false, error: localizeServer(s.error || "Video yaradılmadı.") }));
        api<{ user: { credits: number } }>("/auth/me").then((u) => setCredits(u.user.credits)).catch(() => {});
        return;
      }
    }
  };

  const runVideo = async (prompt: string, attachment: Attachment | null, cardId: string) => {
    setBusy(true);
    try {
      const r = await api<{ jobId: string; conversationId: string; title: string; credits: number }>("/video", {
        body: {
          prompt,
          aspectRatio: opts.videoAspect,
          duration: opts.duration,
          engine: opts.videoEngine,
          sound: opts.videoSound,
          audio: true,
          cast: getCastSelection(),
          narration: takeNarration(),
          conversationId: convRef.current,
          temporary: isTemp,
          attachment: attachment ? { data: attachment.data, mimeType: attachment.mimeType } : undefined,
        },
      });
      adoptConversation(r.conversationId, r.title, !convRef.current);
      setCredits(r.credits);
      setBusy(false);
      if (stoppedCards.current.has(cardId)) return cancelJob(r.conversationId, r.jobId);
      saveVideoJob(r.conversationId, r.jobId);
      await pollVideo(r.jobId, r.conversationId, cardId);
    } catch (e) {
      if (!stoppedCards.current.has(cardId)) patchById(cardId, (m) => ({ ...m, kind: "text", pending: false, error: errorText(e) }));
    } finally {
      setBusy(false);
    }
  };

  // ---- Song (owner 2026-12-25): async job like video; remembered as "m:<id>" in flex.videoJobs ------------------

  const pollMusic = async (key: string, owner: string, cardId: string) => {
    cardJobs.current.set(cardId, key);
    const id = key.slice(2);
    for (;;) {
      await new Promise((res) => setTimeout(res, 3000));
      if (stoppedCards.current.has(cardId)) return;
      let s: { status: string; message?: Message; error?: string };
      try {
        s = await api<{ status: string; message?: Message; error?: string }>(`/music/${id}`);
      } catch (e) {
        if (convRef.current !== owner) return;
        if (e instanceof ApiError && e.status === 404) {
          dropVideoJob(owner, key);
          s = { status: "failed", error: "Mahnı yaradılmadı." };
        } else continue;
      }
      if (convRef.current !== owner) return;
      if (s.status === "done" && s.message) {
        dropVideoJob(owner, key);
        const msg = s.message;
        patchById(cardId, () => ({ ...msg, pending: false }));
        playSound("mediaReady");
        return;
      }
      if (s.status === "failed") {
        dropVideoJob(owner, key);
        playSound("error");
        patchById(cardId, (m) => ({ ...m, kind: "text", pending: false, error: localizeServer(s.error || "Mahnı yaradılmadı.") }));
        api<{ user: { credits: number } }>("/auth/me").then((u) => setCredits(u.user.credits)).catch(() => {});
        return;
      }
    }
  };

  const runMusic = async (topic: string, cardId: string) => {
    setBusy(true);
    const mu = takeMusic();
    try {
      const r = await api<{ jobId: string; conversationId: string; title: string; credits: number }>("/music", {
        body: {
          topic,
          label: topic,
          lyrics: mu.instrumental ? "" : mu.lyrics,
          title: mu.title,
          style: mu.style,
          voice: mu.voice,
          instrumental: mu.instrumental,
          lang,
          conversationId: convRef.current,
          temporary: isTemp,
        },
      });
      adoptConversation(r.conversationId, r.title, !convRef.current);
      setCredits(r.credits);
      setBusy(false);
      const key = `m:${r.jobId}`;
      if (stoppedCards.current.has(cardId)) return cancelJob(r.conversationId, key);
      saveVideoJob(r.conversationId, key);
      await pollMusic(key, r.conversationId, cardId);
    } catch (e) {
      if (!stoppedCards.current.has(cardId)) {
        playSound("error");
        patchById(cardId, (m) => ({ ...m, kind: "text", pending: false, error: errorText(e) }));
      }
    } finally {
      setBusy(false);
      touchConversation();
    }
  };

  // "Uzat" under a video: continue it by +5/+10 s; the joined video arrives as a new message.
  // Stop button on image/video progress cards
  const cardJobs = useRef(new Map<string, string>());
  const stoppedCards = useRef(new Set<string>());
  const imageAbort = useRef<AbortController | null>(null);
  const cancelJob = (conv: string | null, jobId: string) => {
    if (conv) dropVideoJob(conv, jobId);
    void api(jobId.startsWith("m:") ? `/music/${jobId.slice(2)}/cancel` : `/video/${jobId}/cancel`, { method: "POST" }).catch(() => {});
  };
  const stopMediaRef = useRef<(id: string) => void>(() => {});
  stopMediaRef.current = (id) => {
    const card = messages.find((x) => x.id === id);
    if (!card?.pending) return;
    if (card.kind === "image") {
      imageAbort.current?.abort();
      return;
    }
    stoppedCards.current.add(id);
    patchById(id, (m) => ({ ...m, kind: "text", pending: false, content: t("mediaStopped") }));
    const jobId = cardJobs.current.get(id);
    if (jobId) cancelJob(convRef.current, jobId);
    setBusy(false);
  };
  useEffect(() => {
    const on = (e: Event) => stopMediaRef.current((e as CustomEvent<{ id: string }>).detail.id);
    window.addEventListener("flex:media-stop", on);
    return () => window.removeEventListener("flex:media-stop", on);
  }, []);

  const extendRef = useRef<(d: { messageId: string; duration: string; prompt: string }) => void>(() => {});
  extendRef.current = async ({ messageId, duration, prompt }) => {
    if (busy) return toast(t("waitAnswer"));
    const conv = convRef.current;
    if (!conv) return;
    setBusy(true);
    const cardId = localId();
    const srcAr = messages.find((x) => x.id === messageId)?.meta?.aspectRatio;
    setMessages((list) => [
      ...list,
      { id: localId(), role: "user", kind: "text", content: prompt ? `+${parseInt(duration, 10)}s · ${prompt}` : `+${parseInt(duration, 10)}s`, media_url: null, meta: { mode: "video" } },
      { id: cardId, role: "assistant", kind: "video", content: "", media_url: null, meta: srcAr ? { aspectRatio: srcAr } : {}, pending: true, created_at: new Date().toISOString() },
    ]);
    anchorRef.current = true;
    try {
      const r = await api<{ jobId: string; conversationId: string; credits: number }>("/video/extend", {
        body: { messageId, duration, prompt, sound: opts.videoSound },
      });
      setCredits(r.credits);
      setBusy(false);
      if (stoppedCards.current.has(cardId)) return cancelJob(r.conversationId, r.jobId);
      saveVideoJob(r.conversationId, r.jobId);
      await pollVideo(r.jobId, r.conversationId, cardId);
    } catch (e) {
      patchById(cardId, (m) => ({ ...m, kind: "text", pending: false, error: errorText(e) }));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    const on = (e: Event) => extendRef.current((e as CustomEvent).detail);
    window.addEventListener("flex:extend", on);
    return () => window.removeEventListener("flex:extend", on);
  }, []);

  // "Yenidən yarat" under an image/video: the prompt right before it, same mode, sent again.
  const remakeRef = useRef<(id: string) => void>(() => {});
  remakeRef.current = (id) => {
    if (busy) return toast(t("waitAnswer"));
    const i = messages.findIndex((x) => x.id === id);
    if (i < 0) return;
    const kind = messages[i].kind;
    let prompt = "";
    for (let j = i - 1; j >= 0; j--) if (messages[j].role === "user") {
      prompt = messages[j].content.replace(/^\+\d+s(?: · )?/, "");
      break;
    }
    if (kind === "audio") {
      // "Yenidən oxut": same words, style and voice — a new melody
      const mm = messages[i].meta ?? {};
      setMusic({
        lyrics: typeof mm.lyrics === "string" ? mm.lyrics : "",
        title: typeof mm.title === "string" ? mm.title : "",
        ...(typeof mm.style === "string" ? { style: mm.style as never } : {}),
        ...(typeof mm.voice === "string" ? { voice: mm.voice as never } : {}),
        instrumental: !!mm.instrumental,
      });
      setOpts((o) => ({ ...o, mode: "music" }));
      setTimeout(() => sendRef.current(prompt || String(mm.title || "♪")), 60);
      return;
    }
    if (!prompt.trim() || (kind !== "image" && kind !== "video")) return;
    setOpts((o) => ({ ...o, mode: kind }));
    setTimeout(() => sendRef.current(prompt), 60);
  };
  useEffect(() => {
    const on = (e: Event) => remakeRef.current(String((e as CustomEvent).detail ?? ""));
    window.addEventListener("flex:remake", on);
    return () => window.removeEventListener("flex:remake", on);
  }, []);

  // Image tools (fal-style): remove background / HD / expand / try-on on a picture of this chat (flex:image-tool).
  const toolRef = useRef<(d: { tool: string; source: string; label: string; target?: string; garment?: { data: string; mimeType: string } }) => void>(() => {});
  toolRef.current = async (d) => {
    if (busy) return toast(t("waitAnswer"));
    const cardId = localId();
    setMessages((list) => [
      ...list,
      { id: localId(), role: "user", kind: "text", content: d.label, media_url: null, meta: { mode: "image", tool: d.tool } },
      { id: cardId, role: "assistant", kind: "image", content: "", media_url: null, meta: {}, pending: true, created_at: new Date().toISOString() },
    ]);
    anchorRef.current = true;
    stickRef.current = false;
    playSound("send");
    setBusy(true);
    try {
      const r = await api<{ conversationId: string; title: string; message: Message; credits: number }>("/image-tool", {
        body: { tool: d.tool, source: d.source, label: d.label, target: d.target, garment: d.garment, conversationId: convRef.current, temporary: isTemp },
      });
      adoptConversation(r.conversationId, r.title, !convRef.current);
      setCredits(r.credits);
      patchById(cardId, () => r.message);
      playSound("mediaReady");
    } catch (e) {
      playSound("error");
      patchById(cardId, (m) => ({ ...m, kind: "text", pending: false, error: errorText(e) }));
    } finally {
      setBusy(false);
      touchConversation();
    }
  };
  useEffect(() => {
    const on = (e: Event) => void toolRef.current((e as CustomEvent).detail);
    window.addEventListener("flex:image-tool", on);
    return () => window.removeEventListener("flex:image-tool", on);
  }, []);

  // Narrator + subtitles on a finished video of this chat (flex:voiceover → POST /video/voiceover → a new video card).
  const voRef = useRef<(d: { messageId: string; text: string; voice: string; lang: string; subtitles: boolean; keepAudio: boolean }) => void>(() => {});
  voRef.current = async (d) => {
    if (busy) return toast(t("waitAnswer"));
    const src = messages.find((x) => x.id === d.messageId);
    const cardId = localId();
    setMessages((list) => [
      ...list,
      { id: localId(), role: "user", kind: "text", content: d.text, media_url: null, meta: { mode: "video", voiceOf: d.messageId } },
      { id: cardId, role: "assistant", kind: "video", content: "", media_url: null, meta: { aspectRatio: src?.meta?.aspectRatio, voiceover: true }, pending: true, created_at: new Date().toISOString() },
    ]);
    anchorRef.current = true;
    stickRef.current = false;
    playSound("send");
    setBusy(true);
    try {
      const r = await api<{ conversationId: string; message: Message; credits: number }>("/video/voiceover", { body: d });
      setCredits(r.credits);
      patchById(cardId, () => r.message);
      playSound("mediaReady");
    } catch (e) {
      playSound("error");
      patchById(cardId, (m) => ({ ...m, kind: "text", pending: false, error: errorText(e) }));
    } finally {
      setBusy(false);
      touchConversation();
    }
  };
  useEffect(() => {
    const on = (e: Event) => void voRef.current((e as CustomEvent).detail);
    window.addEventListener("flex:voiceover", on);
    return () => window.removeEventListener("flex:voiceover", on);
  }, []);

  // ---- Entry points ------------------------------------------------------------

  const send = (text: string, attachment: Attachment | null, extra?: Record<string, unknown>) => {
    if (busy) return;
    // Flex picks the function itself (owner 2026-12-22): a chat message that clearly asks for a picture / video goes
    // to image / video generation with the current size/length/sound settings (a photo attached → edit / animate it).
    const auto =
      opts.mode === "chat" && !extra && !opts.code && !opts.research && !opts.analyze && (!attachment || attachment.kind === "image")
        ? detectMediaIntent(text, attachment?.kind === "image")
        : null;
    // Paid video / song asked for in a normal chat: one tap to confirm first (owner 2026-12-25 — no surprise spends);
    // pictures stay direct (cheap, and what people mean almost every time).
    if (auto === "video" || auto === "music" || auto === "game") {
      setMessages((list) => [
        ...list,
        { id: localId(), role: "user", kind: "text", content: text, media_url: null, meta: {}, localAttachment: attachment?.kind === "image" ? attachment.preview : undefined },
        { id: localId(), role: "assistant", kind: "text", content: "", media_url: null, meta: { confirmMedia: auto, confirmText: text }, created_at: new Date().toISOString() },
      ]);
      confirmAttach.current = attachment;
      anchorRef.current = true;
      stickRef.current = false;
      playSound("send");
      return;
    }
    const mode = (auto as Exclude<typeof auto, "game">) ?? opts.mode;
    const userMsg: Message = {
      id: localId(),
      role: "user",
      kind: "text",
      content: text,
      media_url: null,
      meta: mode === "chat" ? {} : { mode, ...(auto ? { auto: true } : {}) },
      localAttachment: attachment?.kind === "image" ? attachment.preview : undefined,
      localFile: attachment?.kind === "file" ? attachment.name : undefined,
    };
    const pending: Message = {
      id: localId(),
      role: "assistant",
      // songs are drawn by the "audio" card (owner 2026-12-25 'mahnı düzəltməyi bilinmir': kind "music" drew nothing)
      kind: mode === "chat" ? "text" : mode === "music" ? "audio" : mode,
      content: "",
      media_url: null,
      // the progress box already has the final picture/video shape (no jump when it arrives)
      meta: mode === "video" ? { aspectRatio: opts.videoAspect } : mode === "image" ? { aspectRatio: opts.aspectRatio } : mode === "music" ? { music: true } : {},
      pending: true,
      created_at: new Date().toISOString(),
    };
    setMessages((list) => [...list, userMsg, pending]);
    anchorRef.current = true;
    stickRef.current = false;
    playSound("send");

    if (mode === "image") runImage(text, attachment);
    else if (mode === "video") runVideo(text, attachment, pending.id);
    else if (mode === "music") runMusic(text, pending.id);
    else
      runChat({
        content: text,
        attachment: attachment ? { data: attachment.data, mimeType: attachment.mimeType, name: attachment.name } : undefined,
        ...extra,
      });
  };  sendRef.current = (text: string, extra?: Record<string, unknown>) => {
    if (!text.trim()) return;
    if (busy) return toast(t("waitAnswer"));
    send(text, null, extra);
  };

  // Confirm card from auto-detect: "Düzəlt" runs the paid job in place of the card, "Yox" answers in chat.
  const confirmAttach = useRef<Attachment | null>(null);
  const confirmRef = useRef<(d: { id: string; go: boolean }) => void>(() => {});
  confirmRef.current = ({ id, go }) => {
    const card = messages.find((x) => x.id === id);
    const mode = card?.meta?.confirmMedia as "video" | "music" | "game" | undefined;
    if (!card || !mode) return;
    if (busy) return toast(t("waitAnswer"));
    const text = String(card.meta?.confirmText ?? "");
    const att = confirmAttach.current;
    confirmAttach.current = null;
    if (go && !user?.isAdmin && user?.plan === "free") {
      setMessages((list) => list.filter((x) => x.id !== id));
      try {
        sessionStorage.setItem("flex.planFocus", "plus");
      } catch {
        /* ignore */
      }
      location.hash = "#/settings/credits";
      return;
    }
    if (go && mode === "game") {
      // the Games section builds it (play screen, versions, sharing) — it starts by itself there
      setMessages((list) => list.filter((x) => x.id !== id));
      try {
        sessionStorage.setItem("flex.gamePrompt", text);
      } catch {
        /* ignore */
      }
      location.hash = "#/games";
      return;
    }
    const kind: Message["kind"] = !go ? "text" : mode === "music" ? "audio" : "video";
    const meta = !go ? {} : mode === "video" ? { aspectRatio: opts.videoAspect } : { music: true };
    setMessages((list) => list.map((x) => (x.id === id ? { ...x, kind, meta, pending: true, created_at: new Date().toISOString() } : x)));
    if (!go) {
      runChat({ content: text, ...(att ? { attachment: { data: att.data, mimeType: att.mimeType, name: att.name } } : {}) });
      return;
    }
    if (mode === "music") runMusic(text, id);
    else runVideo(text, att, id);
  };
  useEffect(() => {
    const on = (e: Event) => confirmRef.current((e as CustomEvent).detail);
    window.addEventListener("flex:confirm-media", on);
    return () => window.removeEventListener("flex:confirm-media", on);
  }, []);


  const retry = (model?: string) => {
    if (busy) return;
    setMessages((list) => {
      const copy = list.slice();
      if (copy[copy.length - 1]?.role === "assistant") copy.pop();
      return [...copy, { id: localId(), role: "assistant", kind: "text", content: "", media_url: null, meta: {}, pending: true }];
    });
    runChat({ regenerate: true, ...(model ? { model } : {}) });
  };

  const editMessage = (m: Message, text: string) => {
    if (busy) return;
    setMessages((list) => {
      const i = list.findIndex((x) => x.id === m.id);
      if (i < 0) return list;
      return [
        ...list.slice(0, i),
        { ...m, content: text },
        { id: localId(), role: "assistant", kind: "text", content: "", media_url: null, meta: {}, pending: true },
      ];
    });
    runChat({ content: text, editMessageId: m.id });
  };

  const feedback = (m: Message, value: 1 | -1 | 0) => {
    setMessages((list) => list.map((x) => (x.id === m.id ? { ...x, meta: { ...x.meta, feedback: value || undefined } } : x)));
    if (value) toast(t("thanksFeedback"));
    api(`/messages/${m.id}/feedback`, { method: "PATCH", body: { value } }).catch(() => {});
  };

  const isSaved = (m: Message) => !m.id.startsWith("local-");
  // Stable callbacks (always call the latest version) so memoised messages don't re-render on every token.
  const handlers = useRef({ retry, editMessage, feedback });
  handlers.current = { retry, editMessage, feedback };
  const onRetry = useCallback((model?: string) => handlers.current.retry(model), []);
  const onEdit = useCallback((m: Message, text: string) => handlers.current.editMessage(m, text), []);
  const onFeedback = useCallback((m: Message, v: 1 | -1 | 0) => handlers.current.feedback(m, v), []);

  // Stop = tell the server to stop writing (a dropped connection alone no longer stops the answer), then cut the stream.
  const stop = useCallback(() => {
    if (convRef.current) void api("/chat/stop", { body: { conversationId: convRef.current } }).catch(() => {});
    abortRef.current?.abort();
  }, []);

  // Desktop shortcuts: Esc stops the answer, ⌘/Ctrl+Shift+C copies the last answer.
  const msgsRef = useRef(messages);
  msgsRef.current = messages;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === "Escape" && abortRef.current) stop();
      else if (mod && e.shiftKey && e.key.toLowerCase() === "c") {
        const last = [...msgsRef.current].reverse().find((x) => x.role === "assistant" && x.content);
        if (!last) return;
        e.preventDefault();
        void copyText(last.content).then((ok) => ok && toast(t("copied")));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stop]); // eslint-disable-line react-hooks/exhaustive-deps

  // Select part of an answer → "Ask Flex" puts it into the composer as a quote.
  const [ask, setAsk] = useState<{ text: string; x: number; y: number; mid?: string } | null>(null);
  useEffect(() => {
    let tm = 0;
    // Phones use the iPhone's own selection panel (Copy / Look Up / Translate / Share); a second floating bar of ours
    // sat on top of it (owner 2026-12-22 screenshot), so the "Ask Flex" bar is computer-only.
    if (matchMedia("(pointer: coarse)").matches) return;
    const on = () => {
      window.clearTimeout(tm);
      tm = window.setTimeout(() => {
        const sel = window.getSelection();
        const text = sel?.toString().trim() ?? "";
        const node = sel?.anchorNode instanceof Element ? sel.anchorNode : sel?.anchorNode?.parentElement;
        if (!sel || !text || sel.rangeCount === 0 || !node?.closest(".msg .md, .msg .bubble") || !scrollRef.current?.contains(node)) return setAsk(null);
        const r = sel.getRangeAt(0).getBoundingClientRect();
        if (!r.width && !r.height) return setAsk(null);
        // Above the selection (phones show their own menu there too, so prefer below on touch screens).
        const below = matchMedia("(pointer: coarse)").matches;
        setAsk({ text: text.slice(0, 6000), mid: node.closest<HTMLElement>("[data-mid]")?.dataset.mid, x: Math.min(window.innerWidth - 120, Math.max(120, r.left + r.width / 2)), y: below ? r.bottom + 12 : r.top - 48 });
      }, 180);
    };
    document.addEventListener("selectionchange", on);
    return () => {
      document.removeEventListener("selectionchange", on);
      window.clearTimeout(tm);
    };
  }, []);
  const askFlex = () => {
    if (!ask) return;
    const quote = ask.text.slice(0, 1500).split("\n").map((l) => `> ${l}`).join("\n");
    setPrefill({ text: `${quote}\n\n`, n: Date.now() });
    window.getSelection()?.removeAllRanges();
    setAsk(null);
  };
  const saveSel = () => {
    if (!ask) return;
    void saveSnippet(ask.text, ask.mid);
    window.getSelection()?.removeAllRanges();
    setAsk(null);
  };
  const askButton = ask && (
    <div className="ask-flex" style={{ left: ask.x, top: Math.max(8, ask.y) }} onMouseDown={(e) => e.preventDefault()}>
      <button onClick={askFlex}>
        <IconQuote size={15} /> {t("askFlex")}
      </button>
      <span className="ask-sep" />
      <button onClick={saveSel}>
        <IconBookmark size={15} /> {t("saveSnippet")}
      </button>
    </div>
  );
  const tempBanner = isTemp && (
    <div className="temp-banner">
      <IconGhost size={15} /> <b>{t("tempChat")}</b> · {t("tempChatHint")}
    </div>
  );

  const empty = messages.length === 0 && !loading;
  const firstName = (user?.name || "").split(" ")[0];

  const composer = (
    <>
    <UsageBanner tick={busy ? -1 : messages.length} />
    <Composer
      opts={opts}
      setOpts={setOpts}
      busy={busy}
      hasMessages={!empty}
      chatId={conversationId ?? ""}
      onSend={send}
      onStop={stop}
      onVoice={onVoice}
      autoFocus
      prefill={prefill}
    />
    </>
  );

  const FIRST_BATCH = 6;
  const firstShown = renderFrom === Infinity ? Math.max(0, messages.length - FIRST_BATCH) : Math.min(renderFrom, messages.length);
  // keep the reader's view still while older messages are inserted above
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const a = anchor.current;
    anchor.current = null;
    if (!el || !a || !a.el.isConnected) return;
    // the message that was first on screen must stay at the same height (works with or without the browser's own anchoring)
    const shift = a.el.getBoundingClientRect().top - a.top;
    if (Math.abs(shift) > 0.5) el.scrollTop += shift;
  }, [firstShown]);
  useEffect(() => {
    if (firstShown <= 0) return;
    const idle = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    const go = () => {
      const first = scrollRef.current?.querySelector(".thread-inner > .msg, .thread-inner > [data-mid]");
      anchor.current = first ? { el: first, top: first.getBoundingClientRect().top } : null;
      setRenderFrom(Math.max(0, firstShown - 8));
    };
    // wait until the screen change has finished (≈ 350 ms), then small batches whenever the phone is idle
    const t = window.setTimeout(() => (idle ? idle(go, { timeout: 600 }) : go()), renderFrom === Infinity ? 380 : 30);
    return () => window.clearTimeout(t);
  }, [firstShown, renderFrom]);
  if (empty) {
    // Free plan = conversation only: no image chip, and "explain this code" stays a normal chat (no paid code mode).
    const free = !!user && !user.isAdmin && user.plan === "free";
    const suggestions = [
      { icon: IconPencil, text: t("suggestion1"), mode: "chat" as const },
      { icon: IconCode, text: t("suggestion2"), mode: "chat" as const, code: !free },
      ...(free ? [] : [{ icon: IconImage, text: t("suggestion3"), mode: "image" as const }]),
      { icon: IconSparkle, text: t("suggestion4"), mode: "chat" as const },
    ];
    return (
      <div className={`welcome${tempMode ? " temp" : ""}`}>
        <div className="welcome-hero">
          {projectId && <ProjectChip projectId={projectId} />}
          <h1 className="welcome-title">
            <FlexMark size={44} glow />
            <span>
              {tempMode ? t("tempChat") : t(greetingKey())}
              {!tempMode && firstName ? `, ${firstName}` : ""}
            </span>
          </h1>
          {tempMode && <p className="temp-hint">{t("tempChatHint")}</p>}
        </div>
        {composer}
        {opts.mode === "image" || opts.mode === "video" ? (
          <ShowcaseGallery
            kind={opts.mode}
            onUse={(it) => {
              setOpts((o) => ({ ...o, mode: it.kind, code: false }));
              setPrefill({ text: it.prompt, n: Date.now() });
            }}
          />
        ) : (
        <div className="suggestions">
          {suggestions.map((s) => (
            <button
              key={s.text}
              className="chip"
              onClick={() => {
                setOpts((o) => ({ ...o, mode: s.mode, code: !!s.code }));
                setPrefill({ text: s.text + (s.mode === "chat" ? ": " : ""), n: Date.now() });
              }}
            >
              <s.icon size={15} /> {s.text}
            </button>
          ))}
        </div>
        )}
      </div>
    );
  }


  return (
    <>
      <div
        className="thread scroll"
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          const sp = spacerRef.current?.offsetHeight ?? 0;
          const gap = el.scrollHeight - sp - el.scrollTop - el.clientHeight;
          if (!anchorRef.current) stickRef.current = gap < 120;
          setShowDown(gap > 400);
        }}
      >
        <div className={`thread-inner${busy ? " live" : ""}`}>
          {tempBanner}
          {loading && showSkel && (
            <div className="skeleton-thread" aria-busy="true">
              <div className="sk sk-user" />
              <div className="sk sk-line" />
              <div className="sk sk-line w80" />
              <div className="sk sk-line w60" />
              <div className="sk sk-user short" />
              <div className="sk sk-line" />
              <div className="sk sk-line w70" />
            </div>
          )}
          {messages.slice(firstShown).map((m, j) => {
            const i = j + firstShown;
            return (
            <MessageView
              key={m.id}
              m={m}
              isLast={i === messages.length - 1}
              streaming={busy}
              onRetry={i === messages.length - 1 && m.kind === "text" ? onRetry : undefined}
              onEdit={m.role === "user" && !m.meta?.mode && isSaved(m) && !busy ? onEdit : undefined}
              onFeedback={m.role === "assistant" && isSaved(m) ? onFeedback : undefined}
            />
            );
          })}
          <div ref={spacerRef} className="thread-spacer" aria-hidden="true" />
        </div>
      </div>
      {showDown && (
        <button
          className="scroll-down"
          aria-label={t("scrollDown")}
          onClick={() => {
            const el = scrollRef.current;
            if (el) el.scrollTo({ top: el.scrollHeight - (spacerRef.current?.offsetHeight ?? 0) - el.clientHeight + 24, behavior: "smooth" });
          }}
        >
          <IconArrowDown size={18} />
        </button>
      )}
      {askButton}
      {composer}
    </>
  );
}
