import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AppProvider } from "./state";
import "./styles.css";

// No StrictMode: its double-run of effects would open two voice sockets and replay one-time OAuth codes.
createRoot(document.getElementById("root")!).render(
  <AppProvider>
    <App />
  </AppProvider>
);
