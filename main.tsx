import { applyTextSize } from "./lib-ux";
import { applySidebarWidth } from "./ui-Sidebar";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AppProvider } from "./state";
import { ErrorBoundary } from "./ui-ErrorBoundary";
import "./styles.css";
import { installErrorReporting } from "./lib-errors";
import { installSmoothReporting } from "./lib-smooth";
import { installGestures } from "./lib-gestures";
import { installPress } from "./lib-press";
import { installFileLinks } from "./lib-files";

// iPhone home-screen app: iOS reports a viewport that is shorter than the screen (status bar height),
// which left an empty strip under the message box. Pin the app to the real screen and lift it above
// the keyboard ourselves using visualViewport.
const standalone =
  matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
if (standalone) {
  document.documentElement.classList.add("standalone");
  const vv = window.visualViewport;
  const root = () => document.getElementById("root");
  let maxH = window.innerHeight;

  // last values written, so a sync that changes nothing touches no style (no extra layout while iOS pans)
  let last = "";
  const sync = () => {
    maxH = Math.max(maxH, window.innerHeight);
    // iOS standalone reports innerHeight ~status-bar taller than the visual viewport even with no keyboard;
    // only a gap bigger than that is the keyboard.
    // Keyboard height = layout viewport − visual viewport. (Do NOT subtract offsetTop: when iOS pans the
    // page up to reveal the focused field, offsetTop grows by about the keyboard height and the old formula
    // read "no keyboard", leaving the message box hidden under it.)
    const gap = vv ? Math.max(0, Math.round(window.innerHeight - vv.height)) : 0;
    const kb = gap > 150 ? gap : 0;
    const de = document.documentElement;
    const top = kb && vv ? Math.round(vv.offsetTop) : 0;
    const h = kb && vv ? Math.round(vv.height) : 0;
    const key = `${kb}|${top}|${h}`;
    if (key !== last) {
      last = key;
      de.style.setProperty("--kb", `${kb}px`);
      // While the keyboard is open, pin the app exactly onto the visible area (top = how far iOS panned,
      // height = what is left above the keyboard), so the composer always sits right above the keyboard.
      de.style.setProperty("--vv-top", `${top}px`);
      de.style.setProperty("--vv-h", `${h}px`);
      de.classList.toggle("kb-open", kb > 0);
    }
    // Only reset the page offset when the keyboard is closed: with it open, iOS owns that offset and pulling it
    // back on every scroll event fought iOS frame by frame (owner 2026-12-22 'mesaj yazanda yuxarı dartanda titrəyir').
    if (!kb && window.scrollY) window.scrollTo(0, 0);
    return kb;
  };
  // at most one sync per frame (iOS fires visualViewport scroll many times per frame while panning)
  let syncQueued = 0;
  const syncSoon = () => {
    if (syncQueued) return;
    syncQueued = requestAnimationFrame(() => {
      syncQueued = 0;
      sync();
    });
  };

  // ROOT FIX for the keyboard-open tremble: with the keyboard up the visible area is shorter than the page, so
  // iOS lets a finger drag the WHOLE page (the visual viewport pans). We then moved the app after it, one frame
  // late — the screen shook. Now, while the keyboard is open, a drag that would move the page itself is stopped:
  // only real scroll areas (the chat, lists, sheets) scroll, and they don't hand an over-pull on to the page.
  const scrollerOf = (el: Element | null): HTMLElement | null => {
    for (let n = el as HTMLElement | null; n && n !== document.body; n = n.parentElement) {
      const oy = getComputedStyle(n).overflowY;
      if ((oy === "auto" || oy === "scroll") && n.scrollHeight > n.clientHeight + 1) return n;
    }
    return null;
  };
  let touchY = 0;
  let touchX = 0;
  document.addEventListener("touchstart", (e) => {
    if (e.touches.length === 1) {
      touchY = e.touches[0].clientY;
      touchX = e.touches[0].clientX;
    }
  }, { passive: true });
  const sideScroller = (el: Element | null) => {
    for (let n = el as HTMLElement | null; n && n !== document.body; n = n.parentElement) {
      const ox = getComputedStyle(n).overflowX;
      if ((ox === "auto" || ox === "scroll") && n.scrollWidth > n.clientWidth + 1) return true;
    }
    return false;
  };
  document.addEventListener("touchmove", (e) => {
    if (!document.documentElement.classList.contains("kb-open") || e.touches.length !== 1) return;
    const t = e.target as HTMLElement;
    if (t.closest("input, textarea, [contenteditable='true']")) return; // cursor dragging / selection stays native
    const y = e.touches[0].clientY;
    const x = e.touches[0].clientX;
    const dy = y - touchY;
    const dx = x - touchX;
    touchY = y;
    touchX = x;
    if (Math.abs(dx) > Math.abs(dy) && sideScroller(t)) return; // sideways rows (faces, cards) keep scrolling
    const sc = scrollerOf(t);
    if (!sc) {
      if (e.cancelable) e.preventDefault(); // nothing to scroll here → don't let the page itself slide
      return;
    }
    const atTop = sc.scrollTop <= 0;
    const atBottom = sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 1;
    if (((atTop && dy > 0) || (atBottom && dy < 0)) && e.cancelable) e.preventDefault(); // over-pull → no page pan
  }, { passive: false });

  // WebKit bug (iOS standalone, Dynamic Island): the viewport gets stuck one status bar (~54–59 px) short
  // — at launch or after the keyboard closes — leaving a dead band under the message box. Hiding and
  // re-showing the full-height app root forces WebKit to re-measure the real screen height.
  let healing = false;
  const heal = () => {
    if (healing || document.documentElement.classList.contains("kb-open")) return;
    const short = maxH - window.innerHeight;
    if (short <= 4 || short > 100) return;
    const el = root();
    if (!el) return;
    healing = true;
    const scrollers = [...el.querySelectorAll<HTMLElement>(".messages, .scroll, .settings-detail")].map((n) => [n, n.scrollTop] as const);
    el.style.display = "none";
    void el.offsetHeight; // synchronous reflow, no paint in between
    el.style.display = "";
    for (const [n, top] of scrollers) n.scrollTop = top;
    requestAnimationFrame(() => {
      sync();
      healing = false;
    });
  };

  vv?.addEventListener("resize", () => {
    if (!sync()) setTimeout(heal, 140);
  });
  vv?.addEventListener("scroll", syncSoon);
  // iOS sometimes reports the keyboard a moment after focus without a resize event.
  // The keyboard slides up over ~0.5 s and iOS sometimes reports its final size late or without a resize event —
  // the box then stayed hidden behind the keyboard on some taps (owner 2026-12-24 'iki cürə açılır'). So after a
  // focus we re-check every frame for 1.6 s (sync writes nothing when nothing changed, so this is cheap).
  let watchUntil = 0;
  let watching = 0;
  const watch = () => {
    sync();
    watching = performance.now() < watchUntil ? requestAnimationFrame(watch) : 0;
  };
  document.addEventListener("focusin", () => {
    watchUntil = performance.now() + 1600;
    if (!watching) watching = requestAnimationFrame(watch);
  });
  window.addEventListener("resize", sync);
  document.addEventListener("focusout", () => setTimeout(heal, 140));
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && setTimeout(heal, 200));
  window.addEventListener("orientationchange", () => setTimeout(() => ((maxH = window.innerHeight), sync()), 300));
  sync();
  window.addEventListener("load", () => setTimeout(heal, 300));
  setTimeout(heal, 600);
}

