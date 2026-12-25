import { openViewer } from "./lib-files";
import { fromEn } from "./lib-i18n";
import type { TKey } from "./lib-i18n";
import { getStyle, setStyle } from "./lib-ux";
import { CastRow } from "./ui-Cast";
import { NarrPanel, NarrToggle } from "./ui-Narration";
import { PlusSheet } from "./ui-PlusSheet";
import { MusicPanel } from "./ui-Music";
import { useSwipeDown } from "./lib-swipedown";
import { STYLE_KEY, useMusic, VOICE_KEY } from "./lib-music";
import { isCompact } from "./lib-device";
import type { AnswerStyle } from "./lib-ux";
import { startDictation } from "./lib-dictation";
import { useCallback, useEffect, useRef, useState } from "react";
import { FILE_ACCEPT, fileToAttachment } from "./lib-api";
import { useApp, useDismiss } from "./state";
import { IconArrowUp, IconChart, IconCheck, IconChevronDown, IconCode, IconGlobe, IconImage, IconMic, IconMusic, IconPaperclip, IconPencil, IconPlus, IconStop, IconVideo, IconWave, IconX } from "./ui-Icons";

export type Mode = "chat" | "image" | "video" | "music";
/** "flex-flash" | "flex-pro" | a partner model key from /api/config (e.g. "claude-sonnet"). */
export type ModelKey = string;
export type Effort = "fast" | "balanced" | "deep" | "max";

export interface ComposerOptions {
  mode: Mode;
  model: ModelKey;
  /** How hard the model thinks (Gemini thinking level). "deep" and "max" are paid. */
  effort: Effort;
  think: boolean;
  research: boolean;
  /** Python code execution (data analysis, charts, exact math). */
  analyze: boolean;
  code: boolean;
  aspectRatio: string;
  videoAspect: string;
  duration: string;
  videoEngine: string;
  /** Video sound: fitting sound effects + soft music (default) or natural sound only. */
  videoSound: "music" | "ambient";
}

export interface Attachment {
  data: string;
  mimeType: string;
  preview: string;
  name: string;
  kind: "image" | "file";
}

interface Props {
  opts: ComposerOptions;
  setOpts: (fn: (o: ComposerOptions) => ComposerOptions) => void;
  busy: boolean;
  chatId?: string;
  hasMessages: boolean;
  onSend: (text: string, attachment: Attachment | null) => void;
  onStop: () => void;
  onVoice: () => void;
  autoFocus?: boolean;
  prefill?: { text: string; n: number } | null;
}

const isTouch = () => typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;

