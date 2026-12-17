#!/usr/bin/env node
"use strict";

/* Reproducible Node benchmark for the Performance & Share round.
 *
 * Run from anywhere: node tools/bench_perf.js [options]
 *   --json                 emit one structured JSON report (runtime, CPU, cases)
 *   --samples N            measured interleaved rounds per case (default 5)
 *   --baseline FILE        compare medians with a saved --json report
 *   --tolerance PERCENT    baseline tolerance above the baseline (default 100)
 *   --min-delta-ms MS      absolute floor for a baseline regression (default 5)
 *   --help                 show this help
 *
 * Every case is validated (solve errors and result shapes), warmed up once and
 * then timed in `--samples` interleaved rounds (alternating case order) before
 * reporting the median, min, max and mean.  The baseline comparison is
 * deliberately generous: a metric regresses only when its median exceeds the
 * baseline by more than both PERCENT and MS.  Built-ins only; no browser, no
 * network.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

function usage() {
  return [
    "Usage: node tools/bench_perf.js [--json] [--samples N] [--baseline FILE]",
    "       [--tolerance PERCENT] [--min-delta-ms MS]",
    "",
    "  --json               one JSON report with runtime/CPU info and case stats",
    "  --samples N          interleaved measured rounds per case (default: 5)",
    "  --baseline FILE      compare medians to a previous --json report",
    "  --tolerance PERCENT  baseline tolerance in percent (default: 100)",
    "  --min-delta-ms MS    absolute regression floor in ms (default: 5)",
    "  --help               this text",
    "",
    "Exit codes: 0 ok, 1 validation/baseline regression, 2 usage.",
  ].join("\n");
}

function parseArgs(argv) {
  const opts = {
    json: false,
    samples: 5,
    baseline: null,
    tolerance: 100,
    minDeltaMs: 5,
    help: false,
  };
  const takeValue = (index, key, inline) => {
    if (inline !== undefined) return { value: inline, next: index };
    if (index + 1 >= argv.length) throw new Error(`missing value for ${key}`);
    return { value: argv[index + 1], next: index + 1 };
  };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (!raw.startsWith("--")) throw new Error(`unknown argument: ${raw}`);
    const eq = raw.indexOf("=");
    const key = eq === -1 ? raw : raw.slice(0, eq);
    const inline = eq === -1 ? undefined : raw.slice(eq + 1);
    if (key === "--json") {
      if (inline !== undefined) throw new Error("--json does not take a value");
      opts.json = true;
    } else if (key === "--help" || key === "-h") {
      opts.help = true;
    } else if (key === "--samples") {
      const taken = takeValue(i, key, inline);
      i = taken.next;
      const value = Number(taken.value);
      if (!Number.isInteger(value) || value < 1 || value > 100) {
        throw new Error("--samples must be an integer between 1 and 100");
      }
      opts.samples = value;
    } else if (key === "--baseline") {
      const taken = takeValue(i, key, inline);
      i = taken.next;
      if (!taken.value) throw new Error("--baseline needs a file path");
      opts.baseline = taken.value;
    } else if (key === "--tolerance") {
      const taken = takeValue(i, key, inline);
      i = taken.next;
      const value = Number(taken.value);
      if (!Number.isFinite(value) || value < 0) {
        throw new Error("--tolerance must be a non-negative number");
      }
      opts.tolerance = value;
    } else if (key === "--min-delta-ms") {
      const taken = takeValue(i, key, inline);
      i = taken.next;
      const value = Number(taken.value);
      if (!Number.isFinite(value) || value < 0) {
        throw new Error("--min-delta-ms must be a non-negative number");
      }
      opts.minDeltaMs = value;
    } else {
      throw new Error(`unknown argument: ${raw}`);
    }
  }
  return opts;
}

function nowMs() {
  return Number(process.hrtime.bigint()) / 1e6;
}

function timed(fn) {
  const t0 = process.hrtime.bigint();
  const value = fn();
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  return { ms, value };
}

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  return (sorted[middle - 1] + sorted[middle]) / 2;
}

function roundTo(value, digits) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function summarize(samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const total = samples.reduce((sum, value) => sum + value, 0);
  return {
    unit: "ms",
    samples: samples.map((value) => roundTo(value, 4)),
    median: roundTo(median(samples), 4),
    min: roundTo(sorted[0], 4),
    max: roundTo(sorted[sorted.length - 1], 4),
    mean: roundTo(total / samples.length, 4),
  };
}

function treeTargets(data, n) {
  const all = [];
  for (const segment of data.segments) {
    for (const node of [...(segment.main || []), ...(segment.optional || [])]) all.push(node.id);
  }
  const picked = [];
  const add = (id) => {
    if (id && !picked.includes(id)) picked.push(id);
  };
  add(data.targetDefault);
  for (const id of all) {
    if (picked.length >= n) break;
    add(id);
  }
  return picked.slice(0, n);
}

function ownedExtrasStatus(data, count) {
  const status = {};
  for (const extra of data.extras || []) {
    if (Object.keys(status).length >= count) break;
    if (extra.rank != null && extra.rank >= 1) status[extra.id] = 2;
  }
  return status;
}

function stripExtras(core, status) {
  const out = {};
  for (const [id, level] of Object.entries(status)) {
    if (!core.isExtra(id)) out[id] = level;
  }
  return out;
}

/* Result validation: a benchmark must not report a failure as a timing. */
function assertSolve(result, label) {
  if (!result || typeof result !== "object") {
    throw new Error(`${label}: solve returned no result`);
  }
  if (result.error) throw new Error(`${label}: solve error: ${result.error}`);
  if (
    !result.total ||
    !Number.isFinite(result.total.rp) ||
    !Number.isFinite(result.total.sl)
  ) {
    throw new Error(`${label}: solve result has no finite totals`);
  }
  if (!Array.isArray(result.plan)) {
    throw new Error(`${label}: solve result has no plan array`);
  }
  if (Array.isArray(result.targetResults)) {
    for (let index = 0; index < result.targetResults.length; index++) {
      const entry = result.targetResults[index];
      if (entry && entry.error) {
        throw new Error(`${label}: target ${index} error: ${entry.error}`);
      }
    }
  }
  return result;
}

