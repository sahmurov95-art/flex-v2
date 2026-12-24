/**
 * Explore / home page (owner 2026-12-22 'main page like fal, in our design'): a big prompt box over a violet glow,
 * tool icons, category tabs with ready ideas and real Flex results (showcase), a "new" promo card, plans and shortcut
 * tiles. The same page is the public landing top (signed out → prompt is kept and sign-up opens) and the signed-in
 * home (#/explore; swipe right → chat, swipe left in an empty chat → here).
 */
import { useEffect, useRef, useState } from "react";
import type { TKey } from "./lib-i18n";
import { useApp } from "./state";
import { api } from "./lib-api";
import { copyText } from "./lib-ux";
import { FlexMark } from "./ui-Logo";
import { IconBookmark, IconArrowUp, IconStar, IconChat, IconCode, IconFile, IconFolder, IconGrid, IconImage, IconMic, IconSparkle, IconVideo, IconZap } from "./ui-Icons";
import { FeatureToggle, reloadShowcase, useShowcase } from "./ui-Showcase";
import { InlineVideo } from "./ui-InlineVideo";
import { cachedLibrary, loadLibrary } from "./lib-chatcache";
import { Viewer, type LibraryItem } from "./ui-Library";
import { Feed, ShareFeedChip, type FeedPost } from "./ui-Feed";
import { prefetchLent } from "./ui-Lent";
import { CastRow } from "./ui-Cast";
import { IconChat as IconCm, IconCheck, IconChevronRight, IconCopy, IconHeart, IconPlay } from "./ui-Icons";
import { VO_CREDITS, VO_VOICES, voLang } from "./lib-voiceover";

export type ExploreMode = "chat" | "image" | "video" | "code";

interface Idea {
  t: TKey;
  p: TKey;
  kind: ExploreMode;
  hue: number;
}
const IDEAS: Record<string, Idea[]> = {
  popular: [
    { t: "exC16t", p: "exC16p", kind: "video", hue: 290 },
    { t: "exC14t", p: "exC14p", kind: "video", hue: 355 },
    { t: "exC1t", p: "exC1p", kind: "video", hue: 265 },
    { t: "exC3t", p: "exC3p", kind: "image", hue: 12 },
    { t: "exC2t", p: "exC2p", kind: "image", hue: 200 },
    { t: "exC10t", p: "exC10p", kind: "video", hue: 30 },
    { t: "exC4t", p: "exC4p", kind: "code", hue: 150 },
  ],
  ads: [
    { t: "exC5t", p: "exC5p", kind: "video", hue: 28 },
    { t: "exC6t", p: "exC6p", kind: "video", hue: 340 },
    { t: "exC2t", p: "exC2p", kind: "image", hue: 200 },
    { t: "exC7t", p: "exC7p", kind: "image", hue: 38 },
  ],
  fashion: [
    { t: "exC16t", p: "exC16p", kind: "video", hue: 290 },
    { t: "exC8t", p: "exC8p", kind: "image", hue: 280 },
    { t: "exC9t", p: "exC9p", kind: "video", hue: 22 },
    { t: "exC3t", p: "exC3p", kind: "image", hue: 12 },
  ],
  cars: [
    { t: "exC14t", p: "exC14p", kind: "video", hue: 355 },
    { t: "exC15t", p: "exC15p", kind: "video", hue: 40 },
  ],
  nature: [
    { t: "exC10t", p: "exC10p", kind: "video", hue: 30 },
    { t: "exC11t", p: "exC11p", kind: "image", hue: 20 },
    { t: "exC13t", p: "exC13p", kind: "video", hue: 205 },
  ],
  chars: [
    { t: "exC12t", p: "exC12p", kind: "image", hue: 45 },
    { t: "exC13t", p: "exC13p", kind: "video", hue: 205 },
  ],
};
const TABS: Array<[string, TKey]> = [
  ["popular", "exTabPopular"],
  ["ads", "exTabAds"],
  ["fashion", "exTabFashion"],
  ["cars", "exTabCars"],
  ["nature", "exTabNature"],
  ["chars", "exTabChars"],
];
const KIND_ICON = { chat: IconChat, image: IconImage, video: IconVideo, code: IconCode } as const;
const KIND_LABEL: Record<ExploreMode, TKey> = { chat: "exModeAuto", image: "exModeImage", video: "exModeVideo", code: "exModeCode" };

