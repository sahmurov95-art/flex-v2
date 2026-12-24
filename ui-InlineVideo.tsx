import { mediaAudio } from "./lib-sound";
import { useEffect, useRef, useState } from "react";
import type { MouseEvent as RMouse, TouchEvent as RTouch } from "react";

/**
 * A video that shows itself (owner 2026-12-22 'video səssiz oynatılsın ki müştəri avto görsün'): the poster shows at
 * once, the video plays muted on a loop while ≥ 40 % on screen and pauses off screen.
 * Smoothness (owner 'titrəmə, donma'): the video file is only attached when the card is near the screen
 * (≤ 800 px away) and DETACHED again when it is far — a long chat with many videos used to keep every one of them
 * loaded in memory/decoders on the iPhone, which froze scrolling. At most MAX_PLAYING play at the same time.
 * React doesn't put `muted` on the element reliably, so it is set by hand — iPhone refuses autoplay otherwise.
 */
const MAX_PLAYING = 4;
const playing = new Set<HTMLVideoElement>();
function tryPlay(v: HTMLVideoElement) {
  if (document.hidden) return;
  if (!playing.has(v) && playing.size >= MAX_PLAYING) return;
  playing.add(v);
  v.play().catch(() => playing.delete(v));
}
/** Mean brightness (0–255) of the frame on screen, from an 8×8 copy; null when it can't be read. */
let probe: CanvasRenderingContext2D | null = null;
function frameLuma(v: HTMLVideoElement): number | null {
  try {
    if (!probe) {
      const c = document.createElement("canvas");
      c.width = c.height = 8;
      probe = c.getContext("2d", { willReadFrequently: true });
    }
    if (!probe || v.readyState < 2) return null;
    probe.drawImage(v, 0, 0, 8, 8);
    const d = probe.getImageData(0, 0, 8, 8).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
    return sum / 64;
  } catch {
    return null;
  }
}
function stop(v: HTMLVideoElement) {
  playing.delete(v);
  if (!v.paused) v.pause();
}