function assertIndex(index, label) {
  if (!Array.isArray(index) || index.length === 0) {
    throw new Error(`${label}: search index is empty or not an array`);
  }
  return index;
}

function assertSearch(result, label, limit) {
  if (!result || typeof result !== "object") {
    throw new Error(`${label}: search returned no result`);
  }
  if (result.error) throw new Error(`${label}: search error: ${result.error}`);
  if (!Array.isArray(result.items)) {
    throw new Error(`${label}: search result has no items array`);
  }
  if (!Number.isInteger(result.total) || result.total < 0) {
    throw new Error(`${label}: search result has an invalid total`);
  }
  if (result.items.length > limit) {
    throw new Error(`${label}: search returned more than ${limit} items`);
  }
  if (result.items.length !== Math.min(result.total, limit)) {
    throw new Error(
      `${label}: search items length ${result.items.length} does not match total ${result.total}`
    );
  }
  return result;
}

function assertSpent(result, label, expectedTrees) {
  if (!result || typeof result !== "object") {
    throw new Error(`${label}: computeSpent returned no result`);
  }
  if (result.error) throw new Error(`${label}: computeSpent error: ${result.error}`);
  if (!result.total || !result.perTree || typeof result.perTree !== "object") {
    throw new Error(`${label}: computeSpent result is incomplete`);
  }
  if (!Number.isFinite(result.total.rp) || !Number.isFinite(result.total.sl)) {
    throw new Error(`${label}: computeSpent totals are not finite`);
  }
  const trees = Object.keys(result.perTree).length;
  if (trees !== expectedTrees) {
    throw new Error(`${label}: expected ${expectedTrees} trees, got ${trees}`);
  }
  return result;
}

function loadData() {
  const root = path.resolve(__dirname, "..");
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(root, "grind-data.js"), "utf8"), context);
  const trees = context.window.WT_TREES;
  if (!trees || !trees.usa || !trees.usa.aviation || !trees.ussr || !trees.ussr.army) {
    throw new Error("grind-data.js does not contain the expected USA/USSR trees");
  }
  const meta = context.window.WT_META || null;
  const Core = require(path.join(root, "tree-core.js"));
  return { root, trees, meta, Core };
}