export function ExploreHome({
  loggedIn,
  onStart,
  onNavigate,
}: {
  loggedIn: boolean;
  /** Send the prompt: signed in → a new chat in that mode; signed out → keep it and open sign-up. */
  onStart: (text: string, mode: ExploreMode, opts?: Record<string, string>) => void;
  /** Open a screen (signed out: sign-up). */
  onNavigate: (path: string) => void;
}) {
  const { t, user, toast, config, lang } = useApp();
  const [seedBusy, setSeedBusy] = useState(false);
  const [text, setText] = useState("");
  const [mode, setMode] = useState<ExploreMode>("chat");
  const [tab, setTab] = useState("popular");
  // Image / video settings, carried to the chat (same as the chat composer's).
  const [imgAspect, setImgAspect] = useState("1:1");
  const [vidAspect, setVidAspect] = useState("16:9");
  const [vidLen, setVidLen] = useState("5s");
  const [vidSound, setVidSound] = useState<"music" | "ambient">(() => {
    try {
      return localStorage.getItem("flex.videoSound") === "ambient" ? "ambient" : "music";
    } catch {
      return "music";
    }
  });
  // Narrator with the prompt (owner 2026-12-24 'videoda nə danışacaq — yer qoy, səs seçimi də olsun'):
  // empty text = Flex writes it from the prompt after the clip is made; voice / subtitles remembered like the video card's.
  const ls = (k: string, d: string) => {
    try {
      return localStorage.getItem(k) ?? d;
    } catch {
      return d;
    }
  };
  const lsSet = (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* ignore */
    }
  };
  const [narrOn, setNarrOn] = useState(false);
  const [narrText, setNarrText] = useState("");
  const [narrVoice, setNarrVoice] = useState(() => ls("flex.voVoice", "Zephyr"));
  const [narrSubs, setNarrSubs] = useState(() => ls("flex.voSubs", "1") !== "0");
  const videoOpts = (): Record<string, string> => {
    const o: Record<string, string> = { videoAspect: vidAspect, duration: vidLen, videoSound: vidSound };
    if (narrOn) {
      const words = narrText.trim();
      o.narration = JSON.stringify({ text: words, auto: !words, voice: narrVoice, lang: words ? voLang(words, lang) : lang, subtitles: narrSubs, keepAudio: true });
    }
    return o;
  };
  const paste = async () => {
    try {
      const v = await navigator.clipboard.readText();
      if (v.trim()) {
        setText(v);
        requestAnimationFrame(() => ta.current?.focus());
        return;
      }
    } catch {
      /* not allowed — fall back to the field's own Paste */
    }
    ta.current?.focus();
    toast(t("exPasteHint"));
  };
  const ta = useRef<HTMLTextAreaElement>(null);
  const showcase = useShowcase();
  // Your own images/videos ('Mənimkilər' tab — replaces the separate Library screen, owner 2026-12-22).
  const [mine, setMine] = useState<LibraryItem[] | null>(() => (loggedIn ? (cachedLibrary() as LibraryItem[] | null) : null));
  const [viewIdx, setViewIdx] = useState<number | null>(null);
  // Real results open full screen (watch with sound); "Use" puts their prompt in the box.
  const [scIdx, setScIdx] = useState<number | null>(null);
  // Videos open in the TikTok-style feed (owner 2026-12-22); images keep the viewer.
  const [feedAt, setFeedAt] = useState<number | null>(null);
  // My saved / liked Lent videos — rows under my own videos in 'Mənimkilər' (owner 2026-12-22 'kaydedilenlər, beğenilenlər')
  const [saved, setSaved] = useState<FeedPost[]>([]);
  const [liked, setLiked] = useState<FeedPost[]>([]);
  const [coll, setColl] = useState<{ list: FeedPost[]; start: number } | null>(null);
  const loadColl = () => {
    if (!loggedIn) return;
    void api<{ items: FeedPost[] }>("/feed/collection?kind=saved").then((r) => setSaved(r.items)).catch(() => {});
    void api<{ items: FeedPost[] }>("/feed/collection?kind=liked").then((r) => setLiked(r.items)).catch(() => {});
  };
  // Admin: users' shares waiting for review.
  const [pending, setPending] = useState<Array<{ message_id: string; media_url: string; prompt: string; author: string | null }>>([]);
  const loadPending = () =>
    api<{ items: typeof pending }>("/feed/pending")
      .then((r) => setPending(r.items))
      .catch(() => {});
  // the Lent is one swipe away — fetch its first videos while the user looks at Explore
  useEffect(() => {
    const id = window.setTimeout(prefetchLent, 600);
    return () => window.clearTimeout(id);
  }, []);
  useEffect(() => {
    if (user?.isAdmin) void loadPending();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.isAdmin]);
  const review = async (id: string, approve: boolean) => {
    await api(`/feed/review/${id}`, { method: "POST", body: { approve } }).catch((e) => toast((e as Error).message));
    setPending((x) => x.filter((p) => p.message_id !== id));
    if (approve) void reloadShowcase();
  };
  useEffect(loadColl, [loggedIn]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!loggedIn) return;
    loadLibrary()
      .then((r) => setMine(r as LibraryItem[]))
      .catch(() => setMine((cur) => cur ?? []));
  }, [loggedIn]);
  const plan = (user as { plan?: string } | null)?.plan ?? "free";
  const credits = (user as { credits?: number } | null)?.credits ?? 0;

  const pick = (p: string, kind: ExploreMode) => {
    setText(p);
    setMode(kind);
    requestAnimationFrame(() => {
      ta.current?.focus();
      ta.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  };
  // "İstifadə et" in the Lent → the prompt lands here in video mode
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem("flex.exPrefill");
      if (!raw) return;
      sessionStorage.removeItem("flex.exPrefill");
      const v = JSON.parse(raw) as { text?: string; mode?: ExploreMode };
      if (v.text) pick(v.text, v.mode ?? "video");
    } catch {
      /* ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const submit = () => {
    const v = text.trim();
    if (!v) return ta.current?.focus();
    onStart(v, mode, mode === "image" ? { aspectRatio: imgAspect } : mode === "video" ? videoOpts() : {});
  };

  const tools: Array<[string, typeof IconChat, TKey, string]> = [
    ["lent", IconPlay, "lentTitle", "/lent"],
    ["video", IconVideo, "exModeVideo", ""],
    ["image", IconImage, "exModeImage", ""],
    ["code", IconCode, "exModeCode", ""],
    ["voice", IconMic, "exVoice", "voice"],
    ["docs", IconFile, "exDocs", "/templates"],
    ["tools", IconGrid, "exTools", "/tools"],
    ["base", IconFolder, "exBase", "/base"],
  ];
  const ideas = tab === "mine" ? [] : IDEAS[tab] ?? [];
  const tabs: Array<[string, TKey]> = loggedIn ? [["mine", "exTabMine"], ...TABS] : TABS; // 'Mənimkilər' also holds the Earn card
  // Real results: every featured one on Popular, the rest in their own tab (category set when featured).
  // Popular = EVERY real result, the admin's ★ picks first (owner 2026-12-22 'nə düzəlibsə hamısı orada olsun').
  const made =
    tab === "mine"
      ? []
      : (showcase ?? [])
          .filter((i) => tab === "popular" || i.category === tab)
          .sort((a, b) => Number(Boolean(b.popular)) - Number(Boolean(a.popular)))
          .slice(0, 40);
  const madeVideos = made.filter((x) => x.kind === "video");
  const togglePopular = async (it: { message_id: string; popular?: boolean }) => {
    try {
      await api(`/showcase/by-message/${it.message_id}`, { method: "PATCH", body: { popular: !it.popular } });
      await reloadShowcase();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  return (
    <div className="ex">
      <section className="ex-hero">
        <div className="ex-glow" aria-hidden />
        <h1 className="ex-title">{t("exTitle")}</h1>
        <p className="ex-sub">{t("exSub")}</p>
        <div className="ex-box">
          {mode !== "image" && mode !== "video" && <textarea
            ref={ta}
            value={text}
            placeholder={t("exPlaceholder")}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && matchMedia("(pointer: fine)").matches) {
                e.preventDefault();
                submit();
              }
            }}
          />}
          {!text && mode !== "image" && mode !== "video" && (
            <button type="button" className="ex-paste" onClick={() => void paste()}>
              <IconCopy size={13} /> {t("exPaste")}
            </button>
          )}
          <div className="ex-box-bar">
            <div className="ex-modes" role="tablist">
              {(Object.keys(KIND_LABEL) as ExploreMode[]).map((k) => {
                const I = KIND_ICON[k];
                return (
                  <button key={k} type="button" role="tab" aria-selected={mode === k} className={`ex-mode${mode === k ? " on" : ""}`} onClick={() => setMode(k)}>
                    <I size={14} /> {t(KIND_LABEL[k])}
                  </button>
                );
              })}
            </div>
            <button type="button" className="send-btn ex-send" aria-label={t("send")} disabled={!text.trim()} onClick={submit}>
              <IconArrowUp size={18} />
            </button>
          </div>
          {(mode === "image" || mode === "video") && (
            <div className="ex-opts">
              {/* the prompt sits right here with the settings and the Create button (owner 2026-12-24 'burada yapışdırmaq istəyirəm') */}
              <div className="ex-prompt">
                <div className="ex-prompt-head">
                  <span>{t("exPromptLabel")}</span>
                  <button type="button" className="ex-paste" onClick={() => void paste()}>
                    <IconCopy size={13} /> {t("exPaste")}
                  </button>
                </div>
                <textarea
                  ref={ta}
                  rows={5}
                  value={text}
                  placeholder={t("exPlaceholder")}
                  onChange={(e) => setText(e.target.value)}
                />
              </div>
              {mode === "image" ? (
                <Seg label={t("aspect")} value={imgAspect} options={["1:1", "16:9", "9:16", "4:3", "3:4"].map((a) => [a, a])} onPick={setImgAspect} />
              ) : (
                <>
                  <Seg label={t("aspect")} value={vidAspect} options={[["16:9", "16:9"], ["9:16", "9:16"]]} onPick={setVidAspect} />
                  <Seg label={t("duration")} value={vidLen} options={[["5s", "5s"], ["10s", "10s"]]} onPick={setVidLen} />
                  <Seg
                    label={t("videoSound")}
                    value={vidSound}
                    options={[["music", t("soundMusic")], ["ambient", t("soundAmbient")]]}
                    onPick={(v) => {
                      const s = v === "ambient" ? "ambient" : "music";
                      setVidSound(s);
                      try {
                        localStorage.setItem("flex.videoSound", s);
                      } catch {
                        /* ignore */
                      }
                    }}
                  />
                </>
              )}
              {mode === "video" && loggedIn && (
                <div className={`ex-narr${narrOn ? " on" : ""}`}>
                  <button type="button" className={`chip ex-narr-toggle${narrOn ? " on" : ""}`} aria-pressed={narrOn} onClick={() => setNarrOn(!narrOn)}>
                    {narrOn ? <IconCheck size={13} /> : <IconMic size={14} />} {t("exNarr")}
                    <span className="ex-narr-cost">+{VO_CREDITS}</span>
                  </button>
                  {narrOn && (
                    <>
                      <textarea
                        className="ex-narr-text"
                        rows={3}
                        maxLength={1200}
                        value={narrText}
                        placeholder={t("exNarrPh")}
                        onChange={(e) => setNarrText(e.target.value)}
                      />
                      <div className="vo-voices">
                        {VO_VOICES.map(([id, name]) => (
                          <button
                            key={id}
                            type="button"
                            className={`chip${narrVoice === id ? " on" : ""}`}
                            aria-pressed={narrVoice === id}
                            onClick={() => {
                              setNarrVoice(id);
                              lsSet("flex.voVoice", id);
                            }}
                          >
                            {name}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        className={`chip${narrSubs ? " on" : ""}`}
                        aria-pressed={narrSubs}
                        onClick={() => {
                          setNarrSubs(!narrSubs);
                          lsSet("flex.voSubs", narrSubs ? "0" : "1");
                        }}
                      >
                        {narrSubs ? <IconCheck size={13} /> : null} {t("voSubs")}
                      </button>
                      <p className="ex-narr-note">{t("exNarrNote")}</p>
                    </>
                  )}
                </div>
              )}
              {/* My people right here too (owner 2026-12-23 'şəkil əlavə etmək görmədim') — the pick is saved and used by the chat. */}
              {loggedIn && <CastRow big />}
              {/* Clear way into the chat that makes it (owner 2026-12-22 'knopka qoy, basanda ora düşsün'):
                  with text → sends it there; empty → opens that chat in image/video mode to write there. */}
              <button
                type="button"
                className="btn btn-primary ex-go"
                onClick={() => {
                  if (text.trim()) return submit();
                  onStart("", mode, mode === "image" ? { aspectRatio: imgAspect } : videoOpts());
                }}
              >
                {mode === "video" ? <IconVideo size={17} /> : <IconImage size={17} />} {t(mode === "video" ? "createVideo" : "createImage")}
                {config?.pricing && (
                  <span className="ex-go-cost">
                    {t("imageCost", { n: mode === "video" ? config.pricing.videoCreditCost * (vidLen === "10s" ? 2 : 1) + (narrOn ? VO_CREDITS : 0) : config.pricing.imageCreditCost })}
                  </span>
                )}
              </button>
            </div>
          )}
        </div>
        <div className="ex-meta">
          <IconSparkle size={13} />
          {loggedIn ? (
            <>
              <span>{plan === "free" ? t("tierFree") : plan.charAt(0).toUpperCase() + plan.slice(1)}</span>
              {credits > 0 && <span className="faint">· {t("exCredits", { n: credits })}</span>}
            </>
          ) : (
            <span>{t("exFreeLine")}</span>
          )}
        </div>
      </section>

      <nav className="ex-tools" aria-label="Flex">
        {tools.map(([k, I, label, path]) => (
          <button
            key={k}
            type="button"
            className="ex-tool"
            onClick={() => {
              if (k === "video" || k === "image" || k === "code") {
                setMode(k as ExploreMode);
                ta.current?.focus();
              } else onNavigate(path);
            }}
          >
            <span className="ex-tool-ico">
              <I size={22} />
            </span>
            <span>{t(label)}</span>
          </button>
        ))}
      </nav>

      {user?.isAdmin && showcase && showcase.length < 8 && (
        // Admin only (az): one tap fills the public gallery with real Flex results.
        <div className="ex-seed">
          <div>
            <strong>Kəşf et-i nümunələrlə doldur</strong>
            <p>8 video + 8 şəkil hazır mətnlərlə yaradılıb öz qruplarına düşəcək. fal balansından ≈ $3.3, 15–25 dəqiqə. Hazır olanda bildiriş gələcək.</p>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={seedBusy}
            onClick={async () => {
              setSeedBusy(true);
              try {
                const r = await api<{ started?: boolean; running?: boolean }>("/showcase-seed", { method: "POST" });
                toast(r.running ? "Artıq hazırlanır…" : "Başladı — hazır olanda bildiriş gələcək");
              } catch (e) {
                toast((e as Error).message);
                setSeedBusy(false);
              }
            }}
          >
            {seedBusy ? "Hazırlanır…" : "Başlat"}
          </button>
        </div>
      )}

      {loggedIn && (
        <button type="button" className="ex-lent" onClick={() => onNavigate("/lent")}>
          <span className="ex-lent-ico">
            <IconPlay size={20} />
          </span>
          <span className="ex-lent-txt">
            <strong>{t("lentTitle")}</strong>
            <span>{t("lentSub")}</span>
          </span>
        </button>
      )}
      <div className="ex-tabs" role="tablist">
        {tabs.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={`ex-tab${tab === id ? " on" : ""}`} onClick={() => setTab(id)}>
            {t(label)}
          </button>
        ))}
      </div>

      {user?.isAdmin && pending.length > 0 && (
        <section className="ex-row ex-row-pending">
          <h3 className="ex-row-h">
            <IconVideo size={15} /> {t("feedPendingRow")} ({pending.length})
          </h3>
          <div className="ex-cards">
            {pending.map((p) => (
              <div key={p.message_id} className="ex-card">
                <div className="ex-card-media">
                  <LazyVideo src={p.media_url} />
                </div>
                <div className="ex-card-foot">
                  <span className="ex-card-title">{p.author ? `${p.author}: ` : ""}{p.prompt}</span>
                </div>
                <div className="ex-review">
                  <button type="button" className="chip on" onClick={() => void review(p.message_id, true)}>
                    {t("feedApprove")}
                  </button>
                  <button type="button" className="chip" onClick={() => void review(p.message_id, false)}>
                    {t("feedReject")}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
      {tab === "mine" && loggedIn && (
        <button type="button" className="ex-me" onClick={() => onNavigate("/profile")}>
          <span className="ex-me-av">{user?.avatarUrl ? <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" /> : (user?.name || user?.email || "?").trim().charAt(0).toUpperCase()}</span>
          <span className="ex-me-txt">
            <strong>{t("prTitle")}</strong>
            <span>{t("prCardSub")}</span>
          </span>
          <IconChevronRight size={18} />
        </button>
      )}
      {tab === "mine" && loggedIn && <EarnCard />}
      {/* Videos on top, images below — never mixed (owner 2026-12-22 'şəkil video ayrı, alt-üst olsun') */}
      {(["video", "image", "code"] as const).map((k) => {
        const mineK = tab === "mine" ? (mine ?? []).map((it, idx) => ({ it, idx })).filter((x) => x.it.kind === k) : [];
        const madeK = made.map((it, idx) => ({ it, idx })).filter((x) => x.it.kind === k);
        // idea cards (coloured) only fill a row that has fewer than 3 real results
        const realCount = mineK.length + madeK.length;
        const ideasK = realCount >= 3 ? [] : ideas.filter((c) => (k === "code" ? c.kind !== "video" && c.kind !== "image" : c.kind === k));
        if (!mineK.length && !madeK.length && !ideasK.length) return null;
        const I = k === "video" ? IconVideo : k === "image" ? IconImage : KIND_ICON.code;
        return (
          <section key={k} className={`ex-row ex-row-${k}`}>
            <h3 className="ex-row-h">
              <I size={15} /> {t(k === "video" ? "exRowVideos" : k === "image" ? "exRowImages" : "exRowOther")}
            </h3>
            <div className="ex-cards">
              {mineK.map(({ it, idx }) => (
                <button key={it.id} type="button" className="ex-card" onClick={() => setViewIdx(idx)}>
                  <div className="ex-card-media">
                    {it.kind === "video" ? <LazyVideo src={it.media_url} /> : <img src={it.media_url} alt="" loading="lazy" decoding="async" />}
                    {/* admin: make it public right here (owner 2026-12-22 'təzə menyuda admin üçün düymə') */}
                    {user?.isAdmin && (
                      <span className="ex-feature" onClick={(e) => e.stopPropagation()}>
                        <FeatureToggle messageId={it.id} />
                      </span>
                    )}
                    {/* a customer's own video stays private here; 'Lentdə paylaş' publishes it only if they want (owner 2026-12-22) */}
                    {!user?.isAdmin && it.kind === "video" && (
                      <span className="ex-feature ex-share" onClick={(e) => e.stopPropagation()}>
                        <ShareFeedChip messageId={it.id} />
                      </span>
                    )}
                  </div>
                  <div className="ex-card-foot">
                    <span className="ex-card-title">{it.prompt}</span>
                  </div>
                </button>
              ))}
              {madeK.map(({ it, idx }) => (
                <button
                  key={it.id}
                  type="button"
                  className="ex-card"
                  onClick={() => (it.kind === "video" ? setFeedAt(Math.max(0, madeVideos.indexOf(it))) : setScIdx(idx))}
                >
                  <div className="ex-card-media">
                    {it.kind === "video" ? <LazyVideo src={it.media_url} /> : <img src={it.media_url} alt="" loading="lazy" decoding="async" />}
                    <span className="ex-made">
                      <FlexMark size={12} /> {t("exMade")}
                    </span>
                    {user?.isAdmin && (
                      <span
                        role="button"
                        tabIndex={0}
                        className={`ex-pop${it.popular ? " on" : ""}`}
                        title="Populyarda göstər"
                        onClick={(e) => {
                          e.stopPropagation();
                          void togglePopular(it);
                        }}
                      >
                        <IconStar size={12} /> {it.popular ? "Populyar" : "Populyara"}
                      </span>
                    )}
                  </div>
                  <div className="ex-card-foot">
                    <span className="ex-card-title">{it.prompt}</span>
                    {it.kind === "video" && (
                      <span className="ex-card-stats">
                        {it.author && <em>{it.author}</em>}
                        <IconPlay size={11} /> {(it as { views?: number }).views ?? 0}
                        <IconHeart size={12} /> {it.likes ?? 0}
                        <IconCm size={12} /> {it.comments ?? 0}
                      </span>
                    )}
                  </div>
                </button>
              ))}
              {ideasK.map((c) => {
                const CI = KIND_ICON[c.kind];
                return (
                  <button key={c.t + tab} type="button" className="ex-card" onClick={() => pick(t(c.p), c.kind)}>
                    <div className="ex-card-media ex-art" style={{ ["--h" as string]: String(c.hue) }}>
                      <CI size={34} />
                      <p>{t(c.p)}</p>
                    </div>
                    <div className="ex-card-foot">
                      <span className="ex-card-title">{t(c.t)}</span>
                      <span className="ex-kind">
                        <CI size={13} /> {t(KIND_LABEL[c.kind])}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
      {tab === "mine" &&
        ([
          ["saved", saved, "exRowSaved", IconBookmark],
          ["liked", liked, "exRowLiked", IconHeart],
        ] as const).map(([k, items, label, I]) =>
          items.length ? (
            <section key={k} className="ex-row ex-row-coll">
              <h3 className="ex-row-h">
                <I size={15} /> {t(label)}
              </h3>
              <div className="ex-cards">
                {items.map((it, idx) => (
                  <button key={it.message_id} type="button" className="ex-card" onClick={() => setColl({ list: [...items], start: idx })}>
                    <div className="ex-card-media">
                      <LazyVideo src={it.media_url} />
                    </div>
                    <div className="ex-card-foot">
                      <span className="ex-card-title">{it.prompt}</span>
                      <span className="ex-card-stats">
                        {it.author && <em>{it.author}</em>}
                        <IconHeart size={12} /> {it.likes ?? 0}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          ) : null
        )}

      <section className="ex-promo">
        <span className="ex-promo-tag">{t("exPromoTag")}</span>
        <h2>{t("exPromoTitle")}</h2>
        <p>{t("exPromoText")}</p>
        <button type="button" className="btn btn-primary" onClick={() => pick(t("exC1p"), "video")}>
          {t("exPromoBtn")}
        </button>
      </section>

      {plan !== "ultra" && (
        <section className="ex-plans">
          <span className="ex-plans-ico">
            <IconZap size={18} />
          </span>
          <div>
            <strong>{t("exPlansTitle")}</strong>
            <p>{t("exPlansText2")}</p>
          </div>
          <button type="button" className="btn btn-secondary" onClick={() => onNavigate("/settings/credits")}>
            {t("exPlansBtn")}
          </button>
        </section>
      )}

      <div className="ex-grid">
        {(
          [
            ["/templates", IconFile, "exDocs", "exGridTemplates"],
            ["/base", IconFolder, "exBase", "exGridBase"],
            ["/settings/connectors", IconChat, "exTelegram", "exGridTelegram"],
            ["/tools", IconGrid, "exTools", "exGridTools"],
          ] as Array<[string, typeof IconChat, TKey, TKey]>
        ).map(([path, I, a, b]) => (
          <button key={path} type="button" className="ex-tile" onClick={() => onNavigate(path)}>
            <span className="ex-tile-ico">
              <I size={18} />
            </span>
            <strong>{t(a)}</strong>
            <span>{t(b)}</span>
          </button>
        ))}
      </div>
      {loggedIn && <p className="ex-hint">{t("exSwipeHint")}</p>}
      {scIdx !== null && made[scIdx] && (
        <Viewer
          items={made.map((x) => ({ id: x.id, kind: x.kind, media_url: x.media_url, prompt: x.prompt, conversation_id: x.id, created_at: "" }))}
          index={scIdx}
          onIndex={setScIdx}
          onClose={() => setScIdx(null)}
          onOpenChat={(id) => {
            const it = made.find((x) => x.id === id);
            setScIdx(null);
            if (it) pick(it.prompt, it.kind);
          }}
          labels={{ download: t("download"), openChat: t("exUse") }}
        />
      )}
      {coll && (
        <Feed
          posts={coll.list}
          start={coll.start}
          onClose={() => {
            setColl(null);
            loadColl(); // un-saved / un-liked ones leave the row
          }}
          onUse={(p) => pick(p, "video")}
        />
      )}
      {feedAt !== null && madeVideos.length > 0 && (
        <Feed
          posts={madeVideos}
          start={Math.min(feedAt, madeVideos.length - 1)}
          onClose={() => setFeedAt(null)}
          onUse={(p) => pick(p, "video")}
        />
      )}
      {viewIdx !== null && mine && mine[viewIdx] && (
        <Viewer
          items={mine}
          index={viewIdx}
          onIndex={setViewIdx}
          onClose={() => setViewIdx(null)}
          onOpenChat={(id) => onNavigate(`/c/${id}`)}
          labels={{ download: t("download"), openChat: t("libOpenChat") }}
        />
      )}
    </div>
  );
}

/** Card video that plays only while on screen (several autoplaying videos made phones stutter). */
function LazyVideo({ src }: { src: string }) {
  return <InlineVideo src={src} poster={src.startsWith("/api/media/") ? `${src}/poster?v=2` : undefined} />;
}

/** A labelled row of tappable choices (all options visible — owner: a hidden select read as "no 10 s"). */
function Seg({ label, value, options, onPick }: { label: string; value: string; options: Array<[string, string]>; onPick: (v: string) => void }) {
  return (
    <div className="ex-seg">
      <span className="ex-seg-l">{label}</span>
      <div className="ex-seg-row" role="radiogroup" aria-label={label}>
        {options.map(([v, l]) => (
          <button key={v} type="button" role="radio" aria-checked={value === v} className={`ex-seg-b${value === v ? " on" : ""}`} onClick={() => onPick(v)}>
            {l}
          </button>
        ))}
      </div>
    </div>
  );
}


/** 'Qazan' — invite link + what the creator earned this month (credits only; rules come from the server). */
function EarnCard() {
  const { t, toast } = useApp();
  const [d, setD] = useState<{ code: string; month: number; cap: number; friends: number; on: boolean; rules: { remix: number; views1000: number; referral: number } } | null>(null);
  useEffect(() => {
    void api<NonNullable<typeof d>>("/rewards/me").then(setD).catch(() => {});
  }, []);
  if (!d || !d.on) return null;
  const link = `${location.origin}/?ref=${d.code}`;
  const share = async () => {
    const nav = navigator as Navigator & { share?: (x: object) => Promise<void> };
    if (nav.share) return void nav.share({ title: "Flex", text: t("rwShareText"), url: link }).catch(() => {});
    copyText(link);
    toast(t("rwCopied"));
  };
  const pct = Math.min(100, Math.round((d.month / Math.max(1, d.cap)) * 100));
  return (
    <section className="ex-earn">
      <div className="ex-earn-head">
        <strong>
          <IconSparkle size={15} /> {t("rwTitle")}
        </strong>
        <span>{t("rwMonth").replace("{n}", String(d.month)).replace("{m}", String(d.cap))}</span>
      </div>
      <div className="ex-earn-bar">
        <i style={{ width: `${pct}%` }} />
      </div>
      <ul className="ex-earn-rules">
        <li>{t("rwRuleRemix").replace("{n}", String(d.rules.remix))}</li>
        <li>{t("rwRuleViews").replace("{n}", String(d.rules.views1000))}</li>
        <li>{t("rwRuleRef").replace("{n}", String(d.rules.referral))}</li>
      </ul>
      <div className="ex-earn-foot">
        <button type="button" className="btn btn-primary" onClick={() => void share()}>
          {t("rwInvite")}
        </button>
        <span>{t("rwFriends").replace("{n}", String(d.friends))}</span>
      </div>
      <p className="ex-earn-note">{t("rwNote")}</p>
    </section>
  );
}