export function Composer({ opts, setOpts, busy, hasMessages, chatId, onSend, onStop, onVoice, autoFocus, prefill }: Props) {
  const [style, setStyleState] = useState<AnswerStyle>(getStyle);
  useEffect(() => {
    const h = (e: Event) => setStyleState((e as CustomEvent<AnswerStyle>).detail);
    window.addEventListener("flex:style", h);
    return () => window.removeEventListener("flex:style", h);
  }, []);
  const { t, config, toast, user, lang } = useApp();
  // Free plan = conversation only: images, video and code mode open the plans page instead (owner 2026-12-21).
  const paidOnly = !!user && !user.isAdmin && user.plan === "free";
  const toPlans = () => {
    try {
      sessionStorage.setItem("flex.planFocus", "plus");
    } catch {
      /* private mode */
    }
    location.hash = "#/settings/credits";
  };
  const [text, setText] = useState("");
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [plusOpen, setPlusOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [drag, setDrag] = useState(false);
  // Image/video extras (My people row + narrator panel) fold away once a chat has results, so the finished
  // picture/video is seen whole; they come back when the user taps the text box or turns the narrator on
  // (owner 2026-12-24 'video düzələndən sonra ekran bütöv açılsın, yazı bölməsi bağlansın').
  const [extras, setExtras] = useState(!hasMessages);
  // pull the people / narrator / song panel down to fold it (owner 2026-12-25)
  const extrasSwipe = useSwipeDown(() => {
    setExtras(false);
    (document.activeElement as HTMLElement | null)?.blur?.();
  });
  const chatSeen = useRef(chatId);
  useEffect(() => {
    if (chatSeen.current === chatId) return;
    chatSeen.current = chatId;
    if (document.activeElement !== taRef.current) setExtras(!hasMessages);
  }, [chatId, hasMessages]);
  const modeSeen = useRef(opts.mode);
  useEffect(() => {
    if (modeSeen.current === opts.mode) return;
    modeSeen.current = opts.mode;
    if (opts.mode === "image" || opts.mode === "video" || opts.mode === "music") setExtras(true);
  }, [opts.mode]);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // on phones the + sheet is a body portal (outside this ref) — it closes itself, so no outside-click dismiss here
  const plusRef = useDismiss(plusOpen && !isCompact(), useCallback(() => setPlusOpen(false), []));

  const resize = () => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 240)}px`;
  };
  useEffect(resize, [text]);
  useEffect(() => {
    if (autoFocus && !isTouch()) taRef.current?.focus();
  }, [autoFocus]);
  useEffect(() => {
    if (!prefill) return;
    setText(prefill.text);
    requestAnimationFrame(() => {
      const ta = taRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(prefill.text.length, prefill.text.length);
    });
  }, [prefill]);

  const addFile = async (file?: File | null) => {
    if (!file) return;
    try {
      setAttachment(await fileToAttachment(file));
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const music = useMusic();
  const canSend = !busy && (text.trim().length > 0 || (opts.mode === "chat" && !!attachment) || (opts.mode === "music" && !music.instrumental && music.lyrics.trim().length > 0));

  // Dictation: speak instead of typing; words land in the message box (user still presses send).
  const [dictation, setDictation] = useState<"idle" | "listening" | "processing">("idle");
  const dictRef = useRef<{ stop: () => void } | null>(null);
  const baseRef = useRef("");
  useEffect(() => () => dictRef.current?.stop(), []);
  const toggleDictation = () => {
    if (dictation === "listening") {
      dictRef.current?.stop();
      return;
    }
    baseRef.current = text.trim();
    dictRef.current = startDictation(lang, {
      onText: (spoken) => setText(baseRef.current ? `${baseRef.current} ${spoken}` : spoken),
      onState: (s) => {
        setDictation(s);
        if (s === "idle") dictRef.current = null;
      },
      onError: (m) => toast(m),
    });
  };
  const submit = () => {
    if (!canSend) return;
    if (attachment?.kind === "file" && opts.mode !== "chat") return toast(t("fileChatOnly"));
    onSend(text.trim() || (opts.mode === "music" ? music.title || t("musicOwnLyrics") : ""), attachment);
    setExtras(false);
    setText("");
    setAttachment(null);
  };

  const set = (patch: Partial<ComposerOptions>) => setOpts((o) => ({ ...o, ...patch }));
  const placeholder =
    opts.mode === "image" ? t("placeholderImage") : opts.mode === "video" ? t("placeholderVideo") : opts.mode === "music" ? t("placeholderMusic") : hasMessages ? t("placeholderReply") : t("placeholder");

  const pricing = config?.pricing;
  const videoCost = pricing
    ? opts.videoEngine === "runway"
      ? pricing.runwayVideoCreditCost ?? pricing.videoCreditCost
      : opts.videoEngine === "cinema" || opts.videoEngine === "fast"
        ? pricing.cinemaVideoCreditCost ?? pricing.videoCreditCost
        : pricing.videoCreditCost
    : 0;

  // Phones/tablets: '+' opens a Claude-style bottom sheet (photo tiles + the same menu); computers keep the popover.
  const compactPlus = isCompact();
  const menuItems = (
    <>
                <button
                  className="menu-item"
                  onClick={() => {
                    setPlusOpen(false);
                    fileRef.current?.click();
                  }}
                >
                  <IconPaperclip size={17} /> {t("addPhoto")}
                </button>
                <div className="menu-sep" />
                <button className="menu-item" onClick={() => (paidOnly ? toPlans() : set({ mode: "image" }), setPlusOpen(false))}>
                  <IconImage size={17} />
                  <span>
                    {t("createImage")}
                    {paidOnly && <span className="plan-pill">{t("plusBadge")}</span>}
                    {pricing && <span className="desc">{t("imageCost", { n: pricing.imageCreditCost })}</span>}
                  </span>
                  {opts.mode === "image" && <IconCheck size={16} className="check" />}
                </button>
                <button className="menu-item" onClick={() => (paidOnly ? toPlans() : set({ mode: "video" }), setPlusOpen(false))}>
                  <IconVideo size={17} />
                  <span>
                    {t("createVideo")}
                    {paidOnly && <span className="plan-pill">{t("plusBadge")}</span>}
                    {pricing && <span className="desc">{t("imageCost", { n: pricing.videoCreditCost })}</span>}
                  </span>
                  {opts.mode === "video" && <IconCheck size={16} className="check" />}
                </button>
                {config?.engines?.music !== false && (
                  <button className="menu-item" onClick={() => (paidOnly ? toPlans() : set({ mode: "music" }), setPlusOpen(false))}>
                    <IconMusic size={17} />
                    <span>
                      {t("createMusic")}
                      {paidOnly && <span className="plan-pill">{t("plusBadge")}</span>}
                      {pricing?.musicCreditCost ? <span className="desc">{t("imageCost", { n: pricing.musicCreditCost })}</span> : null}
                    </span>
                    {opts.mode === "music" && <IconCheck size={16} className="check" />}
                  </button>
                )}
                <div className="menu-sep" />
                <div className="menu-label">{t("tools")}</div>
                {(
                  [
                    // web search + Python run by themselves now (server AUTO TOOLS) — only deep research stays a choice
                    ["research", IconGlobe, t("researchDeep"), t("researchDeepDesc2")],
                    ["code", IconCode, t("code"), t("codeDesc")],
                  ] as const
                ).map(([key, Icon, label, desc]) => (
                  <button
                    key={key}
                    className="menu-item"
                    onClick={() => (key === "code" && paidOnly ? (toPlans(), setPlusOpen(false)) : set({ mode: "chat", [key]: !opts[key] }))}
                  >
                    <Icon size={17} />
                    <span>
                      {label}
                      {key === "code" && paidOnly && <span className="plan-pill">{t("plusBadge")}</span>}
                      <span className="desc">{desc}</span>
                    </span>
                    {opts[key] && <IconCheck size={16} className="check" />}
                  </button>
                ))}
    </>
  );

  return (
    <div className="composer-wrap">
      <div
        className={`composer${drag ? " drag" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onPointerDownCapture={(e) => {
          if ((e.target as HTMLElement).closest(".narr-tog, textarea")) setExtras(true);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          addFile(e.dataTransfer.files?.[0]);
        }}
      >
        {extras && (opts.mode === "image" || opts.mode === "video" || opts.mode === "music") && (
          <div className="cm-extras" ref={extrasSwipe}>
            <span className="sd-grip" aria-hidden="true" />
            {(opts.mode === "image" || opts.mode === "video") && <CastRow />}
            {opts.mode === "video" && <NarrPanel inComposer />}
            {opts.mode === "music" && <MusicPanel topic={text} inComposer />}
          </div>
        )}
        {attachment && (
          <div className="composer-attachments">
            <div className={`attachment${attachment.kind === "file" ? " file" : ""}`}>
              {attachment.kind === "image" ? (
                <img src={attachment.preview} alt="" />
              ) : (
                <FileChip name={attachment.name} mime={attachment.mimeType} />
              )}
              <button onClick={() => setAttachment(null)} aria-label={t("delete")}>
                <IconX size={12} />
              </button>
            </div>
          </div>
        )}

        <textarea
          ref={taRef}
          rows={1}
          value={text}
          placeholder={placeholder}
          onChange={(e) => setText(e.target.value)}
          onFocus={() => setExtras(true)}
          onPaste={(e) => {
            const file = [...e.clipboardData.files].find((f) => f.type.startsWith("image/"));
            if (file) {
              e.preventDefault();
              addFile(file);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !isTouch()) {
              e.preventDefault();
              submit();
            }
          }}
        />

        <div className="composer-bar">
          <div className="pop-anchor" ref={plusRef}>
            <button className="round-btn" onClick={() => setPlusOpen((o) => !o)} aria-label={t("attachMenu")}>
              <IconPlus size={18} />
            </button>
            {plusOpen && !compactPlus && <div className="popover up left">{menuItems}</div>}
            {plusOpen && compactPlus && (
              <PlusSheet
                onClose={() => setPlusOpen(false)}
                onFile={(f) => {
                  setPlusOpen(false);
                  void addFile(f);
                }}
              >
                {menuItems}
              </PlusSheet>
            )}
            <input
              ref={fileRef}
              type="file"
              accept={FILE_ACCEPT}
              hidden
              onChange={(e) => {
                addFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </div>

          <div className="grow">
            {opts.mode === "image" && (
              <span className="tag">
                <IconImage size={14} /> <span className="tag-label">{t("createImage")}</span>
                <select value={opts.aspectRatio} onChange={(e) => set({ aspectRatio: e.target.value })} aria-label={t("aspect")}>
                  {["1:1", "16:9", "9:16", "4:3", "3:4"].map((a) => (
                    <option key={a}>{a}</option>
                  ))}
                </select>
                <button onClick={() => set({ mode: "chat" })} aria-label={t("close")}>
                  <IconX size={14} />
                </button>
              </span>
            )}
            {opts.mode === "video" && (
              <span className="tag">
                <IconVideo size={14} /> <span className="tag-label">{t("createVideo")}</span>
                {/* visible toggles (a hidden select read as "no 10 s") — tap switches the value */}
                <button type="button" className="tag-tog" aria-label={t("aspect")} onClick={() => set({ videoAspect: opts.videoAspect === "16:9" ? "9:16" : "16:9" })}>
                  {opts.videoAspect}
                </button>
                <button type="button" className="tag-tog" aria-label={t("duration")} onClick={() => set({ duration: opts.duration === "10s" ? "5s" : "10s" })}>
                  {opts.duration}
                  {videoCost ? ` · ${opts.duration === "10s" ? videoCost * 2 : videoCost}` : ""}
                </button>
                <button type="button" className="tag-tog" aria-label={t("videoSound")} onClick={() => set({ videoSound: opts.videoSound === "music" ? "ambient" : "music" })}>
                  <span className="tog-long">{opts.videoSound === "music" ? t("soundMusic") : t("soundAmbient")}</span>
                  <span className="tog-short">{opts.videoSound === "music" ? t("soundShortMusic") : t("soundShortAmbient")}</span>
                </button>
                <NarrToggle short />
                <select className="engine-sel" value={opts.videoEngine} onChange={(e) => set({ videoEngine: e.target.value })} aria-label={t("engine")}>
                  <option value="auto">{t("engineAuto")}{pricing ? ` · ${pricing.videoCreditCost}` : ""}</option>
                  {config?.runwayVideo && (
                    <option value="runway">Runway Gen-4.5{pricing?.runwayVideoCreditCost ? ` · ${pricing.runwayVideoCreditCost}` : ` · ${t("strongest")}`}</option>
                  )}
                  <option value="cinema">Cinema 1080p{pricing ? ` · ${pricing.cinemaVideoCreditCost ?? pricing.videoCreditCost}` : ""}</option>
                  <option value="motion">Motion</option>
                  <option value="fast">Fast 720p</option>
                </select>
                <button onClick={() => set({ mode: "chat" })} aria-label={t("close")}>
                  <IconX size={14} />
                </button>
              </span>
            )}
            {opts.mode === "music" && (
              <span className="tag">
                <IconMusic size={14} /> <span className="tag-label">{t("createMusic")}</span>
                <button type="button" className="tag-tog" onClick={() => setExtras((x) => !x)} aria-label={t("musicStyle")}>
                  {t(STYLE_KEY[music.style])} · {music.instrumental ? t("mvInstrumental") : t(VOICE_KEY[music.voice])}
                </button>
                <button onClick={() => set({ mode: "chat" })} aria-label={t("close")}>
                  <IconX size={14} />
                </button>
              </span>
            )}
            {opts.mode === "chat" &&
              (
                [
                  ["research", IconGlobe, t("researchDeep")],
                  ["analyze", IconChart, t("analyze")],
                  ["code", IconCode, t("code")],
                ] as const
              )
                .filter(([k]) => opts[k])
                .map(([key, Icon, label]) => (
                  <span className="tag" key={key}>
                    <Icon size={14} /> {label}
                    <button onClick={() => set({ [key]: false })} aria-label={t("turnOff")}>
                      <IconX size={14} />
                    </button>
                  </span>
                ))}
          </div>

          {opts.mode === "chat" && !opts.code && (
            <button className="model-btn" onClick={() => setModelOpen(true)}>
              {opts.model === "flex-pro"
                ? t("modelPro")
                : config?.partnerModels?.find((m) => m.key === opts.model)?.label ?? t("modelFlash")}
              {opts.effort !== "balanced" && <span className="model-effort">· {t(EFFORT_LABEL[opts.effort])}</span>}
              {style !== "normal" && <span className="model-effort">· {t(STYLE_LABEL[style])}</span>}
              <IconChevronDown size={14} />
            </button>
          )}
          {modelOpen && (
            <ModelSheet
              opts={opts}
              locked={!!user && !user.isAdmin && user.plan === "free"}
              onChange={(patch) => set(patch)}
              onClose={() => setModelOpen(false)}
            />
          )}

          {!busy && (
            <button
              className={`icon-btn mic-btn${dictation !== "idle" ? " on" : ""}`}
              onClick={toggleDictation}
              aria-label={t("dictate")}
              title={t("dictate")}
              disabled={dictation === "processing"}
            >
              {dictation === "processing" ? <span className="spinner xs" /> : <IconMic size={18} />}
            </button>
          )}
          {busy ? (
            <button className="send-btn" onClick={onStop} aria-label={t("stop")}>
              <IconStop size={16} />
            </button>
          ) : canSend || opts.mode !== "chat" || config?.engines?.voice === false ? (
            <button className="send-btn" onClick={submit} disabled={!canSend} aria-label={t("send")}>
              <IconArrowUp size={18} />
            </button>
          ) : (
            <button className="send-btn" onClick={onVoice} aria-label={t("voice")} title={t("voice")}>
              <IconWave size={18} />
            </button>
          )}
        </div>
      </div>
      {hasMessages && <div className="disclaimer">{t("disclaimer")}</div>}
    </div>
  );
}

/** Compact file card used in the composer and in sent messages. */
export function FileChip({ name, mime, href }: { name: string; mime?: string; href?: string }) {
  const ext = (name.split(".").pop() || "").toUpperCase().slice(0, 4) || (mime === "application/pdf" ? "PDF" : "TXT");
  const inner = (
    <>
      <span className={`file-badge${ext === "PDF" ? " pdf" : ""}`}>{ext}</span>
      <span className="file-name">{name}</span>
    </>
  );
  return href ? (
    <a
      className="file-chip"
      href={href}
      target="_blank"
      rel="noreferrer"
      onClick={(e) => {
        e.preventDefault();
        openViewer({ url: href, name, mime });
      }}
    >
      {inner}
    </a>
  ) : (
    <span className="file-chip">{inner}</span>
  );
}

const STYLE_LABEL = { normal: "styleNormal", concise: "styleConcise", detailed: "styleDetailed", formal: "styleFormal", simple: "styleSimple" } as const;
const EFFORT_LABEL = { fast: "effortFast", balanced: "effortBalanced", deep: "effortDeep", max: "effortMax" } as const;

/** Claude-style model picker: models + "effort" (thinking depth). Bottom sheet on phones, dialog on desktop. */
function ModelSheet({
  opts,
  locked,
  onChange,
  onClose,
}: {
  opts: ComposerOptions;
  locked: boolean;
  onChange: (patch: Partial<ComposerOptions>) => void;
  onClose: () => void;
}) {
  const { t, config, lang, user } = useApp();
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  // 5th item = the lowest plan that has the model, shown as a tag on every row (owner 2026-12-21: "make it clear where each runs").
  const models: Array<readonly [string, string, string, boolean, "free" | "plus" | "pro"]> = [
    ["flex-flash", t("modelFlash"), t("modelFlashDesc"), false, "free"],
    ["flex-pro", t("modelPro"), t("modelProDesc"), locked, "plus"],
    // Partner models appear only when the admin enabled them; paid plans only.
    ...(config?.partnerModels ?? []).map(
      (m) =>
        [
          m.key,
          m.label,
          (lang === "az" ? m.desc.az : fromEn(m.desc.en, lang)).replace(/\s*·\s*Pro\s*$/, ""),
          locked || (!!m.proOnly && !!user && !user.isAdmin && user.plan !== "pro" && user.plan !== "max" && user.plan !== "ultra"),
          m.proOnly ? "pro" : "plus",
        ] as const
    ),
  ];
  const tierLabel = { free: t("tierFree"), plus: t("tierPlus"), pro: t("tierPro") } as const;
  // One flat list, cheapest → strongest (owner 2026-12-21: "they are all models — no 'More models' group").
  const ORDER = ["flex-flash", "flex-pro", "claude-haiku", "claude-sonnet", "claude-opus", "claude-fable", "gpt"];
  const rank = (k: string) => (ORDER.includes(k) ? ORDER.indexOf(k) : ORDER.length - 0.5);
  const sortedModels = [...models].sort((a, b) => rank(a[0]) - rank(b[0]));
  const modelRow = ([key, label, desc, lock, tier]: (typeof models)[number], sub = false) => (
    <button key={key} className={`sheet-row${sub ? " sheet-sub" : ""}`} onClick={() => (lock ? goPlans(tier === "pro" ? "pro" : "plus") : (onChange({ model: key }), onClose()))}>
      <span className="sheet-text">
        <span className="sheet-title">
          {label}
          <span className={`tier-tag tier-${tier}${lock ? " locked" : ""}`}>{tierLabel[tier]}</span>
        </span>
        <span className="sheet-desc">{desc}</span>
      </span>
      {opts.model === key && <IconCheck size={20} className="check" />}
    </button>
  );
  const efforts = [
    ["fast", "effortFastDesc", false],
    ["balanced", "effortBalancedDesc", false],
    ["deep", "effortDeepDesc", locked],
    ["max", "effortMaxDesc", locked],
  ] as const;
  const goPlans = (plan: "plus" | "pro" = "plus") => {
    onClose();
    try {
      sessionStorage.setItem("flex.planFocus", plan);
    } catch {
      /* private mode */
    }
    location.hash = "#/settings/credits";
  };
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={t("modelSheetTitle")} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="sheet-head">
          <button className="icon-btn sheet-x" onClick={onClose} aria-label={t("close")}>
            <IconX size={18} />
          </button>
          <h3>{t("modelSheetTitle")}</h3>
        </div>
        <div className="sheet-group">
          {sortedModels.map((m) => modelRow(m))}
        </div>
        <div className="sheet-label">{t("effort")}</div>
        <div className="sheet-group">
          {efforts.map(([key, desc, lock]) => (
            <button key={key} className="sheet-row" onClick={() => (lock ? goPlans("plus") : onChange({ effort: key }))}>
              <span className="sheet-text">
                <span className="sheet-title">
                  {t(EFFORT_LABEL[key])}
                  {key === "balanced" && <span className="rec-pill">{t("recommended")}</span>}
                  {lock && <span className="plan-pill">{t("plusBadge")}</span>}
                </span>
                <span className="sheet-desc">{t(desc)}</span>
              </span>
              {opts.effort === key && <IconCheck size={20} className="check" />}
            </button>
          ))}
        </div>
        <StylePicker />
      </div>
    </div>
  );
}

/** Answer style (like Claude's "Styles"): saved on the device and sent with every message. */
function StylePicker() {
  const { t } = useApp();
  const [style, set] = useState<AnswerStyle>(getStyle);
  const items: Array<[AnswerStyle, TKey, TKey]> = [
    ["normal", "styleNormal", "styleNormalDesc"],
    ["concise", "styleConcise", "styleConciseDesc"],
    ["detailed", "styleDetailed", "styleDetailedDesc"],
    ["formal", "styleFormal", "styleFormalDesc"],
    ["simple", "styleSimple", "styleSimpleDesc"],
  ];
  return (
    <>
      <div className="sheet-label">{t("styleTitle")}</div>
      <div className="style-chips" role="radiogroup" aria-label={t("styleTitle")}>
        {items.map(([key, label, desc]) => (
          <button
            key={key}
            role="radio"
            aria-checked={style === key}
            className={`style-chip${style === key ? " on" : ""}`}
            title={t(desc)}
            onClick={() => {
              set(key);
              setStyle(key);
            }}
          >
            {t(label)}
          </button>
        ))}
      </div>
      <p className="style-desc">{t(items.find((i) => i[0] === style)![2])}</p>
    </>
  );
}
