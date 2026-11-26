import { AlertTriangle, RefreshCw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";

/** Shows a readable error instead of a blank screen when a page fails to load or render. */
export default class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error("Page error:", error, info.componentStack); }
  componentDidUpdate(prev: { resetKey?: string }) { if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null }); }
  render() {
    if (!this.state.error) return this.props.children;
    const stale = /dynamically imported module|Importing a module script failed|MIME type|Loading chunk/i.test(this.state.error.message);
    return (
      <div className="mx-auto mt-16 max-w-lg rounded-2xl border border-alarm/30 bg-alarm/5 p-6 text-center">
        <AlertTriangle className="mx-auto h-8 w-8 text-alarm" />
        <h2 className="mt-3 font-display text-2xl text-ivory">{stale ? "NyāyaMitra was updated" : "This page could not be displayed"}</h2>
        <p className="mt-2 text-sm text-mist">{stale ? "This tab was opened before the latest update. Reload to load the new version." : this.state.error.message}</p>
        <button className="btn btn-gold mt-5" onClick={() => window.location.reload()}><RefreshCw className="h-4 w-4" /> Reload</button>
      </div>
    );
  }
}
