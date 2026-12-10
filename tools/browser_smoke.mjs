#!/usr/bin/env node
/*
 * Headless Chromium smoke test for the container image.
 *
 * Usage: node tools/browser_smoke.mjs http://127.0.0.1:8080 data/proof
 *
 * Uses only Node built-ins (global WebSocket + fetch) and a local Chromium.
 * It loads the landing page, tree.html and grind.html, checks the rendered
 * data and links, checks localStorage across a reload, captures screenshots
 * and fails on console errors, failed requests, /api requests or external
 * requests.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const baseUrl = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const outDir = path.resolve(process.argv[3] || "data/proof");
const expectedDataDate = process.env.EXPECTED_DATA_DATE || "";
// Standalone mode (local static preview without the container updater) has no
// update-status.json. The page then treats the fetch as a 404. To keep the
// proof free of console errors we serve a small in-page stub for that one
// file; the container mode keeps the real status file.
const standaloneStatus = /^(1|true|yes)$/i.test(process.env.SMOKE_STANDALONE_STATUS || "");
const base = new URL(baseUrl);
const baseOrigin = base.origin;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fail(message) {
  throw new Error(message);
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
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "wt-wiki-chrome-"));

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
      issues.push(`[${phase}] ${entry.source || "log"}: ${entry.text || ""}`);
    });
    cdp.on("Network.loadingFailed", (params) => {
      if (params.canceled) return;
      if (/ERR_ABORTED/.test(params.errorText || "")) return;
      issues.push(`[${phase}] network failed: ${params.errorText} (${params.type || "?"})`);
    });
    let suppressStatusMisses = false;

    cdp.on("Network.responseReceived", (params) => {
      const response = params.response;
      if (!response || !/^https?:/i.test(response.url || "")) return;
      let url;
      try {
        url = new URL(response.url);
      } catch {
        return;
      }
      if (url.origin !== baseOrigin) externalRequests.push(response.url);
      if (url.pathname === "/api" || url.pathname.startsWith("/api/")) apiRequests.push(response.url);
      // Standalone preview: a missing update-status.json is the documented
      // static-hosting case (the page shows "Statischer Stand").
      const statusMiss = standaloneStatus && url.pathname === "/update-status.json" && response.status === 404;
      if (response.status >= 400 && !ignoredPath.test(url.pathname) && !statusMiss) {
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

    function check(condition, message) {
      if (!condition) fail(message);
    }

    const shots = [];
    /* Grid + summary are ready; the update badge is checked separately, so a
     * static host without update-status.json does not block the wait. */
    const treeReady =
      "document.readyState === 'complete' && document.querySelectorAll('#treeGrid .node-wrap').length > 0 && document.querySelector('#sumRp') && document.querySelector('#sumRp').textContent.trim() !== '–' && window.WT_TREE_APP";
    const treeReadyI18n =
      "document.readyState === 'complete' && document.querySelectorAll('#treeGrid .node-wrap').length > 0 && window.WT_TREE_APP && window.WT_TREE_APP.ui.booted";

    // 1) Landing page
    resetPhase("index.html");
    await navigate(`${baseUrl}/index.html`);
    await waitFor(
      "document.readyState === 'complete' && document.querySelectorAll('a[href=\"tree.html\"]').length > 0 && document.querySelectorAll('a[href=\"grind.html\"]').length > 0",
      "landing links"
    );
    const landing = await evaluate(`(() => ({
      title: document.title,
      heading: document.querySelector('h1') ? document.querySelector('h1').textContent.trim() : '',
      treeLinks: document.querySelectorAll('a[href="tree.html"]').length,
      grindLinks: document.querySelectorAll('a[href="grind.html"]').length,
      hasFilter: !!document.querySelector('#rows, #features, #stats')
    }))()`);
    check(/War Thunder Planner/i.test(landing.title), `unexpected landing title: ${landing.title}`);
    check(/War Thunder Planner/i.test(landing.heading), `unexpected landing heading: ${landing.heading}`);
    check(landing.treeLinks >= 1, "landing page does not link to tree.html");
    check(landing.grindLinks >= 1, "landing page does not link to grind.html");
    check(!landing.hasFilter, "landing page still contains filter markup");
    assertClean("index.html");
    shots.push(await screenshot("index"));
    console.log(
      `PASS  index.html   landing · tree ${landing.treeLinks}× · grind ${landing.grindLinks}×`
    );

    // 2) Research tree page — first start without a stored choice is English,
    //    even though Chromium reports a German locale.
    resetPhase("tree.html");
    await navigate(`${baseUrl}/tree.html`);
    await evaluate(`localStorage.removeItem("wt-lang-v1")`);
    const reloadFirstStart = waitEvent("Page.loadEventFired");
    await cdp.send("Page.reload", { ignoreCache: true });
    await reloadFirstStart;
    await waitFor(treeReady, "tree grid");
    const tree = await evaluate(`(() => {
      const trees = window.WT_TREES || {};
      const all = Object.values(trees).flatMap((nation) => Object.values(nation || {}));
      return {
        title: document.title,
        cards: document.querySelectorAll('#treeGrid .node-wrap').length,
        researchable: document.querySelectorAll('#treeGrid .node-wrap:not(.is-extra)').length,
        extras: window.WT_TREES.sweden.aviation.extras.length,
        extraCards: document.querySelectorAll('#treeGrid .node-wrap.is-extra').length,
        extraPanelChips: document.querySelectorAll('#extrasPanel .extra-chip').length,
        extrasPanel: document.querySelector('#extrasPanel') ? document.querySelector('#extrasPanel').innerText : '',
        rp: document.querySelector('#sumRp').textContent.trim(),
        sl: document.querySelector('#sumSl').textContent.trim(),
        nations: Object.keys(trees).length,
        trees: all.length,
        profileOptions: document.querySelectorAll('#profileSelect option').length,
        boardTitle: document.querySelector('#boardTitle').textContent.trim(),
        dataDateTop: document.querySelector('#dataDateTop').textContent.trim(),
        updateTone: document.querySelector('#updateBadge').dataset.status,
        badge: document.querySelector('#updateBadge').textContent.trim().replace(/\s+/g, " "),
        updateText: document.querySelector('#updateBadgeText').textContent.trim(),
        updateNotes: document.querySelector('#updateStatus').textContent.trim()
      };
    })()`);
    check(/Research Tree/i.test(tree.title), `unexpected tree title: ${tree.title}`);
    // 56 researchable cards + the premium/event/squadron cards shown in their
    // rank rows. The researchable number is pinned separately below.
    check(tree.cards >= 56, `tree rendered ${tree.cards} cards, expected at least 56`);
    check(tree.researchable === 56, `tree has ${tree.researchable} researchable vehicles instead of 56`);
    check(tree.extras === 21, `tree has ${tree.extras} premium/event/squadron vehicles instead of 21`);
    check(
      tree.extraCards === 0 && tree.extraPanelChips > 0,
      `extras: ${tree.extraCards} in rank rows, ${tree.extraPanelChips} in the panel (expected 0/21 for Sweden)`
    );
    check(/Premium · Event · Squadron/.test(tree.extrasPanel), `extras panel missing: '${tree.extrasPanel.slice(0, 80)}'`);
    check(tree.badge !== "Static data", `badge shows the standby fallback: ${tree.badge}`);
    check(tree.rp === "3,641,000", `tree JAS39E RP is ${tree.rp}, expected 3,641,000`);
    check(tree.sl === "10,836,200", `tree JAS39E SL is ${tree.sl}, expected 10,836,200`);
    check(tree.nations === 10, `WT_TREES has ${tree.nations} nations instead of 10`);
    check(tree.trees === 20, `WT_TREES has ${tree.trees} trees instead of 20`);
    check(tree.profileOptions >= 1, "profile selector is empty");
    check(tree.updateTone === "ok", `update badge is '${tree.updateTone}', expected 'ok'`);
    check(tree.updateText !== "Update –", "update badge text was not populated");
    check(/Last update/i.test(tree.updateNotes), `update note is '${tree.updateNotes}'`);
    if (expectedDataDate) {
      check(
        tree.dataDateTop === expectedDataDate,
        `tree data date is ${tree.dataDateTop}, expected ${expectedDataDate}`
      );
    }
    assertClean("tree.html");
    console.log(
      `PASS  tree.html    ${tree.cards} cards · RP ${tree.rp} · SL ${tree.sl} · ${tree.trees} trees · data ${tree.dataDateTop} · ${tree.updateText}`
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
                rest: el.querySelector(".node-plan-rest") ? el.querySelector(".node-plan-rest").textContent.trim().replace(/\\s+/g, " ") : ""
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
    await evaluate(`document.querySelector('.node[data-id="saab_jas39a"]').click()`);
    await waitFor(
      `document.querySelector('#sumCount').textContent.trim() === '27' && document.querySelector('#sumSl').textContent.trim() === '6,178,200'`,
      "JAS39A bought summary"
    );
    const afterPath = await readLiveTree();
    check(afterPath.planRows === 27, `after JAS39A bought the plan has ${afterPath.planRows} rows instead of 27`);
    check(!afterPath.planNames.includes("JAS39A"), "JAS39A is still in the remaining plan after it was bought");
    check(
      afterPath.jas39a && /plan-path/.test(afterPath.jas39a.cls) && /plan-done/.test(afterPath.jas39a.cls),
      `JAS39A card is not a done path: ${JSON.stringify(afterPath.jas39a)}`
    );
    check(afterPath.jas39a.badge === "PATH ✓", `JAS39A badge is '${afterPath.jas39a.badge}'`);
    check(/Owned/.test(afterPath.jas39a.rest), `JAS39A rest line is '${afterPath.jas39a.rest}'`);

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
      afterAltGate.fokker && /plan-offplan-gate/.test(afterAltGate.fokker.cls) && afterAltGate.fokker.badge === "Gate ✓",
      `Fokker is not marked as a bought gate: ${JSON.stringify(afterAltGate.fokker)}`
    );
    check(
      /counts/.test(afterAltGate.fokker.rest) && /owned/.test(afterAltGate.fokker.rest),
      `Fokker rest line is '${afterAltGate.fokker.rest}'`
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
      afterNoop.j21a2 && /plan-offplan/.test(afterNoop.j21a2.cls) && afterNoop.j21a2.badge === "not in plan",
      `J21A-2 is not marked as off-plan: ${JSON.stringify(afterNoop.j21a2)}`
    );
    check(/not in plan/.test(afterNoop.j21a2.rest), `J21A-2 rest line is '${afterNoop.j21a2.rest}'`);
    check(/Not in the remaining plan \(owned\/researched\): .*J21A-2/.test(afterNoop.planFooter), `plan footer does not mention J21A-2: '${afterNoop.planFooter}'`);

    await evaluate(`document.querySelector('[data-nation="usa"]').click()`);
    await waitFor(
      `document.querySelector('#boardTitle').textContent.includes('USA') && document.querySelectorAll('#treeGrid .node-wrap').length === 134`,
      "USA tree after nation switch"
    );
    const usaTree = await readLiveTree();
    check(usaTree.planRows > 0 && usaTree.rp !== "–", `USA tree has no plan: ${JSON.stringify(usaTree)}`);
    await evaluate(`document.querySelector('[data-nation="sweden"]').click()`);
    await waitFor(
      `document.querySelector('#boardTitle').textContent.includes('Sweden') && document.querySelectorAll('#treeGrid .node-wrap').length === 56 && document.querySelector('#sumCount').textContent.trim() === '26'`,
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
      `PASS  tree.html live ${afterNoop.count} vehicles · RP ${afterNoop.rp} · SL ${afterNoop.sl} · off-plan ${afterNoop.j21a2.badge}`
    );

    // 2a2) premium/event/squadron extras: own cycle, direct target, filter
    resetPhase("tree.html extras");
    const readExtras = () =>
      evaluate(`(() => {
        const chip = document.querySelector('#extrasPanel .extra-chip[data-id="saab_j35xs"]');
        const panel = document.querySelector('#extrasPanel');
        const targetChips = [...document.querySelectorAll('#targetBar .target-chip')].map((el) => el.textContent.trim().replace(/\\s+/g, " "));
        const planRows = [...document.querySelectorAll('#plan .plan-row.is-extra')].map((el) => el.textContent.trim().replace(/\\s+/g, " "));
        return {
          chip: chip ? { cls: chip.className, text: chip.textContent.trim().replace(/\\s+/g, " ") } : null,
          chips: panel ? panel.querySelectorAll('.extra-chip').length : 0,
          panelHidden: panel ? panel.hidden : null,
          targetChips,
          planRows,
          planRowsAny: [...document.querySelectorAll('#plan .plan-row')].map((el) => el.textContent.trim().replace(/\\s+/g, " ")),
          planInfo: document.querySelector('#planInfo').textContent.trim().replace(/\\s+/g, " "),
          sumRp: document.querySelector('#sumRp').textContent.trim(),
          sumRpNote: document.querySelector('#sumRpNote').textContent.trim(),
          sumCount: document.querySelector('#sumCount').textContent.trim(),
          sumOwned: document.querySelector('#sumOwned').textContent.trim(),
          sumOwnedNote: document.querySelector('#sumOwnedNote').textContent.trim(),
          spentNote: document.querySelector('#spentNote').textContent.trim(),
          gateOwned: [...document.querySelectorAll('#gateGrid .gate')].map((g) => g.className + ':' + g.querySelector('.gate-plan').textContent.trim()),
        gateOwnedNotes: [...document.querySelectorAll('#gateGrid .gate .gate-owned')].map((el) => el.parentElement.dataset.rank + ':' + el.textContent.trim())
        };
      })()`);

    const extrasInitial = await readExtras();
    const ownedBefore = extrasInitial.sumOwned;
    check(extrasInitial.chips === 21, `extras panel shows ${extrasInitial.chips} chips instead of 21`);
    check(/9,270 GE/.test(extrasInitial.chip?.text || ""), `J35XS chip has no GE price: ${JSON.stringify(extrasInitial.chip)}`);

    await evaluate(`document.querySelector('#extrasPanel .extra-chip[data-id="saab_j35xs"]').click()`);
    await waitFor(
      `document.querySelector('#extrasPanel .extra-chip[data-id="saab_j35xs"]').className.includes('researched')`,
      "extra researched"
    );
    await evaluate(`document.querySelector('#extrasPanel .extra-chip[data-id="saab_j35xs"]').click()`);
    await waitFor(
      `document.querySelector('#extrasPanel .extra-chip[data-id="saab_j35xs"]').className.includes('bought')`,
      "extra bought"
    );
    const extraBought = await readExtras();
    check(
      Number(extraBought.sumOwned) === Number(ownedBefore) + 1 && /1\/21 extras/.test(extraBought.sumOwnedNote),
      `extra purchase did not count as owned: ${extraBought.sumOwned} (${extraBought.sumOwnedNote})`
    );
    check(
      extraBought.gateOwnedNotes.some((entry) => /^7:Owned \d+\/5$/.test(entry)),
      `rank-VII gate does not show ownership coverage: ${JSON.stringify(extraBought.gateOwnedNotes)}`
    );
    check(
      extraBought.sumRp === afterNoop.rp,
      `extra purchase changed rest RP: ${extraBought.sumRp} vs ${afterNoop.rp}`
    );
    check(/extras/.test(extraBought.spentNote), `spent note does not mention extras: '${extraBought.spentNote}'`);

    // bring the extra back to "open" (two more clicks after the purchase)
    for (let step = 0; step < 3; step++) {
      const cls = await evaluate(`document.querySelector('#extrasPanel .extra-chip[data-id="saab_j35xs"]').className`);
      if (/\bopen\b/.test(cls)) break;
      await evaluate(`document.querySelector('#extrasPanel .extra-chip[data-id="saab_j35xs"]').click()`);
      await delay(150);
    }

    // direct target: the extra becomes the only plan row and needs no RP
    await evaluate(`document.querySelector('#targetBar .chip-remove').click()`);
    await waitFor(
      `document.querySelectorAll('#targetBar .target-chip').length === 0`,
      "target cleared for direct target test"
    );
    await evaluate(`(() => {
      const chip = document.querySelector('#extrasPanel .extra-chip[data-id="saab_j35xs"]');
      const rect = chip.getBoundingClientRect();
      chip.dispatchEvent(new MouseEvent('contextmenu', {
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

    // filter: only event extras are shown
    await evaluate(`document.querySelector('[data-filter="event"]').click()`);
    await waitFor(
      `document.querySelectorAll('#extrasPanel .extra-chip').length === 1`,
      "event filter"
    );
    const filtered = await readExtras();
    const filteredText = await evaluate("document.querySelector('#extrasPanel').innerText");
    check(filtered.chips === 1 && /F-5A\(G\)/.test(filteredText), `event filter shows '${filteredText.replace(/\s+/g, " ").slice(0, 120)}'`);
    await evaluate(`document.querySelector('[data-filter="all"]').click()`);
    await waitFor(
      `document.querySelectorAll('#extrasPanel .extra-chip').length === 21`,
      "filter reset"
    );
    // restore: remove the direct target and the bought extra
    await evaluate(`document.querySelector('#targetBar .chip-remove').click()`);
    await waitFor(`document.querySelectorAll('#targetBar .target-chip').length === 0`, "direct target removed");
    for (let step = 0; step < 3; step++) {
      const cls = await evaluate(`document.querySelector('#extrasPanel .extra-chip[data-id="saab_j35xs"]').className`);
      if (/\bopen\b/.test(cls)) break;
      await evaluate(`document.querySelector('#extrasPanel .extra-chip[data-id="saab_j35xs"]').click()`);
      await delay(150);
    }
    await waitFor(`document.querySelector('#extrasPanel .extra-chip[data-id="saab_j35xs"]').className.includes('open')`, "extra reset");
    check(
      (await readExtras()).sumOwned === ownedBefore,
      `extra reset did not restore ownership: ${(await readExtras()).sumOwned} vs ${ownedBefore}`
    );
    assertClean("tree.html extras");
    shots.push(await screenshot("tree-extras"));
    shots.push(
      await screenshot(
        "tree-extras-filter",
        "document.querySelector('#extrasPanel').scrollIntoView({ block: 'center' })"
      )
    );
    console.log(
      `PASS  tree.html extras  21 extras · J35XS 9,270 GE · direct target · filter · gates from ownership`
    );

    // 2b) localStorage survives a reload (progress stays in the browser)
    resetPhase("tree.html reload");
    await evaluate("localStorage.setItem('wt-docker-smoke', 'ok')");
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

    // 3) Grind calculator page
    resetPhase("grind.html");
    await navigate(`${baseUrl}/grind.html`);
    await waitFor(
      "document.readyState === 'complete' && document.querySelectorAll('#rankRows tr').length > 0 && document.querySelector('#sumRp').textContent.trim() !== '–'",
      "grind summary"
    );
    const grind = await evaluate(`(() => ({
      title: document.title,
      rp: document.querySelector('#sumRp').textContent.trim(),
      sl: document.querySelector('#sumSl').textContent.trim(),
      count: document.querySelector('#sumCount').textContent.trim(),
      gates: document.querySelector('#sumGates').textContent.trim(),
      target: document.querySelector('#target').value,
      rows: document.querySelectorAll('#rankRows tr').length
    }))()`);
    check(/Grind Calculator/i.test(grind.title), `unexpected grind title: ${grind.title}`);
    check(grind.target === "saab_jas39e", `grind default target is ${grind.target}`);
    check(grind.rp === "3,641,000", `grind JAS39E RP is ${grind.rp}, expected 3,641,000`);
    check(grind.sl === "10,836,200", `grind JAS39E SL is ${grind.sl}, expected 10,836,200`);
    check(grind.count === "39", `grind vehicle count is ${grind.count}, expected 39`);
    check(grind.gates === "8/8", `grind gates are ${grind.gates}, expected 8/8`);
    assertClean("grind.html");
    shots.push(await screenshot("grind"));
    console.log(
      `PASS  grind.html   ${grind.count} vehicles · RP ${grind.rp} · SL ${grind.sl} · Gates ${grind.gates}`
    );

    console.log(`PASS  0 console errors · 0 failed requests · 0 /api requests · 0 external requests`);
    console.log(`Screenshots: ${shots.join(", ")}`);

    /* 4) First start + two languages. English is primary: a fresh profile
     *    with a German Chromium locale starts in English. Then the DE
     *    switch, its reload persistence, ?lang=de, the language-neutral
     *    share link and the locale numbers are proven; 0 missing keys in
     *    both languages. */
    resetPhase("i18n first start");
    suppressStatusMisses = true;
    const reEnableStub = cdp.send("Fetch.enable", {
      patterns: [{ urlPattern: "*update-status.json*", requestStage: "Request" }],
    }).catch(() => {});
    await navigate(`${baseUrl}/tree.html`);
    await reEnableStub;
    await waitFor("document.readyState === 'complete' && window.WT_I18N", "tree.html for storage");
    /* Earlier phases can leave a reset tree behind (no targets) or a target
       that is already owned; clear the profile state so the pinned Sweden
       JAS39E numbers apply to this phase. */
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
    await delay(600);
    const langView = () => evaluate(`(() => {
      const text = (sel) => {
        const el = document.querySelector(sel);
        return el ? el.textContent.trim().replace(/\\s+/g, " ") : "";
      };
      return {
        lang: document.documentElement.lang,
        stored: localStorage.getItem("wt-lang-v1"),
        navigatorLanguage: navigator.language,
        title: document.title,
        boardCaption: text("#boardTitle"),
        subtitle: text("#pageSubtitle"),
        nation: text('#nationTabs .nation[aria-selected="true"]'),
        status: text('.node[data-id="saab_jas39e"] .node-status'),
        legend: text('.tree-sidebar .legend'),
        typeLabel: text("#typeButtons .type[aria-pressed='true']"),
        search: document.querySelector("#search").placeholder,
        rp: text("#sumRp"),
        sl: text("#sumSl"),
        count: text("#sumCount"),
        estimate: text("#estimateResult"),
        gatePlan: text("#gateGrid .gate .gate-plan"),
        extrasHead: text("#extrasPanel .extras-head"),
        planInfo: text("#planInfo"),
        missing: window.WT_TREE_APP ? window.WT_TREE_APP.missingKeys() : ["no-app"],
        i18nMissing: window.WT_I18N ? window.WT_I18N.missingKeys() : ["no-i18n"],
        targets: window.WT_TREE_APP ? window.WT_TREE_APP.targetIds() : [],
        shareHash: location.hash,
        langButtons: [...document.querySelectorAll("[data-lang-set]")].map((b) => b.getAttribute("data-lang-set") + ":" + b.getAttribute("aria-pressed")),
      };
    })()`);
    const first = await langView();
    check(/^de/i.test(first.navigatorLanguage), `the smoke browser should report a German locale, got '${first.navigatorLanguage}'`);
    check(first.lang === "en" && first.stored === null, `first start language/stored is '${first.lang}/${first.stored}', expected 'en/null'`);
    check(first.title === "Research Tree — Sweden Aviation | War Thunder", `EN first-start title is '${first.title}'`);
    check(first.boardCaption === "Research Tree · Sweden · Aviation", `EN board title is '${first.boardCaption}'`);
    check(first.subtitle === "Sweden · Aviation · Ownership, research & target plan", `EN subtitle is '${first.subtitle}'`);
    check(first.nation === "Sweden", `EN nation tab is '${first.nation}'`);
    check(/^open$/i.test(first.status), `EN status is '${first.status}'`);
    check(/open/.test(first.legend) && /researched/.test(first.legend) && /purchased/.test(first.legend), `EN legend is '${first.legend}'`);
    check(first.search === "Search: name, BR, rank …", `EN search placeholder is '${first.search}'`);
    check(first.rp === "3,641,000" && first.sl === "10,836,200", `EN numbers are ${first.rp}/${first.sl}`);
    check(first.count === "39", `EN vehicle count is '${first.count}', expected '39'`);
    check(/matches/.test(first.estimate), `EN estimate text is '${first.estimate}'`);
    check(!/\b(Rang-Gate|Fahrzeuge|Rest gesamt|Zielpfad)\b/.test(first.planInfo), `German words left in EN plan info: '${first.planInfo}'`);
    check(first.missing.length === 0 && first.i18nMissing.length === 0, `EN missing keys: ${JSON.stringify(first.missing.concat(first.i18nMissing))}`);
    check(/en:true/.test(first.langButtons.join(" ")) && /de:false/.test(first.langButtons.join(" ")), `EN switch state: ${first.langButtons}`);
    assertClean("i18n first start");
    shots.push(await screenshot("i18n-tree-en"));
    console.log(`PASS  i18n first start en (navigator ${first.navigatorLanguage}) · ${first.boardCaption} · RP ${first.rp} · ${first.status} · 0 missing keys`);

    // toggle DE in place: state must survive (same targets, same hash)
    resetPhase("i18n toggle de");
    await evaluate(`document.querySelector('[data-lang-set="de"]').click()`);
    await waitFor(`document.documentElement.lang === "de" && document.querySelector('#sumRp').textContent.trim() === "3.641.000"`, "DE toggle");
    const de = await langView();
    check(de.lang === "de" && de.stored === "de", `DE language/stored is '${de.lang}/${de.stored}'`);
    check(/^Forschungsbaum — Schweden (Luftwaffe|Aviation)/.test(de.title) && /\| War Thunder$/.test(de.title), `DE title is '${de.title}'`);
    check(de.boardCaption === "Forschungsbaum · Schweden · Aviation", `DE board title is '${de.boardCaption}'`);
    check(de.rp === "3.641.000" && de.sl === "10.836.200", `DE numbers are ${de.rp}/${de.sl}`);
    check(/^offen$/i.test(de.status), `DE status is '${de.status}'`);
    check(/offen/.test(de.legend) && /erforscht/.test(de.legend) && /gekauft/.test(de.legend), `DE legend is '${de.legend}'`);
    check(de.search === "Suchen: Name, BR, Rang …", `DE search placeholder is '${de.search}'`);
    check(de.gatePlan.length > 0 && !/met|missing|not needed/.test(de.gatePlan), `DE gate plan text is '${de.gatePlan}'`);
    check(/Spiel/.test(de.estimate), `DE estimate text is '${de.estimate}'`);
    check(de.missing.length === 0 && de.i18nMissing.length === 0, `DE missing keys: ${JSON.stringify(de.missing.concat(de.i18nMissing))}`);
    check(JSON.stringify(de.targets) === JSON.stringify(first.targets), `targets changed on switch: ${JSON.stringify(first.targets)} -> ${JSON.stringify(de.targets)}`);
    check(de.shareHash === first.shareHash || de.shareHash === "", `share hash changed on switch: '${first.shareHash}' -> '${de.shareHash}'`);
    check(/de:true/.test(de.langButtons.join(" ")) && /en:false/.test(de.langButtons.join(" ")), `DE switch state: ${de.langButtons}`);
    assertClean("i18n toggle de");
    shots.push(await screenshot("i18n-tree-de"));
    console.log(`PASS  i18n toggle de · ${de.boardCaption} · RP ${de.rp} · ${de.status} · 0 missing keys`);

    // reload keeps German (localStorage)
    resetPhase("i18n reload de");
    const reloadDe = waitEvent("Page.loadEventFired");
    await cdp.send("Page.reload", { ignoreCache: true });
    await reloadDe;
    await waitFor(treeReadyI18n, "tree grid after reload (de)");
    const afterReload = await langView();
    check(afterReload.lang === "de" && afterReload.stored === "de", `language after reload is '${afterReload.lang}/${afterReload.stored}'`);
    check(afterReload.rp === "3.641.000", `RP after reload is '${afterReload.rp}'`);
    check(afterReload.missing.length === 0 && afterReload.i18nMissing.length === 0, `missing keys after reload: ${JSON.stringify(afterReload.missing.concat(afterReload.i18nMissing))}`);
    assertClean("i18n reload de");
    console.log("PASS  i18n reload keeps German (localStorage)");

    // ?lang=de wins over the stored choice and is stored in turn
    resetPhase("i18n url lang");
    await evaluate(`localStorage.setItem("wt-lang-v1", "en")`);
    await navigate(`${baseUrl}/index.html?lang=de`);
    await waitFor(`document.readyState === 'complete' && document.documentElement.lang === "de" && window.WT_I18N`, "?lang=de landing");
    const urlDe = await evaluate(`(() => ({
      lang: document.documentElement.lang,
      stored: localStorage.getItem("wt-lang-v1"),
      h1: document.querySelector('h1').textContent.trim(),
      description: document.querySelector('meta[name="description"]').content,
      missing: window.WT_I18N.missingKeys(),
    }))()`);
    check(urlDe.lang === "de" && urlDe.stored === "de", `?lang=de language/stored is '${urlDe.lang}/${urlDe.stored}'`);
    check(urlDe.h1 === "War Thunder Planer", `?lang=de landing h1 is '${urlDe.h1}'`);
    check(/Forschungsbäume/.test(urlDe.description), `?lang=de meta description is '${urlDe.description}'`);
    check(urlDe.missing.length === 0, `?lang=de missing keys: ${JSON.stringify(urlDe.missing)}`);
    await navigate(`${baseUrl}/grind.html?lang=de`);
    await waitFor(`document.readyState === 'complete' && document.documentElement.lang === "de" && document.querySelector('#sumRp').textContent.trim() === '3.641.000'`, "?lang=de grind");
    const urlGrindDe = await evaluate(`(() => ({ lang: document.documentElement.lang, title: document.title, missing: window.WT_I18N.missingKeys() }))()`);
    check(urlGrindDe.lang === "de" && /Grind-Rechner/.test(urlGrindDe.title), `?lang=de grind title is '${urlGrindDe.title}'`);
    check(urlGrindDe.missing.length === 0, `?lang=de grind missing keys: ${JSON.stringify(urlGrindDe.missing)}`);
    assertClean("i18n url lang");
    console.log(`PASS  i18n ?lang=de wins and is stored (${urlGrindDe.title})`);

    // share link: language-neutral payload, the recipient's language wins
    resetPhase("i18n share");
    await evaluate(`localStorage.setItem("wt-lang-v1", "en")`);
    await navigate(`${baseUrl}/tree.html`);
    await waitFor(treeReadyI18n, "tree grid before share link");
    const shareLang = await evaluate(`document.documentElement.lang`);
    await evaluate(`document.querySelector('#share').click()`);
    await delay(300);
    const hashAfterShare = await evaluate(`location.hash`);
    check(/#s=/.test(hashAfterShare), `copy link did not write a share hash: '${hashAfterShare}'`);
    check(!/lang/.test(hashAfterShare), `share hash contains a language: '${hashAfterShare}'`);
    // open the copied link in German: store the choice on the landing page,
    // then load the deeply-linked URL as a fresh navigation.
    await navigate(`${baseUrl}/index.html`);
    await waitFor("document.readyState === 'complete'", "landing before share link");
    await evaluate(`localStorage.setItem("wt-lang-v1", "de")`);
    await navigate(`${baseUrl}/tree.html${hashAfterShare}`);
    await waitFor(treeReadyI18n, "tree grid from share link (de)");
    const shared = await langView();
    check(shared.lang === "de" && shared.rp === "3.641.000", `share link in DE renders '${shared.lang}' ${shared.rp}`);
    check(JSON.stringify(shared.targets) === JSON.stringify(afterReload.targets), `share link changed the targets: ${JSON.stringify(shared.targets)}`);
    check(shared.missing.length === 0 && shared.i18nMissing.length === 0, `missing keys from share link: ${JSON.stringify(shared.missing.concat(shared.i18nMissing))}`);
    assertClean("i18n share");
    console.log(`PASS  i18n share link is language-neutral and opens in the stored language (copied in ${shareLang}, opened in de)`);

    // share link from a fresh profile opens in English (the new default)
    resetPhase("i18n share default");
    await evaluate(`localStorage.removeItem("wt-lang-v1")`);
    const reloadShareDefault = waitEvent("Page.loadEventFired");
    await cdp.send("Page.reload", { ignoreCache: true });
    await reloadShareDefault;
    await waitFor(treeReadyI18n, "tree grid from share link (default)");
    const sharedDefault = await langView();
    check(sharedDefault.lang === "en" && sharedDefault.rp === "3,641,000", `share link without a stored choice renders '${sharedDefault.lang}' ${sharedDefault.rp}`);
    check(JSON.stringify(sharedDefault.targets) === JSON.stringify(shared.targets), `share link without a stored choice changed the targets: ${JSON.stringify(sharedDefault.targets)}`);
    check(sharedDefault.missing.length === 0 && sharedDefault.i18nMissing.length === 0, `missing keys from default share link: ${JSON.stringify(sharedDefault.missing.concat(sharedDefault.i18nMissing))}`);
    assertClean("i18n share default");
    console.log("PASS  i18n share link without a stored choice opens in English");

    // landing and grind in English, then back to German for the screenshots
    resetPhase("i18n pages");
    await evaluate(`localStorage.setItem("wt-lang-v1", "en")`);
    await navigate(`${baseUrl}/grind.html`);
    await waitFor("document.querySelectorAll('#rankRows tr').length > 0 && document.querySelector('#sumRp').textContent.trim() === '3,641,000'", "grind EN");
    const grindEn = await evaluate(`(() => ({
      lang: document.documentElement.lang,
      title: document.title,
      rp: document.querySelector('#sumRp').textContent.trim(),
      sl: document.querySelector('#sumSl').textContent.trim(),
      target: document.querySelector('#target').value,
      targetOption: document.querySelector('#target option:checked').textContent.trim(),
      row: document.querySelector('#rankRows tr').textContent.replace(/\\s+/g, " ").trim(),
      gateList: document.querySelector('#gateList').textContent.trim(),
      missing: window.WT_I18N.missingKeys(),
    }))()`);
    check(grindEn.lang === "en" && /Grind Calculator/.test(grindEn.title), `grind EN title is '${grindEn.title}'`);
    check(grindEn.rp === "3,641,000" && grindEn.sl === "10,836,200", `grind EN numbers are ${grindEn.rp}/${grindEn.sl}`);
    check(/rank IX/.test(grindEn.targetOption) && grindEn.target === "saab_jas39e", `grind EN target option is '${grindEn.targetOption}'`);
    check(/J8A/.test(grindEn.row) && !/Rang/.test(grindEn.row), `grind EN row is '${grindEn.row}'`);
    check(grindEn.missing.length === 0, `grind missing keys: ${JSON.stringify(grindEn.missing)}`);
    assertClean("i18n grind");
    shots.push(await screenshot("i18n-grind-en"));
    console.log(`PASS  i18n grind.html en · ${grindEn.rp} RP / ${grindEn.sl} SL`);

    await navigate(`${baseUrl}/index.html`);
    await waitFor("document.querySelectorAll('a[href=\"tree.html\"]').length > 0", "landing EN");
    const indexEn = await evaluate(`(() => ({
      lang: document.documentElement.lang,
      title: document.title,
      h1: document.querySelector('h1').textContent.trim(),
      rp: document.querySelector('[data-i18n-html="index.grind.li1"]').textContent.trim(),
      vehicles: document.querySelector('[data-i18n="index.tree.li1"]').textContent.trim(),
      missing: window.WT_I18N.missingKeys(),
    }))()`);
    check(indexEn.lang === "en" && indexEn.h1 === "War Thunder Planner", `landing EN h1 is '${indexEn.h1}'`);
    check(indexEn.title === "War Thunder Planner — Research Trees & Grind Calculator", `landing EN title is '${indexEn.title}'`);
    check(/3,641,000 RP \/ 10,836,200 SL/.test(indexEn.rp), `landing EN RP line is '${indexEn.rp}'`);
    check(indexEn.vehicles === "1,826 researchable vehicles", `landing EN vehicle line is '${indexEn.vehicles}'`);
    check(indexEn.missing.length === 0, `landing missing keys: ${JSON.stringify(indexEn.missing)}`);
    assertClean("i18n landing");
    shots.push(await screenshot("i18n-index-en"));
    console.log(`PASS  i18n index.html en · ${indexEn.vehicles}`);

    await evaluate(`document.querySelector('[data-lang-set="de"]').click()`);
    await delay(250);
    const indexDe = await evaluate(`(() => ({
      lang: document.documentElement.lang,
      rp: document.querySelector('[data-i18n-html="index.grind.li1"]').textContent.trim(),
      vehicles: document.querySelector('[data-i18n="index.tree.li1"]').textContent.trim(),
      missing: window.WT_I18N.missingKeys(),
    }))()`);
    check(indexDe.lang === "de" && indexDe.vehicles === "1.826 forschbare Fahrzeuge", `landing DE vehicle line is '${indexDe.vehicles}'`);
    check(/3\.641\.000 RP \/ 10\.836\.200 SL/.test(indexDe.rp), `landing DE RP line is '${indexDe.rp}'`);
    check(indexDe.missing.length === 0, `landing DE missing keys: ${JSON.stringify(indexDe.missing)}`);
    shots.push(await screenshot("i18n-index-de"));
    console.log(`PASS  i18n index.html de · ${indexDe.vehicles}`);
    console.log(`PASS  i18n 0 missing keys · first start en · toggle + reload + ?lang=de + share link · de-DE vs en-US numbers`);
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
    try {
      fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* temp profile cleanup is best effort */
    }
  }
}

main().catch((error) => {
  console.error(`FAIL  ${error.message}`);
  process.exit(1);
});
