import { useEffect, useRef } from "react";

/**
 * A video that shows itself (owner 2026-12-22 'video səssiz oynatılsın ki müştəri avto görsün'): first frame at once
 * (poster + #t=0.1), plays muted on a loop while ≥ 40 % on screen, pauses off screen (saves battery / CPU).
 * React doesn't put `muted` on the element reliably, so it is set by hand — iPhone refuses autoplay otherwise.
 * With `controls` the user can unmute / scrub; autoplay then stops once they take over.
 */
export function InlineVideo({ src, poster, controls, onMeta }: { src: string; poster?: string; controls?: boolean; onMeta?: (v: HTMLVideoElement) => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const userTook = useRef(false);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    v.muted = true;
    v.defaultMuted = true;
    v.setAttribute("muted", "");
    v.setAttribute("playsinline", "");
    if (!("IntersectionObserver" in window)) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (userTook.current) return;
        if (e.isIntersecting) v.play().catch(() => {});
        else v.pause();
      },
      { threshold: 0.4 }
    );
    io.observe(v);
    return () => io.disconnect();
  }, [src]);
  const plain = src.startsWith("blob:") || src.includes("#");
  return (
    <video
      ref={ref}
      src={plain ? src : `${src}#t=0.1`}
      poster={poster}
      muted
      loop
      playsInline
      preload="metadata"
      controls={controls}
      onLoadedMetadata={(e) => onMeta?.(e.currentTarget)}
      onVolumeChange={(e) => {
        if (!e.currentTarget.muted) userTook.current = true; // they turned the sound on: leave playback to them
      }}
    />
  );
}