// No StrictMode: its double-run of effects would open two voice sockets and replay one-time OAuth codes.
installErrorReporting();
installSmoothReporting();
installGestures();
installPress();
installFileLinks();

// Fast, reliable launch (owner 2026-12-22 'basan kimi açılsın'): sw.js keeps the app shell (page + code) on the phone,
// so the home-screen app opens from the device even on a slow or dropped network. ?fresh=… = one network-first load
// (after a deploy / a failed code chunk); strip it so it never sticks in the address.
if (/[?&]fresh=/.test(location.search)) {
  const q = new URLSearchParams(location.search);
  q.delete("fresh");
  history.replaceState(null, "", location.pathname + (q.toString() ? `?${q}` : "") + location.hash);
}
if ("serviceWorker" in navigator && location.protocol === "https:") {
  window.addEventListener("load", () => void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {}));
}

// Wait only a moment for web fonts (Apple devices use the system font, so there is nothing to wait for).
const apple = /iPhone|iPad|Macintosh/.test(navigator.userAgent);
const fontsReady = apple ? Promise.resolve() : Promise.race([document.fonts?.ready ?? Promise.resolve(), new Promise((r) => setTimeout(r, 200))]);
// LAUNCH COVER: lift index.html's #boot once a real screen (chat/start screen, landing, sign-in, settings, Explore,
// Lent) is in the DOM and painted, plus a short beat for cached data (usage ring, faces, examples) to settle — then one
// fade instead of the screen assembling piece by piece. Hard cap 1.4 s; the CSS animation is the last failsafe.
{
  const boot = document.getElementById("boot");
  if (boot) {
    const t0 = performance.now();
    const READY = ".composer-wrap, .thread, .lp, .auth, .settings, .ex-page, .feed-root, .error-boundary";
    let done = false;
    const lift = () => {
      if (done) return;
      done = true;
      boot.classList.add("off");
      setTimeout(() => boot.remove(), 260);
    };
    const check = () => {
      if (done) return;
      if (document.querySelector(READY)) {
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(lift, 140)));
        return;
      }
      if (performance.now() - t0 > 1400) return lift();
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  }
}
(window as unknown as { __flexBooted?: boolean }).__flexBooted = true; // the code loaded — index.html's boot guard stands down
fontsReady.then(() =>
  createRoot(document.getElementById("root")!).render(
    <ErrorBoundary>
      <AppProvider>
        <App />
      </AppProvider>
    </ErrorBoundary>
  )
);

