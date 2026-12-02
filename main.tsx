import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AppProvider } from "./state";
import { ErrorBoundary } from "./ui-ErrorBoundary";
import "./styles.css";

// iPhone home-screen app: iOS reports a viewport that is shorter than the screen (status bar height),
// which left an empty strip under the message box. Pin the app to the real screen and lift it above
// the keyboard ourselves using visualViewport.
const standalone =
  matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
if (standalone) {
  document.documentElement.classList.add("standalone");
  const vv = window.visualViewport;
  const root = () => document.getElementById("root");
  const portraitScreenH = () =>
    window.innerHeight >= window.innerWidth ? Math.max(screen.height, screen.width) : Math.min(screen.height, screen.width);
  let maxH = window.innerHeight;

  // Probe: how tall is 100vh (the "large" viewport) compared with innerHeight?
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;top:0;left:0;width:1px;height:100vh;visibility:hidden;pointer-events:none";
  document.documentElement.appendChild(probe);

  const sync = () => {
    maxH = Math.max(maxH, window.innerHeight);
    // iOS standalone reports innerHeight ~status-bar taller than the visual viewport even with no keyboard;
    // only a gap bigger than that is the keyboard.
    const gap = vv ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0;
    const kb = gap > 150 ? gap : 0;
    document.documentElement.style.setProperty("--kb", `${kb}px`);
    document.documentElement.classList.toggle("kb-open", kb > 0);
    // iOS bug (WebKit 237961 & iOS 26 standalone): bottom:0 stops one status bar short of the screen while
    // 100vh still reaches the real bottom. When that's the case, size the app with 100vh instead.
    const vh = probe.offsetHeight;
    const useVh = !kb && vh - window.innerHeight > 20 && vh <= portraitScreenH() + 2;
    document.documentElement.classList.toggle("use-vh", useVh);
    if (window.scrollY) window.scrollTo(0, 0);
    return kb;
  };

  // WebKit bug (iOS standalone, Dynamic Island): the viewport gets stuck one status bar (~54–59 px) short
  // — at launch or after the keyboard closes — leaving a dead band under the message box. Hiding and
  // re-showing the full-height app root forces WebKit to re-measure the real screen height.
  let healing = false;
  const heal = () => {
    if (healing || document.documentElement.classList.contains("kb-open")) return;
    const short = Math.max(maxH, portraitScreenH()) - window.innerHeight;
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
  window.addEventListener("orientationchange", () => setTimeout(() => (sync(), heal()), 300));
  sync();
  window.addEventListener("load", () => setTimeout(heal, 300));
  setTimeout(heal, 600);
}

// No StrictMode: its double-run of effects would open two voice sockets and replay one-time OAuth codes.
createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    <AppProvider>
      <App />
    </AppProvider>
  </ErrorBoundary>
);