function buildCases({ trees, Core }) {
  const usaData = trees.usa.aviation;
  const ussrData = trees.ussr.army;
  const cases = [];
  const formatters = new Map();

  const addCase = (descriptor, formatter) => {
    cases.push(descriptor);
    if (formatter) formatters.set(descriptor.id, formatter);
  };

  // Warm V8/JIT on a small tree before defining/timing cases.
  {
    const warm = Core.create(trees.sweden.aviation);
    for (let i = 0; i < 3; i++) {
      const result = warm.solveMany({}, [trees.sweden.aviation.targetDefault], "rp", {
        startRank: 1,
      });
      assertSolve(result, "warm-up solve");
    }
  }

  // 1. Cold solves (fresh core, empty status).
  for (const n of [1, 4, 8, 16]) {
    const ids = treeTargets(usaData, n);
    const label = `USA Aviation ${n} target${n === 1 ? "" : "s"} cold`;
    addCase(
      {
        id: `cold_usa_aviation_${n}`,
        group: "cold",
        label,
        metricKeys: ["ms"],
        run() {
          const core = Core.create(usaData);
          const { ms, value } = timed(() =>
            core.solveMany({}, ids, "rp", { startRank: 1 })
          );
          const result = assertSolve(value, label);
          return {
            metrics: { ms },
            details: {
              targets: ids.length,
              rp: result.total.rp,
              sl: result.total.sl,
              planCount: result.plan.length,
            },
          };
        },
      },
      (entry) =>
        `${entry.label}: ${entry.metrics.ms.median.toFixed(1)} ms (${entry.metrics.ms.samples
          .map((value) => value.toFixed(1))
          .join("/")})`
    );
  }
  {
    const ids = treeTargets(ussrData, 16);
    const label = "USSR Army 16 targets cold";
    addCase(
      {
        id: "cold_ussr_army_16",
        group: "cold",
        label,
        metricKeys: ["ms"],
        run() {
          const core = Core.create(ussrData);
          const { ms, value } = timed(() =>
            core.solveMany({}, ids, "rp", { startRank: 1 })
          );
          const result = assertSolve(value, label);
          return {
            metrics: { ms },
            details: {
              targets: ids.length,
              rp: result.total.rp,
              sl: result.total.sl,
              planCount: result.plan.length,
            },
          };
        },
      },
      (entry) =>
        `${entry.label}: ${entry.metrics.ms.median.toFixed(1)} ms (${entry.metrics.ms.samples
          .map((value) => value.toFixed(1))
          .join("/")})`
    );
  }

  // 2. Adding targets 1..16 one by one on the same core.
  for (const [slug, label, data] of [
    ["usa_aviation", "USA Aviation", usaData],
    ["ussr_army", "USSR Army", ussrData],
  ]) {
    const ids = treeTargets(data, 16);
    const caseLabel = `${label} add 16 targets incrementally`;
    addCase(
      {
        id: `incremental_${slug}_16`,
        group: "incremental",
        label: caseLabel,
        metricKeys: ["ms"],
        run() {
          const core = Core.create(data);
          const { ms, value: results } = timed(() => {
            const out = [];
            for (let n = 1; n <= 16; n++) {
              out.push(core.solveMany({}, ids.slice(0, n), "rp", { startRank: 1 }));
            }
            return out;
          });
          results.forEach((result, index) =>
            assertSolve(result, `${caseLabel} (${index + 1} targets)`)
          );
          const last = results[results.length - 1];
          return {
            metrics: { ms },
            details: {
              targets: 16,
              rp: last.total.rp,
              sl: last.total.sl,
              planCount: last.plan.length,
            },
          };
        },
      },
      (entry) => `${entry.label}: ${entry.metrics.ms.median.toFixed(1)} ms`
    );
  }

  // 3. Repeated render (same status/targets) - first solve vs cached repeat.
  for (const [slug, label, data] of [
    ["usa_aviation", "USA Aviation", usaData],
    ["ussr_army", "USSR Army", ussrData],
  ]) {
    const ids = treeTargets(data, 16);
    const caseLabel = `${label} 16 targets repeated render`;
    addCase(
      {
        id: `repeat_${slug}_16`,
        group: "repeat",
        label: caseLabel,
        metricKeys: ["first", "repeat"],
        run() {
          const core = Core.create(data);
          const firstTimed = timed(() =>
            core.solveMany({}, ids, "rp", { startRank: 1 })
          );
          const first = assertSolve(firstTimed.value, `${caseLabel} first`);
          const repeatTimed = timed(() =>
            core.solveMany({}, ids, "rp", { startRank: 1 })
          );
          const repeat = assertSolve(repeatTimed.value, `${caseLabel} repeat`);
          if (
            repeat.total.rp !== first.total.rp ||
            repeat.total.sl !== first.total.sl ||
            repeat.plan.length !== first.plan.length
          ) {
            throw new Error(`${caseLabel}: cached repeat result differs from first result`);
          }
          return {
            metrics: { first: firstTimed.ms, repeat: repeatTimed.ms },
            details: {
              targets: ids.length,
              rp: first.total.rp,
              sl: first.total.sl,
              planCount: first.plan.length,
            },
          };
        },
      },
      (entry) =>
        `${entry.label}: first ${entry.metrics.first.median.toFixed(1)} ms · repeat ${entry.metrics.repeat.median.toFixed(2)} ms`
    );
  }

  // 4. Owned extras: main solve + baseline solve (separate statuses).
  for (const [slug, label, data, n] of [
    ["usa_aviation_1", "USA Aviation 1 target", usaData, 1],
    ["usa_aviation_16", "USA Aviation 16 targets", usaData, 16],
    ["ussr_army_16", "USSR Army 16 targets", ussrData, 16],
  ]) {
    const ids = treeTargets(data, n);
    addCase(
      {
        id: `owned_extras_${slug}`,
        group: "owned_extras",
        label,
        metricKeys: ["main", "baseline"],
        run() {
          const core = Core.create(data);
          const status = ownedExtrasStatus(data, 1);
          const baseStatus = stripExtras(core, status);
          const mainTimed = timed(() =>
            core.solveMany(status, ids, "rp", { startRank: 1 })
          );
          const main = assertSolve(mainTimed.value, `${label} main`);
          const baseTimed = timed(() =>
            core.solveMany(baseStatus, ids, "rp", { startRank: 1 })
          );
          const base = assertSolve(baseTimed.value, `${label} baseline`);
          return {
            metrics: { main: mainTimed.ms, baseline: baseTimed.ms },
            details: {
              targets: n,
              ownedExtras: Object.keys(status).length,
              savedRp: Math.max(0, base.total.rp - main.total.rp),
              mainRp: main.total.rp,
              baselineRp: base.total.rp,
            },
          };
        },
      },
      (entry) =>
        `${entry.label}: main ${entry.metrics.main.median.toFixed(1)} ms + baseline ${entry.metrics.baseline.median.toFixed(1)} ms = ${(entry.metrics.main.median + entry.metrics.baseline.median).toFixed(1)} ms (saved ${entry.details.savedRp} RP)`
    );
  }

  // 5. Auxiliary measurements: search index/queries and spending.
  addCase(
    {
      id: "search_index_build",
      group: "auxiliary",
      label: "buildSearchIndex",
      metricKeys: ["ms"],
      run() {
        const { ms, value } = timed(() => Core.buildSearchIndex(trees));
        const index = assertIndex(value, "buildSearchIndex");
        return { metrics: { ms }, details: { entries: index.length } };
      },
    },
    (entry) =>
      `${entry.label}: ${entry.metrics.ms.median.toFixed(1)} ms (${entry.details.entries} entries)`
  );

  const sharedSearchIndex = assertIndex(
    Core.buildSearchIndex(trees),
    "shared search index"
  );
  for (const [slug, query] of [
    ["f", "f"],
    ["fl", "fl"],
    ["fletcher", "Fletcher"],
    ["f16a", "f-16a"],
  ]) {
    const label = `searchVehicles('${query}')`;
    addCase(
      {
        id: `search_${slug}`,
        group: "auxiliary",
        label,
        metricKeys: ["ms"],
        run() {
          const { ms, value } = timed(() =>
            Core.searchVehicles(sharedSearchIndex, query, { limit: 24 })
          );
          const result = assertSearch(value, label, 24);
          return {
            metrics: { ms },
            details: {
              query,
              matches: result.total,
              shown: result.items.length,
            },
          };
        },
      },
      (entry) =>
        `${entry.label}: ${entry.metrics.ms.median.toFixed(2)} ms (${entry.details.matches} matches)`
    );
  }

  const allTreeCount = Object.values(trees).reduce(
    (sum, types) => sum + Object.keys(types).length,
    0
  );
  addCase(
    {
      id: "compute_spent_all",
      group: "auxiliary",
      label: `computeSpent all ${allTreeCount} trees`,
      metricKeys: ["ms"],
      run() {
        const { ms, value } = timed(() => Core.computeSpent(trees, [], []));
        const result = assertSpent(value, `computeSpent all ${allTreeCount} trees`, allTreeCount);
        return {
          metrics: { ms },
          details: { trees: allTreeCount, rp: result.total.rp, sl: result.total.sl },
        };
      },
    },
    (entry) => `${entry.label}: ${entry.metrics.ms.median.toFixed(2)} ms`
  );
  addCase(
    {
      id: "compute_spent_one",
      group: "auxiliary",
      label: "computeSpent 1 tree",
      metricKeys: ["ms"],
      run() {
        const { ms, value } = timed(() => Core.computeSpent([usaData], [], []));
        const result = assertSpent(value, "computeSpent 1 tree", 1);
        return {
          metrics: { ms },
          details: { trees: 1, rp: result.total.rp, sl: result.total.sl },
        };
      },
    },
    (entry) => `${entry.label}: ${entry.metrics.ms.median.toFixed(3)} ms`
  );

  return { cases, formatters, usaData, ussrData, allTreeCount };
}

