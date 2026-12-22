/* Service worker for the static War Thunder Planner.
 *
 * Strategy:
 *   - install: precache the app shell, the last published data files and the
 *     PWA icons into one versioned cache.
 *   - navigation and data files (grind-data.js, site-summary.js,
 *     update-status.json): network first, cache only as the offline/error
 *     fallback (offline, 5xx proxy/server errors and missing data files).
 *     An online visit therefore always sees the current daily data stand.
 *   - JS/CSS/manifest code assets (requests carry a ?v= version query):
 *     network first, cache only as the offline/5xx fallback (4xx responses
 *     pass through). A version query therefore never serves a stale script
 *     or stylesheet from the cache; the stripped cache key still matches the
 *     precached shell offline or on a proxy/server error.
 *   - other same-origin assets (icons): stale-while-revalidate, so a
 *     deployment is picked up in the background.
 *   - activate: delete old planner caches; skipWaiting/clients.claim are used
 *     without a forced page reload, so there is no reload loop.
 *
 * Bump CACHE_VERSION when the shell list or the cache layout changes. Data
 * freshness does not depend on it because data requests are network first.
 */
"use strict";

const CACHE_PREFIX = "wt-pwa-";
const CACHE_VERSION = "2026-12-19.1";
const CACHE_NAME = `${CACHE_PREFIX}${CACHE_VERSION}`;

const APP_SHELL = [
  "./index.html",
  "./tree.html",
  "./grind.html",
  "./style.css",
  "./tree.css",
  "./i18n.js",
  "./index.js",
  "./tree-core.js",
  "./tree.js",
  "./pwa.js",
  "./grind-redirect.js",
  "./site-summary.js",
  "./grind-data.js",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png"
];

const DATA_FILES = ["grind-data.js", "site-summary.js", "update-status.json"];

const SCOPE_URL = new URL(self.registration.scope);
const DATA_PATHS = new Set(DATA_FILES.map((file) => new URL(file, SCOPE_URL).pathname));
const SW_PATH = new URL("sw.js", SCOPE_URL).pathname;

/* Only complete, same-origin, non-redirected basic responses for the expected
 * path and content type may enter the cache. Opaque/error/CORS responses,
 * redirected responses, 206 partial bodies and wrong-type error pages must
 * never poison the shell or data caches. */
function responseMime(response) {
  if (!response || !response.headers || typeof response.headers.get !== "function") return "";
  const raw = response.headers.get("content-type");
  return String(raw || "").split(";")[0].trim().toLowerCase();
}

function mimeMatches(kind, pathname, mime) {
  if (!mime) return false;
  const html = mime === "text/html" || mime === "application/xhtml+xml";
  const js = /^(?:text|application)\/(?:javascript|ecmascript|x-javascript)$/i.test(mime);
  const css = mime === "text/css";
  const json = mime === "application/json" || mime === "text/json" || /\+json$/i.test(mime);
  if (kind === "document") return html;
  if (kind === "data") {
    if (pathname.endsWith(".json")) return json;
    if (pathname.endsWith(".js")) return js;
    return false;
  }
  if (kind === "code" || kind === "static") {
    if (pathname.endsWith(".css")) return css;
    if (pathname.endsWith(".webmanifest")) return mime === "application/manifest+json";
    if (/\.(?:js|mjs)$/i.test(pathname)) return js;
    if (kind === "code") return false;
  }
  if (/\.svg$/i.test(pathname)) return mime === "image/svg+xml";
  if (/\.png$/i.test(pathname)) return mime === "image/png";
  if (/\.ico$/i.test(pathname)) return mime === "image/x-icon" || mime === "image/vnd.microsoft.icon";
  if (/\.woff2?$/i.test(pathname)) {
    return mime === "font/woff2" || mime === "font/woff" || mime === "application/font-woff";
  }
  if (kind === "static") return /^image\//.test(mime) || /^font\//.test(mime);
  return true;
}

function sameOriginResponseUrl(response, expected) {
  if (expected.origin !== SCOPE_URL.origin) return false;
  if (response.url) {
    let actual;
    try {
      actual = new URL(response.url);
    } catch (error) {
      return false;
    }
    return actual.origin === expected.origin && actual.pathname === expected.pathname;
  }
  /* A genuine browser network Response (type "basic") always exposes its
     URL; only synthetic Response objects in tests have type "default". */
  return response.type === "default";
}

function isCacheableResponse(response, expectedUrl, kind) {
  if (!response || response.status !== 200) return false;
  if (response.type !== "basic" && response.type !== "default") return false;
  if (response.redirected) return false;
  let expected;
  try {
    expected = new URL(expectedUrl, SCOPE_URL);
  } catch (error) {
    return false;
  }
  if (!sameOriginResponseUrl(response, expected)) return false;
  return mimeMatches(kind, expected.pathname, responseMime(response));
}

async function putCachedResponse(cache, key, response, expectedUrl, kind) {
  if (!isCacheableResponse(response, expectedUrl, kind)) return false;
  try {
    const copy = response.clone();
    await cache.put(key, copy);
    return true;
  } catch (error) {
    /* Storage quota/security failures must never discard a successful
       network response; the page keeps working with an un-updated cache. */
    return false;
  }
}

function cacheKey(url) {
  const key = new URL(url.href);
  key.search = "";
  key.hash = "";
  return key.href;
}

function isDataRequest(url) {
  return DATA_PATHS.has(url.pathname);
}

