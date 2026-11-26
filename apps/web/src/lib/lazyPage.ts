import { lazy, type ComponentType } from "react";

const KEY = "nm.chunkReloadAt";

/**
 * React.lazy with recovery from stale deployments: after a rebuild, a tab opened earlier still references
 * the old hashed page files. When such an import fails, reload once (at most every 30 s) so the browser
 * fetches the new index.html and file names; if it still fails, the error reaches the ErrorBoundary.
 */
export function lazyPage<T extends ComponentType<any>>(factory: () => Promise<{ default: T }>) {
  return lazy(() =>
    factory().catch((err) => {
      let last = 0;
      try { last = Number(sessionStorage.getItem(KEY) ?? 0); } catch { /* storage unavailable */ }
      if (Date.now() - last > 30_000) {
        try { sessionStorage.setItem(KEY, String(Date.now())); } catch { /* ignore */ }
        window.location.reload();
        return new Promise<{ default: T }>(() => {}); // keep suspense showing while the page reloads
      }
      throw err;
    }),
  );
}