function validateSample(caseDef, sample, context) {
  if (!sample || typeof sample !== "object" || !sample.metrics || typeof sample.metrics !== "object") {
    throw new Error(`${caseDef.id} (${context}): sample returned no metrics`);
  }
  for (const key of caseDef.metricKeys) {
    const value = sample.metrics[key];
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`${caseDef.id} (${context}): invalid ${key} measurement ${value}`);
    }
  }
  if (sample.details !== undefined) {
    try {
      JSON.stringify(sample.details);
    } catch (error) {
      throw new Error(`${caseDef.id} (${context}): details are not JSON serializable`);
    }
  }
}

function runCases({ cases }, { samples }) {
  // One unmeasured warm-up round for every case (validated as well).
  for (const caseDef of cases) {
    validateSample(caseDef, caseDef.run(), "warm-up");
  }
  const recorded = new Map(
    cases.map((caseDef) => [
      caseDef.id,
      {
        metrics: Object.fromEntries(caseDef.metricKeys.map((key) => [key, []])),
        details: null,
      },
    ])
  );
  for (let round = 0; round < samples; round++) {
    // Interleave all cases in each round and alternate the order so slow
    // cases and thermal drift cannot systematically favour one position.
    const order = round % 2 === 0 ? cases.slice() : cases.slice().reverse();
    for (const caseDef of order) {
      const sample = caseDef.run();
      validateSample(caseDef, sample, `sample ${round + 1}`);
      const slot = recorded.get(caseDef.id);
      for (const key of caseDef.metricKeys) slot.metrics[key].push(sample.metrics[key]);
      if (sample.details !== undefined) slot.details = sample.details;
    }
  }
  return cases.map((caseDef) => {
    const slot = recorded.get(caseDef.id);
    const metrics = {};
    for (const key of caseDef.metricKeys) {
      metrics[key] = summarize(slot.metrics[key]);
    }
    return {
      id: caseDef.id,
      group: caseDef.group,
      label: caseDef.label,
      metrics,
      details: slot.details || {},
    };
  });
}