function isCodeAsset(url) {
  return /\.(?:css|js|mjs|webmanifest)$/i.test(url.pathname);
}

function isStaticAsset(url) {
  return /\.(?:css|js|mjs|png|svg|webmanifest|ico|woff2?)$/i.test(url.pathname);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll(
        APP_SHELL.map((path) => new Request(new URL(path, SCOPE_URL), { cache: "reload" }))
      );

      /* update-status.json is optional (static hosts have no updater). It is
       * not part of addAll: a missing file must not block the install. */
      try {
        const statusUrl = new URL("update-status.json", SCOPE_URL);
        const response = await fetch(new Request(statusUrl, { cache: "no-store" }));
        await putCachedResponse(cache, cacheKey(statusUrl), response, statusUrl.href, "data");
      } catch (error) {
        /* offline or static host: the page falls back to the data date */
      }

      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

async function cachedNavigation(cache, request, allowIndexFallback) {
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) return cached;
  if (!allowIndexFallback) return null;

  /* "/" and unknown deep links fall back to the landing page; the tree and
   * the redirect are precached under their own paths. */
  return cache.match(new URL("./index.html", SCOPE_URL).href);
}

async function networkFirstNavigation(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request, { cache: "no-cache" });
    if (response && response.ok) {
      await putCachedResponse(cache, request, response, request.url, "document");
      return response;
    }
    if (response) {
      /* Never show a proxy/nginx error page while the cached shell exists.
       * The landing-page fallback covers 5xx for "/" and deep links; a 404
       * for an unknown path stays a 404 unless that exact navigation is
       * cached. */
      const cached = await cachedNavigation(cache, request, response.status >= 500);
      if (cached) return cached;
      return response;
    }
  } catch (error) {
    /* offline: fall through to the cached shell */
  }
  const cached = await cachedNavigation(cache, request, true);
  if (cached) return cached;
  return new Response("Offline\n", {
    status: 503,
    headers: { "Content-Type": "text/plain; charset=utf-8" }
  });
}

async function cachedData(cache, key, request) {
  return (await cache.match(key)) || (await cache.match(request, { ignoreSearch: true }));
}

async function networkFirstData(request, url) {
  const cache = await caches.open(CACHE_NAME);
  const key = cacheKey(url);
  try {
    const response = await fetch(request, { cache: "no-store" });
    if (response && response.ok) {
      await putCachedResponse(cache, key, response, key, "data");
      return response;
    }
    /* Proxy/nginx errors (5xx) and a temporarily missing data file (404) use
     * the last cached stand; other client errors and a missing cache entry
     * pass the network response through unchanged. */
    if (response && (response.status >= 500 || response.status === 404)) {
      const cached = await cachedData(cache, key, request);
      if (cached) return cached;
    }
    if (response) return response;
  } catch (error) {
    const cached = await cachedData(cache, key, request);
    if (cached) return cached;
    throw error;
  }
  throw new Error("Data request failed without a response");
}

async function networkFirstCode(request, url) {
  const cache = await caches.open(CACHE_NAME);
  const key = cacheKey(url);
  const cachedCode = async () =>
    (await cache.match(key)) || (await cache.match(request, { ignoreSearch: true }));
  try {
    const response = await fetch(request, { cache: "no-cache" });
    if (response && response.ok) {
      await putCachedResponse(cache, key, response, key, "code");
      return response;
    }
    /* Proxy/nginx 5xx errors fall back to the cached script/stylesheet while
     * the precached shell exists; 4xx stays the network response. */
    if (response && response.status >= 500) {
      const cached = await cachedCode();
      if (cached) return cached;
    }
    return response;
  } catch (error) {
    const cached = await cachedCode();
    if (cached) return cached;
    throw error;
  }
}

async function staleWhileRevalidate(event) {
  const request = event.request;
  const cache = await caches.open(CACHE_NAME);
  const key = cacheKey(new URL(request.url));

  const network = fetch(request, { cache: "no-cache" })
    .then(async (response) => {
      await putCachedResponse(cache, key, response, key, "static");
      return response;
    })
    .catch(() => null);

  const cached = await cache.match(key);
  if (cached) {
    event.waitUntil(network);
    return cached;
  }

  const response = await network;
  if (response) return response;
  return new Response("Offline\n", {
    status: 503,
    headers: { "Content-Type": "text/plain; charset=utf-8" }
  });
}

async function networkFirstOther(request) {
  const cache = await caches.open(CACHE_NAME);
  const key = cacheKey(new URL(request.url));
  try {
    const response = await fetch(request, { cache: "no-cache" });
    if (response && response.ok) {
      await putCachedResponse(cache, key, response, key, "other");
    }
    return response;
  } catch (error) {
    const cached = await cache.match(key);
    if (cached) return cached;
    throw error;
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === SW_PATH) return;
  if (url.pathname === "/healthz" || url.pathname === "/api" || url.pathname.startsWith("/api/")) {
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(networkFirstNavigation(request));
    return;
  }
  if (isDataRequest(url)) {
    event.respondWith(networkFirstData(request, url));
    return;
  }
  if (isCodeAsset(url)) {
    event.respondWith(networkFirstCode(request, url));
    return;
  }
  if (isStaticAsset(url)) {
    event.respondWith(staleWhileRevalidate(event));
    return;
  }
  event.respondWith(networkFirstOther(request));
});