export function InlineVideo({ src, poster, controls, onMeta }: { src: string; poster?: string; controls?: boolean; onMeta?: (v: HTMLVideoElement) => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const userTook = useRef(false);
  const visible = useRef(false);
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  // Never a black card (owner 2026-12-22 'videolar ilk qaralmasın'): iPhone hides the poster the moment play() is
  // called and shows BLACK until the first frame has arrived (long on a slow network, forever in Low Power Mode where
  // autoplay is refused). So cards without controls keep the cover picture as a separate layer on top and only
  // fade it out once real frames are moving.
  // Chat cards (with controls) get the cover too (owner 2026-12-25 'ekrana dartanda qaralır sonra başlayır');
  // it lets taps through (pointer-events none) so iPhone's own controls still work under it.
  const cover = !!poster;
  const [moving, setMoving] = useState(false);
  const [coverOk, setCoverOk] = useState(true);
  const [coverTry, setCoverTry] = useState(0);
  const movingRef = useRef(false);
  movingRef.current = moving;

  // Fade the cover only when a REAL, VISIBLE frame is painted (owner 2026-12-23 'video ilk qaralmasın'): iPhone can
  // report time moving while it still shows black, and many AI clips open on a dark frame. Each presented frame
  // (requestVideoFrameCallback, else timeupdate) is checked on an 8×8 copy during the first 3 s; when the loop jumps
  // back to a dark start the cover comes back over it.
  useEffect(() => {
    const v = ref.current;
    if (!v || !cover) return;
    let id = 0;
    let gone = false;
    // Once a real picture has shown, the cover stays away (until the file is detached): bringing it back for every
    // dark scene or loop start made the card flash between cover and video = the 'trembling' (owner 2026-12-23).
    const check = () => {
      if (movingRef.current) return;
      const t = v.currentTime;
      if (t > 3.2) return setMoving(true);
      if (t < 0.12) return;
      const y = frameLuma(v);
      if (y === null || y >= 22) setMoving(true);
    };
    const rvfc = (v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }).requestVideoFrameCallback;
    if (rvfc) {
      const tick = () => {
        if (gone) return;
        check();
        if (!movingRef.current) id = rvfc.call(v, tick); // stop watching frames once the picture is up

      };
      id = rvfc.call(v, tick);
      return () => {
        gone = true;
        (v as HTMLVideoElement & { cancelVideoFrameCallback?: (n: number) => void }).cancelVideoFrameCallback?.(id);
      };
    }
    v.addEventListener("timeupdate", check);
    return () => v.removeEventListener("timeupdate", check);
  }, [cover, near]);

  useEffect(() => {
    const v = ref.current;
    if (!v || typeof IntersectionObserver === "undefined") return;
    const nearIo = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { rootMargin: "800px" });
    const visIo = new IntersectionObserver(
      ([e]) => {
        visible.current = e.isIntersecting;
        if (userTook.current) return;
        if (e.isIntersecting) tryPlay(v);
        else stop(v);
      },
      // Start a little BEFORE the card scrolls in, so frames are already moving when it shows (owner 2026-12-25
      // 'ekrana yaxın videolar oynasın') — was ≥ 40 % visible, which always showed the start-up black.
      { threshold: 0, rootMargin: "250px 0px" }
    );
    nearIo.observe(v);
    visIo.observe(v);
    const onVis = () => (document.hidden ? stop(v) : visible.current && !userTook.current && tryPlay(v));
    document.addEventListener("visibilitychange", onVis);
    return () => {
      nearIo.disconnect();
      visIo.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      stop(v);
    };
  }, []);

  // attach / detach the file
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    v.muted = true;
    v.defaultMuted = true;
    v.setAttribute("muted", "");
    v.setAttribute("playsinline", "");
    if (near) {
      const url = src.startsWith("blob:") || src.includes("#") ? src : `${src}#t=0.1`;
      if (v.getAttribute("src") !== url) v.setAttribute("src", url);
      if (visible.current && !userTook.current) tryPlay(v);
    } else if (v.getAttribute("src")) {
      stop(v);
      v.removeAttribute("src");
      v.load(); // releases the decoder and the buffered data
      setMoving(false); // the cover comes back over the emptied player
    }
  }, [near, src]);

  // Double tap (phones) / double click (computers) on a chat video = full screen with sound
  // (owner 2026-12-25 'videonun üstünə iki dəfə vuranda bütöv ekran olsun').
  const lastTap = useRef({ t: 0, x: 0, y: 0 });
  const lastFull = useRef(0);
  const goFull = (v: HTMLVideoElement) => {
    if (Date.now() - lastFull.current < 800) return; // touch + the synthetic dblclick after it
    lastFull.current = Date.now();
    userTook.current = true;
    v.muted = false;
    mediaAudio(true);
    const w = v as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
    if (v.paused) void v.play().catch(() => {});
    if (typeof v.requestFullscreen === "function" && !/iPhone|iPod/.test(navigator.userAgent)) {
      v.requestFullscreen().catch(() => w.webkitEnterFullscreen?.());
    } else w.webkitEnterFullscreen?.();
  };
  const fullProps = controls
    ? {
        onTouchEnd: (e: RTouch<HTMLVideoElement>) => {
          const p = e.changedTouches[0];
          if (!p) return;
          const now = Date.now();
          const l = lastTap.current;
          if (now - l.t < 320 && Math.abs(p.clientX - l.x) < 40 && Math.abs(p.clientY - l.y) < 40) {
            lastTap.current = { t: 0, x: 0, y: 0 };
            goFull(e.currentTarget);
          } else lastTap.current = { t: now, x: p.clientX, y: p.clientY };
        },
        onDoubleClick: (e: RMouse<HTMLVideoElement>) => goFull(e.currentTarget),
      }
    : {};

  const player = (
    <video
      {...fullProps}
      ref={ref}
      poster={poster}
      muted
      loop
      playsInline
      preload={poster ? "none" : "metadata"}
      controls={controls}
      onLoadedMetadata={(e) => onMeta?.(e.currentTarget)}
      onVolumeChange={(e) => {
        if (!e.currentTarget.muted) {
          userTook.current = true; // they turned the sound on: leave playback to them
          mediaAudio(true); // and let it be heard even with the silent switch on
        }
      }}
      onPause={(e) => playing.delete(e.currentTarget)}
      onCanPlay={(e) => visible.current && !userTook.current && e.currentTarget.paused && tryPlay(e.currentTarget)}
    />
  );
  if (!cover || !coverOk) return player;
  return (
    <>
      {player}
      <img
        className={`iv-cover${moving ? " gone" : ""}`}
        src={coverTry ? `${poster}${poster!.includes("?") ? "&" : "?"}r=${coverTry}` : poster}
        alt=""
        decoding="async"
        onError={() => (coverTry < 2 ? setTimeout(() => setCoverTry((n) => n + 1), 2500) : setCoverOk(false))}
      />
    </>
  );
}
