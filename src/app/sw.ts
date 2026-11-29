// Service worker registration + the one-time reload that turns on cross-origin isolation.

const RELOAD_FLAG = "pypad-coi-reload";

export interface SwInfo {
  scope: string | null;
  forceFallback: boolean;
}

export async function setupServiceWorker(): Promise<SwInfo | "reloading"> {
  const forceFallback = new URLSearchParams(location.search).has("nosab");
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return { scope: null, forceFallback };
  try {
    const reg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve) => {
        const done = () => resolve();
        navigator.serviceWorker.addEventListener("controllerchange", done, { once: true });
        setTimeout(done, 4000);
      });
    }
    const controlled = !!navigator.serviceWorker.controller;
    if (controlled && !globalThis.crossOriginIsolated && !sessionStorage.getItem(RELOAD_FLAG)) {
      // The page was fetched before the worker could add the isolation headers.
      sessionStorage.setItem(RELOAD_FLAG, "1");
      location.reload();
      return "reloading";
    }
    sessionStorage.removeItem(RELOAD_FLAG);
    return { scope: controlled ? reg.scope : null, forceFallback };
  } catch (err) {
    console.warn("service worker unavailable", err);
    return { scope: null, forceFallback };
  }
}

export function requestOfflineCache(onProgress: (state: { done?: number; total?: number; complete?: boolean; error?: string }) => void) {
  const sw = navigator.serviceWorker?.controller;
  if (!sw) return;
  navigator.serviceWorker.addEventListener("message", (e) => {
    if (e.data?.type === "precache") onProgress(e.data);
  });
  sw.postMessage({ type: "precache" });
}
