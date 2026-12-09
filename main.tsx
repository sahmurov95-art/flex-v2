import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AppProvider } from "./state";
import { ErrorBoundary } from "./ui-ErrorBoundary";
import "./styles.css";
import { installErrorReporting } from "./lib-errors";
import { installGestures } from "./lib-gestures";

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

  const sync = () => {
    maxH = Math.max(maxH, window.innerHeight);
    // iOS standalone reports innerHeight ~status-bar taller than the visual viewport even with no keyboard;
    // only a gap bigger than that is the keyboard.
    const gap = vv ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0;
    const kb = gap > 150 ? gap : 0;
    document.documentElement.style.setProperty("--kb", `${kb}px`);
    document.documentElement.classList.toggle("kb-open", kb > 0);
    if (window.scrollY) window.scrollTo(0, 0);
    return kb;
  };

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
  vv?.addEventListener("scroll", sync);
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
installGestures();

// Wait (briefly) for the web fonts so text appears once in its final shape instead of swapping on screen.
const fontsReady = Promise.race([document.fonts?.ready ?? Promise.resolve(), new Promise((r) => setTimeout(r, 450))]);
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
 * version until they force-close it. On return (after 30 s away) we ask the server for its build and reload
 * quietly — but never while something is being typed, answered or recorded.
 */
(() => {
  const mine = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute("src") ?? "";
  if (!mine.includes("/assets/")) return; // dev server
  let hiddenAt = 0;
  const busy = () => {
    const box = document.querySelector<HTMLTextAreaElement>(".composer textarea, textarea");
    return Boolean(box?.value.trim()) || Boolean(document.querySelector(".thinking, .voice, .overlay, .sheet, .cm-sheet"));
  };
  const check = async () => {
    try {
      const r = await fetch("/api/version", { cache: "no-store" });
      const { build } = (await r.json()) as { build?: string };
      if (build && build !== mine && !busy()) location.reload();
    } catch {
      /* offline — try next time */
    }
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") hiddenAt = Date.now();
    else if (hiddenAt && Date.now() - hiddenAt > 30_000) void check();
  });
})();
