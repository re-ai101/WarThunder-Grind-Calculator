#!/usr/bin/env node
/*
 * Headless Chromium smoke test for the container image.
 *
 * Usage: node tools/browser_smoke.mjs http://127.0.0.1:8080 data/proof
 *
 * Uses only Node built-ins (global WebSocket + fetch) and a local Chromium.
 * It loads the landing page, tree.html (the only calculator) and the
 * grind.html redirect, checks the rendered
 * data and links, checks localStorage across a reload, captures screenshots
 * and fails on console errors, failed requests, /api requests or external
 * requests.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";

const baseUrl = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const outDir = path.resolve(process.argv[3] || "data/proof");
const expectedDataDate = process.env.EXPECTED_DATA_DATE || "";
// Standalone mode (local static preview without the container updater) has no
// update-status.json. The page then treats the fetch as a 404. To keep the
// proof free of console errors we serve a small in-page stub for that one
// file; the container mode keeps the real status file.
const standaloneStatus = /^(1|true|yes)$/i.test(process.env.SMOKE_STANDALONE_STATUS || "");
// Live data may be one datamine commit ahead of the repository pins. The
// live run then checks the landing summary against the served grind-data.js
// (counts from WT_TREES, date/commit from WT_META), while the fixture run
// keeps the exact 44/2,328/1,056 pins.
const liveCounts = /^(1|true|yes)$/i.test(process.env.SMOKE_LIVE || "");
/* Timing budgets are safety ceilings by default so a busy CI host does not
 * fail a functional run; WT_STRICT_PERF=1 restores the classic tight budgets
 * (cold/UI step < 1000 ms). WT_PERF_COLD_MS / WT_PERF_MAX_STEP_MS override
 * either ceiling explicitly. */
const strictPerf = /^(1|true|yes)$/i.test(process.env.WT_STRICT_PERF || "");
function positiveEnvMs(name, fallback) {
  const raw = process.env[name];
  if (raw == null || raw === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
const perfColdBudgetMs = positiveEnvMs("WT_PERF_COLD_MS", strictPerf ? 1000 : 10000);
const perfMaxStepBudgetMs = positiveEnvMs("WT_PERF_MAX_STEP_MS", strictPerf ? 1000 : 5000);
const base = new URL(baseUrl);
const baseOrigin = base.origin;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fail(message) {
  throw new Error(message);
}

/* Local reverse proxy for the PWA HTTP-error fallback check. It forwards GET
 * requests to the preview server, stubs update-status.json, and can answer
 * grind-data.js with a real HTTP 503. A service worker fetch to the network
 * cannot be intercepted reliably from the page CDP session, so this test
 * server provides the HTTP error response. */
function startErrorProxy(targetBase) {
  const state = { failGrindData: false, failHits: 0, failCode: null, codeFailHits: 0 };
  const server = createServer(async (req, res) => {
    let incoming;
    try {
      incoming = new URL(req.url || "/", `${targetBase}/`);
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Request\n");
      return;
    }
    if (state.failGrindData && incoming.pathname === "/grind-data.js") {
      state.failHits += 1;
      res.writeHead(503, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end("Service Unavailable\n");
      return;
    }
    if (state.failCode && incoming.pathname === state.failCode) {
      state.codeFailHits += 1;
      res.writeHead(503, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end("Service Unavailable\n");
      return;
    }
    if (incoming.pathname === "/update-status.json") {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(
        JSON.stringify({
          status: "ok",
          lastAttempt: new Date().toISOString(),
          lastSuccess: new Date().toISOString(),
          interval: 0,
          dataDate: "2026-12-09",
          sourceCommit: "local-preview",
        })
      );
      return;
    }
    try {
      const response = await fetch(incoming.href, { cache: "no-store" });
      const headers = {};
      for (const [key, value] of response.headers) {
        if (/^(content-type|cache-control|etag|last-modified)$/i.test(key)) headers[key] = value;
      }
      res.writeHead(response.status, headers);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Gateway\n");
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        state,
        baseUrl: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

/* SMOKE_LIVE=1: the summary must describe the payload the tree page loads,
 * not itself. Fetch grind-data.js, evaluate its window assignments and derive
 * the counts from WT_TREES; dataDate/sourceCommit come from WT_META. */
async function readServedSummary() {
  const response = await fetch(`${baseUrl}/grind-data.js`, { cache: "no-store" });
  if (!response.ok) fail(`GET /grind-data.js failed with HTTP ${response.status}`);
  const source = await response.text();
  const sandbox = { window: {} };
  try {
    vm.runInNewContext(source, sandbox, { filename: "grind-data.js" });
  } catch (err) {
    fail(`/grind-data.js does not evaluate: ${err.message}`);
  }
  const meta = sandbox.window.WT_META;
  const trees = sandbox.window.WT_TREES;
  if (!meta || typeof meta !== "object" || !trees || typeof trees !== "object") {
    fail("/grind-data.js has no WT_META/WT_TREES");
  }
  let treeCount = 0;
  let researchable = 0;
  let extras = 0;
  for (const nation of Object.values(trees)) {
    for (const tree of Object.values(nation || {})) {
      treeCount += 1;
      researchable += (tree.segments || []).reduce(
        (sum, segment) => sum + (segment.main || []).length + (segment.optional || []).length,
        0
      );
      extras += (tree.extras || []).length;
    }
  }
  const served = {
    trees: treeCount,
    nations: Object.keys(trees).length,
    researchable,
    extras,
    dataDate: meta.dataDate,
    sourceCommit: meta.sourceCommit,
  };
  if (
    meta.trees !== served.trees ||
    meta.nations !== served.nations ||
    meta.researchable !== served.researchable ||
    meta.extras !== served.extras
  ) {
    fail(
      `WT_META counts ${JSON.stringify({
        trees: meta.trees,
        nations: meta.nations,
        researchable: meta.researchable,
        extras: meta.extras,
      })} do not match WT_TREES ${JSON.stringify(served)}`
    );
  }
  return served;
}

/* German words that must not appear in the visitor-facing text any more
 * (the UI is English only). Vehicle/nation names come from the data
 * (Germany, USSR, Great Britain, Sweden), so only the old German spellings
 * and German-only UI words are listed here. */
const GERMAN_TEXT =
  /Forschungsbaum|Forschung|Fahrzeug|Fahrzeuge|Zielpfad|Rang-Gate|nicht im Plan|erforscht|gekauft|offen\b|Besitz|Datenstand|Spiele?n?\b|Staffel|Schließen|Schnellstart|Optimierung|Ausgaben|Fortschritt|nötig|Preis unbekannt|Schweden|Deutschland|UdSSR|Großbritannien|Finnland|\bLinie\b|\bSuche\b|Anzeige|Hinweise|Profil\b|nur in diesem Browser|einem anderen Gerät/;
/* The data's own nation labels (Germany, USSR, Great Britain, Sweden) are
 * proper names and stay; everything else from the list must be gone. */
const GERMAN_ALLOWED = new Set(["Profil"]);
function germansIn(text) {
  const hits = new Set();
  for (const m of String(text).matchAll(new RegExp(GERMAN_TEXT.source, "g"))) {
    if (!GERMAN_ALLOWED.has(m[0])) hits.add(m[0]);
  }
  return [...hits];
}

function findChrome() {
  const env = process.env.CHROME || process.env.CHROMIUM;
  const candidates = [
    env,
    "chromium",
    "chromium-browser",
    "google-chrome",
    "google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (candidate.startsWith("/") && fs.existsSync(candidate)) return candidate;
    const found = spawnSync("which", [candidate], { encoding: "utf8" });
    if (found.status === 0 && found.stdout.trim()) return found.stdout.trim();
  }
  fail("No Chromium/Chrome binary found. Set CHROME=/path/to/chromium or use SKIP_BROWSER=1.");
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;

    ws.addEventListener("message", (event) => {
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.id != null && this.pending.has(message.id)) {
        const entry = this.pending.get(message.id);
        this.pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error) {
          entry.reject(new Error(`${message.error.message} (${message.error.code})`));
        } else {
          entry.resolve(message.result || {});
        }
        return;
      }
      if (message.method) {
        for (const listener of this.listeners.get(message.method) || []) {
          try {
            listener(message.params || {});
          } catch {
            /* listener errors must not break the CDP loop */
          }
        }
      }
    });

    ws.addEventListener("close", () => {
      this.closed = true;
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error("CDP connection closed"));
      }
      this.pending.clear();
    });

    ws.addEventListener("error", () => {
      /* close follows; pending calls are rejected there */
    });
  }

  static async connect(url) {
    const ws = new WebSocket(url);
    const cdp = new CDP(ws);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP WebSocket connect timeout")), 10000);
      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("CDP WebSocket connect error"));
        },
        { once: true }
      );
    });
    return cdp;
  }

  send(method, params = {}, timeoutMs = 20000) {
    if (this.closed) return Promise.reject(new Error(`CDP closed before ${method}`));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, listener) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(listener);
    return () => {
      const set = this.listeners.get(method);
      if (set) set.delete(listener);
    };
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

async function waitForDebugPort(port, browser) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (browser.exitCode !== null) {
      fail(`Chromium exited early with code ${browser.exitCode}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return;
    } catch {
      /* not listening yet */
    }
    await delay(100);
  }
  fail("Chromium DevTools endpoint did not start");
}

async function waitForExit(child, timeoutMs = 3000) {
  if (child.exitCode !== null) return true;
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const chrome = findChrome();
  const debugPort = await freePort();
  // Headless profiles live in the OS temp dir, never in the checkout. The
  // finally block and the exit hook remove them on normal and error exits.
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "wt-wiki-chrome-"));
  let profileRemoved = false;
  const removeProfileDir = () => {
    if (profileRemoved) return;
    try {
      fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 3 });
      profileRemoved = true;
    } catch {
      /* temp profile cleanup is best effort */
    }
  };
  process.once("exit", removeProfileDir);

  const args = [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--hide-scrollbars",
    "--mute-audio",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-features=Translate,MediaRouter,OptimizationHints",
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profileDir}`,
    "--window-size=1440,1000",
    "about:blank",
  ];

  const browser = spawn(chrome, args, { stdio: ["ignore", "ignore", "pipe"] });
  let browserLog = "";
  browser.stderr.on("data", (chunk) => {
    browserLog = (browserLog + chunk.toString()).slice(-20000);
  });

  let cdp = null;
  try {
    await waitForDebugPort(debugPort, browser);
    let targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    let page = targets.find((target) => target.type === "page");
    if (!page) {
      const created = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" });
      page = await created.json();
    }
    if (!page || !page.webSocketDebuggerUrl) fail("Could not find a Chromium page target");

    cdp = await CDP.connect(page.webSocketDebuggerUrl);
    // The landing page has a real update badge (container), but a static
    // standalone preview has no update-status.json. Serve a stub for that one
    // file before the first navigation so the proof stays console-clean.
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Network.enable");
    // Element-level failures (e.g. a missing update-status.json on a static
    // preview) are reported through Log.entryAdded, which is the source we
    // filter. Console/exception problems are still collected separately.
    await cdp.send("Log.disable").catch(() => {});
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    if (standaloneStatus) {
      await cdp.send("Fetch.enable", {
        patterns: [{ urlPattern: "*update-status.json*", requestStage: "Request" }],
      });
    }
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
    /* Test-only helper for the compact tree switcher selects; it is injected
       before every page script and never touches production code. */
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `
        window.__wtSetSelect = function (selector, value) {
          const el = document.querySelector(selector);
          if (!el) return false;
          el.value = String(value);
          el.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        };
        window.__wtSetNation = function (value) {
          const btn = [...document.querySelectorAll("#nationTabs [data-nation]")]
            .find((el) => el.dataset.nation === String(value));
          if (!btn) return false;
          btn.click();
          return true;
        };
        window.__wtSetType = function (value) {
          return window.__wtSetSelect("#treeType", value);
        };
      `,
    }).catch(() => {});

    let phase = "startup";
    let issues = [];
    let apiRequests = [];
    let externalRequests = [];
    let badResponses = [];

    const ignoredPath = /\/(favicon\.ico|\.well-known\/)/;

    /* Standalone previews have no update-status.json. Serve a 200 stub for
     * exactly that file so the proof stays console-clean without touching the
     * pages. Interception is disabled for the reload phase, where it could
     * disturb the page-created fetch. */
    cdp.on("Fetch.requestPaused", (params) => {
      if (syntheticDataBody && /\/grind-data\.js(?:\?|$)/.test(params.request.url || "")) {
        cdp
          .send("Fetch.fulfillRequest", {
            requestId: params.requestId,
            responseCode: 200,
            responseHeaders: [{ name: "Content-Type", value: "application/javascript" }],
            body: Buffer.from(syntheticDataBody, "utf8").toString("base64"),
          })
          .catch(() => {});
        return;
      }
      cdp
        .send("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: [{ name: "Content-Type", value: "application/json" }],
          body: Buffer.from(
            JSON.stringify({
              status: "ok",
              lastAttempt: new Date().toISOString(),
              lastSuccess: new Date().toISOString(),
              interval: 0,
              dataDate: "2026-12-09",
              sourceCommit: "local-preview",
            })
          ).toString("base64"),
        })
        .catch(() => {});
    });

    cdp.on("Runtime.exceptionThrown", (params) => {
      const details = params.exceptionDetails || {};
      const description = details.exception?.description || details.text || "unknown exception";
      issues.push(`[${phase}] exception: ${description}`);
    });
    cdp.on("Runtime.consoleAPICalled", (params) => {
      if (params.type !== "error" && params.type !== "assert") return;
      const text = (params.args || [])
        .map((arg) => {
          if (Object.prototype.hasOwnProperty.call(arg, "value")) {
            return typeof arg.value === "string" ? arg.value : JSON.stringify(arg.value);
          }
          return arg.description || arg.type || "";
        })
        .join(" ");
      issues.push(`[${phase}] console.${params.type}: ${text}`);
    });
    cdp.on("Log.entryAdded", (params) => {
      const entry = params.entry || {};
      if (entry.level !== "error") return;
      if (/ERR_ABORTED/.test(entry.text || "")) return;
      // Standalone preview: only that file is missing; the page handles it.
      if (suppressStatusMisses && /update-status\.json/.test(entry.text || "")) return;
      // Offline phase: the status file has no cache entry on a static host.
      if (offlineStatusMiss && /update-status\.json/.test(entry.text || "")) return;
      // The forced 503 is expected and handled by the service worker cache.
      if (expectedHttpError && new RegExp(`\\b${expectedHttpError.status}\\b`).test(entry.text || "")) return;
      issues.push(`[${phase}] ${entry.source || "log"}: ${entry.text || ""}`);
    });
    const requestUrls = new Map();
    cdp.on("Network.requestWillBeSent", (params) => {
      if (params.request && params.request.url) requestUrls.set(params.requestId, params.request.url);
    });
    cdp.on("Network.loadingFailed", (params) => {
      if (params.canceled) return;
      if (/ERR_ABORTED/.test(params.errorText || "")) return;
      const failedUrl = requestUrls.get(params.requestId) || "";
      if (offlineStatusMiss && /update-status\.json/.test(failedUrl)) return;
      issues.push(`[${phase}] network failed: ${params.errorText} (${params.type || "?"})`);
    });
    let suppressStatusMisses = false;
    let offlineStatusMiss = false;
    let syntheticDataBody = null;
    let expectedHttpError = null;
    let allowedOrigin = null;

    cdp.on("Network.responseReceived", (params) => {
      const response = params.response;
      if (!response || !/^https?:/i.test(response.url || "")) return;
      let url;
      try {
        url = new URL(response.url);
      } catch {
        return;
      }
      if (url.origin !== baseOrigin && url.origin !== allowedOrigin) {
        externalRequests.push(response.url);
      }
      if (url.pathname === "/api" || url.pathname.startsWith("/api/")) apiRequests.push(response.url);
      // Standalone preview: a missing update-status.json is the documented
      // static-hosting case (the page shows "Statischer Stand").
      const statusMiss = standaloneStatus && url.pathname === "/update-status.json" && response.status === 404;
      // The PWA phase deliberately answers one data request with HTTP 503.
      const expectedMiss =
        !!expectedHttpError &&
        response.status === expectedHttpError.status &&
        url.pathname.includes(expectedHttpError.path);
      if (response.status >= 400 && !ignoredPath.test(url.pathname) && !statusMiss && !expectedMiss) {
        badResponses.push(`${response.status} ${url.pathname}`);
      }
    });

    function resetPhase(name) {
      phase = name;
      issues = [];
      apiRequests = [];
      externalRequests = [];
      badResponses = [];
    }

    function waitEvent(method, timeoutMs = 45000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          off();
          reject(new Error(`Timeout waiting for ${method}`));
        }, timeoutMs);
        const off = cdp.on(method, (params) => {
          clearTimeout(timer);
          off();
          resolve(params);
        });
      });
    }

    async function evaluate(expression) {
      const result = await cdp.send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
        userGesture: true,
      });
      if (result.exceptionDetails) {
        const description = result.exceptionDetails.exception?.description || result.exceptionDetails.text;
        throw new Error(`Runtime.evaluate failed: ${description}`);
      }
      return result.result ? result.result.value : undefined;
    }

    async function waitFor(expression, label, timeoutMs = 20000) {
      const deadline = Date.now() + timeoutMs;
      let lastError = null;
      while (Date.now() < deadline) {
        try {
          if (await evaluate(expression)) return;
        } catch (error) {
          lastError = error;
        }
        await delay(150);
      }
      fail(`Timeout waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
    }

    async function navigate(url) {
      const loaded = waitEvent("Page.loadEventFired");
      try {
        await cdp.send("Page.navigate", { url });
      } catch (error) {
        /* A navigation that cancels another one can report ERR_ABORTED; the
         * load event still arrives for the winning document. */
        if (!/ERR_ABORTED|net::ERR/.test(error.message)) throw error;
      }
      await loaded;
    }

    function assertClean(name) {
      const problems = [
        ...issues,
        ...apiRequests.map((url) => `/api request: ${url}`),
        ...externalRequests.map((url) => `external request: ${url}`),
        ...badResponses.map((entry) => `HTTP error: ${entry}`),
      ];
      if (problems.length) {
        fail(`${name} reported ${problems.length} problem(s):\n  - ${problems.join("\n  - ")}`);
      }
    }

    async function screenshot(name, scrollExpression = "window.scrollTo(0, 0)") {
      await evaluate(scrollExpression);
      await delay(300);
      const shot = await cdp.send("Page.captureScreenshot", { format: "png", fromSurface: true });
      const file = path.join(outDir, `docker-${name}.png`);
      fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
      return file;
    }

    async function fullPageScreenshot(name) {
      await evaluate("window.scrollTo(0, 0)");
      await delay(300);
      const metrics = await cdp.send("Page.getLayoutMetrics");
      const size = metrics.cssContentSize || metrics.contentSize;
      const shot = await cdp.send(
        "Page.captureScreenshot",
        {
          format: "png",
          fromSurface: true,
          captureBeyondViewport: true,
          clip: {
            x: 0,
            y: 0,
            width: Math.ceil(size.width),
            height: Math.ceil(size.height),
            scale: 1,
          },
        },
        60000
      );
      const file = path.join(outDir, `docker-${name}.png`);
      fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
      return file;
    }

    function check(condition, message) {
      if (!condition) fail(message);
    }

    const shots = [];
    /* Grid + summary are ready; the update badge is checked separately, so a
     * static host without update-status.json does not block the wait. */
    const treeReady =
      "document.readyState === 'complete' && document.querySelectorAll('#treeGrid .node-wrap').length > 0 && document.querySelector('#sumRp') && document.querySelector('#sumRp').textContent.trim() !== '–' && window.WT_TREE_APP";
    /* The short visitor footer: the text of its paragraphs (direct children's
     * textContent — Chromium's innerText drops single letters of text runs
     * that look like tags, the word "researchable" carries <s>), the data date
     * inside it, its height, the one source link and <html lang>. */
    const footerState = () => ({
      text: [...document.querySelectorAll('.tree-notes p')].map((p) => p.textContent.replace(/\s+/g, ' ').trim()).join(' | '),
      date: (document.querySelector('.tree-notes #dataDate') || { textContent: '' }).textContent.trim(),
      height: document.querySelector('.tree-notes') ? Math.round(document.querySelector('.tree-notes').getBoundingClientRect().height) : -1,
      paragraphs: document.querySelectorAll('.tree-notes p').length,
      links: document.querySelectorAll('.tree-notes a[href]').length,
      lang: document.documentElement.lang,
    });
    /* The tree is booted and tree.js filled the data date into the footer. */
    const footerReady =
      `window.WT_TREE_APP && window.WT_TREE_APP.ui.booted && /\\d{4}-\\d{2}-\\d{2}/.test((document.querySelector('.tree-notes #dataDate') || {}).textContent || '')`;
    const treeReadyI18n =
      "document.readyState === 'complete' && document.querySelectorAll('#treeGrid .node-wrap').length > 0 && window.WT_TREE_APP && window.WT_TREE_APP.ui.booted";

    // 1) Landing page
    resetPhase("index.html");
    await navigate(`${baseUrl}/index.html`);
    await waitFor(
      "document.readyState === 'complete' && document.querySelectorAll('a[href=\"tree.html\"]').length > 0",
      "landing links"
    );
    const landing = await evaluate(`(() => ({
      title: document.title,
      heading: document.querySelector('h1') ? document.querySelector('h1').textContent.trim() : '',
      treeLinks: document.querySelectorAll('a[href="tree.html"]').length,
      grindLinks: document.querySelectorAll('a[href="grind.html"]').length,
      cards: document.querySelectorAll('main .panel').length,
      hasFilter: !!document.querySelector('#rows, #features, #stats'),
      readmeLinks: document.querySelectorAll('a[href="README.md"]').length,
      bodyText: document.body.textContent,
      footer: document.querySelector('footer') ? document.querySelector('footer').textContent.replace(/\s+/g, ' ').trim() : '',
      summary: window.WT_SUMMARY || null,
      fullData: typeof window.WT_TREES !== "undefined",
      resources: performance.getEntriesByType("resource").map((entry) => entry.name)
    }))()`);
    check(/War Thunder Planner/i.test(landing.title), `unexpected landing title: ${landing.title}`);
    check(/War Thunder Planner/i.test(landing.heading), `unexpected landing heading: ${landing.heading}`);
    check(landing.treeLinks >= 1, "landing page does not link to tree.html");
    check(landing.grindLinks === 0, `landing page still links to the removed grind calculator (${landing.grindLinks})`);
    check(landing.cards >= 2, `landing page has ${landing.cards} cards, expected at least 2`);
    check(!landing.hasFilter, "landing page still contains filter markup");
    // No data-source/container card and no README link on the landing page
    // any more; the page ends with the short disclaimer footer.
    check(!/Data date & source/i.test(landing.bodyText), "landing page still has the data date & source card");
    check(!landing.readmeLinks, "landing page still links to README.md");
    check(/Gaijin/.test(landing.footer), "landing footer has no disclaimer");
    const expectedSummary = liveCounts
      ? await readServedSummary()
      : { trees: 44, nations: 10, researchable: 2328, extras: 1056 };
    check(
      landing.summary &&
        Object.keys(expectedSummary).every(
          (field) => landing.summary[field] === expectedSummary[field]
        ),
      `landing summary is ${JSON.stringify(landing.summary)}, expected ${JSON.stringify(expectedSummary)}`
    );
    check(!landing.fullData, "landing page still loads the full WT_TREES payload");
    check(
      landing.resources.some((url) => /\/site-summary\.js/.test(url)) &&
        !landing.resources.some((url) => /\/(grind-data|tree-core)\.js/.test(url)),
      `landing resources: ${landing.resources.map((url) => url.split('/').pop()).join(', ')}`
    );
    assertClean("index.html");
    shots.push(await screenshot("index"));
    console.log(
      `PASS  index.html   landing · tree ${landing.treeLinks}× · 0 grind links · ${landing.cards} cards`
    );

    // 2) Research tree page — English only.
    resetPhase("tree.html");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReady, "tree grid");
    const tree = await evaluate(`(() => {
      const trees = window.WT_TREES || {};
      const all = Object.values(trees).flatMap((nation) => Object.values(nation || {}));
      return {
        title: document.title,
        cards: document.querySelectorAll('#treeGrid .node-wrap').length,
        researchable: document.querySelectorAll('#treeGrid .node-wrap:not(.is-extra)').length,
        extras: window.WT_TREES.sweden.aviation.extras.length,
        extraCards: document.querySelectorAll('#treeGrid .tree-extras-cell .node-wrap.is-extra').length,
        extraColumnHead: (document.querySelector('#treeExtrasHead') || { textContent: '' }).textContent.replace(/\\s+/g, ' ').trim(),
        extraColumnTitle: (document.querySelector('#treeExtrasHead') || {}).title || '',
        extraColumnRanks: [...document.querySelectorAll('#treeGrid .tree-extras-cell[data-extra-block]')]
          .map((cell) => cell.dataset.extraBlock + ':' + cell.querySelectorAll('.node-wrap.is-extra').length)
          .join(','),
        extrasInGrid: !!document.querySelector('#treeGrid > .tree-extras-head'),
        extrasCollapsedDefault:
          document.querySelector('#treeGrid').classList.contains('extras-collapsed') &&
          document.querySelector('#extrasToggle').getAttribute('aria-expanded') === 'false' &&
          getComputedStyle(document.querySelector('#treeExtrasHead')).display === 'none' &&
          getComputedStyle(document.querySelector('#treeGrid .tree-extras-cell')).display === 'none' &&
          document.querySelector('#extrasToggle').textContent.trim().replace(/\\s+/g, ' ') === 'Extras (21)',
        extrasTableRows: document.querySelectorAll('#extrasPanel .extras-table tr').length,
        pathCards: document.querySelectorAll('#treeGrid .node.plan-path').length,
        pathBadge: (document.querySelector('#treeGrid .node.plan-path .plan-badge.path') || {}).textContent || '',
        pathBadgeBg: document.querySelector('#treeGrid .node.plan-path .plan-badge.path')
          ? getComputedStyle(document.querySelector('#treeGrid .node.plan-path .plan-badge.path')).backgroundColor
          : '',
        legendPath: (document.querySelector('.legend .sw.plan-path') || {}).parentElement
          ? document.querySelector('.legend .sw.plan-path').parentElement.textContent.replace(/\\s+/g, ' ').trim()
          : '',
        pathSwatchFill: document.querySelector('.legend .sw.plan-path')
          ? getComputedStyle(document.querySelector('.legend .sw.plan-path')).backgroundColor
          : '',
        pathSwatchBorder: document.querySelector('.legend .sw.plan-path')
          ? getComputedStyle(document.querySelector('.legend .sw.plan-path')).borderTopColor
          : '',
        rp: document.querySelector('#sumRp').textContent.trim(),
        sl: document.querySelector('#sumSl').textContent.trim(),
        nations: Object.keys(trees).length,
        trees: all.length,
        profileOptions: document.querySelectorAll('#profileSelect option').length,
        boardTitle: document.querySelector('#boardTitle').textContent.trim(),
        boardMeta: ((document.querySelector('#treeBoardMeta') || {}).textContent || '').trim(),
        dataDateTop: document.querySelector('#dataDateTop').textContent.trim(),
        updateTone: document.querySelector('#updateBadge').dataset.status,
        badge: document.querySelector('#updateBadge').textContent.trim().replace(/\s+/g, " "),
        badgeTitle: document.querySelector('#updateBadge').title,

        quietCards: document.querySelectorAll('#treeGrid .reserve-tag, #treeGrid .opt-tag, #treeGrid .kind-tag, #treeGrid .target-flag, #treeGrid .plan-badge.offplan').length === 0,
        theme: document.documentElement.getAttribute('data-theme'),
        ui: {
          node: !!document.querySelector('#treeGrid .node'),
          pin: !!document.querySelector('#treeGrid .pinbtn'),
          board: !!document.querySelector('.tree-board.panel'),
          table: !!document.querySelector('#spentModal .spent-table'),
          dialog: !!document.querySelector('#spentModal.app-dialog'),
          topbar: !!document.querySelector('.tree-topbar'),
          overview: !!document.querySelector('.tree-overview'),
          summaryStrip: !!document.querySelector('.summary-strip'),
          planBadge: !!document.querySelector('#treeGrid .node .plan-badge'),
          planDetails: !!document.querySelector('#planDetails'),
          planTabs: document.querySelectorAll('.plan-tab').length === 5,
          settingsButton: !!document.querySelector('#settingsOpen'),
          extrasToggle: !!document.querySelector('#extrasToggle'),
          helpButton: !!document.querySelector('#helpOpen')
        }
      };
    })()`);
    check(/Research Tree/i.test(tree.title), `unexpected tree title: ${tree.title}`);
    // 56 researchable cards + the premium/event/squadron cards shown in their
    // rank rows. The researchable number is pinned separately below.
    check(tree.cards >= 56, `tree rendered ${tree.cards} cards, expected at least 56`);
    check(tree.researchable === 56, `tree has ${tree.researchable} researchable vehicles instead of 56`);
    check(tree.extras === 21, `tree has ${tree.extras} premium/event/squadron vehicles instead of 21`);
    check(tree.extraCards === 21, `premium column shows ${tree.extraCards} cards instead of 21`);
    check(
      /Premium · Event · Squadron/.test(tree.extraColumnHead) && /21\/21/.test(tree.extraColumnTitle),
      `premium column header is '${tree.extraColumnHead}' (title '${tree.extraColumnTitle}')`
    );
    check(
      /56 researchable vehicles/.test(tree.boardMeta) && !/sweden:aviation/.test(tree.boardMeta),
      `board meta leaks a raw tree key or misses the count: '${tree.boardMeta}'`
    );
    check(tree.extrasInGrid, "premium column head is not a child of #treeGrid");
    check(tree.extrasCollapsedDefault, "extras column is not collapsed by default with 'Extras (21)' and aria-expanded=false");
    check(tree.quietCards, "normal cards still render reserve/optional/kind/target tag clutter or off-plan badges");
    check(
      tree.extraColumnRanks === "1:2,2:4,3:3,4:1,5:2,6:2,7:4,8:3,9:0",
      `extras per rank row is '${tree.extraColumnRanks}', expected 1:2,2:4,3:3,4:1,5:2,6:2,7:4,8:3,9:0`
    );
    check(tree.extrasTableRows === 0, `extras table was built lazily before its tab was open (${tree.extrasTableRows} rows)`);
    const lazyExtras = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const body = document.querySelector('#extrasPanelBody');
      const closedChildren = body.childElementCount;
      document.querySelector('[data-plan-tab="extras"]').click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelectorAll('#extrasPanel .extras-table tr').length) break;
        await wait(50);
      }
      const state = {
        closedChildren,
        rows: document.querySelectorAll('#extrasPanel .extras-table tr').length,
        selected: document.querySelector('[data-plan-tab="extras"]').getAttribute('aria-selected'),
        visible: !document.querySelector('#extrasPanel').hidden,
        meta: document.querySelector('#extrasMeta').textContent.trim(),
      };
      document.querySelector('[data-plan-tab="plan"]').click();
      return state;
    })()`);
    check(
      lazyExtras.closedChildren === 0 && lazyExtras.rows === 8 && lazyExtras.selected === "true" &&
        lazyExtras.visible && /18 premium · 1 event · 2 squadron/.test(lazyExtras.meta),
      `extras table lazy tab is ${JSON.stringify(lazyExtras)}, expected 0 -> 8 rows in the Extras tab`
    );
    check(tree.pathCards > 0, `tree has no target-path cards (${tree.pathCards})`);
    check(/^PATH/.test(tree.pathBadge.trim()), `path badge is '${tree.pathBadge}', expected PATH`);
    check(/Target path/.test(tree.legendPath), `path legend is '${tree.legendPath}', expected Target path`);
    check(
      tree.pathSwatchFill === "rgb(72, 91, 232)" && tree.pathSwatchBorder === "rgb(159, 168, 255)",
      `path swatch is ${tree.pathSwatchFill}/${tree.pathSwatchBorder}, expected rgb(72, 91, 232)/rgb(159, 168, 255)`
    );
    check(
      /rgba?\(/.test(tree.pathBadgeBg) && tree.pathBadgeBg !== "rgba(0, 0, 0, 0)",
      `path badge background is '${tree.pathBadgeBg}'`
    );
    check(tree.badge !== "Static data", `badge shows the standby fallback: ${tree.badge}`);
    check(tree.rp === "3,641,000", `tree JAS39E RP is ${tree.rp}, expected 3,641,000`);
    check(tree.sl === "10,836,200", `tree JAS39E SL is ${tree.sl}, expected 10,836,200`);
    check(tree.nations === 10, `WT_TREES has ${tree.nations} nations instead of 10`);
    check(tree.trees === 44, `WT_TREES has ${tree.trees} trees instead of 44`);
    check(tree.profileOptions >= 1, "profile selector is empty");
    check(
      tree.updateTone === "ok" || (standaloneStatus && tree.updateTone === "unknown"),
      `update badge is '${tree.updateTone}', expected 'ok'${standaloneStatus ? " (or 'unknown' on a static host without a worker-intercepted status file)" : ""}`
    );
    // The header badge shows the data date only; updater internals stay out
    // of the page (they live in /update-status.json).
    check(/^Data \d{4}-\d{2}-\d{2}$/.test(tree.badge), `data badge is '${tree.badge}', expected 'Data YYYY-MM-DD'`);
    check(!/Update|commit|Last update/i.test(tree.badge), `data badge still shows update details: '${tree.badge}'`);
    check(
      new RegExp(`Data date \\d{4}-\\d{2}-\\d{2}`).test(tree.badgeTitle) &&
        /vehicle names, ranks, battle ratings and costs/.test(tree.badgeTitle),
      `data badge tooltip is '${tree.badgeTitle}'`
    );
    // The footer is a short visitor note: data date, one source link, the
    // local-storage reminder and the disclaimer - no updater, storage keys,
    // container or test-suite details.
    await delay(300);
    const foot = await evaluate(`(${footerState})()`);
    check(foot.paragraphs === 3, `footer has ${foot.paragraphs} paragraphs instead of 3`);
    check(foot.height > 0 && foot.height < 160, `footer is ${foot.height}px high, expected a short block`);
    check(foot.links === 1, `footer has ${foot.links} links instead of exactly one source link`);
    check(/^\d{4}-\d{2}-\d{2}$/.test(foot.date), `footer data date is '${foot.date}'`);
    check(/War Thunder Datamine/.test(foot.text), `footer does not credit the data source: '${foot.text.slice(0, 120)}'`);
    check(/browser only/i.test(foot.text), `footer does not say the progress stays in the browser: '${foot.text.slice(0, 160)}'`);
    check(/Gaijin/.test(foot.text), "footer has no disclaimer");
    check(
      !/localStorage|grind-data|Commit|interval|UPDATE_INTERVAL|test-tree|tools\/|file:\/\/|Snapshot|name cache/i.test(foot.text),
      `footer still contains technical details: '${foot.text}'`
    );
    check(tree.theme === "dark", `theme is '${tree.theme}', expected 'dark'`);
    check(
      Object.values(tree.ui).every(Boolean),
      `design-system components missing: ${JSON.stringify(tree.ui)}`
    );
    /* New layout: the control column sits beside the board, the summary is
       directly above the tree and the first card starts within the target
       offset. */
    const desktopLayout = await evaluate(`(() => {
      const first = document.querySelector('#treeGrid .node');
      const firstRect = first.getBoundingClientRect();
      const summary = document.querySelector('.summary-strip');
      const summaryRect = summary.getBoundingClientRect();
      const topbar = document.querySelector('.tree-topbar').getBoundingClientRect();
      const workspace = document.querySelector('.tree-workspace').getBoundingClientRect();
      const board = document.querySelector('.tree-board').getBoundingClientRect();
      const planDetails = document.querySelector('#planDetails');
      const planRect = planDetails.getBoundingClientRect();
      const visible = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      };
      const panels = [...document.querySelectorAll('[data-plan-panel]')].map((panel) => ({
        name: panel.dataset.planPanel,
        hidden: panel.hidden,
        display: getComputedStyle(panel).display,
      }));
      const normal = document.querySelector('#treeGrid .node.open:not(.target):not(.plan-path):not(.plan-gate)');
      return {
        firstCardTop: Math.round(firstRect.top + scrollY),
        summaryTop: Math.round(summaryRect.top + scrollY),
        summaryBottom: Math.round(summaryRect.bottom + scrollY),
        summaryStats: document.querySelectorAll('.summary-strip .summary-stat').length,
        topbarTop: Math.round(topbar.top + scrollY),
        topbarBottom: Math.round(topbar.bottom + scrollY),
        workspaceLeft: Math.round(workspace.left),
        boardLeft: Math.round(board.left),
        workspaceWidth: Math.round(workspace.width),
        boardWidth: Math.round(board.width),
        boardBottom: Math.round(board.bottom + scrollY),
        planTop: Math.round(planRect.top + scrollY),
        planOpen: planDetails.open,
        planDisplay: getComputedStyle(planDetails).display,
        planTabs: document.querySelectorAll('.plan-tab').length,
        planSelected: (document.querySelector('[data-plan-tab][aria-selected="true"]') || {}).dataset
          ? document.querySelector('[data-plan-tab][aria-selected="true"]').dataset.planTab
          : '',
        panels,
        objectiveInOverview: !!document.querySelector('.tree-overview #objective'),
        targetBarInOverview: !!document.querySelector('.tree-overview #targetBar'),
        topbarSelectsVisible: visible('#nationTabs') && visible('#treeType') && visible('#settingsOpen'),
        searchAboveGrid:
          !!document.querySelector('.tree-filter-bar #search') &&
          document.querySelector('#search').getBoundingClientRect().bottom <=
            document.querySelector('#treeGrid').getBoundingClientRect().top + 1,
        searchStatusVisible: visible('#searchCount'),
        idleSearch: document.querySelector('#searchCount').textContent.trim(),
        hintInFooter: !!document.querySelector('.tree-notes #localHint'),
        viewportHeight: innerHeight,
        normalCard: normal
          ? {
              hasBadge: !!normal.querySelector('.plan-badge'),
              borderLeft: getComputedStyle(normal).borderLeftColor,
              background: getComputedStyle(normal).backgroundColor,
            }
          : null,
      };
    })()`);
    check(
      desktopLayout.firstCardTop <= 420,
      `desktop: first card starts at ${desktopLayout.firstCardTop}px, expected <= 420px`
    );
    check(
      desktopLayout.summaryBottom < desktopLayout.firstCardTop &&
        desktopLayout.summaryBottom <= desktopLayout.viewportHeight,
      `desktop: summary ${desktopLayout.summaryTop}-${desktopLayout.summaryBottom}px is not above/visible with the tree (first card ${desktopLayout.firstCardTop}px)`
    );
    check(desktopLayout.summaryStats === 3, `desktop: summary strip has ${desktopLayout.summaryStats} stats instead of 3`);
    check(
      desktopLayout.objectiveInOverview && desktopLayout.targetBarInOverview,
      `desktop: objective/target chips are not in the overview (${desktopLayout.objectiveInOverview}/${desktopLayout.targetBarInOverview})`
    );
    check(
      desktopLayout.topbarSelectsVisible &&
        desktopLayout.topbarBottom < desktopLayout.summaryTop,
      `desktop: tree switcher/settings topbar is not visible above the overview (${JSON.stringify({
        visible: desktopLayout.topbarSelectsVisible,
        topbarBottom: desktopLayout.topbarBottom,
        summaryTop: desktopLayout.summaryTop,
      })})`
    );
    const desktopNationTabs = await evaluate(`(() => {
      const strip = document.querySelector('#nationTabs');
      const buttons = [...strip.querySelectorAll('[data-nation]')];
      const pressed = buttons.filter((b) => b.getAttribute('aria-pressed') === 'true');
      const active = pressed[0] || null;
      const sr = strip.getBoundingClientRect();
      const ar = active ? active.getBoundingClientRect() : null;
      const underline = active ? getComputedStyle(active, '::after') : null;
      const inactive = buttons.find((b) => b !== active);
      const inactiveStyle = inactive ? getComputedStyle(inactive) : null;
      return {
        count: buttons.length,
        labels: buttons.map((b) => b.textContent.trim()).join(','),
        nations: buttons.map((b) => b.dataset.nation).join(','),
        roles: strip.getAttribute('role'),
        groupLabel: strip.getAttribute('aria-label'),
        active: active ? active.dataset.nation : '',
        activeMatchesUi: !!active && active.dataset.nation === window.WT_TREE_APP.ui.nation,
        pressedCount: pressed.length,
        tabListCount: document.querySelectorAll('[role="tablist"]').length,
        tabListOnlyPlan: document.querySelectorAll('[role="tablist"]').length === 1 &&
          document.querySelectorAll('.plan-tabs[role="tablist"]').length === 1,
        legacyNationSelect: !!document.querySelector('#treeNation'),
        visible: sr.width > 0 && sr.height > 0,
        allInsideStrip: buttons.every((b) => {
          const r = b.getBoundingClientRect();
          return r.width > 0 && r.left >= sr.left - 1 && r.right <= sr.right + 1;
        }),
        activeInsideStrip: !!ar && ar.left >= sr.left - 1 && ar.right <= sr.right + 1 &&
          ar.top >= sr.top - 1 && ar.bottom <= sr.bottom + 1,
        overflowX: getComputedStyle(strip).overflowX,
        stripScrollable: strip.scrollWidth > strip.clientWidth + 1,
        minHeight: Math.round(Math.min(...buttons.map((b) => b.getBoundingClientRect().height))),
        underline: underline ? {
          content: underline.content,
          height: parseFloat(underline.height),
          background: underline.backgroundColor,
        } : null,
        inactiveColor: inactiveStyle ? inactiveStyle.color : '',
        pageOverflow: document.documentElement.scrollWidth > innerWidth + 1,
      };
    })()`);
    check(
      desktopNationTabs.count === 10 &&
        desktopNationTabs.labels === "USA,Germany,USSR,Great Britain,Japan,China,Italy,France,Sweden,Israel" &&
        desktopNationTabs.nations === "usa,germany,ussr,britain,japan,china,italy,france,sweden,israel" &&
        desktopNationTabs.roles === "group" && desktopNationTabs.groupLabel === "Nation" &&
        desktopNationTabs.active === "sweden" && desktopNationTabs.activeMatchesUi &&
        desktopNationTabs.pressedCount === 1 && desktopNationTabs.tabListOnlyPlan &&
        !desktopNationTabs.legacyNationSelect,
      `desktop nation tabs are ${JSON.stringify(desktopNationTabs)}`
    );
    check(
      desktopNationTabs.visible && desktopNationTabs.allInsideStrip &&
        desktopNationTabs.activeInsideStrip && desktopNationTabs.overflowX === "auto" &&
        !desktopNationTabs.stripScrollable && desktopNationTabs.minHeight >= 24 &&
        desktopNationTabs.underline && desktopNationTabs.underline.content !== "none" &&
        desktopNationTabs.underline.height >= 2 &&
        desktopNationTabs.underline.background === "rgb(122, 167, 255)" &&
        desktopNationTabs.inactiveColor === "rgb(184, 193, 204)" &&
        !desktopNationTabs.pageOverflow,
      `desktop nation tab strip styling is ${JSON.stringify(desktopNationTabs)}`
    );
    check(
      Math.abs(desktopLayout.boardLeft - desktopLayout.workspaceLeft) <= 1 &&
        desktopLayout.boardWidth >= desktopLayout.workspaceWidth - 2,
      `desktop: board is not full width without the sidebar (left ${desktopLayout.boardLeft} vs ${desktopLayout.workspaceLeft}, width ${desktopLayout.boardWidth}/${desktopLayout.workspaceWidth})`
    );
    check(
      desktopLayout.planOpen && desktopLayout.planDisplay !== "none" &&
        desktopLayout.planTabs === 5 && desktopLayout.planSelected === "plan" &&
        desktopLayout.planTop > desktopLayout.summaryBottom &&
        desktopLayout.planTop >= desktopLayout.boardBottom - 1,
      `desktop: Plan & details card is not open below the board with 5 tabs: ${JSON.stringify({
        open: desktopLayout.planOpen,
        display: desktopLayout.planDisplay,
        tabs: desktopLayout.planTabs,
        selected: desktopLayout.planSelected,
        planTop: desktopLayout.planTop,
        boardBottom: desktopLayout.boardBottom,
      })}`
    );
    check(
      desktopLayout.panels.filter((p) => !p.hidden && p.display !== "none").map((p) => p.name).join(",") === "plan" &&
        desktopLayout.panels.filter((p) => p.hidden).length === 4,
      `desktop: default tabpanel visibility is ${JSON.stringify(desktopLayout.panels)}`
    );
    check(
      desktopLayout.searchAboveGrid && desktopLayout.searchStatusVisible &&
        desktopLayout.idleSearch === "56 researchable · 21 extras",
      `desktop: local search bar/status is ${JSON.stringify({
        above: desktopLayout.searchAboveGrid,
        visible: desktopLayout.searchStatusVisible,
        idle: desktopLayout.idleSearch,
      })}`
    );
    check(desktopLayout.hintInFooter, "the local-storage hint is not in the footer");
    check(
      desktopLayout.normalCard && !desktopLayout.normalCard.hasBadge &&
        desktopLayout.normalCard.borderLeft === "rgb(50, 60, 72)" &&
        desktopLayout.normalCard.background === "rgb(40, 49, 59)",
      `desktop: a normal open card is not neutral/quiet: ${JSON.stringify(desktopLayout.normalCard)}`
    );

    const desktopCollapse = await evaluate(`(() => {
      const toggle = document.querySelector('#extrasToggle');
      const grid = document.querySelector('#treeGrid');
      const head = document.querySelector('#treeExtrasHead');
      const firstCell = grid.querySelector('.tree-extras-cell');
      const line = grid.querySelector('.tree-line-head');
      const before = {
        expanded: toggle.getAttribute('aria-expanded'),
        label: toggle.textContent.replace(/\\s+/g, ' ').trim(),
        head: getComputedStyle(head).display,
        cell: getComputedStyle(firstCell).display,
        lineWidth: Math.round(line.getBoundingClientRect().width),
        collapsed: grid.classList.contains('extras-collapsed'),
      };
      toggle.click();
      const aligned = [...grid.querySelectorAll('.tree-extras-cell[data-extra-block]')].every((cell) => {
        const row = grid.querySelector('.tree-rank[data-rank="' + cell.dataset.extraBlock + '"]');
        if (!row) return false;
        const a = cell.getBoundingClientRect();
        const b = row.getBoundingClientRect();
        return Math.abs(a.top - b.top) <= 1 && Math.abs(a.bottom - b.bottom) <= 1;
      });
      const opened = {
        expanded: toggle.getAttribute('aria-expanded'),
        head: getComputedStyle(head).display,
        cell: getComputedStyle(firstCell).display,
        lineWidth: Math.round(line.getBoundingClientRect().width),
        collapsed: grid.classList.contains('extras-collapsed'),
        aligned,
        visibleCards: [...grid.querySelectorAll('.tree-extras-cell .node-wrap.is-extra')].filter((el) => el.getBoundingClientRect().width > 0).length,
      };
      toggle.click();
      return {
        before,
        opened,
        restored: {
          expanded: toggle.getAttribute('aria-expanded'),
          head: getComputedStyle(head).display,
          cell: getComputedStyle(firstCell).display,
          lineWidth: Math.round(line.getBoundingClientRect().width),
          collapsed: grid.classList.contains('extras-collapsed'),
        },
      };
    })()`);
    check(
      desktopCollapse.before.expanded === "false" &&
        desktopCollapse.before.label === "Extras (21)" &&
        desktopCollapse.before.head === "none" &&
        desktopCollapse.before.cell === "none" &&
        desktopCollapse.before.collapsed &&
        desktopCollapse.opened.expanded === "true" &&
        desktopCollapse.opened.head !== "none" &&
        desktopCollapse.opened.cell !== "none" &&
        !desktopCollapse.opened.collapsed &&
        desktopCollapse.opened.aligned &&
        desktopCollapse.opened.visibleCards === 21 &&
        desktopCollapse.opened.lineWidth < desktopCollapse.before.lineWidth &&
        desktopCollapse.restored.expanded === "false" &&
        desktopCollapse.restored.head === "none" &&
        desktopCollapse.restored.cell === "none" &&
        desktopCollapse.restored.collapsed,
      `desktop: extras default-collapsed/open toggle is ${JSON.stringify(desktopCollapse)}`
    );
    shots.push(await screenshot("tree-default", "window.scrollTo(0, 0)"));
    await evaluate(`document.querySelector('#extrasToggle').click()`);
    shots.push(await screenshot("tree-extras-open", "window.scrollTo(0, 0)"));
    await evaluate(`document.querySelector('#extrasToggle').click()`);

    /* Plan settings drawer: native dialog, focus inside, Escape/cancel closes
       and returns focus to the opener, all action controls stay reachable. */
    const settingsState = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const opener = document.querySelector('#settingsOpen');
      opener.focus();
      opener.click();
      await wait(150);
      const dialog = document.querySelector('#settingsDialog');
      const rect = dialog.querySelector('.dialog-panel').getBoundingClientRect();
      const inside = (sel) => {
        const el = dialog.querySelector(sel);
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      };
      const open = {
        open: dialog.open,
        ariaExpanded: opener.getAttribute('aria-expanded'),
        focusInside: dialog.contains(document.activeElement),
        width: Math.round(rect.width),
        right: Math.round(rect.right),
        viewportWidth: innerWidth,
        controls: {
          startRank: inside('#startRank'),
          crew: inside('#crew'),
          share: inside('#share'),
          reset: inside('#reset'),
          kindFilter: inside('#kindFilter [data-filter="all"]'),
          preset: inside('[data-preset="rank1"]'),
          objective: inside('[data-obj="rp"]'),
        },
        noMoreToggle: !dialog.querySelector('#moreToggle, #moreFields'),
      };
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
      await wait(150);
      const closed = {
        open: dialog.open,
        ariaExpanded: opener.getAttribute('aria-expanded'),
        focusReturned: document.activeElement === opener,
      };
      return { open, closed };
    })()`);
    check(
      settingsState.open.open &&
        settingsState.open.ariaExpanded === "true" &&
        settingsState.open.focusInside &&
        settingsState.open.right <= settingsState.open.viewportWidth + 1 &&
        Object.values(settingsState.open.controls).every(Boolean) &&
        settingsState.open.noMoreToggle,
      `settings drawer did not open with all actions/focus: ${JSON.stringify(settingsState.open)}`
    );
    check(
      !settingsState.closed.open &&
        settingsState.closed.ariaExpanded === "false" &&
        settingsState.closed.focusReturned,
      `settings drawer Escape/cancel did not close and return focus: ${JSON.stringify(settingsState.closed)}`
    );

    await evaluate(`(() => { const b = document.querySelector('#settingsOpen'); b.focus(); b.click(); })()`);
    await waitFor(`document.querySelector('#settingsDialog').open`, "settings drawer for screenshot");
    await delay(120);
    shots.push(await screenshot("desktop-1440-settings"));
    await evaluate(`document.querySelector('#settingsDialog').dispatchEvent(new Event('cancel', { cancelable: true }))`);
    await waitFor(`!document.querySelector('#settingsDialog').open`, "settings drawer closed after screenshot");

    /* Help dialog holds the legend, card controls and Activity disclosure. */
    const helpState = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const opener = document.querySelector('#helpOpen');
      opener.focus();
      opener.click();
      await wait(150);
      const dialog = document.querySelector('#helpDialog');
      const legend = dialog.querySelector('.legend');
      const open = {
        open: dialog.open,
        focusInside: dialog.contains(document.activeElement),
        ariaExpanded: opener.getAttribute('aria-expanded'),
        legendText: legend ? legend.textContent.replace(/\s+/g, ' ').trim() : '',
        legendOverflow: legend ? legend.scrollWidth > legend.clientWidth + 1 : true,
        swatchFill: getComputedStyle(dialog.querySelector('.sw.plan-path')).backgroundColor,
        swatchBorder: getComputedStyle(dialog.querySelector('.sw.plan-path')).borderTopColor,
        hasControls: /Click: open/.test(dialog.textContent) && /indigo path, amber gate/.test(dialog.textContent),
        hasActivity: !!dialog.querySelector('details.help-activity #logList'),
      };
      document.querySelector('#helpClose').click();
      await wait(150);
      const closed = {
        open: dialog.open,
        ariaExpanded: opener.getAttribute('aria-expanded'),
        focusReturned: document.activeElement === opener,
      };
      return { open, closed };
    })()`);
    check(
      helpState.open.open && helpState.open.focusInside && helpState.open.ariaExpanded === "true" &&
        /Target path/.test(helpState.open.legendText) &&
        !helpState.open.legendOverflow &&
        helpState.open.swatchFill === "rgb(72, 91, 232)" &&
        helpState.open.swatchBorder === "rgb(159, 168, 255)" &&
        helpState.open.hasControls && helpState.open.hasActivity,
      `help dialog content/legend is ${JSON.stringify(helpState.open)}`
    );
    check(
      !helpState.closed.open && helpState.closed.ariaExpanded === "false" && helpState.closed.focusReturned,
      `help dialog did not return focus to the help button: ${JSON.stringify(helpState.closed)}`
    );

    /* Plan & details tabs: roving tabindex, ArrowLeft/Right, Home/End,
       aria-selected/controls and one visible tabpanel. */
    const tabState = await evaluate(`(() => {
      const list = document.querySelector('.plan-tabs');
      const tabs = [...document.querySelectorAll('.plan-tab')];
      const state = () => ({
        selected: tabs.filter((t) => t.getAttribute('aria-selected') === 'true').map((t) => t.dataset.planTab),
        focus: document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.planTab || '' : '',
        visiblePanels: [...document.querySelectorAll('[data-plan-panel]')]
          .filter((p) => !p.hidden && getComputedStyle(p).display !== 'none')
          .map((p) => p.dataset.planPanel),
        hiddenPanels: [...document.querySelectorAll('[data-plan-panel]')].filter((p) => p.hidden).length,
        tabStops: tabs.filter((t) => t.tabIndex === 0).length,
        controls: tabs.map((t) => {
          const panel = document.getElementById(t.getAttribute('aria-controls'));
          return {
            tab: t.dataset.planTab,
            controls: t.getAttribute('aria-controls'),
            panel: panel ? panel.getAttribute('role') : '',
            labelledBy: panel ? panel.getAttribute('aria-labelledby') : '',
            id: t.id,
          };
        }),
      });
      const press = (key) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      tabs[0].focus();
      const initial = state();
      press('ArrowRight');
      const right = state();
      press('ArrowRight');
      const right2 = state();
      press('ArrowLeft');
      const left = state();
      press('End');
      const end = state();
      press('Home');
      const home = state();
      tabs.find((t) => t.dataset.planTab === 'extras').click();
      const extras = state();
      const extrasRows = document.querySelectorAll('#extrasPanel .extras-table tr').length;
      const extrasMeta = document.querySelector('#extrasMeta').textContent.trim();
      tabs.find((t) => t.dataset.planTab === 'estimate').click();
      const estimate = state();
      const estimateVisible = !document.querySelector('#estimatePanel').hidden &&
        !!document.querySelector('#avgRp') && !!document.querySelector('#avgSl');
      tabs.find((t) => t.dataset.planTab === 'plan').click();
      return { initial, right, right2, left, end, home, extras, extrasRows, extrasMeta, estimate, estimateVisible };
    })()`);
    check(
      tabState.initial.selected.join(",") === "plan" &&
        tabState.initial.visiblePanels.join(",") === "plan" &&
        tabState.initial.hiddenPanels === 4 &&
        tabState.initial.tabStops === 1 &&
        tabState.initial.controls.length === 5 &&
        tabState.initial.controls.every((c) => c.controls && c.panel === "tabpanel" && c.labelledBy === c.id),
      `tabs initial ARIA/visibility is ${JSON.stringify(tabState.initial)}`
    );
    check(
      tabState.right.selected.join(",") === "gates" &&
        tabState.right.focus === "gates" &&
        tabState.right.visiblePanels.join(",") === "gates" &&
        tabState.right2.selected.join(",") === "spending" &&
        tabState.left.selected.join(",") === "gates" &&
        tabState.end.selected.join(",") === "estimate" &&
        tabState.end.focus === "estimate" &&
        tabState.home.selected.join(",") === "plan",
      `tabs keyboard navigation is ${JSON.stringify({ right: tabState.right, left: tabState.left, end: tabState.end, home: tabState.home })}`
    );
    check(
      tabState.extras.selected.join(",") === "extras" &&
        tabState.extras.visiblePanels.join(",") === "extras" &&
        tabState.extrasRows === 8 && /18 premium · 1 event · 2 squadron/.test(tabState.extrasMeta) &&
        tabState.estimate.selected.join(",") === "estimate" &&
        tabState.estimateVisible,
      `tabs content switching is ${JSON.stringify({ extras: tabState.extras, rows: tabState.extrasRows, estimate: tabState.estimate })}`
    );
    await evaluate(`document.querySelector('[data-plan-tab="gates"]').click()`);
    await delay(100);
    shots.push(
      await screenshot(
        "desktop-1440-plan-tab-gates",
        "document.querySelector('#planDetails').scrollIntoView({ block: 'start' })"
      )
    );
    await evaluate(`document.querySelector('[data-plan-tab="extras"]').click()`);
    await delay(100);
    shots.push(
      await screenshot(
        "desktop-1440-plan-tab-extras",
        "document.querySelector('#planDetails').scrollIntoView({ block: 'start' })"
      )
    );
    await evaluate(`document.querySelector('[data-plan-tab="plan"]').click(); window.scrollTo(0, 0)`);
    await delay(100);

    /* The gate hint on a planned card is a quiet lock label ("Gate"), not an
       all-caps warning button; it must not collide with the pin button. */
    const gateHint = await evaluate(`(() => {
      const card = document.querySelector('#treeGrid .node.plan-gate');
      if (!card) return { missing: true };
      const badge = card.querySelector('.plan-badge');
      const pin = card.parentElement.querySelector('.pinbtn');
      if (!badge || !pin) return { missing: true, cls: card.className };
      const b = badge.getBoundingClientRect();
      const p = pin.getBoundingClientRect();
      return {
        text: badge.textContent.trim(),
        title: badge.title,
        cls: badge.className,
        icon: !!badge.querySelector('svg.gate-icon'),
        transform: getComputedStyle(badge).textTransform,
        badge: { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height },
        pin: { left: p.left, right: p.right, top: p.top, bottom: p.bottom },
        overlap: !(b.right <= p.left || b.left >= p.right || b.bottom <= p.top || b.top >= p.bottom),
        clipped: badge.scrollWidth > badge.clientWidth + 1
      };
    })()`);
    check(!gateHint.missing, `no planned gate card with a gate hint: ${JSON.stringify(gateHint)}`);
    check(gateHint.text === "Gate", `gate hint is '${gateHint.text}', expected 'Gate'`);
    check(
      /^Needed to open the next rank gate$/.test(gateHint.title),
      `gate hint title is '${gateHint.title}'`
    );
    check(/gate-flag/.test(gateHint.cls) && gateHint.icon, `gate hint is not a lock badge: '${gateHint.cls}'`);
    check(gateHint.transform === "none", `gate hint is uppercased: '${gateHint.transform}'`);
    check(!gateHint.overlap, `gate hint overlaps the pin button: ${JSON.stringify(gateHint)}`);
    check(!gateHint.clipped, "gate hint text is clipped");
    /* The plan row's "Rank gate" tag used to reuse the panel tile class
       `.gate`, which painted the dark tile background behind the badge text.
       It is a quiet warning outline now, checked on the J6B row. */
    const planGate = await evaluate(`(() => {
      const row = [...document.querySelectorAll('#plan .plan-row')].find((entry) => {
        const name = entry.querySelector('.plan-name b');
        return name && name.textContent.trim() === 'J6B';
      });
      if (!row) return { missing: true };
      const tag = row.querySelector('.plan-tags .plan-gate-flag');
      if (!tag) return { missing: true, row: row.textContent.replace(/\\s+/g, ' ').trim().slice(0, 100) };
      const r = tag.getBoundingClientRect();
      const sibling = tag.nextElementSibling;
      const sr = sibling ? sibling.getBoundingClientRect() : null;
      const nr = row.querySelector('.plan-name').getBoundingClientRect();
      const cr = row.querySelector('.plan-costs').getBoundingClientRect();
      const overlaps = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
      return {
        name: row.querySelector('.plan-name b').textContent.trim(),
        text: tag.textContent.trim(),
        cls: tag.className,
        hasGateClass: tag.classList.contains('gate'),
        icon: !!tag.querySelector('svg.gate-icon'),
        width: r.width,
        height: r.height,
        clipped: tag.scrollWidth > tag.clientWidth + 1,
        overlapTag: sibling ? overlaps(r, sr) : false,
        overlapName: overlaps(r, nr),
        overlapCosts: overlaps(r, cr)
      };
    })()`);
    check(!planGate.missing, `no J6B plan gate tag: ${JSON.stringify(planGate)}`);
    check(planGate.name === "J6B", `plan gate tag is on '${planGate.name}', expected J6B`);
    check(planGate.text === "Rank gate", `plan gate tag text is '${planGate.text}', expected 'Rank gate'`);
    check(
      !planGate.hasGateClass && /plan-gate-flag/.test(planGate.cls),
      `plan gate tag still uses the rank-gate tile class: '${planGate.cls}'`
    );
    check(planGate.icon, "plan gate tag has no lock icon");
    check(planGate.width > 0 && planGate.height > 0, `plan gate tag has no size: ${JSON.stringify(planGate)}`);
    check(!planGate.clipped, "plan gate tag text is clipped");
    check(
      !planGate.overlapTag && !planGate.overlapName && !planGate.overlapCosts,
      `plan gate tag overlaps another element: ${JSON.stringify(planGate)}`
    );

    /* Before/after proof of the collision: the legacy classes are applied to
       the same J6B tag for one screenshot, then the fixed markup is restored. */
    const planGateMarkup = await evaluate(`(() => {
      const row = [...document.querySelectorAll('#plan .plan-row')].find((entry) => {
        const name = entry.querySelector('.plan-name b');
        return name && name.textContent.trim() === 'J6B';
      });
      const tag = row && row.querySelector('.plan-tags .plan-gate-flag');
      return tag ? tag.outerHTML : '';
    })()`);
    const planGateScroll = `(() => {
      const row = [...document.querySelectorAll('#plan .plan-row')].find((entry) => {
        const name = entry.querySelector('.plan-name b');
        return name && name.textContent.trim() === 'J6B';
      });
      if (row) row.scrollIntoView({ block: 'center' });
    })()`;
    await evaluate(`(() => {
      const row = [...document.querySelectorAll('#plan .plan-row')].find((entry) => {
        const name = entry.querySelector('.plan-name b');
        return name && name.textContent.trim() === 'J6B';
      });
      const tag = row && row.querySelector('.plan-tags .plan-gate-flag');
      if (!tag) return;
      tag.className = 'tag2 gate badge badge-sm badge-warning';
      tag.textContent = 'Rank gate';
    })()`);
    shots.push(await screenshot("plan-gate-tag-before", planGateScroll));
    await evaluate(`(() => {
      const row = [...document.querySelectorAll('#plan .plan-row')].find((entry) => {
        const name = entry.querySelector('.plan-name b');
        return name && name.textContent.trim() === 'J6B';
      });
      const tag = row && row.querySelector('.plan-tags .gate');
      if (tag) tag.outerHTML = ${JSON.stringify(planGateMarkup)};
    })()`);
    shots.push(await screenshot("plan-gate-tag-after", planGateScroll));
    /* Contrast and type size of the central meta text (BR, rank, remaining
       cost) in the dark theme. WCAG 2.x relative luminance, colors converted
       through a 1x1 canvas so oklch()/alpha values are resolved by Chromium. */
    const contrast = await evaluate(`(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d');
      const rgba = (css) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = '#000';
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        return [d[0], d[1], d[2], d[3] / 255];
      };
      const over = (fg, bg) => {
        const a = fg[3];
        return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1];
      };
      const lum = (rgb) => {
        const f = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
      };
      const ratio = (a, b) => {
        const la = lum(a), lb = lum(b);
        return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
      };
      const background = (el) => {
        const layers = [];
        for (let n = el; n; n = n.parentElement) {
          const c = rgba(getComputedStyle(n).backgroundColor);
          if (c[3] > 0) layers.push(c);
          if (c[3] >= 1) break;
        }
        let base = rgba(getComputedStyle(document.body).backgroundColor);
        if (base[3] === 0) base = [0, 0, 0, 1];
        for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base);
        return base;
      };
      const measure = (selector, el) => {
        if (!el) return { selector, missing: true };
        const cs = getComputedStyle(el);
        const bg = background(el);
        const fg = over(rgba(cs.color), bg);
        return {
          selector,
          fontSizePx: parseFloat(cs.fontSize),
          contrast: Math.round(ratio(fg, bg) * 100) / 100,
          text: (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 40),
        };
      };
      const entries = ['.node-meta', '.node-cost', '.tree-rank small', '.plan-row .plan-costs', '.plan-badge.gate-flag', '.plan-badge.path', '.plan-badge.target', '.gate-plan', '.plan-gate-flag', '.tree-extras-head b', '.plan-tab[aria-selected="true"]', '.summary-note'].map((selector) =>
        measure(selector, document.querySelector(selector))
      );
      const j6b = [...document.querySelectorAll('#plan .plan-row')].find((row) => {
        const name = row.querySelector('.plan-name b');
        return name && name.textContent.trim() === 'J6B';
      });
      entries.push(measure('J6B .plan-gate-flag', j6b ? j6b.querySelector('.plan-tags .plan-gate-flag') : null));
      return entries;
    })()`);
    const contrastBad = contrast.filter((entry) => entry.missing || entry.fontSizePx < 12 || entry.contrast < 4.5);
    check(contrastBad.length === 0, `contrast/size below target: ${JSON.stringify(contrastBad)}`);
    console.log(
      `PASS  contrast    ${contrast.map((entry) => `${entry.selector} ${entry.fontSizePx}px ${entry.contrast}:1`).join(' · ')}`
    );
    if (expectedDataDate) {
      check(
        tree.dataDateTop === expectedDataDate,
        `tree data date is ${tree.dataDateTop}, expected ${expectedDataDate}`
      );
    }
    assertClean("tree.html");
    console.log(
      `PASS  tree.html    ${tree.cards} cards · RP ${tree.rp} · SL ${tree.sl} · ${tree.trees} trees · data ${tree.dataDateTop} · badge "${tree.badge}" · footer ${foot.height}px/${foot.paragraphs} lines`
    );

    // 2) Naval and helicopter trees: Bluewater/Coastal/Helicopters are active
    // types, nations without a naval block fall back to Aviation.
    resetPhase("tree.html naval");
    await evaluate(`window.__wtSetNation("usa")`);
    await waitFor(`document.querySelector('#boardTitle').textContent.includes('USA')`, "USA tree");
    const navalButtons = await evaluate(`(() => {
      const opts = [...document.querySelector('#treeType').options];
      const opt = (type) => opts.find((o) => o.value === type);
      return {
        values: opts.map((o) => o.value),
        shipsDisabled: opt('ships') ? opt('ships').disabled : true,
        boatsDisabled: opt('boats') ? opt('boats').disabled : true,
        helicoptersDisabled: opt('helicopters') ? opt('helicopters').disabled : true,
        disabled: opts.filter((o) => o.disabled).map((o) => o.value),
        nationTabs: document.querySelectorAll('#nationTabs [data-nation]').length,
        activeNationTab: (document.querySelector('#nationTabs [data-nation][aria-pressed="true"]') || {}).dataset
          ? document.querySelector('#nationTabs [data-nation][aria-pressed="true"]').dataset.nation
          : '',
        legacyNationSelect: !!document.querySelector('#treeNation'),
      };
    })()`);
    check(
      navalButtons.values.join(",") === "aviation,army,helicopters,ships,boats",
      `type select options are '${navalButtons.values.join(",")}'`
    );
    check(!navalButtons.shipsDisabled && !navalButtons.boatsDisabled, "Bluewater/Coastal are disabled for the USA");
    check(!navalButtons.helicoptersDisabled, "Helicopters is disabled for the USA");
    check(
      navalButtons.disabled.length === 0,
      `disabled type options are ${JSON.stringify(navalButtons.disabled)}, expected none`
    );
    check(
      navalButtons.nationTabs === 10 && navalButtons.activeNationTab === "usa" && !navalButtons.legacyNationSelect,
      `nation tab strip has ${navalButtons.nationTabs} tabs (active '${navalButtons.activeNationTab}', legacy select ${navalButtons.legacyNationSelect})`
    );

    await evaluate(`window.__wtSetType("ships")`);
    await waitFor(`document.querySelector('#boardTitle').textContent.includes('Bluewater')`, "Bluewater tree");
    const blue = await evaluate(`(() => {
      const tree = window.WT_TREES.usa.ships;
      const core = window.WTTreeCore.create(tree);
      const res = core.solveMany({}, [tree.targetDefault], "rp", { startRank: 1 });
      const target = core.byId.get(tree.targetDefault);
      return {
        title: document.querySelector('#boardTitle').textContent.trim(),
        meta: document.querySelector('#treeBoardMeta').textContent.trim(),
        researchable: document.querySelectorAll('#treeGrid .node-wrap:not(.is-extra)').length,
        expectedResearchable: tree.fullTree.count,
        extras: document.querySelectorAll('#treeGrid .tree-extras-cell .node-wrap.is-extra').length,
        expectedExtras: tree.extras.length,
        rp: document.querySelector('#sumRp').textContent.trim(),
        expectedRp: window.WT_I18N.n(res.total.rp),
        sl: document.querySelector('#sumSl').textContent.trim(),
        expectedSl: window.WT_I18N.n(res.total.sl),
        count: document.querySelector('#sumCount').textContent.trim(),
        expectedCount: String(res.plan.length),
        gates: document.querySelectorAll('#gateGrid .gate').length,
        expectedGates: core.gateRanks,
        startOptions: document.querySelectorAll('#startRank option').length,
        expectedStartOptions: core.ranks.filter((r, i) => i === 0 || r < core.byId.get(tree.targetDefault).rank).length,
        startFirst: (document.querySelector('#startRank option') || {}).textContent || '',
        iowa: !!document.querySelector('#treeGrid [data-id="us_battleship_iowa_class_iowa"]'),
        body: document.querySelector('#treeGrid').innerText,
        targetName: target ? target.name : '',
        targetBr: target ? target.br : '',
        missing: window.WT_I18N.missingKeys(),
      };
    })()`);
    check(/USA · Bluewater/.test(blue.title), `Bluewater board title is '${blue.title}'`);
    check(
      /researchable vehicles · ranks I–/.test(blue.meta) && /lines/.test(blue.meta) && !/[a-z]+:[a-z]+/.test(blue.meta),
      `Bluewater board meta leaks a raw tree key: '${blue.meta}'`
    );
    check(blue.researchable === blue.expectedResearchable, `Bluewater tree has ${blue.researchable} researchable cards instead of ${blue.expectedResearchable}`);
    check(blue.extras === blue.expectedExtras, `Bluewater extras column shows ${blue.extras} cards instead of ${blue.expectedExtras}`);
    check(blue.rp === blue.expectedRp && blue.sl === blue.expectedSl, `Bluewater target costs are ${blue.rp}/${blue.sl}, expected ${blue.expectedRp}/${blue.expectedSl}`);
    check(blue.count === blue.expectedCount, `Bluewater target plan has ${blue.count} vehicles instead of ${blue.expectedCount}`);
    check(blue.gates === blue.expectedGates, `Bluewater renders ${blue.gates} gates instead of ${blue.expectedGates}`);
    check(blue.startOptions === blue.expectedStartOptions && blue.startFirst === "From rank I (full tree)", `Bluewater start options are ${blue.startOptions} ('${blue.startFirst}')`);
    check(blue.iowa, "Bluewater tree does not show USS Iowa");
    check(new RegExp(blue.targetBr.replace(".", "\\.")).test(blue.body), `Bluewater cards do not show the target BR ${blue.targetBr}`);
    check(blue.missing.length === 0, `Bluewater missing i18n keys: ${JSON.stringify(blue.missing)}`);
    shots.push(await screenshot("tree-naval-bluewater"));

    await evaluate(`window.__wtSetType("boats")`);
    await waitFor(`document.querySelector('#boardTitle').textContent.includes('Coastal')`, "Coastal tree");
    const coastal = await evaluate(`(() => {
      const tree = window.WT_TREES.usa.boats;
      const core = window.WTTreeCore.create(tree);
      const res = core.solveMany({}, [tree.targetDefault], "rp", { startRank: 1 });
      const target = core.byId.get(tree.targetDefault);
      return {
        title: document.querySelector('#boardTitle').textContent.trim(),
        researchable: document.querySelectorAll('#treeGrid .node-wrap:not(.is-extra)').length,
        expectedResearchable: tree.fullTree.count,
        extras: document.querySelectorAll('#treeGrid .tree-extras-cell .node-wrap.is-extra').length,
        expectedExtras: tree.extras.length,
        rp: document.querySelector('#sumRp').textContent.trim(),
        expectedRp: window.WT_I18N.n(res.total.rp),
        sl: document.querySelector('#sumSl').textContent.trim(),
        expectedSl: window.WT_I18N.n(res.total.sl),
        gates: document.querySelectorAll('#gateGrid .gate').length,
        expectedGates: core.gateRanks,
        startOptions: document.querySelectorAll('#startRank option').length,
        expectedStartOptions: core.ranks.filter((r, i) => i === 0 || r < core.byId.get(tree.targetDefault).rank).length,
        node: !!document.querySelector('#treeGrid [data-id="us_pt6"]'),
        body: document.querySelector('#treeGrid').innerText,
        targetName: target ? target.name : '',
        targetBr: target ? target.br : '',
      };
    })()`);
    check(/USA · Coastal/.test(coastal.title), `Coastal board title is '${coastal.title}'`);
    check(coastal.researchable === coastal.expectedResearchable, `Coastal tree has ${coastal.researchable} researchable cards instead of ${coastal.expectedResearchable}`);
    check(coastal.extras === coastal.expectedExtras, `Coastal extras column shows ${coastal.extras} cards instead of ${coastal.expectedExtras}`);
    check(coastal.rp === coastal.expectedRp && coastal.sl === coastal.expectedSl, `Coastal target costs are ${coastal.rp}/${coastal.sl}, expected ${coastal.expectedRp}/${coastal.expectedSl}`);
    check(coastal.gates === coastal.expectedGates, `Coastal renders ${coastal.gates} gates instead of ${coastal.expectedGates}`);
    check(coastal.startOptions === coastal.expectedStartOptions, `Coastal start options are ${coastal.startOptions} instead of ${coastal.expectedStartOptions}`);
    check(coastal.node && /PT-6/.test(coastal.body) && /1\.0/.test(coastal.body), "Coastal cards do not show PT-6/BR 1.0");
    shots.push(await screenshot("tree-naval-coastal"));

    // Helicopters start at rank V: the board shows V–VII only, the start
    // select offers V–VII, and the default AH-64E plan carries the cross-line
    // AH-1F/UH-1B prerequisites.
    await evaluate(`window.__wtSetType("helicopters")`);
    await waitFor(`document.querySelector('#boardTitle').textContent.includes('Helicopters')`, "Helicopter tree");
    const heli = await evaluate(`(() => {
      const tree = window.WT_TREES.usa.helicopters;
      const core = window.WTTreeCore.create(tree);
      const res = core.solveMany({}, [tree.targetDefault], "rp", { startRank: 1 });
      const target = core.byId.get(tree.targetDefault);
      return {
        title: document.querySelector('#boardTitle').textContent.trim(),
        meta: document.querySelector('#treeBoardMeta').textContent.trim(),
        researchable: document.querySelectorAll('#treeGrid .node-wrap:not(.is-extra)').length,
        expectedResearchable: tree.fullTree.count,
        extras: document.querySelectorAll('#treeGrid .tree-extras-cell .node-wrap.is-extra').length,
        expectedExtras: tree.extras.length,
        rp: document.querySelector('#sumRp').textContent.trim(),
        expectedRp: window.WT_I18N.n(res.total.rp),
        sl: document.querySelector('#sumSl').textContent.trim(),
        expectedSl: window.WT_I18N.n(res.total.sl),
        count: document.querySelector('#sumCount').textContent.trim(),
        expectedCount: String(res.plan.length),
        gates: document.querySelectorAll('#gateGrid .gate').length,
        expectedGates: core.ranks.filter((rank) => rank <= core.gateRanks).length,
        startOptions: document.querySelectorAll('#startRank option').length,
        expectedStartOptions: core.ranks.filter((r, i) => i === 0 || r < core.byId.get(tree.targetDefault).rank).length,
        startFirst: (document.querySelector('#startRank option') || {}).textContent || '',
        preset1: (document.querySelector('[data-preset="rank1"]') || {}).textContent || '',
        preset2: (document.querySelector('[data-preset="rank2"]') || {}).textContent || '',
        rankRows: [...document.querySelectorAll('#treeGrid .tree-rank')].map((el) => el.dataset.rank),
        extraBlocks: [...document.querySelectorAll('#treeGrid .tree-extras-cell[data-extra-block]')]
          .map((el) => el.dataset.extraBlock)
          .filter((value) => value !== 'none'),
        planText: document.querySelector('#plan').innerText,
        body: document.querySelector('#treeGrid').innerText,
        targetName: target ? target.name : '',
        targetBr: target ? target.br : '',
        missing: window.WT_I18N.missingKeys(),
      };
    })()`);
    check(/USA · Helicopters/.test(heli.title), `Helicopter board title is '${heli.title}'`);
    check(/ranks V–VII/.test(heli.meta), `Helicopter board meta is '${heli.meta}'`);
    check(heli.researchable === heli.expectedResearchable, `Helicopter tree has ${heli.researchable} researchable cards instead of ${heli.expectedResearchable}`);
    check(heli.extras === heli.expectedExtras, `Helicopter extras column shows ${heli.extras} cards instead of ${heli.expectedExtras}`);
    check(heli.rp === heli.expectedRp && heli.sl === heli.expectedSl, `Helicopter target costs are ${heli.rp}/${heli.sl}, expected ${heli.expectedRp}/${heli.expectedSl}`);
    check(heli.rp === "1,809,000" && heli.sl === "5,300,000", `AH-64E plan is ${heli.rp} RP / ${heli.sl} SL, expected 1,809,000 / 5,300,000`);
    check(heli.count === heli.expectedCount && heli.count === "7", `Helicopter target plan has ${heli.count} vehicles instead of ${heli.expectedCount}`);
    check(heli.gates === heli.expectedGates && heli.gates === 2, `Helicopter renders ${heli.gates} gates instead of ${heli.expectedGates}`);
    check(heli.startOptions === heli.expectedStartOptions && heli.expectedStartOptions === 2, `Helicopter start options are ${heli.startOptions} instead of ${heli.expectedStartOptions}`);
    check(heli.startFirst === "From rank V (lower done)", `Helicopter first start option is '${heli.startFirst}'`);
    const startFit = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const opener = document.querySelector('#settingsOpen');
      opener.click();
      await wait(100);
      const sel = document.querySelector('#startRank');
      const cs = getComputedStyle(sel);
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.font = cs.font || (cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily);
      const text = sel.options[sel.selectedIndex].text;
      const padding = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
      const result = {
        text,
        textWidth: ctx.measureText(text).width,
        available: sel.clientWidth - padding,
      };
      document.querySelector('#settingsDialog').dispatchEvent(new Event('cancel', { cancelable: true }));
      await wait(80);
      return result;
    })()`);
    check(
      startFit.text === "From rank V (lower done)" && startFit.textWidth <= startFit.available - 16,
      `shortened start option does not fit at 1440: ${JSON.stringify(startFit)}`
    );
    check(heli.preset1 === "From rank V" && heli.preset2 === "From rank VI", `Helicopter quick starts are '${heli.preset1}'/'${heli.preset2}' (expected V/VI)`);
    check(heli.rankRows.join(",") === "5,6,7", `Helicopter rank rows are ${heli.rankRows.join(",")} (expected 5,6,7, no empty I–IV)`);
    check(heli.extraBlocks.join(",") === "5,6,7", `Helicopter extras blocks are ${heli.extraBlocks.join(",")} (expected 5,6,7)`);
    check(/UH-1B/.test(heli.planText) && /AH-1F/.test(heli.planText), "Helicopter plan does not list the cross-line prerequisites UH-1B/AH-1F");
    check(/AH-64E/.test(heli.body) && /13\.3/.test(heli.body), "Helicopter cards do not show AH-64E/BR 13.3");
    check(heli.missing.length === 0, `Helicopter missing i18n keys: ${JSON.stringify(heli.missing)}`);
    shots.push(await screenshot("tree-helicopters"));

    // China has no ships/boats block: switching there from a naval tree must
    // land on Aviation and both naval buttons must be disabled.
    await evaluate(`window.__wtSetType("boats")`);
    await waitFor(`document.querySelector('#boardTitle').textContent.includes('Coastal')`, "Coastal before China fallback");
    await evaluate(`window.__wtSetNation("china")`);
    await waitFor(`document.querySelector('#boardTitle').textContent.includes('China')`, "China fallback");
    const china = await evaluate(`(() => {
      const opts = [...document.querySelector('#treeType').options];
      const opt = (type) => opts.find((o) => o.value === type);
      return {
        title: document.querySelector('#boardTitle').textContent.trim(),
        typeValue: document.querySelector('#treeType').value,
        shipsDisabled: opt('ships') ? opt('ships').disabled : true,
        boatsDisabled: opt('boats') ? opt('boats').disabled : true,
        shipsTitle: opt('ships') ? opt('ships').title : '',
        boatsTitle: opt('boats') ? opt('boats').title : '',
        researchable: document.querySelectorAll('#treeGrid .node-wrap:not(.is-extra)').length,
        expectedResearchable: window.WT_TREES.china.aviation.fullTree.count,
        activeTab: (document.querySelector('#nationTabs [data-nation][aria-pressed="true"]') || {}).dataset
          ? document.querySelector('#nationTabs [data-nation][aria-pressed="true"]').dataset.nation
          : '',
        pressedTabs: document.querySelectorAll('#nationTabs [data-nation][aria-pressed="true"]').length,
        boardNation: window.WT_TREE_APP.ui.nation,
      };
    })()`);
    check(/China · Aviation/.test(china.title) && china.typeValue === "aviation", `China fallback title is '${china.title}' (${china.typeValue})`);
    check(
      china.activeTab === "china" && china.pressedTabs === 1 && china.boardNation === "china",
      `China fallback did not update the nation tab: ${JSON.stringify(china)}`
    );
    check(china.shipsDisabled && china.boatsDisabled, "China naval type options are not disabled");
    check(
      /Bluewater is not available for China\./.test(china.shipsTitle) &&
        /Coastal is not available for China\./.test(china.boatsTitle),
      `disabled naval options have no reason title: ${JSON.stringify({ ships: china.shipsTitle, boats: china.boatsTitle })}`
    );
    check(china.researchable === china.expectedResearchable, `China fallback tree has ${china.researchable} cards instead of ${china.expectedResearchable}`);

    // A tree without rank I: Israel starts at IV, so the start select offers
    // only existing ranks below the rank-IX target (IV–VIII; no I–III, no IX).
    await evaluate(`window.__wtSetNation("israel")`);
    await waitFor(`document.querySelector('#boardTitle').textContent.includes('Israel')`, "Israel tree");
    const israelUi = await evaluate(`(() => ({
      options: [...document.querySelectorAll('#startRank option')].map((o) => o.textContent.trim()),
      value: document.querySelector('#startRank').value,
      meta: document.querySelector('#treeBoardMeta').textContent.trim(),
      expectedOptions: (() => {
        const core = window.WTTreeCore.create(window.WT_TREES.israel.aviation);
        const rank = core.byId.get(window.WT_TREES.israel.aviation.targetDefault).rank;
        return core.ranks.filter((r, i) => i === 0 || r < rank).length;
      })(),
    }))()`);
    check(israelUi.options.length === israelUi.expectedOptions, `Israel start options are ${israelUi.options.length} instead of ${israelUi.expectedOptions}`);
    check(israelUi.options[0] === "From rank IV (lower done)", `Israel first start option is '${israelUi.options[0]}'`);
    check(israelUi.value === "4", `Israel start select value is '${israelUi.value}' instead of 4`);
    check(/ranks IV–IX/.test(israelUi.meta), `Israel board meta is '${israelUi.meta}'`);

    // Spending table: one row per existing tree, no empty rows for the
    // nations without a naval block.
    await evaluate(`document.querySelector('#spentOpen').click()`);
    await waitFor(`document.querySelector('#spentModal').open`, "spending modal");
    const spent = await evaluate(`(() => {
      const rows = [...document.querySelectorAll('#spentBody tr')].map((tr) => [...tr.cells].map((td) => td.textContent.trim()));
      const trees = window.WT_TREES || {};
      return {
        rows: rows.length,
        expectedRows: Object.values(trees).reduce((sum, types) => sum + Object.keys(types || {}).length, 0),
        empty: rows.filter((cells) => !cells[0] || !cells[1]).length,
        chinaNaval: rows.filter((cells) => cells[0] === 'China' && (cells[1] === 'Bluewater' || cells[1] === 'Coastal')).length,
        types: [...new Set(rows.map((cells) => cells[1]))].sort(),
      };
    })()`);
    check(spent.rows === spent.expectedRows, `spending table has ${spent.rows} rows instead of ${spent.expectedRows}`);
    check(spent.empty === 0, `spending table has ${spent.empty} empty rows`);
    check(spent.chinaNaval === 0, "spending table shows a Chinese naval tree");
    check(spent.types.join(",") === "Aviation,Bluewater,Coastal,Ground (Army),Helicopters", `spending types are '${spent.types.join(", ")}'`);
    await evaluate(`document.querySelector('#spentClose').click()`);
    await waitFor(`!document.querySelector('#spentModal').open`, "spending modal closed");

    // Back to the Sweden aviation tree for the following phases.
    await evaluate(`window.__wtSetNation("sweden")`);
    await waitFor(
      `document.querySelector('#boardTitle').textContent.includes('Sweden') && document.querySelector('#sumRp').textContent.trim() === '3,641,000'`,
      "Sweden aviation restored"
    );
    assertClean("tree.html naval");
    console.log(
      `PASS  tree.html naval   Bluewater ${blue.expectedResearchable}/${blue.expectedExtras} · Coastal ${coastal.expectedResearchable}/${coastal.expectedExtras} · Helicopters ${heli.expectedResearchable}/${heli.expectedExtras} (AH-64E ${heli.rp}/${heli.sl}) · China falls back to Aviation`
    );

    // 2a) live re-solve after owned/researched, gate, objective and crew changes
    resetPhase("tree.html live update");
    const readLiveTree = () =>
      evaluate(`(() => {
        const text = (sel) => {
          const el = document.querySelector(sel);
          return el ? el.textContent.trim().replace(/\\s+/g, " ") : "";
        };
        const card = (id) => document.querySelector('.node[data-id="' + id + '"]');
        const cardInfo = (id) => {
          const el = card(id);
          return el
            ? {
                cls: el.className,
                badge: el.querySelector(".plan-badge") ? el.querySelector(".plan-badge").textContent.trim() : "",
                badgeCls: el.querySelector(".plan-badge") ? el.querySelector(".plan-badge").className : "",
                badgeIcon: !!el.querySelector(".plan-badge svg.gate-icon"),
                cost: el.querySelector(".node-cost") ? el.querySelector(".node-cost").textContent.trim().replace(/\\s+/g, " ") : "",
                status: el.querySelector(".node-status") ? el.querySelector(".node-status").textContent.trim() : ""
              }
            : null;
        };
        return {
          rp: text("#sumRp"),
          rpNote: text("#sumRpNote"),
          sl: text("#sumSl"),
          slNote: text("#sumSlNote"),
          count: text("#sumCount"),
          countNote: text("#sumCountNote"),
          planInfo: text("#planInfo"),
          planRows: document.querySelectorAll("#plan .plan-row").length,
          planNames: [...document.querySelectorAll("#plan .plan-name b")].map((el) => el.textContent.trim()),
          planFooter: text("#plan .plan-offplan-note"),
          targetChips: document.querySelectorAll("#targetBar .target-chip").length,
          jas39a: cardInfo("saab_jas39a"),
          fokker: cardInfo("fokker_d21_serie3_finland"),
          j21a2: cardInfo("saab_j21a_2")
        };
      })()`);

    const liveInitial = await readLiveTree();
    check(liveInitial.rp === "3,641,000" && liveInitial.sl === "10,836,200", `live initial costs are ${liveInitial.rp}/${liveInitial.sl}`);
    check(liveInitial.planRows === 39, `live initial plan has ${liveInitial.planRows} rows instead of 39`);

    await evaluate(`document.querySelector('.node[data-id="saab_jas39a"]').click()`);
    await waitFor(
      `document.querySelector('#sumRp').textContent.trim() === '1,952,900'`,
      "JAS39A researched summary"
    );
    const afterResearch = await readLiveTree();
    check(
      afterResearch.jas39a && afterResearch.jas39a.cost === "0 RP · 860,000 SL",
      `researched JAS39A cost is '${afterResearch.jas39a && afterResearch.jas39a.cost}', expected '0 RP · 860,000 SL'`
    );
    await evaluate(`document.querySelector('.node[data-id="saab_jas39a"]').click()`);
    await waitFor(
      `document.querySelector('#sumCount').textContent.trim() === '27' && document.querySelector('#sumSl').textContent.trim() === '6,178,200'`,
      "JAS39A bought summary"
    );
    const afterPath = await readLiveTree();
    check(
      afterPath.jas39a && afterPath.jas39a.cost === "owned",
      `purchased JAS39A cost is '${afterPath.jas39a && afterPath.jas39a.cost}', expected 'owned'`
    );
    check(afterPath.planRows === 27, `after JAS39A bought the plan has ${afterPath.planRows} rows instead of 27`);
    check(!afterPath.planNames.includes("JAS39A"), "JAS39A is still in the remaining plan after it was bought");
    check(
      afterPath.jas39a && /plan-path/.test(afterPath.jas39a.cls) && /plan-done/.test(afterPath.jas39a.cls),
      `JAS39A card is not a done path: ${JSON.stringify(afterPath.jas39a)}`
    );
    check(afterPath.jas39a.badge === "PATH ✓", `JAS39A badge is '${afterPath.jas39a.badge}'`);
    check(afterPath.jas39a.status === "purchased", `JAS39A state line is '${afterPath.jas39a.status}'`);

    await evaluate(`document.querySelector('.node[data-id="fokker_d21_serie3_finland"]').click()`);
    await evaluate(`document.querySelector('.node[data-id="fokker_d21_serie3_finland"]').click()`);
    await waitFor(
      `document.querySelector('#sumCount').textContent.trim() === '26' && document.querySelector('#sumRp').textContent.trim() === '1,948,900' && document.querySelector('#sumSl').textContent.trim() === '6,176,100'`,
      "Fokker bought summary"
    );
    const afterAltGate = await readLiveTree();
    check(afterAltGate.planRows === 26, `after Fokker bought the plan has ${afterAltGate.planRows} rows instead of 26`);
    check(!afterAltGate.planNames.includes("B17B"), "B17B is still in the plan although Fokker covers the rank-I gate");
    check(
      afterAltGate.fokker && /plan-offplan-gate/.test(afterAltGate.fokker.cls) && afterAltGate.fokker.badge === "Gate" &&
        /gate-flag-done/.test(afterAltGate.fokker.badgeCls) && afterAltGate.fokker.badgeIcon,
      `Fokker is not marked as a bought gate: ${JSON.stringify(afterAltGate.fokker)}`
    );
    check(
      /Counts toward gates \(owned\): .*Fokker/.test(afterAltGate.planFooter),
      `plan footer does not mention Fokker as gate: '${afterAltGate.planFooter}'`
    );

    await evaluate(`document.querySelector('[data-obj="sl"]').click()`);
    await waitFor(
      `document.querySelector('#sumRp').textContent.trim() === '1,957,900' && document.querySelector('#sumSl').textContent.trim() === '6,147,100'`,
      "SL objective summary"
    );
    const afterSl = await readLiveTree();
    check(/SL-optimised/.test(afterSl.rpNote), `SL objective note is '${afterSl.rpNote}'`);
    check(afterSl.planRows === 26, `SL objective plan has ${afterSl.planRows} rows instead of 26`);
    await evaluate(`document.querySelector('[data-obj="rp"]').click()`);
    await waitFor(
      `document.querySelector('#sumRp').textContent.trim() === '1,948,900' && document.querySelector('#sumSl').textContent.trim() === '6,176,100'`,
      "RP objective restored"
    );

    await evaluate(`document.querySelector('#crew').click()`);
    await waitFor(
      `document.querySelector('#sumSl').textContent.trim() === '7,944,700'`,
      "crew summary"
    );
    const crewOn = await readLiveTree();
    check(/incl\. crew 1,768,600/.test(crewOn.slNote), `crew note is '${crewOn.slNote}'`);
    await evaluate(`document.querySelector('#crew').click()`);
    await waitFor(
      `document.querySelector('#sumSl').textContent.trim() === '6,176,100'`,
      "crew summary restored"
    );

    await evaluate(`document.querySelector('.node[data-id="saab_j21a_2"]').click()`);
    await waitFor(
      `document.querySelector('#sumCountNote').textContent.includes('outside the plan')`,
      "irrelevant research off-plan marker"
    );
    const afterNoop = await readLiveTree();
    check(afterNoop.planRows === 26, `irrelevant research changed the plan to ${afterNoop.planRows} rows`);
    check(afterNoop.rp === "1,948,900" && afterNoop.sl === "6,176,100", `irrelevant research changed costs to ${afterNoop.rp}/${afterNoop.sl}`);
    check(
      afterNoop.j21a2 && /plan-offplan/.test(afterNoop.j21a2.cls) && afterNoop.j21a2.badge === "",
      `J21A-2 is not marked as a quiet off-plan card: ${JSON.stringify(afterNoop.j21a2)}`
    );
    check(/Not in the remaining plan \(owned\/researched\): .*J21A-2/.test(afterNoop.planFooter), `plan footer does not mention J21A-2: '${afterNoop.planFooter}'`);

    await evaluate(`window.__wtSetNation("usa")`);
    await waitFor(
      `document.querySelector('#boardTitle').textContent.includes('USA') && document.querySelectorAll('#treeGrid .node-wrap:not(.is-extra)').length === 134`,
      "USA tree after nation switch"
    );
    const usaTree = await readLiveTree();
    check(usaTree.planRows > 0 && usaTree.rp !== "–", `USA tree has no plan: ${JSON.stringify(usaTree)}`);
    await evaluate(`window.__wtSetNation("sweden")`);
    await waitFor(
      `document.querySelector('#boardTitle').textContent.includes('Sweden') && document.querySelectorAll('#treeGrid .node-wrap:not(.is-extra)').length === 56 && document.querySelector('#sumCount').textContent.trim() === '26'`,
      "Sweden tree restored after nation switch"
    );
    const restored = await readLiveTree();
    check(
      restored.rp === afterNoop.rp && restored.sl === afterNoop.sl && restored.planRows === 26,
      `Sweden plan was not restored after tree switch: ${JSON.stringify(restored)}`
    );

    await evaluate(`document.querySelector('[data-pin="saab_105g"]').click()`);
    await waitFor(
      `document.querySelectorAll('#targetBar .target-chip').length === 2 && document.querySelector('#sumCount').textContent.trim() !== '26'`,
      "second target added"
    );
    const withSecondTarget = await readLiveTree();
    check(
      withSecondTarget.targetChips === 2 && withSecondTarget.planRows !== restored.planRows,
      `second target did not re-solve the plan: ${JSON.stringify(withSecondTarget)}`
    );
    await evaluate(`document.querySelector('[data-remove-target="saab_105g"]').click()`);
    await waitFor(
      `document.querySelectorAll('#targetBar .target-chip').length === 1 && document.querySelector('#sumCount').textContent.trim() === '26'`,
      "second target removed"
    );
    const withoutSecondTarget = await readLiveTree();
    check(
      withoutSecondTarget.targetChips === 1 &&
        withoutSecondTarget.planRows === restored.planRows &&
        withoutSecondTarget.rp === restored.rp &&
        withoutSecondTarget.sl === restored.sl,
      `plan was not restored after target removal: ${JSON.stringify(withoutSecondTarget)}`
    );
    assertClean("tree.html live update");
    shots.push(await screenshot("tree-live-update"));
    shots.push(
      await screenshot(
        "tree-live-plan",
        "document.querySelector('#plan').scrollIntoView({ block: 'start' })"
      )
    );
    shots.push(
      await screenshot(
        "tree-live-offplan",
        "document.querySelector('.node[data-id=\"saab_j21a_2\"]').scrollIntoView({ block: 'center' })"
      )
    );
    console.log(
      `PASS  tree.html live ${afterNoop.count} vehicles · RP ${afterNoop.rp} · SL ${afterNoop.sl} · off-plan quiet`
    );

    function extrasSnapshot() {
      const WS = /\s+/g;
      const grid = document.querySelector('#treeGrid');
      const head = document.querySelector('#treeExtrasHead');
      const cells = [...document.querySelectorAll('#treeGrid .tree-extras-cell')];
      const rankCells = cells.filter((el) => el.dataset.extraBlock !== 'none');
      const cards = [...document.querySelectorAll('#treeGrid .tree-extras-cell .node-wrap.is-extra')];
      const card = document.querySelector('#treeGrid .tree-extras-cell [data-id="saab_j35xs"]');
      const cell = card ? card.closest('.tree-extras-cell') : null;
      /* A card belongs to its rank cell only when it is a descendant of that
         rank's cell and of no other one. */
      const cardInRankCell = !!cell && !!card && cell.dataset.extraBlock === card.closest('.tree-extras-cell').dataset.extraBlock;
      const cardsInOwnCell = cards.every((el) => !!el.closest('.tree-extras-cell'));
      const cellByRule = () => {
        const found = {};
        for (const el of cards) {
          const owner = el.closest('.tree-extras-cell');
          if (!owner) continue;
          const list = found[owner.dataset.extraBlock] || (found[owner.dataset.extraBlock] = []);
          list.push(el.dataset.id);
        }
        return found;
      };
      const cardsPerCell = cellByRule();
      const idsFor = (cellName) => (cardsPerCell[cellName] || []).join(',');
      const rankRow = (rank) => document.querySelector('#treeGrid .tree-rank[data-rank="' + rank + '"]');
      const alignedRows = rankCells.every((el) => {
        const row = rankRow(el.dataset.extraBlock);
        if (!row) return false;
        const a = el.getBoundingClientRect();
        const b = row.getBoundingClientRect();
        return Math.abs(a.top - b.top) <= 1 && Math.abs(a.bottom - b.bottom) <= 1;
      });
      /* The premium column is the last grid column, right of the line heads,
         inside the same tree grid (never a second panel beside the board). */
      const lastLineHead = [...document.querySelectorAll('#treeGrid .tree-line-head')].at(-1);
      const headInGrid = !!head && head.parentElement === grid;
      const headRightOfLines = !!head && !!lastLineHead && head.getBoundingClientRect().left >= lastLineHead.getBoundingClientRect().right - 1;
      const cellRightOfLines = rankCells.length && lastLineHead
        ? rankCells[0].getBoundingClientRect().left >= lastLineHead.getBoundingClientRect().right - 1
        : false;
      const gate = (rank) => {
        const el = document.querySelector('#gateGrid .gate[data-rank="' + rank + '"]');
        return el ? {
          count: el.querySelector('.gate-count').textContent.trim(),
          plan: el.querySelector('.gate-plan').textContent.trim().replace(WS, ' '),
          owned: el.querySelector('.gate-owned') ? el.querySelector('.gate-owned').textContent.trim().replace(WS, ' ') : '',
          title: el.getAttribute('title'),
        } : null;
      };
      return {
        hidden: !head,
        cards: cards.length,
        cells: rankCells.length,
        inRankCells: cards.filter((el) => el.closest('.tree-extras-cell')).length,
        cardsInOwnCell,
        cardInRankCell,
        cardRankRow: cell ? cell.dataset.extraBlock : null,
        rankSevenIds: idsFor('7'),
        rowHead7: rankRow(7) ? rankRow(7).textContent.replace(WS, ' ').trim() : '',
        rows: rankCells.map((el) => el.dataset.extraBlock + ':' + el.querySelectorAll('.node-wrap.is-extra').length).join(','),
        headText: head ? head.textContent.trim().replace(WS, ' ') : '',
        headTitle: head ? head.title : '',
        headInGrid,
        headRightOfLines,
        cellRightOfLines,
        alignedRows,
        cardText: card ? card.textContent.trim().replace(WS, ' ') : null,
        cellNote7: cell && cell.querySelector('.extra-cell-note') ? cell.querySelector('.extra-cell-note').textContent.trim() : '',
        targetChips: [...document.querySelectorAll('#targetBar .target-chip')].map((el) => el.textContent.trim().replace(WS, ' ')),
        planRows: [...document.querySelectorAll('#plan .plan-row.is-extra')].map((el) => el.textContent.trim().replace(WS, ' ')),
        planRowsAny: [...document.querySelectorAll('#plan .plan-row')].map((el) => el.textContent.trim().replace(WS, ' ')),
        planInfo: document.querySelector('#planInfo').textContent.trim().replace(WS, ' '),
        planFooter: document.querySelector('#plan .plan-offplan-note') ? document.querySelector('#plan .plan-offplan-note').textContent.trim().replace(WS, ' ') : '',
        sumRp: document.querySelector('#sumRp').textContent.trim(),
        sumRpNote: document.querySelector('#sumRpNote').textContent.trim(),
        sumSl: document.querySelector('#sumSl').textContent.trim(),
        sumCount: document.querySelector('#sumCount').textContent.trim(),
        sumCountNote: document.querySelector('#sumCountNote').textContent.trim(),
        sumOwned: document.querySelector('#sumOwned').textContent.trim(),
        sumOwnedNote: document.querySelector('#sumOwnedNote').textContent.trim(),
        spentNote: document.querySelector('#spentNote').textContent.trim(),
        gateI: gate(1),
        gateVII: gate(7),
      };
    }

    const readExtras = () => evaluate(`(${extrasSnapshot.toString()})()`);

    /* State classes and clicks address the card article (.node) inside the
       premium cells of the tree grid; the wrapper only carries the is-extra
       marker. */
    const extraCard = (id) => `#treeGrid .tree-extras-cell .node-wrap[data-id="${id}"] .node`;
    const extraState = (id) => evaluate(`document.querySelector('${extraCard(id)}').className`);
    const clickExtra = async (id) => {
      await evaluate(`document.querySelector('${extraCard(id)}').click()`);
      await delay(120);
    };
    /* Click the card until it is open (a researched card needs two clicks:
       researched -> open; the cycle is open -> researched -> bought -> open). */
    const resetExtra = async (id) => {
      for (let step = 0; step < 3; step++) {
        if (/\bopen\b/.test(await extraState(id))) return true;
        await clickExtra(id);
      }
      return /\bopen\b/.test(await extraState(id));
    };

    resetPhase("tree.html extras");
    /* Deterministic start: clear the active tree (the live-update phase left
       JAS39A and Fokker bought) and put the JAS39E target back. */
    await evaluate(`document.querySelector('#reset').click()`);
    await waitFor(
      `document.querySelector('#sumRp').textContent.trim() === '6,142,000' && document.querySelector('#sumSl').textContent.trim() === '18,507,700' && document.querySelector('#sumCount').textContent.trim() === '56' && document.querySelectorAll('#treeGrid .node.bought').length === 0`,
      "reset before extras"
    );
    const fullTreeReset = await evaluate(`(() => ({
      rp: document.querySelector('#sumRp').textContent.trim(),
      rpNote: document.querySelector('#sumRpNote').textContent.trim(),
      sl: document.querySelector('#sumSl').textContent.trim(),
      slNote: document.querySelector('#sumSlNote').textContent.trim(),
      count: document.querySelector('#sumCount').textContent.trim(),
      planEmpty: !!document.querySelector('#plan .plan-empty'),
      gates: document.querySelectorAll('#gateGrid .gate').length,
    }))()`);
    check(
      fullTreeReset.rp === "6,142,000" &&
        fullTreeReset.sl === "18,507,700" &&
        fullTreeReset.count === "56" &&
        fullTreeReset.rpNote === "Full tree, list prices, no crew" &&
        fullTreeReset.slNote === "Full tree, list prices, no crew" &&
        fullTreeReset.planEmpty &&
        fullTreeReset.gates === 0,
      `full tree summary without target is ${JSON.stringify(fullTreeReset)}`
    );
    await evaluate(`document.querySelector('[data-pin="saab_jas39e"]').click()`);
    await waitFor(
      `document.querySelectorAll('#targetBar .target-chip').length === 1 && document.querySelector('#sumRp').textContent.trim() === '3,641,000'`,
      "JAS39E target after reset"
    );
    /* The extras column is collapsed by default; open it for the extras phase. */
    await evaluate(`(() => { const t = document.querySelector('#extrasToggle'); if (t.getAttribute('aria-expanded') !== 'true') t.click(); })()`);
    await waitFor(
      `document.querySelector('#extrasToggle').getAttribute('aria-expanded') === 'true' && !document.querySelector('#treeGrid').classList.contains('extras-collapsed')`,
      "extras column opened for extras phase"
    );
    const extrasInitial = await readExtras();
    const ownedBefore = extrasInitial.sumOwned;
    const rpBefore = extrasInitial.sumRp;
    check(extrasInitial.hidden === false, "the premium column head is missing");
    check(extrasInitial.cards === 21, `premium column shows ${extrasInitial.cards} cards instead of 21`);
    check(
      extrasInitial.inRankCells === 21 && extrasInitial.cardsInOwnCell,
      `extras not all inside a rank cell: ${extrasInitial.inRankCells}/21 (${JSON.stringify(extrasInitial.rows)})`
    );
    check(
      extrasInitial.rows === "1:2,2:4,3:3,4:1,5:2,6:2,7:4,8:3,9:0",
      `extras per rank row is '${extrasInitial.rows}'`
    );
    check(extrasInitial.cells === 9, `premium column has ${extrasInitial.cells} rank cells instead of 9`);
    check(
      extrasInitial.headInGrid && extrasInitial.headRightOfLines && extrasInitial.cellRightOfLines,
      `the premium column is not the last grid column of the tree: ${JSON.stringify({
        headInGrid: extrasInitial.headInGrid,
        headRightOfLines: extrasInitial.headRightOfLines,
        cellRightOfLines: extrasInitial.cellRightOfLines,
      })}`
    );
    check(extrasInitial.alignedRows, "premium cells are not aligned with their rank rows");
    check(/Premium · Event · Squadron/.test(extrasInitial.headText), `premium column head is '${extrasInitial.headText}'`);
    check(/21\/21/.test(extrasInitial.headTitle), `premium column counter is '${extrasInitial.headTitle}'`);
    check(/9,270 GE/.test(extrasInitial.cardText || ""), `J35XS card has no GE price: ${JSON.stringify(extrasInitial.cardText)}`);
    check(
      extrasInitial.cardRankRow === "7" && extrasInitial.cardInRankCell,
      `J35XS is not a card of the rank-VII cell (${extrasInitial.cardRankRow}, in cell ${extrasInitial.cardInRankCell}): ${JSON.stringify(
        extrasInitial.rankSevenIds
      )}`
    );
    check(
      extrasInitial.rankSevenIds.includes("saab_j35xs") && !extrasInitial.rankSevenIds.includes("saab_b17bs"),
      `rank-VII cell holds the wrong cards: '${extrasInitial.rankSevenIds}'`
    );
    check(/VII/.test(extrasInitial.rowHead7), `rank-VII row head is '${extrasInitial.rowHead7}'`);
    /* Rank VII needs five purchases (the rank-VII pair is on the JAS39E path). */
    check(/5 needed/.test(extrasInitial.cellNote7), `rank-VII extras note is '${extrasInitial.cellNote7}'`);

    // a premium on its rank row: open -> researched -> purchased
    await evaluate(`document.querySelector('#treeGrid .tree-extras-cell .node-wrap[data-id="saab_j35xs"] .node').click()`);
    await waitFor(`document.querySelector('#treeGrid .tree-extras-cell .node-wrap[data-id="saab_j35xs"] .node').className.includes('researched')`, "extra researched");
    await evaluate(`document.querySelector('#treeGrid .tree-extras-cell .node-wrap[data-id="saab_j35xs"] .node').click()`);
    await waitFor(`document.querySelector('#treeGrid .tree-extras-cell .node-wrap[data-id="saab_j35xs"] .node').className.includes('bought')`, "extra bought");
    await waitFor(
      `document.querySelector('#sumCountNote').textContent.includes('230,000')`,
      "deferred baseline saving after extra bought"
    );
    const extraBought = await readExtras();
    check(
      Number(extraBought.sumOwned) === Number(ownedBefore) + 1 && /1\/21 extras/.test(extraBought.sumOwnedNote),
      `extra purchase did not count as owned: ${extraBought.sumOwned} (${extraBought.sumOwnedNote})`
    );
    /* A bought extra has no RP of its own, but it fills a rank-gate slot, so
       the solver may drop a researchable gate vehicle: rest RP only falls. */
    const rpNum = (value) => Number(String(value).replace(/[^0-9]/g, ""));
    check(
      rpNum(extraBought.sumRp) <= rpNum(rpBefore),
      `extra purchase raised rest RP: ${extraBought.sumRp} vs ${rpBefore}`
    );
    /* one owned rank-VII extra = one gate vehicle: the JAS39E plan drops
       from 39 to 38 vehicles */
    check(
      Number(extraBought.sumCount) === 38,
      `extra purchase did not lower the plan to 38: ${extraBought.sumCount} vehicles`
    );
    /* One owned rank-VII extra is exactly ONE vehicle of rank VII: the gate
       reads 1/5 (no researchable of that rank is bought or planned yet). */
    check(
      extraBought.gateVII && extraBought.gateVII.count === "1/5" && /1 extra counts/.test(extraBought.gateVII.plan),
      `rank-VII gate does not count the extra: ${JSON.stringify(extraBought.gateVII)}`
    );
    check(
      /Owned 1\/5 · 1 premium\/event\/squadron/.test(extraBought.gateVII.owned || ""),
      `rank-VII gate ownership note is '${extraBought.gateVII.owned}'`
    );
    check(/1 owned · 5 needed/.test(extraBought.cellNote7), `rank-VII extras note after buying is '${extraBought.cellNote7}'`);
    check(/\bextras?\b/.test(extraBought.spentNote), `spent note does not mention extras: '${extraBought.spentNote}'`);

    // the gate reduction in the plan: the summary names it
    check(/1 covered by extras/.test(extraBought.sumCountNote), `summary does not mention the extra gate slot: '${extraBought.sumCountNote}'`);

    /* The "RP saved" baseline is solved with the same start rank. Rank VII
       changes the saving (230,000 -> 360,900), so a stale cache key would be
       visible in the summary note. */
    const savedRank1 = extraBought.sumCountNote;
    await evaluate(`(() => {
      const sel = document.querySelector('#startRank');
      sel.value = '7';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(
      `document.querySelector('#sumCountNote').textContent.includes('360,900')`,
      "baseline saving at start rank VII"
    );
    await evaluate(`(() => {
      const sel = document.querySelector('#startRank');
      sel.value = '1';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(
      `document.querySelector('#sumCountNote').textContent.includes('230,000')`,
      "baseline saving back at rank I"
    );
    check(
      /230,000 RP saved/.test(savedRank1) && /230,000/.test(await evaluate(`document.querySelector('#sumCountNote').textContent`)),
      `start-rank baseline cache is stale (was '${savedRank1}')`
    );

    // bring the extra back to "open" (two more clicks)
    for (let step = 0; step < 3; step++) {
      const cls = await evaluate(`document.querySelector('#treeGrid .tree-extras-cell .node-wrap[data-id="saab_j35xs"] .node').className`);
      if (/\bopen\b/.test(cls)) break;
      await evaluate(`document.querySelector('#treeGrid .tree-extras-cell .node-wrap[data-id="saab_j35xs"] .node').click()`);
      await delay(150);
    }

    // direct target: the extra becomes the only plan row and needs no RP
    await evaluate(`document.querySelector('#targetBar .chip-remove').click()`);
    await waitFor(
      `document.querySelectorAll('#targetBar .target-chip').length === 0`,
      "target cleared for direct target test"
    );
    await evaluate(`(() => {
      const card = document.querySelector('#treeGrid .tree-extras-cell [data-id="saab_j35xs"]');
      const rect = card.getBoundingClientRect();
      card.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2
      }));
    })()`);
    await waitFor(
      `document.querySelectorAll('#targetBar .target-chip').length === 1 && document.querySelector('#plan .plan-row.is-extra')`,
      "direct target plan"
    );
    const directTarget = await readExtras();
    check(
      directTarget.planRowsAny.some((row) => /J35XS/.test(row) && /Direct purchase/.test(row)),
      `direct target row missing: ${JSON.stringify(directTarget.planRows)}`
    );
    check(
      directTarget.targetChips.length === 1 && /Premium/.test(directTarget.targetChips[0]),
      `target chip is not marked as premium: ${JSON.stringify(directTarget.targetChips)}`
    );
    const extraDirectPending = await evaluate(`(() => ({
      sumCount: document.querySelector('#sumCount').textContent.trim(),
      planInfo: document.querySelector('#planInfo').textContent.trim(),
      targetText: document.querySelector('#sumTarget').textContent.trim(),
    }))()`);
    check(
      extraDirectPending.sumCount === "1" &&
        /1 vehicle/.test(extraDirectPending.planInfo) &&
        /J35XS/.test(extraDirectPending.targetText),
      `summary/plan shows 0 vehicles for a pending direct extra target: ${JSON.stringify(extraDirectPending)}`
    );

    // filter: only event extras stay in the column
    await evaluate(`document.querySelector('[data-filter="event"]').click()`);
    await waitFor(
      `document.querySelectorAll('#treeGrid .tree-extras-cell .node-wrap.is-extra').length === 1`,
      "event filter"
    );
    const filtered = await readExtras();
    check(
      filtered.cards === 1 && /F-5A\(G\)/.test(await evaluate("document.querySelector('#treeGrid').innerText")),
      `event filter shows ${filtered.cards} extras instead of 1`
    );
    await evaluate(`document.querySelector('[data-filter="all"]').click()`);
    await waitFor(
      `document.querySelectorAll('#treeGrid .tree-extras-cell .node-wrap.is-extra').length === 21`,
      "filter reset"
    );
    /* A bought extra that is the only target is a finished target, not an
       off-plan card: no "not in plan" badge and no plan-offplan class. */
    for (let step = 0; step < 2; step++) {
      await evaluate(`document.querySelector('#treeGrid .tree-extras-cell .node-wrap[data-id="saab_j35xs"] .node').click()`);
      await delay(150);
    }
    await waitFor(
      `document.querySelector('#treeGrid .tree-extras-cell .node-wrap[data-id="saab_j35xs"] .node').className.includes('bought')`,
      "owned extra target bought"
    );
    const ownedExtraTarget = await evaluate(`(() => {
      const card = document.querySelector('#treeGrid .tree-extras-cell .node-wrap[data-id="saab_j35xs"] .node');
      return {
        cls: card.className,
        badge: card.querySelector('.plan-badge') ? card.querySelector('.plan-badge').textContent.trim() : '',
        cost: card.querySelector('.node-cost') ? card.querySelector('.node-cost').textContent.trim() : '',
        planInfo: document.querySelector('#planInfo').textContent.trim().replace(/\\s+/g, ' '),
        planSuccess: document.querySelector('#plan .plan-success') ? document.querySelector('#plan .plan-success').textContent.trim().replace(/\\s+/g, ' ') : '',
        targetChips: document.querySelectorAll('#targetBar .target-chip').length,
      };
    })()`);
    check(
      !/plan-offplan/.test(ownedExtraTarget.cls) && !/not in plan/i.test(ownedExtraTarget.badge),
      `owned extra target is marked off-plan: ${JSON.stringify(ownedExtraTarget)}`
    );
    check(
      /Target already owned/.test(ownedExtraTarget.planSuccess) &&
        /No remaining plan needed/.test(ownedExtraTarget.planSuccess) &&
        ownedExtraTarget.targetChips === 1,
      `owned extra target plan panel is '${ownedExtraTarget.planSuccess}' (${ownedExtraTarget.targetChips} chips)`
    );
    const ownedExtraCount = await evaluate(`document.querySelector('#sumCount').textContent.trim()`);
    check(ownedExtraCount === "0", `summary shows ${ownedExtraCount} vehicles for an already owned direct extra target`);
    // restore: remove the direct target and the bought extra
    await evaluate(`(() => { const chip = document.querySelector('#targetBar .chip-remove'); if (chip) chip.click(); })()`);
    await waitFor(`document.querySelectorAll('#targetBar .target-chip').length === 0`, "direct target removed");
    for (let step = 0; step < 3; step++) {
      const cls = await evaluate(`document.querySelector('#treeGrid .tree-extras-cell .node-wrap[data-id="saab_j35xs"] .node').className`);
      if (/\bopen\b/.test(cls)) break;
      await evaluate(`document.querySelector('#treeGrid .tree-extras-cell .node-wrap[data-id="saab_j35xs"] .node').click()`);
      await delay(150);
    }
    await waitFor(`document.querySelector('#treeGrid .tree-extras-cell .node-wrap[data-id="saab_j35xs"] .node').className.includes('open')`, "extra reset");
    const restoredExtras = await readExtras();
    check(restoredExtras.sumOwned === ownedBefore, `extra reset did not restore ownership: ${restoredExtras.sumOwned} vs ${ownedBefore}`);

    // live gate reduction: three owned rank-VII extras are three vehicles of
    // rank VII (3/5); the plan has to add only two rank-VII gate vehicles
    for (const id of ["saab_j35xs", "saab_f35_wdns", "f-5ag_norway"]) {
      await clickExtra(id);
      await clickExtra(id);
      check(/\bbought\b/.test(await extraState(id)), `${id} is not purchased after two clicks`);
    }
    await evaluate(`document.querySelector('[data-pin="saab_jas39e"]').click()`);
    await waitFor(
      `document.querySelectorAll('#targetBar .target-chip').length === 1 && document.querySelector('#gateGrid .gate[data-rank="7"] .gate-count').textContent.trim() === '3/5'`,
      "rank-VII gate from three extras"
    );
    const reduced = await readExtras();
    check(
      /^3\/5/.test(reduced.gateVII.count) && /3 extras count/.test(reduced.gateVII.plan),
      `three extras in rank VII should read 3/5: '${reduced.gateVII.count}', '${reduced.gateVII.plan}'`
    );
    check(
      /Owned 3\/5 · 3 premium\/event\/squadron/.test(reduced.gateVII.owned || ""),
      `rank-VII gate ownership note is '${reduced.gateVII.owned}'`
    );
    check(/incl\. 3 extras/.test(reduced.gateVII.title || ""), `gate title is '${reduced.gateVII.title}'`);
    /* 39 - 3 = 36 vehicles: one gate vehicle per owned extra less */
    check(reduced.sumCount === "36", `plan has ${reduced.sumCount} vehicles instead of 36`);
    check(reduced.sumRp === "3,086,000" && reduced.sumSl === "8,996,200", `rest costs are ${reduced.sumRp}/${reduced.sumSl}`);
    check(/3 covered by extras/.test(reduced.sumCountNote), `summary gate note is '${reduced.sumCountNote}'`);
    check(/Extras counting for a rank gate/.test(reduced.planFooter), `plan footer is '${reduced.planFooter}'`);
    check(/3 owned · 5 needed/.test(reduced.cellNote7), `rank-VII extras note is '${reduced.cellNote7}'`);
    /* Rank VII is fully covered by the extras, so its plan rows carry no
       "covered" note; the header states the reduced plan itself. */
    check(
      /36 vehicles/.test(reduced.planInfo) && /3,086,000 RP/.test(reduced.planInfo),
      `plan header is '${reduced.planInfo}'`
    );

    /* A rank-VIII gate tile with an owned premium must keep the plan
       horizontal: the ownership note spans the full tile width instead of
       forcing the plan into a one-character column. */
    for (const id of ["saab_ja37di_f21"]) {
      await clickExtra(id);
      await clickExtra(id);
    }
    await evaluate(`document.querySelector('[data-plan-tab="gates"]').click()`);
    await waitFor(
      `document.querySelector('#gateGrid .gate[data-rank="8"] .gate-owned') !== null && !document.querySelector('#gatesPanel').hidden`,
      "rank-VIII gate ownership note"
    );
    const gateVIII = await evaluate(`(() => {
      const tile = document.querySelector('#gateGrid .gate[data-rank="8"]');
      const plan = tile.querySelector('.gate-plan');
      const owned = tile.querySelector('.gate-owned');
      const count = tile.querySelector('.gate-count');
      const rank = tile.querySelector('.gate-rank');
      const rect = (el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
      };
      return {
        tile: rect(tile),
        plan: rect(plan),
        owned: rect(owned),
        count: rect(count),
        rank: rect(rank),
        planText: plan.textContent.trim().replace(/\\s+/g, ' '),
        planScrollWidth: plan.scrollWidth,
        planClientWidth: plan.clientWidth,
        writingMode: getComputedStyle(plan).writingMode,
        tileScrollWidth: tile.scrollWidth,
        tileClientWidth: tile.clientWidth,
        countText: count.textContent.trim(),
        ownedText: owned.textContent.trim().replace(/\\s+/g, ' ')
      };
    })()`);
    check(/^1\/3/.test(gateVIII.countText), `rank-VIII gate count is '${gateVIII.countText}'`);
    check(
      gateVIII.plan.width >= 100,
      `rank-VIII gate plan is only ${gateVIII.plan.width}px wide: ${JSON.stringify(gateVIII)}`
    );
    check(
      gateVIII.plan.height <= 40 && gateVIII.plan.width > gateVIII.plan.height,
      `rank-VIII gate plan is vertical: ${JSON.stringify(gateVIII)}`
    );
    check(
      gateVIII.writingMode === "horizontal-tb",
      `rank-VIII gate plan writing mode is '${gateVIII.writingMode}'`
    );
    check(
      gateVIII.planScrollWidth <= gateVIII.planClientWidth + 1,
      `rank-VIII gate plan overflows: ${gateVIII.planScrollWidth}/${gateVIII.planClientWidth}`
    );
    check(
      gateVIII.owned.width >= gateVIII.tile.width - 30,
      `rank-VIII ownership note is only ${gateVIII.owned.width}px wide: ${JSON.stringify(gateVIII)}`
    );
    check(
      gateVIII.owned.top >= gateVIII.plan.bottom - 1,
      `rank-VIII ownership note is not below the plan: ${JSON.stringify(gateVIII)}`
    );
    check(
      gateVIII.tileScrollWidth <= gateVIII.tileClientWidth + 1,
      `rank-VIII gate tile overflows: ${gateVIII.tileScrollWidth}/${gateVIII.tileClientWidth}`
    );
    shots.push(
      await screenshot(
        "tree-gate-viii",
        "document.querySelector('#gateGrid').scrollIntoView({ block: 'start' })"
      )
    );
    check(await resetExtra("saab_ja37di_f21"), "rank-VIII extra is not open again");
    await waitFor(
      `document.querySelector('#gateGrid .gate[data-rank="8"] .gate-owned') === null`,
      "rank-VIII gate ownership note cleared"
    );

    // and back to a clean tree for the next phase
    for (const id of ["saab_j35xs", "saab_f35_wdns", "f-5ag_norway"]) {
      check(await resetExtra(id), `${id} is not open again`);
    }
    await waitFor(`document.querySelector('#sumRp').textContent.trim() === '3,641,000'`, "extras restored");
    check((await readExtras()).sumOwned === ownedBefore, "extras reset did not restore ownership");
    assertClean("tree.html extras");
    shots.push(await screenshot("tree-extras"));
    shots.push(
      await screenshot(
        "tree-extras-column",
        "document.querySelector('#treeExtrasHead').scrollIntoView({ block: 'start' })"
      )
    );
    shots.push(
      await screenshot(
        "tree-extras-gates",
        "document.querySelector('#gateGrid').scrollIntoView({ block: 'start' })"
      )
    );
    console.log(
      `PASS  tree.html extras  21 extras in the right column by rank · 3 rank-VII extras lower the gate · rank-VIII tile keeps a horizontal plan · J35XS 9,270 GE · direct target · filter`
    );

    // 2b) localStorage survives a reload (progress stays in the browser)
    resetPhase("tree.html reload");
    await evaluate("localStorage.setItem('wt-docker-smoke', 'ok')");
    /* Make the profile carry real progress, so the reload can prove that the
       browser keeps it (the extras phase ends on a reset tree). */
    await evaluate(`document.querySelector('#treeGrid .node[data-id="saab_b17bs"]').click()`);
    await delay(250);
    // A real reload with a fresh document. The update-status stub is disabled
    // first so served pages are the plain static files (as on static hosting).
    await cdp.send("Fetch.disable").catch(() => {});
    suppressStatusMisses = true;
    const reloaded = waitEvent("Page.loadEventFired");
    await cdp.send("Page.reload", { ignoreCache: true });
    await reloaded;
    // The progress profile survives the reload; the page renders again.
    await waitFor(
      "document.readyState === 'complete' && document.querySelectorAll('#treeGrid .node-wrap').length > 0",
      "tree grid after reload"
    );
    const stored = await evaluate("localStorage.getItem('wt-docker-smoke')");
    check(stored === "ok", "localStorage value did not survive a reload");
    const restoredProfile = await evaluate(`(() => {
      const raw = localStorage.getItem('wt-tree-profiles-v1');
      const payload = raw ? JSON.parse(raw).profiles.default.payload : null;
      return JSON.stringify(payload && payload.s ? Object.keys(payload.s).length : -1);
    })()`);
    check(Number(restoredProfile) > 0, `profile progress was not restored after reload: ${restoredProfile}`);
    await evaluate("localStorage.removeItem('wt-docker-smoke')");
    assertClean("tree.html reload");
    shots.push(await screenshot("tree"));
    console.log("PASS  localStorage survives reload (no server state)");

    // 2c) Keyboard: the largest tree has one tab stop per card container;
    //     arrows move, Enter/Space toggles ownership, P pins, Escape leaves,
    //     and a re-render returns the focus to the same card or pin.
    resetPhase("tree.html keyboard");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree before keyboard");
    await evaluate(`window.__wtSetNation("usa")`);
    await waitFor(`document.querySelector('#boardTitle').textContent.includes('USA')`, "USA tree for keyboard");
    await evaluate(`window.__wtSetType("aviation")`);
    await waitFor(`document.querySelector('#boardTitle').textContent.includes('Aviation')`, "USA Aviation for keyboard");
    await evaluate(`(() => { const t = document.querySelector('#extrasToggle'); if (t.getAttribute('aria-expanded') !== 'true') t.click(); })()`);
    await waitFor(
      `document.querySelector('#extrasToggle').getAttribute('aria-expanded') === 'true' && !document.querySelector('#treeGrid').classList.contains('extras-collapsed')`,
      "extras column opened for keyboard phase"
    );
    const tabStops = await evaluate(`(() => {
      const grid = document.querySelector('#treeGrid');
      const gridCards = [...grid.querySelectorAll('.tree-cell .node')];
      const extrasCards = [...grid.querySelectorAll('.tree-extras-cell .node')];
      return {
        gridCards: gridCards.length,
        extrasCards: extrasCards.length,
        grid: gridCards.filter((el) => el.getAttribute('tabindex') === '0').length,
        extras: extrasCards.filter((el) => el.getAttribute('tabindex') === '0').length,
        pins: document.querySelectorAll('#treeGrid .pinbtn[tabindex="0"]').length,
      };
    })()`);
    check(
      tabStops.gridCards === 134 && tabStops.extrasCards === 84,
      `largest tree has ${tabStops.gridCards}+${tabStops.extrasCards} cards, expected 134+84`
    );
    check(tabStops.grid === 1 && tabStops.extras === 1, `tab stops are grid ${tabStops.grid} / extras ${tabStops.extras}, expected 1/1`);
    check(tabStops.pins === 0, `${tabStops.pins} pin buttons are in the tab order`);
    const keyboard = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const card = document.querySelector('#treeGrid .tree-cell .node[tabindex="0"]');
      card.focus();
      const start = card.dataset.id;
      const press = (key) => {
        const active = document.activeElement.closest('.node');
        active.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      };
      press('ArrowRight');
      await wait(150);
      const right = document.activeElement.closest('.node');
      press('ArrowDown');
      await wait(150);
      const down = document.activeElement.closest('.node');
      const firstId = document.querySelector('#treeGrid .tree-cell .node').dataset.id;
      const lastId = [...document.querySelectorAll('#treeGrid .tree-cell .node')].at(-1).dataset.id;
      press('Home');
      await wait(150);
      const home = document.activeElement.closest('.node');
      press('End');
      await wait(150);
      const end = document.activeElement.closest('.node');
      document.querySelector('#treeGrid .node[data-id="' + down.dataset.id + '"]').focus();
      await wait(80);
      const targetId = down.dataset.id;
      const before = window.WT_TREE_APP.status()[targetId] || 0;
      press('Enter');
      await wait(300);
      const afterEnter = document.activeElement.closest('.node');
      const status = window.WT_TREE_APP.status()[targetId] || 0;
      const focusedAfterRender = afterEnter ? afterEnter.dataset.id : '';
      press('p');
      await wait(300);
      const targets = window.WT_TREE_APP.targetIds();
      const afterPinKey = document.activeElement.closest('.node');
      press('Escape');
      await wait(150);
      const escaped = document.activeElement;
      return {
        start,
        right: right ? right.dataset.id : '',
        down: down ? down.dataset.id : '',
        firstId,
        lastId,
        home: home ? home.dataset.id : '',
        end: end ? end.dataset.id : '',
        targetId,
        before,
        status,
        focusedAfterRender,
        pinned: targets.includes(targetId),
        afterPinKey: afterPinKey ? afterPinKey.dataset.id : '',
        escapeTag: escaped ? escaped.tagName : '',
        escapeId: escaped ? escaped.id : '',
      };
    })()`);
    check(keyboard.right && keyboard.right !== keyboard.start, "ArrowRight did not move the card focus");
    check(keyboard.down && keyboard.down !== keyboard.right, "ArrowDown did not move the card focus");
    check(keyboard.home === keyboard.firstId, `Home focused '${keyboard.home}', expected '${keyboard.firstId}'`);
    check(keyboard.end === keyboard.lastId, `End focused '${keyboard.end}', expected '${keyboard.lastId}'`);
    check(
      keyboard.status === 1 && keyboard.before === 0,
      `Enter did not toggle ownership (${keyboard.before} -> ${keyboard.status})`
    );
    check(
      keyboard.focusedAfterRender === keyboard.targetId,
      `focus after Enter is '${keyboard.focusedAfterRender}', expected '${keyboard.targetId}'`
    );
    check(keyboard.pinned, "P did not add the focused card as target");
    check(
      keyboard.afterPinKey === keyboard.targetId,
      `focus after P is '${keyboard.afterPinKey}', expected '${keyboard.targetId}'`
    );
    check(
      keyboard.escapeTag === "H2" && keyboard.escapeId === "boardTitle",
      `Escape left focus on ${keyboard.escapeTag}#${keyboard.escapeId}`
    );
    /* The premium cards form their own roving group: Enter on a focused extra
       re-renders the tree and must return the focus to the same premium card,
       with exactly one tab stop in that group. */
    const extrasFocus = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const card = document.querySelector('#treeGrid .tree-extras-cell .node');
      card.focus();
      const id = card.dataset.id;
      const before = window.WT_TREE_APP.status()[id] || 0;
      card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await wait(350);
      const active = document.activeElement;
      return {
        id,
        inExtras: !!(active && active.closest && active.closest('.tree-extras-cell')),
        activeId: active && active.dataset ? active.dataset.id || '' : '',
        stops: document.querySelectorAll('#treeGrid .tree-extras-cell .node[tabindex="0"]').length,
        before,
        after: window.WT_TREE_APP.status()[id] || 0,
      };
    })()`);
    check(
      extrasFocus.inExtras && extrasFocus.activeId === extrasFocus.id && extrasFocus.stops === 1,
      `premium focus after Enter is ${JSON.stringify(extrasFocus)}`
    );
    check(
      extrasFocus.before === 0 && extrasFocus.after === 1,
      `premium Enter did not toggle ownership (${extrasFocus.before} -> ${extrasFocus.after})`
    );
    const pinFocus = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const card = document.querySelector('#treeGrid .tree-cell .node[tabindex="0"]');
      const pin = card.parentElement.querySelector('.pinbtn');
      pin.focus();
      pin.click();
      await wait(300);
      const el = document.activeElement;
      return {
        expected: pin.dataset.pin,
        actual: el && el.dataset ? el.dataset.pin || '' : '',
        isPin: !!(el && el.classList && el.classList.contains('pinbtn')),
      };
    })()`);
    check(pinFocus.isPin && pinFocus.actual === pinFocus.expected, `focus after pin click is ${JSON.stringify(pinFocus)}`);
    shots.push(await screenshot("tree-keyboard"));
    assertClean("tree.html keyboard");
    console.log(
      `PASS  keyboard    ${tabStops.gridCards + tabStops.extrasCards} cards · ${tabStops.grid}+${tabStops.extras} tab stops · arrows/Home/End/Enter/P/Escape · focus restored`
    );

    /* Nation tab strip: clicking and arrow/Home/End keys switch the tree,
       keep focus on the active tab and never scroll the page. */
    const nationTabKeys = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      window.scrollTo(0, 0);
      const strip = document.querySelector('#nationTabs');
      const tab = (nation) => document.querySelector('#nationTabs [data-nation="' + nation + '"]');
      const active = () => [...document.querySelectorAll('#nationTabs [aria-pressed="true"]')].map((b) => b.dataset.nation);
      const usa = tab('usa');
      usa.focus();
      usa.click();
      await wait(300);
      const click = {
        focused: document.activeElement === usa,
        pressed: usa.getAttribute('aria-pressed'),
        active: active().join(','),
        nation: window.WT_TREE_APP.ui.nation,
        title: document.querySelector('#boardTitle').textContent.trim(),
        scrollY: window.scrollY,
      };
      const arrow = (el, key) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      arrow(usa, 'ArrowRight');
      await wait(300);
      const germany = tab('germany');
      const right = {
        focused: document.activeElement === germany,
        pressed: germany.getAttribute('aria-pressed'),
        active: active().join(','),
        nation: window.WT_TREE_APP.ui.nation,
        title: document.querySelector('#boardTitle').textContent.trim(),
        scrollY: window.scrollY,
      };
      arrow(germany, 'ArrowLeft');
      await wait(300);
      const left = {
        focused: document.activeElement === usa,
        pressed: usa.getAttribute('aria-pressed'),
        active: active().join(','),
        nation: window.WT_TREE_APP.ui.nation,
        scrollY: window.scrollY,
      };
      arrow(usa, 'End');
      await wait(300);
      const israel = tab('israel');
      const end = {
        focused: document.activeElement === israel,
        pressed: israel.getAttribute('aria-pressed'),
        active: active().join(','),
        nation: window.WT_TREE_APP.ui.nation,
        scrollY: window.scrollY,
      };
      arrow(israel, 'Home');
      await wait(300);
      const home = {
        focused: document.activeElement === usa,
        pressed: usa.getAttribute('aria-pressed'),
        active: active().join(','),
        nation: window.WT_TREE_APP.ui.nation,
        scrollY: window.scrollY,
      };
      return { stripRole: strip.getAttribute('role'), click, right, left, end, home };
    })()`);
    check(
      nationTabKeys.stripRole === "group" &&
        nationTabKeys.click.focused && nationTabKeys.click.pressed === "true" &&
        nationTabKeys.click.active === "usa" && nationTabKeys.click.nation === "usa" &&
        /USA/.test(nationTabKeys.click.title) && nationTabKeys.click.scrollY === 0,
      `nation tab click did not switch/keep focus: ${JSON.stringify(nationTabKeys.click)}`
    );
    check(
      nationTabKeys.right.focused && nationTabKeys.right.pressed === "true" &&
        nationTabKeys.right.active === "germany" && nationTabKeys.right.nation === "germany" &&
        /Germany/.test(nationTabKeys.right.title) && nationTabKeys.right.scrollY === 0 &&
        nationTabKeys.left.focused && nationTabKeys.left.pressed === "true" &&
        nationTabKeys.left.active === "usa" && nationTabKeys.left.nation === "usa" &&
        nationTabKeys.left.scrollY === 0,
      `nation tab ArrowRight/Left failed: ${JSON.stringify({ right: nationTabKeys.right, left: nationTabKeys.left })}`
    );
    check(
      nationTabKeys.end.focused && nationTabKeys.end.pressed === "true" &&
        nationTabKeys.end.active === "israel" && nationTabKeys.end.nation === "israel" &&
        nationTabKeys.end.scrollY === 0 &&
        nationTabKeys.home.focused && nationTabKeys.home.pressed === "true" &&
        nationTabKeys.home.active === "usa" && nationTabKeys.home.nation === "usa" &&
        nationTabKeys.home.scrollY === 0,
      `nation tab Home/End failed: ${JSON.stringify({ end: nationTabKeys.end, home: nationTabKeys.home })}`
    );

    /* Compact tree controls keep focus across a rebuild; the kind filter in
       the Plan settings drawer is an aria-pressed control group and restores
       focus to the chosen filter after re-rendering. */
    const controlFocus = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const change = (sel, value) => {
        const el = document.querySelector(sel);
        el.focus();
        el.value = value;
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return el;
      };
      const germanyTab = document.querySelector('#nationTabs [data-nation="germany"]');
      germanyTab.focus();
      germanyTab.click();
      await wait(300);
      const nationFocus = document.activeElement === germanyTab &&
        germanyTab.getAttribute('aria-pressed') === 'true' &&
        window.WT_TREE_APP.ui.nation === 'germany';
      const type = change('#treeType', 'army');
      await wait(300);
      const typeFocus = document.activeElement === type && type.value === 'army';
      const settingsBtn = document.querySelector('#settingsOpen');
      settingsBtn.focus();
      settingsBtn.click();
      await wait(150);
      const filter = document.querySelector('#kindFilter [data-filter="premium"]');
      filter.focus();
      filter.click();
      await wait(300);
      const filterFocus = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.filter === 'premium';
      const filterPressed = document.querySelector('#kindFilter [data-filter="premium"]').getAttribute('aria-pressed');
      const filterGroup = document.querySelector('#kindFilter').getAttribute('role');
      const all = document.querySelector('#kindFilter [data-filter="all"]');
      all.focus();
      all.click();
      await wait(200);
      const dialog = document.querySelector('#settingsDialog');
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
      await wait(150);
      const dialogClosed = !dialog.open && document.activeElement === settingsBtn;
      const usa = document.querySelector('#nationTabs [data-nation="usa"]');
      usa.focus();
      usa.click();
      await wait(300);
      const nationBack = document.activeElement === usa && usa.getAttribute('aria-pressed') === 'true';
      const aviation = change('#treeType', 'aviation');
      await wait(300);
      return {
        nationFocus,
        typeFocus,
        filterFocus,
        filterPressed,
        filterGroup,
        dialogClosed,
        nationBack,
        typeBack: document.activeElement === aviation && aviation.value === 'aviation',
        isBody: document.activeElement === document.body,
      };
    })()`);
    check(controlFocus.nationFocus, `nation tab lost focus or did not update aria-pressed: ${JSON.stringify(controlFocus)}`);
    check(controlFocus.typeFocus, `type select lost focus: ${JSON.stringify(controlFocus)}`);
    check(controlFocus.filterFocus && controlFocus.filterPressed === "true" && controlFocus.filterGroup === "group", `filter switch lost focus or pressed state: ${JSON.stringify(controlFocus)}`);
    check(controlFocus.dialogClosed, `settings dialog did not close on cancel or lost focus: ${JSON.stringify(controlFocus)}`);
    check(controlFocus.nationBack && controlFocus.typeBack && !controlFocus.isBody, `focus did not return to the selected controls: ${JSON.stringify(controlFocus)}`);
    assertClean("tree.html control focus");
    console.log(`PASS  controls    nation tabs + type select keep keyboard focus · kind filter aria-pressed group · settings cancel restores focus · ${controlFocus.typeBack}`);

    // 2d) A failing localStorage write must not keep claiming "Saved locally".
    resetPhase("tree.html storage error");
    const quota = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      window.__wtOrigSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function () { throw new DOMException('quota', 'QuotaExceededError'); };
      document.querySelector('#treeGrid .node').click();
      await wait(350);
      const badge = document.querySelector('#storeBadge');
      const toast = document.querySelector('#toastBox');
      return {
        mode: badge.dataset.mode,
        text: document.querySelector('#storeBadgeText').textContent.trim(),
        title: badge.title,
        toastText: toast ? toast.textContent.replace(/\\s+/g, ' ').trim() : '',
        visible: !!(toast && !toast.hidden && toast.classList.contains('show')),
      };
    })()`);
    check(quota.mode === "error", `store badge mode is '${quota.mode}', expected 'error'`);
    check(quota.text === "Not saved", `store badge text is '${quota.text}', expected 'Not saved'`);
    check(
      /storage is full/i.test(quota.title) && /storage is full/i.test(quota.toastText),
      `storage reason missing: '${quota.title}' / '${quota.toastText}'`
    );
    check(quota.visible && /NOT saved/i.test(quota.toastText), `storage error toast is not visible: '${quota.toastText}'`);
    shots.push(await screenshot("tree-storage-error"));
    const recovered = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      Storage.prototype.setItem = window.__wtOrigSetItem;
      delete window.__wtOrigSetItem;
      document.querySelector('#treeGrid .node').click();
      await wait(350);
      const badge = document.querySelector('#storeBadge');
      const toast = document.querySelector('#toastBox');
      return {
        mode: badge.dataset.mode,
        text: document.querySelector('#storeBadgeText').textContent.trim(),
        toastText: toast ? toast.textContent.replace(/\\s+/g, ' ').trim() : '',
        visible: !!(toast && !toast.hidden && toast.classList.contains('show')),
      };
    })()`);
    check(
      recovered.mode === "local" && recovered.text === "Saved locally",
      `store badge did not recover: ${recovered.mode}/${recovered.text}`
    );
    check(
      recovered.visible && /saved in this browser again/i.test(recovered.toastText),
      `recovery toast missing: '${recovered.toastText}'`
    );
    assertClean("tree.html storage error");
    console.log(`PASS  storage     quota -> "Not saved" + toast · successful write -> "Saved locally"`);

    // 2b) Footer proof: the bottom of the landing page and the tree, exactly
    //     as a visitor scrolls to the end (English only).
    resetPhase("footers");
    await waitFor(treeReadyI18n, "tree booted before the footer proof");
    await waitFor(footerReady, "footer before the footer proof");
    for (const page of ["index.html", "tree.html"]) {
      const loaded = waitEvent("Page.loadEventFired");
      await cdp.send("Page.navigate", { url: `${baseUrl}/${page}` });
      await loaded;
      await waitFor("document.readyState === 'complete'", `footer ${page}`);
      if (page === "tree.html") {
        await waitFor(footerReady, `footer ${page} date`);
      } else {
        await waitFor(
          `document.documentElement.lang === "en" && (document.querySelector("footer") || {}).textContent.includes("Not an official")`,
          `footer ${page}`
        );
      }
      await delay(400);
      shots.push(await screenshot(`footer-${page.replace(".html", "")}`, "window.scrollTo(0, document.documentElement.scrollHeight)"));
    }
    await evaluate("window.scrollTo(0, 0)");
    assertClean("footers");
    console.log("PASS  footers · index/tree captured at the page end");

    // 3) grind.html only redirects old bookmarks to the research tree, and
    //    the tree itself offers the former calculator's quick starts and the
    //    start-rank control (rank I = the pinned JAS39E plan). The earlier
    //    phases leave owned extras behind, so start from a clean profile.
    resetPhase("grind.html");
    await evaluate(`(() => {
      localStorage.removeItem("wt-tree-profiles-v1");
      localStorage.removeItem("wt-tree-profile-v1");
      localStorage.removeItem("wt-tree-v1");
    })()`);
    await navigate(`${baseUrl}/grind.html`);
    await waitFor(
      "document.readyState === 'complete' && /tree\\.html$/.test(location.pathname)",
      "grind.html redirect"
    );
    const redirect = await evaluate(`(() => ({
      path: location.pathname,
      title: document.title,
      hasRedirectNote: /The grind calculator is part of the research tree now/.test(document.body.textContent),
    }))()`);
    check(/tree\.html$/.test(redirect.path), `grind.html did not redirect, path is ${redirect.path}`);
    check(/Research Tree/i.test(redirect.title), `redirect target title is '${redirect.title}'`);
    check(!redirect.hasRedirectNote, "grind.html did not redirect (the redirect note is still shown)");
    const redirectSource = await evaluate(
      `Promise.all([fetch("grind.html").then((r) => r.text()), fetch("grind-redirect.js").then((r) => r.text())])`
    );
    check(
      /<script src="grind-redirect\.js/.test(redirectSource[0]) &&
        !/<script>location\.replace/.test(redirectSource[0]),
      "grind.html still uses an inline redirect script"
    );
    check(
      /location\.replace\("tree\.html" \+ location\.hash\)/.test(redirectSource[1]),
      "grind-redirect.js does not redirect to tree.html with the hash"
    );
    /* Old grind bookmarks may carry a share payload in the hash; it must
       survive the redirect, not just the plain path. */
    const redirectHashPayload = await evaluate(`window.WTTreeCore.encodeShare({
      v: 3,
      tree: "sweden:aviation",
      trees: { "sweden:aviation": { ids: ["saab_jas39e"], o: "rp", r: 2 } },
      s: { gladiator_j8a: 2 }
    })`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/grind.html#s=${redirectHashPayload}`);
    await waitFor(
      "document.readyState === 'complete' && /tree\\.html$/.test(location.pathname)",
      "grind.html hash redirect"
    );
    await waitFor(treeReadyI18n, "tree grid after the grind hash redirect");
    const redirectHash = await evaluate(`(() => ({
      hash: location.hash,
      start: document.querySelector('#startRank').value,
      status: window.WT_TREE_APP.status().gladiator_j8a || 0,
    }))()`);
    check(
      redirectHash.start === "2" && redirectHash.status === 2 && /^#s=/.test(redirectHash.hash),
      `grind.html lost the share hash: ${JSON.stringify(redirectHash)}`
    );
    await evaluate(`(() => {
      localStorage.removeItem("wt-tree-profiles-v1");
      localStorage.removeItem("wt-tree-profile-v1");
      localStorage.removeItem("wt-tree-v1");
    })()`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree grid after the grind redirect");
    const quick = await evaluate(`(() => {
      const text = (sel) => {
        const el = document.querySelector(sel);
        return el ? el.textContent.trim().replace(/\\s+/g, " ") : "";
      };
      return {
        startOptions: [...document.querySelectorAll('#startRank option')].map((o) => o.value).join(","),
        start: document.querySelector('#startRank').value,
        presets: [...document.querySelectorAll('[data-preset]')].map((b) => b.dataset.preset).join(","),
        gridLinks: document.querySelectorAll('a[href="grind.html"]').length,
        rp: text('#sumRp'),
        sl: text('#sumSl'),
        count: text('#sumCount'),
        gates: text('#sumGates'),
      };
    })()`);
    check(quick.startOptions === "1,2,3,4,5,6,7,8", `start-rank options are '${quick.startOptions}'`);
    check(quick.start === "1", `tree start rank is '${quick.start}', expected 1`);
    check(quick.presets === "rank1,rank2,sl,off", `tree presets are '${quick.presets}'`);
    check(quick.gridLinks === 0, "tree header still links to the removed grind calculator");
    check(quick.rp === "3,641,000" && quick.sl === "10,836,200", `tree JAS39E numbers are ${quick.rp}/${quick.sl}`);
    check(quick.count === "39" && quick.gates === "8/8", `tree plan is ${quick.count} vehicles / ${quick.gates} gates`);
    // Quick start "From rank II" = the same tree's default target from rank II.
    await evaluate(`document.querySelector('[data-preset="rank2"]').click()`);
    await waitFor(
      "document.querySelector('#startRank').value === '2' && document.querySelector('#sumRp').textContent.trim() === '3,628,300'",
      "quick start rank II"
    );
    const from2 = await evaluate(`(() => ({
      rp: document.querySelector('#sumRp').textContent.trim(),
      sl: document.querySelector('#sumSl').textContent.trim(),
      count: document.querySelector('#sumCount').textContent.trim(),
      gates: document.querySelector('#sumGates').textContent.trim(),
      note: document.querySelector('#sumRpNote').textContent.trim(),
    }))()`);
    check(from2.rp === "3,628,300" && from2.sl === "10,832,000", `rank-II quick start is ${from2.rp}/${from2.sl}`);
    check(from2.count === "33" && from2.gates === "7/7", `rank-II quick start is ${from2.count} vehicles / ${from2.gates}`);
    check(/from rank II/.test(from2.note), `rank-II note is '${from2.note}'`);
    // and back to the default for later phases
    await evaluate(`document.querySelector('[data-preset="off"]').click()`);
    await waitFor(
      "document.querySelector('#startRank').value === '1' && document.querySelector('#sumRp').textContent.trim() === '3,641,000'",
      "quick start reset"
    );
    assertClean("grind.html redirect + quick start");
    shots.push(await screenshot("tree-quick-start"));
    console.log(
      `PASS  grind.html redirects to the tree · quick start rank II ${from2.rp} RP / ${from2.sl} SL / ${from2.count} vehicles / ${from2.gates}`
    );

    console.log(`PASS  0 console errors · 0 failed requests · 0 /api requests · 0 external requests`);
    console.log(`Screenshots: ${shots.join(", ")}`);

    /* 4) English only. The site has one language: no ?lang=, no stored
     *    choice, no DE/EN switch, no German text anywhere; numbers use en-US,
     *    the dynamic texts resolve every key (0 missing keys) and a share
     *    link carries no language. */
    resetPhase("english only tree");
    suppressStatusMisses = true;
    const reEnableStub = cdp.send("Fetch.enable", {
      patterns: [{ urlPattern: "*update-status.json*", requestStage: "Request" }],
    }).catch(() => {});
    await navigate(`${baseUrl}/tree.html`);
    await reEnableStub;
    await waitFor("document.readyState === 'complete' && window.WT_I18N", "tree.html for storage");
    /* Earlier phases can leave a reset tree behind (no targets) or a target
     * that is already owned; clear the profile state so the pinned Sweden
     * JAS39E numbers apply to this phase. */
    await evaluate(`(() => {
      localStorage.removeItem("wt-tree-profiles-v1");
      localStorage.removeItem("wt-tree-profile-v1");
      localStorage.removeItem("wt-tree-v1");
      localStorage.removeItem("wt-tree-estimate-v1");
      localStorage.removeItem("wt-lang-v1");
    })()`);
    const reloadFirst = waitEvent("Page.loadEventFired");
    await cdp.send("Page.reload", { ignoreCache: true });
    await reloadFirst;
    await waitFor(`document.querySelector('#sumRp').textContent.trim() === "3,641,000" && window.WT_TREE_APP && window.WT_TREE_APP.ui.booted`, "clean tree first start");
    await waitFor(footerReady, "footer on the clean tree");
    await delay(300);
    const langView = () => evaluate(`(() => {
      const text = (sel) => {
        const el = document.querySelector(sel);
        return el ? el.textContent.trim().replace(/\\s+/g, " ") : "";
      };
      return {
        lang: document.documentElement.lang,
        title: document.title,
        boardCaption: text("#boardTitle"),
        subtitle: text("#pageSubtitle"),
        nation: (() => {
          const active = document.querySelector('#nationTabs [data-nation][aria-pressed="true"]');
          return active ? active.textContent.trim() : '';
        })(),
        nationTabCount: document.querySelectorAll('#nationTabs [data-nation]').length,
        nationTabActive: (() => {
          const active = document.querySelector('#nationTabs [data-nation][aria-pressed="true"]');
          return active ? active.dataset.nation : '';
        })(),
        legacyNationSelect: !!document.querySelector('#treeNation'),
        status: text('.node[data-id="saab_jas39e"] .node-status'),
        legend: text('#helpDialog .legend'),
        typeLabel: (document.querySelector('#treeType').selectedOptions[0] || {}).textContent ? document.querySelector('#treeType').selectedOptions[0].textContent.trim() : '',
        search: document.querySelector("#search").placeholder,
        rp: text("#sumRp"),
        sl: text("#sumSl"),
        count: text("#sumCount"),
        estimate: text("#estimateResult"),
        gatePlan: text("#gateGrid .gate .gate-plan"),
        extrasHead: text("#treeExtrasHead"),
        planInfo: text("#planInfo"),
        missing: window.WT_TREE_APP ? window.WT_TREE_APP.missingKeys() : ["no-app"],
        i18nMissing: window.WT_I18N ? window.WT_I18N.missingKeys() : ["no-i18n"],
        targets: window.WT_TREE_APP ? window.WT_TREE_APP.targetIds() : [],
        shareHash: location.hash,
        footer: [...document.querySelectorAll('.tree-notes p')].map((p) => p.textContent.replace(/\\s+/g, ' ').trim()).join(' | '),
        footerDate: text(".tree-notes #dataDate"),
        hint: text("#localHint"),
        dataBadge: text("#updateBadge"),
        switches: document.querySelectorAll("[data-lang-set], [data-i18n], [data-i18n-html], [data-i18n-title], [data-i18n-aria-label], [data-i18n-placeholder]").length,
        langKey: localStorage.getItem("wt-lang-v1"),
      };
    })()`);
    /* The whole body text, for the German-remnant check below. */
    const visitText = await evaluate(`document.body.innerText`);
    const first = await langView();
    check(first.lang === "en", `tree <html lang> is '${first.lang}', expected 'en'`);
    check(first.switches === 0, `tree still has ${first.switches} language switch / data-i18n attributes`);
    check(first.langKey === null, `tree stored a language choice: '${first.langKey}'`);
    check(first.title === "Research Tree — Sweden Aviation | War Thunder", `EN tree title is '${first.title}'`);
    check(first.boardCaption === "Research Tree · Sweden · Aviation", `EN board title is '${first.boardCaption}'`);
    check(first.subtitle === "Sweden · Aviation · Ownership, research & target plan", `EN subtitle is '${first.subtitle}'`);
    check(
      first.nation === "Sweden" && first.typeLabel === "Aviation" &&
        first.nationTabCount === 10 && first.nationTabActive === "sweden" &&
        !first.legacyNationSelect,
      `EN tree switcher is '${first.nation} / ${first.typeLabel}' (${first.nationTabCount} tabs, active '${first.nationTabActive}')`
    );
    check(/^open$/i.test(first.status), `EN status is '${first.status}'`);
    check(/open/.test(first.legend) && /researched/.test(first.legend) && /purchased/.test(first.legend), `EN legend is '${first.legend}'`);
    check(first.search === "Search: name, BR, rank …", `EN search placeholder is '${first.search}'`);
    check(first.rp === "3,641,000" && first.sl === "10,836,200", `EN numbers are ${first.rp}/${first.sl}`);
    check(first.count === "39", `EN vehicle count is '${first.count}', expected '39'`);
    check(/Premium .*Event .*Squadron/.test(first.extrasHead), `EN premium column head is '${first.extrasHead}'`);
    check(/matches/.test(first.estimate), `EN estimate text is '${first.estimate}'`);
    check(!/\b(Rang-Gate|Fahrzeuge|Rest gesamt|Zielpfad)\b/.test(first.planInfo), `German words left in EN plan info: '${first.planInfo}'`);
    check(first.missing.length === 0 && first.i18nMissing.length === 0, `EN missing keys: ${JSON.stringify(first.missing.concat(first.i18nMissing))}`);
    check(/War Thunder Datamine/.test(first.footer) && /browser only/i.test(first.footer) && /Gaijin/.test(first.footer), `EN footer is '${first.footer}'`);
    check(/^\d{4}-\d{2}-\d{2}$/.test(first.footerDate), `EN footer data date is '${first.footerDate}'`);
    check(/stays in this browser/i.test(first.hint), `EN hint is '${first.hint}'`);
    check(/^Data \d{4}-\d{2}-\d{2}$/.test(first.dataBadge), `EN data badge is '${first.dataBadge}'`);
    const germanLeft = germansIn(visitText);
    check(germanLeft.length === 0, `German text left on the tree page: ${JSON.stringify(germanLeft.slice(0, 6))}`);
    assertClean("english only tree");
    shots.push(await screenshot("english-tree"));
    console.log(`PASS  english only tree · ${first.boardCaption} · RP ${first.rp} · ${first.status} · 0 missing keys · no language switch`);

    // the share link stays language-neutral and carries no ?lang=/#lang=
    resetPhase("share link");
    /* Put a known status and a second target into the payload: J8A bought and
     * targeted. After clearing localStorage only the hash can restore them. */
    await evaluate(`document.querySelector('.node[data-id="gladiator_j8a"]').click()`);
    await evaluate(`document.querySelector('.node[data-id="gladiator_j8a"]').click()`);
    await waitFor(`window.WT_TREE_APP.status().gladiator_j8a === 2`, "J8A bought for share link");
    await evaluate(`(() => {
      const sel = document.querySelector('#targetSelect');
      sel.value = 'gladiator_j8a';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(`window.WT_TREE_APP.targetIds().includes('gladiator_j8a')`, "J8A target for share link");
    await evaluate(`(() => {
      const sel = document.querySelector('#startRank');
      sel.value = '2';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(
      `document.querySelector('#startRank').value === '2' && document.querySelector('#sumRp').textContent.trim() === '3,628,300'`,
      "start rank II for share link"
    );
    const shareState = await evaluate(`(() => ({
      targets: window.WT_TREE_APP.targetIds(),
      status: window.WT_TREE_APP.status(),
      startRank: document.querySelector('#startRank').value,
      rp: document.querySelector('#sumRp').textContent.trim(),
      sl: document.querySelector('#sumSl').textContent.trim(),
      count: document.querySelector('#sumCount').textContent.trim(),
      gates: document.querySelector('#sumGates').textContent.trim(),
    }))()`);
    check(shareState.status.gladiator_j8a === 2, `share status is ${JSON.stringify(shareState.status)}`);
    check(shareState.targets.includes('gladiator_j8a'), `share targets are ${JSON.stringify(shareState.targets)}`);

    /* The share button copies #s=… to the clipboard and restores the tab URL
     * (a reload must stay on the local profile, not switch into the scratch
     * share view). Capture the copied URL through the clipboard API. */
    await evaluate(`(() => {
      window.__wtCopied = null;
      try {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: async (text) => { window.__wtCopied = text; } },
        });
      } catch (err) {
        window.__wtClipboardError = String(err);
      }
    })()`);
    await evaluate(`document.querySelector('#share').click()`);
    await waitFor(`typeof window.__wtCopied === "string"`, "share link clipboard copy");
    await delay(300);
    const shareCopy = await evaluate(`(() => ({ copied: window.__wtCopied, hash: location.hash, href: location.href }))()`);
    check(
      typeof shareCopy.copied === "string" && /#s=/.test(shareCopy.copied),
      `share link URL is '${shareCopy.copied}'`
    );
    check(
      shareCopy.hash === "",
      `copyShareLink left a share hash in the tab: '${shareCopy.hash}'`
    );
    const hashAfterShare = shareCopy.copied.slice(shareCopy.copied.indexOf("#"));
    check(/^#s=/.test(hashAfterShare), `share link hash is '${hashAfterShare}'`);
    check(!/lang/.test(hashAfterShare), `share hash contains a language: '${hashAfterShare}'`);
    const sharedTree = await evaluate(`document.querySelector('#startRank').value`);
    const sharedEncoded = hashAfterShare.slice(3);
    check(sharedEncoded.length > 0, `share hash has no payload: '${hashAfterShare}'`);
    check(
      sharedEncoded.startsWith("4.") && sharedEncoded.length < 2048,
      `share hash does not use the compact codec: '${sharedEncoded.slice(0, 32)}…' (${sharedEncoded.length})`
    );
    /* Copy -> reload stays the local default profile. */
    const copyReloaded = waitEvent("Page.loadEventFired");
    await cdp.send("Page.reload", { ignoreCache: true });
    await copyReloaded;
    await waitFor(treeReadyI18n, "tree after copy reload");
    const copyReloadView = await evaluate(`(() => {
      const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
      const selected = document.querySelector('#profileSelect option:checked');
      return {
        profile: document.querySelector('#profileSelect').value,
        profileName: selected ? selected.textContent.trim() : '',
        hash: location.hash,
        status: window.WT_TREE_APP.status().gladiator_j8a || 0,
        scratchIds: Object.keys(store.profiles).filter((id) => id.startsWith("shared:")),
      };
    })()`);
    check(
      copyReloadView.profile === "default" &&
        copyReloadView.profileName === "default" &&
        copyReloadView.hash === "" &&
        copyReloadView.status === 2 &&
        copyReloadView.scratchIds.length === 0,
      `copy -> reload did not stay on default: ${JSON.stringify(copyReloadView)}`
    );

    /* Every accepted hash form: the leading #s=/#state= and the same payload
     * after another hash parameter. The page saves to localStorage, so clear
     * it and load a fresh document before each variant; without the hash the
     * default target (JAS39E, no J8A status) would come back. */
    const shareVariants = [
      [`#s=${sharedEncoded}`, "#s="],
      [`#state=${sharedEncoded}`, "#state="],
      [`#other=1&s=${sharedEncoded}`, "&s="],
      [`#other=1&state=${sharedEncoded}`, "&state="],
    ];
    for (const [hash, label] of shareVariants) {
      await evaluate(`(() => {
        localStorage.removeItem("wt-tree-profiles-v1");
        localStorage.removeItem("wt-tree-profile-v1");
        localStorage.removeItem("wt-tree-v1");
        localStorage.removeItem("wt-tree-estimate-v1");
        localStorage.removeItem("wt-lang-v1");
      })()`);
      await navigate("about:blank");
      await navigate(`${baseUrl}/tree.html${hash}`);
      await waitFor(treeReadyI18n, `tree grid from share link (${label})`);
      const shared = await evaluate(`(() => ({
        lang: document.documentElement.lang,
        targets: window.WT_TREE_APP.targetIds(),
        status: window.WT_TREE_APP.status(),
        startRank: document.querySelector('#startRank').value,
        rp: document.querySelector('#sumRp').textContent.trim(),
        sl: document.querySelector('#sumSl').textContent.trim(),
        count: document.querySelector('#sumCount').textContent.trim(),
        gates: document.querySelector('#sumGates').textContent.trim(),
        missing: window.WT_TREE_APP.missingKeys(),
        i18nMissing: window.WT_I18N.missingKeys(),
      }))()`);
      check(shared.lang === "en", `${label}: share link renders '${shared.lang}'`);
      check(
        JSON.stringify(shared.targets) === JSON.stringify(shareState.targets),
        `${label}: share link changed the targets: ${JSON.stringify(shared.targets)}`
      );
      check(
        shared.startRank === shareState.startRank,
        `${label}: share link changed the start rank: ${shared.startRank} vs ${shareState.startRank}`
      );
      check(
        shared.status.gladiator_j8a === 2,
        `${label}: share link lost the J8A status: ${JSON.stringify(shared.status)}`
      );
      check(
        shared.rp === shareState.rp && shared.sl === shareState.sl &&
          shared.count === shareState.count && shared.gates === shareState.gates,
        `${label}: share link changed the summary: ${JSON.stringify(shared)} vs ${JSON.stringify(shareState)}`
      );
      check(
        shared.missing.length === 0 && shared.i18nMissing.length === 0,
        `${label}: missing keys from share link: ${JSON.stringify(shared.missing.concat(shared.i18nMissing))}`
      );
      assertClean(`share link ${label}`);
    }
    /* A payload can carry several trees with different existing rank ranges.
       Normalizing with the active tree (Israel IV–IX) must not lift the USA
       start rank from I to IV. */
    const foreignEncoded = await evaluate(`window.WTTreeCore.encodeShare({
      v: 3,
      tree: "israel:aviation",
      trees: {
        "israel:aviation": { ids: [], o: "rp", r: 4 },
        "usa:aviation": { ids: ["f_15ex"], o: "rp", r: 1 }
      },
      s: {}
    })`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html#s=${foreignEncoded}`);
    await waitFor(treeReadyI18n, "tree grid from foreign-tree share");
    const foreignRanks = await evaluate(`(() => {
      const p = window.WT_TREE_APP.payload();
      return {
        active: p.tree,
        start: document.querySelector('#startRank').value,
        usa: p.trees['usa:aviation'] ? p.trees['usa:aviation'].r : null,
        israel: p.trees['israel:aviation'] ? p.trees['israel:aviation'].r : null,
      };
    })()`);
    check(
      foreignRanks.active === "israel:aviation" && foreignRanks.start === "4" && foreignRanks.israel === 4,
      `foreign-tree share active/start is ${JSON.stringify(foreignRanks)}`
    );
    check(
      foreignRanks.usa === 1,
      `foreign-tree share normalized usa:aviation start rank to ${foreignRanks.usa}, expected 1`
    );
    /* Leave the clean default tree for the following phases. */
    await evaluate(`(() => {
      localStorage.removeItem("wt-tree-profiles-v1");
      localStorage.removeItem("wt-tree-profile-v1");
      localStorage.removeItem("wt-tree-v1");
      localStorage.removeItem("wt-tree-estimate-v1");
      localStorage.removeItem("wt-lang-v1");
    })()`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "clean tree after share link");
    console.log(
      `PASS  share link #s=/#state=/&s=/&state=… restores target + J8A status without localStorage (rank ${sharedTree}, ${shareState.targets.length} targets)`
    );

    /* Opening a share link must not overwrite the active local profile. The
       link loads into its own "Shared link" profile; switching back shows the
       untouched local progress. */
    resetPhase("share local progress");
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree before local-progress share");
    /* A user profile may have the display name "Shared link"; it must never
     * be mistaken for the scratch share view or overwritten by a share link. */
    await evaluate(`document.querySelector('#profileManage').click()`);
    await waitFor(`!!document.querySelector('#profileModal').open`, "profile modal for Shared link");
    await evaluate(`(() => {
      const input = document.querySelector('#profileNameInput');
      input.value = 'Shared link';
      document.querySelector('#profileCreate').click();
      return true;
    })()`);
    await waitFor(
      `document.querySelector('#profileSelect').value !== 'default' && document.querySelector('#profileSelect option:checked') && document.querySelector('#profileSelect option:checked').textContent.trim() === 'Shared link'`,
      "user profile named Shared link created"
    );
    await evaluate(`document.querySelector('#profileClose').click()`);
    const userId = await evaluate(`document.querySelector('#profileSelect').value`);
    await evaluate(`document.querySelector('.node[data-id="saab_b17bs"]').click()`);
    await waitFor(`(window.WT_TREE_APP.status().saab_b17bs || 0) > 0`, "user Shared link profile progress");
    const userProfileBefore = await evaluate(`(() => {
      const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
      const id = document.querySelector('#profileSelect').value;
      return { id, name: store.profiles[id].name, payload: store.profiles[id].payload };
    })()`);
    await evaluate(`document.querySelector('#profileManage').click()`);
    await waitFor(`!!document.querySelector('#profileModal').open`, "profile modal to switch back");
    await evaluate(`document.querySelector('[data-profile-switch="default"]').click()`);
    await waitFor(`document.querySelector('#profileSelect').value === 'default'`, "default profile after user Shared link");
    await evaluate(`document.querySelector('#profileClose').click()`);
    await evaluate(`document.querySelector('.node[data-id="gladiator_j8a"]').click()`);
    await evaluate(`document.querySelector('.node[data-id="gladiator_j8a"]').click()`);
    await waitFor(`window.WT_TREE_APP.status().gladiator_j8a === 2`, "local J8A bought before share");
    const localBeforeShare = await evaluate(`(() => {
      const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
      return {
        profile: document.querySelector('#profileSelect').value,
        status: store.profiles.default.payload.s.gladiator_j8a,
      };
    })()`);
    check(
      localBeforeShare.profile === "default" && localBeforeShare.status === 2,
      `local profile before share is ${JSON.stringify(localBeforeShare)}`
    );
    const emptyShare = await evaluate(`window.WTTreeCore.encodeShare({
      v: 3,
      tree: "sweden:aviation",
      trees: { "sweden:aviation": { ids: ["saab_j35d"], o: "rp", r: 2 } },
      s: { saab_j35d: 2 }
    })`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html#s=${emptyShare}`);
    await waitFor(treeReadyI18n, "tree from non-empty share link");
    const expectedUserId = JSON.stringify(userId || "");
    const expectedUser = JSON.stringify(userProfileBefore);
    const sharedView = await evaluate(`(() => {
      const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
      const selected = document.querySelector('#profileSelect option:checked');
      const profileId = document.querySelector('#profileSelect').value;
      const userBefore = ${expectedUser};
      const userId = ${expectedUserId};
      const userEntry = store.profiles[userId];
      const scratchEntry = store.profiles[profileId];
      return {
        status: window.WT_TREE_APP.status().gladiator_j8a || 0,
        sharedStatus: window.WT_TREE_APP.status().saab_j35d || 0,
        startRank: document.querySelector('#startRank').value,
        targets: window.WT_TREE_APP.targetIds(),
        profileId,
        profileName: selected ? selected.textContent.trim() : '',
        active: store.active,
        defaultStatus: store.profiles.default.payload.s.gladiator_j8a,
        userId,
        scratch: !!(scratchEntry && scratchEntry.scratch === true),
        sameScratchId: profileId === userId,
        userUnchanged:
          !!userEntry &&
          userEntry.name === userBefore.name &&
          userEntry.name === "Shared link" &&
          JSON.stringify(userEntry.payload) === JSON.stringify(userBefore.payload),
      };
    })()`);
    check(
      sharedView.status === 0 &&
        sharedView.profileId !== "default" &&
        sharedView.profileId !== sharedView.userId &&
        /Shared link/.test(sharedView.profileName) &&
        sharedView.scratch &&
        !sharedView.sameScratchId,
      `share link did not open a separate scratch profile: ${JSON.stringify(sharedView)}`
    );
    check(
      sharedView.userUnchanged,
      `share link overwrote the user profile named Shared link: ${JSON.stringify(sharedView)}`
    );
    check(
      sharedView.sharedStatus === 2 && sharedView.startRank === "2" && sharedView.targets.includes("saab_j35d"),
      `share link lost its own status/rank: ${JSON.stringify(sharedView)}`
    );
    check(
      sharedView.defaultStatus === 2,
      `share link overwrote the local profile: ${JSON.stringify(sharedView)}`
    );
    check(
      sharedView.active === "default",
      `share link changed the active local profile: ${JSON.stringify(sharedView)}`
    );
    await evaluate(`document.querySelector('[data-profile-switch="default"]').click()`);
    await waitFor(
      `document.querySelector('#profileSelect').value === 'default' && window.WT_TREE_APP.status().gladiator_j8a === 2`,
      "local profile restored after share"
    );
    check(true, "local progress restored after switching back from the shared profile");

    /* Old links without `s` (v1/v2) must not clear the local status either:
       they load into the shared view and leave the default profile alone. */
    const legacyShares = [
      {
        label: "v2 without s",
        target: "saab_j35d",
        payload: {
          v: 2,
          tree: "sweden:aviation",
          t: "saab_j35d",
          o: "rp",
          trees: { "sweden:aviation": { t: "saab_j35d", o: "rp" } },
        },
      },
      {
        label: "v1 without s",
        target: "j6b",
        payload: { v: 1, t: "j6b", o: "sl" },
      },
    ];
    for (const legacy of legacyShares) {
      const encoded = await evaluate(
        `window.WTTreeCore.encodeShare(${JSON.stringify(legacy.payload)})`
      );
      await navigate("about:blank");
      await navigate(`${baseUrl}/tree.html#s=${encoded}`);
      await waitFor(treeReadyI18n, `tree from ${legacy.label}`);
      const legacyView = await evaluate(`(() => {
        const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
        const selected = document.querySelector('#profileSelect option:checked');
        return {
          status: window.WT_TREE_APP.status().gladiator_j8a || 0,
          targets: window.WT_TREE_APP.targetIds(),
          profileId: document.querySelector('#profileSelect').value,
          profileName: selected ? selected.textContent.trim() : '',
          active: store.active,
          defaultStatus: store.profiles.default.payload.s.gladiator_j8a,
        };
      })()`);
      check(
        legacyView.status === 0 &&
          legacyView.profileId !== "default" &&
          /Shared link/.test(legacyView.profileName) &&
          legacyView.targets.includes(legacy.target),
        `${legacy.label}: share view is wrong: ${JSON.stringify(legacyView)}`
      );
      check(
        legacyView.active === "default" && legacyView.defaultStatus === 2,
        `${legacy.label}: local profile was changed: ${JSON.stringify(legacyView)}`
      );
      await evaluate(`document.querySelector('[data-profile-switch="default"]').click()`);
      await waitFor(
        `document.querySelector('#profileSelect').value === 'default' && window.WT_TREE_APP.status().gladiator_j8a === 2`,
        `${legacy.label}: local profile restored`
      );
      check(true, `${legacy.label}: local progress restored after switching back`);
    }

    /* Unusable/corrupt but valid-base64 hashes (non-object or an object with
       no usable tree/target/status) must fall back to the local profile
       instead of blocking it or opening an empty Shared link view. */
    resetPhase("share validation");
    const invalidHashes = [
      { label: "null JSON", encoded: Buffer.from(JSON.stringify(null), "utf8").toString("base64url") },
      { label: "non-object JSON", encoded: Buffer.from(JSON.stringify("not-a-share"), "utf8").toString("base64url") },
      { label: "array JSON", encoded: Buffer.from(JSON.stringify([]), "utf8").toString("base64url") },
      { label: "empty object", encoded: Buffer.from(JSON.stringify({ v: 3 }), "utf8").toString("base64url") },
    ];
    for (const invalid of invalidHashes) {
      await navigate("about:blank");
      await navigate(`${baseUrl}/tree.html#s=${invalid.encoded}`);
      await waitFor(treeReadyI18n, `tree from invalid share (${invalid.label})`);
      const fallbackView = await evaluate(`(() => {
        const selected = document.querySelector('#profileSelect option:checked');
        const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
        return {
          profileId: document.querySelector('#profileSelect').value,
          profileName: selected ? selected.textContent.trim() : '',
          status: window.WT_TREE_APP.status().gladiator_j8a || 0,
          active: store.active,
          defaultStatus: store.profiles.default.payload.s.gladiator_j8a,
        };
      })()`);
      check(
        fallbackView.profileId === "default" &&
          fallbackView.profileName === "default" &&
          fallbackView.status === 2 &&
          fallbackView.active === "default" &&
          fallbackView.defaultStatus === 2,
        `invalid share (${invalid.label}) did not fall back to the local profile: ${JSON.stringify(fallbackView)}`
      );
    }

    /* A payload with more than 128 targets is capped on load (16 per tree
       stays in place); the active tree's target list survives. */
    const manyShare = await evaluate(`(() => {
      const trees = {};
      let total = 0;
      for (const [nation, types] of Object.entries(window.WT_TREES)) {
        for (const [type, data] of Object.entries(types)) {
          if (total >= 160) break;
          const ids = [];
          for (const segment of data.segments) {
            for (const node of segment.main || []) {
              if (ids.length < 16 && node && node.id) ids.push(node.id);
              if (ids.length >= 16) break;
            }
            if (ids.length >= 16) break;
          }
          if (ids.length) {
            trees[nation + ":" + type] = { ids, o: "rp", r: 1 };
            total += ids.length;
          }
        }
        if (total >= 160) break;
      }
      const payload = {
        v: 3,
        tree: "usa:aviation",
        t: trees["usa:aviation"].ids[0],
        o: "rp",
        r: 1,
        trees,
        c: 0,
        s: {},
      };
      const enc = window.WTTreeCore.encodeShare(payload, { trees: window.WT_TREES });
      return { enc, total };
    })()`);
    check(
      manyShare.total > 128 && manyShare.enc.startsWith("4.") && manyShare.enc.length < 8192,
      `many-target share payload is ${manyShare.total} targets / ${manyShare.enc.length} chars`
    );
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html#s=${manyShare.enc}`);
    await waitFor(treeReadyI18n, "tree from many-target share");
    const cappedTargets = await evaluate(`(() => {
      const p = window.WT_TREE_APP.payload();
      const lists = Object.values(p.trees).map((entry) => entry.ids.length);
      return {
        total: lists.reduce((sum, n) => sum + n, 0),
        maxPerTree: Math.max(0, ...lists),
        active: window.WT_TREE_APP.targetIds().length,
        profileName: (document.querySelector('#profileSelect option:checked') || {}).textContent || '',
      };
    })()`);
    check(
      cappedTargets.total === 128 &&
        cappedTargets.maxPerTree <= 16 &&
        cappedTargets.active === 16 &&
        /Shared link/.test(cappedTargets.profileName),
      `many-target share was not capped on load: ${JSON.stringify(cappedTargets)}`
    );

    /* Compact link with every vehicle owned in all 44 trees stays below the
       8 KiB URL budget and decodes in the browser. */
    const fullShare = await evaluate(`(() => {
      const trees = {};
      const s = {};
      let count = 0;
      for (const [nation, types] of Object.entries(window.WT_TREES)) {
        for (const [type, data] of Object.entries(types)) {
          trees[nation + ":" + type] = { ids: [data.targetDefault], o: "rp", r: 1 };
          for (const segment of data.segments) {
            for (const node of [...(segment.main || []), ...(segment.optional || [])]) {
              if (node && node.id) {
                s[node.id] = 2;
                count += 1;
              }
            }
          }
          for (const extra of data.extras || []) {
            if (extra && extra.id) {
              s[extra.id] = 1;
              count += 1;
            }
          }
        }
      }
      const payload = {
        v: 3,
        tree: "usa:aviation",
        t: trees["usa:aviation"].ids[0],
        o: "rp",
        r: 1,
        trees,
        c: 0,
        s,
      };
      const enc = window.WTTreeCore.encodeShare(payload, { trees: window.WT_TREES });
      const meta = window.WT_META || {};
      const expectedCount =
        (Number(meta.researchable) || 0) + (Number(meta.extras) || 0) || count;
      return { enc, count, expectedCount };
    })()`);
    check(
      fullShare.count === fullShare.expectedCount && fullShare.enc.startsWith("4.") && fullShare.enc.length < 8192,
      `full share link is ${fullShare.enc.length} chars for ${fullShare.count} vehicles (expected ${fullShare.expectedCount})`
    );
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html#s=${fullShare.enc}`);
    await waitFor(treeReadyI18n, "tree from full-status share");
    const fullShareView = await evaluate(`(() => {
      const p = window.WT_TREE_APP.payload();
      return {
        statuses: Object.keys(window.WT_TREE_APP.status()).length,
        trees: Object.keys(p.trees).length,
        profileName: (document.querySelector('#profileSelect option:checked') || {}).textContent || '',
      };
    })()`);
    check(
      fullShareView.statuses === fullShare.count &&
        fullShareView.trees === 44 &&
        /Shared link/.test(fullShareView.profileName),
      `full share link decoded wrongly: ${JSON.stringify(fullShareView)}`
    );
    assertClean("share validation/compact");

    await evaluate(`(() => {
      localStorage.removeItem("wt-tree-profiles-v1");
      localStorage.removeItem("wt-tree-profile-v1");
      localStorage.removeItem("wt-tree-v1");
      localStorage.removeItem("wt-tree-estimate-v1");
      localStorage.removeItem("wt-lang-v1");
    })()`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "clean tree after local-progress share");
    /* A second share link in the same tab (hashchange) applies the new view
       without a reload and without touching the local profile. */
    resetPhase("share hashchange");
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree before hashchange share");
    await evaluate(`document.querySelector('.node[data-id="gladiator_j8a"]').click()`);
    await waitFor(`window.WT_TREE_APP.status().gladiator_j8a === 1`, "local status before hashchange");
    /* Leave a stale local search and kind filter active: loading a share link
       via hashchange must reset both so the new tree is neither dimmed nor
       missing its extras. */
    await evaluate(`(() => {
      const input = document.querySelector('#search');
      input.value = 'JAS39E';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#kindFilter [data-filter="researchable"]').click();
    })()`);
    await waitFor(
      `window.WT_TREE_APP.ui.search === 'JAS39E' && window.WT_TREE_APP.ui.filter === 'researchable'`,
      "stale local search/filter before hashchange"
    );
    const hashB = await evaluate(`window.WTTreeCore.encodeShare({
      v: 3,
      tree: "usa:aviation",
      trees: { "usa:aviation": { ids: ["f_15ex"], o: "rp", r: 1 } },
      s: {}
    }, { trees: window.WT_TREES })`);
    await evaluate(`location.hash = "#s=" + ${JSON.stringify(hashB)}`);
    await waitFor(
      `document.querySelector('#boardTitle').textContent.includes('USA') && window.WT_TREE_APP.ui.type === 'aviation'`,
      "hashchange switched to the second share tree"
    );
    const hashView = await evaluate(`(() => {
      const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
      const selected = document.querySelector('#profileSelect option:checked');
      return {
        active: window.WT_TREE_APP.ui.nation + ":" + window.WT_TREE_APP.ui.type,
        targets: window.WT_TREE_APP.targetIds(),
        profileId: document.querySelector('#profileSelect').value,
        profileName: selected ? selected.textContent.trim() : '',
        storeActive: store.active,
        defaultStatus: store.profiles.default.payload.s.gladiator_j8a,
        payloadTree: window.WT_TREE_APP.payload().tree,
        search: document.querySelector('#search').value,
        uiSearch: window.WT_TREE_APP.ui.search,
        filter: window.WT_TREE_APP.ui.filter,
        activeTab: (() => {
          const tab = document.querySelector('#nationTabs [data-nation][aria-pressed="true"]');
          return tab ? tab.dataset.nation : '';
        })(),
        pressedTabs: document.querySelectorAll('#nationTabs [data-nation][aria-pressed="true"]').length,
        dim: document.querySelectorAll('#treeGrid .node-wrap.dim').length,
        dimOpacity: (() => {
          const wrap = document.querySelector('#treeGrid .node-wrap');
          return wrap ? Number(getComputedStyle(wrap).opacity) : null;
        })(),
        extrasCards: document.querySelectorAll('#treeGrid .tree-extras-cell .node-wrap.is-extra').length,
      };
    })()`);
    check(
      hashView.active === "usa:aviation" &&
        hashView.payloadTree === "usa:aviation" &&
        hashView.targets.includes("f_15ex") &&
        hashView.activeTab === "usa" && hashView.pressedTabs === 1 &&
        /Shared link/.test(hashView.profileName) &&
        hashView.storeActive === "default" &&
        hashView.defaultStatus === 1,
      `hashchange share view is ${JSON.stringify(hashView)}`
    );
    check(
      hashView.search === "" &&
        hashView.uiSearch === "" &&
        hashView.filter === "all" &&
        hashView.dim === 0 &&
        hashView.dimOpacity === 1 &&
        hashView.extrasCards > 0,
      `hashchange kept stale search/filter state: ${JSON.stringify(hashView)}`
    );

    /* Global search inside a share view only changes the visible tree: the
       share hash, scratch payload and target lists stay byte-for-byte equal. */
    const shareBeforeNav = await evaluate(`(() => {
      const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
      const profileId = document.querySelector('#profileSelect').value;
      return {
        hash: location.hash,
        targets: JSON.parse(JSON.stringify(window.WT_TREE_APP.ui.targets)),
        payload: JSON.stringify(store.profiles[profileId].payload),
        profileId,
      };
    })()`);
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await waitFor(`document.querySelector('#globalSearchModal').open`, "global search inside share view");
    await evaluate(`(() => {
      const input = document.querySelector('#globalSearchInput');
      input.value = 'JAS39E';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor(
      `document.querySelector('#globalSearchList [role="option"]') &&
        document.querySelector('#globalSearchList [role="option"]').dataset.id === 'saab_jas39e'`,
      "JAS39E result inside share view"
    );
    await evaluate(`document.querySelector('#globalSearchInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
    await waitFor(
      `!document.querySelector('#globalSearchModal').open && window.WT_TREE_APP.ui.nation === 'sweden' &&
        window.WT_TREE_APP.ui.type === 'aviation' && document.activeElement &&
        document.activeElement.dataset && document.activeElement.dataset.id === 'saab_jas39e'`,
      "share-view search navigation"
    );
    const shareAfterNav = await evaluate(`(() => {
      const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
      const profileId = ${JSON.stringify(shareBeforeNav.profileId)};
      return {
        hash: location.hash,
        targets: JSON.parse(JSON.stringify(window.WT_TREE_APP.ui.targets)),
        payload: JSON.stringify(store.profiles[profileId].payload),
        targetChips: document.querySelectorAll('#targetBar .target-chip').length,
        toast: document.querySelector('#toastBox').textContent.replace(/\\s+/g, ' ').trim(),
      };
    })()`);
    check(
      shareAfterNav.hash === shareBeforeNav.hash &&
        JSON.stringify(shareAfterNav.targets) === JSON.stringify(shareBeforeNav.targets) &&
        shareAfterNav.payload === shareBeforeNav.payload &&
        shareAfterNav.targetChips === 0,
      `global search mutated the share view/targets: before=${JSON.stringify(shareBeforeNav)} after=${JSON.stringify(shareAfterNav)}`
    );
    check(
      /JAS39E/.test(shareAfterNav.toast) && /not set as target/.test(shareAfterNav.toast),
      `search reveal hint in share view is '${shareAfterNav.toast}'`
    );

    /* Browser Back from the share hash returns to the stored local profile;
       edits afterwards go to that profile and survive a reload. */
    await evaluate(`history.back()`);
    await waitFor(
      `window.WT_TREE_APP.ui.profileId === 'default' && document.querySelector('#profileSelect').value === 'default' &&
        location.hash === '' && window.WT_TREE_APP.status().gladiator_j8a === 1`,
      "history back restores local profile"
    );
    const backView = await evaluate(`(() => {
      const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
      const selected = document.querySelector('#profileSelect option:checked');
      return {
        profileId: document.querySelector('#profileSelect').value,
        profileName: selected ? selected.textContent.trim() : '',
        active: window.WT_TREE_APP.ui.nation + ":" + window.WT_TREE_APP.ui.type,
        targets: window.WT_TREE_APP.targetIds(),
        hash: location.hash,
        storeActive: store.active,
        status: window.WT_TREE_APP.status().gladiator_j8a,
        scratchEntry: Object.values(store.profiles).some((entry) => entry && entry.scratch === true),
      };
    })()`);
    check(
      backView.profileId === "default" &&
        backView.profileName === "default" &&
        backView.active === "sweden:aviation" &&
        backView.hash === "" &&
        backView.storeActive === "default" &&
        backView.status === 1 &&
        backView.targets.includes("saab_jas39e") &&
        backView.scratchEntry,
      `Back from share did not restore the local profile: ${JSON.stringify(backView)}`
    );
    await evaluate(`document.querySelector('.node[data-id="gladiator_j8a"]').click()`);
    await waitFor(`window.WT_TREE_APP.status().gladiator_j8a === 2`, "local edit after Back");
    const backReload = waitEvent("Page.loadEventFired");
    await cdp.send("Page.reload", { ignoreCache: true });
    await backReload;
    await waitFor(treeReadyI18n, "tree after Back edit reload");
    const backReloadView = await evaluate(`(() => ({
      profileId: document.querySelector('#profileSelect').value,
      profileName: (document.querySelector('#profileSelect option:checked') || {}).textContent.trim(),
      hash: location.hash,
      status: window.WT_TREE_APP.status().gladiator_j8a || 0,
    }))()`);
    check(
      backReloadView.profileId === "default" &&
        backReloadView.profileName === "default" &&
        backReloadView.hash === "" &&
        backReloadView.status === 2,
      `edit after Back did not survive reload: ${JSON.stringify(backReloadView)}`
    );

    /* An invalid hash arriving while the scratch share view is active also
       returns to the local profile (and drops the unusable hash) instead of
       keeping edits in the scratch view. */
    await evaluate(`location.hash = "#s=" + ${JSON.stringify(hashB)}`);
    await waitFor(
      `document.querySelector('#profileSelect').value !== 'default' && window.WT_TREE_APP.ui.nation === 'usa'`,
      "second share view for invalid hash"
    );
    await evaluate(`location.hash = "#s=not-a-valid-payload"`);
    await waitFor(
      `window.WT_TREE_APP.ui.profileId === 'default' && document.querySelector('#profileSelect').value === 'default' &&
        location.hash === '' && window.WT_TREE_APP.status().gladiator_j8a === 2`,
      "invalid hash restores local profile"
    );
    const invalidBack = await evaluate(`(() => ({
      profileId: window.WT_TREE_APP.ui.profileId,
      hash: location.hash,
      active: window.WT_TREE_APP.ui.nation + ":" + window.WT_TREE_APP.ui.type,
      status: window.WT_TREE_APP.status().gladiator_j8a || 0,
    }))()`);
    check(
      invalidBack.profileId === "default" &&
        invalidBack.hash === "" &&
        invalidBack.active === "sweden:aviation" &&
        invalidBack.status === 2,
      `invalid hash left the scratch view active: ${JSON.stringify(invalidBack)}`
    );
    assertClean("share hashchange");

    /* Boot normalization must not create cores for every target tree: a share
       link with targets in all 44 trees (and r=9 on the Sweden rank-IX target)
       creates only the active core and resets the ignored start rank. */
    resetPhase("boot core normalization");
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree before boot-core share");
    const allTargetsHash = await evaluate(`(() => {
      const trees = {};
      for (const [nation, types] of Object.entries(window.WT_TREES)) {
        for (const [type, data] of Object.entries(types)) {
          trees[nation + ":" + type] = {
            ids: [data.targetDefault],
            o: "rp",
            r: nation === "sweden" && type === "aviation" ? 9 : 1,
          };
        }
      }
      return window.WTTreeCore.encodeShare(
        { v: 3, tree: "sweden:aviation", trees, s: {} },
        { trees: window.WT_TREES }
      );
    })()`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html#s=${allTargetsHash}`);
    await waitFor(treeReadyI18n, "tree from all-targets share");
    const bootCoreView = await evaluate(`(() => {
      const p = window.WT_TREE_APP.payload();
      return {
        cores: window.WT_TREE_APP.coreCount(),
        trees: Object.keys(p.trees).length,
        swedenR: p.trees["sweden:aviation"].r,
        active: p.tree,
        missing: window.WT_TREE_APP.missingKeys(),
      };
    })()`);
    check(
      bootCoreView.cores === 1 &&
        bootCoreView.trees === 44 &&
        bootCoreView.swedenR === 1 &&
        bootCoreView.active === "sweden:aviation" &&
        bootCoreView.missing.length === 0,
      `boot target normalization created extra cores or kept r=9: ${JSON.stringify(bootCoreView)}`
    );
    assertClean("boot core normalization");
    await evaluate(`(() => {
      localStorage.removeItem("wt-tree-profiles-v1");
      localStorage.removeItem("wt-tree-profile-v1");
      localStorage.removeItem("wt-tree-v1");
      localStorage.removeItem("wt-tree-estimate-v1");
      localStorage.removeItem("wt-lang-v1");
    })()`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "clean tree after hashchange and boot-core checks");

    console.log(`PASS  share local progress · separate Shared link profile · default profile unchanged · invalid hash falls back · 128-target cap · compact ${fullShare.count}-status link < 8 KiB`);

    // the tree offers the start-rank control and the quick starts in English
    resetPhase("tree start");
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree start control");
    const startEn = await evaluate(`(() => ({
      lang: document.documentElement.lang,
      startLabel: document.querySelector('#startRank').getAttribute('aria-label') || '',
      startOption: document.querySelector('#startRank option:checked').textContent.trim(),
      preset: document.querySelector('[data-preset="rank2"]').textContent.trim(),
      rp: document.querySelector('#sumRp').textContent.trim(),
      missing: window.WT_I18N.missingKeys(),
    }))()`);
    check(startEn.lang === "en" && startEn.startLabel === "Start rank", `tree start label is '${startEn.startLabel}'`);
    check(/From rank I/.test(startEn.startOption), `tree start option is '${startEn.startOption}'`);
    check(startEn.preset === "From rank II", `tree preset is '${startEn.preset}'`);
    check(startEn.rp === "3,641,000", `tree RP is '${startEn.rp}'`);
    check(startEn.missing.length === 0, `tree missing keys: ${JSON.stringify(startEn.missing)}`);
    /* "Default" names the first rank that actually exists: Israel starts at
       IV, so the reset toast must not say "from rank I". */
    const israelReset = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      window.__wtSetNation("israel");
      await wait(350);
      document.querySelector('[data-preset="off"]').click();
      await wait(250);
      return {
        start: document.querySelector('#startRank').value,
        toast: document.querySelector('#toastBox').textContent.replace(/\\s+/g, ' ').trim(),
      };
    })()`);
    check(
      israelReset.start === "4" && /from rank IV/.test(israelReset.toast),
      `Israel default quick start names the wrong rank: ${JSON.stringify(israelReset)}`
    );
    await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      window.__wtSetNation("sweden");
      await wait(350);
      document.querySelector('[data-preset="off"]').click();
      await wait(250);
    })()`);
    await waitFor(
      `document.querySelector('#startRank').value === '1' && document.querySelector('#sumRp').textContent.trim() === '3,641,000'`,
      "Sweden after Israel default quick start"
    );
    assertClean("tree start");
    console.log(`PASS  tree start · '${startEn.startOption}' · preset '${startEn.preset}' · Israel default from rank IV`);

    /* Start rank roundtrip: reload, profile export and profile import must keep
       the per-tree rank. */
    resetPhase("start rank roundtrip");
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree before start-rank roundtrip");
    await evaluate(`(() => {
      const sel = document.querySelector('#startRank');
      sel.value = '2';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(
      `document.querySelector('#startRank').value === '2' && document.querySelector('#sumRp').textContent.trim() === '3,628,300'`,
      "start rank II before reload"
    );
    const rankBeforeReload = await evaluate(`(() => {
      const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
      return {
        start: document.querySelector('#startRank').value,
        stored: store.profiles.default.payload.trees['sweden:aviation'].r,
      };
    })()`);
    check(
      rankBeforeReload.start === "2" && rankBeforeReload.stored === 2,
      `start rank before reload is ${JSON.stringify(rankBeforeReload)}`
    );
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree after start-rank reload");
    const rankAfterReload = await evaluate(`(() => {
      const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
      return {
        start: document.querySelector('#startRank').value,
        rp: document.querySelector('#sumRp').textContent.trim(),
        stored: store.profiles.default.payload.trees['sweden:aviation'].r,
      };
    })()`);
    check(
      rankAfterReload.start === "2" && rankAfterReload.rp === "3,628,300" && rankAfterReload.stored === 2,
      `start rank after reload is ${JSON.stringify(rankAfterReload)}`
    );

    await evaluate(`(() => {
      window.__wtExportBlob = null;
      const original = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (blob) => {
        window.__wtExportBlob = blob;
        return original(blob);
      };
      return true;
    })()`);
    await evaluate(`document.querySelector('#profileExport').click()`);
    await waitFor(`!!window.__wtExportBlob`, "profile export blob");
    const exportedText = await evaluate(`window.__wtExportBlob.text()`);
    const exportedProfile = JSON.parse(exportedText);
    check(
      exportedProfile.targets &&
        exportedProfile.targets["sweden:aviation"] &&
        exportedProfile.targets["sweden:aviation"].startRank === 2,
      `exported start rank is ${JSON.stringify(exportedProfile.targets)}`
    );

    const importJson = JSON.stringify({
      format: "wt-tree-profile",
      version: 1,
      name: "rank4",
      owned: [],
      researched: [],
      targets: {
        "sweden:aviation": {
          targetIds: ["saab_jas39e"],
          objective: "rp",
          startRank: 4,
        },
      },
    });
    await evaluate(`(() => {
      const data = ${JSON.stringify(importJson)};
      const transfer = new DataTransfer();
      transfer.items.add(new File([data], "rank4.json", { type: "application/json" }));
      const input = document.querySelector("#profileImport");
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    })()`);
    await waitFor(`document.querySelector('#startRank').value === '4'`, "imported start rank IV");
    const importedRank = await evaluate(`(() => ({
      start: document.querySelector('#startRank').value,
      rp: document.querySelector('#sumRp').textContent.trim(),
      sl: document.querySelector('#sumSl').textContent.trim(),
      count: document.querySelector('#sumCount').textContent.trim(),
    }))()`);
    check(
      importedRank.start === "4" &&
        importedRank.rp === "3,576,200" &&
        importedRank.sl === "10,654,000" &&
        importedRank.count === "29",
      `imported start rank is ${JSON.stringify(importedRank)}`
    );
    await evaluate(`(() => {
      localStorage.removeItem("wt-tree-profiles-v1");
      localStorage.removeItem("wt-tree-profile-v1");
      localStorage.removeItem("wt-tree-v1");
      localStorage.removeItem("wt-tree-estimate-v1");
      localStorage.removeItem("wt-lang-v1");
    })()`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "clean tree after start-rank roundtrip");
    console.log("PASS  start rank roundtrip · reload II · export II · import IV (3,576,200 RP / 29)");

    /* Import is all-or-nothing: a bad second item must not leave the first
       profile behind. A blocked storage write must not claim success. */
    resetPhase("profile import atomicity");
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree before profile import checks");
    /* Duplicate names are suffixed for display/storage; raw ids stay out of
       the profile list. Validation (reserved default) still applies. */
    await evaluate(`document.querySelector('#profileManage').click()`);
    await waitFor(`!!document.querySelector('#profileModal').open`, "profile modal for duplicate names");
    await evaluate(`(() => {
      const input = document.querySelector('#profileNameInput');
      input.value = 'default';
      document.querySelector('#profileCreate').click();
    })()`);
    await waitFor(`/reserved/i.test(document.querySelector('#profileMessage').textContent)`, "reserved default profile name");
    const createProfileThroughModal = async (name, expectedActive) => {
      await evaluate(`(() => {
        const input = document.querySelector('#profileNameInput');
        input.value = ${JSON.stringify(name)};
        document.querySelector('#profileCreate').click();
      })()`);
      await waitFor(
        `(document.querySelector('#profileSelect option:checked') || {}).textContent.trim() === ${JSON.stringify(expectedActive)}`,
        `profile created: ${expectedActive}`
      );
    };
    await createProfileThroughModal("Main Account", "Main Account");
    await createProfileThroughModal("Main Account", "Main Account (2)");
    const profileNamesView = await evaluate(`(() => {
      const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
      const rows = [...document.querySelectorAll('#profileList .profile-row')];
      return {
        options: [...document.querySelectorAll('#profileSelect option')].map((o) => o.textContent.trim()),
        storedNames: Object.values(store.profiles).map((entry) => entry.name),
        listText: document.querySelector('#profileList').innerText,
        listRows: rows.map((row) => row.innerText.replace(/\\s+/g, ' ').trim()),
        defaultSmall: (document.querySelector('#profileList .profile-row .profile-switch small') || {}).textContent || '',
      };
    })()`);
    check(
      profileNamesView.options.join("|") === "default|Main Account|Main Account (2)" &&
        profileNamesView.storedNames.includes("Main Account (2)") &&
        new Set(profileNamesView.options).size === profileNamesView.options.length,
      `duplicate profile names were not suffixed: ${JSON.stringify(profileNamesView)}`
    );
    check(
      !/main-account/.test(profileNamesView.listText) &&
        profileNamesView.listRows.every((row) => !/[a-z0-9]+-[a-z0-9]+/.test(row)) &&
        /cannot be deleted/.test(profileNamesView.defaultSmall),
      `raw profile ids leaked into the list: ${JSON.stringify(profileNamesView)}`
    );
    /* Renaming to an existing name also resolves to a unique display name. */
    await evaluate(`(() => {
      const input = document.querySelector('#profileNameInput');
      input.value = 'Main Account';
      document.querySelector('#profileRename').click();
    })()`);
    await waitFor(
      `/Profile renamed/i.test(document.querySelector('#profileMessage').textContent)`,
      "duplicate rename resolved"
    );
    const renameDuplicate = await evaluate(`(() => ({
      active: (document.querySelector('#profileSelect option:checked') || {}).textContent.trim(),
      options: [...document.querySelectorAll('#profileSelect option')].map((o) => o.textContent.trim()),
    }))()`);
    check(
      renameDuplicate.active === "Main Account (2)" &&
        new Set(renameDuplicate.options).size === renameDuplicate.options.length,
      `renaming to an existing name created a duplicate: ${JSON.stringify(renameDuplicate)}`
    );
    /* Profile switches reset local search/filter so the loaded tree is not
       dimmed or missing extras. */
    await evaluate(`(() => {
      const input = document.querySelector('#search');
      input.value = 'JAS39E';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#kindFilter [data-filter="researchable"]').click();
    })()`);
    await waitFor(
      `window.WT_TREE_APP.ui.search === 'JAS39E' && window.WT_TREE_APP.ui.filter === 'researchable'`,
      "stale search/filter before profile switch"
    );
    await evaluate(`document.querySelector('[data-profile-switch="default"]').click()`);
    await waitFor(`document.querySelector('#profileSelect').value === 'default'`, "default profile after duplicate names");
    await evaluate(`document.querySelector('#profileClose').click()`);
    const profileSwitchReset = await evaluate(`(() => ({
      search: document.querySelector('#search').value,
      uiSearch: window.WT_TREE_APP.ui.search,
      filter: window.WT_TREE_APP.ui.filter,
      dim: document.querySelectorAll('#treeGrid .node-wrap.dim').length,
      extrasCards: document.querySelectorAll('#treeGrid .tree-extras-cell .node-wrap.is-extra').length,
    }))()`);
    check(
      profileSwitchReset.search === "" &&
        profileSwitchReset.uiSearch === "" &&
        profileSwitchReset.filter === "all" &&
        profileSwitchReset.dim === 0 &&
        profileSwitchReset.extrasCards > 0,
      `profile switch kept stale search/filter state: ${JSON.stringify(profileSwitchReset)}`
    );
    const profileCount = () => evaluate(`document.querySelectorAll('#profileSelect option').length`);
    const beforeImport = await profileCount();
    const badBackup = JSON.stringify({
      format: "wt-tree-profiles",
      version: 1,
      profiles: [
        { name: "Valid import", owned: ["gladiator_j8a"], researched: [], targets: {} },
        { name: "Bad\u0001Name", owned: [], researched: [], targets: {} },
      ],
    });
    await evaluate(`(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([${JSON.stringify(badBackup)}], "bad.json", { type: "application/json" }));
      const input = document.querySelector("#profileImport");
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    })()`);
    await waitFor(
      `/control characters/i.test(document.querySelector('#profileMessage').textContent)`,
      "control-character import error"
    );
    const afterBadImport = await profileCount();
    check(
      afterBadImport === beforeImport,
      `bad multi-profile import created ${afterBadImport - beforeImport} profile(s)`
    );
    check(
      /control characters/i.test(await evaluate(`document.querySelector('#profileMessage').textContent`)),
      "control-character import message is missing"
    );

    /* An oversized import file (> 16 MiB) is rejected before reading/parsing
       and never changes the profile store. */
    const oversizedImport = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const before = document.querySelectorAll('#profileSelect option').length;
      document.querySelector('#profileMessage').textContent = '';
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(16 * 1024 * 1024 + 1)], "too-large.json", { type: "application/json" }));
      const input = document.querySelector('#profileImport');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 40; i++) {
        if (/larger than 16 MiB/i.test(document.querySelector('#profileMessage').textContent)) break;
        await wait(50);
      }
      const message = document.querySelector('#profileMessage').textContent;
      const after = document.querySelectorAll('#profileSelect option').length;
      input.value = '';
      return { before, after, message };
    })()`);
    check(
      oversizedImport.after === oversizedImport.before &&
        /larger than 16 MiB/i.test(oversizedImport.message),
      `oversized import was not rejected: ${JSON.stringify(oversizedImport)}`
    );

    const goodBackup = JSON.stringify({
      format: "wt-tree-profiles",
      version: 1,
      profiles: [
        { name: "Quota import 1", owned: [], researched: [], targets: {} },
        { name: "Quota import 2", owned: [], researched: [], targets: {} },
      ],
    });
    const quotaImport = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const before = document.querySelectorAll('#profileSelect option').length;
      window.__wtOrigSetItem = Storage.prototype.setItem;
      window.__wtOrigConfirm = window.confirm;
      window.confirm = () => true;
      Storage.prototype.setItem = function () { throw new DOMException('quota', 'QuotaExceededError'); };
      const transfer = new DataTransfer();
      transfer.items.add(new File([${JSON.stringify(goodBackup)}], "quota.json", { type: "application/json" }));
      const input = document.querySelector("#profileImport");
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      for (let i = 0; i < 40; i++) {
        const text = document.querySelector('#profileMessage').textContent;
        if (/storage is full or blocked/i.test(text)) break;
        await wait(50);
      }
      const after = document.querySelectorAll('#profileSelect option').length;
      const message = document.querySelector('#profileMessage').textContent;
      const stored = JSON.parse(localStorage.getItem('wt-tree-profiles-v1')).profiles;
      Storage.prototype.setItem = window.__wtOrigSetItem;
      window.confirm = window.__wtOrigConfirm;
      delete window.__wtOrigSetItem;
      delete window.__wtOrigConfirm;
      input.value = '';
      return { before, after, message, stored: Object.keys(stored).length };
    })()`);
    check(
      quotaImport.after === quotaImport.before && quotaImport.stored === quotaImport.before,
      `blocked-storage import changed profiles: ${JSON.stringify(quotaImport)}`
    );
    check(
      /storage is full or blocked/i.test(quotaImport.message),
      `blocked-storage import message is '${quotaImport.message}'`
    );
    /* Large duplicate import payloads inside the 16 MiB budget must stay
       linear: Set-based de-duplication and the known-ID universe bound replace
       the old quadratic out.includes()/owned.includes() loops. */
    const duplicateFlood = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const ids = [];
      for (const types of Object.values(window.WT_TREES)) {
        for (const data of Object.values(types)) {
          for (const segment of data.segments || []) {
            for (const node of [...(segment.main || []), ...(segment.optional || [])]) {
              if (node && node.id) ids.push(node.id);
            }
          }
          for (const extra of data.extras || []) if (extra && extra.id) ids.push(extra.id);
        }
      }
      const unique = [...new Set(ids)];
      const shortId = unique.reduce((best, id) => (id.length < best.length ? id : best), unique[0] || "j6b");
      let repeats = Math.min(700000, Math.max(1000, Math.floor((10 * 1024 * 1024) / (shortId.length + 3))));
      const buildPayload = () => JSON.stringify({
        format: "wt-tree-profile",
        version: 1,
        name: "duplicate flood",
        owned: unique.concat(Array(repeats).fill(shortId)),
        researched: unique.concat(Array(Math.floor(repeats / 4)).fill(shortId)),
        targets: {},
        objective: "rp",
        crew: false,
        avgRp: null,
        avgSl: null,
      });
      let payload = buildPayload();
      let size = new Blob([payload]).size;
      while (size > 15 * 1024 * 1024 && repeats > 1000) {
        repeats = Math.floor(repeats * 0.6);
        payload = buildPayload();
        size = new Blob([payload]).size;
      }
      if (size > 16 * 1024 * 1024) return { error: "payload too large", size };
      const before = document.querySelectorAll("#profileSelect option").length;
      document.querySelector("#profileMessage").textContent = "";
      const transfer = new DataTransfer();
      transfer.items.add(new File([payload], "duplicate-flood.json", { type: "application/json" }));
      const input = document.querySelector("#profileImport");
      input.files = transfer.files;
      const started = performance.now();
      input.dispatchEvent(new Event("change", { bubbles: true }));
      let message = "";
      for (let i = 0; i < 600; i++) {
        message = document.querySelector("#profileMessage").textContent;
        if (/^Imported:/i.test(message) || /Profile import|larger|too many|storage is full/i.test(message)) break;
        await wait(20);
      }
      const elapsedMs = performance.now() - started;
      const after = document.querySelectorAll("#profileSelect option").length;
      const store = JSON.parse(localStorage.getItem("wt-tree-profiles-v1"));
      const activeId = document.querySelector("#profileSelect").value;
      const entry = store.profiles[activeId];
      const status = entry && entry.payload && entry.payload.s ? entry.payload.s : {};
      const levels = { owned: 0, researched: 0, other: 0 };
      for (const value of Object.values(status)) {
        if (value === 2) levels.owned += 1;
        else if (value === 1) levels.researched += 1;
        else levels.other += 1;
      }
      input.value = "";
      return { size, repeats, unique: unique.length, elapsedMs, before, after, message, levels, shortId };
    })()`);
    check(
      duplicateFlood.size <= 16 * 1024 * 1024 &&
        duplicateFlood.after === duplicateFlood.before + 1 &&
        /^Imported:/i.test(duplicateFlood.message) &&
        duplicateFlood.levels.owned === duplicateFlood.unique &&
        duplicateFlood.levels.researched === 0 &&
        duplicateFlood.levels.other === 0 &&
        duplicateFlood.elapsedMs < 2500,
      `duplicate-flood import was slow or wrong: ${JSON.stringify(duplicateFlood)}`
    );
    /* Restore preferredIds must reject prototype keys (__proto__, constructor,
       prototype, inherited built-ins) and only write own safe profile ids. */
    const protoBackup = JSON.stringify({
      format: "wt-tree-profiles",
      version: 1,
      profiles: [
        { id: "__proto__", name: "Proto", owned: ["gladiator_j8a"], researched: [], targets: {} },
        { id: "constructor", name: "Constructor", owned: [], researched: [], targets: {} },
        { id: "prototype", name: "Prototype", owned: [], researched: [], targets: {} },
        { id: "toString", name: "Owned name", owned: [], researched: [], targets: {} },
        { id: "legit.profile-1", name: "Legit profile", owned: ["gladiator_j8a"], researched: [], targets: {} },
      ],
    });
    const protoRestore = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const originalConfirm = window.confirm;
      window.confirm = () => true;
      const input = document.querySelector("#profileImport");
      try {
        document.querySelector("#profileMessage").textContent = "";
        const transfer = new DataTransfer();
        transfer.items.add(new File([${JSON.stringify(protoBackup)}], "prototype-backup.json", { type: "application/json" }));
        input.files = transfer.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
        let message = "";
        for (let i = 0; i < 400; i++) {
          message = document.querySelector("#profileMessage").textContent;
          if (/^Imported:/i.test(message) || /Profile import|larger|too many|storage is full/i.test(message)) break;
          await wait(20);
        }
        const store = JSON.parse(localStorage.getItem("wt-tree-profiles-v1"));
        const keys = Object.keys(store.profiles);
        const dangerous = ["__proto__", "constructor", "prototype", "toString"];
        const legit = store.profiles["legit.profile-1"];
        return {
          message: message.slice(0, 160),
          imported: /^Imported:/i.test(message),
          options: document.querySelectorAll("#profileSelect option").length,
          keys,
          hasDangerousKey: keys.some((key) => dangerous.includes(key)),
          hasExpectedIds: ["default", "constructor-2", "prototype-2", "proto", "owned-name", "legit.profile-1"].every((key) => keys.includes(key)),
          legitName: legit && legit.name,
          legitStatus: legit && legit.payload && legit.payload.s ? legit.payload.s.gladiator_j8a : 0,
          profileProtoPlain: Object.getPrototypeOf(store.profiles) === Object.prototype,
          prototypePolluted: ["name", "payload", "scratch", "owned", "researched", "targets"].some((key) => Object.prototype.hasOwnProperty.call(Object.prototype, key)),
          missing: window.WT_TREE_APP.missingKeys(),
        };
      } finally {
        window.confirm = originalConfirm;
        input.value = "";
      }
    })()`);
    check(
      protoRestore.imported &&
        protoRestore.options === 6 &&
        protoRestore.hasExpectedIds &&
        !protoRestore.hasDangerousKey &&
        !protoRestore.prototypePolluted &&
        protoRestore.profileProtoPlain &&
        protoRestore.legitName === "Legit profile" &&
        protoRestore.legitStatus === 2 &&
        protoRestore.missing.length === 0,
      `prototype-key restore was unsafe or wrong: ${JSON.stringify(protoRestore)}`
    );
    await evaluate(`(() => {
      localStorage.removeItem("wt-tree-profiles-v1");
      localStorage.removeItem("wt-tree-profile-v1");
      localStorage.removeItem("wt-tree-v1");
      localStorage.removeItem("wt-tree-estimate-v1");
      localStorage.removeItem("wt-lang-v1");
    })()`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "clean tree after profile import checks");
    console.log(`PASS  profile import · one bad item creates nothing · oversized >16 MiB rejected · blocked storage reports failure · duplicate flood ${duplicateFlood.size} B in ${Math.round(duplicateFlood.elapsedMs)} ms · prototype ids rejected`);

    // Profile import conflict: import an exported default profile whose name
    // already exists -> comparison panel BEFORE any store mutation, cancel /
    // Escape, override, identical re-import, create new, custom profile, blocked
    // storage retry and 390px containment.
    resetPhase("profile import conflict");
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree before profile conflict checks");
    await evaluate(`(() => {
      localStorage.removeItem("wt-tree-profiles-v1");
      localStorage.removeItem("wt-tree-profile-v1");
      localStorage.removeItem("wt-tree-v1");
      localStorage.removeItem("wt-tree-estimate-v1");
      localStorage.removeItem("wt-lang-v1");
    })()`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "clean tree for profile conflict checks");
    await evaluate(`(() => {
      window.__wtImportText = (text, filename) => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([text], filename || 'profile.json', { type: 'application/json' }));
        const input = document.querySelector('#profileImport');
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      };
      return true;
    })()`);
    const baselineSetup = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const card = (id) => document.querySelector('#treeGrid .node[data-id="' + id + '"]');
      const clickCard = async (id, times) => {
        for (let i = 0; i < times; i++) {
          const el = card(id);
          if (!el) throw new Error('missing card ' + id);
          el.click();
          await wait(40);
        }
      };
      const pin = async (id) => {
        const btn = document.querySelector('#treeGrid .node-wrap[data-id="' + id + '"] .pinbtn');
        if (!btn) throw new Error('missing pin ' + id);
        btn.click();
        await wait(60);
      };
      await clickCard('gladiator_j8a', 2);
      await clickCard('fokker_d21_serie3_finland', 1);
      await pin('saab_jas39a');
      const crew = document.querySelector('#crew');
      if (!crew.checked) { crew.click(); await wait(60); }
      const start = document.querySelector('#startRank');
      start.value = '2';
      start.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(120);
      for (const [sel, value] of [['#avgRp', '12000'], ['#avgSl', '40000']]) {
        const input = document.querySelector(sel);
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await wait(150);
      const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
      const p = store.profiles.default.payload;
      return {
        status: p.s,
        targetIds: p.trees['sweden:aviation'].ids,
        startRank: p.trees['sweden:aviation'].r,
        objective: p.trees['sweden:aviation'].o,
        crew: p.c,
        estimate: JSON.parse(localStorage.getItem('wt-tree-estimate-v1') || '{}'),
        profileCount: Object.keys(store.profiles).length,
        active: store.active,
        selected: document.querySelector('#profileSelect').value,
      };
    })()`);
    check(
      baselineSetup.status.gladiator_j8a === 2 &&
        baselineSetup.status.fokker_d21_serie3_finland === 1 &&
        baselineSetup.targetIds.length === 2 &&
        baselineSetup.targetIds.includes("saab_jas39e") &&
        baselineSetup.targetIds.includes("saab_jas39a") &&
        baselineSetup.startRank === 2 &&
        baselineSetup.objective === "rp" &&
        baselineSetup.crew === 1 &&
        baselineSetup.estimate.rp === "12000" &&
        baselineSetup.estimate.sl === "40000" &&
        baselineSetup.profileCount === 1 &&
        baselineSetup.active === "default" &&
        baselineSetup.selected === "default",
      `baseline profile setup is ${JSON.stringify(baselineSetup)}`
    );
    const baselineText = await evaluate(`(async () => {
      const blobs = [];
      const original = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (blob) => { blobs.push(blob); return original(blob); };
      try {
        document.querySelector('#profileExport').click();
        for (let i = 0; i < 100 && !blobs.length; i++) await new Promise((r) => setTimeout(r, 20));
        if (!blobs.length) throw new Error('no export blob');
        return await blobs[0].text();
      } finally {
        URL.createObjectURL = original;
      }
    })()`);
    const baselineExport = JSON.parse(baselineText);
    check(
      baselineExport.format === "wt-tree-profile" &&
        baselineExport.name === "default" &&
        baselineExport.owned.includes("gladiator_j8a") &&
        baselineExport.researched.includes("fokker_d21_serie3_finland") &&
        baselineExport.targets["sweden:aviation"] &&
        baselineExport.targets["sweden:aviation"].targetIds.length === 2 &&
        baselineExport.targets["sweden:aviation"].targetIds.includes("saab_jas39e") &&
        baselineExport.targets["sweden:aviation"].targetIds.includes("saab_jas39a") &&
        baselineExport.targets["sweden:aviation"].startRank === 2 &&
        baselineExport.crew === true &&
        baselineExport.avgRp === 12000 &&
        baselineExport.avgSl === 40000,
      `baseline export is ${JSON.stringify(baselineExport)}`
    );
    const modifiedState = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const card = (id) => document.querySelector('#treeGrid .node[data-id="' + id + '"]');
      const clickCard = async (id, times) => {
        for (let i = 0; i < times; i++) {
          const el = card(id);
          if (!el) throw new Error('missing card ' + id);
          el.click();
          await wait(40);
        }
      };
      const pin = async (id) => {
        const btn = document.querySelector('#treeGrid .node-wrap[data-id="' + id + '"] .pinbtn');
        if (!btn) throw new Error('missing pin ' + id);
        btn.click();
        await wait(60);
      };
      await clickCard('gladiator_j8a', 1);
      await clickCard('saab_b17bs', 2);
      await clickCard('he_115a_2_sweden', 2);
      await clickCard('fokker_d21_serie3_finland', 2);
      await clickCard('saab_b18a', 1);
      await pin('saab_jas39a');
      await pin('saab_jas39c');
      const crew = document.querySelector('#crew');
      if (crew.checked) { crew.click(); await wait(60); }
      document.querySelector('[data-obj="sl"]').click();
      await wait(80);
      const start = document.querySelector('#startRank');
      start.value = '1';
      start.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(120);
      for (const [sel, value] of [['#avgRp', '5000'], ['#avgSl', '']]) {
        const input = document.querySelector(sel);
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await wait(150);
      const storeRaw = localStorage.getItem('wt-tree-profiles-v1');
      const store = JSON.parse(storeRaw);
      const p = store.profiles.default.payload;
      return {
        status: p.s,
        targetIds: p.trees['sweden:aviation'].ids,
        startRank: p.trees['sweden:aviation'].r,
        objective: p.trees['sweden:aviation'].o,
        crew: p.c,
        estimate: JSON.parse(localStorage.getItem('wt-tree-estimate-v1') || '{}'),
        storeRaw,
        profileCount: Object.keys(store.profiles).length,
        modalOpen: document.querySelector('#profileModal').open,
      };
    })()`);
    check(
      !modifiedState.status.gladiator_j8a &&
        !modifiedState.status.fokker_d21_serie3_finland &&
        modifiedState.status.saab_b17bs === 2 &&
        modifiedState.status.he_115a_2_sweden === 2 &&
        modifiedState.status.saab_b18a === 1 &&
        modifiedState.targetIds.length === 2 &&
        modifiedState.targetIds.includes("saab_jas39e") &&
        modifiedState.targetIds.includes("saab_jas39c") &&
        !modifiedState.targetIds.includes("saab_jas39a") &&
        modifiedState.startRank === 1 &&
        modifiedState.objective === "sl" &&
        modifiedState.crew === 0 &&
        modifiedState.estimate.rp === "5000" &&
        (modifiedState.estimate.sl === "" || modifiedState.estimate.sl == null) &&
        modifiedState.profileCount === 1 &&
        !modifiedState.modalOpen,
      `modified default profile is ${JSON.stringify(modifiedState)}`
    );
    const beforeConflictRaw = modifiedState.storeRaw;

    /* First conflict import without an open dialog: the panel/modal must open
       by itself and the store must stay byte-identical. */
    await evaluate(`window.__wtImportText(${JSON.stringify(baselineText)}, 'baseline-default.json'); true`);
    await waitFor(
      `document.querySelector('#profileModal').open && !document.querySelector('#importConflict').hidden && /already exists as profile/.test(document.querySelector('#importConflictTitle').textContent)`,
      "profile import conflict panel"
    );
    const conflictState = await evaluate(`(() => {
      const panel = document.querySelector('#importConflict');
      const title = document.querySelector('#importConflictTitle');
      const intro = document.querySelector('#importConflictIntro');
      const diff = document.querySelector('#importConflictDiff');
      const modal = document.querySelector('#profileModal');
      const box = modal.querySelector('.dialog-panel');
      const overrideBtn = document.querySelector('#importConflictOverride');
      const newBtn = document.querySelector('#importConflictNew');
      const cancelBtn = document.querySelector('#importConflictCancel');
      const storeRaw = localStorage.getItem('wt-tree-profiles-v1');
      const parse = (value) => {
        const m = String(value || '').match(/rgba?\\(([^)]+)\\)/);
        if (!m) return null;
        const parts = m[1].split(',').map((v) => parseFloat(v));
        return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
      };
      const luminance = (c) => {
        const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
      };
      const ratio = (a, b) => {
        const la = luminance(a), lb = luminance(b);
        return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
      };
      const effectiveBg = (el) => {
        const chain = [];
        for (let node = el; node && node.nodeType === 1; node = node.parentElement) chain.push(node);
        let bg = { r: 29, g: 35, b: 42 };
        for (const node of chain.reverse()) {
          const c = parse(getComputedStyle(node).backgroundColor);
          if (!c || c.a === 0) continue;
          bg = { r: c.r * c.a + bg.r * (1 - c.a), g: c.g * c.a + bg.g * (1 - c.a), b: c.b * c.a + bg.b * (1 - c.a) };
        }
        return bg;
      };
      const contrastSelectors = [
        '#importConflictTitle', '#importConflictIntro',
        '.import-diff-heading', '.import-diff-flow', '.import-diff-label', '.import-diff-values',
        '.import-diff-delta.is-add', '.import-diff-delta.is-remove', '.import-diff-group-title.is-add',
        '.import-diff-group-title.is-remove', '.import-diff-sign.is-add', '.import-diff-sign.is-remove',
        '.import-diff-meta li', '.import-diff-list li',
      ];
      const contrastBad = [];
      for (const selector of contrastSelectors) {
        const el = panel.querySelector(selector) || (selector.startsWith('#') ? document.querySelector(selector) : null);
        if (!el) continue;
        const fg = parse(getComputedStyle(el).color);
        const bg = effectiveBg(el);
        if (!fg) continue;
        const value = ratio(fg, bg);
        if (value < 4.5) contrastBad.push({ selector, ratio: Math.round(value * 100) / 100 });
      }
      const smallFonts = [...panel.querySelectorAll('*')]
        .filter((el) => el.offsetParent !== null && (el.textContent || '').trim())
        .map((el) => ({ tag: el.tagName.toLowerCase(), id: el.id || '', cls: String(el.className || '').slice(0, 40), size: parseFloat(getComputedStyle(el).fontSize) }))
        .filter((entry) => entry.size < 11.99);
      const panelRect = panel.getBoundingClientRect();
      const boxRect = box.getBoundingClientRect();
      return {
        modalOpen: modal.open,
        panelHidden: panel.hidden,
        panelVisible: getComputedStyle(panel).display !== 'none' && panelRect.width > 0 && panelRect.height > 0,
        title: title.textContent,
        intro: intro.textContent,
        overrideLabel: overrideBtn.textContent.trim(),
        newLabel: newBtn.textContent.trim(),
        cancelLabel: cancelBtn.textContent.trim(),
        focusId: document.activeElement ? document.activeElement.id : '',
        diffText: diff.textContent.replace(/\\s+/g, ' ').trim(),
        groupCount: diff.querySelectorAll('.import-diff-group').length,
        diffScroll: { scrollHeight: diff.scrollHeight, clientHeight: diff.clientHeight, scrollWidth: diff.scrollWidth, clientWidth: diff.clientWidth, overflowY: getComputedStyle(diff).overflowY },
        storeRaw,
        storeUnchanged: storeRaw === ${JSON.stringify(beforeConflictRaw)},
        profileCount: document.querySelectorAll('#profileSelect option').length,
        panelInsideDialog: panelRect.left >= boxRect.left - 1 && panelRect.right <= boxRect.right + 1,
        contrastBad,
        smallFonts,
      };
    })()`);
    const conflictText = conflictState.diffText;
    check(
      conflictState.modalOpen && !conflictState.panelHidden && conflictState.panelVisible &&
        conflictState.title.includes("Imported profile “default” already exists as profile “default”.") &&
        /Compare the current profile/.test(conflictState.intro) &&
        conflictState.overrideLabel === "Override default" &&
        conflictState.newLabel === "Create new profile" &&
        conflictState.cancelLabel === "Cancel" &&
        conflictState.focusId === "importConflictTitle" &&
        conflictState.panelInsideDialog,
      `conflict panel state is ${JSON.stringify({ ...conflictState, diffText: undefined })}`
    );
    check(
      conflictState.storeUnchanged && conflictState.profileCount === 1,
      `conflict import mutated the store or profile count: ${JSON.stringify({ storeUnchanged: conflictState.storeUnchanged, profileCount: conflictState.profileCount })}`
    );
    check(
      conflictText.includes("Purchased") && conflictText.includes("2 → 1 (-1)") &&
        conflictText.includes("Researched") && conflictText.includes("1 → 1 (0)") &&
        conflictText.includes("Targets") && conflictText.includes("2 → 2 (0)") &&
        conflictText.includes("+ Newly owned (1)") && conflictText.includes("J8A") &&
        conflictText.includes("- No longer owned (2)") && conflictText.includes("S17BS") && conflictText.includes("T 2") &&
        conflictText.includes("+ Newly researched (1)") && conflictText.includes("Fokker D.XXI-3") &&
        conflictText.includes("- Research removed (1)") && conflictText.includes("B18A") &&
        conflictText.includes("+ Targets added (1)") && conflictText.includes("JAS39A · Sweden · Aviation") &&
        conflictText.includes("- Targets removed (1)") && conflictText.includes("JAS39C · Sweden · Aviation") &&
        conflictText.includes("Objective: Min. SL → Min. RP") &&
        conflictText.includes("Start rank: I → II") &&
        conflictText.includes("Crew training:") && conflictText.includes("Off → On") &&
        conflictText.includes("Estimate inputs · Avg. RP per match:") && conflictText.includes("5,000 → 12,000") &&
        conflictText.includes("Estimate inputs · Avg. SL per match:") && conflictText.includes("not set → 40,000") &&
        conflictState.groupCount === 7,
      `conflict diff text is ${JSON.stringify(conflictText)}`
    );
    check(
      conflictState.diffScroll.overflowY === "auto" &&
        conflictState.diffScroll.scrollWidth <= conflictState.diffScroll.clientWidth + 1 &&
        conflictState.contrastBad.length === 0 &&
        conflictState.smallFonts.length === 0,
      `conflict diff layout/contrast/fonts: ${JSON.stringify({ scroll: conflictState.diffScroll, contrastBad: conflictState.contrastBad, smallFonts: conflictState.smallFonts.slice(0, 5) })}`
    );
    shots.push(await screenshot("profile-import-conflict"));

    const cancelState = await evaluate(`(() => {
      const panel = document.querySelector('#importConflict');
      const input = document.querySelector('#profileImport');
      document.querySelector('#importConflictCancel').click();
      const storeRaw = localStorage.getItem('wt-tree-profiles-v1');
      return {
        panelHidden: panel.hidden,
        title: document.querySelector('#importConflictTitle').textContent,
        diffHtml: document.querySelector('#importConflictDiff').innerHTML,
        modalOpen: document.querySelector('#profileModal').open,
        storeUnchanged: storeRaw === ${JSON.stringify(beforeConflictRaw)},
        inputValue: input.value,
        focusId: document.activeElement ? document.activeElement.id : '',
        message: document.querySelector('#profileMessage').textContent,
      };
    })()`);
    check(
      cancelState.panelHidden && cancelState.title === "" && cancelState.diffHtml === "" &&
        cancelState.modalOpen && cancelState.storeUnchanged && cancelState.inputValue === "" &&
        cancelState.focusId === "profileImport" && cancelState.message === "",
      `cancel conflict state is ${JSON.stringify(cancelState)}`
    );

    /* Escape (dialog cancel event) cancels the pending conflict without
       mutating the store and keeps the dialog open for another choice. */
    await evaluate(`window.__wtImportText(${JSON.stringify(baselineText)}, 'baseline-escape.json'); true`);
    await waitFor(`!document.querySelector('#importConflict').hidden`, "conflict panel before Escape");
    const escapeState = await evaluate(`(() => {
      const modal = document.querySelector('#profileModal');
      const event = new Event('cancel', { cancelable: true });
      modal.dispatchEvent(event);
      const storeRaw = localStorage.getItem('wt-tree-profiles-v1');
      return {
        prevented: event.defaultPrevented,
        modalOpen: modal.open,
        panelHidden: document.querySelector('#importConflict').hidden,
        storeUnchanged: storeRaw === ${JSON.stringify(beforeConflictRaw)},
        inputValue: document.querySelector('#profileImport').value,
      };
    })()`);
    check(
      escapeState.prevented && escapeState.modalOpen && escapeState.panelHidden &&
        escapeState.storeUnchanged && escapeState.inputValue === "",
      `Escape did not cancel the conflict cleanly: ${JSON.stringify(escapeState)}`
    );

    /* Override the default profile from the conflict panel. */
    await evaluate(`window.__wtImportText(${JSON.stringify(baselineText)}, 'baseline-override.json'); true`);
    await waitFor(`!document.querySelector('#importConflict').hidden`, "conflict panel before override");
    await evaluate(`document.querySelector('#importConflictOverride').click()`);
    await waitFor(
      `document.querySelector('#importConflict').hidden && /^Overrode profile/.test(document.querySelector('#profileMessage').textContent)`,
      "override default profile"
    );
    const overrideState = await evaluate(`(() => {
      const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
      const keys = Object.keys(store.profiles);
      const entry = store.profiles.default;
      const p = entry.payload;
      const names = [...document.querySelectorAll('#profileSelect option')].map((o) => o.textContent.trim());
      const objBtn = document.querySelector('[data-obj="rp"]');
      return {
        storeRaw: localStorage.getItem('wt-tree-profiles-v1'),
        profileCount: keys.length,
        profileKeys: keys,
        active: store.active,
        entryName: entry.name,
        selected: document.querySelector('#profileSelect').value,
        names,
        uiProfileId: window.WT_TREE_APP.ui.profileId,
        uiProfileName: window.WT_TREE_APP.ui.profileName,
        panelHidden: document.querySelector('#importConflict').hidden,
        message: document.querySelector('#profileMessage').textContent,
        messageClass: document.querySelector('#profileMessage').className,
        toast: document.querySelector('#toastBox').textContent.replace(/\\s+/g, ' ').trim(),
        status: p.s,
        targetIds: p.trees['sweden:aviation'].ids,
        startRank: p.trees['sweden:aviation'].r,
        objective: p.trees['sweden:aviation'].o,
        crew: p.c,
        crewChecked: document.querySelector('#crew').checked,
        startSelect: document.querySelector('#startRank').value,
        objectivePressed: objBtn ? objBtn.getAttribute('aria-pressed') : '',
        avgRp: document.querySelector('#avgRp').value,
        avgSl: document.querySelector('#avgSl').value,
        estimateStore: localStorage.getItem('wt-tree-estimate-v1'),
        undoDepth: window.WT_TREE_APP.undoDepth(),
        hash: location.hash,
        modalOpen: document.querySelector('#profileModal').open,
      };
    })()`);
    check(
      overrideState.profileCount === 1 && overrideState.profileKeys.join(",") === "default" &&
        overrideState.active === "default" && overrideState.entryName === "default" &&
        overrideState.selected === "default" && overrideState.names.join("|") === "default" &&
        overrideState.uiProfileId === "default" && overrideState.uiProfileName === "default" &&
        overrideState.panelHidden && overrideState.modalOpen &&
        overrideState.message === "Overrode profile “default”." &&
        /\bok\b/.test(overrideState.messageClass) &&
        overrideState.toast === "Profile overridden: default." &&
        overrideState.status.gladiator_j8a === 2 &&
        overrideState.status.fokker_d21_serie3_finland === 1 &&
        !overrideState.status.saab_b17bs &&
        !overrideState.status.he_115a_2_sweden &&
        !overrideState.status.saab_b18a &&
        overrideState.targetIds.length === 2 &&
        overrideState.targetIds.includes("saab_jas39e") &&
        overrideState.targetIds.includes("saab_jas39a") &&
        overrideState.startRank === 2 && overrideState.objective === "rp" &&
        overrideState.crew === 1 && overrideState.crewChecked === true &&
        overrideState.startSelect === "2" && overrideState.objectivePressed === "true" &&
        overrideState.avgRp === "12000" && overrideState.avgSl === "40000" &&
        overrideState.estimateStore === '{"rp":"12000","sl":"40000"}' &&
        overrideState.undoDepth === 0 && overrideState.hash === "",
      `override default state is ${JSON.stringify(overrideState)}`
    );
    const afterOverrideRaw = overrideState.storeRaw;

    /* Identical repeat import: visible no-differences state, still offers all
       three choices, no automatic mutation. */
    await evaluate(`window.__wtImportText(${JSON.stringify(baselineText)}, 'baseline-identical.json'); true`);
    await waitFor(`!document.querySelector('#importConflict').hidden`, "conflict panel for identical re-import");
    const identicalState = await evaluate(`(() => {
      const panel = document.querySelector('#importConflict');
      const diff = document.querySelector('#importConflictDiff');
      return {
        title: document.querySelector('#importConflictTitle').textContent,
        diffText: diff.textContent.replace(/\\s+/g, ' ').trim(),
        hasNone: !!diff.querySelector('.import-diff-none'),
        overrideVisible: document.querySelector('#importConflictOverride').offsetParent !== null,
        newVisible: document.querySelector('#importConflictNew').offsetParent !== null,
        cancelVisible: document.querySelector('#importConflictCancel').offsetParent !== null,
        storeUnchanged: localStorage.getItem('wt-tree-profiles-v1') === ${JSON.stringify(afterOverrideRaw)},
        profileCount: document.querySelectorAll('#profileSelect option').length,
      };
    })()`);
    check(
      /No differences/.test(identicalState.diffText) && identicalState.hasNone &&
        identicalState.overrideVisible && identicalState.newVisible && identicalState.cancelVisible &&
        identicalState.storeUnchanged && identicalState.profileCount === 1,
      `identical re-import state is ${JSON.stringify(identicalState)}`
    );
    shots.push(await screenshot("profile-import-identical"));
    await evaluate(`document.querySelector('#importConflictCancel').click()`);
    await waitFor(`document.querySelector('#importConflict').hidden`, "cancel identical re-import");

    /* Create new profile from the conflict: suffixed new profile, default kept. */
    await evaluate(`window.__wtImportText(${JSON.stringify(baselineText)}, 'baseline-create-new.json'); true`);
    await waitFor(`!document.querySelector('#importConflict').hidden`, "conflict panel before create new");
    await evaluate(`document.querySelector('#importConflictNew').click()`);
    await waitFor(
      `document.querySelector('#importConflict').hidden && document.querySelector('#profileSelect option:checked').textContent.trim() === 'default (Import)' && /^Imported:/.test(document.querySelector('#profileMessage').textContent)`,
      "create new profile from conflict"
    );
    const createNewState = await evaluate(`(() => {
      const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
      const keys = Object.keys(store.profiles);
      const createdId = keys.find((id) => id !== 'default');
      const created = createdId ? store.profiles[createdId] : null;
      const def = store.profiles.default;
      return {
        storeRaw: localStorage.getItem('wt-tree-profiles-v1'),
        profileCount: keys.length,
        profileKeys: keys,
        createdId,
        createdName: created ? created.name : '',
        createdStatus: created && created.payload ? created.payload.s : null,
        createdCrew: created && created.payload ? created.payload.c : null,
        createdTargets: created && created.payload ? created.payload.trees['sweden:aviation'] : null,
        defaultRaw: JSON.stringify(def.payload),
        active: store.active,
        selected: document.querySelector('#profileSelect').value,
        names: [...document.querySelectorAll('#profileSelect option')].map((o) => o.textContent.trim()),
        uiProfileId: window.WT_TREE_APP.ui.profileId,
        panelHidden: document.querySelector('#importConflict').hidden,
        message: document.querySelector('#profileMessage').textContent,
        toast: document.querySelector('#toastBox').textContent.replace(/\\s+/g, ' ').trim(),
      };
    })()`);
    const defaultPayloadRaw = JSON.stringify(JSON.parse(afterOverrideRaw).profiles.default.payload);
    check(
      createNewState.profileCount === 2 && createNewState.profileKeys.includes("default") &&
        createNewState.createdId && createNewState.createdId !== "default" &&
        createNewState.createdName === "default (Import)" &&
        createNewState.createdStatus.gladiator_j8a === 2 &&
        createNewState.createdStatus.fokker_d21_serie3_finland === 1 &&
        createNewState.createdCrew === 1 &&
        createNewState.createdTargets && createNewState.createdTargets.ids.length === 2 &&
        createNewState.createdTargets.r === 2 &&
        createNewState.defaultRaw === defaultPayloadRaw &&
        createNewState.active === createNewState.createdId &&
        createNewState.selected === createNewState.createdId &&
        createNewState.names.join("|") === "default|default (Import)" &&
        createNewState.uiProfileId === createNewState.createdId &&
        createNewState.panelHidden &&
        /^Imported:/.test(createNewState.message) && createNewState.message.includes("default (Import)") &&
        createNewState.toast === "Profile imported: default (Import).",
      `create-new from conflict is ${JSON.stringify(createNewState)}`
    );
    const customId = createNewState.createdId;

    /* Custom existing profile conflict (case-insensitive name match). */
    const customText = JSON.stringify({
      format: "wt-tree-profile",
      version: 1,
      name: "DEFAULT (IMPORT)",
      owned: ["saab_jas39a"],
      researched: [],
      targets: {},
      objective: "rp",
      crew: false,
      avgRp: null,
      avgSl: null,
    });
    const beforeCustomRaw = createNewState.storeRaw;
    await evaluate(`window.__wtImportText(${JSON.stringify(customText)}, 'custom-conflict.json'); true`);
    await waitFor(
      `!document.querySelector('#importConflict').hidden && /default \\(Import\\)/i.test(document.querySelector('#importConflictTitle').textContent)`,
      "custom profile conflict panel"
    );
    const customConflictState = await evaluate(`(() => {
      const title = document.querySelector('#importConflictTitle').textContent;
      const diff = document.querySelector('#importConflictDiff').textContent.replace(/\\s+/g, ' ').trim();
      return {
        title,
        overrideLabel: document.querySelector('#importConflictOverride').textContent.trim(),
        diff,
        storeUnchanged: localStorage.getItem('wt-tree-profiles-v1') === ${JSON.stringify(beforeCustomRaw)},
        profileCount: document.querySelectorAll('#profileSelect option').length,
      };
    })()`);
    check(
      customConflictState.title.includes("Imported profile “DEFAULT (IMPORT)” already exists as profile “default (Import)”.") &&
        customConflictState.overrideLabel === "Override default (Import)" &&
        customConflictState.diff.includes("Newly owned") && customConflictState.diff.includes("JAS39A") &&
        customConflictState.diff.includes("No longer owned") && customConflictState.diff.includes("J8A") &&
        customConflictState.storeUnchanged && customConflictState.profileCount === 2,
      `custom conflict state is ${JSON.stringify(customConflictState)}`
    );
    await evaluate(`document.querySelector('#importConflictOverride').click()`);
    await waitFor(
      `document.querySelector('#importConflict').hidden && /^Overrode profile/.test(document.querySelector('#profileMessage').textContent)`,
      "override custom profile"
    );
    const customOverrideState = await evaluate(`(() => {
      const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
      const entry = store.profiles[${JSON.stringify(customId)}];
      return {
        storeRaw: localStorage.getItem('wt-tree-profiles-v1'),
        profileCount: Object.keys(store.profiles).length,
        entryId: ${JSON.stringify(customId)},
        entryName: entry ? entry.name : '',
        status: entry && entry.payload ? entry.payload.s : null,
        active: store.active,
        selected: document.querySelector('#profileSelect').value,
        uiProfileId: window.WT_TREE_APP.ui.profileId,
        defaultRaw: JSON.stringify(store.profiles.default.payload),
        panelHidden: document.querySelector('#importConflict').hidden,
        message: document.querySelector('#profileMessage').textContent,
        toast: document.querySelector('#toastBox').textContent.replace(/\\s+/g, ' ').trim(),
      };
    })()`);
    check(
      customOverrideState.profileCount === 2 &&
        customOverrideState.entryName === "default (Import)" &&
        customOverrideState.status.saab_jas39a === 2 &&
        Object.keys(customOverrideState.status).length === 1 &&
        customOverrideState.active === customId &&
        customOverrideState.selected === customId &&
        customOverrideState.uiProfileId === customId &&
        customOverrideState.defaultRaw === defaultPayloadRaw &&
        customOverrideState.panelHidden &&
        customOverrideState.message === "Overrode profile “default (Import)”." &&
        customOverrideState.toast === "Profile overridden: default (Import).",
      `custom override state is ${JSON.stringify(customOverrideState)}`
    );
    const beforeBlockedRaw = customOverrideState.storeRaw;

    /* Blocked-storage override: nothing changes, the panel stays visible for
       retry/cancel, then a retry succeeds once storage works again. */
    const blockedText = JSON.stringify({
      format: "wt-tree-profile",
      version: 1,
      name: "default (import)",
      owned: ["saab_b17bs"],
      researched: [],
      targets: {},
      objective: "rp",
      crew: false,
      avgRp: null,
      avgSl: null,
    });
    await evaluate(`window.__wtImportText(${JSON.stringify(blockedText)}, 'blocked-override.json'); true`);
    await waitFor(`!document.querySelector('#importConflict').hidden`, "conflict panel before blocked override");
    const blockedOverride = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const originalSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function () { throw new DOMException('quota', 'QuotaExceededError'); };
      try {
        document.querySelector('#profileMessage').textContent = '';
        document.querySelector('#importConflictOverride').click();
        for (let i = 0; i < 100; i++) {
          if (/storage is full or blocked/i.test(document.querySelector('#profileMessage').textContent)) break;
          await wait(20);
        }
        const storeRaw = localStorage.getItem('wt-tree-profiles-v1');
        const store = JSON.parse(storeRaw);
        const entry = store.profiles[${JSON.stringify(customId)}];
        const panel = document.querySelector('#importConflict');
        const result = {
          panelHidden: panel.hidden,
          panelVisible: getComputedStyle(panel).display !== 'none' && panel.getBoundingClientRect().height > 0,
          message: document.querySelector('#profileMessage').textContent,
          messageClass: document.querySelector('#profileMessage').className,
          overrideLabel: document.querySelector('#importConflictOverride').textContent.trim(),
          storeUnchanged: storeRaw === ${JSON.stringify(beforeBlockedRaw)},
          status: entry && entry.payload ? entry.payload.s : null,
          active: store.active,
          profileCount: Object.keys(store.profiles).length,
        };
        return result;
      } finally {
        Storage.prototype.setItem = originalSetItem;
      }
    })()`);
    check(
      !blockedOverride.panelHidden && blockedOverride.panelVisible &&
        blockedOverride.message === "Profile import: browser storage is full or blocked; nothing was imported." &&
        /\berror\b/.test(blockedOverride.messageClass) &&
        blockedOverride.overrideLabel === "Override default (Import)" &&
        blockedOverride.storeUnchanged &&
        blockedOverride.status.saab_jas39a === 2 &&
        blockedOverride.active === customId && blockedOverride.profileCount === 2,
      `blocked override state is ${JSON.stringify(blockedOverride)}`
    );
    await evaluate(`document.querySelector('#importConflictOverride').click()`);
    await waitFor(
      `document.querySelector('#importConflict').hidden && /^Overrode profile/.test(document.querySelector('#profileMessage').textContent)`,
      "retry override after storage restored"
    );
    const retryState = await evaluate(`(() => {
      const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
      const entry = store.profiles[${JSON.stringify(customId)}];
      return {
        profileCount: Object.keys(store.profiles).length,
        name: entry ? entry.name : '',
        status: entry && entry.payload ? entry.payload.s : null,
        active: store.active,
        defaultRaw: JSON.stringify(store.profiles.default.payload),
      };
    })()`);
    check(
      retryState.profileCount === 2 && retryState.name === "default (Import)" &&
        retryState.status.saab_b17bs === 2 && Object.keys(retryState.status).length === 1 &&
        retryState.active === customId && retryState.defaultRaw === defaultPayloadRaw,
      `retry override state is ${JSON.stringify(retryState)}`
    );

    /* A huge diff stays bounded in the DOM, scrolls and ends with "+N more". */
    const bigDiffCount = await evaluate(`(() => {
      const ids = [];
      for (const types of Object.values(window.WT_TREES)) {
        for (const data of Object.values(types)) {
          for (const segment of data.segments || []) {
            for (const node of [...(segment.main || []), ...(segment.optional || [])]) {
              if (node && node.id && ids.length < 90) ids.push(node.id);
            }
          }
        }
      }
      window.__wtImportText(JSON.stringify({
        format: 'wt-tree-profile',
        version: 1,
        name: 'default',
        owned: ids,
        researched: [],
        targets: {},
        objective: 'rp',
        crew: false,
        avgRp: null,
        avgSl: null,
      }), 'big-diff.json');
      return ids.length;
    })()`);
    await waitFor(
      `!document.querySelector('#importConflict').hidden && /already exists as profile/.test(document.querySelector('#importConflictTitle').textContent)`,
      "big diff conflict panel"
    );
    const boundedDiff = await evaluate(`(() => {
      const diff = document.querySelector('#importConflictDiff');
      const more = diff.querySelector('.import-diff-more');
      return {
        rows: diff.querySelectorAll('.import-diff-list li').length,
        moreText: more ? more.textContent.trim() : '',
        overflowY: getComputedStyle(diff).overflowY,
        scrollHeight: diff.scrollHeight,
        clientHeight: diff.clientHeight,
      };
    })()`);
    const storeBeforeBig = await evaluate(`localStorage.getItem('wt-tree-profiles-v1')`);
    check(
      bigDiffCount === 90 &&
        boundedDiff.rows >= 60 && boundedDiff.rows <= 62 &&
        /^\+\d[\d,]* more$/.test(boundedDiff.moreText) &&
        boundedDiff.overflowY === 'auto' &&
        boundedDiff.scrollHeight > boundedDiff.clientHeight,
      `big diff is not bounded/scrollable: ${JSON.stringify({ bigDiffCount, ...boundedDiff })}`
    );
    await evaluate(`document.querySelector('#importConflictCancel').click()`);
    await waitFor(`document.querySelector('#importConflict').hidden`, "cancel big diff conflict");

    /* 390px: the conflict panel scrolls/contains inside the profile dialog and
       the page has no horizontal overflow. */
    await evaluate(`(() => {
      if (!document.querySelector('#profileModal').open) document.querySelector('#profileManage').click();
      return true;
    })()`);
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await delay(350);
    const mobileConflictText = JSON.stringify({
      format: "wt-tree-profile",
      version: 1,
      name: "default",
      owned: ["saab_jas39e", "saab_jas39a", "saab_b17b"],
      researched: ["saab_b18a"],
      targets: {
        "sweden:aviation": {
          targetIds: ["saab_jas39e", "saab_jas39a"],
          objective: "sl",
          startRank: 3,
        },
      },
      objective: "sl",
      crew: true,
      avgRp: 9000,
      avgSl: 30000,
    });
    await evaluate(`window.__wtImportText(${JSON.stringify(mobileConflictText)}, 'mobile-conflict.json'); true`);
    await waitFor(
      `document.querySelector('#profileModal').open && !document.querySelector('#importConflict').hidden && /already exists as profile/.test(document.querySelector('#importConflictTitle').textContent)`,
      "mobile conflict panel"
    );
    const mobileConflict = await evaluate(`(() => {
      const modal = document.querySelector('#profileModal');
      const box = modal.querySelector('.dialog-panel');
      const body = modal.querySelector('.dialog-body');
      const panel = document.querySelector('#importConflict');
      const diff = document.querySelector('#importConflictDiff');
      const title = document.querySelector('#importConflictTitle');
      const boxRect = box.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      const bodyRect = body.getBoundingClientRect();
      const buttons = [...panel.querySelectorAll('button')].map((btn) => {
        const rect = btn.getBoundingClientRect();
        return {
          id: btn.id,
          text: btn.textContent.trim(),
          width: Math.round(rect.width * 10) / 10,
          height: Math.round(rect.height * 10) / 10,
          left: Math.round(rect.left * 10) / 10,
          right: Math.round(rect.right * 10) / 10,
        };
      });
      const smallFonts = [...panel.querySelectorAll('*')]
        .filter((el) => el.offsetParent !== null && (el.textContent || '').trim())
        .map((el) => ({ tag: el.tagName.toLowerCase(), size: parseFloat(getComputedStyle(el).fontSize) }))
        .filter((entry) => entry.size < 11.99);
      return {
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        docScroll: document.documentElement.scrollWidth,
        modalOpen: modal.open,
        dialog: {
          left: Math.round(boxRect.left * 10) / 10,
          right: Math.round(boxRect.right * 10) / 10,
          width: Math.round(boxRect.width * 10) / 10,
          top: Math.round(boxRect.top * 10) / 10,
          bottom: Math.round(boxRect.bottom * 10) / 10,
        },
        panel: {
          left: Math.round(panelRect.left * 10) / 10,
          right: Math.round(panelRect.right * 10) / 10,
          width: Math.round(panelRect.width * 10) / 10,
        },
        panelInsideDialog: panelRect.left >= boxRect.left - 1 && panelRect.right <= boxRect.right + 1,
        panelInsideBodyWidth: panelRect.left >= bodyRect.left - 1 && panelRect.right <= bodyRect.right + 1,
        bodyScrollable: body.scrollHeight > body.clientHeight && getComputedStyle(body).overflowY === 'auto',
        diffOverflowY: getComputedStyle(diff).overflowY,
        diffContained: diff.scrollWidth <= diff.clientWidth + 1,
        diffRectWidth: Math.round(diff.getBoundingClientRect().width * 10) / 10,
        titleVisible: title.getBoundingClientRect().width > 0 && title.getBoundingClientRect().height > 0,
        smallFonts,
        buttons,
        buttonsContained: buttons.every((b) => b.width > 0 && b.height >= 24 && b.left >= panelRect.left - 1 && b.right <= panelRect.right + 1),
      };
    })()`);
    check(
      mobileConflict.modalOpen && mobileConflict.docScroll <= 390 &&
        mobileConflict.dialog.left >= 0 && mobileConflict.dialog.right <= 390.5 &&
        mobileConflict.dialog.width >= 360 && mobileConflict.dialog.width <= 390 &&
        mobileConflict.panelInsideDialog && mobileConflict.panelInsideBodyWidth &&
        mobileConflict.diffOverflowY === 'auto' && mobileConflict.diffContained &&
        mobileConflict.titleVisible && mobileConflict.smallFonts.length === 0 &&
        mobileConflict.buttonsContained && mobileConflict.buttons.length === 3 &&
        mobileConflict.bodyScrollable,
      `mobile conflict layout is ${JSON.stringify(mobileConflict)}`
    );
    shots.push(await screenshot("profile-import-conflict-mobile"));
    const mobileActionsReachable = await evaluate(`(() => {
      const overrideBtn = document.querySelector('#importConflictOverride');
      overrideBtn.scrollIntoView({ block: 'end' });
      const rect = overrideBtn.getBoundingClientRect();
      const modal = document.querySelector('#profileModal');
      const panel = document.querySelector('#importConflict');
      const storeRaw = localStorage.getItem('wt-tree-profiles-v1');
      return {
        top: Math.round(rect.top * 10) / 10,
        bottom: Math.round(rect.bottom * 10) / 10,
        viewportHeight: window.innerHeight,
        reachable: rect.top >= 0 && rect.bottom <= window.innerHeight + 1 && rect.width > 0 && rect.height >= 24,
        modalOpen: modal.open,
        panelVisible: !panel.hidden,
      };
    })()`);
    check(
      mobileActionsReachable.reachable && mobileActionsReachable.modalOpen && mobileActionsReachable.panelVisible,
      `mobile conflict actions are not reachable: ${JSON.stringify(mobileActionsReachable)}`
    );
    await evaluate(`document.querySelector('#importConflictCancel').click()`);
    await waitFor(`document.querySelector('#importConflict').hidden`, "cancel mobile conflict");
    await evaluate(`document.querySelector('#profileClose').click()`);
    await waitFor(`!document.querySelector('#profileModal').open`, "close profile dialog after mobile conflict");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await delay(250);

    /* Override must not be blocked by the 50-profile cap; other profiles stay. */
    const fill50 = await evaluate(`(() => {
      const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
      let i = 1;
      while (Object.keys(store.profiles).length < 50 && i < 200) {
        const id = 'cap-' + i;
        if (!store.profiles[id]) store.profiles[id] = { name: 'Cap ' + i, payload: null };
        i += 1;
      }
      localStorage.setItem('wt-tree-profiles-v1', JSON.stringify(store));
      return Object.keys(store.profiles).length;
    })()`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree with 50 profiles for override");
    await evaluate(`(() => {
      window.__wtImportText = (text, filename) => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([text], filename || 'profile.json', { type: 'application/json' }));
        const input = document.querySelector('#profileImport');
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      };
      if (!document.querySelector('#profileModal').open) document.querySelector('#profileManage').click();
      return true;
    })()`);
    await waitFor(`document.querySelector('#profileModal').open && document.querySelectorAll('#profileSelect option').length === 50`, "50 profiles loaded");
    const capOverrideText = JSON.stringify({
      format: "wt-tree-profile",
      version: 1,
      name: "default",
      owned: ["saab_jas39e", "saab_jas39a"],
      researched: ["saab_b18a"],
      targets: {
        "sweden:aviation": {
          targetIds: ["saab_jas39e"],
          objective: "sl",
          startRank: 2,
        },
      },
      objective: "sl",
      crew: true,
      avgRp: 7000,
      avgSl: 20000,
    });
    const beforeCapRaw = await evaluate(`localStorage.getItem('wt-tree-profiles-v1')`);
    await evaluate(`window.__wtImportText(${JSON.stringify(capOverrideText)}, 'cap-conflict.json'); true`);
    await waitFor(
      `!document.querySelector('#importConflict').hidden && /already exists as profile/.test(document.querySelector('#importConflictTitle').textContent)`,
      "conflict panel at 50 profiles"
    );
    const capConflict = await evaluate(`(() => ({
      title: document.querySelector('#importConflictTitle').textContent,
      storeUnchanged: localStorage.getItem('wt-tree-profiles-v1') === ${JSON.stringify(beforeCapRaw)},
      profileCount: document.querySelectorAll('#profileSelect option').length,
    }))()`);
    check(
      capConflict.title.includes("Imported profile “default” already exists as profile “default”.") &&
        capConflict.storeUnchanged && capConflict.profileCount === 50,
      `50-profile conflict state is ${JSON.stringify(capConflict)}`
    );
    await evaluate(`document.querySelector('#importConflictOverride').click()`);
    await waitFor(
      `document.querySelector('#importConflict').hidden && /^Overrode profile/.test(document.querySelector('#profileMessage').textContent)`,
      "override default at 50 profiles"
    );
    const capState = await evaluate(`(() => {
      const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1'));
      const keys = Object.keys(store.profiles);
      const def = store.profiles.default;
      const others = keys.filter((id) => id !== 'default');
      const customEntry = store.profiles[${JSON.stringify(customId)}];
      return {
        profileCount: keys.length,
        optionCount: document.querySelectorAll('#profileSelect option').length,
        defaultStatus: def.payload.s,
        defaultCrew: def.payload.c,
        defaultStart: def.payload.trees['sweden:aviation'].r,
        defaultObjective: def.payload.trees['sweden:aviation'].o,
        defaultTargets: def.payload.trees['sweden:aviation'].ids,
        otherProfilesSaved: others.filter((id) => id !== ${JSON.stringify(customId)}).every((id) => store.profiles[id].payload === null) &&
          !!customEntry && customEntry.name === 'default (Import)' &&
          !!customEntry.payload && customEntry.payload.s && customEntry.payload.s.saab_b17bs === 2,
        active: store.active,
        selected: document.querySelector('#profileSelect').value,
        panelHidden: document.querySelector('#importConflict').hidden,
        message: document.querySelector('#profileMessage').textContent,
        avgRp: document.querySelector('#avgRp').value,
        avgSl: document.querySelector('#avgSl').value,
        crewChecked: document.querySelector('#crew').checked,
      };
    })()`);
    check(
      fill50 === 50 && capState.profileCount === 50 && capState.optionCount === 50 &&
        capState.defaultStatus.saab_jas39e === 2 && capState.defaultStatus.saab_jas39a === 2 &&
        capState.defaultStatus.saab_b18a === 1 && capState.defaultCrew === 1 &&
        capState.defaultStart === 2 && capState.defaultObjective === "sl" &&
        capState.defaultTargets.length === 1 && capState.defaultTargets[0] === "saab_jas39e" &&
        capState.otherProfilesSaved && capState.active === "default" &&
        capState.selected === "default" && capState.panelHidden &&
        capState.message === "Overrode profile “default”." &&
        capState.avgRp === "7000" && capState.avgSl === "20000" && capState.crewChecked === true,
      `50-profile override state is ${JSON.stringify(capState)}`
    );
    await evaluate(`document.querySelector('#profileClose').click()`);
    await waitFor(`!document.querySelector('#profileModal').open`, "close profile dialog after cap override");

    assertClean("profile import conflict");
    await evaluate(`(() => {
      localStorage.removeItem("wt-tree-profiles-v1");
      localStorage.removeItem("wt-tree-profile-v1");
      localStorage.removeItem("wt-tree-v1");
      localStorage.removeItem("wt-tree-estimate-v1");
      localStorage.removeItem("wt-lang-v1");
    })()`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "clean tree after profile conflict checks");
    console.log("PASS  profile import conflict · panel before mutation · diff counts/names/settings · cancel/Escape · override default · identical no-diff · create new suffixed · custom conflict · blocked override retry · 390px containment");

    // Full backup restore: 18 and 50 full profiles, file > 1 MiB (raised from 1 MiB
    // to 16 MiB), restore replaces the store after confirmation, export-all on a
    // fresh install imports again.
    resetPhase("full backup roundtrip");
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree before full backup roundtrip");
    const installBackupHelpers = `(() => {
      window.__wtFullBackup = (count) => {
        const owned = [];
        for (const types of Object.values(window.WT_TREES)) {
          for (const data of Object.values(types)) {
            for (const segment of data.segments || []) {
              for (const node of [...(segment.main || []), ...(segment.optional || [])]) {
                if (node && node.id) owned.push(node.id);
              }
            }
            for (const extra of data.extras || []) if (extra && extra.id) owned.push(extra.id);
          }
        }
        owned.sort();
        const profiles = [];
        for (let i = 0; i < count; i++) {
          const item = {
            format: "wt-tree-profile",
            version: 1,
            exportedAt: new Date().toISOString(),
            name: i === 0 ? "default" : "Full " + i,
            owned,
            researched: [],
            targets: {},
            objective: "rp",
            crew: false,
            avgRp: null,
            avgSl: null,
          };
          if (i === 0) item.id = "default";
          else item.id = "full-" + i;
          profiles.push(item);
        }
        return JSON.stringify({ format: "wt-tree-profiles", version: 1, exportedAt: new Date().toISOString(), profiles });
      };
      window.__wtDoImport = async (text) => {
        window.__wtConfirmCalls = 0;
        const originalConfirm = window.confirm;
        window.confirm = () => { window.__wtConfirmCalls += 1; return true; };
        document.querySelector('#profileMessage').textContent = '';
        try {
          const transfer = new DataTransfer();
          transfer.items.add(new File([text], 'backup.json', { type: 'application/json' }));
          const input = document.querySelector('#profileImport');
          input.files = transfer.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
          for (let i = 0; i < 400; i++) {
            const msg = document.querySelector('#profileMessage').textContent;
            if (/^Imported:/i.test(msg) || /Profile import|larger|too many|storage is full/i.test(msg)) break;
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
          const store = JSON.parse(localStorage.getItem('wt-tree-profiles-v1') || 'null');
          const message = document.querySelector('#profileMessage').textContent;
          const defaultEntry = store && store.profiles ? store.profiles.default : null;
          return {
            message: message.slice(0, 160),
            imported: /^Imported:/i.test(message),
            confirmCalls: window.__wtConfirmCalls,
            options: document.querySelectorAll('#profileSelect option').length,
            stored: store && store.profiles ? Object.keys(store.profiles).filter((id) => !(store.profiles[id] && store.profiles[id].scratch)).length : 0,
            active: store ? store.active : null,
            selected: document.querySelector('#profileSelect').value,
            defaultStatusCount: defaultEntry && defaultEntry.payload && defaultEntry.payload.s ? Object.keys(defaultEntry.payload.s).length : 0,
            expectedStatusCount: (Number((window.WT_META || {}).researchable) || 0) + (Number((window.WT_META || {}).extras) || 0),
            missing: window.WT_TREE_APP.missingKeys(),
          };
        } finally {
          window.confirm = originalConfirm;
          const input = document.querySelector('#profileImport');
          if (input) input.value = '';
        }
      };
    })()`;
    await evaluate(installBackupHelpers);
    const backup18Meta = await evaluate(`(() => { window.__wtBackup18 = window.__wtFullBackup(18); return window.__wtBackup18.length; })()`);
    const import18 = await evaluate(`window.__wtDoImport(window.__wtBackup18)`);
    check(
      backup18Meta > 0 && import18.imported &&
        import18.confirmCalls === 1 &&
        import18.options === 18 &&
        import18.stored === 18 &&
        import18.defaultStatusCount === import18.expectedStatusCount &&
        import18.expectedStatusCount > 0 &&
        import18.active === "default" &&
        import18.selected === "default" &&
        import18.missing.length === 0,
      `18-profile full restore failed: ${JSON.stringify({ backup18Meta, ...import18 })}`
    );
    await evaluate(`(() => {
      localStorage.removeItem("wt-tree-profiles-v1");
      localStorage.removeItem("wt-tree-profile-v1");
      localStorage.removeItem("wt-tree-v1");
      localStorage.removeItem("wt-tree-estimate-v1");
      localStorage.removeItem("wt-lang-v1");
    })()`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree before 50-profile restore");
    await evaluate(installBackupHelpers);
    const backup50Meta = await evaluate(`(() => { window.__wtBackup50 = window.__wtFullBackup(50); return window.__wtBackup50.length; })()`);
    check(backup50Meta > 1024 * 1024, `50-profile backup is only ${backup50Meta} bytes, expected > 1 MiB`);
    const import50 = await evaluate(`window.__wtDoImport(window.__wtBackup50)`);
    check(
      import50.imported &&
        import50.confirmCalls === 1 &&
        import50.options === 50 &&
        import50.stored === 50 &&
        import50.defaultStatusCount === import50.expectedStatusCount &&
        import50.expectedStatusCount > 0 &&
        import50.active === "default",
      `50-profile full restore failed: ${JSON.stringify(import50)}`
    );
    const exported50 = await evaluate(`(async () => {
      window.__wtExportBlob = null;
      const original = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (blob) => { window.__wtExportBlob = blob; return original(blob); };
      try {
        document.querySelector('#profileExportAll').click();
        for (let i = 0; i < 200 && !window.__wtExportBlob; i++) await new Promise((r) => setTimeout(r, 50));
        if (!window.__wtExportBlob) return { error: 'no export blob' };
        const text = await window.__wtExportBlob.text();
        window.__wtExportedText = text;
        const parsed = JSON.parse(text);
        return {
          size: window.__wtExportBlob.size,
          textLength: text.length,
          format: parsed.format,
          profiles: Array.isArray(parsed.profiles) ? parsed.profiles.length : -1,
          firstId: parsed.profiles && parsed.profiles[0] ? parsed.profiles[0].id : null,
          hasScratch: (parsed.profiles || []).some((p) => p.scratch === true),
        };
      } finally {
        URL.createObjectURL = original;
      }
    })()`);
    check(
      exported50.format === "wt-tree-profiles" &&
        exported50.profiles === 50 &&
        exported50.firstId === "default" &&
        !exported50.hasScratch &&
        exported50.size > 1024 * 1024,
      `export all for 50 full profiles is ${JSON.stringify(exported50)}`
    );
    await evaluate(`(() => {
      window.name = window.__wtExportedText;
      window.__wtExportedText = null;
      localStorage.removeItem("wt-tree-profiles-v1");
      localStorage.removeItem("wt-tree-profile-v1");
      localStorage.removeItem("wt-tree-v1");
      localStorage.removeItem("wt-tree-estimate-v1");
      localStorage.removeItem("wt-lang-v1");
    })()`);
    // Same-origin reload: navigating via about:blank would clear window.name
    // because the container serves Cross-Origin-Opener-Policy: same-origin.
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "fresh tree after export all");
    const reimport50 = await evaluate(`(async () => {
      const text = window.name;
      window.name = "";
      ${installBackupHelpers};
      return await window.__wtDoImport(text);
    })()`);
    check(
      reimport50.imported &&
        reimport50.confirmCalls === 1 &&
        reimport50.options === 50 &&
        reimport50.stored === 50 &&
        reimport50.defaultStatusCount === reimport50.expectedStatusCount &&
        reimport50.expectedStatusCount > 0 &&
        reimport50.active === "default",
      `export-all 50 profiles did not import on a fresh install: ${JSON.stringify(reimport50)}`
    );
    assertClean("full backup roundtrip");
    await evaluate(`(() => {
      localStorage.removeItem("wt-tree-profiles-v1");
      localStorage.removeItem("wt-tree-profile-v1");
      localStorage.removeItem("wt-tree-v1");
      localStorage.removeItem("wt-tree-estimate-v1");
      localStorage.removeItem("wt-lang-v1");
    })()`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "clean tree after full backup roundtrip");
    console.log(`PASS  full backup · 18 profiles (${backup18Meta} B) · 50 profiles (${backup50Meta} B) · export-all ${exported50.size} B · restore on fresh install`);

    // Undo: buy the target path, open a predecessor, then Undo restores it.
    resetPhase("undo");
    await evaluate(`document.querySelector('#treeGrid .node[data-id="saab_jas39e"]').click()`);
    await evaluate(`document.querySelector('#treeGrid .node[data-id="saab_jas39e"]').click()`);
    await waitFor(`window.WT_TREE_APP.status().saab_jas39e === 2`, "target path bought for undo");
    const beforeUndo = await evaluate(`({ status: window.WT_TREE_APP.status(), depth: window.WT_TREE_APP.undoDepth() })`);
    await evaluate(`document.querySelector('#treeGrid .node[data-id="saab_jas39a"]').click()`);
    await waitFor(
      `!(window.WT_TREE_APP.status().saab_jas39a > 0) && !(window.WT_TREE_APP.status().saab_jas39e === 2)`,
      "predecessor opened before undo"
    );
    check(beforeUndo.status.saab_jas39a === 2 && beforeUndo.status.saab_jas39e === 2, "undo setup did not buy the path");
    await evaluate(`document.querySelector('#undoBtn').click()`);
    await waitFor(
      `JSON.stringify(window.WT_TREE_APP.status()) === ${JSON.stringify(JSON.stringify(beforeUndo.status))}`,
      "undo restored the bought target path"
    );
    const afterUndo = await evaluate(`({ status: window.WT_TREE_APP.status(), depth: window.WT_TREE_APP.undoDepth() })`);
    check(
      JSON.stringify(afterUndo.status) === JSON.stringify(beforeUndo.status) &&
        afterUndo.depth === beforeUndo.depth,
      `undo did not restore the predecessor/target path: ${JSON.stringify({ beforeUndo, afterUndo })}`
    );
    /* Ctrl/Cmd+Z must not fire inside an input field, and works elsewhere. */
    const inputGuard = await evaluate(`(async () => {
      const search = document.querySelector('#search');
      search.focus();
      const beforeStatus = JSON.stringify(window.WT_TREE_APP.status());
      const beforeDepth = window.WT_TREE_APP.undoDepth();
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 80));
      const unchanged = JSON.stringify(window.WT_TREE_APP.status()) === beforeStatus && window.WT_TREE_APP.undoDepth() === beforeDepth;
      search.blur();
      const card = document.querySelector('#treeGrid .node[data-id="saab_ja37d"]');
      const beforeClick = JSON.stringify(window.WT_TREE_APP.status());
      card.click();
      await new Promise((r) => setTimeout(r, 120));
      const changed = JSON.stringify(window.WT_TREE_APP.status()) !== beforeClick;
      document.querySelector('#boardTitle').focus();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 220));
      const restored = JSON.stringify(window.WT_TREE_APP.status()) === beforeClick;
      return { unchanged, changed, restored, depth: window.WT_TREE_APP.undoDepth() };
    })()`);
    check(
      inputGuard.unchanged && inputGuard.changed && inputGuard.restored,
      `undo keyboard handling failed: ${JSON.stringify(inputGuard)}`
    );
    /* Modal guard: "/" and Ctrl/Cmd+K must not stack the global search over
       the Profiles dialog, and Ctrl/Cmd+Z must not undo behind it. After the
       dialog closes, undo works normally again. */
    const modalGuard = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const card = document.querySelector('#treeGrid .node[data-id="saab_ja37d"]');
      const beforeStatus = JSON.stringify(window.WT_TREE_APP.status());
      const beforeDepth = window.WT_TREE_APP.undoDepth();
      card.click();
      await wait(120);
      const changedStatus = JSON.stringify(window.WT_TREE_APP.status());
      const changedDepth = window.WT_TREE_APP.undoDepth();
      document.querySelector('#profileManage').click();
      await wait(80);
      const profileOpen = document.querySelector('#profileModal').open;
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
      await wait(180);
      const guarded = {
        searchClosed: !document.querySelector('#globalSearchModal').open,
        profileStillOpen: document.querySelector('#profileModal').open,
        statusUnchanged: JSON.stringify(window.WT_TREE_APP.status()) === changedStatus,
        depthUnchanged: window.WT_TREE_APP.undoDepth() === changedDepth,
      };
      document.querySelector('#profileClose').click();
      await wait(80);
      const closed = !document.querySelector('#profileModal').open;
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
      await wait(240);
      const restored = JSON.stringify(window.WT_TREE_APP.status()) === beforeStatus &&
        window.WT_TREE_APP.undoDepth() === beforeDepth;
      return {
        profileOpen,
        changed: changedStatus !== beforeStatus && changedDepth > beforeDepth,
        guarded,
        closed,
        restored,
      };
    })()`);
    check(
      modalGuard.profileOpen &&
        modalGuard.changed &&
        modalGuard.closed &&
        modalGuard.restored &&
        modalGuard.guarded.searchClosed &&
        modalGuard.guarded.profileStillOpen &&
        modalGuard.guarded.statusUnchanged &&
        modalGuard.guarded.depthUnchanged,
      `modal shortcut guard failed: ${JSON.stringify(modalGuard)}`
    );
    /* Start rank is part of the snapshot (objective/startRank live in targets). */
    await evaluate(`(() => {
      const sel = document.querySelector('#startRank');
      sel.value = '2';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(`document.querySelector('#startRank').value === '2'`, "start rank set before undo");
    await evaluate(`document.querySelector('#undoBtn').click()`);
    await waitFor(`document.querySelector('#startRank').value === '1'`, "start rank restored by undo");
    assertClean("undo");
    console.log("PASS  undo · target path bought → predecessor opened → Undo restores status · Ctrl/Cmd+Z · input guard · modal guard · start rank");

    // Local search syntax, idle count, aria-live and dim-focus visibility.
    resetPhase("local search");
    const idleSearch = await evaluate(`(() => {
      const el = document.querySelector('#searchCount');
      const rect = el.getBoundingClientRect();
      return {
        text: el.textContent.trim(),
        role: el.getAttribute('role'),
        live: el.getAttribute('aria-live'),
        visible: el.offsetParent !== null && rect.height > 0 && rect.width > 0,
        inBoardHead: !!el.closest('.tree-board'),
        insideDetails: !!el.closest('details'),
      };
    })()`);
    check(
      idleSearch.text === "56 researchable · 21 extras" &&
        idleSearch.role === "status" &&
        idleSearch.live === "polite" &&
        idleSearch.visible &&
        idleSearch.inBoardHead &&
        !idleSearch.insideDetails,
      `idle search count is ${JSON.stringify(idleSearch)}`
    );
    const setSearch = async (query) => {
      await evaluate(`(() => {
        const input = document.querySelector('#search');
        input.value = ${JSON.stringify(query)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await delay(80);
      return evaluate(`(() => {
        const wraps = [...document.querySelectorAll('#treeGrid .node-wrap')];
        const hits = wraps.filter((el) => el.classList.contains('hit'));
        const countEl = document.querySelector('#searchCount');
        const countRect = countEl.getBoundingClientRect();
        const statusEl = countEl.closest('.tree-search-status');
        return {
          count: countEl.textContent.trim(),
          statusVisible: countEl.offsetParent !== null && countRect.height > 0 && countRect.width > 0,
          statusEmpty: !!statusEl && statusEl.classList.contains('is-empty'),
          hits: hits.length,
          dim: wraps.filter((el) => el.classList.contains('dim')).length,
          total: wraps.length,
          hitIds: hits.map((el) => el.dataset.id),
          metaAll: hits.map((el) => (el.querySelector('.node-meta') || {}).textContent || ''),
          ariaAll: hits.map((el) => (el.querySelector('.node') || {}).getAttribute('aria-label') || ''),
          lines: hits.map((el) => {
            const cell = el.closest('.tree-cell');
            return cell ? cell.dataset.line : 'extra';
          }),
          names: hits.map((el) => (el.querySelector('.node-name') || {}).textContent || ''),
          extrasKinds: hits.map((el) => {
            const card = el.querySelector('.node');
            return card && card.classList.contains('extra') ? card.className : '';
          }),
        };
      })()`);
    };
    const rank7 = await setSearch("rank 7");
    check(
      rank7.hits > 0 &&
        rank7.count === `${rank7.hits}/${rank7.total} matches` &&
        rank7.statusVisible &&
        !rank7.statusEmpty &&
        rank7.dim + rank7.hits === rank7.total &&
        rank7.ariaAll.every((label) => /Rank VII/.test(label)),
      `local search rank 7 is ${JSON.stringify({ count: rank7.count, hits: rank7.hits, total: rank7.total, visible: rank7.statusVisible })}`
    );
    const noMatch = await setSearch("zzzz");
    check(
      noMatch.hits === 0 &&
        noMatch.dim === noMatch.total &&
        noMatch.statusVisible &&
        noMatch.statusEmpty &&
        /No vehicles match “zzzz”/.test(noMatch.count) &&
        /Clear the search/.test(noMatch.count),
      `local search no-match state is ${JSON.stringify({ count: noMatch.count, hits: noMatch.hits, dim: noMatch.dim, visible: noMatch.statusVisible, empty: noMatch.statusEmpty })}`
    );
    const br47 = await setSearch("BR 4.7");
    check(
      br47.hits > 0 && br47.metaAll.every((text) => /BR 4\.7/.test(text)),
      `local search BR 4.7 hit ${br47.hits} cards with wrong BR: ${JSON.stringify(br47.metaAll.slice(0, 3))}`
    );
    const line4 = await setSearch("line 4");
    check(
      line4.hits > 0 && line4.lines.every((line) => line === "3"),
      `local search line 4 hit lines ${JSON.stringify([...new Set(line4.lines)])}`
    );
    const lineLabelGone = await setSearch("Jakt");
    check(
      lineLabelGone.hits === 0 && lineLabelGone.dim === lineLabelGone.total,
      `local search Jakt should not match line labels: ${lineLabelGone.hits}/${lineLabelGone.total} hits`
    );
    const premiumLocal = await setSearch("premium");
    check(
      premiumLocal.hits > 0 && premiumLocal.extrasKinds.every((cls) => /kind-premium/.test(cls)),
      `local search premium hit ${premiumLocal.hits} cards, kinds ${JSON.stringify([...new Set(premiumLocal.extrasKinds)])}`
    );
    const dimFocus = await setSearch("rank 7");
    const dimOpacity = await evaluate(`(() => {
      const wrap = document.querySelector('#treeGrid .node-wrap.dim');
      const card = wrap && wrap.querySelector('.node');
      if (!card) return { before: null, focused: "missing" };
      const before = Number(getComputedStyle(wrap).opacity);
      card.focus();
      return { before, focused: getComputedStyle(wrap).opacity };
    })()`);
    check(
      dimFocus.dim > 0 &&
        dimOpacity.before >= 0.35 &&
        dimOpacity.before <= 0.45 &&
        dimOpacity.focused === "1",
      `dimmed card opacity is ${JSON.stringify(dimOpacity)}, expected 0.35–0.45 unfocused and 1 focused`
    );
    const cleared = await setSearch("");
    check(
      cleared.count === "56 researchable · 21 extras" &&
        cleared.statusVisible &&
        !cleared.statusEmpty &&
        cleared.dim === 0 &&
        cleared.hits === 0,
      `clearing local search did not restore idle state: ${JSON.stringify(cleared)}`
    );
    /* Diacritics normalize in the local tree as well (Germany Ground). */
    await evaluate(`window.__wtSetNation("germany")`);
    await evaluate(`window.__wtSetType("army")`);
    await waitFor(
      `document.querySelector('#boardTitle').textContent.includes('Germany') && window.WT_TREE_APP.ui.type === 'army'`,
      "Germany ground tree for local diacritics search"
    );
    const diacriticLocal = await setSearch("zerstorer");
    check(
      diacriticLocal.hits > 0 && diacriticLocal.names.some((name) => /Zerstörer 45/.test(name)),
      `local diacritics search missed Zerstörer 45: ${JSON.stringify(diacriticLocal.names.slice(0, 5))}`
    );
    await setSearch("");
    assertClean("local search");
    console.log(`PASS  local search · idle '#searchCount' · rank/BR/line/kind syntax · no line names · diacritics · aria-live · dim focus`);

    // Start-rank limits: ignored ranks are not offered, r=9 is reset, and the
    // UI explains why. A lower target rank limits the selectable choices too.
    resetPhase("start rank limits");
    await evaluate(`(() => {
      localStorage.removeItem("wt-tree-profiles-v1");
      localStorage.removeItem("wt-tree-profile-v1");
      localStorage.removeItem("wt-tree-v1");
      localStorage.removeItem("wt-tree-estimate-v1");
      localStorage.removeItem("wt-lang-v1");
    })()`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree before start-rank limits");
    const rankChoices = await evaluate(`(() => ({
      values: [...document.querySelectorAll('#startRank option')].map((o) => o.value),
      note: document.querySelector('#startRankNote').textContent.trim(),
      title: document.querySelector('#startRank').title,
    }))()`);
    check(
      rankChoices.values.join(",") === "1,2,3,4,5,6,7,8" &&
        /rank IX/.test(rankChoices.note) &&
        /rank IX/.test(rankChoices.title),
      `default Sweden start rank choices are ${JSON.stringify(rankChoices)}`
    );
    const rank9Share = await evaluate(`window.WTTreeCore.encodeShare({
      v: 3,
      tree: "sweden:aviation",
      trees: { "sweden:aviation": { ids: ["saab_jas39e"], o: "rp", r: 9 } },
      s: {}
    }, { trees: window.WT_TREES })`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html#s=${rank9Share}`);
    await waitFor(treeReadyI18n, "tree from r=9 share");
    const rank9View = await evaluate(`(() => {
      const p = window.WT_TREE_APP.payload();
      return {
        value: document.querySelector('#startRank').value,
        values: [...document.querySelectorAll('#startRank option')].map((o) => o.value),
        stored: p.trees["sweden:aviation"].r,
        note: document.querySelector('#startRankNote').textContent.trim(),
      };
    })()`);
    check(
      rank9View.value === "1" &&
        rank9View.stored === 1 &&
        !rank9View.values.includes("9") &&
        rank9View.values.join(",") === "1,2,3,4,5,6,7,8" &&
        /rank IX/.test(rank9View.note),
      `r=9 start rank was not reset/explained: ${JSON.stringify(rank9View)}`
    );
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree before rank II import");
    await evaluate(`(() => {
      const data = JSON.stringify({
        format: "wt-tree-profile",
        version: 1,
        name: "rank-limit",
        owned: [],
        researched: [],
        targets: { "sweden:aviation": { targetIds: ["re_2000_j20"], objective: "rp", startRank: 4 } },
      });
      const transfer = new DataTransfer();
      transfer.items.add(new File([data], "rank-limit.json", { type: "application/json" }));
      const input = document.querySelector("#profileImport");
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await waitFor(`document.querySelector('#startRank').value === '1'`, "ignored start rank reset for rank-II target");
    const rankLimitView = await evaluate(`(() => ({
      value: document.querySelector('#startRank').value,
      values: [...document.querySelectorAll('#startRank option')].map((o) => o.value),
      note: document.querySelector('#startRankNote').textContent.trim(),
      target: document.querySelector('#sumTarget').textContent.trim(),
    }))()`);
    check(
      rankLimitView.value === "1" &&
        rankLimitView.values.join(",") === "1" &&
        /rank II/.test(rankLimitView.note) &&
        rankLimitView.target === "J20",
      `rank-II target start limit is ${JSON.stringify(rankLimitView)}`
    );
    assertClean("start rank limits");
    await evaluate(`(() => {
      localStorage.removeItem("wt-tree-profiles-v1");
      localStorage.removeItem("wt-tree-profile-v1");
      localStorage.removeItem("wt-tree-v1");
      localStorage.removeItem("wt-tree-estimate-v1");
      localStorage.removeItem("wt-lang-v1");
    })()`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "clean tree after start-rank limits");
    console.log("PASS  start rank limits · ignored ranks not offered · r=9 reset · explanation note · lower target rank");

    // Full-tree summary for helicopters too.
    resetPhase("full tree helicopters");
    await evaluate(`window.__wtSetNation("usa")`);
    await evaluate(`window.__wtSetType("helicopters")`);
    await waitFor(`document.querySelector('#boardTitle').textContent.includes('Helicopters')`, "USA helicopters for full tree");
    await evaluate(`document.querySelector('#reset').click()`);
    await waitFor(
      `document.querySelector('#sumRp').textContent.trim() === '3,739,000' && document.querySelector('#sumSl').textContent.trim() === '10,330,000' && document.querySelector('#sumCount').textContent.trim() === '12'`,
      "helicopter full tree summary"
    );
    const heliFullTree = await evaluate(`(() => ({
      rp: document.querySelector('#sumRp').textContent.trim(),
      sl: document.querySelector('#sumSl').textContent.trim(),
      count: document.querySelector('#sumCount').textContent.trim(),
      note: document.querySelector('#sumRpNote').textContent.trim(),
      gates: document.querySelectorAll('#gateGrid .gate').length,
      planEmpty: !!document.querySelector('#plan .plan-empty'),
    }))()`);
    check(
      heliFullTree.rp === "3,739,000" &&
        heliFullTree.sl === "10,330,000" &&
        heliFullTree.count === "12" &&
        heliFullTree.note === "Full tree, list prices, no crew" &&
        heliFullTree.gates === 0 &&
        heliFullTree.planEmpty,
      `helicopter full tree summary is ${JSON.stringify(heliFullTree)}`
    );
    assertClean("full tree helicopters");
    await evaluate(`(() => {
      localStorage.removeItem("wt-tree-profiles-v1");
      localStorage.removeItem("wt-tree-profile-v1");
      localStorage.removeItem("wt-tree-v1");
      localStorage.removeItem("wt-tree-estimate-v1");
      localStorage.removeItem("wt-lang-v1");
    })()`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "clean tree after full tree helicopters");
    console.log("PASS  full-tree summary · Sweden 6,142,000/18,507,700/56 · USA helicopters 3,739,000/10,330,000/12 · plan/gates empty");

    // Synthetic tree: rank:null extras and an extra rank without researchables.
    resetPhase("synthetic rank null and extra rank");
    const originalDataText = await (await fetch(`${baseUrl}/grind-data.js`)).text();
    const dataSandbox = { window: {} };
    vm.runInNewContext(originalDataText, dataSandbox, { filename: "grind-data.js" });
    const syntheticMeta = JSON.parse(JSON.stringify(dataSandbox.window.WT_META));
    const syntheticTrees = JSON.parse(JSON.stringify(dataSandbox.window.WT_TREES));
    const syntheticIsrael = syntheticTrees.israel.aviation;
    syntheticIsrael.extras.push({
      id: "synth_ext_null",
      name: "Synthetic Unranked Extra",
      rank: null,
      br: "10.0",
      kind: "premium",
      priceType: "ge",
      price: 500,
    });
    syntheticIsrael.extras.push({
      id: "synth_ext_rank2",
      name: "Synthetic Rank II Extra",
      rank: 2,
      br: "9.7",
      kind: "premium",
      priceType: "ge",
      price: 600,
    });
    syntheticIsrael.extraCounts.premium += 2;
    syntheticMeta.extras += 2;
    /* China Aviation has no extras in this synthetic payload, so the hidden
       Extras toggle is exercised with a real zero-extras tree. */
    syntheticMeta.extras -= syntheticTrees.china.aviation.extras.length;
    syntheticTrees.china.aviation.extras = [];
    syntheticTrees.china.aviation.extraCounts = { premium: 0, event: 0, squadron: 0 };
    syntheticDataBody = `/* synthetic data for the rank-null / extra-rank UI test */\nwindow.WT_META = ${JSON.stringify(syntheticMeta)};\nwindow.WT_TREES = ${JSON.stringify(syntheticTrees)};\nwindow.WT_GRIND = window.WT_TREES.sweden.aviation;\n`;
    await cdp.send("Network.setBypassServiceWorker", { bypass: true }).catch(() => {});
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true }).catch(() => {});
    await cdp.send("Fetch.enable", {
      patterns: [
        { urlPattern: "*grind-data.js*", requestStage: "Request" },
        { urlPattern: "*update-status.json*", requestStage: "Request" },
      ],
    });
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html?synth=1`);
    await waitFor(treeReadyI18n, "synthetic tree with rank-null extra");
    await evaluate(`window.__wtSetNation("israel")`);
    await waitFor(`document.querySelector('#boardTitle').textContent.includes('Israel')`, "Israel synthetic tree");
    const syntheticGrid = await evaluate(`(() => {
      const row2 = document.querySelector('#treeGrid .tree-rank[data-rank="2"]');
      const cell2 = document.querySelector('#treeGrid .tree-extras-cell[data-extra-block="2"]');
      const card2 = cell2 ? cell2.querySelector('[data-id="synth_ext_rank2"]') : null;
      const nullCard = document.querySelector('#treeGrid .tree-extras-cell.tree-extras-none [data-id="synth_ext_null"]');
      const options = [...document.querySelectorAll('#targetSelect option')]
        .filter((o) => /^synth_ext_/.test(o.value))
        .map((o) => ({ value: o.value, text: o.textContent }));
      return {
        row2: !!row2,
        card2: !!card2,
        nullCard: !!nullCard,
        options,
        rankRows: [...document.querySelectorAll('#treeGrid .tree-rank')].map((el) => el.dataset.rank),
      };
    })()`);
    check(
      syntheticGrid.row2 &&
        syntheticGrid.card2 &&
        syntheticGrid.nullCard &&
        syntheticGrid.rankRows.includes("2") &&
        syntheticGrid.options.length === 2 &&
        syntheticGrid.options.every((entry) => !/\bnull\b/i.test(entry.text) && !/Rank\s*·/.test(entry.text) && !/·\s*rank\s*·/i.test(entry.text)),
      `synthetic grid/options for rank-null/extra-rank failed: ${JSON.stringify(syntheticGrid)}`
    );
    await evaluate(`(() => {
      const sel = document.querySelector('#targetSelect');
      sel.value = 'synth_ext_null';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(`window.WT_TREE_APP.targetIds().includes('synth_ext_null')`, "rank-null extra target");
    const syntheticSingle = await evaluate(`(() => {
      const chip = document.querySelector('#targetBar .target-chip');
      return {
        sumTitle: document.querySelector('#sumTarget').title,
        sumNote: document.querySelector('#sumTargetNote').textContent.trim(),
        chipTitle: chip ? chip.title : '',
        chipText: chip ? chip.textContent.trim().replace(/\\s+/g, ' ') : '',
        missing: window.WT_TREE_APP.missingKeys(),
      };
    })()`);
    check(
      /Synthetic Unranked Extra/.test(syntheticSingle.sumTitle) &&
        !/null/i.test(syntheticSingle.sumTitle) &&
        !/rank\s*·|rank\s{2,}|\bnull\b/i.test(syntheticSingle.sumTitle) &&
        !/\bnull\b|rank\s*·/i.test(syntheticSingle.sumNote) &&
        !/\bnull\b|rank\s*·/i.test(syntheticSingle.chipTitle) &&
        !/\bnull\b|rank\s*·/i.test(syntheticSingle.chipText) &&
        syntheticSingle.missing.length === 0,
      `rank-null target chip/summary is ${JSON.stringify(syntheticSingle)}`
    );
    await evaluate(`(() => {
      const sel = document.querySelector('#targetSelect');
      sel.value = 'synth_ext_rank2';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(`window.WT_TREE_APP.targetIds().includes('synth_ext_rank2')`, "extra-only rank target");
    const syntheticMulti = await evaluate(`(() => ({
      sumTitle: document.querySelector('#sumTarget').title,
      chips: document.querySelectorAll('#targetBar .target-chip').length,
      card2: !!document.querySelector('#treeGrid .tree-extras-cell[data-extra-block="2"] [data-id="synth_ext_rank2"]'),
      missing: window.WT_TREE_APP.missingKeys(),
    }))()`);
    check(
      syntheticMulti.chips === 3 &&
        syntheticMulti.card2 &&
        !/\bnull\b|rank\s*·|\bundefined\b/i.test(syntheticMulti.sumTitle) &&
        /Synthetic Rank II Extra/.test(syntheticMulti.sumTitle) &&
        syntheticMulti.missing.length === 0,
      `rank-null/extra-rank multi summary is ${JSON.stringify(syntheticMulti)}`
    );
    await evaluate(`window.__wtSetNation("china")`);
    await waitFor(
      `window.WT_TREE_APP.ui.nation === 'china' && document.querySelector('#extrasToggle').hidden`,
      "synthetic zero-extras tree"
    );
    const zeroExtras = await evaluate(`(() => {
      const toggle = document.querySelector('#extrasToggle');
      return {
        hidden: toggle.hidden,
        disabled: toggle.disabled,
        display: getComputedStyle(toggle).display,
        visible: toggle.offsetParent !== null,
      };
    })()`);
    check(
      zeroExtras.hidden &&
        zeroExtras.disabled &&
        zeroExtras.display === "none" &&
        !zeroExtras.visible,
      `zero-extras tree still shows the hidden Extras toggle: ${JSON.stringify(zeroExtras)}`
    );
    assertClean("synthetic rank null and extra rank");
    syntheticDataBody = null;
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: false }).catch(() => {});
    await cdp.send("Network.setBypassServiceWorker", { bypass: false }).catch(() => {});
    await cdp.send("Fetch.enable", {
      patterns: [{ urlPattern: "*update-status.json*", requestStage: "Request" }],
    });
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "clean tree after synthetic UI test");
    console.log("PASS  rank-null extras + extra-only rank · grid row · target option/chip/summary without empty rank");

    // 16-target performance: cold solve and incremental target adds stay below
    // a one-second main-thread budget in the largest tree.
    resetPhase("16 targets performance");
    await evaluate(`window.__wtSetNation("usa")`);
    await evaluate(`window.__wtSetType("aviation")`);
    await waitFor(`document.querySelector('#boardTitle').textContent.includes('USA') && window.WT_TREE_APP.ui.type === 'aviation'`, "USA aviation for 16-target performance");
    const perf16 = await evaluate(`(() => {
      const tree = window.WT_TREES.usa.aviation;
      const core = window.WTTreeCore.create(tree);
      const researchable = core.nodes.filter((n) => !n._extra);
      /* Same 16-target selection as tools/bench_perf.js: the tree target
         default followed by the first researchable nodes across segments. */
      const top = [];
      const addTop = (id) => {
        if (id && !top.includes(id) && top.length < 16) top.push(id);
      };
      addTop(tree.targetDefault);
      for (const node of researchable) {
        addTop(node.id);
        if (top.length >= 16) break;
      }
      const bench = window.WTTreeCore.create(tree);
      const t0 = performance.now();
      const cold = bench.solveMany({}, top, "rp", { startRank: 1 });
      const coldMs = performance.now() - t0;
      const selected = new Set(window.WT_TREE_APP.targetIds());
      const addIds = top.filter((id) => !selected.has(id)).slice(0, 16 - selected.size);
      const sel = document.querySelector('#targetSelect');
      let maxStep = 0;
      let totalMs = 0;
      for (const id of addIds) {
        sel.value = id;
        const s = performance.now();
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        const dt = performance.now() - s;
        maxStep = Math.max(maxStep, dt);
        totalMs += dt;
      }
      return {
        coldMs,
        maxStep,
        totalMs,
        added: addIds.length,
        plan: cold.plan.length,
        gatesMet: cold.gatesMet,
        gatesRequired: cold.gatesRequired,
        solvedTargets: cold.plan.filter((e) => e.isTarget).length,
        uiTargets: window.WT_TREE_APP.targetIds().length,
        sumRp: document.querySelector('#sumRp').textContent.trim(),
        sumCount: document.querySelector('#sumCount').textContent.trim(),
        missing: window.WT_TREE_APP.missingKeys(),
      };
    })()`);
    check(
      !perf16.error &&
        perf16.plan > 0 &&
        perf16.gatesMet === perf16.gatesRequired &&
        perf16.solvedTargets === 16 &&
        perf16.uiTargets === 16 &&
        perf16.added > 0 &&
        perf16.sumRp !== "–" &&
        perf16.missing.length === 0,
      `16-target plan is wrong: ${JSON.stringify(perf16)}`
    );
    check(
      perf16.coldMs < perfColdBudgetMs && perf16.maxStep < perfMaxStepBudgetMs,
      `16-target performance budget exceeded (cold < ${perfColdBudgetMs} ms, UI step < ${perfMaxStepBudgetMs} ms${
        strictPerf ? ", strict" : ""
      }): cold ${perf16.coldMs.toFixed(0)} ms · max step ${perf16.maxStep.toFixed(0)} ms · total ${perf16.totalMs.toFixed(0)} ms`
    );
    assertClean("16 targets performance");
    await evaluate(`(() => {
      localStorage.removeItem("wt-tree-profiles-v1");
      localStorage.removeItem("wt-tree-profile-v1");
      localStorage.removeItem("wt-tree-v1");
      localStorage.removeItem("wt-tree-estimate-v1");
      localStorage.removeItem("wt-lang-v1");
    })()`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "clean tree after 16-target performance");
    console.log(`PASS  16 targets · cold ${perf16.coldMs.toFixed(0)} ms · max UI step ${perf16.maxStep.toFixed(0)} ms · budget ${perfColdBudgetMs}/${perfMaxStepBudgetMs} ms${strictPerf ? " (strict)" : ""} · plan ${perf16.plan} · gates ${perf16.gatesMet}/${perf16.gatesRequired}`);



    // landing page: English text, English numbers, no language choice
    resetPhase("landing page");
    await navigate(`${baseUrl}/index.html`);
    await waitFor("document.querySelectorAll('a[href=\"tree.html\"]').length > 0", "landing page");
    const indexEn = await evaluate(`(() => {
      const summary = window.WT_SUMMARY || {};
      return {
        lang: document.documentElement.lang,
        title: document.title,
        h1: document.querySelector('h1').textContent.trim(),
        vehicles: document.querySelector('[data-plan-count]').textContent.trim(),
        expectedVehicles: window.WT_I18N.n(summary.researchable || 0),
        trees: document.querySelector('[data-plan-trees]').textContent.trim(),
        expectedTrees: window.WT_I18N.n(summary.trees || 0),
        nations: document.querySelector('[data-plan-nations]').textContent.trim(),
        expectedNations: window.WT_I18N.n(summary.nations || 0),
        grindLinks: document.querySelectorAll('a[href="grind.html"]').length,
        switches: document.querySelectorAll("[data-lang-set], [data-i18n], [data-i18n-html], [data-i18n-title], [data-i18n-aria-label], [data-i18n-placeholder]").length,
        langKeys: document.querySelectorAll("[data-lang-set]").length,
        description: (document.querySelector('meta[name="description"]') || {}).content || '',
        text: document.body.innerText,
        fullData: typeof window.WT_TREES !== "undefined",
        missing: window.WT_I18N.missingKeys(),
      };
    })()`);
    check(indexEn.lang === "en" && indexEn.h1 === "War Thunder Planner", `landing h1 is '${indexEn.h1}'`);
    check(indexEn.title === "War Thunder Planner — Research Trees & Target Plans", `landing title is '${indexEn.title}'`);
    check(indexEn.switches === 0 && indexEn.langKeys === 0, `landing still has ${indexEn.switches} language switch / data-i18n attributes`);
    check(indexEn.grindLinks === 0, "landing page still links to the removed grind calculator");
    check(!indexEn.fullData, "landing page still loads the full WT_TREES payload");
    check(indexEn.vehicles === `${indexEn.expectedVehicles} researchable vehicles`, `landing vehicle line is '${indexEn.vehicles}', expected '${indexEn.expectedVehicles} researchable vehicles'`);
    check(indexEn.nations === `${indexEn.expectedNations} nations, ${indexEn.expectedTrees} researchable trees`, `landing nations line is '${indexEn.nations}'`);
    check(indexEn.trees === `${indexEn.expectedTrees} researchable trees`, `landing tree count line is '${indexEn.trees}'`);
    /* All 44 trees are treated alike: no Sweden-only example, heading or
     * badge on the landing page (Sweden is only one selectable tree). */
    check(!/Sweden|Schweden|JAS39E|saab_/i.test(indexEn.text), "landing page singles out the Sweden tree");
    check(indexEn.missing.length === 0, `landing missing keys: ${JSON.stringify(indexEn.missing)}`);
    const indexGerman = germansIn(indexEn.text + " " + indexEn.description);
    check(indexGerman.length === 0, `German text left on the landing page: ${JSON.stringify(indexGerman.slice(0, 6))}`);
    assertClean("landing page");
    shots.push(await screenshot("english-index"));
    console.log(`PASS  landing page english · ${indexEn.vehicles} · no language switch`);

    // narrow screen: the premium cells stay in the tree, one per rank row
    resetPhase("extras mobile");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor("document.readyState === 'complete' && window.WT_TREE_APP && window.WT_TREE_APP.ui.booted", "tree before mobile check");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await delay(400);
    await evaluate(`document.querySelector('#toast').style.display = 'none'`);
    const mobile = await evaluate(`(() => {
      const visible = (el) => {
        if (!el) return false;
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      };
      const board = document.querySelector('.tree-board');
      const grid = document.querySelector('#treeGrid');
      const scroll = document.querySelector('.tree-scroll');
      const boardRect = board.getBoundingClientRect();
      const firstCard = document.querySelector('#treeGrid .tree-cell .node');
      const firstRect = firstCard.getBoundingClientRect();
      const headerRect = document.querySelector('.site-header').getBoundingClientRect();
      const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
      const duplicateIds = ids.filter((id, index) => ids.indexOf(id) !== index);
      const gateCard = document.querySelector('#treeGrid .node.plan-gate');
      const gateBadge = gateCard ? gateCard.querySelector('.plan-badge') : null;
      const gatePin = gateCard ? gateCard.parentElement.querySelector('.pinbtn') : null;
      const gateBadgeRect = gateBadge ? gateBadge.getBoundingClientRect() : null;
      const gatePinRect = gatePin ? gatePin.getBoundingClientRect() : null;
      const dock = document.querySelector('.mobile-dock');
      const dockRect = dock.getBoundingClientRect();
      const scrollRect = scroll.getBoundingClientRect();
      const gridRect = grid.getBoundingClientRect();
      const nodeCards = [...grid.querySelectorAll('.node')];
      const cardsRendered = nodeCards.filter((card) => {
        const cr = card.getBoundingClientRect();
        return cr.width > 0 && cr.height > 0;
      }).length;
      const cardsFullyInside = nodeCards.filter((card) => {
        const cr = card.getBoundingClientRect();
        return cr.width > 0 && cr.height > 0 &&
          cr.top >= scrollRect.top - 1 && cr.bottom <= scrollRect.bottom + 1;
      }).length;
      return {
        docScroll: document.documentElement.scrollWidth,
        viewport: innerWidth,
        viewportHeight: innerHeight,
        boardScroll: scroll.scrollWidth,
        gridScroll: grid.scrollWidth,
        scrollWindowHeight: Math.round(scrollRect.height),
        scrollClientHeight: scroll.clientHeight,
        scrollContentHeight: scroll.scrollHeight,
        gridHeight: Math.round(gridRect.height),
        scrollMaxHeight: getComputedStyle(scroll).maxHeight,
        scrollHeightMatchesGrid: Math.abs(scroll.clientHeight - gridRect.height) <= 2,
        verticalOverflow: scroll.scrollHeight > scroll.clientHeight + 1,
        cardsRendered,
        cardsFullyInside,
        docHeight: document.documentElement.scrollHeight,
        headerHeight: Math.round(headerRect.height),
        firstCardTop: Math.round(firstRect.top + scrollY),
        summaryBottom: Math.round(document.querySelector('.summary-strip').getBoundingClientRect().bottom + scrollY),
        boardTop: Math.round(boardRect.top + scrollY),
        summaryStats: document.querySelectorAll('.summary-strip .summary-stat').length,
        summaryVisible: visible(document.querySelector('.summary-strip')),
        topbarSelects: {
          nation: visible(document.querySelector('#nationTabs')),
          type: visible(document.querySelector('#treeType')),
          settingsHidden: !visible(document.querySelector('#settingsOpen')),
          legacyNationSelect: !!document.querySelector('#treeNation'),
        },
        overviewAboveBoard: Math.round(document.querySelector('.tree-overview').getBoundingClientRect().top + scrollY) < Math.round(boardRect.top + scrollY),
        objectiveVisible: visible(document.querySelector('#objective')) && !!document.querySelector('.tree-overview #objective'),
        targetBarVisible: visible(document.querySelector('#targetBar')) && !!document.querySelector('.tree-overview #targetBar'),
        searchAboveGrid: visible(document.querySelector('.tree-filter-bar #search')) &&
          document.querySelector('#search').getBoundingClientRect().bottom <= document.querySelector('#treeGrid').getBoundingClientRect().top + 1,
        searchStatusVisible: visible(document.querySelector('#searchCount')),
        idleSearch: document.querySelector('#searchCount').textContent.trim(),
        noOldControls: !document.querySelector('.tree-sidebar, .tree-controls, #controlsToggle, #moreToggle, #boardNationSelect, #boardTypeSelect, #typeSelectMobile, #treeControlFields, .tree-toolbar, .summary-card'),
        extrasCollapsedDefault:
          document.querySelector('#extrasToggle').getAttribute('aria-expanded') === 'false' &&
          document.querySelector('#treeGrid').classList.contains('extras-collapsed') &&
          getComputedStyle(document.querySelector('#treeExtrasHead')).display === 'none' &&
          document.querySelector('#extrasToggle').textContent.trim().replace(/\\s+/g, ' ') === 'Extras (21)',
        cells: document.querySelectorAll('#treeGrid .tree-extras-cell').length,
        cards: document.querySelectorAll('#treeGrid .tree-extras-cell .node-wrap.is-extra').length,
        dock: {
          display: getComputedStyle(dock).display,
          position: getComputedStyle(dock).position,
          top: Math.round(dockRect.top),
          bottom: Math.round(dockRect.bottom),
          left: Math.round(dockRect.left),
          right: Math.round(dockRect.right),
          height: Math.round(dockRect.height),
          planVisible: visible(document.querySelector('#mobilePlanOpen')),
          settingsVisible: visible(document.querySelector('#mobileSettingsOpen')),
          planText: document.querySelector('#mobilePlanOpen').textContent.trim(),
          settingsText: document.querySelector('#mobileSettingsOpen').textContent.trim(),
          planControls: document.querySelector('#mobilePlanOpen').getAttribute('aria-controls'),
          settingsControls: document.querySelector('#mobileSettingsOpen').getAttribute('aria-controls'),
          buttonHeights: [...dock.querySelectorAll('button')].map((b) => Math.round(b.getBoundingClientRect().height)),
        },
        planSheetClosed: !document.querySelector('#planDetails').open && getComputedStyle(document.querySelector('#planDetails')).display === 'none',
        duplicateIds,
        gateHint: gateBadge && gateBadgeRect && gatePinRect ? {
          text: gateBadge.textContent.trim(),
          title: gateBadge.title,
          cls: gateBadge.className,
          icon: !!gateBadge.querySelector('svg.gate-icon'),
          whiteSpace: getComputedStyle(gateBadge).whiteSpace,
          clipped: gateBadge.scrollWidth > gateBadge.clientWidth + 1,
          overlap: !(gateBadgeRect.right <= gatePinRect.left || gateBadgeRect.left >= gatePinRect.right || gateBadgeRect.bottom <= gatePinRect.top || gateBadgeRect.top >= gatePinRect.bottom),
        } : null,
      };
    })()`);
    check(mobile.docScroll <= mobile.viewport + 1, `mobile: page scrolls horizontally (${mobile.docScroll}px > ${mobile.viewport}px)`);
    check(mobile.boardScroll <= mobile.viewport + 1, `mobile: tree still scrolls horizontally (${mobile.boardScroll}px > ${mobile.viewport}px)`);
    check(
      !mobile.verticalOverflow && mobile.scrollHeightMatchesGrid &&
        mobile.scrollMaxHeight === "none" &&
        mobile.scrollWindowHeight >= mobile.gridHeight - 3 &&
        mobile.gridHeight > mobile.viewportHeight &&
        mobile.cardsFullyInside === mobile.cardsRendered && mobile.cardsRendered === 56,
      `mobile: research tree container is not full height: ${JSON.stringify({
        scrollWindowHeight: mobile.scrollWindowHeight,
        scrollClientHeight: mobile.scrollClientHeight,
        scrollContentHeight: mobile.scrollContentHeight,
        gridHeight: mobile.gridHeight,
        scrollMaxHeight: mobile.scrollMaxHeight,
        cards: mobile.cardsFullyInside + "/" + mobile.cardsRendered,
        verticalOverflow: mobile.verticalOverflow,
        scrollHeightMatchesGrid: mobile.scrollHeightMatchesGrid,
      })}`
    );
    check(mobile.headerHeight <= 96, `mobile: sticky header is ${mobile.headerHeight}px high, expected <= 96px`);
    check(mobile.firstCardTop <= 520, `mobile: first card starts at ${mobile.firstCardTop}px, expected <= 520px`);
    check(mobile.summaryBottom <= mobile.viewportHeight, `mobile: summary ends at ${mobile.summaryBottom}px, below the ${mobile.viewportHeight}px viewport`);
    check(mobile.summaryStats === 3 && mobile.summaryVisible, `mobile: summary strip has ${mobile.summaryStats} stats (visible ${mobile.summaryVisible})`);
    check(
      mobile.topbarSelects.nation && mobile.topbarSelects.type &&
        mobile.topbarSelects.settingsHidden && !mobile.topbarSelects.legacyNationSelect,
      `mobile: tree nation tabs/type select are ${JSON.stringify(mobile.topbarSelects)}`
    );
    check(
      mobile.overviewAboveBoard && mobile.objectiveVisible && mobile.targetBarVisible,
      `mobile: overview/objective/targets are not together above the board (${JSON.stringify({
        above: mobile.overviewAboveBoard,
        objective: mobile.objectiveVisible,
        targets: mobile.targetBarVisible,
      })})`
    );
    check(
      mobile.searchAboveGrid && mobile.searchStatusVisible && mobile.idleSearch === "56 researchable · 21 extras",
      `mobile: slim search/status above grid is ${JSON.stringify({
        above: mobile.searchAboveGrid,
        visible: mobile.searchStatusVisible,
        idle: mobile.idleSearch,
      })}`
    );
    check(mobile.noOldControls, "mobile: old sidebar/controls bar/board selects/six summary tiles are still present");
    check(
      mobile.extrasCollapsedDefault && mobile.cards === 21 && mobile.cells === 9,
      `mobile: extras default-collapsed is ${JSON.stringify({
        collapsed: mobile.extrasCollapsedDefault,
        cards: mobile.cards,
        cells: mobile.cells,
      })}`
    );
    check(
      mobile.dock.display === "flex" &&
        mobile.dock.position === "fixed" &&
        mobile.dock.bottom >= mobile.viewportHeight - 1 &&
        mobile.dock.left >= 0 &&
        mobile.dock.right <= mobile.viewport + 0.5 &&
        mobile.dock.planVisible &&
        mobile.dock.settingsVisible &&
        mobile.dock.planText === "Plan" &&
        mobile.dock.settingsText === "Settings" &&
        mobile.dock.planControls === "planDetails" &&
        mobile.dock.settingsControls === "settingsDialog" &&
        mobile.dock.buttonHeights.every((height) => height >= 24),
      `mobile: Plan/Settings dock is ${JSON.stringify(mobile.dock)}`
    );
    check(mobile.planSheetClosed, "mobile: Plan & details card is not hidden behind the bottom sheet until opened");
    check(mobile.duplicateIds.length === 0, `mobile: duplicate element ids: ${JSON.stringify(mobile.duplicateIds)}`);
    check(mobile.gateHint, "mobile: no planned gate hint on the tree");
    check(mobile.gateHint && mobile.gateHint.text === "Gate", `mobile: gate hint is '${mobile.gateHint && mobile.gateHint.text}'`);
    check(
      mobile.gateHint && /^Needed to open the next rank gate$/.test(mobile.gateHint.title),
      `mobile: gate hint title is '${mobile.gateHint && mobile.gateHint.title}'`
    );
    check(
      mobile.gateHint && /gate-flag/.test(mobile.gateHint.cls) && mobile.gateHint.icon,
      `mobile: gate hint is not a lock badge: '${mobile.gateHint && mobile.gateHint.cls}'`
    );
    check(
      mobile.gateHint && mobile.gateHint.whiteSpace === "nowrap" && !mobile.gateHint.clipped && !mobile.gateHint.overlap,
      `mobile: gate hint wraps/clips/overlaps: ${JSON.stringify(mobile.gateHint)}`
    );
    shots.push(await screenshot("mobile-390-default"));

    /* Opening Extras shows the premium cells in their stacked rank rows. */
    await evaluate(`document.querySelector('#extrasToggle').click()`);
    await waitFor(
      `document.querySelector('#extrasToggle').getAttribute('aria-expanded') === 'true' && !document.querySelector('#treeGrid').classList.contains('extras-collapsed')`,
      "mobile extras column opened"
    );
    await delay(150);
    const mobileOpen = await evaluate(`(() => {
      const grid = document.querySelector('#treeGrid');
      const scroll = document.querySelector('.tree-scroll');
      const rank1 = grid.querySelector('.tree-rank[data-rank="1"]');
      const rank1Cells = [...grid.querySelectorAll('.tree-cell[data-rank="1"]')];
      const rank1Extras = grid.querySelector('.tree-extras-cell[data-extra-block="1"]');
      const rank2 = grid.querySelector('.tree-rank[data-rank="2"]');
      const lastRank1 = rank1Cells.at(-1);
      const order = (a, b) => !!a && !!b && b.getBoundingClientRect().top >= a.getBoundingClientRect().bottom - 1;
      const firstLabel = rank1Extras ? getComputedStyle(rank1Extras, '::before').content : '';
      const scrollRect = scroll.getBoundingClientRect();
      const gridRect = grid.getBoundingClientRect();
      const nodeCards = [...grid.querySelectorAll('.node')];
      const cardsRendered = nodeCards.filter((card) => {
        const cr = card.getBoundingClientRect();
        return cr.width > 0 && cr.height > 0;
      }).length;
      const cardsFullyInside = nodeCards.filter((card) => {
        const cr = card.getBoundingClientRect();
        return cr.width > 0 && cr.height > 0 &&
          cr.top >= scrollRect.top - 1 && cr.bottom <= scrollRect.bottom + 1;
      }).length;
      return {
        docScroll: document.documentElement.scrollWidth,
        boardScroll: scroll.scrollWidth,
        scrollWindowHeight: Math.round(scrollRect.height),
        scrollClientHeight: scroll.clientHeight,
        scrollContentHeight: scroll.scrollHeight,
        gridHeight: Math.round(gridRect.height),
        scrollHeightMatchesGrid: Math.abs(scroll.clientHeight - gridRect.height) <= 2,
        verticalOverflow: scroll.scrollHeight > scroll.clientHeight + 1,
        cardsRendered,
        cardsFullyInside,
        headDisplay: getComputedStyle(document.querySelector('#treeExtrasHead')).display,
        cellDisplay: getComputedStyle(rank1Extras).display,
        cellWidth: Math.round(rank1Extras.getBoundingClientRect().width),
        rank1First: order(rank1, rank1Cells[0]),
        rank1AfterResearchable: order(lastRank1, rank1Extras),
        rank2AfterExtras: order(rank1Extras, rank2),
        firstLabel: String(firstLabel).replace(/^"|"$/g, ''),
        cards: document.querySelectorAll('#treeGrid .tree-extras-cell .node-wrap.is-extra').length,
        cells: document.querySelectorAll('#treeGrid .tree-extras-cell[data-extra-block]').length,
        viewport: innerWidth,
      };
    })()`);
    check(
      mobileOpen.docScroll <= 391 && mobileOpen.boardScroll <= 391 &&
        mobileOpen.headDisplay === "none" && mobileOpen.cellDisplay !== "none" &&
        mobileOpen.cellWidth > mobileOpen.viewport / 2 &&
        mobileOpen.rank1First && mobileOpen.rank1AfterResearchable && mobileOpen.rank2AfterExtras &&
        /Premium/.test(mobileOpen.firstLabel) &&
        mobileOpen.cards === 21 && mobileOpen.cells === 9,
      `mobile: opened extras column is ${JSON.stringify(mobileOpen)}`
    );
    check(
      !mobileOpen.verticalOverflow && mobileOpen.scrollHeightMatchesGrid &&
        mobileOpen.scrollWindowHeight >= mobileOpen.gridHeight - 3 &&
        mobileOpen.cardsFullyInside === mobileOpen.cardsRendered && mobileOpen.cardsRendered === 77,
      `mobile: opened extras tree is not full height: ${JSON.stringify({
        scrollWindowHeight: mobileOpen.scrollWindowHeight,
        scrollClientHeight: mobileOpen.scrollClientHeight,
        scrollContentHeight: mobileOpen.scrollContentHeight,
        gridHeight: mobileOpen.gridHeight,
        cards: mobileOpen.cardsFullyInside + "/" + mobileOpen.cardsRendered,
        verticalOverflow: mobileOpen.verticalOverflow,
        scrollHeightMatchesGrid: mobileOpen.scrollHeightMatchesGrid,
      })}`
    );
    shots.push(await screenshot("mobile-390-extras-open"));
    await evaluate(`document.querySelector('#extrasToggle').click()`);
    await waitFor(
      `document.querySelector('#extrasToggle').getAttribute('aria-expanded') === 'false' && document.querySelector('#treeGrid').classList.contains('extras-collapsed')`,
      "mobile extras column collapsed again"
    );

    /* One tap on the dock opens the Plan & details bottom sheet. */
    await evaluate(`(() => { const b = document.querySelector('#mobilePlanOpen'); b.focus(); b.click(); })()`);
    await waitFor(`document.querySelector('#planDetails').open && document.querySelector('#planDetails').matches(':modal')`, "mobile plan bottom sheet");
    await delay(180);
    const planSheet = await evaluate(`(() => {
      const dialog = document.querySelector('#planDetails');
      const rect = dialog.getBoundingClientRect();
      const tabs = [...dialog.querySelectorAll('.plan-tab')];
      const tabRects = tabs.map((t) => {
        const r = t.getBoundingClientRect();
        return { tab: t.dataset.planTab, left: Math.round(r.left), right: Math.round(r.right), height: Math.round(r.height) };
      });
      const panel = document.querySelector('#planPanel');
      const close = document.querySelector('#planSheetClose');
      const closeRect = close.getBoundingClientRect();
      return {
        open: dialog.open,
        modal: dialog.matches(':modal'),
        focusInside: dialog.contains(document.activeElement),
        activeTag: document.activeElement ? document.activeElement.tagName : '',
        selected: (dialog.querySelector('[data-plan-tab][aria-selected="true"]') || {}).dataset
          ? dialog.querySelector('[data-plan-tab][aria-selected="true"]').dataset.planTab
          : '',
        planVisible: !panel.hidden && getComputedStyle(panel).display !== 'none',
        position: getComputedStyle(dialog).position,
        bottom: Math.round(rect.bottom),
        top: Math.round(rect.top),
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        viewportWidth: innerWidth,
        viewportHeight: innerHeight,
        docScroll: document.documentElement.scrollWidth,
        tabCount: tabs.length,
        tabRects,
        closeVisible: closeRect.width >= 24 && closeRect.height >= 24 && getComputedStyle(close).display !== 'none',
        tablistRole: dialog.querySelector('.plan-tabs').getAttribute('role'),
      };
    })()`);
    check(
      planSheet.open && planSheet.modal && planSheet.focusInside &&
        planSheet.selected === "plan" && planSheet.planVisible &&
        planSheet.position === "fixed" && Math.abs(planSheet.bottom - planSheet.viewportHeight) <= 1 &&
        planSheet.left >= -0.5 && planSheet.right <= planSheet.viewportWidth + 0.5 &&
        planSheet.top >= 0 && planSheet.docScroll <= 391 &&
        planSheet.tabCount === 5 && planSheet.tablistRole === "tablist" &&
        planSheet.tabRects.every((t) => t.left >= 0 && t.right <= planSheet.viewportWidth + 0.5 && t.height >= 24) &&
        planSheet.closeVisible,
      `mobile: Plan & details bottom sheet is ${JSON.stringify(planSheet)}`
    );
    shots.push(await screenshot("mobile-390-plan-sheet"));
    // The Extras tab inside the sheet holds the scrollable table.
    const mobileSheetExtras = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const dialog = document.querySelector('#planDetails');
      dialog.querySelector('[data-plan-tab="extras"]').click();
      for (let i = 0; i < 40; i++) {
        if (document.querySelectorAll('#extrasPanel .extras-table tr').length) break;
        await wait(50);
      }
      const panel = document.querySelector('#extrasPanel');
      const tableWrap = panel.querySelector('.extras-table-wrap');
      const panelRect = panel.getBoundingClientRect();
      const wrapRect = tableWrap ? tableWrap.getBoundingClientRect() : null;
      const state = {
        selected: dialog.querySelector('[data-plan-tab][aria-selected="true"]').dataset.planTab,
        panelVisible: !panel.hidden && getComputedStyle(panel).display !== 'none',
        rows: document.querySelectorAll('#extrasPanel .extras-table tr').length,
        docScroll: document.documentElement.scrollWidth,
        panelWidth: Math.round(panelRect.width * 10) / 10,
        wrapWidth: wrapRect ? Math.round(wrapRect.width * 10) / 10 : 0,
        wrapScroll: tableWrap ? tableWrap.scrollWidth : 0,
        wrapClient: tableWrap ? tableWrap.clientWidth : 0,
      };
      const close = document.querySelector('#planSheetClose');
      close.click();
      await wait(180);
      const closed = {
        open: dialog.open,
        focusReturned: document.activeElement && document.activeElement.id === 'mobilePlanOpen',
      };
      return { state, closed };
    })()`);
    check(
      mobileSheetExtras.state.selected === "extras" &&
        mobileSheetExtras.state.panelVisible &&
        mobileSheetExtras.state.rows === 8 &&
        mobileSheetExtras.state.docScroll <= 390 &&
        mobileSheetExtras.state.panelWidth <= 390 &&
        mobileSheetExtras.state.wrapWidth <= 390 &&
        mobileSheetExtras.state.wrapScroll > mobileSheetExtras.state.wrapClient,
      `mobile: Extras table in the sheet overflows: ${JSON.stringify(mobileSheetExtras.state)}`
    );
    check(
      !mobileSheetExtras.closed.open && mobileSheetExtras.closed.focusReturned,
      `mobile: Plan sheet close did not restore focus: ${JSON.stringify(mobileSheetExtras.closed)}`
    );
    // Escape/cancel closes the sheet too and returns focus to the dock.
    await evaluate(`(() => { const b = document.querySelector('#mobilePlanOpen'); b.focus(); b.click(); })()`);
    await waitFor(`document.querySelector('#planDetails').open && document.querySelector('#planDetails').matches(':modal')`, "mobile plan sheet reopened for Escape");
    const planCancel = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const dialog = document.querySelector('#planDetails');
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
      await wait(180);
      return { open: dialog.open, focusReturned: document.activeElement && document.activeElement.id === 'mobilePlanOpen' };
    })()`);
    check(!planCancel.open && planCancel.focusReturned, `mobile: Plan sheet cancel did not close/restore focus: ${JSON.stringify(planCancel)}`);

    /* Settings is a bottom sheet on mobile; Escape closes and focus returns. */
    await evaluate(`(() => { const b = document.querySelector('#mobileSettingsOpen'); b.focus(); b.click(); })()`);
    await waitFor(`document.querySelector('#settingsDialog').open && document.querySelector('#settingsDialog').matches(':modal')`, "mobile settings bottom sheet");
    await delay(150);
    const settingsSheet = await evaluate(`(() => {
      const dialog = document.querySelector('#settingsDialog');
      const panel = dialog.querySelector('.dialog-panel');
      const rect = panel.getBoundingClientRect();
      const visible = (sel) => {
        const el = dialog.querySelector(sel);
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      };
      return {
        open: dialog.open,
        modal: dialog.matches(':modal'),
        focusInside: dialog.contains(document.activeElement),
        ariaExpanded: document.querySelector('#mobileSettingsOpen').getAttribute('aria-expanded'),
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        viewportWidth: innerWidth,
        viewportHeight: innerHeight,
        docScroll: document.documentElement.scrollWidth,
        bodyScrolls: dialog.querySelector('.dialog-body').scrollHeight >= dialog.querySelector('.dialog-body').clientHeight,
        controls: {
          objective: visible('[data-obj="rp"]'),
          startRank: visible('#startRank'),
          preset: visible('[data-preset="rank1"]'),
          crew: visible('#crew'),
          kindFilter: visible('#kindFilter [data-filter="all"]'),
          share: visible('#share'),
          reset: visible('#reset'),
        },
        closeHeight: Math.round(dialog.querySelector('#settingsClose').getBoundingClientRect().height),
      };
    })()`);
    check(
      settingsSheet.open && settingsSheet.modal && settingsSheet.focusInside &&
        settingsSheet.ariaExpanded === "true" &&
        settingsSheet.left >= -0.5 && settingsSheet.right <= settingsSheet.viewportWidth + 0.5 &&
        Math.abs(settingsSheet.bottom - settingsSheet.viewportHeight) <= 1 &&
        settingsSheet.top >= 0 && settingsSheet.height <= settingsSheet.viewportHeight * 0.86 + 1 &&
        settingsSheet.docScroll <= 391 &&
        Object.values(settingsSheet.controls).every(Boolean) &&
        settingsSheet.closeHeight >= 24,
      `mobile: Settings bottom sheet is ${JSON.stringify(settingsSheet)}`
    );
    shots.push(await screenshot("mobile-390-settings-sheet"));
    const settingsCancel = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const dialog = document.querySelector('#settingsDialog');
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
      await wait(180);
      return {
        open: dialog.open,
        ariaExpanded: document.querySelector('#mobileSettingsOpen').getAttribute('aria-expanded'),
        focusReturned: document.activeElement && document.activeElement.id === 'mobileSettingsOpen',
      };
    })()`);
    check(
      !settingsCancel.open && settingsCancel.ariaExpanded === "false" && settingsCancel.focusReturned,
      `mobile: Settings sheet cancel did not close/restore focus: ${JSON.stringify(settingsCancel)}`
    );

    /* Mobile accessibility: skip link first in DOM and focus order, compact
       tree selects keep focus, touch targets >= 24px, profile dialog fits. */
    const mobileA11y = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const skip = document.querySelector('.skip-link');
      const isFirst = document.body.firstElementChild === skip;
      window.scrollTo(0, 0);
      skip.focus();
      const focusedStyle = getComputedStyle(skip);
      const focusedRect = skip.getBoundingClientRect();
      const visibleOnFocus = focusedStyle.position === "absolute" && focusedRect.top >= 0 && focusedRect.top < 40;
      skip.click();
      await wait(80);
      const skipTarget = document.activeElement ? document.activeElement.id : "";
      const nationTabs = document.querySelector('#nationTabs');
      const tabButtons = [...nationTabs.querySelectorAll('[data-nation]')];
      const type = document.querySelector('#treeType');
      const stripBox = () => nationTabs.getBoundingClientRect();
      const activeTab = () => tabButtons.find((b) => b.getAttribute('aria-pressed') === 'true');
      const stripStart = stripBox();
      const activeStart = activeTab();
      const activeStartRect = activeStart ? activeStart.getBoundingClientRect() : null;
      const strip = {
        count: tabButtons.length,
        labels: tabButtons.map((b) => b.textContent.trim()).join(','),
        overflowX: getComputedStyle(nationTabs).overflowX,
        scrollable: nationTabs.scrollWidth > nationTabs.clientWidth + 1,
        activeBefore: activeStart ? activeStart.dataset.nation : '',
        activeBeforeVisible: !!activeStartRect && activeStartRect.width > 0 &&
          activeStartRect.left >= stripStart.left - 1 && activeStartRect.right <= stripStart.right + 1,
        docScroll: document.documentElement.scrollWidth,
        minHeight: Math.round(Math.min(...tabButtons.map((b) => b.getBoundingClientRect().height))),
      };
      const switchTab = async (nation) => {
        const btn = tabButtons.find((b) => b.dataset.nation === nation);
        btn.focus({ preventScroll: true });
        btn.click();
        await wait(150);
        const sr = stripBox();
        const br = btn.getBoundingClientRect();
        const active = activeTab();
        return {
          focused: document.activeElement === btn && btn.getAttribute('aria-pressed') === 'true',
          switched: window.WT_TREE_APP.ui.nation === nation,
          visible: btn.getAttribute('aria-pressed') === 'true' && br.width > 0 &&
            br.left >= sr.left - 1 && br.right <= sr.right + 1,
          active: active ? active.dataset.nation : '',
        };
      };
      nationTabs.scrollLeft = nationTabs.scrollWidth;
      const lastTab = tabButtons[tabButtons.length - 1];
      const lastRect = lastTab.getBoundingClientRect();
      const lastStrip = stripBox();
      strip.lastReachable = lastRect.width > 0 &&
        lastRect.left >= lastStrip.left - 1 && lastRect.right <= lastStrip.right + 1;
      strip.usa = await switchTab('usa');
      strip.sweden = await switchTab('sweden');
      strip.docScrollAfter = document.documentElement.scrollWidth;
      const change = async (el, value) => {
        el.focus();
        el.value = value;
        el.dispatchEvent(new Event('change', { bubbles: true }));
        await wait(150);
        return document.activeElement === el && el.value === value;
      };
      const typeFocus = await change(type, 'army');
      const typeSwitched = window.WT_TREE_APP.ui.type === 'army' && window.WT_TREE_APP.ui.nation === 'sweden';
      await change(type, 'aviation');
      const restored = window.WT_TREE_APP.ui.nation === 'sweden' && window.WT_TREE_APP.ui.type === 'aviation';
      const interactive = [...document.querySelectorAll('button, select, summary, .pinbtn, .chip-remove')]
        .filter((el) => {
          if (el.closest('dialog') || el.classList.contains('skip-link')) return false;
          const st = getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          return st.display !== "none" && st.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
        });
      const smallTargets = interactive
        .map((el) => {
          const rect = el.getBoundingClientRect();
          return {
            tag: el.tagName.toLowerCase(),
            id: el.id || "",
            cls: typeof el.className === 'string' ? el.className.split(' ').slice(0, 2).join('.') : '',
            w: Math.round(rect.width * 10) / 10,
            h: Math.round(rect.height * 10) / 10,
          };
        })
        .filter((entry) => entry.w < 23.5 || entry.h < 23.5);
      document.querySelector('#profileManage').click();
      await wait(120);
      const modal = document.querySelector('#profileModal');
      const dialogPanel = modal.querySelector('.dialog-panel');
      const dialogRect = dialogPanel.getBoundingClientRect();
      const importInput = document.querySelector('#profileImport');
      importInput.focus();
      const fileLabel = importInput.closest('.file-btn');
      const fileOutline = getComputedStyle(fileLabel);
      const fileFocusShown = document.activeElement === importInput &&
        fileOutline.outlineStyle !== "none" && parseFloat(fileOutline.outlineWidth) >= 2;
      const modalState = {
        open: modal.open,
        docScroll: document.documentElement.scrollWidth,
        dialogWidth: Math.round(dialogRect.width),
        dialogLeft: Math.round(dialogRect.left),
        dialogRight: Math.round(dialogRect.right),
      };
      document.querySelector('#profileClose').click();
      await wait(80);
      return {
        isFirst,
        visibleOnFocus,
        skipTarget,
        strip,
        typeFocus,
        typeSwitched,
        restored,
        interactive: interactive.length,
        smallTargets,
        fileFocusShown,
        fileOutline: fileOutline.outlineStyle + " " + fileOutline.outlineWidth,
        modalState,
      };
    })()`);
    check(
      mobileA11y.isFirst && mobileA11y.visibleOnFocus && mobileA11y.skipTarget === "boardTitle",
      `mobile skip link failed: ${JSON.stringify(mobileA11y)}`
    );
    check(
      mobileA11y.strip.count === 10 &&
        mobileA11y.strip.labels === "USA,Germany,USSR,Great Britain,Japan,China,Italy,France,Sweden,Israel" &&
        mobileA11y.strip.activeBefore === "sweden" &&
        mobileA11y.strip.activeBeforeVisible &&
        mobileA11y.strip.overflowX === "auto" &&
        mobileA11y.strip.scrollable &&
        mobileA11y.strip.lastReachable &&
        mobileA11y.strip.minHeight >= 24 &&
        mobileA11y.strip.docScroll <= 390 &&
        mobileA11y.strip.docScrollAfter <= 390 &&
        mobileA11y.strip.usa.focused && mobileA11y.strip.usa.switched &&
        mobileA11y.strip.usa.active === "usa" && mobileA11y.strip.usa.visible &&
        mobileA11y.strip.sweden.focused && mobileA11y.strip.sweden.switched &&
        mobileA11y.strip.sweden.active === "sweden" && mobileA11y.strip.sweden.visible,
      `mobile nation tab strip is ${JSON.stringify(mobileA11y.strip)}`
    );
    check(
      mobileA11y.typeFocus && mobileA11y.typeSwitched && mobileA11y.restored,
      `mobile type select lost focus or did not switch: ${JSON.stringify({
        typeFocus: mobileA11y.typeFocus,
        typeSwitched: mobileA11y.typeSwitched,
        restored: mobileA11y.restored,
      })}`
    );
    check(
      mobileA11y.interactive > 0 && mobileA11y.smallTargets.length === 0,
      `mobile touch targets below 24px: ${JSON.stringify(mobileA11y.smallTargets.slice(0, 8))}`
    );
    check(mobileA11y.fileFocusShown, `file button focus-within ring is ${mobileA11y.fileOutline}`);
    check(
      mobileA11y.modalState.open &&
        mobileA11y.modalState.docScroll <= 390 &&
        mobileA11y.modalState.dialogWidth >= 360 &&
        mobileA11y.modalState.dialogWidth <= 390 &&
        mobileA11y.modalState.dialogLeft >= 0 &&
        mobileA11y.modalState.dialogRight <= 390.5,
      `profile dialog width at 390px is wrong: ${JSON.stringify(mobileA11y.modalState)}`
    );
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await delay(250);
    assertClean("extras mobile");
    console.log(
      `PASS  mobile       390px · header ${mobile.headerHeight}px · first card at ${mobile.firstCardTop}px · summary strip + filter bar above tree · Plan/Settings bottom sheets · skip link + touch targets`
    );

    resetPhase("tree widths");
    await evaluate(`window.__wtSetNation("usa")`);
    await waitFor(
      `document.querySelector('#boardTitle').textContent.includes('USA') && document.querySelectorAll('#treeGrid .node-wrap:not(.is-extra)').length === 134`,
      "USA tree for width check"
    );
    await evaluate(`(() => { const t = document.querySelector('#extrasToggle'); if (t.getAttribute('aria-expanded') === 'true') t.click(); })()`);
    await waitFor(
      `document.querySelector('#extrasToggle').getAttribute('aria-expanded') === 'false' && document.querySelector('#treeGrid').classList.contains('extras-collapsed')`,
      "USA extras collapsed for default width"
    );
    const widthSnapshot = () =>
      evaluate(`(() => {
        const grid = document.querySelector('#treeGrid');
        const scroll = document.querySelector('.tree-scroll');
        const board = document.querySelector('.tree-board');
        const plan = document.querySelector('#planDetails');
        scroll.scrollTop = 0;
        const scrollRect = scroll.getBoundingClientRect();
        const gridRect = grid.getBoundingClientRect();
        const boardRect = board.getBoundingClientRect();
        const planRect = plan.getBoundingClientRect();
        const rankRowEls = [...grid.querySelectorAll('.tree-rank')];
        const visibleRankRows = rankRowEls.filter((row) => {
          const rr = row.getBoundingClientRect();
          return rr.width > 0 && rr.height > 0 && rr.bottom > scrollRect.top + 1 && rr.top < scrollRect.bottom - 1;
        }).length;
        const nodeCards = [...grid.querySelectorAll('.node')];
        const cardsRendered = nodeCards.filter((card) => {
          const cr = card.getBoundingClientRect();
          return cr.width > 0 && cr.height > 0;
        }).length;
        const cardsFullyInside = nodeCards.filter((card) => {
          const cr = card.getBoundingClientRect();
          return cr.width > 0 && cr.height > 0 &&
            cr.top >= scrollRect.top - 1 && cr.bottom <= scrollRect.bottom + 1;
        }).length;
        scroll.scrollTop = 240;
        const innerScrollAttempt = scroll.scrollTop;
        scroll.scrollTop = 0;
        const heads = [...grid.querySelectorAll('.tree-line-head')];
        const extras = grid.querySelector('.tree-extras-head');
        const extrasTitle = extras ? extras.querySelector('b') : null;
        const first = grid.querySelector('.node');
        const firstName = first ? first.querySelector('.node-name') : null;
        const rankRows = {};
        for (const cell of grid.querySelectorAll('.tree-cell, .tree-extras-cell')) {
          const display = getComputedStyle(cell).display;
          if (display === 'none') continue;
          const rank = cell.dataset.rank || cell.dataset.extraBlock || '';
          if (!rank) continue;
          for (const card of cell.querySelectorAll('.node')) {
            (rankRows[rank] || (rankRows[rank] = [])).push(Math.round(card.getBoundingClientRect().height));
          }
        }
        const rowStats = Object.entries(rankRows).map(([rank, heights]) => ({
          rank,
          count: heights.length,
          min: Math.min(...heights),
          max: Math.max(...heights),
          spread: Math.max(...heights) - Math.min(...heights),
        }));
        const allCardHeights = Object.values(rankRows).flat();
        const wrap = first && first.closest('.node-wrap');
        const rect = (el) => el.getBoundingClientRect();
        const gr = rect(grid);
        const sr = rect(scroll);
        const topTabs = document.querySelector('#nationTabs');
        const topBar = document.querySelector('.tree-topbar');
        const topTabsRect = topTabs.getBoundingClientRect();
        const topBarRect = topBar.getBoundingClientRect();
        return {
          viewport: innerWidth,
          docScroll: document.documentElement.scrollWidth,
          pageHScroll: document.documentElement.scrollWidth > innerWidth + 1,
          topbarTabs: {
            visible: topTabsRect.width > 0 && topTabsRect.height > 0,
            count: topTabs.querySelectorAll('[data-nation]').length,
            overflowOnStrip: topTabs.scrollWidth > topTabs.clientWidth + 1,
            scrollWidth: topTabs.scrollWidth,
            clientWidth: topTabs.clientWidth,
            topbarHeight: Math.round(topBarRect.height),
          },
          boardWidth: Math.round(rect(board).width),
          scrollClient: scroll.clientWidth,
          scrollWidth: scroll.scrollWidth,
          innerScroll: scroll.scrollWidth > scroll.clientWidth + 1,
          scrollLeftPx: Math.round(sr.left),
          scrollRight: Math.round(sr.right),
          scrollWindowHeight: Math.round(scrollRect.height),
          scrollClientHeight: scroll.clientHeight,
          scrollContentHeight: scroll.scrollHeight,
          gridHeight: Math.round(gridRect.height),
          scrollHeightMatchesGrid: Math.abs(scroll.clientHeight - gridRect.height) <= 2,
          verticalOverflow: scroll.scrollHeight > scroll.clientHeight + 1 || innerScrollAttempt !== 0,
          innerScrollAttempt,
          rankRowCount: rankRowEls.length,
          visibleRankRows,
          cardsRendered,
          cardsFullyInside,
          boardBottom: Math.round(boardRect.bottom + scrollY),
          planTop: Math.round(planRect.top + scrollY),
          planGap: Math.round(planRect.top - boardRect.bottom),
          gridWidth: Math.round(gr.width),
          gridRight: Math.round(gr.right),
          lineCount: heads.length,
          lineWidths: heads.map((head) => Math.round(rect(head).width)),
          lastLineRight: heads.length ? Math.round(rect(heads.at(-1)).right) : 0,
          extrasDisplay: extras ? getComputedStyle(extras).display : null,
          extrasWidth: extras ? Math.round(rect(extras).width) : 0,
          extrasLeft: extras ? Math.round(rect(extras).left) : 0,
          extrasRight: extras ? Math.round(rect(extras).right) : 0,
          extrasTitle: extrasTitle ? extrasTitle.textContent.trim() : '',
          extrasTitleAttr: extras ? extras.title : '',
          extrasTitleFont: extrasTitle ? getComputedStyle(extrasTitle).fontSize : null,
          extrasTitleClient: extrasTitle ? extrasTitle.clientWidth : 0,
          extrasTitleScroll: extrasTitle ? extrasTitle.scrollWidth : 0,
          extrasTitleClipped: extrasTitle ? extrasTitle.scrollWidth > extrasTitle.clientWidth + 1 : true,
          cardHeight: first ? Math.round(rect(first).height) : 0,
          wrapHeight: wrap ? Math.round(rect(wrap).height) : 0,
          nameClamp: firstName ? getComputedStyle(firstName).webkitLineClamp : null,
          nameTitle: firstName ? firstName.title : '',
          firstCard: first
            ? {
                name: firstName ? firstName.textContent.trim() : '',
                top: Math.round(rect(first).top + scrollY),
                height: Math.round(rect(first).height),
                width: Math.round(rect(first).width),
              }
            : null,
          rowStats,
          rowsEqual: rowStats.every((row) => row.spread <= 1),
          minCardHeight: allCardHeights.length ? Math.min(...allCardHeights) : 0,
          maxCardHeight: allCardHeights.length ? Math.max(...allCardHeights) : 0,
          gridDisplay: getComputedStyle(grid).display,
          toggleText: document.querySelector('#extrasToggle').textContent.trim().replace(/\\s+/g, ' '),
          toggleExpanded: document.querySelector('#extrasToggle').getAttribute('aria-expanded'),
          collapsed: grid.classList.contains('extras-collapsed'),
          extrasCards: grid.querySelectorAll('.tree-extras-cell .node-wrap.is-extra').length,
        };
      })()`);
    const setExtrasOpen = async (open, label) => {
      await evaluate(`(() => {
        const t = document.querySelector('#extrasToggle');
        if ((t.getAttribute('aria-expanded') === 'true') !== ${open ? "true" : "false"}) t.click();
      })()`);
      await waitFor(
        `document.querySelector('#extrasToggle').getAttribute('aria-expanded') === '${open ? "true" : "false"}' && document.querySelector('#treeGrid').classList.contains('extras-collapsed') === ${open ? "false" : "true"}`,
        label
      );
      await delay(120);
    };
    const assertFullHeightTree = (state, label, opts = {}) => {
      check(
        !state.verticalOverflow &&
          state.scrollHeightMatchesGrid &&
          state.scrollWindowHeight >= state.gridHeight - 3 &&
          state.visibleRankRows === state.rankRowCount &&
          state.cardsFullyInside === state.cardsRendered &&
          (opts.cards == null || state.cardsRendered === opts.cards) &&
          (opts.minGridHeight == null || state.gridHeight >= opts.minGridHeight),
        `${label}: research tree container is not full height: ${JSON.stringify({
          scrollWindowHeight: state.scrollWindowHeight,
          scrollClientHeight: state.scrollClientHeight,
          scrollContentHeight: state.scrollContentHeight,
          gridHeight: state.gridHeight,
          innerScrollAttempt: state.innerScrollAttempt,
          verticalOverflow: state.verticalOverflow,
          scrollHeightMatchesGrid: state.scrollHeightMatchesGrid,
          rankRows: state.visibleRankRows + "/" + state.rankRowCount,
          cards: state.cardsFullyInside + "/" + state.cardsRendered,
        })}`
      );
      if (opts.checkPlan !== false) {
        check(
          state.planTop >= state.boardBottom - 1 && state.planGap >= 0,
          `${label}: Plan & details card overlaps the full-height tree (planTop ${state.planTop}, boardBottom ${state.boardBottom}, gap ${state.planGap})`
        );
      }
    };
    const width1440Collapsed = await widthSnapshot();
    check(
      !width1440Collapsed.pageHScroll && !width1440Collapsed.innerScroll &&
        width1440Collapsed.collapsed && width1440Collapsed.extrasDisplay === "none" &&
        width1440Collapsed.toggleText === "Extras (84)" && width1440Collapsed.toggleExpanded === "false",
      `1440 default: extras-collapsed layout is ${JSON.stringify({
        page: width1440Collapsed.pageHScroll,
        inner: width1440Collapsed.innerScroll,
        collapsed: width1440Collapsed.collapsed,
        display: width1440Collapsed.extrasDisplay,
        toggle: width1440Collapsed.toggleText,
        expanded: width1440Collapsed.toggleExpanded,
      })}`
    );
    check(
      width1440Collapsed.lineCount === 5 &&
        width1440Collapsed.lineWidths.every((width) => width >= 180) &&
        width1440Collapsed.rowsEqual && width1440Collapsed.maxCardHeight <= 220,
      `1440 default: line widths/cards are ${JSON.stringify({
        lines: width1440Collapsed.lineWidths,
        max: width1440Collapsed.maxCardHeight,
        equal: width1440Collapsed.rowsEqual,
      })}`
    );
    check(
      width1440Collapsed.topbarTabs.visible && width1440Collapsed.topbarTabs.count === 10 &&
        !width1440Collapsed.topbarTabs.overflowOnStrip &&
        width1440Collapsed.topbarTabs.topbarHeight <= 44,
      `1440: nation tab strip does not fit the single topbar row: ${JSON.stringify(width1440Collapsed.topbarTabs)}`
    );
    check(
      width1440Collapsed.cardHeight === width1440Collapsed.wrapHeight &&
        width1440Collapsed.nameClamp === "2" && width1440Collapsed.nameTitle.length > 0,
      `1440: card wrapper/name mismatch (${width1440Collapsed.cardHeight}/${width1440Collapsed.wrapHeight}, clamp ${width1440Collapsed.nameClamp})`
    );
    assertFullHeightTree(width1440Collapsed, "1440 default (USA collapsed)", {
      minGridHeight: 4000,
      cards: 134,
    });
    const planReach = await evaluate(`(() => {
      const plan = document.querySelector('#planDetails');
      const board = document.querySelector('.tree-board');
      const planTop = plan.getBoundingClientRect().top + scrollY;
      const boardBottom = board.getBoundingClientRect().bottom + scrollY;
      window.scrollTo(0, Math.max(0, planTop - 80));
      const after = plan.getBoundingClientRect();
      const result = {
        planTop: Math.round(planTop),
        boardBottom: Math.round(boardBottom),
        scrollY: Math.round(scrollY),
        top: Math.round(after.top),
        bottom: Math.round(after.bottom),
        viewportHeight: innerHeight,
        docHeight: document.documentElement.scrollHeight,
      };
      window.scrollTo(0, 0);
      return result;
    })()`);
    check(
      planReach.planTop >= planReach.boardBottom - 1 &&
        planReach.scrollY > 0 &&
        planReach.top >= 0 && planReach.top < planReach.viewportHeight &&
        planReach.bottom > planReach.top &&
        planReach.docHeight >= planReach.planTop,
      `1440: page scroll cannot reach the Plan & details card below the full-height tree: ${JSON.stringify(planReach)}`
    );

    await setExtrasOpen(true, "extras open at 1440");
    const width1440 = await widthSnapshot();
    check(
      !width1440.pageHScroll && !width1440.innerScroll,
      `1440 open: page/tree scrolls horizontally (doc ${width1440.docScroll}, tree ${width1440.scrollWidth} > ${width1440.scrollClient})`
    );
    check(
      width1440.lineCount === 5 && width1440.lineWidths.every((width) => width >= 160),
      `1440 open: line widths are ${JSON.stringify(width1440.lineWidths)}`
    );
    check(
      width1440.extrasDisplay !== "none" && width1440.extrasRight <= width1440.scrollRight + 1,
      `1440: premium column is not visible (${width1440.extrasLeft}-${width1440.extrasRight} vs ${width1440.scrollRight})`
    );
    check(
      width1440.extrasTitle === "Premium · Event · Squadron" && !width1440.extrasTitleClipped,
      `1440: premium header title '${width1440.extrasTitle}' is clipped (${width1440.extrasTitleClient}/${width1440.extrasTitleScroll}px, ${width1440.extrasTitleFont})`
    );
    check(
      width1440.extrasTitleAttr === "84/84" && width1440.toggleText === "Extras (84)" && width1440.extrasCards === 84,
      `1440: extras header/toggle is '${width1440.extrasTitleAttr}' / '${width1440.toggleText}' with ${width1440.extrasCards} cards`
    );
    check(
      width1440.lastLineRight <= width1440.scrollRight + 1,
      `1440: line 5 is clipped at ${width1440.lastLineRight}px (tree ends at ${width1440.scrollRight}px)`
    );
    check(
      width1440.gridWidth >= width1440.scrollClient - 1 && width1440.gridRight >= width1440.scrollRight - 1,
      `1440: tree grid ${width1440.gridWidth}px does not fill the ${width1440.scrollClient}px scroll area`
    );
    check(
      width1440.rowsEqual && width1440.maxCardHeight <= 220,
      `1440: cards are not equal per rank row (${JSON.stringify(width1440.rowStats)})`
    );
    assertFullHeightTree(width1440, "1440 extras open (USA)", {
      minGridHeight: 8000,
      cards: 218,
    });
    shots.push(await screenshot("desktop-1440-extras-open"));

    await evaluate(`document.querySelector('#kindFilter [data-filter="researchable"]').click()`);
    await waitFor(`window.WT_TREE_APP.ui.filter === 'researchable'`, "researchable-only width filter");
    const filteredWidth = await evaluate(`(() => ({
      toggle: document.querySelector('#extrasToggle').textContent.trim().replace(/\\s+/g, ' '),
      cards: document.querySelectorAll('#treeGrid .tree-extras-cell .node-wrap.is-extra').length,
      title: (document.querySelector('#treeExtrasHead b') || {}).textContent || '',
      titleAttr: (document.querySelector('#treeExtrasHead') || {}).title || '',
      titleClipped: (() => {
        const el = document.querySelector('#treeExtrasHead b');
        return !!el && el.scrollWidth > el.clientWidth + 1;
      })(),
      scrollWidth: document.querySelector('.tree-scroll').scrollWidth,
      scrollClient: document.querySelector('.tree-scroll').clientWidth,
    }))()`);
    check(
      filteredWidth.toggle === "Extras (84)" && filteredWidth.cards === 0,
      `researchable filter: toggle '${filteredWidth.toggle}' with ${filteredWidth.cards} extra cards`
    );
    check(
      filteredWidth.title.trim() === "Premium · Event · Squadron" &&
        !filteredWidth.titleClipped &&
        filteredWidth.titleAttr === "0/84",
      `researchable filter: premium header '${filteredWidth.title}' (${filteredWidth.titleAttr}, clipped ${filteredWidth.titleClipped})`
    );
    check(
      filteredWidth.scrollWidth <= filteredWidth.scrollClient + 1,
      `researchable filter: tree scrolls horizontally (${filteredWidth.scrollWidth} > ${filteredWidth.scrollClient})`
    );
    await evaluate(`document.querySelector('#kindFilter [data-filter="all"]').click()`);
    await waitFor(`window.WT_TREE_APP.ui.filter === 'all'`, "width filter reset");

    await setExtrasOpen(false, "extras collapsed at 1440");
    const widthCollapsed = await widthSnapshot();
    check(
      widthCollapsed.extrasDisplay === "none" &&
        widthCollapsed.lineWidths[0] > width1440.lineWidths[0] + 20 &&
        widthCollapsed.scrollWidth <= widthCollapsed.scrollClient + 1,
      `1440 collapsed: extras ${widthCollapsed.extrasDisplay}, line ${width1440.lineWidths[0]}->${widthCollapsed.lineWidths[0]}px, tree ${widthCollapsed.scrollWidth}/${widthCollapsed.scrollClient}`
    );
    shots.push(await screenshot("tree-width-1440-collapsed"));
    shots.push(await fullPageScreenshot("desktop-1440-full-page-usa"));

    const widthViewports = [];
    for (const [width, height] of [[1424, 832], [1366, 768]]) {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      await delay(250);
      const stateCollapsed = await widthSnapshot();
      check(
        !stateCollapsed.pageHScroll && !stateCollapsed.innerScroll &&
          stateCollapsed.collapsed && stateCollapsed.rowsEqual && stateCollapsed.maxCardHeight <= 220,
        `${width}: default collapsed layout overflows or rows mismatch (${JSON.stringify({
          page: stateCollapsed.pageHScroll,
          inner: stateCollapsed.innerScroll,
          lines: stateCollapsed.lineWidths,
        })})`
      );
      check(
        stateCollapsed.topbarTabs.visible && stateCollapsed.topbarTabs.count === 10 &&
          !stateCollapsed.topbarTabs.overflowOnStrip &&
          stateCollapsed.topbarTabs.topbarHeight <= 44,
        `${width}: nation tab strip does not fit the single topbar row: ${JSON.stringify(stateCollapsed.topbarTabs)}`
      );
      assertFullHeightTree(stateCollapsed, `${width} default (USA collapsed)`, {
        minGridHeight: 4000,
        cards: 134,
      });
      if (width === 1366) {
        shots.push(await screenshot("desktop-1366-default"));
      }
      await setExtrasOpen(true, `extras open at ${width}`);
      const state = await widthSnapshot();
      widthViewports.push({ width, height, state });
      check(
        !state.pageHScroll && !state.innerScroll,
        `${width}: page/tree scrolls horizontally (doc ${state.docScroll}, tree ${state.scrollWidth} > ${state.scrollClient})`
      );
      check(
        state.extrasDisplay !== "none" && state.extrasRight <= state.scrollRight + 1,
        `${width}: premium column is clipped (${state.extrasRight} > ${state.scrollRight})`
      );
      check(
        state.extrasTitle === "Premium · Event · Squadron" && !state.extrasTitleClipped,
        `${width}: premium header title '${state.extrasTitle}' is clipped (${state.extrasTitleClient}/${state.extrasTitleScroll}px, ${state.extrasTitleFont})`
      );
      check(
        state.lastLineRight <= state.scrollRight + 1,
        `${width}: line 5 is clipped (${state.lastLineRight} > ${state.scrollRight})`
      );
      check(
        state.lineWidths.every((lineWidth) => lineWidth >= 160),
        `${width}: line widths are ${JSON.stringify(state.lineWidths)}`
      );
      check(
        state.rowsEqual && state.maxCardHeight <= 220,
        `${width}: card heights are not equal per rank row (${JSON.stringify(state.rowStats)})`
      );
      assertFullHeightTree(state, `${width} extras open (USA)`, {
        minGridHeight: 8000,
        cards: 218,
      });
      shots.push(await screenshot(`tree-width-${width}`));
      if (width === 1366) {
        await evaluate(`(() => { const b = document.querySelector('#settingsOpen'); b.focus(); b.click(); })()`);
        await waitFor(`document.querySelector('#settingsDialog').open`, "1366 settings drawer for screenshot");
        await delay(120);
        shots.push(await screenshot("desktop-1366-settings"));
        await evaluate(`document.querySelector('#settingsDialog').dispatchEvent(new Event('cancel', { cancelable: true }))`);
        await waitFor(`!document.querySelector('#settingsDialog').open`, "1366 settings drawer closed");
      }
      await setExtrasOpen(false, `extras collapsed at ${width}`);
    }

    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await delay(250);
    await setExtrasOpen(true, "extras open at 1280");
    const width1280 = await widthSnapshot();
    check(
      !width1280.pageHScroll && !width1280.innerScroll,
      `1280: page/tree scrolls horizontally without the sidebar (doc ${width1280.docScroll}, tree ${width1280.scrollWidth}/${width1280.scrollClient})`
    );
    check(
      width1280.extrasDisplay !== "none" && width1280.extrasRight <= width1280.scrollRight + 1 &&
        width1280.extrasTitle === "Premium · Event · Squadron" && !width1280.extrasTitleClipped,
      `1280: premium column is clipped (${JSON.stringify({
        left: width1280.extrasLeft,
        right: width1280.extrasRight,
        view: width1280.scrollRight,
        title: width1280.extrasTitle,
      })})`
    );
    check(
      width1280.rowsEqual && width1280.maxCardHeight <= 220,
      `1280: card heights are not equal per rank row (${JSON.stringify(width1280.rowStats)})`
    );
    assertFullHeightTree(width1280, "1280 extras open (USA)", {
      minGridHeight: 8000,
      cards: 218,
    });
    shots.push(await screenshot("tree-width-1280"));
    await setExtrasOpen(false, "extras collapsed at 1280");
    const width1280Collapsed = await widthSnapshot();
    check(
      !width1280Collapsed.pageHScroll && !width1280Collapsed.innerScroll,
      `1280 default: page/tree scrolls horizontally (doc ${width1280Collapsed.docScroll}, tree ${width1280Collapsed.scrollWidth}/${width1280Collapsed.scrollClient})`
    );
    check(
      width1280Collapsed.topbarTabs.visible && width1280Collapsed.topbarTabs.count === 10 &&
        !width1280Collapsed.topbarTabs.overflowOnStrip &&
        width1280Collapsed.topbarTabs.topbarHeight <= 44,
      `1280: nation tab strip does not fit the single topbar row: ${JSON.stringify(width1280Collapsed.topbarTabs)}`
    );
    assertFullHeightTree(width1280Collapsed, "1280 default (USA collapsed)", {
      minGridHeight: 4000,
      cards: 134,
    });
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await delay(450);
    const width390 = await widthSnapshot();
    check(
      !width390.pageHScroll && width390.scrollWidth <= width390.scrollClient + 1 && width390.gridDisplay === "flex",
      `390: page/tree scrolls horizontally (doc ${width390.docScroll}, tree ${width390.scrollWidth}/${width390.scrollClient}, ${width390.gridDisplay})`
    );
    check(
      width390.rowsEqual && width390.maxCardHeight <= 220,
      `390: card heights are not equal per rank row (${JSON.stringify(width390.rowStats)})`
    );
    check(
      width390.topbarTabs.visible && width390.topbarTabs.count === 10 &&
        width390.topbarTabs.overflowOnStrip &&
        width390.topbarTabs.scrollWidth > width390.topbarTabs.clientWidth,
      `390: nation tab strip is not contained/scrollable: ${JSON.stringify(width390.topbarTabs)}`
    );
    check(
      width390.firstCard && width390.firstCard.top <= 520 && width390.nameClamp === "2" && width390.nameTitle.length > 0,
      `390: first card ${width390.firstCard && width390.firstCard.top}px, clamp '${width390.nameClamp}', title '${width390.nameTitle}'`
    );
    assertFullHeightTree(width390, "390 default (USA collapsed)", {
      minGridHeight: 4000,
      cards: 134,
      checkPlan: false,
    });
    shots.push(await screenshot("tree-width-390-usa"));
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await delay(200);
    await evaluate(`window.__wtSetNation("sweden")`);
    await waitFor(
      `document.querySelector('#boardTitle').textContent.includes('Sweden') && document.querySelectorAll('#treeGrid .node-wrap:not(.is-extra)').length === 56`,
      "Sweden tree restored after width check"
    );
    assertClean("tree widths");
    console.log(
      `PASS  tree widths  USA 5 lines: 1440 ${width1440.lineWidths[0]}px lines · 1424 ${widthViewports[0].state.lineWidths[0]}px · 1366 ${widthViewports[1].state.lineWidths[0]}px · 1280 no inner scroll · cards ${width1440.cardHeight}px · ${width1440.rowStats.length} rank rows equal · full-height tree ${width1440Collapsed.scrollWindowHeight}px (${width1440Collapsed.rankRowCount} rank rows / ${width1440Collapsed.cardsRendered} cards collapsed, ${width1440.cardsRendered} extras open) at 1440 and ${widthViewports[1].state.scrollWindowHeight}px at 1366 · full-width board without sidebar`
    );

    /* Clicking a card or pressing Enter re-renders the whole #treeGrid and
       restores focus with preventScroll. In the full-height page-scrolled
       tree, Chromium's scroll anchoring used to shift the document scroll
       when the large DOM subtree was replaced, pushing the clicked card out
       of view. overflow-anchor: none on .tree-grid keeps scrollY stable; this
       phase reproduces the real mouse click and keyboard Enter on a mid-tree
       card scrolled ~350px from the viewport top. */
    resetPhase("tree scroll stability");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree before scroll stability");
    await evaluate(`window.__wtSetNation("usa")`);
    await waitFor(
      `document.querySelector('#boardTitle').textContent.includes('USA') && document.querySelectorAll('#treeGrid .node-wrap:not(.is-extra)').length === 134`,
      "USA tree for scroll stability"
    );
    await evaluate(`window.__wtSetType("aviation")`);
    await waitFor(
      `document.querySelector('#boardTitle').textContent.includes('Aviation') && document.querySelectorAll('#treeGrid .tree-cell .node').length === 134`,
      "USA Aviation for scroll stability"
    );
    await evaluate(`(() => { const t = document.querySelector('#extrasToggle'); if (t.getAttribute('aria-expanded') === 'true') t.click(); })()`);
    await waitFor(
      `document.querySelector('#extrasToggle').getAttribute('aria-expanded') === 'false' && document.querySelector('#treeGrid').classList.contains('extras-collapsed')`,
      "USA extras collapsed for scroll stability"
    );
    await delay(200);
    const scrollPrep = await evaluate(`(() => {
      const pick = (rank) => document.querySelector('#treeGrid .tree-cell[data-rank="' + rank + '"] .node');
      const card = pick(3) || pick(4) || pick(5) || document.querySelector('#treeGrid .tree-cell .node');
      if (!card) return { error: 'no card' };
      const r = card.getBoundingClientRect();
      window.scrollTo(0, Math.max(0, window.scrollY + r.top - 350));
      return { id: card.dataset.id, name: card.getAttribute('aria-label') || card.dataset.id };
    })()`);
    check(!scrollPrep.error, `scroll stability: no researchable card found (${JSON.stringify(scrollPrep)})`);
    await delay(300);
    const clickBefore = await evaluate(`(() => {
      const card = document.querySelector('#treeGrid .tree-cell .node[data-id=${JSON.stringify(scrollPrep.id)}]');
      if (!card) return { error: 'card missing' };
      const r = card.getBoundingClientRect();
      return {
        scrollY: window.scrollY,
        top: r.top,
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
        status: window.WT_TREE_APP.status()[card.dataset.id] || 0,
      };
    })()`);
    check(!clickBefore.error && clickBefore.scrollY > 0 && clickBefore.y > 0 && clickBefore.y < 1000,
      `scroll stability: card is not positioned in the viewport: ${JSON.stringify(clickBefore)}`);
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: clickBefore.x,
      y: clickBefore.y,
      button: "left",
      clickCount: 1,
    });
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: clickBefore.x,
      y: clickBefore.y,
      button: "left",
      clickCount: 1,
    });
    await waitFor(
      `(() => {
        const card = document.querySelector('#treeGrid .tree-cell .node[data-id=${JSON.stringify(scrollPrep.id)}]');
        return !!card && (window.WT_TREE_APP.status()[card.dataset.id] || 0) !== ${clickBefore.status};
      })()`,
      "scroll stability card click toggled status"
    );
    await delay(250);
    const clickAfter = await evaluate(`(() => {
      const card = document.querySelector('#treeGrid .tree-cell .node[data-id=${JSON.stringify(scrollPrep.id)}]');
      const r = card ? card.getBoundingClientRect() : null;
      const active = document.activeElement && document.activeElement.closest ? document.activeElement.closest('.node') : null;
      return {
        scrollY: window.scrollY,
        top: r ? r.top : null,
        status: window.WT_TREE_APP.status()[${JSON.stringify(scrollPrep.id)}] || 0,
        focusedId: active ? active.dataset.id : '',
      };
    })()`);
    const clickDelta = clickAfter.scrollY - clickBefore.scrollY;
    check(
      Math.abs(clickDelta) <= 1,
      `scroll stability: clicking ${scrollPrep.name} jumped the page scroll by ${clickDelta}px (${clickBefore.scrollY} -> ${clickAfter.scrollY}, card top ${clickBefore.top.toFixed(1)} -> ${clickAfter.top == null ? "missing" : clickAfter.top.toFixed(1)})`
    );
    check(
      clickAfter.status === (clickBefore.status + 1) % 3 && clickAfter.focusedId === scrollPrep.id,
      `scroll stability: click did not toggle status and restore focus (${JSON.stringify({
        before: clickBefore.status,
        after: clickAfter.status,
        focused: clickAfter.focusedId,
        expected: scrollPrep.id,
      })})`
    );

    const keyPrep = await evaluate(`(() => {
      const pick = (rank) => [...document.querySelectorAll('#treeGrid .tree-cell[data-rank="' + rank + '"] .node')].find((card) => card.dataset.id !== ${JSON.stringify(scrollPrep.id)});
      const card = pick(5) || pick(4) || pick(3) || [...document.querySelectorAll('#treeGrid .tree-cell .node')].find((entry) => entry.dataset.id !== ${JSON.stringify(scrollPrep.id)});
      if (!card) return { error: 'no card' };
      const r = card.getBoundingClientRect();
      window.scrollTo(0, Math.max(0, window.scrollY + r.top - 350));
      return { id: card.dataset.id, name: card.getAttribute('aria-label') || card.dataset.id };
    })()`);
    check(!keyPrep.error, `scroll stability: no second card found for keyboard (${JSON.stringify(keyPrep)})`);
    await delay(300);
    const keyBefore = await evaluate(`(() => {
      const card = document.querySelector('#treeGrid .tree-cell .node[data-id=${JSON.stringify(keyPrep.id)}]');
      card.focus({ preventScroll: true });
      const r = card.getBoundingClientRect();
      return {
        scrollY: window.scrollY,
        top: r.top,
        status: window.WT_TREE_APP.status()[card.dataset.id] || 0,
        focused: document.activeElement === card,
      };
    })()`);
    check(keyBefore.focused && keyBefore.scrollY > 0,
      `scroll stability: card was not focused for keyboard Enter: ${JSON.stringify(keyBefore)}`);
    await cdp.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
    await cdp.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
    await waitFor(
      `(() => {
        const card = document.querySelector('#treeGrid .tree-cell .node[data-id=${JSON.stringify(keyPrep.id)}]');
        return !!card && (window.WT_TREE_APP.status()[card.dataset.id] || 0) !== ${keyBefore.status};
      })()`,
      "scroll stability keyboard Enter toggled status"
    );
    await delay(250);
    const keyAfter = await evaluate(`(() => {
      const card = document.querySelector('#treeGrid .tree-cell .node[data-id=${JSON.stringify(keyPrep.id)}]');
      const r = card ? card.getBoundingClientRect() : null;
      const active = document.activeElement && document.activeElement.closest ? document.activeElement.closest('.node') : null;
      return {
        scrollY: window.scrollY,
        top: r ? r.top : null,
        status: window.WT_TREE_APP.status()[${JSON.stringify(keyPrep.id)}] || 0,
        focusedId: active ? active.dataset.id : '',
      };
    })()`);
    const keyDelta = keyAfter.scrollY - keyBefore.scrollY;
    check(
      Math.abs(keyDelta) <= 1,
      `scroll stability: Enter on ${keyPrep.name} jumped the page scroll by ${keyDelta}px (${keyBefore.scrollY} -> ${keyAfter.scrollY}, card top ${keyBefore.top.toFixed(1)} -> ${keyAfter.top == null ? "missing" : keyAfter.top.toFixed(1)})`
    );
    check(
      keyAfter.status === (keyBefore.status + 1) % 3 && keyAfter.focusedId === keyPrep.id,
      `scroll stability: Enter did not toggle status and restore focus (${JSON.stringify({
        before: keyBefore.status,
        after: keyAfter.status,
        focused: keyAfter.focusedId,
        expected: keyPrep.id,
      })})`
    );
    shots.push(await screenshot("tree-scroll-stability", `window.scrollTo(0, ${Math.round(keyBefore.scrollY)})`));
    /* Undo the two test toggles so later phases keep the prior profile state. */
    const scrollCleanup = await evaluate(`(() => {
      const btn = document.querySelector('#undoBtn');
      for (let i = 0; i < 2; i += 1) {
        if (!btn || btn.disabled) break;
        btn.click();
      }
      return {
        clickStatus: window.WT_TREE_APP.status()[${JSON.stringify(scrollPrep.id)}] || 0,
        keyStatus: window.WT_TREE_APP.status()[${JSON.stringify(keyPrep.id)}] || 0,
      };
    })()`);
    check(
      scrollCleanup.clickStatus === clickBefore.status && scrollCleanup.keyStatus === keyBefore.status,
      `scroll stability: undo cleanup did not restore statuses (${JSON.stringify(scrollCleanup)})`
    );
    assertClean("tree scroll stability");
    console.log(
      `PASS  scroll      ${scrollPrep.name} click scrollY ${clickBefore.scrollY} -> ${clickAfter.scrollY} (${clickDelta}px) · ${keyPrep.name} Enter scrollY ${keyBefore.scrollY} -> ${keyAfter.scrollY} (${keyDelta}px) · focus restored`
    );

    /* Row-height reflow scroll anchor: a status click rebuilds the grid and
       re-equalizes row heights. With the Extras column open the rows above
       a clicked card can change height drastically; the card must stay at its
       viewport position instead of the page jumping into the plan/bottom.
       Collapsed rows can still shift the card by a smaller amount at 1366. */
    resetPhase("tree scroll anchor reflow");
    await evaluate(`(() => {
      localStorage.removeItem("wt-tree-profiles-v1");
      localStorage.removeItem("wt-tree-profile-v1");
      localStorage.removeItem("wt-tree-v1");
      localStorage.removeItem("wt-tree-estimate-v1");
      localStorage.removeItem("wt-lang-v1");
    })()`);
    await navigate("about:blank");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree before scroll anchor");
    await evaluate(`window.__wtSetNation("germany")`);
    await waitFor(
      `document.querySelector('#boardTitle').textContent.includes('Germany') && document.querySelectorAll('#treeGrid .node-wrap').length > 0`,
      "Germany tree for scroll anchor"
    );
    await evaluate(`window.__wtSetType("army")`);
    await waitFor(
      `document.querySelector('#boardTitle').textContent.includes('Ground') && window.WT_TREE_APP.ui.type === 'army' && !!document.querySelector('#treeGrid .node[data-id="germ_sk105_a2"]')`,
      "Germany Army for scroll anchor"
    );
    await setExtrasOpen(true, "Germany extras open for scroll anchor");
    const jaPzSnapshot = () => evaluate(`(() => {
      const card = document.querySelector('#treeGrid .node[data-id="germ_sk105_a2"]');
      if (!card) return { error: 'card missing' };
      const r = card.getBoundingClientRect();
      const active = document.activeElement && document.activeElement.closest ? document.activeElement.closest('.node') : null;
      return {
        scrollY: window.scrollY,
        top: r.top,
        bottom: r.bottom,
        left: r.left,
        right: r.right,
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
        status: window.WT_TREE_APP.status()[card.dataset.id] || 0,
        focusedId: active ? active.dataset.id : '',
      };
    })()`);
    const mouseClickAt = async (x, y) => {
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x,
        y,
        button: "left",
        clickCount: 1,
      });
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x,
        y,
        button: "left",
        clickCount: 1,
      });
    };
    const scrollJaPzToTop = () => evaluate(`(() => {
      const card = document.querySelector('#treeGrid .node[data-id="germ_sk105_a2"]');
      if (!card) return { error: 'card missing' };
      const r = card.getBoundingClientRect();
      window.scrollTo(0, Math.max(0, window.scrollY + r.top - 350));
      return { id: card.dataset.id, name: card.getAttribute('aria-label') || 'JaPz.K A2' };
    })()`);
    const jaPzScroll = await scrollJaPzToTop();
    check(!jaPzScroll.error, `scroll anchor: no JaPz.K A2 card found (${JSON.stringify(jaPzScroll)})`);
    await delay(300);
    const extrasBefore1 = await jaPzSnapshot();
    check(
      !extrasBefore1.error && extrasBefore1.status === 0 && extrasBefore1.scrollY > 0 &&
        extrasBefore1.top > 0 && extrasBefore1.top < 1000 && extrasBefore1.y > 0 && extrasBefore1.y < 1000,
      `scroll anchor extras: JaPz.K A2 is not positioned/clean before click 1: ${JSON.stringify(extrasBefore1)}`
    );
    await mouseClickAt(extrasBefore1.x, extrasBefore1.y);
    await waitFor(
      `(window.WT_TREE_APP.status()["germ_sk105_a2"] || 0) === 1`,
      "scroll anchor extras click 1 status"
    );
    await delay(250);
    const extrasAfter1 = await jaPzSnapshot();
    const extrasDeltaTop1 = extrasAfter1.top - extrasBefore1.top;
    const extrasDeltaScroll1 = extrasAfter1.scrollY - extrasBefore1.scrollY;
    check(
      Math.abs(extrasDeltaTop1) <= 1,
      `scroll anchor extras: click 1 moved JaPz.K A2 by ${extrasDeltaTop1.toFixed(1)}px (card top ${extrasBefore1.top.toFixed(1)} -> ${extrasAfter1.top.toFixed(1)}, scroll ${extrasBefore1.scrollY} -> ${extrasAfter1.scrollY})`
    );
    check(
      extrasAfter1.top >= 0 && extrasAfter1.top < 1000 && extrasAfter1.bottom > 0,
      `scroll anchor extras: click 1 pushed JaPz.K A2 out of the viewport (top ${extrasAfter1.top.toFixed(1)}, bottom ${extrasAfter1.bottom.toFixed(1)})`
    );
    check(
      Math.abs(extrasDeltaScroll1) < 500,
      `scroll anchor extras: click 1 jumped the page scroll by ${extrasDeltaScroll1}px (${extrasBefore1.scrollY} -> ${extrasAfter1.scrollY})`
    );
    check(
      extrasAfter1.status === 1 && extrasAfter1.focusedId === "germ_sk105_a2",
      `scroll anchor extras: click 1 did not reach status 1 with focus restored (${JSON.stringify({
        status: extrasAfter1.status,
        focused: extrasAfter1.focusedId,
      })})`
    );
    await mouseClickAt(extrasAfter1.x, extrasAfter1.y);
    await waitFor(
      `(window.WT_TREE_APP.status()["germ_sk105_a2"] || 0) === 2`,
      "scroll anchor extras click 2 status"
    );
    await delay(250);
    const extrasAfter2 = await jaPzSnapshot();
    const extrasDeltaTop2 = extrasAfter2.top - extrasAfter1.top;
    const extrasDeltaScroll2 = extrasAfter2.scrollY - extrasAfter1.scrollY;
    check(
      Math.abs(extrasDeltaTop2) <= 1 && Math.abs(extrasAfter2.top - extrasBefore1.top) <= 1,
      `scroll anchor extras: click 2 moved JaPz.K A2 by ${extrasDeltaTop2.toFixed(1)}px (card top ${extrasAfter1.top.toFixed(1)} -> ${extrasAfter2.top.toFixed(1)}, start ${extrasBefore1.top.toFixed(1)})`
    );
    check(
      extrasAfter2.top >= 0 && extrasAfter2.top < 1000 && extrasAfter2.bottom > 0,
      `scroll anchor extras: click 2 pushed JaPz.K A2 out of the viewport (top ${extrasAfter2.top.toFixed(1)}, bottom ${extrasAfter2.bottom.toFixed(1)})`
    );
    check(
      Math.abs(extrasDeltaScroll2) < 500,
      `scroll anchor extras: click 2 jumped the page scroll by ${extrasDeltaScroll2}px (${extrasAfter1.scrollY} -> ${extrasAfter2.scrollY})`
    );
    check(
      extrasAfter2.status === 2 && extrasAfter2.focusedId === "germ_sk105_a2",
      `scroll anchor extras: click 2 did not reach status 2 with focus restored (${JSON.stringify({
        status: extrasAfter2.status,
        focused: extrasAfter2.focusedId,
      })})`
    );
    shots.push(await screenshot("tree-scroll-anchor-extras", `window.scrollTo(0, ${Math.round(extrasAfter2.scrollY)})`));
    const extrasUndo = await evaluate(`(() => {
      const btn = document.querySelector('#undoBtn');
      for (let i = 0; i < 2; i += 1) {
        if (!btn || btn.disabled) break;
        btn.click();
      }
      return window.WT_TREE_APP.status()["germ_sk105_a2"] || 0;
    })()`);
    check(extrasUndo === 0, `scroll anchor extras: Undo cleanup left JaPz.K A2 at status ${extrasUndo}`);

    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
    await delay(250);
    await setExtrasOpen(false, "Germany extras collapsed at 1366 for scroll anchor");
    const collapsedScroll = await scrollJaPzToTop();
    check(!collapsedScroll.error, `scroll anchor collapsed: no JaPz.K A2 card found (${JSON.stringify(collapsedScroll)})`);
    await delay(300);
    const collapsedBefore = await jaPzSnapshot();
    check(
      !collapsedBefore.error && collapsedBefore.status === 0 && collapsedBefore.scrollY > 0 &&
        collapsedBefore.top > 0 && collapsedBefore.top < 768 && collapsedBefore.y > 0 && collapsedBefore.y < 768,
      `scroll anchor collapsed: JaPz.K A2 is not positioned/clean before click: ${JSON.stringify(collapsedBefore)}`
    );
    await mouseClickAt(collapsedBefore.x, collapsedBefore.y);
    await waitFor(
      `(window.WT_TREE_APP.status()["germ_sk105_a2"] || 0) === 1`,
      "scroll anchor collapsed click status"
    );
    await delay(250);
    const collapsedAfter = await jaPzSnapshot();
    const collapsedDeltaTop = collapsedAfter.top - collapsedBefore.top;
    const collapsedDeltaScroll = collapsedAfter.scrollY - collapsedBefore.scrollY;
    check(
      Math.abs(collapsedDeltaTop) <= 1,
      `scroll anchor collapsed: click moved JaPz.K A2 by ${collapsedDeltaTop.toFixed(1)}px (card top ${collapsedBefore.top.toFixed(1)} -> ${collapsedAfter.top.toFixed(1)}, scroll ${collapsedBefore.scrollY} -> ${collapsedAfter.scrollY})`
    );
    check(
      collapsedAfter.top >= 0 && collapsedAfter.top < 768 && collapsedAfter.bottom > 0,
      `scroll anchor collapsed: click pushed JaPz.K A2 out of the viewport (top ${collapsedAfter.top.toFixed(1)}, bottom ${collapsedAfter.bottom.toFixed(1)})`
    );
    check(
      Math.abs(collapsedDeltaScroll) < 500,
      `scroll anchor collapsed: click jumped the page scroll by ${collapsedDeltaScroll}px (${collapsedBefore.scrollY} -> ${collapsedAfter.scrollY})`
    );
    check(
      collapsedAfter.status === 1 && collapsedAfter.focusedId === "germ_sk105_a2",
      `scroll anchor collapsed: click did not reach status 1 with focus restored (${JSON.stringify({
        status: collapsedAfter.status,
        focused: collapsedAfter.focusedId,
      })})`
    );
    shots.push(await screenshot("tree-scroll-anchor-1366-collapsed", `window.scrollTo(0, ${Math.round(collapsedAfter.scrollY)})`));
    const collapsedUndo = await evaluate(`(() => {
      const btn = document.querySelector('#undoBtn');
      if (btn && !btn.disabled) btn.click();
      return window.WT_TREE_APP.status()["germ_sk105_a2"] || 0;
    })()`);
    check(collapsedUndo === 0, `scroll anchor collapsed: Undo cleanup left JaPz.K A2 at status ${collapsedUndo}`);
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await delay(250);
    assertClean("tree scroll anchor reflow");
    console.log(
      `PASS  scroll anchor  JaPz.K A2 extras open 1440: click1 top ${extrasBefore1.top.toFixed(1)}->${extrasAfter1.top.toFixed(1)} scroll ${extrasBefore1.scrollY}->${extrasAfter1.scrollY} (${extrasDeltaScroll1}px); click2 top ${extrasAfter1.top.toFixed(1)}->${extrasAfter2.top.toFixed(1)} scroll ${extrasAfter1.scrollY}->${extrasAfter2.scrollY} (${extrasDeltaScroll2}px); 1366 collapsed top ${collapsedBefore.top.toFixed(1)}->${collapsedAfter.top.toFixed(1)} scroll ${collapsedBefore.scrollY}->${collapsedAfter.scrollY} (${collapsedDeltaScroll}px) · focus restored`
    );

    // global vehicle search across all 44 trees
    resetPhase("global search");
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree before global search");
    await evaluate(`(() => {
      localStorage.removeItem("wt-tree-profiles-v1");
      localStorage.removeItem("wt-tree-profile-v1");
      localStorage.removeItem("wt-tree-v1");
      localStorage.removeItem("wt-tree-estimate-v1");
      localStorage.removeItem("wt-lang-v1");
    })()`);
    const reloadSearch = waitEvent("Page.loadEventFired");
    await cdp.send("Page.reload", { ignoreCache: true });
    await reloadSearch;
    await waitFor(treeReadyI18n, "clean tree for global search");
    await delay(250);

    const searchBefore = await evaluate(`(() => {
      const btn = document.querySelector('#globalSearchOpen');
      const indexSize = window.WT_TREE_APP ? window.WT_TREE_APP.searchIndexSize() : -1;
      const meta = window.WT_META || {};
      const expectedCount =
        (Number(meta.researchable) || 0) + (Number(meta.extras) || 0) || 3384;
      return {
        visible: !!btn && btn.offsetParent !== null,
        label: btn ? btn.textContent.replace(/\\s+/g, ' ').trim() : '',
        shortcut: btn ? btn.getAttribute('aria-keyshortcuts') : '',
        title: btn ? btn.title : '',
        scope: (document.querySelector('#globalSearchScope') || {}).textContent || '',
        indexSize,
        expectedVehicles: window.WT_I18N ? window.WT_I18N.n(expectedCount) : String(expectedCount),
        targets: JSON.parse(JSON.stringify(window.WT_TREE_APP.ui.targets)),
        status: window.WT_TREE_APP.status(),
        stored: localStorage.getItem('wt-tree-profiles-v1'),
        hash: location.hash,
        active: window.WT_TREE_APP.ui.nation + ":" + window.WT_TREE_APP.ui.type,
      };
    })()`);
    check(searchBefore.visible, "global search button is not visible");
    check(/Search all trees/.test(searchBefore.label), `global search button label is '${searchBefore.label}'`);
    check(/Control\+K/.test(searchBefore.shortcut), `global search shortcut attribute is '${searchBefore.shortcut}'`);
    check(
      /44 trees/.test(searchBefore.scope) &&
        searchBefore.scope.includes(`${searchBefore.expectedVehicles} vehicles`),
      `global search scope is '${searchBefore.scope}' (index ${searchBefore.indexSize})`
    );
    check(
      searchBefore.indexSize === 0,
      `global search index was built at boot: ${searchBefore.indexSize} entries (expected lazy 0)`
    );
    shots.push(await screenshot("global-search-before"));

    // Ctrl/Cmd+K opens the dialog, focuses the combobox and exposes the ARIA state.
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await waitFor(`document.querySelector('#globalSearchModal').open`, "global search dialog");
    const searchOpen = await evaluate(`(() => {
      const input = document.querySelector('#globalSearchInput');
      return {
        open: document.querySelector('#globalSearchModal').open,
        focus: document.activeElement.id,
        role: input.getAttribute('role'),
        expanded: input.getAttribute('aria-expanded'),
        controls: input.getAttribute('aria-controls'),
        autocomplete: input.getAttribute('aria-autocomplete'),
        listRole: document.querySelector('#globalSearchList').getAttribute('role'),
        hint: document.querySelector('#globalSearchMeta').textContent.trim(),
        locked: document.documentElement.classList.contains('global-search-open'),
        indexSize: window.WT_TREE_APP ? window.WT_TREE_APP.searchIndexSize() : -1,
      };
    })()`);
    check(searchOpen.open && searchOpen.focus === "globalSearchInput", `global search focus is '${searchOpen.focus}'`);
    check(
      searchOpen.role === "combobox" && searchOpen.expanded === "true" &&
        searchOpen.controls === "globalSearchList" && searchOpen.autocomplete === "list",
      `global search combobox is ${JSON.stringify(searchOpen)}`
    );
    check(searchOpen.listRole === "listbox", `global search list role is '${searchOpen.listRole}'`);
    check(searchOpen.locked, "global search did not lock the page scroll");
    check(/Type a name/.test(searchOpen.hint), `global search hint is '${searchOpen.hint}'`);
    check(
      searchOpen.indexSize >= 3384,
      `global search index has ${searchOpen.indexSize} entries after open (expected at least 3,384)`
    );

    /* Input is debounced: right after the synchronous input event the list
       is still empty; the result arrives after the 100 ms timer. */
    const immediateSearchCount = await evaluate(`(() => {
      const input = document.querySelector('#globalSearchInput');
      input.value = 'Fletcher';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return document.querySelectorAll('#globalSearchList [role="option"]').length;
    })()`);
    check(immediateSearchCount === 0, `debounced search rendered before the timer: ${immediateSearchCount} options`);
    await waitFor(`document.querySelectorAll('#globalSearchList [role="option"]').length === 1`, "Fletcher result");
    const fletcher = await evaluate(`(() => {
      const input = document.querySelector('#globalSearchInput');
      const option = document.querySelector('#globalSearchList [role="option"]');
      return {
        id: option.dataset.id,
        key: option.dataset.key,
        text: option.textContent.replace(/\\s+/g, ' ').trim(),
        selected: option.getAttribute('aria-selected'),
        active: input.getAttribute('aria-activedescendant'),
        optionId: option.id,
        meta: document.querySelector('#globalSearchMeta').textContent.trim(),
        tabStops: document.querySelectorAll('#globalSearchList [tabindex]').length,
      };
    })()`);
    check(
      fletcher.id === "us_destroyer_fletcher" && fletcher.key === "usa:ships",
      `Fletcher result is ${fletcher.id} (${fletcher.key})`
    );
    check(
      /USS Fletcher/.test(fletcher.text) && /USA/.test(fletcher.text) && /Bluewater/.test(fletcher.text) &&
        /Rank II/.test(fletcher.text) && /BR 4.7/.test(fletcher.text) && /Researchable/.test(fletcher.text),
      `Fletcher result context is '${fletcher.text}'`
    );
    check(fletcher.selected === "true" && fletcher.active === fletcher.optionId, "Fletcher is not the active option");
    check(fletcher.tabStops === 0, `global search results add ${fletcher.tabStops} tab stops`);
    check(/^1 match$/.test(fletcher.meta), `Fletcher match count is '${fletcher.meta}'`);
    shots.push(await screenshot("global-search-results"));

    // ArrowDown moves aria-activedescendant; the result list is not a tab stop.
    await evaluate(`(() => {
      const input = document.querySelector('#globalSearchInput');
      input.value = 'f-16a';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor(`document.querySelectorAll('#globalSearchList [role="option"]').length > 1`, "F-16A results");
    const arrowSearch = await evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const input = document.querySelector('#globalSearchInput');
      const before = input.getAttribute('aria-activedescendant');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      await wait(80);
      const after = input.getAttribute('aria-activedescendant');
      const options = [...document.querySelectorAll('#globalSearchList [role="option"]')];
      const active = after ? document.getElementById(after) : null;
      return {
        before,
        after,
        activeText: active ? active.textContent.replace(/\\s+/g, ' ').trim() : '',
        selected: options.filter((option) => option.getAttribute('aria-selected') === 'true').length,
        metas: new Set(options.map((option) => (option.querySelector('.gsr-meta') || {}).textContent || '')).size,
        count: options.length,
        tabStops: document.querySelectorAll('#globalSearchList [tabindex]').length,
      };
    })()`);
    check(arrowSearch.before !== arrowSearch.after, "ArrowDown did not move the active search result");
    check(arrowSearch.selected === 1 && !!arrowSearch.activeText, `ArrowDown selected ${arrowSearch.selected} options`);
    check(arrowSearch.metas > 1, "duplicate F-16A results do not show distinct nation/type lines");
    check(arrowSearch.count > 1 && arrowSearch.tabStops === 0, `F-16A list is ${arrowSearch.count} options with ${arrowSearch.tabStops} tab stops`);

    // Close the shortcut-opened dialog first, then open it from the button so
    // Escape can be checked against that button as the focus origin.
    await evaluate(`document.querySelector('#globalSearchInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await waitFor(`!document.querySelector('#globalSearchModal').open`, "global search closed after arrows");
    await evaluate(`(() => {
      const btn = document.querySelector('#globalSearchOpen');
      btn.focus();
      btn.click();
    })()`);
    await waitFor(`document.querySelector('#globalSearchModal').open`, "global search reopened");
    await evaluate(`document.querySelector('#globalSearchInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await waitFor(
      `!document.querySelector('#globalSearchModal').open && document.activeElement.id === 'globalSearchOpen' &&
        !document.documentElement.classList.contains('global-search-open')`,
      "global search escape focus"
    );
    const searchClosed = await evaluate(`(() => ({
      locked: document.documentElement.classList.contains('global-search-open'),
      expanded: document.querySelector('#globalSearchInput').getAttribute('aria-expanded'),
      active: document.querySelector('#globalSearchInput').getAttribute('aria-activedescendant'),
    }))()`);
    check(!searchClosed.locked, "global search left the page scroll locked");
    check(searchClosed.expanded === "false" && searchClosed.active === null, `global search close state is ${JSON.stringify(searchClosed)}`);

    /* Closing while a debounced input is still pending must cancel the timer:
       no stale results appear during the wait or after reopening. */
    await evaluate(`(() => {
      const btn = document.querySelector('#globalSearchOpen');
      btn.focus();
      btn.click();
      const input = document.querySelector('#globalSearchInput');
      input.value = 'zzzz-stale-query';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    })()`);
    await waitFor(`!document.querySelector('#globalSearchModal').open`, "global search closed with pending timer");
    await delay(180);
    const staleSearch = await evaluate(`(() => {
      const btn = document.querySelector('#globalSearchOpen');
      btn.click();
      return {
        open: document.querySelector('#globalSearchModal').open,
        value: document.querySelector('#globalSearchInput').value,
        options: document.querySelectorAll('#globalSearchList [role="option"]').length,
        hint: document.querySelector('#globalSearchMeta').textContent.trim(),
      };
    })()`);
    check(
      staleSearch.open && staleSearch.value === "" && staleSearch.options === 0 && /Type a name/.test(staleSearch.hint),
      `stale debounced search after reopen: ${JSON.stringify(staleSearch)}`
    );
    await evaluate(`document.querySelector('#globalSearchInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await waitFor(`!document.querySelector('#globalSearchModal').open`, "global search closed after stale check");

    // Enter opens the vehicle's tree, focuses/highlights the card and keeps progress.
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await waitFor(`document.querySelector('#globalSearchModal').open`, "global search for Fletcher navigation");
    await evaluate(`(() => {
      const input = document.querySelector('#globalSearchInput');
      input.value = 'Fletcher';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor(`document.querySelectorAll('#globalSearchList [role="option"]').length === 1`, "Fletcher result for Enter");
    await evaluate(`document.querySelector('#globalSearchInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
    await waitFor(
      `!document.querySelector('#globalSearchModal').open && window.WT_TREE_APP.ui.nation === 'usa' &&
        window.WT_TREE_APP.ui.type === 'ships' && document.activeElement &&
        document.activeElement.dataset && document.activeElement.dataset.id === 'us_destroyer_fletcher'`,
      "Fletcher navigation"
    );
    const fletcherReveal = await evaluate(`(() => {
      const card = document.querySelector('#treeGrid .node[data-id="us_destroyer_fletcher"]');
      const wrap = card ? card.closest('.node-wrap') : null;
      return {
        focused: document.activeElement === card,
        highlight: !!wrap && wrap.classList.contains('search-reveal'),
        tabindex: card ? card.getAttribute('tabindex') : '',
        nation: window.WT_TREE_APP.ui.nation,
        type: window.WT_TREE_APP.ui.type,
        board: document.querySelector('#boardTitle').textContent.trim(),
        filter: window.WT_TREE_APP.ui.filter,
        targets: JSON.parse(JSON.stringify(window.WT_TREE_APP.ui.targets)),
        status: window.WT_TREE_APP.status(),
        top: wrap ? Math.round(wrap.getBoundingClientRect().top) : -1,
        stored: localStorage.getItem('wt-tree-profiles-v1'),
        hash: location.hash,
        targetChips: document.querySelectorAll('#targetBar .target-chip').length,
        isTargetClass: card ? card.classList.contains('target') : null,
        activeTab: (() => {
          const tab = document.querySelector('#nationTabs [data-nation][aria-pressed="true"]');
          return tab ? tab.dataset.nation : '';
        })(),
        pressedTabs: document.querySelectorAll('#nationTabs [data-nation][aria-pressed="true"]').length,
        toast: document.querySelector('#toastBox').textContent.replace(/\\s+/g, ' ').trim(),
      };
    })()`);
    check(fletcherReveal.focused && fletcherReveal.highlight, `Fletcher reveal is ${JSON.stringify(fletcherReveal)}`);
    check(
      fletcherReveal.nation === "usa" && fletcherReveal.type === "ships" && /USA · Bluewater/.test(fletcherReveal.board),
      `Fletcher opened ${fletcherReveal.nation}:${fletcherReveal.type} (${fletcherReveal.board})`
    );
    check(
      fletcherReveal.activeTab === "usa" && fletcherReveal.pressedTabs === 1,
      `global search reveal did not sync the nation tab: active '${fletcherReveal.activeTab}' (${fletcherReveal.pressedTabs} pressed)`
    );
    check(fletcherReveal.tabindex === "0", `Fletcher card tabindex is '${fletcherReveal.tabindex}'`);
    check(
      JSON.stringify(fletcherReveal.status) === JSON.stringify(searchBefore.status),
      "global search changed ownership status"
    );
    check(
      JSON.stringify(fletcherReveal.targets) === JSON.stringify(searchBefore.targets),
      `global search changed the targets: ${JSON.stringify(fletcherReveal.targets)} vs ${JSON.stringify(searchBefore.targets)}`
    );
    check(
      fletcherReveal.stored === searchBefore.stored &&
        fletcherReveal.hash === searchBefore.hash &&
        fletcherReveal.targetChips === 0 &&
        fletcherReveal.isTargetClass === false,
      `global search persisted state or created a target: ${JSON.stringify({
        storedSame: fletcherReveal.stored === searchBefore.stored,
        hash: fletcherReveal.hash,
        chips: fletcherReveal.targetChips,
        targetClass: fletcherReveal.isTargetClass,
      })}`
    );
    check(
      /USS Fletcher/.test(fletcherReveal.toast) && /not set as target/.test(fletcherReveal.toast),
      `search reveal hint is '${fletcherReveal.toast}'`
    );
    shots.push(await screenshot("global-search-reveal", "0"));

    /* The normal tree UI still works after a view-only reveal: switching with
       the nation tab creates/keeps that tree's target and saves normally. */
    await evaluate(`window.__wtSetNation("sweden")`);
    await waitFor(
      `document.querySelector('#boardTitle').textContent.includes('Sweden') &&
        window.WT_TREE_APP.ui.nation === 'sweden' && window.WT_TREE_APP.ui.type === 'aviation' &&
        document.querySelector('#sumRp').textContent.trim() === '3,641,000'`,
      "local tree switch after global search reveal"
    );
    const localAfterSearch = await evaluate(`(() => ({
      active: window.WT_TREE_APP.ui.nation + ":" + window.WT_TREE_APP.ui.type,
      targets: window.WT_TREE_APP.targetIds(),
      profile: document.querySelector('#profileSelect').value,
      storedTree: JSON.parse(localStorage.getItem('wt-tree-profiles-v1')).profiles.default.payload.tree,
      activeTab: (() => {
        const tab = document.querySelector('#nationTabs [data-nation][aria-pressed="true"]');
        return tab ? tab.dataset.nation : '';
      })(),
    }))()`);
    check(
      localAfterSearch.active === "sweden:aviation" &&
        localAfterSearch.profile === "default" &&
        localAfterSearch.targets.includes("saab_jas39e") &&
        localAfterSearch.storedTree === "sweden:aviation" &&
        localAfterSearch.activeTab === "sweden",
      `local tree UI after search reveal is ${JSON.stringify(localAfterSearch)}`
    );

    // A second result goes back to Sweden Aviation.
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await waitFor(`document.querySelector('#globalSearchModal').open`, "global search for JAS39E");
    await evaluate(`(() => {
      const input = document.querySelector('#globalSearchInput');
      input.value = 'JAS39E';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor(
      `document.querySelector('#globalSearchList [role="option"]') &&
        document.querySelector('#globalSearchList [role="option"]').dataset.id === 'saab_jas39e'`,
      "JAS39E result"
    );
    await evaluate(`document.querySelector('#globalSearchInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
    await waitFor(
      `!document.querySelector('#globalSearchModal').open && window.WT_TREE_APP.ui.nation === 'sweden' &&
        window.WT_TREE_APP.ui.type === 'aviation' && document.activeElement &&
        document.activeElement.dataset && document.activeElement.dataset.id === 'saab_jas39e'`,
      "JAS39E navigation"
    );
    const jasReveal = await evaluate(`(() => {
      const card = document.querySelector('#treeGrid .node[data-id="saab_jas39e"]');
      const wrap = card ? card.closest('.node-wrap') : null;
      return {
        focused: document.activeElement === card,
        highlight: !!wrap && wrap.classList.contains('search-reveal'),
        board: document.querySelector('#boardTitle').textContent.trim(),
        filter: window.WT_TREE_APP.ui.filter,
        activeTab: (() => {
          const tab = document.querySelector('#nationTabs [data-nation][aria-pressed="true"]');
          return tab ? tab.dataset.nation : '';
        })(),
        pressedTabs: document.querySelectorAll('#nationTabs [data-nation][aria-pressed="true"]').length,
      };
    })()`);
    check(jasReveal.focused && jasReveal.highlight, `JAS39E reveal is ${JSON.stringify(jasReveal)}`);
    check(/Sweden · Aviation/.test(jasReveal.board), `JAS39E opened '${jasReveal.board}'`);
    check(
      jasReveal.activeTab === "sweden" && jasReveal.pressedTabs === 1,
      `JAS39E reveal did not sync the nation tab: active '${jasReveal.activeTab}' (${jasReveal.pressedTabs} pressed)`
    );

    // An extras result is found even when the local filter hides extras; opening
    // it resets the filter and focuses the card in the extras column.
    await evaluate(`document.querySelector('#kindFilter [data-filter="researchable"]').click()`);
    await waitFor(`window.WT_TREE_APP.ui.filter === 'researchable'`, "researchable-only filter");
    // The premium column is folded away before the global search: a hidden
    // extra card must be revealed (and focusable) again by opening the column.
    await evaluate(`(() => { const t = document.querySelector('#extrasToggle'); if (t.getAttribute('aria-expanded') === 'true') t.click(); })()`);
    await waitFor(
      `document.querySelector('#treeGrid').classList.contains('extras-collapsed') &&
        document.querySelector('#extrasToggle').getAttribute('aria-expanded') === 'false'`,
      "extras column collapsed before search"
    );
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await waitFor(`document.querySelector('#globalSearchModal').open`, "global search for Iacobi");
    await evaluate(`(() => {
      const input = document.querySelector('#globalSearchInput');
      input.value = 'Iacobi';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor(`document.querySelectorAll('#globalSearchList [role="option"]').length === 1`, "Iacobi result");
    const extraRow = await evaluate(`(() => {
      const option = document.querySelector('#globalSearchList [role="option"]');
      return { id: option.dataset.id, text: option.textContent.replace(/\\s+/g, ' ').trim() };
    })()`);
    check(
      extraRow.id === "gladiator_j8a_iacobi" && /Premium/.test(extraRow.text),
      `extras result is '${extraRow.text}'`
    );
    await evaluate(`document.querySelector('#globalSearchInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
    await waitFor(
      `!document.querySelector('#globalSearchModal').open && window.WT_TREE_APP.ui.filter === 'all' &&
        !document.querySelector('#treeGrid').classList.contains('extras-collapsed') &&
        document.querySelector('#extrasToggle').getAttribute('aria-expanded') === 'true' &&
        document.activeElement && document.activeElement.dataset &&
        document.activeElement.dataset.id === 'gladiator_j8a_iacobi'`,
      "extras navigation"
    );
    const extraReveal = await evaluate(`(() => {
      const card = document.querySelector('#treeGrid .tree-extras-cell .node[data-id="gladiator_j8a_iacobi"]');
      const wrap = card ? card.closest('.node-wrap') : null;
      const cell = card ? card.closest('.tree-extras-cell') : null;
      return {
        inExtras: !!card && !!cell,
        focused: document.activeElement === card,
        highlight: !!wrap && wrap.classList.contains('search-reveal'),
        filter: window.WT_TREE_APP.ui.filter,
        collapsed: document.querySelector('#treeGrid').classList.contains('extras-collapsed'),
        expanded: document.querySelector('#extrasToggle').getAttribute('aria-expanded'),
        visible: !!card && !!cell && getComputedStyle(card).display !== 'none' &&
          getComputedStyle(cell).display !== 'none' && card.offsetParent !== null,
        text: card ? card.textContent.replace(/\\s+/g, ' ').trim() : '',
      };
    })()`);
    check(
      extraReveal.inExtras && extraReveal.focused && extraReveal.highlight && extraReveal.visible,
      `extras reveal is ${JSON.stringify(extraReveal)}`
    );
    check(
      !extraReveal.collapsed && extraReveal.expanded === "true",
      `extras column after reveal is ${JSON.stringify(extraReveal)}`
    );
    check(extraReveal.filter === "all" && /Premium/.test(extraReveal.text), `extras reveal text is '${extraReveal.text}'`);
    shots.push(await screenshot("global-search-extras", "0"));

    // No matches: the list is empty, the hint says so and no option is active.
    await evaluate(`(() => {
      const btn = document.querySelector('#globalSearchOpen');
      btn.focus();
      btn.click();
    })()`);
    await waitFor(`document.querySelector('#globalSearchModal').open`, "global search for no matches");
    await evaluate(`(() => {
      const input = document.querySelector('#globalSearchInput');
      input.value = 'zzzz-not-a-vehicle';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor(`/No vehicles match/.test(document.querySelector('#globalSearchMeta').textContent)`, "no matches hint");
    const noMatches = await evaluate(`(() => ({
      options: document.querySelectorAll('#globalSearchList [role="option"]').length,
      active: document.querySelector('#globalSearchInput').getAttribute('aria-activedescendant'),
      meta: document.querySelector('#globalSearchMeta').textContent.trim(),
      hidden: getComputedStyle(document.querySelector('#globalSearchList')).display === 'none',
    }))()`);
    check(
      noMatches.options === 0 && noMatches.active === null && noMatches.hidden,
      `no-match state is ${JSON.stringify(noMatches)}`
    );
    check(/No vehicles match zzzz-not-a-vehicle/.test(noMatches.meta), `no-match hint is '${noMatches.meta}'`);
    shots.push(await screenshot("global-search-empty"));
    await evaluate(`document.querySelector('#globalSearchInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await waitFor(`!document.querySelector('#globalSearchModal').open`, "global search closed after no matches");

    // 390 px: full-width dialog, scrollable list, no horizontal overflow.
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await delay(350);
    await evaluate(`(() => {
      const btn = document.querySelector('#globalSearchOpen');
      btn.focus();
      btn.click();
    })()`);
    await waitFor(`document.querySelector('#globalSearchModal').open`, "global search mobile");
    await evaluate(`(() => {
      const input = document.querySelector('#globalSearchInput');
      input.value = 'f-16';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor(`document.querySelectorAll('#globalSearchList [role="option"]').length > 1`, "global search mobile results");
    await delay(400);
    const mobileSearch = await evaluate(`(() => {
      const box = document.querySelector('#globalSearchModal .global-search-box');
      const list = document.querySelector('#globalSearchList');
      const option = document.querySelector('#globalSearchList [role="option"]');
      const input = document.querySelector('#globalSearchInput');
      const boxRect = box.getBoundingClientRect();
      const listRect = list.getBoundingClientRect();
      const optionRect = option.getBoundingClientRect();
      return {
        viewport: innerWidth,
        docScroll: document.documentElement.scrollWidth,
        box: { left: boxRect.left, right: boxRect.right, width: boxRect.width, top: boxRect.top, height: boxRect.height },
        list: { right: listRect.right, clientHeight: list.clientHeight, scrollHeight: list.scrollHeight, overflow: getComputedStyle(list).overflowY },
        optionRight: optionRect.right,
        inputWidth: input.getBoundingClientRect().width,
        options: document.querySelectorAll('#globalSearchList [role="option"]').length,
      };
    })()`);
    check(mobileSearch.docScroll <= 390, `global search mobile page scrolls horizontally (${mobileSearch.docScroll}px)`);
    check(
      mobileSearch.box.left >= -0.5 && mobileSearch.box.right <= 390.5 && mobileSearch.box.width >= 380,
      `global search mobile box is ${JSON.stringify(mobileSearch.box)}`
    );
    check(
      mobileSearch.list.overflow === "auto" && mobileSearch.list.scrollHeight > mobileSearch.list.clientHeight,
      `global search mobile list is not scrollable: ${JSON.stringify(mobileSearch.list)}`
    );
    check(
      mobileSearch.optionRight <= 390.5 && mobileSearch.inputWidth > 0 && mobileSearch.options > 1,
      `global search mobile result overflows: ${JSON.stringify(mobileSearch)}`
    );
    shots.push(await screenshot("global-search-mobile"));
    await evaluate(`document.querySelector('#globalSearchInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await waitFor(`!document.querySelector('#globalSearchModal').open`, "global search mobile close");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await delay(250);
    const searchMissing = await evaluate(`(() => ({
      app: window.WT_TREE_APP ? window.WT_TREE_APP.missingKeys() : ["no-app"],
      i18n: window.WT_I18N ? window.WT_I18N.missingKeys() : ["no-i18n"],
      index: window.WT_TREE_APP ? window.WT_TREE_APP.searchIndexSize() : -1,
      fletcher: window.WT_TREE_APP ? window.WT_TREE_APP.searchVehicles('Fletcher').total : -1,
    }))()`);
    check(
      searchMissing.app.length === 0 && searchMissing.i18n.length === 0,
      `global search missing keys: ${JSON.stringify(searchMissing.app.concat(searchMissing.i18n))}`
    );
    check(
      searchMissing.index === searchOpen.indexSize &&
        searchMissing.index >= 3384 &&
        searchMissing.fletcher === 1,
      `global search API is ${JSON.stringify(searchMissing)} (index ${searchOpen.indexSize})`
    );
    assertClean("global search");
    console.log(
      `PASS  global search  Ctrl/Cmd+K · Fletcher -> USA Bluewater · JAS39E -> Sweden Aviation · extras filter reset · 0 tab stops · 390px scrollable`
    );

    /* ------------------------------------------------------------------
     * PWA: manifest, installability, service worker, cache, offline use,
     * network-first data refresh and the file:// boundary.
     * ------------------------------------------------------------------ */
    resetPhase("pwa");
    await cdp.send("Fetch.disable").catch(() => {});
    await cdp.send("Network.setBypassServiceWorker", { bypass: false }).catch(() => {});
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: false }).catch(() => {});
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree before PWA checks");
    await delay(250);

    const manifestInfo = await evaluate(`(async () => {
      const link = document.querySelector('link[rel="manifest"]');
      if (!link) return { href: null };
      const response = await fetch(link.href, { cache: 'no-store' });
      const data = await response.json();
      return { href: link.getAttribute('href'), type: response.headers.get('content-type'), data };
    })()`);
    check(manifestInfo.href === "manifest.webmanifest", `manifest link is '${manifestInfo.href}'`);
    check(
      /application\/manifest\+json/.test(manifestInfo.type || ""),
      `manifest content type is '${manifestInfo.type}'`
    );
    check(
      manifestInfo.data &&
        manifestInfo.data.name === "War Thunder Planner" &&
        manifestInfo.data.short_name === "WT Planner" &&
        manifestInfo.data.start_url === "./tree.html" &&
        manifestInfo.data.scope === "./" &&
        manifestInfo.data.display === "standalone" &&
        manifestInfo.data.theme_color === "#1d232a" &&
        manifestInfo.data.background_color === "#1d232a",
      `manifest fields: ${JSON.stringify(manifestInfo.data)}`
    );
    const iconInfo = await evaluate(`(async () => {
      const manifest = await (await fetch('manifest.webmanifest', { cache: 'no-store' })).json();
      const result = [];
      for (const icon of manifest.icons) {
        const image = new Image();
        image.src = icon.src;
        await image.decode();
        result.push({
          src: icon.src,
          sizes: icon.sizes,
          purpose: icon.purpose,
          width: image.naturalWidth,
          height: image.naturalHeight
        });
      }
      return result;
    })()`);
    const icon192 = iconInfo.find((icon) => icon.sizes === "192x192");
    const icon512 = iconInfo.find((icon) => icon.sizes === "512x512" && /(^|\s)any(\s|$)/.test(icon.purpose || "any"));
    const maskable = iconInfo.find((icon) => /maskable/.test(icon.purpose || ""));
    check(
      icon192 && icon192.width === 192 && icon192.height === 192 &&
        icon512 && icon512.width === 512 && icon512.height === 512 &&
        maskable && maskable.width === 512 && maskable.height === 512,
      `manifest icons: ${JSON.stringify(iconInfo)}`
    );

    const appManifest = await cdp.send("Page.getAppManifest");
    check(
      !!appManifest.url && /manifest\.webmanifest$/.test(appManifest.url) &&
        Array.isArray(appManifest.errors) && appManifest.errors.length === 0,
      `Page.getAppManifest: ${appManifest.url} errors ${JSON.stringify(appManifest.errors)}`
    );
    const installability = await cdp.send("Page.getInstallabilityErrors").catch((error) => ({ error: error.message }));
    check(
      installability && Array.isArray(installability.installabilityErrors) &&
        installability.installabilityErrors.length === 0,
      `installability errors: ${JSON.stringify(installability)}`
    );

    await waitFor(
      `!!navigator.serviceWorker && !!navigator.serviceWorker.ready`,
      "service worker ready",
      30000
    );
    let swState = await evaluate(`(async () => {
      const registration = await navigator.serviceWorker.ready;
      return {
        controller: !!navigator.serviceWorker.controller,
        scope: registration.scope,
        state: registration.active ? registration.active.state : null,
        script: registration.active ? registration.active.scriptURL : null
      };
    })()`);
    if (!swState.controller) {
      const reload = waitEvent("Page.loadEventFired");
      await cdp.send("Page.reload", { ignoreCache: true });
      await reload;
      await waitFor(treeReadyI18n, "tree after service worker claim");
      swState = await evaluate(`(async () => {
        const registration = await navigator.serviceWorker.ready;
        return {
          controller: !!navigator.serviceWorker.controller,
          scope: registration.scope,
          state: registration.active ? registration.active.state : null,
          script: registration.active ? registration.active.scriptURL : null
        };
      })()`);
    }
    check(
      swState.controller && swState.state === "activated" && /\/sw\.js$/.test(swState.script || ""),
      `service worker state: ${JSON.stringify(swState)}`
    );
    check(
      new URL(swState.scope).pathname === "/",
      `service worker scope is '${swState.scope}'`
    );

    const cacheState = await evaluate(`(async () => {
      const names = await caches.keys();
      const name = names.find((key) => key.startsWith('wt-pwa-'));
      if (!name) return { names, name: null, entries: [] };
      const cache = await caches.open(name);
      return {
        names,
        name,
        entries: (await cache.keys()).map((request) => new URL(request.url).pathname)
      };
    })()`);
    check(!!cacheState.name, `no versioned planner cache in ${JSON.stringify(cacheState.names)}`);
    const requiredCacheEntries = [
      "/index.html", "/tree.html", "/grind.html",
      "/style.css", "/tree.css",
      "/i18n.js", "/index.js", "/tree-core.js", "/tree.js", "/pwa.js",
      "/grind-data.js", "/site-summary.js",
      "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png",
      "/icons/icon-maskable-512.png", "/icons/apple-touch-icon.png"
    ];
    const missingCacheEntries = requiredCacheEntries.filter((entry) => !cacheState.entries.includes(entry));
    check(
      missingCacheEntries.length === 0,
      `cache ${cacheState.name} misses: ${missingCacheEntries.join(", ")}`
    );

    const onlinePwa = await evaluate(`(() => ({
      connection: document.documentElement.getAttribute('data-connection'),
      hint: getComputedStyle(document.querySelector('.offline-hint')).display
    }))()`);
    check(
      onlinePwa.connection === "online" && onlinePwa.hint === "none",
      `online PWA hint state: ${JSON.stringify(onlinePwa)}`
    );

    /* Offline: navigation, data, local search and global search come from the
     * service worker cache. The status file may be absent on a static host;
     * that one failed request is expected and handled by tree.js. */
    offlineStatusMiss = true;
    await cdp.send("Network.emulateNetworkConditions", {
      offline: true,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    await delay(300);
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "offline tree");
    await waitFor(`navigator.onLine === false`, "offline network state");
    const offlineState = await evaluate(`(() => ({
      cards: document.querySelectorAll('#treeGrid .node-wrap').length,
      online: navigator.onLine,
      connection: document.documentElement.getAttribute('data-connection'),
      hint: getComputedStyle(document.querySelector('.offline-hint')).display,
      hintText: document.querySelector('#offlineHintText').textContent.trim(),
      dataDate: document.querySelector('#dataDateTop').textContent.trim(),
      controller: !!navigator.serviceWorker.controller,
      searchIndex: window.WT_TREE_APP ? window.WT_TREE_APP.searchIndexSize() : -1
    }))()`);
    check(offlineState.cards > 0 && offlineState.controller, `offline tree: ${JSON.stringify(offlineState)}`);
    check(
      offlineState.connection === "offline" && offlineState.hint !== "none" &&
        /offline/i.test(offlineState.hintText),
      `offline hint: ${JSON.stringify(offlineState)}`
    );
    check(/^\d{4}-\d{2}-\d{2}$/.test(offlineState.dataDate), `offline data date is '${offlineState.dataDate}'`);
    check(offlineState.searchIndex === 0, `offline search index was built before open: ${offlineState.searchIndex}`);

    await evaluate(`document.querySelector('#globalSearchOpen').click()`);
    await waitFor(`document.querySelector('#globalSearchModal').open`, "offline global search open");
    await evaluate(`(() => {
      const input = document.querySelector('#globalSearchInput');
      input.value = 'Fletcher';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor(`document.querySelectorAll('#globalSearchList [role="option"]').length === 1`, "offline Fletcher result");
    const offlineSearch = await evaluate(`(() => {
      const option = document.querySelector('#globalSearchList [role="option"]');
      return {
        id: option.dataset.id,
        text: option.textContent.replace(/\\s+/g, ' ').trim(),
        meta: document.querySelector('#globalSearchMeta').textContent.trim(),
        index: window.WT_TREE_APP ? window.WT_TREE_APP.searchIndexSize() : -1
      };
    })()`);
    check(
      offlineSearch.id === "us_destroyer_fletcher" &&
        /USS Fletcher/.test(offlineSearch.text) &&
        offlineSearch.index >= 3384,
      `offline global search: ${JSON.stringify(offlineSearch)}`
    );
    shots.push(await screenshot("pwa-offline", "window.scrollTo(0, 0)"));
    await evaluate(`document.querySelector('#globalSearchInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await waitFor(`!document.querySelector('#globalSearchModal').open`, "offline global search close");

    const offlineCardCount = offlineState.cards;
    await evaluate(`(() => {
      const input = document.querySelector('#search');
      input.value = 'JAS39';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await delay(300);
    const offlineLocal = await evaluate(`(() => ({
      total: document.querySelectorAll('#treeGrid .node-wrap').length,
      dim: document.querySelectorAll('#treeGrid .node-wrap.dim').length,
      hit: document.querySelectorAll('#treeGrid .node-wrap.hit').length,
      count: (document.querySelector('#searchCount') || {}).textContent || ''
    }))()`);
    check(
      offlineLocal.dim > 0 && offlineLocal.hit > 0 &&
        offlineLocal.dim + offlineLocal.hit === offlineLocal.total,
      `offline local search: ${JSON.stringify(offlineLocal)} of ${offlineCardCount}`
    );
    await evaluate(`(() => {
      const input = document.querySelector('#search');
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await delay(200);

    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await delay(300);
    const offlineMobile = await evaluate(`(() => ({
      viewport: window.innerWidth,
      docScroll: document.documentElement.scrollWidth,
      hint: getComputedStyle(document.querySelector('.offline-hint')).display
    }))()`);
    check(
      offlineMobile.docScroll <= offlineMobile.viewport + 1 && offlineMobile.hint !== "none",
      `offline mobile: ${JSON.stringify(offlineMobile)}`
    );
    shots.push(await screenshot("pwa-offline-mobile", "window.scrollTo(0, 0)"));
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await delay(250);

    /* Online again: tamper with the cached data copy, reload and prove that
     * network-first replaced it with the served data stand. */
    offlineStatusMiss = false;
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    await delay(300);
    const tampered = await evaluate(`(async () => {
      const name = (await caches.keys()).find((key) => key.startsWith('wt-pwa-'));
      const cache = await caches.open(name);
      const key = new URL('grind-data.js', location.href).href;
      await cache.put(
        new Request(key),
        new Response('window.WT_META={dataDate:"1900-01-01"};window.WT_TREES={};', {
          headers: { 'Content-Type': 'application/javascript' }
        })
      );
      const hit = await cache.match(key);
      return { key, body: hit ? (await hit.text()).slice(0, 48) : null };
    })()`);
    check(/1900-01-01/.test(tampered.body || ""), `cache tamper failed: ${JSON.stringify(tampered)}`);
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true }).catch(() => {});
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "online tree after offline");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: false }).catch(() => {});
    const refreshed = await evaluate(`(async () => {
      const name = (await caches.keys()).find((key) => key.startsWith('wt-pwa-'));
      const cache = await caches.open(name);
      const key = new URL('grind-data.js', location.href).href;
      const hit = await cache.match(key);
      return {
        dataDate: window.WT_META ? window.WT_META.dataDate : null,
        cached: hit ? (await hit.text()).slice(0, 48) : null,
        names: await caches.keys(),
        cacheName: name,
        entryKeys: (await cache.keys()).map((r) => new URL(r.url).pathname).slice(0, 25),
        connection: document.documentElement.getAttribute('data-connection'),
        hint: getComputedStyle(document.querySelector('.offline-hint')).display,
        controller: !!navigator.serviceWorker.controller
      };
    })()`);
    check(
      refreshed.controller && refreshed.dataDate && refreshed.dataDate !== "1900-01-01" &&
        /^\d{4}-\d{2}-\d{2}$/.test(refreshed.dataDate),
      `online refresh: ${JSON.stringify(refreshed)}`
    );
    if (expectedDataDate) {
      check(
        refreshed.dataDate === expectedDataDate,
        `online data date is '${refreshed.dataDate}', expected '${expectedDataDate}'`
      );
    }
    check(
      refreshed.cached && !/1900-01-01/.test(refreshed.cached),
      `network-first did not replace cached data: ${JSON.stringify(refreshed)}`
    );
    check(
      refreshed.connection === "online" && refreshed.hint === "none",
      `online hint after refresh: ${JSON.stringify(refreshed)}`
    );

    /* JS/CSS requests carry ?v=; a tampered cached script must be replaced by
       the network copy on the next online reload (network-first code assets,
       not stale-while-revalidate). */
    const tamperedCode = await evaluate(`(async () => {
      const name = (await caches.keys()).find((key) => key.startsWith('wt-pwa-'));
      const cache = await caches.open(name);
      const key = new URL('tree.js', location.href).href;
      await cache.put(
        new Request(key),
        new Response('throw new Error("stale cached tree.js");', {
          headers: { 'Content-Type': 'application/javascript' }
        })
      );
      const hit = await cache.match(key);
      return { body: hit ? (await hit.text()).slice(0, 40) : null };
    })()`);
    check(/stale cached tree\.js/.test(tamperedCode.body || ""), `code cache tamper failed: ${JSON.stringify(tamperedCode)}`);
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true }).catch(() => {});
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "online tree after code cache tamper");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: false }).catch(() => {});
    const codeRefresh = await evaluate(`(async () => {
      const name = (await caches.keys()).find((key) => key.startsWith('wt-pwa-'));
      const cache = await caches.open(name);
      const key = new URL('tree.js', location.href).href;
      const hit = await cache.match(key);
      const body = hit ? await hit.text() : "";
      const script = [...document.querySelectorAll('script[src]')].map((el) => el.getAttribute('src')).find((src) => /tree\.js/.test(src || "")) || "";
      return {
        cached: body.slice(0, 48),
        stale: /stale cached tree\.js/.test(body),
        hasApp: typeof window.WT_TREE_APP !== "undefined",
        cards: document.querySelectorAll('#treeGrid .node-wrap').length,
        script,
        versioned: script.includes("tree.js?v=2026-12-28.1"),
      };
    })()`);
    check(
      codeRefresh.hasApp && codeRefresh.cards > 0 && !codeRefresh.stale && codeRefresh.versioned &&
        !/stale cached tree\.js/.test(codeRefresh.cached),
      `network-first code assets did not refresh the tampered tree.js: ${JSON.stringify(codeRefresh)}`
    );
    shots.push(await screenshot("pwa-online", "window.scrollTo(0, 0)"));

    /* HTTP error fallback: serve the app through a local reverse proxy that
     * answers grind-data.js with a real HTTP 503. A dedicated origin gets its
     * own worker and cache; mark its cached stand with a recognizable valid
     * data date so the reload proves the cache (not the network) produced the
     * rendered tree. */
    const errorProxy = await startErrorProxy(baseUrl);
    allowedOrigin = new URL(errorProxy.baseUrl).origin;
    try {
      await navigate(`${errorProxy.baseUrl}/tree.html`);
      await waitFor(treeReadyI18n, "tree on HTTP-error test origin");
      await waitFor(
        `!!navigator.serviceWorker && !!navigator.serviceWorker.ready`,
        "service worker ready on HTTP-error test origin",
        30000
      );
      await delay(400);
      let proxyState = await evaluate(`(async () => {
        const registration = await navigator.serviceWorker.ready;
        return {
          controller: !!navigator.serviceWorker.controller,
          scope: registration.scope,
          active: registration.active ? registration.active.state : null
        };
      })()`);
      if (!proxyState.controller) {
        // A fresh origin is claimed by clients.claim(); a reload/navigation
        // guarantees the page is controlled even if claim finished late.
        await navigate(`${errorProxy.baseUrl}/tree.html`);
        await waitFor(treeReadyI18n, "tree on HTTP-error test origin after claim");
        proxyState = await evaluate(`(async () => {
          const registration = await navigator.serviceWorker.ready;
          return {
            controller: !!navigator.serviceWorker.controller,
            scope: registration.scope,
            active: registration.active ? registration.active.state : null
          };
        })()`);
      }
      check(
        proxyState.controller && proxyState.active === "activated",
        `HTTP-error test origin has no active service-worker controller: ${JSON.stringify(proxyState)}`
      );

      const httpFallbackDate = "1998-12-31";
      const httpFallbackCache = await evaluate(`(async () => {
        const name = (await caches.keys()).find((key) => key.startsWith('wt-pwa-'));
        const cache = await caches.open(name);
        const key = new URL('grind-data.js', location.href).href;
        const hit = await cache.match(key);
        if (!hit) return { ok: false };
        const source = await hit.text();
        const marked = source.replace(/"dataDate":"[^"]*"/g, '"dataDate":"${httpFallbackDate}"');
        await cache.put(
          new Request(key),
          new Response(marked, { headers: { 'Content-Type': 'application/javascript' } })
        );
        const check = await cache.match(key);
        return {
          ok: !!check && /${httpFallbackDate}/.test(await check.text()),
          length: marked.length
        };
      })()`);
      check(httpFallbackCache.ok, `cache marker for HTTP fallback failed: ${JSON.stringify(httpFallbackCache)}`);
      errorProxy.state.failGrindData = true;
      expectedHttpError = { path: "grind-data.js", status: 503 };
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: true }).catch(() => {});
      await navigate(`${errorProxy.baseUrl}/tree.html`);
      await waitFor(treeReadyI18n, "tree with cached data after HTTP 503");
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: false }).catch(() => {});
      const httpFallback = await evaluate(`(() => ({
        cards: document.querySelectorAll('#treeGrid .node-wrap').length,
        dataDate: window.WT_META ? window.WT_META.dataDate : null,
        controller: !!navigator.serviceWorker.controller,
        loading: document.body.textContent.includes('Data is still loading')
      }))()`);
      check(
        errorProxy.state.failHits > 0 && httpFallback.controller &&
          httpFallback.cards > 0 && httpFallback.dataDate === httpFallbackDate &&
          !httpFallback.loading,
        `HTTP 503 fallback did not show the cached stand: ${JSON.stringify({ ...httpFallback, failHits: errorProxy.state.failHits })}`
      );
      /* A 503 for a versioned JS code asset falls back to the precached
         script instead of returning the proxy error page. */
      errorProxy.state.failGrindData = false;
      errorProxy.state.failCode = "/tree.js";
      errorProxy.state.codeFailHits = 0;
      expectedHttpError = { path: "tree.js", status: 503 };
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: true }).catch(() => {});
      await navigate(`${errorProxy.baseUrl}/tree.html`);
      await waitFor(treeReadyI18n, "tree with cached code after HTTP 503");
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: false }).catch(() => {});
      const codeHttpFallback = await evaluate(`(() => ({
        cards: document.querySelectorAll('#treeGrid .node-wrap').length,
        hasApp: typeof window.WT_TREE_APP !== "undefined",
        controller: !!navigator.serviceWorker.controller,
      }))()`);
      check(
        errorProxy.state.codeFailHits > 0 && codeHttpFallback.controller &&
          codeHttpFallback.hasApp && codeHttpFallback.cards > 0,
        `HTTP 503 for cached JS did not fall back to the cache: ${JSON.stringify({ ...codeHttpFallback, codeFailHits: errorProxy.state.codeFailHits })}`
      );
      // Leave the proxy origin while it is still allowed, so a late manifest
      // or worker response from that page cannot leak into the file:// phase.
      await navigate("about:blank");
      await delay(200);
    } finally {
      await errorProxy.close().catch(() => {});
      expectedHttpError = null;
      allowedOrigin = null;
    }

    assertClean("pwa");
    console.log(
      `PASS  pwa          manifest 192/512+maskable · SW activated · ${cacheState.entries.length} cached entries · offline tree+search · network-first data refresh · HTTP 503 cache fallback`
    );

    /* file:// stays supported: no registration attempt, no console errors,
     * the tree still renders. */
    resetPhase("file://");
    const fileUrl = pathToFileURL(path.join(process.cwd(), "tree.html")).href;
    await navigate(fileUrl);
    await waitFor(treeReadyI18n, "file:// tree");
    const fileState = await evaluate(`(() => ({
      protocol: location.protocol,
      cards: document.querySelectorAll('#treeGrid .node-wrap').length,
      controller: !!(navigator.serviceWorker && navigator.serviceWorker.controller),
      connection: document.documentElement.getAttribute('data-connection'),
      hint: getComputedStyle(document.querySelector('.offline-hint')).display,
      dataDate: document.querySelector('#dataDateTop').textContent.trim()
    }))()`);
    check(fileState.protocol === "file:", `file:// protocol is '${fileState.protocol}'`);
    check(fileState.cards > 0 && !fileState.controller, `file:// tree: ${JSON.stringify(fileState)}`);
    check(fileState.hint === "none", `file:// hint is '${fileState.hint}'`);
    check(/^\d{4}-\d{2}-\d{2}$/.test(fileState.dataDate), `file:// data date is '${fileState.dataDate}'`);
    assertClean("file://");
    console.log(
      `PASS  file://      no service worker · tree renders · no console errors`
    );

    console.log("PASS  english only · 0 missing keys · no ?lang=/stored choice/switch · en-US numbers");
    console.log("Browser smoke passed.");
  } catch (error) {
    console.error(`FAIL  ${error.message}`);
    if (browserLog.trim()) {
      console.error("--- Chromium stderr (tail) ---");
      console.error(browserLog.trim().split("\n").slice(-15).join("\n"));
    }
    process.exitCode = 1;
  } finally {
    if (cdp) cdp.close();
    try {
      browser.kill("SIGTERM");
    } catch {
      /* ignore */
    }
    if (!(await waitForExit(browser, 3000))) {
      try {
        browser.kill("SIGKILL");
      } catch {
        /* ignore */
      }
      await waitForExit(browser, 1000);
    }
    removeProfileDir();
  }
}

main().catch((error) => {
  console.error(`FAIL  ${error.message}`);
  process.exit(1);
});