function collectRuntime(opts) {
  const cpus = os.cpus();
  const first = cpus.length ? cpus[0] : { model: "unknown", speed: 0 };
  return {
    node: process.version,
    v8: process.versions.v8,
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    cpuModel: first.model || "unknown",
    cpuCount: cpus.length,
    cpuSpeedMHz: Number.isFinite(first.speed) ? first.speed : null,
    totalMemoryBytes: os.totalmem(),
    freeMemoryBytes: os.freemem(),
    loadAverage: os.loadavg().map((value) => roundTo(value, 2)),
    ci: Boolean(process.env.CI),
    samples: opts.samples,
    warmupRounds: 1,
  };
}

function compareBaseline(results, opts) {
  let stored;
  try {
    stored = JSON.parse(fs.readFileSync(opts.baseline, "utf8"));
  } catch (error) {
    throw new Error(`cannot read baseline ${opts.baseline}: ${error.message}`);
  }
  if (!stored || !Array.isArray(stored.cases)) {
    throw new Error(`baseline ${opts.baseline} is not a bench_perf --json report (missing cases)`);
  }
  const baselineMap = new Map();
  const baselineLabels = new Map();
  for (const entry of stored.cases) {
    if (!entry || typeof entry.id !== "string" || !entry.metrics) continue;
    for (const [key, metric] of Object.entries(entry.metrics)) {
      if (metric && Number.isFinite(metric.median)) {
        baselineMap.set(`${entry.id}.${key}`, metric.median);
        baselineLabels.set(`${entry.id}.${key}`, `${entry.label || entry.id} [${key}]`);
      }
    }
  }
  const comparisons = [];
  const regressions = [];
  const currentIds = new Set();
  const tolerancePercent = opts.tolerance;
  const minDeltaMs = opts.minDeltaMs;
  for (const entry of results) {
    for (const [key, metric] of Object.entries(entry.metrics)) {
      const id = `${entry.id}.${key}`;
      currentIds.add(id);
      const currentMs = metric.median;
      if (!baselineMap.has(id)) {
        comparisons.push({
          id,
          case: entry.id,
          metric: key,
          label: entry.label,
          baselineMs: null,
          currentMs: roundTo(currentMs, 4),
          deltaMs: null,
          changePercent: null,
          allowedDeltaMs: null,
          status: "missing-in-baseline",
        });
        continue;
      }
      const baselineMs = baselineMap.get(id);
      const deltaMs = currentMs - baselineMs;
      const allowedDeltaMs = Math.max(minDeltaMs, baselineMs * (tolerancePercent / 100));
      const regression = deltaMs > allowedDeltaMs;
      const item = {
        id,
        case: entry.id,
        metric: key,
        label: entry.label,
        baselineMs: roundTo(baselineMs, 4),
        currentMs: roundTo(currentMs, 4),
        deltaMs: roundTo(deltaMs, 4),
        changePercent:
          baselineMs > 0 ? roundTo((deltaMs / baselineMs) * 100, 2) : null,
        allowedDeltaMs: roundTo(allowedDeltaMs, 4),
        status: regression ? "regression" : "ok",
      };
      comparisons.push(item);
      if (regression) regressions.push(item);
    }
  }
  for (const [id, baselineMs] of baselineMap) {
    if (currentIds.has(id)) continue;
    comparisons.push({
      id,
      case: id.slice(0, id.lastIndexOf(".")),
      metric: id.slice(id.lastIndexOf(".") + 1),
      label: baselineLabels.get(id) || id,
      baselineMs: roundTo(baselineMs, 4),
      currentMs: null,
      deltaMs: null,
      changePercent: null,
      allowedDeltaMs: null,
      status: "missing-in-current",
    });
  }
  return {
    file: path.resolve(opts.baseline),
    sourceDataDate: stored.data && stored.data.dataDate ? stored.data.dataDate : null,
    tolerancePercent,
    minDeltaMs,
    checked: comparisons.filter(
      (item) => item.status === "ok" || item.status === "regression"
    ).length,
    regressions,
    comparisons,
  };
}

