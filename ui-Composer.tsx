import { startDictation } from "./lib-dictation";
import { useCallback, useEffect, useRef, useState } from "react";
import { FILE_ACCEPT, fileToAttachment } from "./lib-api";
import { useApp, useDismiss } from "./state";
import {
  IconArrowUp,
  IconMic,
  IconBulb,
  IconCheck,
  IconChevronDown,
  IconCode,
  IconGlobe,
  IconImage,
  IconPaperclip,
  IconPlus,
  IconStop,
  IconVideo,
  IconWave,
  IconX,
} from "./ui-Icons";

export type Mode = "chat" | "image" | "video";
export type ModelKey = "flex-flash" | "flex-pro";

export interface ComposerOptions {
  mode: Mode;
  model: ModelKey;
  think: boolean;
  research: boolean;
  code: boolean;
  aspectRatio: string;
  videoAspect: string;
  duration: string;
  videoEngine: string;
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
  hasMessages: boolean;
  onSend: (text: string, attachment: Attachment | null) => void;
  onStop: () => void;
  onVoice: () => void;
  autoFocus?: boolean;
  prefill?: { text: string; n: number } | null;
}

const isTouch = () => typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;

export function Composer({ opts, setOpts, busy, hasMessages, onSend, onStop, onVoice, autoFocus, prefill }: Props) {
  const { t, config, toast, user, lang } = useApp();
  const [text, setText] = useState("");
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [plusOpen, setPlusOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [drag, setDrag] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const plusRef = useDismiss(plusOpen, useCallback(() => setPlusOpen(false), []));
  const modelRef = useDismiss(modelOpen, useCallback(() => setModelOpen(false), []));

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

  const canSend = !busy && (text.trim().length > 0 || (opts.mode === "chat" && !!attachment));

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
    onSend(text.trim(), attachment);
    setText("");
    setAttachment(null);
  };

  const set = (patch: Partial<ComposerOptions>) => setOpts((o) => ({ ...o, ...patch }));
  const placeholder =
    opts.mode === "image" ? t("placeholderImage") : opts.mode === "video" ? t("placeholderVideo") : hasMessages ? t("placeholderReply") : t("placeholder");

  const pricing = config?.pricing;
  const videoCost = pricing ? (opts.videoEngine === "runway" ? pricing.runwayVideoCreditCost ?? pricing.videoCreditCost : pricing.videoCreditCost) : 0;

  return (
    <div className="composer-wrap">
      <div
        className={`composer${drag ? " drag" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          addFile(e.dataTransfer.files?.[0]);
        }}
      >
        {attachment && (
          <div className="composer-attachments">
            <div className={`attachment${attachment.kind === "file" ? " file" : ""}`}>
              {attachment.kind === "image" ? (
                <img src={attachment.preview} alt="" />
              ) : (
                <FileChip name={attachment.name} mime={attachment.mimeType} />
              )}
              <button onClick={() => setAttachment(null)} aria-label="Sil">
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
            <button className="round-btn" onClick={() => setPlusOpen((o) => !o)} aria-label="Əlavələr">
              <IconPlus size={18} />
            </button>
            {plusOpen && (
              <div className="popover up left">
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
                <button className="menu-item" onClick={() => (set({ mode: "image" }), setPlusOpen(false))}>
                  <IconImage size={17} />
                  <span>
                    {t("createImage")}
                    {pricing && <span className="desc">{t("imageCost", { n: pricing.imageCreditCost })}</span>}
                  </span>
                  {opts.mode === "image" && <IconCheck size={16} className="check" />}
                </button>
                <button className="menu-item" onClick={() => (set({ mode: "video" }), setPlusOpen(false))}>
                  <IconVideo size={17} />
                  <span>
                    {t("createVideo")}
                    {pricing && <span className="desc">{t("imageCost", { n: pricing.videoCreditCost })}</span>}
                  </span>
                  {opts.mode === "video" && <IconCheck size={16} className="check" />}
                </button>
                <div className="menu-sep" />
                <div className="menu-label">{t("tools")}</div>
                {(
                  [
                    ["think", IconBulb, t("think"), t("thinkDesc")],
                    ["research", IconGlobe, t("research"), t("researchDesc")],
                    ["code", IconCode, t("code"), t("codeDesc")],
                  ] as const
                ).map(([key, Icon, label, desc]) => (
                  <button key={key} className="menu-item" onClick={() => set({ mode: "chat", [key]: !opts[key] })}>
                    <Icon size={17} />
                    <span>
                      {label}
                      <span className="desc">{desc}</span>
                    </span>
                    {opts[key] && <IconCheck size={16} className="check" />}
                  </button>
                ))}
              </div>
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
                <IconImage size={14} /> {t("createImage")}
                <select value={opts.aspectRatio} onChange={(e) => set({ aspectRatio: e.target.value })} aria-label={t("aspect")}>
                  {["1:1", "16:9", "9:16", "4:3", "3:4"].map((a) => (
                    <option key={a}>{a}</option>
                  ))}
                </select>
                <button onClick={() => set({ mode: "chat" })} aria-label="Bağla">
                  <IconX size={14} />
                </button>
              </span>
            )}
            {opts.mode === "video" && (
              <span className="tag">
                <IconVideo size={14} /> {t("createVideo")}
                <select value={opts.videoAspect} onChange={(e) => set({ videoAspect: e.target.value })} aria-label={t("aspect")}>
                  <option>16:9</option>
                  <option>9:16</option>
                </select>
                <select value={opts.duration} onChange={(e) => set({ duration: e.target.value })} aria-label={t("duration")}>
                  <option value="5s">5s{videoCost ? ` · ${videoCost}` : ""}</option>
                  <option value="10s">10s{videoCost ? ` · ${videoCost * 2}` : ""}</option>
                </select>
                <select value={opts.videoEngine} onChange={(e) => set({ videoEngine: e.target.value })} aria-label={t("engine")}>
                  {config?.runwayVideo && (
                    <option value="runway">Runway Gen-4.5{pricing?.runwayVideoCreditCost ? ` · ${pricing.runwayVideoCreditCost}` : " · ən güclü"}</option>
                  )}
                  <option value="cinema">Cinema 1080p{pricing ? ` · ${pricing.videoCreditCost}` : ""}</option>
                  <option value="motion">Motion</option>
                  <option value="fast">Fast 720p</option>
                </select>
                <button onClick={() => set({ mode: "chat" })} aria-label="Bağla">
                  <IconX size={14} />
                </button>
              </span>
            )}
            {opts.mode === "chat" &&
              (
                [
                  ["think", IconBulb, t("think")],
                  ["research", IconGlobe, t("research")],
                  ["code", IconCode, t("code")],
                ] as const
              )
                .filter(([k]) => opts[k])
                .map(([key, Icon, label]) => (
                  <span className="tag" key={key}>
                    <Icon size={14} /> {label}
                    <button onClick={() => set({ [key]: false })} aria-label="Söndür">
                      <IconX size={14} />
                    </button>
                  </span>
                ))}
          </div>

          {opts.mode === "chat" && !opts.code && (
            <div className="pop-anchor" ref={modelRef}>
              <button className="model-btn" onClick={() => setModelOpen((o) => !o)}>
                {opts.model === "flex-pro" ? t("modelPro") : t("modelFlash")}
                <IconChevronDown size={14} />
              </button>
              {modelOpen && (
                <div className="popover up right">
                  {(
                    [
                      ["flex-flash", t("modelFlash"), t("modelFlashDesc")],
                      ["flex-pro", t("modelPro"), t("modelProDesc")],
                    ] as const
                  ).map(([key, label, desc]) => (
                    <button
                      key={key}
                      className="menu-item"
                      onClick={() => {
                        set({ model: key });
                        setModelOpen(false);
                      }}
                    >
                      <span>
                        {label}
                        {key === "flex-pro" && user && !user.isAdmin && user.plan === "free" && <span className="plan-pill">{t("plusBadge")}</span>}
                        <span className="desc">{desc}</span>
                      </span>
                      {opts.model === key && <IconCheck size={16} className="check" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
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
    <a className="file-chip" href={href} target="_blank" rel="noreferrer">
      {inner}
    </a>
  ) : (
    <span className="file-chip">{inner}</span>
  );
}