/**
 * Home-screen apps on iPhone are kept asleep in the background, so after a deploy people would keep the old
 * version until they force-close it. We look for a new build when the app comes back or every few minutes and apply it
 * only on a cold start or after ≥ 30 min away — never while switching apps or while something is in progress.
 */
(() => {
  const mine = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute("src") ?? "";
  if (!mine.includes("/assets/")) return; // dev server
  let fresh = false; // a newer build exists
  let lastCheck = Date.now();
  const busy = () => {
    const box = document.querySelector<HTMLTextAreaElement>("textarea");
    return (
      Boolean(box?.value.trim()) ||
      Boolean(document.querySelector(".thinking, .voice, .overlay, .sheet, .cm-sheet, .lib-viewer, .mp-glow, .feed-root")) ||
      (() => {
        try {
          return localStorage.getItem("flex.videoJobs")?.includes("jobId") ?? false; // a video is still being made
        } catch {
          return false;
        }
      })()
    );
  };
  const check = async () => {
    lastCheck = Date.now();
    try {
      const r = await fetch("/api/version", { cache: "no-store" });
      const { build } = (await r.json()) as { build?: string };
      if (build && build !== mine) fresh = true;
    } catch {
      /* offline — try next time */
    }
  };
  // Owner 2026-12-22 'yeniləmə iş vaxtı yox, proqram sönəndə olsun': never reload when he just switches apps (e.g. to
  // copy a prompt). A new build is picked up on a cold start, or when the app comes back after ≥ 30 min away
  // (iOS has usually frozen it by then — it feels like reopening the app), and never while something is in progress.
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      hiddenAt = Date.now();
      return;
    }
    if (fresh && hiddenAt && Date.now() - hiddenAt > 30 * 60_000 && !busy()) return location.replace(`/?fresh=${Date.now()}${location.hash}`);
    if (Date.now() - lastCheck > 60_000) void check();
  });
  window.setInterval(() => {
    if (document.visibilityState !== "visible") return;
    if (Date.now() - lastCheck > 5 * 60_000) void check();
  }, 60_000);
})();

applyTextSize();
applySidebarWidth();

// Real visitor count (owner 2026-12-22 'ziyarətçi həqiqətən olub?'): one beacon per device per day, sent only
// after the page has been visible for 2 s — bots and scanners that never run the app are not counted.
(() => {
  const day = new Date().toISOString().slice(0, 10);
  const send = () => {
    try {
      if (localStorage.getItem("flex.visitDay") === day) return;
      let d = localStorage.getItem("flex.dev") ?? "";
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(d)) {
        const a = new Uint8Array(16);
        crypto.getRandomValues(a);
        d = Array.from(a, (x) => x.toString(16).padStart(2, "0")).join("");
        localStorage.setItem("flex.dev", d);
      }
      localStorage.setItem("flex.visitDay", day);
      const tok = localStorage.getItem("flex.token");
      void fetch("/api/visit", {
        method: "POST",
        keepalive: true,
        headers: { "content-type": "application/json", ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
        body: JSON.stringify({ d }),
      }).catch(() => {});
    } catch {
      /* private mode */
    }
  };
  let timer = 0;
  const arm = () => {
    window.clearTimeout(timer);
    if (document.visibilityState === "visible") timer = window.setTimeout(send, 2000);
  };
  document.addEventListener("visibilitychange", arm);
  arm();
})();
