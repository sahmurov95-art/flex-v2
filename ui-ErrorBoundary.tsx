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
    console.error("[flex] UI crash:", error, info.componentStack);
    reportError(`UI crash: ${error.message}`, `${error.stack ?? ""}\n${info.componentStack ?? ""}`);
  }

  render() {
    if (!this.state.error) return this.props.children;
    const az = (document.documentElement.lang || "az").startsWith("az");
    return (
      <div style={{ height: "100%", display: "grid", placeItems: "center", padding: 24, textAlign: "center" }}>
        <div style={{ maxWidth: 360 }}>
          <h2 style={{ fontFamily: "var(--font-serif)", fontWeight: 400 }}>{az ? "Nəsə alınmadı" : "Something went wrong"}</h2>
          <p className="faint" style={{ fontSize: 14 }}>{az ? "Bu ekranda xəta baş verdi. Səhifəni yeniləyin." : "This screen hit an error. Please reload."}</p>
          <button
            className="btn btn-primary"
            onClick={() => {
              location.hash = "#/";
              location.reload();
            }}
          >
            {az ? "Yenidən yüklə" : "Reload"}
          </button>
        </div>
      </div>
    );
  }
}
