import { Component, type ErrorInfo, type ReactNode } from "react";
import { openBugReport } from "../lib/bugReport";
import { errorReport, recordError } from "../lib/errorLog";

type Props = {
  children: ReactNode;
  resetKey?: string;
  label?: string;
  /** The last line of defence around the whole app: a full window instead of a panel. */
  fullScreen?: boolean;
  /** Show nothing when it fails (a part the app can do without, like map extras). */
  silent?: boolean;
};

/**
 * Catches a crash in one part of the app, so a bug shows a message with a way
 * back instead of a blank window. `resetKey` (e.g. the route) clears it. The
 * error is kept on this device (lib/errorLog), also when the window is closed.
 */
export class ErrorBoundary extends Component<Props, { error: Error | null; copied: boolean }> {
  state: { error: Error | null; copied: boolean } = { error: null, copied: false };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Kronos Flight crashed in", this.props.label ?? "a screen", error, info.componentStack);
    recordError(this.props.label ?? "screen", error, info.componentStack ?? "");
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  private copy = () => {
    void navigator.clipboard?.writeText(errorReport()).then(() => this.setState({ copied: true }));
  };

  render() {
    const { error, copied } = this.state;
    if (!error) return this.props.children;
    if (this.props.silent) return null;
    if (this.props.fullScreen) {
      return (
        <div className="fixed inset-0 z-50 grid place-items-center bg-bg p-6" role="alert">
          <div className="w-[440px] max-w-full rounded-2xl border border-edge bg-panel p-5">
            <div className="text-body font-medium text-text">Kronos Flight ran into a problem</div>
            <p className="mt-1 text-[12px] leading-relaxed text-muted">
              Your flight keeps being tracked in the background. Reload the window to carry on; send a report so it can be fixed.
            </p>
            <pre className="selectable scroll-thin mt-3 max-h-32 overflow-auto rounded-lg bg-panel-2 px-3 py-2 text-[11px] text-bad">{error.message}</pre>
            <div className="mt-4 flex gap-2">
              <button onClick={() => window.location.reload()} className="press rounded-md bg-accent px-3 py-1.5 text-[13px] text-accent-ink">
                Reload
              </button>
              <button onClick={openBugReport} className="press rounded-md bg-panel-3 px-3 py-1.5 text-[13px] text-text">
                Send a report
              </button>
              <button onClick={this.copy} className="press rounded-md bg-panel-3 px-3 py-1.5 text-[13px] text-text">
                {copied ? "Copied" : "Copy details"}
              </button>
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="pointer-events-auto absolute left-4 top-4 z-40 w-[384px] max-w-[calc(100%-2rem)] rounded-2xl border border-edge bg-panel p-4" role="alert">
        <div className="text-body font-medium text-text">Something went wrong on this screen</div>
        <p className="mt-1 text-[12px] text-muted">The rest of Kronos Flight keeps running. Go back to the map, or reload if it happens again.</p>
        <pre className="selectable scroll-thin mt-2 max-h-24 overflow-auto rounded-lg bg-panel-2 px-3 py-2 text-[11px] text-bad">{error.message}</pre>
        <div className="mt-3 flex gap-2">
          <button
            onClick={() => {
              this.setState({ error: null });
              window.location.hash = "#/";
            }}
            className="press rounded-md bg-accent px-3 py-1.5 text-[13px] text-accent-ink"
          >
            Back to the map
          </button>
          <button onClick={() => window.location.reload()} className="press rounded-md bg-panel-3 px-3 py-1.5 text-[13px] text-text">
            Reload
          </button>
          <button onClick={openBugReport} className="press rounded-md bg-panel-3 px-3 py-1.5 text-[13px] text-text">
            Send a report
          </button>
        </div>
      </div>
    );
  }
}