function renderHuman(report, formatters) {
  const byId = new Map(report.cases.map((entry) => [entry.id, entry]));
  const lines = [];
  const runtime = report.runtime;
  lines.push(
    `# Node ${runtime.node} · ${runtime.cpuModel} (${runtime.cpuCount} CPUs) · ` +
      `${report.samples} interleaved samples + ${report.warmupRounds} warm-up round(s)`
  );
  const section = (title, ids) => {
    lines.push("", title);
    for (const id of ids) {
      const entry = byId.get(id);
      if (!entry) continue;
      const formatter = formatters.get(id);
      lines.push(formatter ? formatter(entry) : `${entry.label}: ${entry.metrics.ms.median.toFixed(1)} ms`);
    }
  };
  section("== First solve (fresh core, empty status) — cold ==", [
    "cold_usa_aviation_1",
    "cold_usa_aviation_4",
    "cold_usa_aviation_8",
    "cold_usa_aviation_16",
    "cold_ussr_army_16",
  ]);
  section("== Interaction: add targets 1→16 one by one (same core) ==", [
    "incremental_usa_aviation_16",
    "incremental_ussr_army_16",
  ]);
  section("== Repeated render (same status/targets) — warm ==", [
    "repeat_usa_aviation_16",
    "repeat_ussr_army_16",
  ]);
  section("== Owned extras: main solve + baseline solve ==", [
    "owned_extras_usa_aviation_1",
    "owned_extras_usa_aviation_16",
    "owned_extras_ussr_army_16",
  ]);
  section("== Auxiliary measurements ==", [
    "search_index_build",
    "search_f",
    "search_fl",
    "search_fletcher",
    "search_f16a",
    "compute_spent_all",
    "compute_spent_one",
  ]);
  if (report.baseline) {
    const baseline = report.baseline;
    lines.push(
      "",
      `== Baseline comparison (${baseline.file} · tolerance ${baseline.tolerancePercent}% · min delta ${baseline.minDeltaMs} ms) ==`
    );
    for (const item of baseline.comparisons) {
      const label = `${item.label} [${item.metric}]`;
      if (item.status === "ok" || item.status === "regression") {
        const change =
          item.changePercent == null ? "" : `, ${item.changePercent >= 0 ? "+" : ""}${item.changePercent.toFixed(1)}%`;
        lines.push(
          `${item.status === "regression" ? "FAIL" : "PASS"}  ${label}: ` +
            `${item.currentMs} ms vs ${item.baselineMs} ms${change} ` +
            `(delta ${item.deltaMs} ms, allowed ${item.allowedDeltaMs} ms)`
        );
      } else if (item.status === "missing-in-baseline") {
        lines.push(`NEW   ${label}: ${item.currentMs} ms (not in baseline)`);
      } else {
        lines.push(`MISS  ${label}: baseline ${item.baselineMs} ms not measured now`);
      }
    }
    lines.push(
      `Baseline: ${baseline.checked} metrics checked, ${baseline.regressions.length} regression(s)`
    );
  }
  return lines.join("\n");
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`bench_perf: ${error.message}`);
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  if (opts.help) {
    console.log(usage());
    return;
  }
  const started = nowMs();
  let report = null;
  let formatters = null;
  try {
    const { trees, meta, Core } = loadData();
    const runtime = collectRuntime(opts);
    const built = buildCases({ trees, Core });
    formatters = built.formatters;
    const cases = runCases(built, opts);
    const baseline = opts.baseline ? compareBaseline(cases, opts) : null;
    report = {
      schema: 1,
      tool: "tools/bench_perf.js",
      generatedAt: new Date().toISOString(),
      durationMs: roundTo(nowMs() - started, 2),
      samples: opts.samples,
      warmupRounds: 1,
      runtime,
      data: meta
        ? {
            formatVersion: meta.formatVersion,
            dataDate: meta.dataDate,
            sourceCommit: meta.sourceCommit,
            trees: meta.trees,
            nations: meta.nations,
            researchable: meta.researchable,
            extras: meta.extras,
          }
        : null,
      cases,
      baseline,
      ok: !(baseline && baseline.regressions.length > 0),
      failures: [],
    };
  } catch (error) {
    if (opts.json) {
      const failure = {
        schema: 1,
        tool: "tools/bench_perf.js",
        generatedAt: new Date().toISOString(),
        durationMs: roundTo(nowMs() - started, 2),
        samples: opts.samples,
        warmupRounds: 1,
        runtime: collectRuntime(opts),
        cases: [],
        baseline: null,
        ok: false,
        error: error.message,
        failures: [{ case: null, error: error.message }],
      };
      console.log(JSON.stringify(failure, null, 2));
    } else {
      console.error(`bench_perf: ${error.message}`);
      if (error.stack) console.error(error.stack);
    }
    process.exitCode = 1;
    return;
  }
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(renderHuman(report, formatters));
  }
  if (!report.ok) process.exitCode = 1;
}

main();
