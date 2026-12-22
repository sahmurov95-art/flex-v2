import { tNow } from "./lib-i18n";
import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { reportError } from "./lib-errors";

/** Shows a friendly recovery screen instead of a blank/black page when a component crashes. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // After a deploy an old screen's code file can be gone → reload once from the network (not the crash screen).
    if (/dynamically imported module|Importing a module script failed|module script|Failed to fetch/i.test(error.message)) {
      try {
        const last = Number(sessionStorage.getItem("flex.chunkReload") || 0);
        if (Date.now() - last > 30_000) {
          sessionStorage.setItem("flex.chunkReload", String(Date.now()));
          location.replace(`/?fresh=${Date.now()}${location.hash}`);
          return;
        }
      } catch {
        /* storage blocked — show the recovery screen */
      }
    }
    console.error("[flex] UI crash:", error, info.componentStack);
    reportError(`UI crash: ${error.message}`, `${error.stack ?? ""}\n${info.componentStack ?? ""}`);
  }

  render() {
    if (!this.state.error) return this.props.children;
    
    return (
      <div style={{ height: "100%", display: "grid", placeItems: "center", padding: 24, textAlign: "center" }}>
        <div style={{ maxWidth: 360 }}>
          <h2 style={{ fontFamily: "var(--font-serif)", fontWeight: 400 }}>{tNow("crashTitle")}</h2>
          <p className="faint" style={{ fontSize: 14 }}>{tNow("crashText")}</p>
          <button
            className="btn btn-primary"
            onClick={() => {
              location.hash = "#/";
              location.reload();
            }}
          >
            {tNow("reload")}
          </button>
        </div>
      </div>
    );
  }
}
