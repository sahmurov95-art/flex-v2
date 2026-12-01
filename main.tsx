import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AppProvider } from "./state";
import "./styles.css";

// iPhone home-screen app: iOS reports a viewport that is shorter than the screen (status bar height),
// which left an empty strip under the message box. Pin the app to the real screen and lift it above
// the keyboard ourselves using visualViewport.
const standalone =
  matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
if (standalone) {
  document.documentElement.classList.add("standalone");
  const vv = window.visualViewport;
  const sync = () => {
    // iOS standalone reports innerHeight ~status-bar taller than the visual viewport even with no keyboard;
    // only a gap bigger than that is the keyboard.
    const gap = vv ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0;
    const kb = gap > 150 ? gap : 0;
    // Some iPhones (Dynamic Island, black-translucent status bar) make the layout viewport one status bar
    // shorter than the screen, which leaves an empty strip under the message box. Stretch the app over it.
    const portrait = window.innerHeight >= window.innerWidth;
    const screenH = portrait ? Math.max(screen.height, screen.width) : Math.min(screen.height, screen.width);
    const short = screenH - window.innerHeight;
    const fill = !kb && short > 0 && short <= 80 ? short : 0;
    document.documentElement.style.setProperty("--kb", `${kb - fill}px`);
    document.documentElement.classList.toggle("kb-open", kb > 0);
    if (window.scrollY) window.scrollTo(0, 0);
  };
  vv?.addEventListener("resize", sync);
  vv?.addEventListener("scroll", sync);
  window.addEventListener("orientationchange", () => setTimeout(sync, 300));
  sync();
}

// No StrictMode: its double-run of effects would open two voice sockets and replay one-time OAuth codes.
createRoot(document.getElementById("root")!).render(
  <AppProvider>
    <App />
  </AppProvider>
);
