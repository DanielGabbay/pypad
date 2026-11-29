/* PyPad service worker.
 *  1. Adds cross-origin isolation headers (GitHub Pages cannot set them), which
 *     unlocks SharedArrayBuffer for the blocking debugger channel.
 *  2. Caches the app shell, Pyodide and downloaded packages for offline use.
 *  3. Relays messages to a blocked Python worker when SharedArrayBuffer is
 *     unavailable (the worker long-polls with synchronous XHR).
 */
const VERSION = "__BUILD__";
const APP_CACHE = "pypad-app-" + VERSION;
const PKG_CACHE = "pypad-packages-v1";
const PKG_HOSTS = ["cdn.jsdelivr.net", "files.pythonhosted.org", "pypi.org"];
const SCOPE = new URL(self.registration.scope);

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith("pypad-app-") && key !== APP_CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

// ---- blocking-channel relay ------------------------------------------------
const channels = new Map();
function channel(id) {
  let c = channels.get(id);
  if (!c) channels.set(id, (c = { queue: [], waiter: null }));
  return c;
}

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "chan-post") {
    const c = channel(data.session);
    if (c.waiter) {
      const resolve = c.waiter;
      c.waiter = null;
      resolve(data.msg);
    } else c.queue.push(data.msg);
  } else if (data.type === "chan-reset") {
    const c = channels.get(data.session);
    if (c) c.queue.length = 0;
  } else if (data.type === "chan-close") {
    channels.delete(data.session);
  } else if (data.type === "precache") {
    event.waitUntil(precache(event.source));
  }
});

function relay(url) {
  const c = channel(url.searchParams.get("s"));
  const reply = (msg) =>
    msg == null
      ? new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } })
      : new Response(msg, { status: 200, headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
  if (c.queue.length) return Promise.resolve(reply(c.queue.shift()));
  if (url.pathname.endsWith("/poll")) return Promise.resolve(reply(null));
  return new Promise((resolve) => {
    const waiter = (msg) => resolve(reply(msg));
    c.waiter = waiter;
    setTimeout(() => {
      if (c.waiter === waiter) {
        c.waiter = null;
        resolve(reply(null));
      }
    }, 20000);
  });
}

// ---- caching ---------------------------------------------------------------
function isolate(response) {
  if (!response || response.status === 0 || response.type === "opaque") return response;
  const headers = new Headers(response.headers);
  headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Resource-Policy", "cross-origin");
  const nullBody = [101, 204, 205, 304].includes(response.status);
  return new Response(nullBody ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request, { ignoreSearch: cacheName === APP_CACHE, ignoreVary: true });
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone()).catch(() => {});
  return response;
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone()).catch(() => {});
    return response;
  } catch (err) {
    const hit =
      (await cache.match(request, { ignoreSearch: true, ignoreVary: true })) ||
      (request.mode === "navigate" && (await cache.match(new URL("index.html", SCOPE).href, { ignoreVary: true })));
    if (hit) return hit;
    throw err;
  }
}

async function precache(client) {
  const tell = (msg) => client && client.postMessage({ type: "precache", ...msg });
  try {
    const manifest = await (await fetch(new URL("precache.json", SCOPE), { cache: "no-store" })).json();
    const cache = await caches.open(APP_CACHE);
    let done = 0;
    const pending = [];
    for (const file of manifest.files) {
      const url = new URL(file, SCOPE).href;
      if (await cache.match(url)) done++;
      else pending.push(url);
    }
    const total = manifest.files.length;
    const workers = Array.from({ length: 4 }, async () => {
      while (pending.length) {
        const url = pending.shift();
        const response = await fetch(url, { cache: "no-cache" });
        if (!response.ok) throw new Error(`${response.status} ${url}`);
        await cache.put(url, response);
        tell({ done: ++done, total });
      }
    });
    await Promise.all(workers);
    tell({ done: total, total, complete: true });
  } catch (err) {
    tell({ error: String(err) });
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin === SCOPE.origin && url.pathname.includes("/__chan__/")) {
    event.respondWith(relay(url));
    return;
  }
  if (request.method !== "GET") return;
  if (url.origin === SCOPE.origin) {
    if (!url.pathname.startsWith(SCOPE.pathname)) return;
    const isShell = request.mode === "navigate" || url.pathname.endsWith("precache.json");
    event.respondWith((isShell ? networkFirst(request, APP_CACHE) : cacheFirst(request, APP_CACHE)).then(isolate));
  } else if (PKG_HOSTS.includes(url.hostname)) {
    const mutable = url.hostname === "pypi.org";
    event.respondWith(mutable ? networkFirst(request, PKG_CACHE) : cacheFirst(request, PKG_CACHE));
  }
});
