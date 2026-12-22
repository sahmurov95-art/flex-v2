import { mediaAudio } from "./lib-sound";
import { useEffect, useRef, useState } from "react";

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
  const cover = !controls && !!poster;
  const [moving, setMoving] = useState(false);
  const [coverOk, setCoverOk] = useState(true);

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
      { threshold: 0.4 }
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

  const player = (
    <video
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
      onTimeUpdate={cover && !moving ? (e) => e.currentTarget.currentTime > 0.15 && setMoving(true) : undefined}
      onCanPlay={(e) => visible.current && !userTook.current && e.currentTarget.paused && tryPlay(e.currentTarget)}
    />
  );
  if (!cover || !coverOk) return player;
  return (
    <>
      {player}
      <img className={`iv-cover${moving ? " gone" : ""}`} src={poster} alt="" decoding="async" onError={() => setCoverOk(false)} />
    </>
  );
}
