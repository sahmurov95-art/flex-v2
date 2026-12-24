/**
 * Narrator with the prompt (owner 2026-12-24 'videoda nə danışacaq — yer qoy, səs seçimi də; söhbətdə də olsun'):
 * the switch, the words (empty = Flex writes them), the 8 voices (4 female, 4 male) and subtitles. Same choice in the
 * Explore video box and the chat composer (store in lib-voiceover); Chat sends it with the next video.
 */
import { useSyncExternalStore } from "react";
import { useSwipeDown } from "./lib-swipedown";
import { getNarr, setNarr, subscribeNarr, VO_CREDITS, VO_VOICES } from "./lib-voiceover";
import { useApp } from "./state";
import { IconCheck, IconMic } from "./ui-Icons";

export function useNarr() {
  return useSyncExternalStore(subscribeNarr, getNarr, getNarr);
}

/** The on/off chip (Explore: full label; composer tag row: short). */
export function NarrToggle({ short }: { short?: boolean }) {
  const { t } = useApp();
  const n = useNarr();
  return (
    <button type="button" className={`${short ? "tag-tog narr-tog" : "chip ex-narr-toggle"}${n.on ? " on" : ""}`} aria-pressed={n.on} onClick={() => setNarr({ on: !n.on })}>
      {n.on ? <IconCheck size={13} /> : <IconMic size={short ? 13 : 14} />} {short ? t("narrShort") : t("exNarr")}
      {!short && <span className="ex-narr-cost">+{VO_CREDITS}</span>}
    </button>
  );
}

/** Words + voices + subtitles; shown only while the narrator is on. */
export function NarrPanel({ inComposer }: { inComposer?: boolean }) {
  const { t } = useApp();
  const n = useNarr();
  // on Explore the box closes by pulling its handle down (in the composer the whole extras panel folds instead)
  const swipe = useSwipeDown(() => setNarr({ on: false }), { grip: true });
  if (!n.on) return null;
  return (
    <div className={`ex-narr on${inComposer ? " in-composer" : " sd-panel"}`} ref={inComposer ? undefined : swipe}>
      {!inComposer && <span className="sd-grip" aria-hidden="true" />}
      {inComposer && (
        <div className="narr-head">
          <span>
            <IconMic size={14} /> {t("exNarr")} <em>+{VO_CREDITS}</em>
          </span>
        </div>
      )}
      <textarea className="ex-narr-text" rows={inComposer ? 2 : 3} maxLength={1200} value={n.text} placeholder={t("exNarrPh")} onChange={(e) => setNarr({ text: e.target.value })} />
      <div className="vo-voices">
        {VO_VOICES.map(([id, name], i) => (
          <span key={id} className="vo-item">
            {(i === 0 || i === 4) && <span className="vo-g">{t(i === 0 ? "voFemale" : "voMale")}</span>}
            <button type="button" className={`chip${n.voice === id ? " on" : ""}`} aria-pressed={n.voice === id} onClick={() => setNarr({ voice: id })}>
              {name}
            </button>
          </span>
        ))}
      </div>
      <div className="narr-foot">
        <button type="button" className={`chip${n.subs ? " on" : ""}`} aria-pressed={n.subs} onClick={() => setNarr({ subs: !n.subs })}>
          {n.subs ? <IconCheck size={13} /> : null} {t("voSubs")}
        </button>
        {!inComposer && <p className="ex-narr-note">{t("exNarrNote")}</p>}
      </div>
    </div>
  );
}
