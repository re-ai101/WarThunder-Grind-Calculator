#!/usr/bin/env node
"use strict";

/* Node test for tree-core.js: exact validation scenarios and state rules.
 * Run: node tools/test-tree.js
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");

/* ---------- CLI options (--filter/--only, --help) ---------- */
function parseCliArgs(args) {
  const result = { filter: null, help: false, error: null };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") {
      result.help = true;
      continue;
    }
    if (arg === "--filter" || arg === "--only") {
      const value = args[index + 1];
      if (value == null || !value.trim() || value.startsWith("-")) {
        result.error = `${arg} erwartet einen Suchbegriff`;
        break;
      }
      if (result.filter != null) {
        result.error = "Nur ein Filter pro Lauf";
        break;
      }
      result.filter = value.trim();
      index += 1;
      continue;
    }
    if (arg.startsWith("--filter=") || arg.startsWith("--only=")) {
      const flag = arg.slice(0, arg.indexOf("="));
      const value = arg.slice(arg.indexOf("=") + 1).trim();
      if (!value) {
        result.error = `${flag} erwartet einen Suchbegriff`;
        break;
      }
      if (result.filter != null) {
        result.error = "Nur ein Filter pro Lauf";
        break;
      }
      result.filter = value;
      continue;
    }
    result.error = `Unbekannte Option: ${arg}`;
    break;
  }
  return result;
}

function printCliHelp() {
  console.log(`Usage: node tools/test-tree.js [--filter <text>] [--only <text>] [--help]

Runs the tree-core, data, search, i18n, PWA and UI checks.
Without options every check runs in the original order.

Options:
  --filter <text>  Run only checks whose name or suite matches <text>
                   (case-insensitive substring), e.g. --filter start or
                   --filter pwa. --only is an alias.
  --help, -h       Show this help and exit.

Suites: snapshot, live, trees, spent, plan, multi, extras, gates, start,
        stress, helpers, hash, search, i18n, pwa, ui.

Environment:
  WT_STRICT_PERF=1  Strict timing budgets (cold < 1500 ms, warm < 50 ms in
                    test-tree; cold/UI step < 1000 ms in browser_smoke).
  WT_PERF_COLD_MS   Override the cold-solve ceiling in milliseconds.
  WT_PERF_WARM_MS   Override the warm-solve ceiling in milliseconds.
  WT_PERF_MAX_STEP_MS  Override the browser smoke UI-step ceiling in ms.`);
}

const CLI_ARGS = parseCliArgs(process.argv.slice(2));
if (CLI_ARGS.help) {
  printCliHelp();
  process.exit(0);
}
if (CLI_ARGS.error) {
  console.error(`test-tree: ${CLI_ARGS.error}\n`);
  printCliHelp();
  process.exit(2);
}
const FILTER_TEXT = CLI_ARGS.filter;
const FILTER_NORM = FILTER_TEXT ? FILTER_TEXT.toLowerCase() : null;
const SUITE_LABELS = {
  snapshot: "snapshot daten normalisierung szenario data normalization scenario",
  live: "live daten invarianten live data invariants",
  trees: "alle 44 bäume baum all trees",
  spent: "ausgaben ausgaben-checks spending overview computeSpent",
  plan: "plan-karten plan cards planCardInfo",
  multi: "multi-ziel multi-target solveMany share",
  extras: "extras premium event staffel squadron",
  gates: "rank-gate extras-rank rank gates extras",
  start: "startrang start rank",
  stress: "solver-kern solver-stresstest solver core invariants",
  helpers: "ui-helfer dom-freie ui helpers dom-free",
  hash: "result-hash result hash 396 solver cases",
  search: "globale-suche global vehicle search",
  i18n: "i18n english only übersetzung",
  pwa: "pwa manifest service worker",
  ui: "ui css design eigenes",
};

function checkSelected(suite, name) {
  if (!FILTER_NORM) return true;
  const haystack = `${suite} ${SUITE_LABELS[suite] || ""} ${name}`.toLowerCase();
  return haystack.includes(FILTER_NORM);
}

function envFlag(name) {
  return /^(1|true|yes)$/i.test(process.env[name] || "");
}

function envMs(name, fallback) {
  const raw = process.env[name];
  if (raw == null || raw === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const STRICT_PERF = envFlag("WT_STRICT_PERF");
const PERF_COLD_BUDGET_MS = envMs("WT_PERF_COLD_MS", STRICT_PERF ? 1500 : 10000);
const PERF_WARM_BUDGET_MS = envMs("WT_PERF_WARM_MS", STRICT_PERF ? 50 : 1000);

function loadWindow(file) {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(file, "utf8"), context);
  return context.window;
}

function loadData(file) {
  const win = loadWindow(file);
  /* Frozen snapshot = single tree (WT_GRIND); live file = WT_TREES. */
  return win.WT_GRIND || ((win.WT_TREES || {}).sweden || {}).aviation;
}

// Exact regression values are frozen in this snapshot.  The live
// grind-data.js is checked separately with invariants below, so a datamine
// update (new vehicles/costs) does not silently rewrite the expected numbers.
const DATA = loadData(path.join(ROOT, "tools", "fixtures", "grind-data-snapshot.js"));
const core = require(path.join(ROOT, "tree-core.js")).create(DATA);
const LIVE_WINDOW = loadWindow(path.join(ROOT, "grind-data.js"));
const TREES = LIVE_WINDOW.WT_TREES;
const LIVE = TREES.sweden.aviation;

let checks = 0;
let failures = 0;

function num(n) {
  return Number(n).toLocaleString("de-DE");
}

function ok(name, condition, detail) {
  if (!checkSelected("snapshot", name)) return;
  checks += 1;
  if (condition) {
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function eq(name, actual, expected) {
  ok(name, actual === expected, `${actual} === ${expected}`);
}

function eqNum(name, actual, expected) {
  ok(name, actual === expected, `${num(actual)} === ${num(expected)}`);
}

function deepEq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  ok(name, a === b, `${a} === ${b}`);
}

function statusFor(ids, level) {
  const status = {};
  for (const id of ids) status[id] = level;
  return core.normalizeStatus(status);
}

function planIds(result) {
  return result.plan.map((entry) => entry.id);
}

function planSum(result, key) {
  return result.plan.reduce((sum, entry) => sum + entry[key], 0);
}

function assertClosed(name, status) {
  let bad = null;
  for (const node of core.nodes) {
    const lvl = status[node.id] || 0;
    if (lvl === 0) continue;
    for (const parentId of node.prereq) {
      const parentLvl = status[parentId] || 0;
      if (parentLvl < lvl) {
        bad = `${node.name} (${lvl}) requires ${parentId} (${parentLvl})`;
        break;
      }
    }
    if (bad) break;
  }
  ok(name, !bad, bad || "alle Vorgänger mindestens im selben Status");
}

function assertPlanPrefixClosed(name, result, initialStatus) {
  const planSet = new Set(planIds(result));
  let bad = null;
  for (const entry of result.plan) {
    for (const parentId of entry.node.prereq) {
      const lvl = initialStatus[parentId] || 0;
      if (lvl !== 2 && !planSet.has(parentId)) {
        bad = `${entry.node.name} requires ${parentId} (status ${lvl}, not in plan)`;
        break;
      }
    }
    if (bad) break;
  }
  ok(name, !bad, bad || "jeder Plan-Knoten hat gekaufte oder mitgeplante Vorgänger");
}

console.log("Forschungsbaum-Tests · Schweden Luftwaffe");
console.log(`Daten: ${DATA.dataDate} · ${DATA.segments.length} Segmente · ${core.nodes.length} Knoten\n`);

/* ---------- data sanity ---------- */
console.log("Daten & Normalisierung");
eq("55 researchable Knoten", core.nodes.length, 55);
eq("55 eindeutige IDs", new Set(core.nodes.map((n) => n.id)).size, 55);
eq("fullTree.count = 55", DATA.fullTree.count, 55);
eq("8 Segmente", core.segments.length, 8);
deepEq("Rank-Gates 6/6/6/3/5/4/5/3", core.rankRequirements, [6, 6, 6, 3, 5, 4, 5, 3]);
eq("10 optionale Folder-Kinder", core.nodes.filter((n) => n._kind === "optional").length, 10);
ok(
  "alle optionalen Eltern existieren",
  core.nodes
    .filter((n) => n._kind === "optional")
    .every((n) => n._parentIndex != null && n._parentIndex >= 0 && n._parentIndex < core.segments[n._seg].main.length),
  "parent-Indizes gültig"
);
ok(
  "alle Ränge I–IX belegt",
  Array.from({ length: 9 }, (_, i) => i + 1).every((r) => core.nodes.some((n) => n.rank === r)),
  "Rang 1..9"
);

{
  const result = core.applyStatus({}, "ffvs_j22_b", 1);
  deepEq(
    "J22-B erforscht markiert J20/J22-A/J22-B",
    Object.keys(result.status).sort(),
    ["ffvs_j22_a", "ffvs_j22_b", "re_2000_j20"].sort()
  );
  eq("J22-B: 2 Vorgänger automatisch", result.raised.length, 2);
  assertClosed("Normalisierung: Forschung ist präfix-geschlossen", result.status);
}

{
  const result = core.applyStatus({}, "saab_jas39e", 2);
  eq("JAS39E gekauft markiert 13 Knoten", Object.keys(result.status).length, 13);
  eq("JAS39E: 12 Vorgänger automatisch", result.raised.length, 12);
  eq("JAS39E: alle 13 gekauft", core.stats(result.status).owned, 13);
  assertClosed("Normalisierung: Kauf ist präfix-geschlossen", result.status);
}

{
  const result = core.applyStatus({}, "saab_j35j", 2);
  eq("J35J (optional, Parent J35D) kauft 10 Knoten", Object.keys(result.status).length, 10);
  ok("J35J-Kauf enthält J35D", !!result.status.saab_j35d, "Parent enthalten");
  ok("J35J-Kauf enthält nicht JAS39E", !result.status.saab_jas39e, "kein Knoten hinter dem Parent");
}

{
  const result = core.applyStatus({}, "j6b", 2);
  deepEq("J6B kauft nur J8A + J6B (Parent = Index 0)", Object.keys(result.status).sort(), ["gladiator_j8a", "j6b"].sort());
}

{
  const bought = core.applyStatus({}, "saab_jas39e", 2).status;
  const result = core.applyStatus(bought, "ffvs_j22_a", 0);
  deepEq("J22-A offen entfernt J22-A..JAS39E", Object.keys(result.status), ["re_2000_j20"]);
  eq("J22-A offen entfernt 12 abhängige Knoten", result.removed.length, 12);
  ok("J22-A offen lässt J20 gekauft", result.status.re_2000_j20 === 2, "Vorgänger bleibt erhalten");
  assertClosed("Normalisierung nach Abwählen", result.status);
}

/* ---------- (a) empty tree ---------- */
console.log("\nSzenario (a) — nichts besessen, Ziel JAS39E, Min. RP");
const a = core.solve({}, "saab_jas39e", "rp");
eq("(a) Ziel ist JAS39E", a.target.id, "saab_jas39e");
eqNum("(a) Rest-RP", a.total.rp, 3641000);
eqNum("(a) Rest-SL", a.total.sl, 10836200);
eq("(a) Fahrzeuge im Plan", a.plan.length, 39);
eq("(a) Gates erfüllt", a.gatesMet, 8);
eq("(a) Gates benötigt", a.gatesRequired, 8);
deepEq(
  "(a) Plan pro Rang (inkl. Ziel Rang IX)",
  a.byRank.map((r) => r.count),
  [6, 6, 6, 3, 5, 4, 5, 3, 1]
);
eq("(a) genau ein Ziel im Plan", a.plan.filter((p) => p.isTarget).length, 1);
eq("(a) keine doppelten Plan-Knoten", new Set(planIds(a)).size, a.plan.length);
eqNum("(a) Plan-RP = Summe der Knoten", planSum(a, "rp"), a.total.rp);
eqNum("(a) Plan-SL = Summe der Knoten", planSum(a, "sl"), a.total.sl);
eq("(a) Zielpfad vollständig im Plan", [...a.targetPath].filter((id) => !planIds(a).includes(id)).length, 0);
assertPlanPrefixClosed("(a) Plan-Vorgänger geschlossen", a, {});
ok(
  "(a) alle Plan-Kosten konsistent",
  a.plan.every((p) => p.sl === p.node.sl && p.rp === (p.was === 1 ? 0 : p.node.rp)),
  "offen = RP+SL, erforscht = 0 RP + SL"
);

/* ---------- (b) rank I–II bought ---------- */
console.log("\nSzenario (b) — Rank I–II (12 Knoten) gekauft, Ziel JAS39E");
const bought12 = a.plan.filter((p) => p.rank <= 2).map((p) => p.id);
eq("(b) 12 gekaufte Rank-I–II-Knoten", bought12.length, 12);
console.log(`  gekauft: ${bought12.map((id) => core.byId.get(id).name).join(", ")}`);
const bStatus = statusFor(bought12, 2);
assertClosed("(b) Ausgangszustand präfix-geschlossen", bStatus);
const b = core.solve(bStatus, "saab_jas39e", "rp");
eqNum("(b) Rest-RP", b.total.rp, 3577000);
eqNum("(b) Rest-SL", b.total.sl, 10754000);
eq("(b) Fahrzeuge im Plan", b.plan.length, 27);
eq("(b) Gates erfüllt", b.gatesMet, 8);
eq("(b) Gates benötigt", b.gatesRequired, 8);
deepEq("(b) fest gekauft pro Rang", b.fixed.slice(0, 2), [6, 6]);
deepEq(
  "(b) Plan pro Rang",
  b.byRank.map((r) => r.count),
  [0, 0, 6, 3, 5, 4, 5, 3, 1]
);
ok("(b) kein Rank-I–II-Knoten mehr im Plan", b.plan.every((p) => p.rank >= 3), "alle 12 bereits gekauft");
eqNum("(b) Plan-RP = Summe", planSum(b, "rp"), b.total.rp);
eqNum("(b) Plan-SL = Summe", planSum(b, "sl"), b.total.sl);
assertPlanPrefixClosed("(b) Plan-Vorgänger geschlossen", b, bStatus);

/* ---------- (c) target already bought ---------- */
console.log("\nSzenario (c) — Ziel bereits gekauft");
const cStatus = core.applyStatus({}, "saab_jas39e", 2).status;
const c = core.solve(cStatus, "saab_jas39e", "rp");
eq("(c) alreadyOwned", c.alreadyOwned, true);
eqNum("(c) Rest-RP", c.total.rp, 0);
eqNum("(c) Rest-SL", c.total.sl, 0);
eq("(c) Plan-Länge", c.plan.length, 0);
eq("(c) Gates erfüllt (nur Zielpfad gekauft)", c.gatesMet, 0);
eq("(c) Gates benötigt", c.gatesRequired, 8);

/* ---------- (d) researched, not bought ---------- */
console.log("\nSzenario (d) — ein Knoten erforscht, nicht gekauft (Fokker D.XXI-3)");
const dStatus = core.applyStatus({}, "fokker_d21_serie3_finland", 1).status;
const d = core.solve(dStatus, "saab_jas39e", "rp");
eq("(d) Fokker ist erforscht", dStatus.fokker_d21_serie3_finland, 1);
eq("(d) Fokker zählt nicht als gekauft", core.stats(dStatus).bought[0], 0);
eq("(d) Fokker zählt als erforscht", core.stats(dStatus).researched[0], 1);
eqNum("(d) Rest-RP (Fokker-RP entfällt)", d.total.rp, 3637000);
eqNum("(d) Rest-SL (Kauf-SL bleibt)", d.total.sl, 10836200);
eq("(d) Fahrzeuge im Plan", d.plan.length, 39);
eq("(d) Gates erfüllt", d.gatesMet, 8);
eq("(d) Gate I aktuell gekauft", d.gates[0].current, 0);
eq("(d) Gate I Plan-Zuwachs", d.gates[0].added, 6);
eq("(d) Gate I nach Plan", d.gates[0].after, 6);
const fokker = d.plan.find((p) => p.id === "fokker_d21_serie3_finland");
ok("(d) Fokker ist im Plan", !!fokker, "wird nach dem Kauf für Gate I gezählt");
eq("(d) Fokker Plan-Status war erforscht", fokker.was, 1);
eqNum("(d) Fokker Plan-RP", fokker.rp, 0);
eqNum("(d) Fokker Plan-SL", fokker.sl, 2100);
eqNum("(d) RP-Differenz zu (a) = Fokker-RP", a.total.rp - d.total.rp, 4000);
eqNum("(d) SL-Differenz zu (a)", a.total.sl - d.total.sl, 0);

console.log("\nZusatz — Ziel selbst erforscht (JAS39E)");
const d2Status = core.applyStatus({}, "saab_jas39e", 1).status;
const d2 = core.solve(d2Status, "saab_jas39e", "rp");
eq("(d2) Ziel ist erforscht", d2Status.saab_jas39e, 1);
eq("(d2) kein Knoten gekauft", core.stats(d2Status).owned, 0);
eqNum("(d2) Rest-RP", d2.total.rp, 1552900);
eqNum("(d2) Rest-SL", d2.total.sl, 10836200);
eq("(d2) Fahrzeuge im Plan", d2.plan.length, 39);
const targetEntry = d2.plan.find((p) => p.isTarget);
ok("(d2) Ziel ist im Plan", !!targetEntry, "Kauf bleibt offen");
eq("(d2) Ziel Plan-Status war erforscht", targetEntry.was, 1);
eqNum("(d2) Ziel Plan-RP", targetEntry.rp, 0);
eqNum("(d2) Ziel Plan-SL", targetEntry.sl, 1080000);
eq("(d2) Gates erfüllt", d2.gatesMet, 8);
eq("(d2) Gate I aktuell", d2.gates[0].current, 0);

/* ---------- optional targets ---------- */
console.log("\nZusatz — optionale Ziele");
const optTarget = core.solve({}, "saab_jas39c", "rp");
eq("optionales Ziel JAS39C im Plan", optTarget.plan.filter((p) => p.isTarget).length, 1);
eq("JAS39C Ziel-Rang-Gates benötigt", optTarget.gatesRequired, 7);
eqNum("JAS39C Plan-RP", optTarget.plan.find((p) => p.isTarget).rp, 175000);
eqNum("JAS39C Plan-SL", optTarget.plan.find((p) => p.isTarget).sl, 940000);
ok(
  "JAS39C Parent JAS39A im Plan",
  optTarget.plan.some((p) => p.id === "saab_jas39a"),
  "optionaler Parent enthalten"
);
assertPlanPrefixClosed("JAS39C Plan-Vorgänger geschlossen", optTarget, {});

const j6bTarget = core.solve({}, "j6b", "rp");
eq("Ziel J6B: Plan-Länge 2", j6bTarget.plan.length, 2);
eqNum("Ziel J6B: RP", j6bTarget.total.rp, 0);
eqNum("Ziel J6B: SL", j6bTarget.total.sl, 0);
eq("Ziel J6B: Gates benötigt", j6bTarget.gatesRequired, 0);
deepEq("Ziel J6B: Plan-IDs", planIds(j6bTarget).sort(), ["gladiator_j8a", "j6b"].sort());

/* ---------- objective SL ---------- */
console.log("\nZusatz — Min. SL ist Pareto-zulässig");
const aSl = core.solve({}, "saab_jas39e", "sl");
ok("Min. SL kostet nicht mehr SL als Min. RP", aSl.total.sl <= a.total.sl, `${num(aSl.total.sl)} <= ${num(a.total.sl)}`);
ok("Min. SL braucht nicht weniger RP als Min. RP", aSl.total.rp >= a.total.rp, `${num(aSl.total.rp)} >= ${num(a.total.rp)}`);
eq("Min. SL Gates erfüllt", aSl.gatesMet, 8);
assertPlanPrefixClosed("Min.-SL-Plan-Vorgänger geschlossen", aSl, {});

/* ---------- games estimate ---------- */
console.log("\nSpiele-Schätzung");
const estBoth = core.estimateGames(3641000, 10836200, 12000, 40000);
eq("Schätzung beide Werte: RP-Spiele", estBoth.rpGames, 304);
eq("Schätzung beide Werte: SL-Spiele", estBoth.slGames, 271);
eq("Schätzung beide Werte: Gesamt", estBoth.games, 304);
eq("Schätzung beide Werte: RP-limitierend", estBoth.limiting, "rp");
eq("Schätzung beide Werte: Averages erkannt", estBoth.hasAverages, true);
eq("Schätzung beide Werte: RP aufgerundet", estBoth.rpGames, Math.ceil(3641000 / 12000));

const estRp = core.estimateGames(3641000, 10836200, 12000, "");
eq("Schätzung nur RP: Gesamt", estRp.games, 304);
eq("Schätzung nur RP: SL bleibt null", estRp.slGames, null);
eq("Schätzung nur RP: limiting rp", estRp.limiting, "rp");

const estSl = core.estimateGames(3641000, 10836200, 0, 40000);
eq("Schätzung nur SL: Gesamt", estSl.games, 271);
eq("Schätzung nur SL: RP bleibt null", estSl.rpGames, null);
eq("Schätzung nur SL: limiting sl", estSl.limiting, "sl");

const estOwned = core.estimateGames(0, 0, 12000, 40000);
eq("Schätzung 0 Rest: RP-Spiele", estOwned.rpGames, 0);
eq("Schätzung 0 Rest: SL-Spiele", estOwned.slGames, 0);
eq("Schätzung 0 Rest: Gesamt 0", estOwned.games, 0);

const estRound = core.estimateGames(2500, 1000, 1000, 3000);
eq("Schätzung Aufrundung: 2,5 → 3 RP-Spiele", estRound.rpGames, 3);
eq("Schätzung Aufrundung: 0,33 → 1 SL-Spiel", estRound.slGames, 1);
eq("Schätzung Aufrundung: Gesamt 3", estRound.games, 3);

const estTie = core.estimateGames(10000, 20000, 1000, 2000);
eq("Schätzung Gleichstand: Gesamt 10", estTie.games, 10);
eq("Schätzung Gleichstand: limiting both", estTie.limiting, "both");

const estInvalid = core.estimateGames(3641000, 10836200, 0, -5);
eq("Schätzung ungültig: keine Averages", estInvalid.hasAverages, false);
eq("Schätzung ungültig: Gesamt null", estInvalid.games, null);
eq("Schätzung ungültig: limiting null", estInvalid.limiting, null);

const estNan = core.estimateGames(3641000, 10836200, NaN, Infinity);
eq("Schätzung NaN/Infinity: keine Averages", estNan.hasAverages, false);
eq("Schätzung NaN/Infinity: Gesamt null", estNan.games, null);

const estNegRest = core.estimateGames(-5000, -1000, 1000, 1000);
eq("Schätzung negative Restkosten: RP 0", estNegRest.rpGames, 0);
eq("Schätzung negative Restkosten: SL 0", estNegRest.slGames, 0);
eq("Schätzung negative Restkosten: Gesamt 0", estNegRest.games, 0);

const estOverflow = core.estimateGames(1e308, 0, 1e-308, 0);
eq("Schätzung Overflow: Gesamt null", estOverflow.games, null);
ok("Schätzung Overflow: kein Infinity", estOverflow.games === null, "null statt Infinity");

const estTargetOwned = core.estimateGames(c.total.rp, c.total.sl, 12000, 40000);
eq("Schätzung Ziel gekauft: 0 Spiele", estTargetOwned.games, 0);

/* ---------- live data invariants ---------- */
console.log("\nLive-Daten-Invarianten (grind-data.js)");
let liveChecks = 0;
let liveFailures = 0;

function liveOk(name, condition, detail) {
  if (!checkSelected("live", name)) return;
  liveChecks += 1;
  if (condition) {
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    liveFailures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const liveCore = require(path.join(ROOT, "tree-core.js")).create(LIVE);
const liveNodes = liveCore.nodes.filter((n) => !n._extra);
liveOk("Live: Ziel JAS39E vorhanden", liveCore.byId.has("saab_jas39e"));
liveOk("Live: mindestens 55 Knoten", liveNodes.length >= 55, `${liveNodes.length} Knoten`);
liveOk(
  "Live: keine doppelten IDs",
  new Set(liveNodes.map((n) => n.id)).size === liveNodes.length,
  `${liveNodes.length} eindeutige IDs`
);
liveOk(
  "Live: alle Knoten haben id/name/rank/br/rp/sl/train",
  liveNodes.every(
    (n) =>
      typeof n.id === "string" &&
      n.id &&
      typeof n.name === "string" &&
      n.name &&
      Number.isInteger(n.rank) &&
      n.rank >= 1 &&
      typeof n.br === "string" &&
      n.br &&
      Number.isInteger(n.rp) &&
      n.rp >= 0 &&
      Number.isInteger(n.sl) &&
      n.sl >= 0 &&
      Number.isInteger(n.train) &&
      n.train >= 0
  ),
  "Feldtypen und Wertebereiche"
);
liveOk(
  "Live: fullTree.count passt",
  LIVE.fullTree.count === liveNodes.length,
  `${LIVE.fullTree.count} === ${liveNodes.length}`
);
liveOk(
  "Live: Schweden-Baum 56 researchable Knoten unverändert",
  liveNodes.length === 56 && LIVE.fullTree.count === 56,
  `${liveNodes.length} Knoten`
);
liveOk(
  "Live: Extras sind kein Teil der Segmente",
  liveCore.extras.every((n) => !liveNodes.some((m) => m.id === n.id)) &&
    (LIVE.extras || []).length === liveCore.extras.length,
  `${liveCore.extras.length} Extras`
);
liveOk(
  "Live: fullTree.rp passt",
  LIVE.fullTree.rp === liveNodes.reduce((sum, n) => sum + n.rp, 0),
  `${LIVE.fullTree.rp}`
);
liveOk(
  "Live: fullTree.sl passt",
  LIVE.fullTree.sl === liveNodes.reduce((sum, n) => sum + n.sl, 0),
  `${LIVE.fullTree.sl}`
);
liveOk(
  "Live: Rank-Gates plausibel",
  liveCore.rankRequirements.every((required, i) => {
    const available = liveNodes.filter((n) => n.rank === i + 1).length;
    return Number.isInteger(required) && required >= 0 && required <= available;
  }),
  liveCore.rankRequirements.join("/")
);
liveOk(
  "Live: Ziel JAS39E lösbar",
  (() => {
    const result = liveCore.solve({}, "saab_jas39e", "rp");
    return !result.error && result.gatesMet === result.gatesRequired && result.plan.length > 0;
  })(),
  "Plan und Gates"
);
liveOk(
  "Live: maxRank deckt alle Knoten",
  liveNodes.every((n) => n.rank <= liveCore.maxRank),
  `maxRank ${liveCore.maxRank}`
);
liveOk(
  "Live: Segmente/Vorgänger konsistent",
  liveCore.segments.every((seg) => {
    if (!seg.main.length) return false;
    if (seg.main.some((n, i) => n.prereq.length !== (i > 0 ? 1 : 0))) return false;
    return seg.optional.every(
      (n) => n._parentIndex >= 0 && n._parentIndex < seg.main.length && n.prereq[0] === seg.main[n._parentIndex].id
    );
  }),
  "Hauptkette + optionale Eltern"
);

/* ---------- all 44 trees ---------- */
console.log("\nAlle 44 Bäume (WT_TREES)");
let allChecks = 0;
let allFailures = 0;

function allOk(name, condition, detail) {
  if (!checkSelected("trees", name)) return;
  allChecks += 1;
  if (condition) {
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    allFailures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function treeNodes(tree) {
  const out = [];
  for (const segment of tree.segments) {
    out.push(...segment.main, ...segment.optional);
  }
  return out;
}

function treeExtras(tree) {
  return Array.isArray(tree.extras) ? tree.extras : [];
}

function treeKey(nation, type) {
  return `${nation}:${type}`;
}

function planPrefixClosed(treeCore, result) {
  const selected = new Set(result.plan.map((entry) => entry.id));
  for (const entry of result.plan) {
    for (const parentId of entry.node.prereq) {
      const level = result.status[parentId] || 0;
      if (level !== 2 && !selected.has(parentId)) return `${entry.id} -> ${parentId}`;
    }
  }
  return null;
}

allOk("WT_TREES vorhanden", !!TREES && typeof TREES === "object");
allOk("10 Nationen", TREES && Object.keys(TREES).length === 10, TREES ? Object.keys(TREES).join(", ") : "–");
const EXPECTED_NATIONS = ["usa", "germany", "ussr", "britain", "japan", "china", "italy", "france", "sweden", "israel"];
const REQUIRED_TYPES = ["aviation", "army", "helicopters"];
const MARINE_TYPES = ["ships", "boats"];
const MARINE_NATIONS = new Set(["usa", "germany", "ussr", "britain", "japan", "italy", "france"]);
const allIds = new Set();
const counts = {};

function checkTree(key, tree) {
  const nodes = treeNodes(tree);
  counts[key] = nodes.length;
  allOk(`${key}: key/nationKey/typeKey`, tree.key === key && tree.nationKey === key.split(":")[0] && tree.typeKey === key.split(":")[1]);
  allOk(`${key}: Knoten > 0`, nodes.length > 0, `${nodes.length}`);
  allOk(
    `${key}: keine doppelten IDs`,
    new Set(nodes.map((n) => n.id)).size === nodes.length
  );
  for (const node of nodes) allIds.add(node.id);
  allOk(
    `${key}: Felder plausibel`,
    nodes.every(
      (n) =>
        typeof n.id === "string" &&
        n.id &&
        typeof n.name === "string" &&
        n.name &&
        n.name !== n.id &&
        Number.isInteger(n.rank) &&
        n.rank >= 1 &&
        typeof n.br === "string" &&
        /^(\d+\.\d|—)$/.test(n.br) &&
        Number.isInteger(n.rp) &&
        n.rp >= 0 &&
        Number.isInteger(n.sl) &&
        n.sl >= 0 &&
        Number.isInteger(n.train) &&
        n.train >= 0
    ),
    "id/name/rank/br/rp/sl/train"
  );
  const full = tree.fullTree;
  allOk(
    `${key}: fullTree`,
    full &&
      full.count === nodes.length &&
      full.rp === nodes.reduce((sum, n) => sum + n.rp, 0) &&
      full.sl === nodes.reduce((sum, n) => sum + n.sl, 0),
    JSON.stringify(full)
  );
  const extras = treeExtras(tree);
  const declared = tree.extraCounts || {};
  const extraKinds = { premium: 0, event: 0, squadron: 0 };
  for (const extra of extras) extraKinds[extra.kind] += 1;
  allOk(
    `${key}: extras plausibel`,
    extras.every(
      (n) =>
        typeof n.id === "string" &&
        n.id &&
        ["premium", "event", "squadron"].includes(n.kind) &&
        !("parent" in n) &&
        !("rp" in n && n.rp !== 0) &&
        !("sl" in n) &&
        !("rankSource" in n) &&
        Number.isInteger(n.rank) &&
        n.rank >= 1 &&
        ["ge", "sl", "unknown"].includes(n.priceType) &&
        (n.priceType === "unknown"
          ? !("price" in n) || n.price === 0
          : Number.isInteger(n.price) && n.price > 0) &&
        (n.kind !== "squadron" || n.priceType !== "ge")
    ) &&
      !extras.some((n) => nodes.some((m) => m.id === n.id)) &&
      declared.premium === extraKinds.premium &&
      declared.event === extraKinds.event &&
      declared.squadron === extraKinds.squadron,
    `${extras.length} Extras (${extraKinds.premium}/${extraKinds.event}/${extraKinds.squadron})`
  );
  const treeCore = require(path.join(ROOT, "tree-core.js")).create(tree);
  allOk(`${key}: targetDefault vorhanden`, treeCore.byId.has(tree.targetDefault), tree.targetDefault);
  const targetNode = treeCore.byId.get(tree.targetDefault);
  allOk(
    `${key}: Ziel auf höchstem Rang`,
    !!targetNode && targetNode.rank === treeCore.maxRank,
    targetNode ? `Rang ${targetNode.rank} / max ${treeCore.maxRank}` : "fehlt"
  );
  allOk(
    `${key}: Rank-Gates plausibel`,
    treeCore.rankRequirements.every((required, i) => {
      const available = nodes.filter((n) => n.rank === i + 1).length;
      return Number.isInteger(required) && required >= 0 && required <= available;
    }),
    treeCore.rankRequirements.join("/")
  );
  allOk(
    `${key}: Gate-Anzahl = max. Rang - 1`,
    treeCore.rankRequirements.length <= Math.max(0, treeCore.maxRank - 1),
    `${treeCore.rankRequirements.length} Gates / max. Rang ${treeCore.maxRank}`
  );
  allOk(
    `${key}: optionale Eltern gültig`,
    tree.segments.every((segment) =>
      segment.optional.every(
        (n) => Number.isInteger(n.parent) && n.parent >= 0 && n.parent < segment.main.length
      )
    )
  );
  for (const objective of ["rp", "sl"]) {
    const result = treeCore.solve({}, tree.targetDefault, objective);
    allOk(`${key}: Solve ${objective}`, !result.error, result.error || "");
    if (result.error) continue;
    allOk(
      `${key}: Plan ${objective} enthält Ziel`,
      result.alreadyOwned || result.plan.some((entry) => entry.isTarget),
      `${result.plan.length} Fahrzeuge`
    );
    allOk(
      `${key}: Gates ${objective} erfüllt`,
      result.gatesMet === result.gatesRequired,
      `${result.gatesMet}/${result.gatesRequired}`
    );
    allOk(
      `${key}: Plan ${objective} präfix-geschlossen`,
      !planPrefixClosed(treeCore, result),
      planPrefixClosed(treeCore, result) || "ok"
    );
    allOk(
      `${key}: Plan ${objective} ohne Duplikate`,
      new Set(result.plan.map((entry) => entry.id)).size === result.plan.length
    );
  }
  return treeCore;
}

for (const nation of EXPECTED_NATIONS) {
  allOk(`Nation ${nation} vorhanden`, !!(TREES && TREES[nation]));
  for (const type of REQUIRED_TYPES) {
    const tree = TREES && TREES[nation] && TREES[nation][type];
    const key = treeKey(nation, type);
    allOk(`${key} vorhanden`, !!tree);
    if (tree) checkTree(key, tree);
  }
  for (const type of MARINE_TYPES) {
    const tree = TREES && TREES[nation] && TREES[nation][type];
    const key = treeKey(nation, type);
    if (MARINE_NATIONS.has(nation)) {
      allOk(`${key} vorhanden`, !!tree);
      if (tree) checkTree(key, tree);
    } else {
      allOk(`${key} fehlt (keine Marine)`, !tree);
    }
  }
}

allOk(
  "IDs global eindeutig",
  allIds.size === Object.values(counts).reduce((sum, count) => sum + count, 0),
  `${allIds.size} IDs`
);
allOk(
  "44 Bäume (10 Nationen × Aviation/Army/Helicopters + 7 × Bluewater/Coastal)",
  Object.keys(counts).length === 44,
  `${Object.keys(counts).length} Bäume`
);
allOk(
  "2.328 researchable Knoten über alle 44 Bäume",
  Object.values(counts).reduce((sum, count) => sum + count, 0) === 2328,
  `${Object.values(counts).reduce((sum, count) => sum + count, 0)}`
);
const allExtras = Object.values(TREES).flatMap((types) => Object.values(types)).flatMap(treeExtras);
allOk(
  "1.056 Extras über alle 44 Bäume",
  allExtras.length === 1056,
  `${allExtras.length}`
);
allOk(
  "Schweden Aviation ist ein WT_TREES-Baum",
  !!LIVE && LIVE === TREES.sweden.aviation,
  LIVE === TREES.sweden.aviation ? "identisch" : "abweichend"
);
allOk("Schweden Aviation 56 Knoten", counts["sweden:aviation"] === 56, `${counts["sweden:aviation"]}`);
allOk("Schweden Aviation Ziel JAS39E", LIVE.targetDefault === "saab_jas39e");
allOk(
  "Schweden Aviation FullTree",
  LIVE.fullTree.count === 56 && LIVE.fullTree.rp === 6142000 && LIVE.fullTree.sl === 18507700,
  JSON.stringify(LIVE.fullTree)
);

/* The established trees keep their researchable data, gates, targets and
 * extras.  Only the BR plates may be completed from the datamine. */
const OLD_TREE_PINS = {
  "usa:aviation": { full: [134, 12274500, 38491100], gates: [6, 6, 6, 6, 5, 5, 5, 3], target: "f_15ex", extras: [59, 23, 2] },
  "usa:army": { full: [95, 11192000, 33679700], gates: [6, 6, 6, 6, 5, 5, 5], target: "us_m1a2_sep3_abrams", extras: [44, 20, 2] },
  "germany:aviation": { full: [131, 9027000, 27254000], gates: [6, 6, 6, 6, 5, 5, 5, 3], target: "ef_2000_aesa", extras: [48, 12, 2] },
  "germany:army": { full: [118, 11075800, 34821200], gates: [6, 6, 6, 6, 5, 5, 5], target: "germ_leopard_2a8", extras: [47, 19, 1] },
  "ussr:aviation": { full: [126, 10847700, 33347400], gates: [6, 6, 6, 6, 5, 5, 5, 3], target: "su_30sm2", extras: [61, 21, 3] },
  "ussr:army": { full: [117, 12915000, 39601700], gates: [6, 6, 6, 6, 5, 5, 5], target: "ussr_t_80bvm", extras: [63, 17, 3] },
  "britain:aviation": { full: [114, 9943700, 30728000], gates: [6, 6, 6, 6, 5, 5, 5, 3], target: "ef_2000_typhoon_aesa", extras: [43, 12, 3] },
  "britain:army": { full: [101, 10370600, 33990500], gates: [6, 6, 6, 6, 5, 5, 5], target: "uk_m1a2_sep3_abrams", extras: [38, 8, 2] },
  "japan:aviation": { full: [107, 8292200, 25213600], gates: [6, 6, 6, 6, 5, 5, 5, 3], target: "su_30mkm", extras: [34, 5, 1] },
  "japan:army": { full: [72, 8654400, 26085600], gates: [6, 6, 6, 6, 5, 5, 5], target: "jp_tkx_prot", extras: [15, 1, 1] },
  "china:aviation": { full: [71, 8511900, 24917600], gates: [6, 6, 6, 5, 5, 5, 5, 3], target: "j_15t", extras: [20, 3, 1] },
  "china:army": { full: [76, 10042100, 30550400], gates: [6, 6, 6, 6, 5, 5, 5], target: "cn_hq_11", extras: [19, 7, 3] },
  "italy:aviation": { full: [89, 7875600, 23008500], gates: [6, 6, 6, 6, 5, 5, 5, 3], target: "ef_2000a_aesa", extras: [23, 2, 0] },
  "italy:army": { full: [86, 9437900, 28215500], gates: [6, 6, 6, 6, 5, 5, 5], target: "it_leopard_2a7_hungary", extras: [22, 1, 2] },
  "france:aviation": { full: [85, 8576900, 24779600], gates: [6, 6, 6, 6, 5, 5, 5, 3], target: "rafale_m_f3r", extras: [26, 6, 1] },
  "france:army": { full: [83, 9471300, 28513000], gates: [6, 6, 6, 6, 5, 5, 5], target: "fr_embt", extras: [23, 2, 1] },
  "sweden:aviation": { full: [56, 6142000, 18507700], gates: [6, 6, 6, 3, 5, 4, 5, 3], target: "saab_jas39e", extras: [18, 1, 2] },
  "sweden:army": { full: [76, 9869100, 29871100], gates: [6, 6, 6, 6, 5, 5, 5], target: "sw_leopard_2a8no", extras: [18, 4, 2] },
  "israel:aviation": { full: [39, 7589000, 22690000], gates: [0, 0, 0, 6, 4, 5, 5, 3], target: "rafale_eg_greece", extras: [8, 3, 1] },
  "israel:army": { full: [50, 7796000, 25585000], gates: [0, 0, 0, 6, 5, 5, 5], target: "il_merkava_mk_4m", extras: [6, 0, 1] },
};
for (const [key, pin] of Object.entries(OLD_TREE_PINS)) {
  const [nation, type] = key.split(":");
  const tree = TREES[nation][type];
  allOk(
    `${key}: alte 20 unverändert (FullTree)`,
    tree.fullTree.count === pin.full[0] &&
      tree.fullTree.rp === pin.full[1] &&
      tree.fullTree.sl === pin.full[2],
    JSON.stringify(tree.fullTree)
  );
  allOk(`${key}: alte 20 unverändert (Gates)`, tree.rankRequirements.join(",") === pin.gates.join(","), tree.rankRequirements.join("/"));
  allOk(`${key}: alte 20 unverändert (Ziel)`, tree.targetDefault === pin.target, tree.targetDefault);
  allOk(
    `${key}: alte 20 unverändert (Extras)`,
    [tree.extraCounts.premium, tree.extraCounts.event, tree.extraCounts.squadron].join(",") === pin.extras.join(","),
    `${tree.extraCounts.premium}/${tree.extraCounts.event}/${tree.extraCounts.squadron}`
  );
}

/* The 14 naval trees: full-tree cost, gate row, target, start rank I and the
 * target plan from zero.  These are the new regression pins of this change. */
const MARINE_PINS = {
  "usa:ships": { full: [42, 4147200, 12803100], gates: [3, 5, 6, 6, 5, 5], target: "us_battleship_iowa_class_iowa", solve: [3542200, 10607100, 34], extras: [14, 5, 0] },
  "usa:boats": { full: [24, 2221000, 6492900], gates: [4, 4, 5, 5], target: "us_frigate_buckley_class_coolbaugh", solve: [1221000, 3672900, 20], extras: [12, 1, 0] },
  "germany:ships": { full: [34, 3193200, 9852600], gates: [5, 4, 5, 5, 5, 4], target: "germ_battleship_pr_h39", solve: [3023200, 9007600, 30], extras: [13, 4, 0] },
  "germany:boats": { full: [29, 3375200, 9714700], gates: [2, 5, 5, 6], target: "germ_frigate_koln", solve: [1395200, 4174700, 20], extras: [9, 1, 1] },
  "ussr:ships": { full: [29, 2548200, 7835500], gates: [4, 4, 6, 3, 4, 4], target: "ussr_battleship_pr23_sovetskij_soyuz", solve: [2482200, 7420500, 27], extras: [13, 4, 0] },
  "ussr:boats": { full: [32, 3105900, 8884400], gates: [5, 6, 5, 6], target: "ussr_mpk_pr_1124", solve: [1635900, 4764400, 25], extras: [13, 3, 1] },
  "britain:ships": { full: [42, 4079400, 12428500], gates: [4, 6, 5, 6, 5, 5], target: "uk_battleship_lion_class", solve: [3256200, 9768500, 35], extras: [13, 4, 1] },
  "britain:boats": { full: [28, 2090600, 5995100], gates: [6, 5, 6, 5], target: "uk_corvette_peacock", solve: [1270600, 3715100, 24], extras: [10, 1, 0] },
  "japan:ships": { full: [36, 3727900, 11235500], gates: [3, 6, 6, 5, 5, 5], target: "jp_battleship_musashi", solve: [3297900, 9900500, 34], extras: [14, 5, 1] },
  "japan:boats": { full: [25, 1966800, 5624100], gates: [4, 6, 6, 3], target: "jp_destroyer_ayanami", solve: [1216800, 3504100, 21], extras: [7, 1, 0] },
  "italy:ships": { full: [28, 2445500, 7277500], gates: [5, 4, 5, 4, 5, 2], target: "it_battleship_littorio_class_littorio", solve: [1972500, 5897500, 26], extras: [10, 0, 0] },
  "italy:boats": { full: [20, 1807100, 5257900], gates: [4, 4, 3, 4], target: "it_p494_saetta", solve: [1337100, 3917900, 18], extras: [6, 1, 0] },
  "france:ships": { full: [29, 2039700, 6023600], gates: [5, 6, 4, 5, 4, 1], target: "fr_battleship_richelieu_class_clemenceau", solve: [1635200, 4857600, 27], extras: [8, 1, 0] },
  "france:boats": { full: [20, 978000, 2848100], gates: [4, 3, 4, 3], target: "fr_frigate_corse_class_brestois", solve: [728000, 2148100, 16], extras: [8, 0, 0] },
};
for (const [key, pin] of Object.entries(MARINE_PINS)) {
  const [nation, type] = key.split(":");
  const tree = TREES[nation][type];
  const treeCore = require(path.join(ROOT, "tree-core.js")).create(tree);
  allOk(
    `${key}: Marine FullTree`,
    tree.fullTree.count === pin.full[0] &&
      tree.fullTree.rp === pin.full[1] &&
      tree.fullTree.sl === pin.full[2],
    JSON.stringify(tree.fullTree)
  );
  allOk(`${key}: Marine Gates`, tree.rankRequirements.join(",") === pin.gates.join(","), tree.rankRequirements.join("/"));
  allOk(`${key}: Marine Ziel`, tree.targetDefault === pin.target, tree.targetDefault);
  allOk(
    `${key}: Marine Extras`,
    [tree.extraCounts.premium, tree.extraCounts.event, tree.extraCounts.squadron].join(",") === pin.extras.join(","),
    `${tree.extraCounts.premium}/${tree.extraCounts.event}/${tree.extraCounts.squadron}`
  );
  const result = treeCore.solveMany({}, [pin.target], "rp", { startRank: 1 });
  allOk(`${key}: Marine Startrang I`, treeCore.ranks[0] === 1 && result.startRank === 1, `${treeCore.ranks[0]} / ${result.startRank}`);
  allOk(
    `${key}: Marine Solve ab Rang I`,
    result.total.rp === pin.solve[0] &&
      result.total.sl === pin.solve[1] &&
      result.plan.length === pin.solve[2] &&
      result.gatesMet === result.gatesRequired &&
      result.gatesRequired === pin.gates.length,
    `${result.total.rp}/${result.total.sl}/${result.plan.length}/${result.gatesMet}/${result.gatesRequired}`
  );
  const single = treeCore.solve({}, pin.target, "rp", { startRank: 1 });
  allOk(
    `${key}: Marine solveMany = solve`,
    !single.error && single.total.rp === result.total.rp && single.total.sl === result.total.sl,
    single.error || `${single.total.rp}/${single.total.sl}`
  );
}

/* The 10 helicopter trees: full-tree cost, gate row (leading zeros for the
 * non-existent ranks I–IV), target, default plan and start rank V.  The
 * leading zero gates must stay: they align the rank indices. */
const HELI_PINS = {
  "usa:helicopters": { full: [12, 3739000, 10330000], gates: [0, 0, 0, 0, 1, 1], target: "ah_64e", solve: [1809000, 5300000, 7], extras: [5, 3, 2] },
  "germany:helicopters": { full: [9, 2570000, 7360000], gates: [0, 0, 0, 0, 1, 1], target: "h145m", solve: [1280000, 3870000, 5], extras: [3, 0, 0] },
  "ussr:helicopters": { full: [12, 3760000, 10430000], gates: [0, 0, 0, 0, 1, 1], target: "mi_28nm", solve: [2070000, 5910000, 7], extras: [2, 3, 1] },
  "britain:helicopters": { full: [7, 2090000, 5930000], gates: [0, 0, 0, 0, 1, 1], target: "ah_64e_britain", solve: [1690000, 4910000, 6], extras: [2, 0, 1] },
  "japan:helicopters": { full: [6, 1910000, 5410000], gates: [0, 0, 0, 0, 1, 1], target: "ah_64e_indonesia", solve: [1540000, 4420000, 5], extras: [2, 0, 0] },
  "china:helicopters": { full: [10, 3250000, 8960000], gates: [0, 0, 0, 0, 1, 1], target: "ah_64e_china", solve: [1320000, 3920000, 5], extras: [2, 0, 1] },
  "italy:helicopters": { full: [7, 2130000, 5980000], gates: [0, 0, 0, 0, 1, 1], target: "aw_249_pre_serie", solve: [2130000, 5980000, 7], extras: [3, 0, 0] },
  "france:helicopters": { full: [9, 2450000, 7470000], gates: [0, 0, 0, 0, 1, 1], target: "ah_64e_netherlands", solve: [1700000, 4920000, 6], extras: [3, 0, 0] },
  "sweden:helicopters": { full: [5, 1280000, 3870000], gates: [0, 0, 0, 0, 1, 1], target: "ahs", solve: [1280000, 3870000, 5], extras: [1, 0, 0] },
  "israel:helicopters": { full: [7, 2080000, 5910000], gates: [0, 0, 0, 0, 1, 1], target: "ah_64d_i_saraph", solve: [1530000, 4400000, 5], extras: [1, 0, 0] },
};
for (const [key, pin] of Object.entries(HELI_PINS)) {
  const [nation, type] = key.split(":");
  const tree = TREES[nation][type];
  const heliCore = require(path.join(ROOT, "tree-core.js")).create(tree);
  allOk(
    `${key}: Heli FullTree`,
    tree.fullTree.count === pin.full[0] &&
      tree.fullTree.rp === pin.full[1] &&
      tree.fullTree.sl === pin.full[2],
    JSON.stringify(tree.fullTree)
  );
  allOk(`${key}: Heli Gates inkl. führender Nullen`, tree.rankRequirements.join(",") === pin.gates.join(","), tree.rankRequirements.join("/"));
  allOk(`${key}: Heli Ziel`, tree.targetDefault === pin.target, tree.targetDefault);
  allOk(
    `${key}: Heli Extras`,
    [tree.extraCounts.premium, tree.extraCounts.event, tree.extraCounts.squadron].join(",") === pin.extras.join(","),
    `${tree.extraCounts.premium}/${tree.extraCounts.event}/${tree.extraCounts.squadron}`
  );
  allOk(`${key}: Heli Ränge V–VII`, heliCore.ranks.join(",") === "5,6,7", heliCore.ranks.join(","));
  const result = heliCore.solveMany({}, [pin.target], "rp", { startRank: 1 });
  allOk(
    `${key}: Heli Solve ab Rang V`,
    result.total.rp === pin.solve[0] &&
      result.total.sl === pin.solve[1] &&
      result.plan.length === pin.solve[2] &&
      result.gatesMet === result.gatesRequired &&
      result.gatesRequired === 2,
    `${result.total.rp}/${result.total.sl}/${result.plan.length}/${result.gatesMet}/${result.gatesRequired}`
  );
  const fromFive = heliCore.solveMany({}, [pin.target], "rp", { startRank: 5 });
  allOk(
    `${key}: Startrang V wird angewandt`,
    fromFive.startRank === 5 &&
      fromFive.total.rp === pin.solve[0] &&
      fromFive.total.sl === pin.solve[1] &&
      fromFive.gatesMet === fromFive.gatesRequired,
    `${fromFive.startRank} · ${fromFive.total.rp}/${fromFive.total.sl} · ${fromFive.gatesMet}/${fromFive.gatesRequired}`
  );
}

/* Cross-line prerequisites: the shop reqAir branches point into another line
 * and must be planned (and paid for), not just used as a segment separator. */
{
  const heliLib = require(path.join(ROOT, "tree-core.js"));
  const usa = heliLib.create(TREES.usa.helicopters);
  const ah6 = usa.solve({}, "ah_6m", "rp");
  allOk(
    "AH-6M-Plan enthält UH-1B",
    !ah6.error && ah6.plan.some((entry) => entry.id === "uh_1b"),
    ah6.error || ah6.plan.map((entry) => entry.id).join(",")
  );
  allOk(
    "AH-6M = 469.000 RP / 1.750.000 SL / 3",
    !ah6.error && ah6.total.rp === 469000 && ah6.total.sl === 1750000 && ah6.plan.length === 3,
    ah6.error || `${ah6.total.rp}/${ah6.total.sl}/${ah6.plan.length}`
  );
  const ah64e = usa.solve({}, "ah_64e", "rp");
  allOk(
    "AH-64E-Plan enthält AH-1F",
    !ah64e.error && ah64e.plan.some((entry) => entry.id === "ah_1f"),
    ah64e.error || ah64e.plan.map((entry) => entry.id).join(",")
  );
  allOk(
    "AH-64E = 1.809.000 RP / 5.300.000 SL / 7",
    !ah64e.error && ah64e.total.rp === 1809000 && ah64e.total.sl === 5300000 && ah64e.plan.length === 7,
    ah64e.error || `${ah64e.total.rp}/${ah64e.total.sl}/${ah64e.plan.length}`
  );
  const raised = usa.applyStatus({}, "ah_6m", 1).status;
  allOk(
    "normalizeStatus: AH-6M hebt UH-1B und AH-1G an",
    raised.uh_1b === 1 && raised.ah_1g === 1,
    JSON.stringify(raised)
  );
  const cyclic = JSON.parse(JSON.stringify(TREES.usa.helicopters));
  for (const segment of cyclic.segments) {
    for (const node of segment.main) {
      if (node.id === "ah_1g") node.prereq = ["ah_6m"];
    }
  }
  let cycleError = null;
  try {
    heliLib.create(cyclic);
  } catch (error) {
    cycleError = error.message;
  }
  allOk("prereq-Zyklus wird erkannt", /cycle/i.test(cycleError || ""), cycleError || "kein Fehler");
  const declared = Object.values(TREES)
    .flatMap((types) => Object.values(types))
    .flatMap(treeNodes)
    .filter((node) => Array.isArray(node.prereq) && node.prereq.length);
  allOk(
    "12 Cross-Line-Voraussetzungen in den Heli-Bäumen",
    declared.length === 12,
    `${declared.length}: ${declared.map((node) => node.id).join(", ")}`
  );
}

/* Trees without rank I: the Israeli trees start at rank IV.  The core must
 * expose only existing ranks and the start rank must be honoured. */
{
  const israel = require(path.join(ROOT, "tree-core.js")).create(TREES.israel.aviation);
  allOk("Israel Aviation: Ränge erst ab IV", israel.ranks[0] === 4 && israel.ranks.join(",") === "4,5,6,7,8,9", israel.ranks.join(","));
  const fromFour = israel.solveMany({}, [TREES.israel.aviation.targetDefault], "rp", { startRank: 4 });
  allOk("Israel Aviation: Startrang IV wird angewandt", fromFour.startRank === 4 && fromFour.gatesMet === fromFour.gatesRequired, `${fromFour.startRank} · ${fromFour.gatesMet}/${fromFour.gatesRequired}`);
  const fromOne = israel.solveMany({}, [TREES.israel.aviation.targetDefault], "rp", { startRank: 1 });
  allOk("Israel Aviation: Rang I wird ignoriert", fromOne.startRank === 1 && fromOne.total.rp === fromFour.total.rp, `${fromOne.startRank} · ${fromOne.total.rp}`);
}

// Ground names/BR source sanity: reserve M2A4 and a classic Tiger.
{
  const ground = TREES.usa.army;
  const groundCore = require(path.join(ROOT, "tree-core.js")).create(ground);
  const m2a4 = groundCore.byId.get("us_m2a4");
  allOk("Ground: M2A4 vorhanden", !!m2a4, m2a4 ? `${m2a4.name} / ${m2a4.br}` : "fehlt");
  allOk("Ground: M2A4 ist Reserve", m2a4 && m2a4.rp === 0 && m2a4.sl === 0 && m2a4.rank === 1);
  allOk("Ground: M2A4 BR 1.0", m2a4 && m2a4.br === "1.0");
  const german = require(path.join(ROOT, "tree-core.js")).create(TREES.germany.army);
  const tiger = german.byId.get("germ_pzkpfw_VI_ausf_h1_tiger");
  allOk("Ground: Tiger H1 vorhanden", !!tiger, tiger ? `${tiger.name} / ${tiger.br}` : "fehlt");
  allOk("Ground: Tiger H1 hat Namen/BR", tiger && tiger.name !== tiger.id && tiger.br !== "—");
}

console.log("\nCounts pro Nation/Typ");
for (const key of Object.keys(counts)) {
  console.log(`  ${key.padEnd(18)} ${String(counts[key]).padStart(4)} researchable`);
}

/* ---------- spent overview ---------- */
console.log("\nAusgaben-Übersicht (computeSpent)");
let spentChecks = 0;
let spentFailures = 0;

function spentOk(name, condition, detail) {
  if (!checkSelected("spent", name)) return;
  spentChecks += 1;
  if (condition) {
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    spentFailures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const coreLib = require(path.join(ROOT, "tree-core.js"));
const SNAPSHOT_TREES = { sweden: { aviation: DATA } };
const snapshotCore = coreLib.create(DATA);

{
  const empty = coreLib.computeSpent(SNAPSHOT_TREES, [], []);
  spentOk("leer: RP 0", empty.total.rp === 0, `${empty.total.rp}`);
  spentOk("leer: SL 0", empty.total.sl === 0, `${empty.total.sl}`);
  spentOk(
    "leer: ein Baum mit 0/0",
    empty.total.trees === 1 &&
      empty.perTree["sweden:aviation"] &&
      empty.perTree["sweden:aviation"].owned === 0 &&
      empty.perTree["sweden:aviation"].researched === 0,
    JSON.stringify(empty.total)
  );
}

{
  const sep = coreLib.computeSpent(SNAPSHOT_TREES, ["re_2000_j20"], ["ffvs_j22_a"]);
  const entry = sep.perTree["sweden:aviation"];
  spentOk("owned vs researched: RP summiert beide", entry.rp === 7900 + 9200, `${num(entry.rp)}`);
  spentOk("owned vs researched: SL nur gekauft", entry.sl === 10000, `${num(entry.sl)}`);
  spentOk("owned vs researched: Zähler getrennt", entry.owned === 1 && entry.researched === 1, `${entry.owned}/${entry.researched}`);
  spentOk("owned vs researched: Gesamt", sep.total.rp === 17100 && sep.total.sl === 10000, `${num(sep.total.rp)} RP / ${num(sep.total.sl)} SL`);
}

{
  const multi = coreLib.computeSpent(
    { sweden: { aviation: DATA }, usa: { aviation: TREES.usa.aviation } },
    ["re_2000_j20", "p-26a_33"],
    ["ffvs_j22_a"]
  );
  spentOk("mehrere Bäume: zwei Einträge", Object.keys(multi.perTree).length === 2, Object.keys(multi.perTree).join(", "));
  spentOk(
    "mehrere Bäume: Schweden getrennt",
    multi.perTree["sweden:aviation"].rp === 17100 && multi.perTree["sweden:aviation"].sl === 10000,
    JSON.stringify(multi.perTree["sweden:aviation"])
  );
  spentOk(
    "mehrere Bäume: USA getrennt",
    multi.perTree["usa:aviation"].rp === 2900 && multi.perTree["usa:aviation"].sl === 700,
    JSON.stringify(multi.perTree["usa:aviation"])
  );
  spentOk("mehrere Bäume: Gesamtsumme", multi.total.rp === 20000 && multi.total.sl === 10700, `${num(multi.total.rp)} RP / ${num(multi.total.sl)} SL`);
}

{
  const dup = coreLib.computeSpent(SNAPSHOT_TREES, ["re_2000_j20", "re_2000_j20"], ["re_2000_j20"]);
  spentOk(
    "keine Doppelzählung: owned gewinnt",
    dup.perTree["sweden:aviation"].owned === 1 &&
      dup.perTree["sweden:aviation"].researched === 0 &&
      dup.total.rp === 7900 &&
      dup.total.sl === 10000,
    JSON.stringify(dup.total)
  );
  const dupResearch = coreLib.computeSpent(SNAPSHOT_TREES, [], ["ffvs_j22_a", "ffvs_j22_a"]);
  spentOk(
    "keine Doppelzählung: researched einmal",
    dupResearch.perTree["sweden:aviation"].researched === 1 &&
      dupResearch.total.rp === 9200 &&
      dupResearch.total.sl === 0,
    JSON.stringify(dupResearch.total)
  );
  const unknown = coreLib.computeSpent(SNAPSHOT_TREES, ["does_not_exist"], ["nope"]);
  spentOk("unbekannte IDs zählen 0", unknown.total.rp === 0 && unknown.total.sl === 0, JSON.stringify(unknown.total));
}

{
  const jasOwnedIds = Object.keys(snapshotCore.applyStatus({}, "saab_jas39e", 2).status);
  const jasOwned = coreLib.computeSpent(SNAPSHOT_TREES, jasOwnedIds, []);
  spentOk(
    "Schweden: JAS39E-Pfad gekauft (13)",
    jasOwned.perTree["sweden:aviation"].owned === 13 &&
      jasOwned.total.rp === 2088100 &&
      jasOwned.total.sl === 5738000,
    `${num(jasOwned.total.rp)} RP / ${num(jasOwned.total.sl)} SL / ${jasOwned.total.owned}`
  );
  const jasResearchedIds = Object.keys(snapshotCore.applyStatus({}, "saab_jas39e", 1).status);
  const jasResearched = coreLib.computeSpent(SNAPSHOT_TREES, [], jasResearchedIds);
  spentOk(
    "Schweden: JAS39E-Pfad erforscht (13, 0 SL)",
    jasResearched.perTree["sweden:aviation"].researched === 13 &&
      jasResearched.total.rp === 2088100 &&
      jasResearched.total.sl === 0,
    `${num(jasResearched.total.rp)} RP / ${num(jasResearched.total.sl)} SL / ${jasResearched.total.researched}`
  );
}

{
  let expectedRp = 0;
  let expectedSl = 0;
  let expectedCount = 0;
  for (const key of Object.keys(counts)) {
    const [nation, type] = key.split(":");
    const tree = TREES[nation][type];
    const ids = treeNodes(tree).map((n) => n.id);
    const spent = coreLib.computeSpent(TREES, ids, []).perTree[key];
    spentOk(
      `${key}: alle owned = fullTree`,
      spent.rp === tree.fullTree.rp && spent.sl === tree.fullTree.sl && spent.owned === tree.fullTree.count,
      `${num(spent.rp)} RP / ${num(spent.sl)} SL / ${spent.owned}`
    );
    expectedRp += tree.fullTree.rp;
    expectedSl += tree.fullTree.sl;
    expectedCount += tree.fullTree.count;
  }
  const allOwned = coreLib.computeSpent(
    TREES,
    Object.values(TREES)
      .flatMap((group) => Object.values(group))
      .flatMap((tree) => treeNodes(tree).map((n) => n.id)),
    []
  );
  spentOk(
    "alle 44 Bäume owned: Gesamt = Summe fullTree",
    allOwned.total.rp === expectedRp &&
      allOwned.total.sl === expectedSl &&
      allOwned.total.owned === expectedCount &&
      allOwned.total.trees === 44,
    `${num(allOwned.total.rp)} RP / ${num(allOwned.total.sl)} SL / ${allOwned.total.owned}`
  );
}


/* ---------- plan card roles / remaining costs ---------- */
console.log("\nPlan-Karten (planCardInfo)");
let planChecks = 0;
let planFailures = 0;

function planOk(name, condition, detail) {
  if (!checkSelected("plan", name)) return;
  planChecks += 1;
  if (condition) {
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    planFailures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function planEq(name, actual, expected) {
  planOk(name, actual === expected, `${actual} === ${expected}`);
}

function planEqNum(name, actual, expected) {
  planOk(name, actual === expected, `${num(actual)} === ${num(expected)}`);
}

const planCardInfo = coreLib.planCardInfo;
const infoA = planCardInfo(a, "saab_jas39e", {});
planOk("aktiv mit Ziel", infoA.active === true && infoA.reason === null, infoA.reason || "aktiv");
planEqNum("Gesamt-RP = Solver", infoA.total.rp, a.total.rp);
planEqNum("Gesamt-SL = Solver", infoA.total.sl, a.total.sl);
planEqNum("Gesamt-Crew = Solver", infoA.total.train, a.total.train);
planEq("Rollen: genau ein Ziel", infoA.counts.target, 1);
planEq("Rollen: 12 Zielpfad-Knoten", infoA.counts.path, 12);
planEq("Rollen: 26 Gate-Knoten", infoA.counts.gate, 26);
planEq("Rollen: keine erledigten Vorgänger", infoA.counts.donePath, 0);
planOk(
  "Zielkarte: Rolle/Planreihenfolge/Rest",
  infoA.nodes.saab_jas39e &&
    infoA.nodes.saab_jas39e.role === "target" &&
    infoA.nodes.saab_jas39e.step > 0 &&
    infoA.nodes.saab_jas39e.restRp === 400000 &&
    infoA.nodes.saab_jas39e.restSl === 1080000,
  JSON.stringify(infoA.nodes.saab_jas39e)
);
planOk(
  "Zielpfad-Karte: JAS39A blau",
  infoA.nodes.saab_jas39a && infoA.nodes.saab_jas39a.role === "path",
  JSON.stringify(infoA.nodes.saab_jas39a)
);
{
  const gate = a.plan.find((entry) => !entry.onPath);
  planOk(
    "Gate-Karte: Rolle gate",
    !!gate && infoA.nodes[gate.id] && infoA.nodes[gate.id].role === "gate",
    gate ? `${gate.node.name} (${gate.id})` : "kein Gate"
  );
}
{
  const steps = Object.values(infoA.nodes)
    .filter((node) => node.step != null)
    .map((node) => node.step)
    .sort((x, y) => x - y);
  planOk(
    "Planreihenfolge lückenlos 1..n",
    steps.length === a.plan.length && steps.every((step, index) => step === index + 1),
    `${steps.length} Schritte für ${a.plan.length} Plan-Knoten`
  );
}
{
  const sumRp = Object.values(infoA.nodes).reduce((sum, node) => sum + node.restRp, 0);
  const sumSl = Object.values(infoA.nodes).reduce((sum, node) => sum + node.restSl, 0);
  planEqNum("Summe Karten-RP = Plan-RP", sumRp, a.total.rp);
  planEqNum("Summe Karten-SL = Plan-SL", sumSl, a.total.sl);
}
{
  const nonPlan = core.nodes.find((node) => !infoA.nodes[node.id]);
  planOk("Nicht-Plan-Karte: keine Rolle", !!nonPlan && infoA.nodes[nonPlan.id] === undefined, nonPlan ? nonPlan.name : "keiner");
}
const infoDOpen = planCardInfo(d, "saab_jas39e", {});
planOk(
  "Offene Fokker-Karte: 4.000 RP + 2.100 SL",
  infoDOpen.nodes.fokker_d21_serie3_finland &&
    infoDOpen.nodes.fokker_d21_serie3_finland.role === "gate" &&
    infoDOpen.nodes.fokker_d21_serie3_finland.restRp === 4000 &&
    infoDOpen.nodes.fokker_d21_serie3_finland.restSl === 2100,
  JSON.stringify(infoDOpen.nodes.fokker_d21_serie3_finland)
);

const infoD = planCardInfo(d, "saab_jas39e", dStatus);
planOk(
  "Erforschte Karte: 0 RP + Kauf-SL",
  infoD.nodes.fokker_d21_serie3_finland &&
    infoD.nodes.fokker_d21_serie3_finland.state === 1 &&
    infoD.nodes.fokker_d21_serie3_finland.restRp === 0 &&
    infoD.nodes.fokker_d21_serie3_finland.restSl === 2100,
  JSON.stringify(infoD.nodes.fokker_d21_serie3_finland)
);
planEqNum("Erforscht: Gesamt-RP = Solver", infoD.total.rp, d.total.rp);
planEqNum("Erforscht: Gesamt-SL = Solver", infoD.total.sl, d.total.sl);

const infoD2 = planCardInfo(d2, "saab_jas39e", d2Status);
planOk(
  "Erforschtes Ziel: Zielkarte 0 RP + Kauf-SL",
  infoD2.nodes.saab_jas39e &&
    infoD2.nodes.saab_jas39e.role === "target" &&
    infoD2.nodes.saab_jas39e.state === 1 &&
    infoD2.nodes.saab_jas39e.restRp === 0 &&
    infoD2.nodes.saab_jas39e.restSl === 1080000,
  JSON.stringify(infoD2.nodes.saab_jas39e)
);
planEqNum("Erforschtes Ziel: Gesamt-RP = Solver", infoD2.total.rp, d2.total.rp);
planEqNum("Erforschtes Ziel: Gesamt-SL = Solver", infoD2.total.sl, d2.total.sl);

const infoC = planCardInfo(c, "saab_jas39e", cStatus);
planOk(
  "Gekauftes Ziel: keine Rollen",
  infoC.active === false &&
    infoC.targetOwned === true &&
    infoC.reason === "target-owned" &&
    Object.keys(infoC.nodes).length === 0 &&
    infoC.total.rp === 0 &&
    infoC.total.sl === 0,
  JSON.stringify({ active: infoC.active, reason: infoC.reason, nodes: Object.keys(infoC.nodes).length })
);
planOk(
  "Ziel-Status gekauft schlägt veralteten Plan",
  planCardInfo(a, "saab_jas39e", cStatus).targetOwned === true,
  "states haben Vorrang"
);

const infoNoTarget = planCardInfo(a, "", {});
planOk(
  "Kein Ziel: keine Rollen",
  infoNoTarget.active === false &&
    infoNoTarget.reason === "no-target" &&
    Object.keys(infoNoTarget.nodes).length === 0,
  infoNoTarget.reason
);
const unknown = core.solve({}, "does_not_exist", "rp");
const infoUnknown = planCardInfo(unknown, "does_not_exist", {});
planOk("Unbekanntes Ziel: no-target", infoUnknown.active === false && infoUnknown.reason === "no-target", infoUnknown.reason);

const infoSl = planCardInfo(aSl, "saab_jas39e", {});
planEqNum("Min. SL: Gesamt-RP = Solver", infoSl.total.rp, aSl.total.rp);
planEqNum("Min. SL: Gesamt-SL = Solver", infoSl.total.sl, aSl.total.sl);
planEq("Min. SL: genau ein Ziel", infoSl.counts.target, 1);
planEq("Min. SL: 12 Zielpfad-Knoten", infoSl.counts.path, 12);
planEq("Min. SL: 26 Gate-Knoten", infoSl.counts.gate, 26);
{
  const rpGates = a.plan.filter((entry) => !entry.onPath).map((entry) => entry.id).sort();
  const slGates = aSl.plan.filter((entry) => !entry.onPath).map((entry) => entry.id).sort();
  const same = rpGates.length === slGates.length && rpGates.every((id, index) => id === slGates[index]);
  planOk("Min. RP und Min. SL wählen andere Gates", !same, same ? "identisch" : "Gate-Sets unterscheiden sich");
}

const infoB = planCardInfo(b, "saab_jas39e", bStatus);
planEqNum("Live-Änderung: Gesamt-RP", infoB.total.rp, b.total.rp);
planEqNum("Live-Änderung: Gesamt-SL", infoB.total.sl, b.total.sl);
planEq("Live-Änderung: Ziel bleibt Ziel", infoB.counts.target, 1);
planEq("Live-Änderung: 10 offene Zielpfad-Knoten", infoB.counts.path, 10);
planEq("Live-Änderung: 16 Gates", infoB.counts.gate, 16);
planEq("Live-Änderung: 2 erledigte Vorgänger", infoB.counts.donePath, 2);
planOk(
  "Live-Änderung: J20/J22-A dezent als Pfad, 0/0",
  infoB.nodes.re_2000_j20 &&
    infoB.nodes.re_2000_j20.role === "path" &&
    infoB.nodes.re_2000_j20.done === true &&
    infoB.nodes.re_2000_j20.step === null &&
    infoB.nodes.re_2000_j20.restRp === 0 &&
    infoB.nodes.re_2000_j20.restSl === 0 &&
    infoB.nodes.ffvs_j22_a &&
    infoB.nodes.ffvs_j22_a.done === true,
  JSON.stringify({ j20: infoB.nodes.re_2000_j20, j22a: infoB.nodes.ffvs_j22_a })
);
planOk(
  "Live-Änderung: J22-B rückt als Pfad nach",
  infoB.nodes.ffvs_j22_b &&
    infoB.nodes.ffvs_j22_b.role === "path" &&
    infoB.nodes.ffvs_j22_b.step > 0 &&
    infoB.nodes.ffvs_j22_b.restRp === 18000 &&
    infoB.nodes.ffvs_j22_b.restSl === 47000,
  JSON.stringify(infoB.nodes.ffvs_j22_b)
);
planOk(
  "Live-Änderung: Zielkarte unverändert",
  infoB.nodes.saab_jas39e.role === "target" &&
    infoB.nodes.saab_jas39e.restRp === 400000 &&
    infoB.nodes.saab_jas39e.restSl === 1080000,
  JSON.stringify(infoB.nodes.saab_jas39e)
);

const gStatus = core.applyStatus({}, "gladiator_j8a", 2).status;
const g = core.solve(gStatus, "saab_jas39e", "rp");
const infoG = planCardInfo(g, "saab_jas39e", gStatus);
planOk(
  "Gekaufter Nicht-Pfad-Knoten: keine Plan-Rolle",
  infoG.nodes.gladiator_j8a === undefined && infoG.active === true,
  "Gladiator J8A ist erledigt und nicht mehr im Restplan"
);

const infoFallback = planCardInfo(a, "saab_jas39e");
planOk(
  "Ohne states: result.status als Fallback",
  infoFallback.active === true && infoFallback.total.rp === a.total.rp && infoFallback.total.sl === a.total.sl,
  `${num(infoFallback.total.rp)} RP / ${num(infoFallback.total.sl)} SL`
);

/* ---------- live re-solve after deviations ---------- */
console.log("\nPlan-Aktualisierung bei Abweichungen");
{
  const basePlan = a;
  const pathBoughtStatus = core.applyStatus({}, "saab_jas39a", 2).status;
  const pathBought = core.solve(pathBoughtStatus, "saab_jas39e", "rp");
  planOk(
    "Zielpfad-Kauf: Plan wird kürzer",
    pathBought.plan.length < basePlan.plan.length,
    `${pathBought.plan.length} < ${basePlan.plan.length}`
  );
  planEqNum("Zielpfad-Kauf: Rest-RP", pathBought.total.rp, 1952900);
  planEqNum("Zielpfad-Kauf: Rest-SL", pathBought.total.sl, 6178200);
  planEq("Zielpfad-Kauf: Gates erfüllt", pathBought.gatesMet, 8);
  planOk(
    "Zielpfad-Kauf: Ziel bleibt im Restplan",
    pathBought.plan.some((entry) => entry.isTarget && entry.id === "saab_jas39e"),
    "JAS39E weiterhin Ziel"
  );
  planOk(
    "Zielpfad-Kauf: JAS39A nicht mehr im Restplan",
    !planIds(pathBought).includes("saab_jas39a"),
    "bereits gekauft"
  );
  const pathInfo = planCardInfo(pathBought, "saab_jas39e", pathBoughtStatus, core.byId);
  planEqNum("Zielpfad-Kauf: Karten-RP = Solver", pathInfo.total.rp, pathBought.total.rp);
  planEqNum("Zielpfad-Kauf: Karten-SL = Solver", pathInfo.total.sl, pathBought.total.sl);
  planOk(
    "Zielpfad-Kauf: JAS39A als erledigter Pfad",
    pathInfo.nodes.saab_jas39a &&
      pathInfo.nodes.saab_jas39a.done === true &&
      pathInfo.nodes.saab_jas39a.step === null,
    JSON.stringify(pathInfo.nodes.saab_jas39a)
  );
  planEq("Zielpfad-Kauf: keine Off-Plan-Einträge", Object.keys(pathInfo.offPlan).length, 0);

  const pathResearchedStatus = core.applyStatus({}, "saab_jas39a", 1).status;
  const pathResearched = core.solve(pathResearchedStatus, "saab_jas39e", "rp");
  planEq("Zielpfad-Forschung: Plan-Länge unverändert", pathResearched.plan.length, 39);
  planEqNum("Zielpfad-Forschung: Rest-RP", pathResearched.total.rp, 1952900);
  planEqNum("Zielpfad-Forschung: Rest-SL", pathResearched.total.sl, 10836200);
  const researchedEntry = pathResearched.plan.find((entry) => entry.id === "saab_jas39a");
  planOk(
    "Zielpfad-Forschung: JAS39A bleibt als Kauf im Plan",
    !!researchedEntry && researchedEntry.was === 1 && researchedEntry.rp === 0,
    JSON.stringify(researchedEntry)
  );

  const plannedGateStatus = core.applyStatus({}, "saab_b17b", 2).status;
  const plannedGate = core.solve(plannedGateStatus, "saab_jas39e", "rp");
  planOk(
    "Geplantes Gate gekauft: Gate verschwindet aus dem Plan",
    !planIds(plannedGate).includes("saab_b17b"),
    "B17B bereits gekauft"
  );
  planEqNum("Geplantes Gate gekauft: Rest-RP", plannedGate.total.rp, 3634100);
  planEqNum("Geplantes Gate gekauft: Rest-SL", plannedGate.total.sl, 10833400);
  planEq("Geplantes Gate gekauft: Gates erfüllt", plannedGate.gatesMet, 8);
  planEq("Geplantes Gate gekauft: Gate I zählt Besitz", plannedGate.gates[0].current, 2);
  planEq("Geplantes Gate gekauft: Gate I Plan-Zuwachs", plannedGate.gates[0].added, 4);
  const plannedGateInfo = planCardInfo(plannedGate, "saab_jas39e", plannedGateStatus, core.byId);
  planOk(
    "Geplantes Gate gekauft: als Off-Plan mit Gate-Wirkung markiert",
    plannedGateInfo.offPlan.saab_b17b &&
      plannedGateInfo.offPlan.saab_b17b.state === 2 &&
      plannedGateInfo.offPlan.saab_b17b.gateUseful === true &&
      plannedGateInfo.offPlan.saab_b17b.reason === "owned-gate",
    JSON.stringify(plannedGateInfo.offPlan.saab_b17b)
  );
  planOk(
    "Geplantes Gate gekauft: keine Plan-Rolle mehr",
    plannedGateInfo.nodes.saab_b17b === undefined,
    "nur offPlan, nicht nodes"
  );

  const altGateStatus = core.applyStatus(pathBoughtStatus, "fokker_d21_serie3_finland", 2).status;
  const altGate = core.solve(altGateStatus, "saab_jas39e", "rp");
  planOk(
    "Alternatives Gate gekauft: Plan wird kürzer",
    altGate.plan.length < pathBought.plan.length,
    `${altGate.plan.length} < ${pathBought.plan.length}`
  );
  planOk(
    "Alternatives Gate gekauft: altes Gate B17B entfällt",
    !planIds(altGate).includes("saab_b17b"),
    "B17B nicht mehr nötig"
  );
  planOk(
    "Alternatives Gate gekauft: Fokker nicht im Restplan",
    !planIds(altGate).includes("fokker_d21_serie3_finland"),
    "bereits gekauft"
  );
  planEqNum("Alternatives Gate gekauft: Rest-RP", altGate.total.rp, 1948900);
  planEqNum("Alternatives Gate gekauft: Rest-SL", altGate.total.sl, 6176100);
  planEq("Alternatives Gate gekauft: Gates erfüllt", altGate.gatesMet, 8);
  planEq("Alternatives Gate gekauft: Gate I zählt Besitz", altGate.gates[0].current, 1);
  planEq("Alternatives Gate gekauft: Gate I Plan-Zuwachs", altGate.gates[0].added, 5);
  const altGateInfo = planCardInfo(altGate, "saab_jas39e", altGateStatus, core.byId);
  planOk(
    "Alternatives Gate gekauft: Off-Plan als Gate gezählt",
    altGateInfo.offPlan.fokker_d21_serie3_finland &&
      altGateInfo.offPlan.fokker_d21_serie3_finland.gateUseful === true &&
      altGateInfo.offPlan.fokker_d21_serie3_finland.gateRank === 1,
    JSON.stringify(altGateInfo.offPlan.fokker_d21_serie3_finland)
  );

  const noopStatus = core.applyStatus(altGateStatus, "saab_j21a_2", 1).status;
  const noop = core.solve(noopStatus, "saab_jas39e", "rp");
  deepEq("Irrelevante Forschung: Plan bleibt gleich", planIds(noop), planIds(altGate));
  planEqNum("Irrelevante Forschung: Rest-RP unverändert", noop.total.rp, altGate.total.rp);
  planEqNum("Irrelevante Forschung: Rest-SL unverändert", noop.total.sl, altGate.total.sl);
  const noopInfo = planCardInfo(noop, "saab_jas39e", noopStatus, core.byId);
  planOk(
    "Irrelevante Forschung: als Off-Plan markiert",
    noopInfo.offPlan.saab_j21a_2 &&
      noopInfo.offPlan.saab_j21a_2.state === 1 &&
      noopInfo.offPlan.saab_j21a_2.gateUseful === false &&
      noopInfo.offPlan.saab_j21a_2.reason === "researched",
    JSON.stringify(noopInfo.offPlan.saab_j21a_2)
  );
  planEq("Irrelevante Forschung: Off-Plan-Zähler", noopInfo.counts.offPlan, 2);

  const noopBoughtStatus = core.applyStatus(altGateStatus, "saab_j21a_2", 2).status;
  const noopBought = core.solve(noopBoughtStatus, "saab_jas39e", "rp");
  deepEq("Irrelevanter Kauf: Plan bleibt gleich", planIds(noopBought), planIds(altGate));
  const noopBoughtInfo = planCardInfo(noopBought, "saab_jas39e", noopBoughtStatus, core.byId);
  planOk(
    "Irrelevanter Kauf: als Off-Plan ohne Gate-Wirkung markiert",
    noopBoughtInfo.offPlan.saab_j21a_2 &&
      noopBoughtInfo.offPlan.saab_j21a_2.state === 2 &&
      noopBoughtInfo.offPlan.saab_j21a_2.gateUseful === false &&
      noopBoughtInfo.offPlan.saab_j21a_2.reason === "owned",
    JSON.stringify(noopBoughtInfo.offPlan.saab_j21a_2)
  );

  const infoWithoutLookup = planCardInfo(altGate, "saab_jas39e", altGateStatus);
  planEq(
    "Off-Plan ohne Knoten-Lookup bleibt leer (API-kompatibel)",
    Object.keys(infoWithoutLookup.offPlan).length,
    0
  );

  const slPlan = core.solve({}, "saab_jas39e", "sl");
  planOk(
    "Objective-Wechsel: Min. RP und Min. SL wählen andere Pläne",
    planIds(slPlan).join(",") !== planIds(basePlan).join(","),
    "Plan unterscheidet sich"
  );
  planEqNum("Objective-Wechsel: Min. SL Rest-RP", slPlan.total.rp, 3650000);
  planEqNum("Objective-Wechsel: Min. SL Rest-SL", slPlan.total.sl, 10807200);
  planEq("Objective-Wechsel: Min. SL Gates erfüllt", slPlan.gatesMet, 8);
}

/* ---------- multi-target union ---------- */
console.log("\nMehrere Ziele (solveMany)");
let multiChecks = 0;
let multiFailures = 0;

function multiOk(name, condition, detail) {
  if (!checkSelected("multi", name)) return;
  multiChecks += 1;
  if (condition) {
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    multiFailures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function multiEq(name, actual, expected) {
  multiOk(name, actual === expected, `${actual} === ${expected}`);
}

function multiEqNum(name, actual, expected) {
  multiOk(name, actual === expected, `${num(actual)} === ${num(expected)}`);
}

function assertMultiPlanPrefixClosed(name, result, initialStatus) {
  const planSet = new Set(planIds(result));
  let bad = null;
  for (const entry of result.plan) {
    for (const parentId of entry.node.prereq) {
      const lvl = initialStatus[parentId] || 0;
      if (lvl !== 2 && !planSet.has(parentId)) {
        bad = `${entry.node.name} requires ${parentId} (status ${lvl}, not in plan)`;
        break;
      }
    }
    if (bad) break;
  }
  multiOk(name, !bad, bad || "jeder Plan-Knoten hat gekaufte oder mitgeplante Vorgänger");
}

const multiIds = ["saab_jas39e", "saab_105g"];
const singleMany = core.solveMany({}, ["saab_jas39e"], "rp");
multiEq("Ein Ziel: Plan-Länge = solve()", singleMany.plan.length, a.plan.length);
multiEqNum("Ein Ziel: RP = solve()", singleMany.total.rp, a.total.rp);
multiEqNum("Ein Ziel: SL = solve()", singleMany.total.sl, a.total.sl);
multiEq("Ein Ziel: Gates = solve()", singleMany.gatesMet, a.gatesMet);
multiEq("Ein Ziel: kein someOwned", singleMany.someOwned, false);

const multiA = core.solve({}, "saab_jas39e", "rp");
const multiB = core.solve({}, "saab_105g", "rp");
const unionMap = new Map();
for (const entry of [...multiA.plan, ...multiB.plan]) {
  if (!unionMap.has(entry.id)) unionMap.set(entry.id, entry);
}
const unionEntries = [...unionMap.values()];
const unionRp = unionEntries.reduce((sum, entry) => sum + entry.rp, 0);
const unionSl = unionEntries.reduce((sum, entry) => sum + entry.sl, 0);
const multi = core.solveMany({}, multiIds, "rp");
multiEq("Zwei Ziele: beide erkannt", multi.targets.length, 2);
multiEq("Zwei Ziele: Plan-Länge = Union", multi.plan.length, unionEntries.length);
multiEq("Zwei Ziele: keine doppelten Plan-Knoten", new Set(planIds(multi)).size, multi.plan.length);
multiEqNum("Zwei Ziele: RP = Union ohne Doppelzählung", multi.total.rp, unionRp);
multiEqNum("Zwei Ziele: SL = Union ohne Doppelzählung", multi.total.sl, unionSl);
multiOk(
  "Zwei Ziele: kombiniert günstiger als Einzelpläne addiert",
  multi.total.rp < multiA.total.rp + multiB.total.rp,
  `${num(multi.total.rp)} < ${num(multiA.total.rp + multiB.total.rp)}`
);
multiEq("Zwei Ziele: Gates erfüllt", multi.gatesMet, multi.gatesRequired);
multiEq("Zwei Ziele: 8 Gates benötigt", multi.gatesRequired, 8);
multiEq("Zwei Ziele: beide Ziele im Plan", multi.plan.filter((entry) => entry.isTarget).length, 2);
multiEq("Zwei Ziele: per-Ziel-Ergebnisse", multi.targetResults.length, 2);
multiEqNum("Zwei Ziele: Ziel 1 Einzel-RP", multi.targetResults[0].total.rp, multiA.total.rp);
multiEqNum("Zwei Ziele: Ziel 2 Einzel-RP", multi.targetResults[1].total.rp, multiB.total.rp);
multiEq("Zwei Ziele: Zielpfad ist Union", multi.targetPath.size, new Set([...multiA.targetPath, ...multiB.targetPath]).size);
multiEq("Zwei Ziele: kein Ziel gekauft", multi.someOwned, false);
multiEq("Zwei Ziele: nicht alles gekauft", multi.alreadyOwned, false);
multiEq(
  "Zwei Ziele: Rang-Summen = Plan-Länge",
  multi.byRank.reduce((sum, rank) => sum + rank.count, 0),
  multi.plan.length
);
multiOk(
  "Zwei Ziele: Gates zählen jeden Knoten einmal",
  multi.byRank.every((rank) => rank.count <= multi.plan.length) &&
    new Set(planIds(multi)).size === multi.plan.length,
  "eindeutige Plan-IDs"
);
assertMultiPlanPrefixClosed("Zwei Ziele: Plan präfix-geschlossen", multi, {});
multiOk(
  "Zwei Ziele: Union-RP = Summe der Plan-Karten",
  multi.plan.reduce((sum, entry) => sum + entry.rp, 0) === multi.total.rp &&
    multi.plan.reduce((sum, entry) => sum + entry.sl, 0) === multi.total.sl,
  `${num(multi.total.rp)} RP / ${num(multi.total.sl)} SL`
);

const multiInfo = planCardInfo(multi, multiIds, {});
multiOk("Karten: aktiv mit zwei Zielen", multiInfo.active && multiInfo.targetIds.length === 2, multiInfo.reason || "aktiv");
multiEq("Karten: genau zwei Ziel-Rollen", multiInfo.counts.target, 2);
multiEqNum("Karten: Gesamt-RP = Solver", multiInfo.total.rp, multi.total.rp);
multiEqNum("Karten: Gesamt-SL = Solver", multiInfo.total.sl, multi.total.sl);
multiOk(
  "Karten: Summe der Restkosten = Plan",
  Object.values(multiInfo.nodes).reduce((sum, node) => sum + node.restRp, 0) === multi.total.rp &&
    Object.values(multiInfo.nodes).reduce((sum, node) => sum + node.restSl, 0) === multi.total.sl,
  "keine Doppelzählung auf Karten"
);

const jasBoughtStatus = core.applyStatus({}, "saab_jas39e", 2).status;
const someOwned = core.solveMany(jasBoughtStatus, multiIds, "rp");
multiEq("Teils gekauft: nicht alreadyOwned", someOwned.alreadyOwned, false);
multiEq("Teils gekauft: someOwned", someOwned.someOwned, true);
multiEq("Teils gekauft: Ziel 1 im Besitz", someOwned.targetResults[0].alreadyOwned, true);
multiEq("Teils gekauft: Ziel 2 offen", someOwned.targetResults[1].alreadyOwned, false);
multiEq("Teils gekauft: Gates nur für offenes Ziel erfüllt", someOwned.gatesMet, someOwned.gatesRequired);
multiEq("Teils gekauft: 4 Gates für Rang V", someOwned.gatesRequired, 4);
multiOk(
  "Teils gekauft: Restplan nur für offenes Ziel",
  someOwned.plan.some((entry) => entry.isTarget && entry.id === "saab_105g") &&
    !someOwned.plan.some((entry) => entry.id === "saab_jas39e"),
  `${someOwned.plan.length} Fahrzeuge`
);
multiOk(
  "Teils gekauft: Restkosten kleiner als frischer Plan",
  someOwned.total.rp > 0 && someOwned.total.rp < multi.total.rp,
  `${num(someOwned.total.rp)} < ${num(multi.total.rp)}`
);
const someInfo = planCardInfo(someOwned, multiIds, jasBoughtStatus);
multiEq("Teils gekauft: Karten aktiv", someInfo.active, true);
multiEq("Teils gekauft: nicht targetOwned", someInfo.targetOwned, false);
multiEq("Teils gekauft: nur offenes Ziel als Zielrolle", someInfo.counts.target, 1);
multiOk(
  "Teils gekauft: gekauftes Ziel ohne Restknoten",
  someInfo.nodes.saab_jas39e === undefined && someInfo.nodes.saab_105g?.role === "target",
  JSON.stringify(someInfo.nodes.saab_105g)
);
multiEqNum("Teils gekauft: Karten-RP = Solver", someInfo.total.rp, someOwned.total.rp);

const allBoughtStatus = core.applyStatus(jasBoughtStatus, "saab_105g", 2).status;
const allBought = core.solveMany(allBoughtStatus, multiIds, "rp");
multiEq("Alle gekauft: alreadyOwned", allBought.alreadyOwned, true);
multiEq("Alle gekauft: Plan-Länge 0", allBought.plan.length, 0);
multiEqNum("Alle gekauft: RP 0", allBought.total.rp, 0);
multiEqNum("Alle gekauft: SL 0", allBought.total.sl, 0);
multiEq("Alle gekauft: keine Gates nötig", allBought.gatesRequired, 0);
multiEq("Alle gekauft: Gates erfüllt", allBought.gatesMet, 0);
multiEq("Alle gekauft: beide Ziel-Ergebnisse im Besitz", allBought.targetResults.filter((r) => r.alreadyOwned).length, 2);
const allInfo = planCardInfo(allBought, multiIds, allBoughtStatus);
multiOk(
  "Alle gekauft: keine Kartenrollen",
  allInfo.active === false && allInfo.targetOwned === true && Object.keys(allInfo.nodes).length === 0,
  allInfo.reason || "keine"
);

const multiSl = core.solveMany({}, multiIds, "sl");
multiEq("Min. SL: Gates erfüllt", multiSl.gatesMet, multiSl.gatesRequired);
multiOk("Min. SL: nicht mehr SL als Min. RP", multiSl.total.sl <= multi.total.sl, `${num(multiSl.total.sl)} <= ${num(multi.total.sl)}`);
multiEq("Min. SL: keine doppelten Plan-Knoten", new Set(planIds(multiSl)).size, multiSl.plan.length);
multiEq("Min. SL: beide Ziele im Plan", multiSl.plan.filter((entry) => entry.isTarget).length, 2);
assertMultiPlanPrefixClosed("Min. SL: Plan präfix-geschlossen", multiSl, {});

const noTargetMany = core.solveMany({}, [], "rp");
multiEq("Keine Ziele: unknown-target", noTargetMany.error, "unknown-target");
multiEq("Keine Ziele: leerer Plan", noTargetMany.plan.length, 0);

/* ---------- share link payloads (old and new) ---------- */
console.log("\nShare-Link alt/neu");
const shareV3 = {
  v: 3,
  tree: "sweden:aviation",
  t: "saab_jas39e",
  o: "sl",
  trees: {
    "sweden:aviation": { ids: ["saab_jas39e", "saab_105g"], t: "saab_jas39e", o: "sl", r: 2 },
  },
  c: 1,
  s: { gladiator_j8a: 2 },
};
const decodedV3 = coreLib.decodeShare(coreLib.encodeShare(shareV3));
const shareTargetsV3 = coreLib.payloadTargets(decodedV3);
multiEq("Share v3: beide Ziele", shareTargetsV3["sweden:aviation"].ids.join(","), "saab_jas39e,saab_105g");
multiEq("Share v3: Optimierung", shareTargetsV3["sweden:aviation"].objective, "sl");
multiEq("Share v3: Startrang r", shareTargetsV3["sweden:aviation"].startRank, 2);
multiEq("Share v3: Crew", decodedV3.c, 1);
multiEq("Share v3: Status", decodedV3.s.gladiator_j8a, 2);
const shareV2 = { v: 2, tree: "sweden:aviation", t: "saab_j35d", o: "rp", r: 3, trees: { "sweden:aviation": { t: "saab_j35d", o: "rp", r: 3 } } };
const shareTargetsV2 = coreLib.payloadTargets(coreLib.decodeShare(coreLib.encodeShare(shareV2)));
multiEq("Share v2: altes Einzelziel", shareTargetsV2["sweden:aviation"].ids.join(","), "saab_j35d");
multiEq("Share v2: Startrang r", shareTargetsV2["sweden:aviation"].startRank, 3);
const shareV1 = coreLib.payloadTargets({ v: 1, t: "j6b", o: "sl", r: 2 });
multiEq("Share v1: Schweden-Ziel", shareV1["sweden:aviation"].ids.join(","), "j6b");
multiEq("Share v1: Optimierung", shareV1["sweden:aviation"].objective, "sl");
multiEq("Share v1: Startrang r", shareV1["sweden:aviation"].startRank, 2);
const shareV1Export = coreLib.payloadTargets({ v: 1, t: "j6b", o: "sl", startRank: 3 });
multiEq("Share v1: Startrang startRank", shareV1Export["sweden:aviation"].startRank, 3);
const foreignRanks = coreLib.payloadTargets({
  trees: {
    "usa:aviation": { ids: ["f_15ex"], o: "rp", r: 3 },
    "israel:aviation": { targetIds: ["saab_jas39e"], startRank: 5 },
  },
});
multiEq("Payload: fremder Baum Startrang r", foreignRanks["usa:aviation"].startRank, 3);
multiEq("Payload: Export-Startrang startRank", foreignRanks["israel:aviation"].startRank, 5);

/* Length and validation budget: a link must stay well below common URL limits
   (8 KiB) even for every tree, and corrupt payloads must be rejected. */
{
  const allTreesShare = { v: 3, tree: "sweden:aviation", trees: {}, c: 1, s: {} };
  for (const [nation, types] of Object.entries(TREES)) {
    for (const [typeKey, tree] of Object.entries(types)) {
      const key = `${nation}:${typeKey}`;
      allTreesShare.trees[key] = { ids: [tree.targetDefault], o: "rp" };
      allTreesShare.s[tree.targetDefault] = 2;
      const first = tree.segments[0] && tree.segments[0].main[0];
      if (first && first.id) allTreesShare.s[first.id] = 1;
    }
  }
  const encoded = coreLib.encodeShare(allTreesShare);
  multiOk(
    "Share-Link: alle 44 Bäume bleiben unter 8 KiB",
    encoded.length < 8192,
    `${encoded.length} Zeichen`
  );
  multiOk(
    "Share-Link: base64url ohne Sonderzeichen",
    /^[A-Za-z0-9_-]+$/.test(encoded),
    `${encoded.slice(0, 24)}…`
  );
  const decodedAll = coreLib.decodeShare(encoded);
  multiOk(
    "Share-Link: kein Preis/Rang-Herkunft/Sprache im Payload",
    !/price|rankSource|sourceCommit|"sl"|lang/i.test(JSON.stringify(decodedAll)),
    `${Object.keys(decodedAll).join(",")}`
  );
  const rejects = (value) => {
    try {
      coreLib.decodeShare(value);
      return false;
    } catch (err) {
      return true;
    }
  };
  multiOk(
    "Share-Link: kaputte Base64 wird abgelehnt",
    rejects("!!!not-base64!!!"),
    "decodeShare wirft"
  );
  multiOk(
    "Share-Link: Nicht-JSON wird abgelehnt",
    rejects(Buffer.from("not json", "utf8").toString("base64url")),
    "decodeShare wirft"
  );
  const dirty = coreLib.payloadTargets({
    trees: {
      "sweden:aviation": { ids: ["saab_jas39e", 1, null, "", {}], o: "sl" },
      "usa:aviation": "not an object",
    },
  });
  multiOk(
    "Share-Link: ungültige IDs/Tree-Werte werden verworfen",
    dirty["sweden:aviation"].ids.join(",") === "saab_jas39e" &&
      dirty["sweden:aviation"].objective === "sl" &&
      !("usa:aviation" in dirty),
    JSON.stringify(dirty)
  );

  /* Old v3 links are plain base64url JSON and must stay readable without any
     tree context; new links use the compact "4." wire format when tree data
     is supplied and stay far below the 8 KiB URL budget. */
  const legacyV3 = Buffer.from(JSON.stringify(shareV3), "utf8").toString("base64url");
  const legacyDecoded = coreLib.decodeShare(legacyV3);
  multiOk(
    "Share-Legacy: fixer v3-Link (base64url JSON) bleibt dekodierbar",
    coreLib.payloadTargets(legacyDecoded)["sweden:aviation"].ids.join(",") === "saab_jas39e,saab_105g" &&
      legacyDecoded.s.gladiator_j8a === 2 &&
      legacyDecoded.c === 1 &&
      !legacyV3.startsWith("4."),
    `${legacyV3.length} Zeichen`
  );
  const compactV3 = coreLib.encodeShare(shareV3, { trees: TREES });
  const compactDecoded = coreLib.decodeShare(compactV3, { trees: TREES });
  multiOk(
    "Share v4: kompakter Link beginnt mit 4. und ist deutlich kürzer",
    /^4\.[A-Za-z0-9_-]+$/.test(compactV3) &&
      compactV3.length < legacyV3.length / 2 &&
      !/lang=|wt-lang/i.test(compactV3),
    `${legacyV3.length} -> ${compactV3.length} Zeichen`
  );
  multiOk(
    "Share v4: Ziele, Optimierung, Startrang, Crew und Status erhalten",
    coreLib.payloadTargets(compactDecoded)["sweden:aviation"].ids.join(",") === "saab_jas39e,saab_105g" &&
      coreLib.payloadTargets(compactDecoded)["sweden:aviation"].objective === "sl" &&
      coreLib.payloadTargets(compactDecoded)["sweden:aviation"].startRank === 2 &&
      compactDecoded.tree === "sweden:aviation" &&
      compactDecoded.t === "saab_jas39e" &&
      compactDecoded.o === "sl" &&
      compactDecoded.c === 1 &&
      compactDecoded.s.gladiator_j8a === 2,
    JSON.stringify(compactDecoded)
  );
  multiOk(
    "Share v4: Neukodierung des dekodierten Links ist stabil",
    coreLib.encodeShare(compactDecoded, { trees: TREES }) === compactV3,
    `${compactV3.length} Zeichen`
  );

  const first400 = [];
  for (const [nation, types] of Object.entries(TREES)) {
    for (const [typeKey, tree] of Object.entries(types)) {
      for (const segment of tree.segments) {
        for (const node of [...(segment.main || []), ...(segment.optional || [])]) {
          if (first400.length < 400 && node && node.id) first400.push(node.id);
        }
      }
    }
  }
  const status400 = {};
  first400.forEach((id, index) => {
    status400[id] = (index % 2) + 1;
  });
  const share400 = {
    v: 3,
    tree: "usa:aviation",
    t: first400[0],
    o: "rp",
    r: 1,
    trees: { "usa:aviation": { ids: first400.slice(0, 4), o: "rp", r: 1 } },
    c: 0,
    s: status400,
  };
  const legacy400 = coreLib.encodeShare(share400);
  const compact400 = coreLib.encodeShare(share400, { trees: TREES });
  const decoded400 = coreLib.decodeShare(compact400, { trees: TREES });
  multiOk(
    "Share v4: 400 Fahrzeuge (auch nicht-Prefix-Status) kompakt",
    compact400.startsWith("4.") &&
      compact400.length < 2048 &&
      compact400.length < legacy400.length / 5 &&
      JSON.stringify(Object.entries(decoded400.s).sort()) ===
        JSON.stringify(Object.entries(status400).sort()),
    `${legacy400.length} -> ${compact400.length} Zeichen`
  );

  const fullShare = {
    v: 3,
    tree: "usa:aviation",
    t: TREES.usa.aviation.targetDefault,
    o: "rp",
    r: 1,
    trees: {},
    c: 0,
    s: {},
  };
  for (const [nation, types] of Object.entries(TREES)) {
    for (const [typeKey, tree] of Object.entries(types)) {
      const key = `${nation}:${typeKey}`;
      fullShare.trees[key] = { ids: [tree.targetDefault], o: "rp", r: 1 };
      let index = 0;
      for (const segment of tree.segments) {
        for (const node of [...(segment.main || []), ...(segment.optional || [])]) {
          if (node && node.id) fullShare.s[node.id] = (index++ % 2) + 1;
        }
      }
      for (const extra of tree.extras || []) {
        if (extra && extra.id) fullShare.s[extra.id] = (index++ % 2) + 1;
      }
    }
  }
  const legacyFull = coreLib.encodeShare(fullShare);
  const compactFull = coreLib.encodeShare(fullShare, { trees: TREES });
  const decodedFull = coreLib.decodeShare(compactFull, { trees: TREES });
  multiOk(
    "Share v4: alle 44 Bäume + 3.384 Status-IDs bleiben unter 8 KiB",
    compactFull.startsWith("4.") &&
      compactFull.length < 8192 &&
      compactFull.length < legacyFull.length / 10,
    `${legacyFull.length} -> ${compactFull.length} Zeichen`
  );
  multiOk(
    "Share v4: kompletter Status inkl. optionaler Knoten/Extras rundreist",
    JSON.stringify(Object.entries(decodedFull.s).sort()) ===
      JSON.stringify(Object.entries(fullShare.s).sort()) &&
      Object.keys(decodedFull.trees).length === 44,
    `${Object.keys(decodedFull.s).length} Status-IDs / ${Object.keys(decodedFull.trees).length} Bäume`
  );
  const manyTargets = { ...fullShare, trees: {} };
  let targetBudget = 0;
  for (const [nation, types] of Object.entries(TREES)) {
    for (const [typeKey, tree] of Object.entries(types)) {
      if (targetBudget >= 128) break;
      const ids = [];
      for (const segment of tree.segments) {
        for (const node of segment.main || []) {
          if (ids.length < 3 && targetBudget < 128 && node && node.id) {
            ids.push(node.id);
            targetBudget += 1;
          }
        }
        if (ids.length >= 3) break;
      }
      if (ids.length) manyTargets.trees[`${nation}:${typeKey}`] = { ids, o: "rp", r: 1 };
    }
  }
  const compactMany = coreLib.encodeShare(manyTargets, { trees: TREES });
  const decodedMany = coreLib.decodeShare(compactMany, { trees: TREES });
  const decodedTargetCount = Object.values(decodedMany.trees).reduce(
    (sum, entry) => sum + entry.ids.length,
    0
  );
  multiOk(
    "Share v4: 128 Ziele + voller Status bleiben unter 8 KiB",
    compactMany.startsWith("4.") &&
      compactMany.length < 8192 &&
      decodedTargetCount === 128,
    `${compactMany.length} Zeichen / ${decodedTargetCount} Ziele`
  );

  const rejectsCompact = (value, options) => {
    try {
      coreLib.decodeShare(value, options);
      return false;
    } catch (err) {
      return true;
    }
  };
  multiOk(
    "Share v4: kaputte/abgeschnittene 4.-Links werden abgelehnt",
    rejectsCompact("4.!!!", { trees: TREES }) &&
      rejectsCompact("4.AAAA", { trees: TREES }) &&
      rejectsCompact("4.AQ", { trees: TREES }) &&
      rejectsCompact("4.", { trees: TREES }),
    "decodeShare wirft bei kaputter Kompaktform"
  );
  multiOk(
    "Share v4: Kompaktlink ohne Baumdaten wird abgelehnt",
    rejectsCompact(compactV3),
    "decodeShare braucht { trees } für 4."
  );
  const unknownStatusShare = { ...shareV3, s: { gladiator_j8a: 2, no_such_vehicle_id: 1 } };
  const fallbackShare = coreLib.encodeShare(unknownStatusShare, { trees: TREES });
  multiOk(
    "Share: unbekannte Status-ID fällt sauber auf das alte Format zurück",
    !fallbackShare.startsWith("4.") &&
      coreLib.decodeShare(fallbackShare).s.no_such_vehicle_id === 1,
    `${fallbackShare.length} Zeichen`
  );
  const hugeRankShare = {
    v: 3,
    tree: "sweden:aviation",
    t: "saab_jas39e",
    r: 1e300,
    trees: { "sweden:aviation": { ids: ["saab_jas39e"], o: "rp", r: 2 } },
    s: {},
  };
  const hugeRankLink = coreLib.encodeShare(hugeRankShare, { trees: TREES });
  let hugeRankDecoded = null;
  try {
    hugeRankDecoded = coreLib.decodeShare(hugeRankLink);
  } catch (err) {
    hugeRankDecoded = null;
  }
  multiOk(
    "Share: r:1e300 (Varint-Limit) faellt auf Legacy-JSON zurueck und dekodiert",
    !hugeRankLink.startsWith("4.") &&
      !!hugeRankDecoded &&
      hugeRankDecoded.r === 1e300 &&
      hugeRankDecoded.trees["sweden:aviation"].r === 2,
    `${hugeRankLink.length} Zeichen`
  );
  const longKey = "k".repeat(5000);
  const longKeyShare = {
    v: 3,
    tree: "sweden:aviation",
    t: "saab_jas39e",
    trees: {
      "sweden:aviation": { ids: ["saab_jas39e"], o: "rp" },
      [longKey]: { ids: [], o: "rp" },
    },
    s: {},
  };
  const longKeyLink = coreLib.encodeShare(longKeyShare, { trees: TREES });
  let longKeyDecoded = null;
  try {
    longKeyDecoded = coreLib.decodeShare(longKeyLink);
  } catch (err) {
    longKeyDecoded = null;
  }
  multiOk(
    "Share: 5000-Zeichen-Tree-Key (String-Limit 4096) faellt auf Legacy zurueck und dekodiert",
    !longKeyLink.startsWith("4.") &&
      !!longKeyDecoded &&
      Object.prototype.hasOwnProperty.call(longKeyDecoded.trees, longKey),
    `${longKeyLink.length} Zeichen`
  );
  const legacyFullLength = legacyFull.length;
  let legacyFullDecoded = null;
  try {
    legacyFullDecoded = coreLib.decodeShare(legacyFull);
  } catch (err) {
    legacyFullDecoded = null;
  }
  multiOk(
    "Share-Legacy: voller historischer Link (~92 KiB) bleibt dekodierbar und unter dem 256-KiB-Cap",
    !!legacyFullDecoded &&
      legacyFullLength > 64 * 1024 &&
      legacyFullLength < 256 * 1024 &&
      Object.keys(legacyFullDecoded.s).length === Object.keys(fullShare.s).length,
    `${legacyFullLength} Zeichen`
  );
  const oversizedLegacy = "A".repeat(256 * 1024 + 16);
  const oversizedStart = Date.now();
  let oversizedLegacyError = null;
  try {
    coreLib.decodeShare(oversizedLegacy);
  } catch (err) {
    oversizedLegacyError = err && err.message ? err.message : String(err);
  }
  const oversizedElapsed = Date.now() - oversizedStart;
  multiOk(
    "Share-Legacy: übergroßer alter Link wird vor Base64/JSON abgelehnt",
    /legacy payload too large/i.test(oversizedLegacyError || "") && oversizedElapsed < 250,
    `${oversizedElapsed} ms · ${oversizedLegacyError || "nicht abgelehnt"}`
  );
  const prototypeTargets = coreLib.payloadTargets(
    JSON.parse('{"trees":{"__proto__":{"sweden:aviation":{"ids":["saab_jas39e"],"o":"sl"}}}}')
  );
  multiOk(
    "Share-Legacy: __proto__-Tree-Key verändert den Ergebnis-Prototyp nicht",
    Object.keys(prototypeTargets).join(",") === "__proto__" &&
      !("sweden:aviation" in prototypeTargets) &&
      Object.keys(coreLib.payloadTargets({ t: "j6b" })).join(",") === "sweden:aviation",
    JSON.stringify(Object.keys(prototypeTargets))
  );
  const treeShareSource = fs.readFileSync(path.join(ROOT, "tree.js"), "utf8");
  const nginxShareSource = fs.readFileSync(path.join(ROOT, "nginx.conf"), "utf8");
  multiOk(
    "Share-Validierung: applyPayload kappt Gesamtziele und boot fällt aufs lokale Profil zurück",
    /Array\.isArray\(loaded\)/.test(treeShareSource) &&
      /validKeys\.length && !hasKnownStatus/.test(treeShareSource) &&
      /MAX_TOTAL_TARGETS - targetTotal/.test(treeShareSource) &&
      /if \(!applied && loaded\.payload\)/.test(treeShareSource),
    "Nicht-Objekt + Gesamtlimit + lokaler Fallback"
  );
  multiOk(
    "Import-Härtung: splitKey nutzt Object.hasOwn, cleanIds Set + Known-ID-Limit, preferredId lehnt Prototyp-Keys ab",
    /Object\.hasOwn\(NATION_LABELS, nation\)/.test(treeShareSource) &&
      /Object\.hasOwn\(TYPE_LABELS, type\)/.test(treeShareSource) &&
      /const seen = new Set\(\)/.test(treeShareSource) &&
      /const importIdLimit = Math\.min\(10000, allNodeIds\.size\)/.test(treeShareSource) &&
      /const ownedSet = new Set\(owned\)/.test(treeShareSource) &&
      /!ownedSet\.has\(id\)/.test(treeShareSource) &&
      /!isUnsafeProfileKey\(preferred\)/.test(treeShareSource),
    "splitKey + Set-Cleanup + preferredId-Guard"
  );
  multiOk(
    "nginx: kein erhöhter Request-Line-Puffer (Share-Links bleiben im URL-Fragment)",
    !/large_client_header_buffers/.test(nginxShareSource),
    "nginx-Defaults statt 4 128k"
  );
}
const apiTargets = coreLib.payloadTargets({
  targets: {
    "sweden:aviation": { targetId: "saab_jas39e", targetIds: ["saab_jas39e", "saab_105g"], objective: "rp" },
  },
  targetId: "saab_jas39e",
  targetIds: ["saab_jas39e", "saab_105g"],
});
multiEq("API: Zielliste hat Vorrang", apiTargets["sweden:aviation"].ids.join(","), "saab_jas39e,saab_105g");
const emptyTargets = coreLib.payloadTargets({ targets: { "sweden:aviation": { targetIds: [], objective: "rp" } } });
multiEq("API: explizit leere Zielliste bleibt leer", emptyTargets["sweden:aviation"].ids.length, 0);
multiEq("API: leere top-level targetIds erzeugt keinen Eintrag", Object.keys(coreLib.payloadTargets({ targets: {}, targetIds: [] })).length, 0);
multiEq("targetIdsFromValue: ids", coreLib.targetIdsFromValue({ ids: ["a", "b"] }).join(","), "a,b");
multiEq("targetIdsFromValue: targetIds", coreLib.targetIdsFromValue({ targetIds: ["a"] }).join(","), "a");
multiEq("targetIdsFromValue: t", coreLib.targetIdsFromValue({ t: "a" }).join(","), "a");
multiEq("targetIdsFromValue: targetId", coreLib.targetIdsFromValue({ targetId: "a" }).join(","), "a");

/* ---------- premium / event / squadron extras ---------- */
console.log("\nPremium / Event / Staffel (Extras)");
let extraChecks = 0;
let extraFailures = 0;

function extraOk(name, condition, detail) {
  if (!checkSelected("extras", name)) return;
  extraChecks += 1;
  if (condition) {
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    extraFailures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function extraEq(name, actual, expected) {
  extraOk(name, actual === expected, `${actual} === ${expected}`);
}

const SWEDEN = TREES.sweden.aviation;
const swedenExtras = treeExtras(SWEDEN);
const premiumIds = swedenExtras.filter((n) => n.kind === "premium").map((n) => n.id);
const J35XS = "saab_j35xs";
const SQUADRON = "saab_f35_wdns";
const EVENT = "f-5ag_norway";

extraEq("Schweden: 21 Extras", swedenExtras.length, 21);
extraEq(
  "Schweden: 18 Premium / 1 Event / 2 Staffel",
  `${SWEDEN.extraCounts.premium}/${SWEDEN.extraCounts.event}/${SWEDEN.extraCounts.squadron}`,
  "18/1/2"
);
extraOk(
  "Schweden: researchable Invarianten unverändert",
  SWEDEN.fullTree.count === 56 && SWEDEN.fullTree.rp === 6142000 && SWEDEN.fullTree.sl === 18507700,
  JSON.stringify(SWEDEN.fullTree)
);
{
  const j35xs = swedenExtras.find((n) => n.id === J35XS);
  extraOk(
    "Premium-Preis in GE (J35XS 9.270 GE)",
    j35xs && j35xs.kind === "premium" && j35xs.priceType === "ge" && j35xs.price === 9270,
    j35xs ? `${j35xs.kind}/${j35xs.priceType}/${j35xs.price}` : "fehlt"
  );
  extraOk(
    "Premium ohne Vorstufe, ohne RP/SL",
    j35xs && !("parent" in j35xs) && !("rp" in j35xs) && !("sl" in j35xs) && !("rankSource" in j35xs),
    JSON.stringify({ parent: j35xs && j35xs.parent, rp: j35xs && j35xs.rp, sl: j35xs && j35xs.sl })
  );
  const squadron = swedenExtras.find((n) => n.id === SQUADRON);
  extraOk(
    "Staffel: Preis unbekannt (ohne price-Key), nie GE",
    squadron &&
      squadron.kind === "squadron" &&
      squadron.priceType === "unknown" &&
      !("price" in squadron),
    squadron ? JSON.stringify(squadron) : "fehlt"
  );
  const event = swedenExtras.find((n) => n.id === EVENT);
  extraOk(
    "Event/Marktplatz: Preis unbekannt + Tag",
    event && event.kind === "event" && event.priceType === "unknown",
    event ? JSON.stringify({ kind: event.kind, tags: event.tags }) : "fehlt"
  );
}

extraOk("Extras sind keine Segmente", !liveCore.nodes.filter((n) => !n._extra).some((n) => n.id === J35XS));
extraOk(
  "Kern kennt Extras (byId + isExtra)",
  liveCore.byId.has(J35XS) && liveCore.isExtra(J35XS) && !liveCore.isExtra("saab_jas39e")
);

/* owning an extra */
const extraOwned = liveCore.applyStatus({}, J35XS, 2).status;
extraOk(
  "Extra-Kauf setzt keine Vorgänger",
  Object.keys(extraOwned).length === 1 && extraOwned[J35XS] === 2,
  JSON.stringify(extraOwned)
);
extraOk(
  "Extra-Kauf erfüllt kein Rank-Gate",
  liveCore.stats(extraOwned).bought.every((count) => count === 0),
  JSON.stringify(liveCore.stats(extraOwned).bought)
);
extraOk(
  "Extra-Besitz zählt für Gate-Übersicht (Besitz)",
  liveCore.stats(extraOwned).ownedByRank[6] === 1 && liveCore.stats(extraOwned).extraOwned === 1,
  JSON.stringify(liveCore.stats(extraOwned).ownedByRank)
);
{
  const researchedExtra = liveCore.applyStatus({}, J35XS, 1).status;
  extraOk(
    "Extra erforscht bleibt eigener Status",
    researchedExtra[J35XS] === 1 && liveCore.stats(researchedExtra).extraOwned === 1
  );
  const resetExtra = liveCore.applyStatus(extraOwned, J35XS, 0).status;
  extraOk("Extra offen entfernt nur sich selbst", Object.keys(resetExtra).length === 0);
  const plusExtra = liveCore.applyStatus(extraOwned, "saab_jas39e", 2).status;
  extraOk(
    "JAS39E-Kauf lässt Extra-Besitz stehen",
    plusExtra[J35XS] === 2 && plusExtra.saab_jas39e === 2,
    `${Object.keys(plusExtra).length} Knoten`
  );
  const removeJas = liveCore.applyStatus(plusExtra, "saab_jas39e", 0).status;
  extraOk("JAS39E offen lässt Extra-Besitz stehen", removeJas[J35XS] === 2);
}

/* synthetic extras column: an extra rank without any researchable vehicle
   still gets its own column, and rank:null extras stay in withoutRank. */
{
  const synthColumn = coreLib.create({
    segments: [
      {
        line: 0,
        main: [{ id: "col_r1", name: "Column R1", rank: 1, br: "1.0", rp: 0, sl: 0, train: 0 }],
        optional: [],
      },
    ],
    rankRequirements: [1],
    extras: [
      { id: "col_extra_r4", name: "Column Extra R4", kind: "premium", rank: 4, priceType: "ge", price: 500 },
      { id: "col_extra_null", name: "Column Extra Null", kind: "premium", rank: null, priceType: "unknown" },
    ],
  });
  const column = synthColumn.extrasByRankColumn();
  extraOk(
    "Extras-Spalte: Extra-Rang ohne Researchable erhält eine Spalte",
    column.ranks.map((entry) => entry.rank).join(",") === "1,4" &&
      column.ranks.find((entry) => entry.rank === 4).extras.map((n) => n.id).join(",") === "col_extra_r4",
    column.ranks.map((entry) => `${entry.rank}:${entry.extras.length}`).join(",")
  );
  extraOk(
    "Extras-Spalte: rank:null bleibt im withoutRank-Bucket",
    column.withoutRank.map((n) => n.id).join(",") === "col_extra_null",
    column.withoutRank.map((n) => n.id).join(",")
  );
}

/* direct target */
{
  const direct = liveCore.solve({}, J35XS, "rp");
  extraOk(
    "Direktziel: gültiger Plan ohne RP, nur Kauf",
    !direct.error &&
      direct.direct === true &&
      direct.plan.length === 1 &&
      direct.plan[0].id === J35XS &&
      direct.plan[0].extra === true &&
      direct.total.rp === 0 &&
      direct.total.sl === 0 &&
      direct.total.ge === 9270,
    JSON.stringify({ plan: direct.plan.length, total: direct.total })
  );
  extraEq("Direktziel: keine Gates", `0/${direct.gatesRequired}`, "0/0");
  const directOwned = liveCore.solve(extraOwned, J35XS, "rp");
  extraOk(
    "Direktziel im Besitz: 0 Restkosten",
    directOwned.alreadyOwned === true && directOwned.plan.length === 0 && directOwned.total.ge === 0
  );
  const mixed = liveCore.solveMany({}, ["saab_jas39e", J35XS], "rp");
  extraOk(
    "Mix researchable + Extra: RP unverändert, Extra als Direktkauf",
    mixed.total.rp === 3641000 &&
      mixed.total.sl === 10836200 &&
      mixed.total.ge === 9270 &&
      mixed.plan.some((entry) => entry.id === J35XS && entry.extra) &&
      mixed.plan.length === 40,
    JSON.stringify({ rp: mixed.total.rp, sl: mixed.total.sl, ge: mixed.total.ge, plan: mixed.plan.length })
  );
  extraOk(
    "Mix: Extra kauft keinen Zielpfad",
    mixed.plan.filter((entry) => !entry.extra).length === 39,
    `${mixed.plan.filter((entry) => !entry.extra).length} researchable`
  );
  const mixedExtras = liveCore.solveMany({}, [J35XS, SQUADRON], "rp");
  extraOk(
    "Nur Extras: kein RP-Baum im Plan",
    mixedExtras.plan.length === 2 &&
      mixedExtras.plan.every((entry) => entry.extra) &&
      mixedExtras.total.rp === 0 &&
      mixedExtras.gatesMet === 0,
    `${mixedExtras.plan.length} Direktziele`
  );
}

/* plan cards */
{
  const direct = liveCore.solve({}, J35XS, "rp");
  const info = planCardInfo(direct, J35XS, {}, liveCore.byId);
  extraOk(
    "Direktziel-Karte: Rolle target, Rest 0/0",
    info.nodes[J35XS] &&
      info.nodes[J35XS].role === "target" &&
      info.nodes[J35XS].restRp === 0 &&
      info.nodes[J35XS].restSl === 0 &&
      info.nodes[J35XS].extra === true &&
      info.total.ge === 9270,
    JSON.stringify(info.nodes[J35XS])
  );
  const mixed = liveCore.solveMany({}, ["saab_jas39e", J35XS], "rp");
  const mixedInfo = planCardInfo(mixed, ["saab_jas39e", J35XS], {}, liveCore.byId);
  extraOk(
    "Mix-Karten: JAS39E-Ziel 400.000 RP + 1.080.000 SL, Extra 0/0",
    mixedInfo.nodes.saab_jas39e.restRp === 400000 &&
      mixedInfo.nodes.saab_jas39e.restSl === 1080000 &&
      mixedInfo.nodes[J35XS].restRp === 0 &&
      mixedInfo.nodes[J35XS].restSl === 0 &&
      mixedInfo.total.rp === 3641000,
    JSON.stringify({ jas: mixedInfo.total, extra: mixedInfo.nodes[J35XS] })
  );
  extraOk(
    "Mix-Karten: Extra nicht als Gate oder Pfad",
    mixedInfo.counts.gate === 26 && mixedInfo.counts.ready === 0,
    JSON.stringify(mixedInfo.counts)
  );
  const jasOwnedStatus = liveCore.applyStatus(extraOwned, "saab_jas39e", 2).status;
  const jasOwnedPlan = liveCore.solveMany(jasOwnedStatus, ["saab_jas39e"], "rp");
  const offInfo = planCardInfo(jasOwnedPlan, ["saab_jas39e"], jasOwnedStatus, liveCore.byId);
  extraOk(
    "Gekauftes Extra außerhalb des Restplans: offPlan ohne Gate",
    offInfo.offPlan[J35XS] &&
      offInfo.offPlan[J35XS].gateUseful === false &&
      offInfo.offPlan[J35XS].reason === "owned-extra" &&
      offInfo.offPlan[J35XS].extra === true,
    JSON.stringify(offInfo.offPlan[J35XS])
  );
  const onlyExtrasOwned = liveCore.solve(extraOwned, J35XS, "rp");
  const infoOwnedTarget = planCardInfo(onlyExtrasOwned, J35XS, extraOwned, liveCore.byId);
  extraOk(
    "Gekauftes Extra als Ziel: target-owned",
    infoOwnedTarget.active === false && infoOwnedTarget.reason === "target-owned"
  );
  extraOk(
    "Gekauftes Extra als Ziel: nicht als offPlan markiert",
    !infoOwnedTarget.offPlan[J35XS] && infoOwnedTarget.counts.offPlan === 0,
    JSON.stringify(infoOwnedTarget.offPlan)
  );
  const researchedExtraStatus = liveCore.applyStatus({}, J35XS, 1).status;
  const researchedExtraPlan = liveCore.solve(researchedExtraStatus, J35XS, "rp");
  const researchedExtraInfo = planCardInfo(researchedExtraPlan, J35XS, researchedExtraStatus, liveCore.byId);
  extraOk(
    "Erforschtes Extra als Ziel: target-owned, nicht offPlan",
    researchedExtraInfo.targetOwned === true &&
      researchedExtraInfo.active === false &&
      !researchedExtraInfo.offPlan[J35XS],
    JSON.stringify({ reason: researchedExtraInfo.reason, off: researchedExtraInfo.offPlan })
  );
  const mixedOwnedPlan = liveCore.solveMany(extraOwned, ["saab_jas39e", J35XS], "rp");
  const mixedOwnedInfo = planCardInfo(mixedOwnedPlan, ["saab_jas39e", J35XS], extraOwned, liveCore.byId);
  extraOk(
    "Gekauftes Extra in gemischten Zielen: Ziel, nicht offPlan",
    !mixedOwnedInfo.offPlan[J35XS] &&
      mixedOwnedInfo.nodes[J35XS] === undefined &&
      mixedOwnedInfo.nodes.saab_jas39e &&
      mixedOwnedInfo.nodes.saab_jas39e.role === "target",
    JSON.stringify({ nodes: Object.keys(mixedOwnedInfo.nodes), off: Object.keys(mixedOwnedInfo.offPlan) })
  );
}

/* spent overview */
{
  const spentBase = coreLib.computeSpent(TREES, [], []).perTree["sweden:aviation"];
  extraEq("Ausgaben: Extras 0 ohne Besitz", spentBase.extras.owned, 0);
  const spent = coreLib.computeSpent(TREES, [J35XS, SQUADRON, EVENT], []).perTree["sweden:aviation"];
  extraOk(
    "Ausgaben: Extras zählen getrennt mit GE",
    spent.extras.owned === 3 &&
      spent.extras.premium === 1 &&
      spent.extras.squadron === 1 &&
      spent.extras.event === 1 &&
      spent.extras.ge === 9270 &&
      spent.extras.unknownPrice === 2,
    JSON.stringify(spent.extras)
  );
  extraOk(
    "Ausgaben: RP/SL bleiben 0 durch Extras",
    spent.rp === 0 && spent.sl === 0,
    `${spent.rp} RP / ${spent.sl} SL`
  );
  const mixedSpent = coreLib.computeSpent(TREES, ["saab_jas39e", J35XS], []).perTree["sweden:aviation"];
  const liveJas = liveCore.applyStatus({}, "saab_jas39e", 2).status;
  const liveJasPath = Object.keys(liveJas);
  const liveSpent = coreLib.computeSpent(TREES, liveJasPath, []).perTree["sweden:aviation"];
  extraOk(
    "Ausgaben: RP/SL nur aus researchable, Extra separat",
    liveSpent.owned === liveJasPath.length &&
      liveSpent.rp === 2088100 &&
      liveSpent.sl === 5738000 &&
      liveSpent.extras.owned === 0,
    `${num(liveSpent.rp)} RP / ${num(liveSpent.sl)} SL / ${liveSpent.extras.ge} GE`
  );
  const withJ35xs = coreLib.computeSpent(TREES, [...liveJasPath, J35XS], []).perTree["sweden:aviation"];
  extraOk(
    "Ausgaben: Extra zusätzlich ändert RP/SL nicht",
    withJ35xs.rp === liveSpent.rp && withJ35xs.sl === liveSpent.sl && withJ35xs.extras.ge === 9270,
    `${num(withJ35xs.rp)} RP / ${num(withJ35xs.sl)} SL / ${withJ35xs.extras.ge} GE`
  );
  const totals = coreLib.computeSpent(TREES, premiumIds, []);
  extraOk(
    "Ausgaben: Summe aller Schweden-Premiums GE",
    totals.total.extras.premium === premiumIds.length && totals.total.extras.ge > 0,
    `${totals.total.extras.premium} Premium · ${num(totals.total.extras.ge)} GE`
  );
  /* Synthetic SL-priced extra: stays out of the researchable RP/SL sums and
     is reported separately in extras.sl. */
  const slTree = {
    segments: [{ line: 0, main: [{ id: "r1", name: "R1", rank: 1, br: "1.0", rp: 100, sl: 200, train: 0 }], optional: [] }],
    extras: [
      { id: "sl_extra", name: "SL Extra", kind: "premium", rank: 1, rankSource: "datamine", priceType: "sl", price: 5000 },
      { id: "ge_extra", name: "GE Extra", kind: "premium", rank: 1, rankSource: "datamine", priceType: "ge", price: 100 },
    ],
  };
  const slSpent = coreLib.computeSpent({ test: { aviation: slTree } }, ["r1", "sl_extra", "ge_extra"], []);
  const slEntry = slSpent.perTree["test:aviation"];
  extraOk(
    "Ausgaben: SL-Extra bleibt aus researchable SL-Summe heraus",
    slEntry.sl === 200 && slEntry.extras.sl === 5000 && slSpent.total.sl === 200,
    `${slEntry.sl} researchable / ${slEntry.extras.sl} Extra-SL`
  );
  extraOk(
    "Ausgaben: SL-Extra wird separat neben GE geführt",
    slEntry.extras.owned === 2 &&
      slEntry.extras.premium === 2 &&
      slEntry.extras.ge === 100 &&
      slEntry.extras.sl === 5000 &&
      slSpent.total.extras.sl === 5000 &&
      slSpent.total.extras.ge === 100,
    JSON.stringify(slEntry.extras)
  );
}

/* share links with extras */
{
  const share = { v: 3, tree: "sweden:aviation", trees: { "sweden:aviation": { ids: ["saab_jas39e", J35XS], o: "rp" } }, s: { [J35XS]: 2 } };
  const decoded = coreLib.decodeShare(coreLib.encodeShare(share));
  extraOk(
    "Share-Link: Extra-Ziel und Extra-Status bleiben erhalten",
    coreLib.targetIdsFromValue(decoded.trees["sweden:aviation"]).join(",") === `saab_jas39e,${J35XS}` &&
      decoded.s[J35XS] === 2
  );
}

/* ---------- rank of extras + rank gates with owned extras ---------- */
console.log("\nExtras: Rank-Zuordnung und Rank-Gates mit Besitz");
let gateChecks = 0;
let gateFailures = 0;

/* Kept in the same style as ok()/extraOk(): the evaluation sits in `ok`
   checks whose failure text carries the measured values. */
function gateOk(name, condition, detail) {
  if (!checkSelected("gates", name)) return;
  gateChecks += 1;
  if (condition) {
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    gateFailures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const gateEq = (name, actual, expected) => gateOk(name, actual === expected, `${actual} === ${expected}`);
const ownedStatus = (ids) => {
  let status = {};
  for (const id of ids) status = liveCore.applyStatus(status, id, 2).status;
  return status;
};
const gateOf = (res, rank) => res.gates.find((gate) => gate.rank === rank);
const sum = (list) => list.reduce((total, value) => total + value, 0);
const RANK7_EXTRAS = swedenExtras.filter((n) => n.rank === 7).map((n) => n.id);
const RANK2_PREMIUMS = swedenExtras.filter((n) => n.rank === 2).map((n) => n.id);
const RANK1_EXTRAS = swedenExtras.filter((n) => n.rank === 1).map((n) => n.id);

/* rank of the extras: from the datamine, with its source */
{
  gateEq("Schweden: alle 21 Extras haben einen Rank", swedenExtras.filter((n) => n.rank != null).length, 21);
  gateOk(
    "Schweden: Rank ohne internes rankSource-Feld",
    swedenExtras.every((n) => !("rankSource" in n)),
    `${swedenExtras.filter((n) => "rankSource" in n).length} mit rankSource`
  );
  gateOk(
    "Schweden: Rank 1..8, keine Lücke im Extra-Rank",
    [...new Set(swedenExtras.map((n) => n.rank))].sort((a, b) => a - b).join(",") === "1,2,3,4,5,6,7,8",
    [...new Set(swedenExtras.map((n) => n.rank))].sort((a, b) => a - b).join(",")
  );
  gateEq("Schweden: Rank VII hat 4 Extras", RANK7_EXTRAS.length, 4);
  gateEq("Schweden: Rank I hat 2 Extras", RANK1_EXTRAS.length, 2);
  const normalized = coreLib.normalizeExtras(SWEDEN);
  gateOk(
    "Kern: Extras ohne Rank bleiben erhalten statt zu verschwinden",
    coreLib.normalizeExtras({ extras: [{ id: "x_extra", name: "X", kind: "premium", rank: null, rankSource: "unknown", priceType: "unknown", price: 0 }] })[0].rank ===
      null,
    JSON.stringify(coreLib.normalizeExtras({ extras: [{ id: "x_extra", name: "X", kind: "premium", rank: null }] }))
  );
  gateEq("Kern: extrasWithoutRank zählt sie getrennt", coreLib.extrasWithoutRank(SWEDEN).length, 0);
  const column = liveCore.extrasByRankColumn();
  gateEq(
    "Extras-Spalte: ein Bucket pro Rank I–IX",
    column.ranks.length,
    liveCore.maxRank
  );
  gateEq(
    "Extras-Spalte: Rank-Buckets zeigen die Extras",
    column.ranks.map((entry) => entry.extras.length).join(","),
    "2,4,3,1,2,2,4,3,0"
  );
  gateEq("Extras-Spalte: keine Extras ohne Rank", column.withoutRank.length, 0);
  gateOk(
    "Extras-Spalte: jeder Bucket nur mit Extras seines Ranks",
    column.ranks.every((entry) => entry.extras.every((n) => n.rank === entry.rank))
  );
  /* a data set with an unranked extra keeps it out of every rank bucket */
  const unrankedCore = coreLib.create({
    segments: [{ line: 0, main: [{ id: "a", name: "A", rank: 1, br: "1.0", rp: 0, sl: 0, train: 0 }], optional: [] }],
    rankRequirements: [],
    extras: [
      { id: "prem_2", name: "P2", kind: "premium", rank: 2, rankSource: "datamine", priceType: "ge", price: 700 },
      { id: "prem_none", name: "PN", kind: "premium", rank: null, rankSource: "unknown", priceType: "unknown", price: 0 },
    ],
  });
  const unrankedColumn = unrankedCore.extrasByRankColumn();
  gateEq("Ohne-Rank-Extras stehen nicht in einer Rank-Zeile", unrankedColumn.ranks.some((entry) => entry.extras.some((n) => n.id === "prem_none")), false);
  gateEq("Ohne-Rank-Extras landen im eigenen Bucket", unrankedColumn.withoutRank.map((n) => n.id).join(","), "prem_none");
  const unrankedOwned = unrankedCore.applyStatus({}, "prem_none", 2).status;
  gateEq("Ohne-Rank-Extra im Besitz zählt für kein Gate", sum(unrankedCore.stats(unrankedOwned).gateCountByRank), 0);
  gateEq("Ohne-Rank-Extra im Besitz wird gezählt", unrankedCore.stats(unrankedOwned).extraWithoutRank, 1);
  /* A rank above the highest researchable rank stays in the column/grid and
     never corrupts the 1..maxRank gate arrays. */
  const aboveCore = coreLib.create({
    segments: [
      {
        line: 0,
        main: [
          { id: "a1", name: "A1", rank: 1, br: "1.0", rp: 0, sl: 100, train: 0 },
          { id: "a3", name: "A3", rank: 3, br: "2.0", rp: 1000, sl: 1000, train: 0 },
        ],
        optional: [],
      },
    ],
    rankRequirements: [1],
    extras: [
      { id: "prem_above", name: "P Above", kind: "premium", rank: 5, rankSource: "datamine", priceType: "ge", price: 700 },
      { id: "prem_mid", name: "P Mid", kind: "premium", rank: 2, rankSource: "datamine", priceType: "ge", price: 500 },
    ],
  });
  const aboveColumn = aboveCore.extrasByRankColumn();
  gateEq(
    "Extra oberhalb des höchsten researchable Rangs bleibt in der Rang-Spalte",
    aboveColumn.ranks.map((entry) => entry.rank).join(","),
    "1,2,3,5"
  );
  gateEq(
    "Extra oberhalb zeigt seinen eigenen Bucket",
    (aboveColumn.ranks.find((entry) => entry.rank === 5) || { extras: [] }).extras.map((n) => n.id).join(","),
    "prem_above"
  );
  const aboveOwned = aboveCore.applyStatus({}, "prem_above", 2).status;
  const aboveStats = aboveCore.stats(aboveOwned);
  gateOk(
    "Extra oberhalb: Gate-Arrays bleiben auf maxRank begrenzt und finit",
    aboveStats.ownedByRank.length === aboveCore.maxRank &&
      aboveStats.extrasByRank.length === aboveCore.maxRank &&
      aboveStats.ownedByRank.every(Number.isFinite) &&
      aboveStats.extrasByRank.every(Number.isFinite),
    JSON.stringify({ maxRank: aboveCore.maxRank, owned: aboveStats.ownedByRank, extras: aboveStats.extrasByRank })
  );
  gateEq("Extra oberhalb: wird als besessen gezählt", aboveStats.extraOwned, 1);
  gateOk(
    "Extra oberhalb: zählt für kein Gate",
    sum(aboveStats.gateCountByRank) === 0 && sum(aboveStats.extraGateByRank) === 0,
    JSON.stringify({ gate: aboveStats.gateCountByRank, extra: aboveStats.extraGateByRank })
  );
  gateOk(
    "Extra oberhalb: kein NaN in ownedByRank",
    !aboveStats.ownedByRank.some(Number.isNaN),
    JSON.stringify(aboveStats.ownedByRank)
  );
}

/* without ownership the invariant stays exact */
{
  const base = liveCore.solveMany({}, ["saab_jas39e"], "rp");
  gateEq("Ohne Besitz: JAS39E RP unverändert", base.total.rp, 3641000);
  gateEq("Ohne Besitz: JAS39E SL unverändert", base.total.sl, 10836200);
  gateEq("Ohne Besitz: 39 Fahrzeuge", base.plan.length, 39);
  gateEq("Ohne Besitz: 8/8 Gates", `${base.gatesMet}/${base.gatesRequired}`, "8/8");
  gateEq(
    "Ohne Besitz: kein Gate hat einen Extra-Anteil",
    base.gates.filter((gate) => gate.extra !== 0).length,
    0
  );
  gateEq(
    "Ohne Besitz: Gate-Zählung = researchable gekauft",
    base.gates.filter((gate) => gate.current !== gate.bought).length,
    0
  );
}

/* 0 / 1 / 3 / more than needed owned extras per rank, only researchable, mixed.
 * A gate is only lowered when the owned extras already cover the vehicles the
 * solver would otherwise have to buy; that happens for a rank II target (gate
 * II lies above the target). */
{
  const researchableOnly = liveCore.applyStatus({}, "saab_b17bs", 2).status;
  const r = liveCore.solveMany(researchableOnly, ["saab_jas39e"], "rp");
  gateEq(
    "Nur researchable gekauft: Extras bleiben bei 0",
    sum(r.gates.map((gate) => gate.extra)),
    0
  );
  gateEq("Nur researchable gekauft: Gate I 1/6", `${gateOf(r, 1).current}/${gateOf(r, 1).required}`, "1/6");
  gateEq("Nur researchable gekauft: Gate I braucht noch 5", gateOf(r, 1).added, 5);

  const one = liveCore.solveMany(ownedStatus([J35XS]), ["saab_jas39e"], "rp");
  gateEq("1 Extra (Rank VII): Gate VII zeigt 1/5 (ein Extra = ein Fahrzeug)", `${gateOf(one, 7).current}/${gateOf(one, 7).required}`, "1/5");
  /* five-gate filled by four researchable + one extra: 4 planned instead of 5 */
  gateEq("1 Extra (Rank VII): Gate VII plant 4 statt 5 Käufe", gateOf(one, 7).added, 4);
  gateEq("1 Extra (Rank VII): 1 Extra-Slot", gateOf(one, 7).extra, 1);
  gateEq("1 Extra (Rank VII): Plan +4", gateOf(one, 7).added, 4);
  gateEq("1 Extra (Rank VII): Rank VII im Plan 4 statt 5", one.byRank[6].count, 4);
  gateEq("1 Extra (Rank VII): 38 Fahrzeuge", one.plan.length, 38);

  /* the JAS39E path itself contains two rank-II vehicles: the bought path
   * already covers the first slots, the free extra only lifts the coverage */
  const previews = liveCore.solveMany(ownedStatus(RANK2_PREMIUMS), ["saab_jas39e"], "rp");
  const previewCore = coreLib.create(SWEDEN);
  const previewInfo = planCardInfo(previews, ["saab_jas39e"], ownedStatus(RANK2_PREMIUMS), previewCore.byId);
  gateEq("Ziel JAS39E: Gate II 4/6 (vier Rank-II-Extras, je ein Fahrzeug)", `${gateOf(previews, 2).current}/${gateOf(previews, 2).required}`, "4/6");
  gateEq("Ziel JAS39E: Pfad bleibt unverändert (16 Rank-II-Plätze)", previews.byRank[1].count, 6);
  gateOk(
    "Ziel JAS39E: Rank-II-Extras füllen die offenen Gate-II-Plätze",
    previewInfo.offPlan[RANK2_PREMIUMS[0]] && previewInfo.offPlan[RANK2_PREMIUMS[0]].gateUseful === true,
    JSON.stringify(previewInfo.offPlan[RANK2_PREMIUMS[0]])
  );

  /* a rank-III target needs gate II: two rank-II path vehicles are on the
   * target path, the owned extras fill two more slots and only two extra
   * gate vehicles are planned */
  const openTarget = ["ffvs_j22_b"];
  const plainOpen = liveCore.solveMany({}, openTarget, "rp");
  const ownedOpen = ownedStatus(RANK2_PREMIUMS);
  const withPreviews = liveCore.solveMany(ownedOpen, openTarget, "rp");
  gateEq("Rank-II-Extras, Ziel Rank III: Gate II 4/6 (vier Extras = vier Fahrzeuge)", `${gateOf(withPreviews, 2).current}/${gateOf(withPreviews, 2).required}`, "4/6");
  gateEq("Rank-II-Extras, Ziel Rank III: 4 Extra-Fahrzeuge gezählt", gateOf(withPreviews, 2).extra, 4);
  gateEq("Rank-II-Extras, Ziel Rank III: 0 researchable im Pfad noch nötig", gateOf(withPreviews, 2).bought, 0);
  gateEq("Rank-II-Extras, Ziel Rank III: Pfadkäufe bleiben (Gate-II-Team)", gateOf(withPreviews, 2).added, 2);
  gateEq("Rank-II-Extras, Ziel Rank III: 4 Gesamtkäufe weniger", plainOpen.plan.length - withPreviews.plan.length, 4);
  gateEq("Rank-II-Extras, Ziel Rank III: Rest-RP sinkt", plainOpen.total.rp - withPreviews.total.rp, 34200);
  gateOk(
    "Rank-II-Extras, Ziel Rank III: Rest-SL sinkt",
    withPreviews.total.sl < plainOpen.total.sl,
    `${num(plainOpen.total.sl - withPreviews.total.sl)} SL weniger`
  );

  gateEq(
    "Rank-II-Extras, Ziel Rank III: Gate II nach Plan erfüllt",
    gateOf(withPreviews, 2).after >= gateOf(withPreviews, 2).required,
    true
  );
  const infoOpen = planCardInfo(withPreviews, openTarget, ownedOpen, previewCore.byId);
  gateOk(
    "Rank-II-Extras, Ziel Rank III: offPlan markiert 'zählt für Rank-Gate'",
    RANK2_PREMIUMS.every((id) => infoOpen.offPlan[id] && infoOpen.offPlan[id].gateUseful === true),
    JSON.stringify(RANK2_PREMIUMS.map((id) => infoOpen.offPlan[id] && infoOpen.offPlan[id].gateUseful))
  );
  const slOpen = liveCore.solveMany(ownedOpen, openTarget, "sl");
  gateEq("Rank-II-Extras, Ziel Rank III, Min. SL: Gate II 4/6", `${gateOf(slOpen, 2).current}/${gateOf(slOpen, 2).required}`, "4/6");
  gateOk("Rank-II-Extras, Ziel Rank III, Min. SL: nicht teurer", slOpen.total.sl <= withPreviews.total.sl);

  console.log(
    `  Rank II (alle Extras, Ziel Rank III): ${num(withPreviews.total.rp)} RP · ${num(withPreviews.total.sl)} SL · ${
      withPreviews.plan.length
    } Fahrzeuge · Gate II ${gateOf(withPreviews, 2).current}/${gateOf(withPreviews, 2).required} +${gateOf(withPreviews, 2).added}`
  );

  const all7 = ownedStatus(RANK7_EXTRAS);
  const four = liveCore.solveMany(all7, ["saab_jas39e"], "rp");
  gateEq("4 Extras in Rank VII: Gate VII 4/5 (vier Extras, je ein Fahrzeug)", `${gateOf(four, 7).current}/${gateOf(four, 7).required}`, "4/5");
  gateEq("4 Extras in Rank VII: 4 Extra-Fahrzeuge", gateOf(four, 7).extra, 4);
  gateEq("4 Extras in Rank VII: Gate VII nach Plan voll", `${gateOf(four, 7).after}/${gateOf(four, 7).required}`, "6/5");
  gateEq("4 Extras in Rank VII: 36 Fahrzeuge (3 Pfad-Käufe weg)", four.plan.length, 36);
  gateEq("4 Extras in Rank VII: 4 Extras im Besitz gezählt", liveCore.stats(all7).extrasByRank[6], 4);

  /* more extras than the gate needs: only up to needBuy */
  const extra = swedenExtras.find((n) => n.id === "saab_105oe");
  const more = ownedStatus([...RANK1_EXTRAS, ...RANK2_PREMIUMS, extra.id]);
  gateOk(
    "Mehr Extras als nötig: ExtrasOwned bleibt die echte Zahl",
    liveCore.stats(more).extrasByRank[4] === 1 && liveCore.stats(more).extrasByRank[1] === RANK2_PREMIUMS.length,
    JSON.stringify(liveCore.stats(more).extrasByRank)
  );
  const moreStats = liveCore.stats(more);
  /* The gate rule (exact): an owned premium/event/squadron extra adds exactly
     ONE vehicle to the gate of its own rank; gate(R) = bought researchable
     of rank R + owned extras of rank R >= needBuy(R). No kind/price weighting,
     no bonus, no double count of the same vehicle, null rank never counts. */
  {
    const rank4 = swedenExtras.filter((n) => n.rank === 4).map((n) => n.id);
    gateEq("Gate-Regel: Rank IV hat 1 Premium im Datamine", rank4.length, 1);
    const oneRank4 = liveCore.stats(ownedStatus(rank4));
    gateEq("Gate-Regel: 1 Rank-IV-Premium zählt genau +1 für Rank IV", oneRank4.extraGateByRank[3], 1);
    gateEq(
      "Gate-Regel: 1 Rank-IV-Premium zählt für keinen anderen Rank",
      oneRank4.extraGateByRank.filter((value, index) => value > 0 && index !== 3).length,
      0
    );
    gateEq("Gate-Regel: Rank IV braucht 3 -> mit dem Premium noch 2", liveCore.rankRequirements[3] - oneRank4.gateCountByRank[3], 2);
    gateEq(
      "Gate-Regel: dasselbe Fahrzeug zweimal besitzen zählt einmal",
      liveCore.stats(liveCore.applyStatus(ownedStatus(rank4), rank4[0], 2).status).extrasByRank[3],
      1
    );
    /* buying the researchable vehicles of that rank does not change the
       extra count beyond the requirement; each owned extra is one vehicle */
    const rank7Owned = liveCore.stats(ownedStatus(RANK7_EXTRAS));
    gateEq("Gate-Regel: 4 Rank-VII-Extras = 4 gezählte Fahrzeuge", rank7Owned.extrasByRank[6], 4);
    gateEq("Gate-Regel: 4 Extras + 0 forschbar = 4 von 5", rank7Owned.gateCountByRank[6], 4);
    /* kind and price are irrelevant: an event of the same rank counts the same */
    const eventRank7 = swedenExtras.find((n) => n.kind === "event" && n.rank === 7);
    gateEq(
      "Gate-Regel: Event zählt wie Premium (1 Fahrzeug)",
      liveCore.stats(ownedStatus([eventRank7.id])).extraGateByRank[6],
      1
    );
    /* a researched (level 1) extra is still "owned" in the UI cycle */
    gateEq(
      "Gate-Regel: erforschtes Extra zählt (wie besessen)",
      liveCore.stats(liveCore.applyStatus({}, "saab_j35xs", 1).status).extraGateByRank[6],
      1
    );
    /* null rank: never counted, never placed */
    const unrankedGate = coreLib.create({
      segments: [{ line: 0, main: [{ id: "r1", name: "R1", rank: 1, br: "1.0", rp: 0, sl: 0, train: 0 }], optional: [] }],
      rankRequirements: [1],
      extras: [{ id: "nr", name: "NR", kind: "premium", rank: null, rankSource: "unknown", priceType: "unknown", price: 0 }],
    });
    const unrankedStats = unrankedGate.stats(unrankedGate.applyStatus({}, "nr", 2).status);
    gateEq("Gate-Regel: Extra ohne Rank zählt für 0 Gates", unrankedStats.extraGateByRank.reduce((sum, value) => sum + value, 0), 0);
    gateEq("Gate-Regel: Extra ohne Rank wird als besessen geführt", unrankedStats.extraWithoutRank, 1);
  }

  gateEq("Mehr Extras als nötig: Rank I zählt die 2 Extras", moreStats.extraGateByRank[0], 2);
  gateEq("Mehr Extras als nötig: Rank V zählt das Extra", moreStats.extraGateByRank[4], 1);
  gateEq("Mehr Extras als nötig: Rank II zählt alle 4 Extras", moreStats.extraGateByRank[1], 4);
  gateEq("Mehr Extras als nötig: Gate II 4/6", moreStats.gateCountByRank[1], 4);
  const onRank1 = coreLib.create({
    segments: [
      {
        line: 0,
        main: [
          { id: "r1a", name: "R1A", rank: 1, br: "1.0", rp: 0, sl: 0, train: 0 },
          { id: "r2a", name: "R2A", rank: 2, br: "2.0", rp: 1000, sl: 1000, train: 0 },
        ],
        optional: [],
      },
    ],
    rankRequirements: [1, 4],
    extras: [
      { id: "e1", name: "E1", kind: "premium", rank: 1, rankSource: "datamine", priceType: "ge", price: 100 },
      { id: "e2", name: "E2", kind: "premium", rank: 1, rankSource: "datamine", priceType: "ge", price: 100 },
      { id: "e3", name: "E3", kind: "premium", rank: 1, rankSource: "datamine", priceType: "ge", price: 100 },
      { id: "e4", name: "E4", kind: "premium", rank: 1, rankSource: "datamine", priceType: "ge", price: 100 },
    ],
  });
  const allFour = onRank1.stats(onRank1.applyStatus(onRank1.applyStatus(onRank1.applyStatus(onRank1.applyStatus({}, "e1", 2).status, "e2", 2).status, "e3", 2).status, "e4", 2).status);
  gateEq("Grenzfall: 4 Extras bei Bedarf 1 kappen auf 1", allFour.extraGateByRank[0], 1);
  gateEq("Grenzfall: Gate bleibt bei 1", allFour.gateCountByRank[0], 1);
  gateEq("Grenzfall: alle 4 Extras bleiben gezählt", allFour.extraOwned, 4);
  const moreRes = liveCore.solveMany(more, ["saab_jas39e"], "rp");
  gateEq("Mehr Extras als nötig: Gate I Plan +4", gateOf(moreRes, 1).added, 4);
  /* rank V has a 5-gate; the rank-V extra covers one slot, but the bought
   * researchable vehicles of the five-largest ranks already fill the rest */
  gateEq("Mehr Extras als nötig: ein Rank-V-Extra zählt als ein Fahrzeug", gateOf(moreRes, 5).extra, 1);
  /* the target rank (IX) has no gate: owned extras of earlier ranks stay out
   * of the zero plan, and no extra is ever counted twice */
  const r9 = liveCore.stats({ saab_jas39e: 2, ...Object.fromEntries(RANK7_EXTRAS.map((id) => [id, 2])) });
  gateEq("Ziel gekauft: Extras füllen Gate VII bis 3 (Pfad hat 2)", r9.extraGateByRank[6], 3);
  gateEq("Ziel gekauft: Rank IX (Ziel) bleibt ohne Gate", r9.extraGateByRank[8], 0);
}

/* the rank threshold: an extra in rank 1 never counts (no gate), an extra at
   the first gated rank does */
{
  const custom = coreLib.create({
    segments: [
      {
        line: 0,
        main: [
          { id: "r1a", name: "R1A", rank: 1, br: "1.0", rp: 0, sl: 0, train: 0 },
          { id: "r2a", name: "R2A", rank: 2, br: "2.0", rp: 1000, sl: 1000, train: 0 },
          { id: "r2b", name: "R2B", rank: 2, br: "2.3", rp: 1000, sl: 1000, train: 0 },
          { id: "r3a", name: "R3A", rank: 3, br: "3.0", rp: 2000, sl: 2000, train: 0 },
          { id: "r3b", name: "R3B", rank: 3, br: "3.3", rp: 2000, sl: 2000, train: 0 },
        ],
        optional: [],
      },
    ],
    rankRequirements: [1, 2],
    extras: [
      { id: "p1", name: "P1", kind: "premium", rank: 1, rankSource: "datamine", priceType: "ge", price: 100 },
      { id: "p1b", name: "P1B", kind: "premium", rank: 1, rankSource: "datamine", priceType: "ge", price: 100 },
      { id: "p2", name: "P2", kind: "premium", rank: 2, rankSource: "datamine", priceType: "ge", price: 100 },
    ],
  });
  gateEq("Synthetisch: erste Gate-Reihe ist Rank I (Bedarf > 0)", custom.stats({}).gateThreshold, 1);
  const base = custom.solveMany({}, ["r3a"], "rp");
  gateEq("Synthetisch: Gate I braucht 1 Kauf", gateOf(base, 1).added, 1);
  gateEq("Synthetisch: Gate II braucht 2 Käufe", gateOf(base, 2).added, 2);
  const p1 = custom.solveMany(custom.applyStatus({}, "p1", 2).status, ["r3a"], "rp");
  gateEq("Synthetisch: Extra in Rank I zählt als ein Fahrzeug von Rank I", gateOf(p1, 1).current, 1);
  gateEq("Synthetisch: Extra in Rank I hat keinen Extra-Anteil ohne Researchable", gateOf(p1, 1).bought, 0);
  gateEq("Synthetisch: Extra in Rank I ändert den Plan nicht", p1.plan.length, base.plan.length);
  const p2 = custom.solveMany(custom.applyStatus({}, "p2", 2).status, ["r3a"], "rp");
  /* no researchable of rank II is bought or planned: the one owned rank-II
     extra is the single vehicle counted for that gate */
  gateEq("Synthetisch: Extra zählt als ein Fahrzeug von Gate II", gateOf(p2, 2).current, 1);
  gateEq("Synthetisch: Extra allein, kein Researchable", gateOf(p2, 2).bought, 0);
  gateEq("Synthetisch: Extra ändert den Pfad nicht", p2.plan.length, base.plan.length);
  gateEq("Synthetisch: Extra deckt 1 von 2 Slots", `${gateOf(p2, 2).current}/${gateOf(p2, 2).required}`, "1/2");
  const both = custom.solveMany(custom.applyStatus(custom.applyStatus({}, "p2", 2).status, "p1", 2).status, ["r3a"], "rp");
  gateEq("Synthetisch: Rank-I-Extra bleibt ohne Wirkung neben Gate-Extra", gateOf(both, 2).extra, 1);
  /* extra above the path: a rank-IV target with gate II needs a second
   * rank-II gate vehicle (1200 RP / 1200 SL), an owned rank-II extra
   * replaces it */
  const spare = coreLib.create({
    segments: [
      {
        line: 0,
        main: [
          { id: "s1", name: "S1", rank: 1, br: "1.0", rp: 0, sl: 0, train: 0 },
          { id: "s2", name: "S2", rank: 2, br: "2.0", rp: 1000, sl: 1000, train: 0 },
          { id: "s3", name: "S3", rank: 3, br: "3.0", rp: 2000, sl: 2000, train: 0 },
          { id: "s4", name: "S4", rank: 4, br: "4.0", rp: 3000, sl: 3000, train: 0 },
        ],
        optional: [],
      },
      {
        line: 1,
        main: [
          { id: "g1", name: "G1", rank: 1, br: "1.0", rp: 0, sl: 0, train: 0 },
          { id: "g2", name: "G2", rank: 2, br: "2.0", rp: 1200, sl: 1200, train: 0 },
        ],
        optional: [],
      },
    ],
    rankRequirements: [2, 2, 1],
    extras: [
      { id: "x2", name: "X2", kind: "premium", rank: 2, rankSource: "datamine", priceType: "ge", price: 100 },
      { id: "x2b", name: "X2B", kind: "premium", rank: 2, rankSource: "datamine", priceType: "ge", price: 100 },
    ],
  });
  const spareBase = spare.solveMany({}, ["s4"], "rp");
  const spareOwned = spare.solveMany(spare.applyStatus({}, "x2", 2).status, ["s4"], "rp");
  gateEq("Ersatz-Extra: Gate II ohne Besitz 0/2", `${gateOf(spareBase, 2).bought}/${gateOf(spareBase, 2).required}`, "0/2");
  gateEq("Ersatz-Extra: Gate II mit Extra 1/2 (Extra belegt den offenen Slot)", `${gateOf(spareOwned, 2).current}/${gateOf(spareOwned, 2).required}`, "1/2");
  gateEq("Ersatz-Extra: researchable Gate-Vehikel G2 entfällt", spareBase.plan.length - spareOwned.plan.length, 1);
  gateEq("Ersatz-Extra: Rest-RP sinkt um G2", spareBase.total.rp - spareOwned.total.rp, 1200);
  const spareBoth = spare.solveMany(spare.applyStatus(spare.applyStatus({}, "x2", 2).status, "x2b", 2).status, ["s4"], "rp");
  /* the target path already brings one rank-II vehicle, so the two owned
   * extras do not even need the second slot: the bought path fills the gate */
  gateEq("Ersatz-Extra: Pfad füllt Gate II mit 2 Extras selbst", `${gateOf(spareBoth, 2).current}/${gateOf(spareBoth, 2).required}`, "2/2");
  gateEq("Ersatz-Extra: 2 Extras im Besitz gezählt", spare.stats(spareBoth.status).extrasByRank[1], 2);
  /* two owned rank-II extras are two vehicles; the path adds no rank-II
     researchable, so both are counted */
  gateEq("Ersatz-Extra: 2 Rank-II-Extras zählen als 2 Fahrzeuge", gateOf(spareBoth, 2).extra, 2);
  gateEq("Ersatz-Extra: Kappung am Bedarf", gateOf(spareBoth, 2).current, gateOf(spareBoth, 2).required);
  gateEq("Ersatz-Extra: zweites Extra bleibt ohne Gate-Slot", gateOf(spareBoth, 2).current, 2);
  gateEq("Ersatz-Extra: Zweitext ändert den Plan nicht", spareBoth.plan.length, spareOwned.plan.length);
  gateEq("Synthetisch: Rank-I-Extra zählt auch neben Gate-II-Extra", gateOf(both, 1).extra, 1);
  const capped = custom.solveMany(
    custom.applyStatus(custom.applyStatus(custom.applyStatus({}, "p2", 2).status, "p1", 2).status, "p1b", 2).status,
    ["r3a"],
    "rp"
  );
  gateEq("Synthetisch: mehr Rank-I-Extras als Bedarf wird am Gate gekappt", gateOf(capped, 1).current, gateOf(capped, 1).required);
  const boughtRank2 = custom.applyStatus(custom.applyStatus({}, "r2a", 2).status, "r2b", 2).status;
  const overrank2 = custom.solveMany(custom.applyStatus(custom.applyStatus(boughtRank2, "p2", 2).status, "p1", 2).status, ["r3a"], "rp");
  gateEq("Synthetisch: gekaufte researchable decken das Gate vor dem Extra", gateOf(overrank2, 2).extra, 0);
}

/* target owned, min RP vs min SL, multi target */
{
  const owned = ownedStatus(RANK2_PREMIUMS);
  const targetBought = liveCore.applyStatus(owned, "saab_jas39e", 2).status;
  const c = liveCore.solveMany(targetBought, ["saab_jas39e"], "rp");
  gateOk("Ziel gekauft mit Extras: alreadyOwned, 0 Plan", c.alreadyOwned && c.plan.length === 0);
  gateEq("Ziel gekauft mit Extras: 0 RP", c.total.rp, 0);
  const info = planCardInfo(c, ["saab_jas39e"], targetBought, liveCore.byId);
  gateEq(
    "Ziel gekauft: Extras als offPlan ohne Gate (kein Restplan)",
    Object.values(info.offPlan).filter((entry) => entry.extra).length,
    RANK2_PREMIUMS.length
  );
  /* rank-I extras: owned, but no rank-I gate exists in this tree (the first
   * gate is rank II only when a tree has one), so they never count */
  const rank1Owned = ownedStatus(RANK1_EXTRAS);
  const infoR1 = planCardInfo(
    liveCore.solveMany(rank1Owned, ["saab_jas39e"], "rp"),
    ["saab_jas39e"],
    rank1Owned,
    liveCore.byId
  );
  gateEq(
    "Off-Plan: Rank-I-Extras tragen ihr Gate (Sweden hat ein Rank-I-Gate)",
    RANK1_EXTRAS.filter((id) => infoR1.offPlan[id] && infoR1.offPlan[id].gateUseful).length,
    RANK1_EXTRAS.length
  );

  const rp = liveCore.solveMany({}, ["saab_jas39e"], "rp");
  const sl = liveCore.solveMany({}, ["saab_jas39e"], "sl");
  gateOk("Min. SL kostet nicht mehr SL als Min. RP", sl.total.sl <= rp.total.sl);
  gateEq("Min. SL erfüllt 8/8 Gates", `${sl.gatesMet}/${sl.gatesRequired}`, "8/8");
  const rpOwned = liveCore.solveMany(owned, ["saab_jas39e"], "rp");
  const slOwned = liveCore.solveMany(owned, ["saab_jas39e"], "sl");
  gateOk(
    "Min. SL mit Extras: nicht teurer, Gates 8/8",
    slOwned.total.sl <= rpOwned.total.sl && slOwned.gatesMet === 8 && gateOf(slOwned, 2).extra === 4,
    `${num(slOwned.total.sl)} <= ${num(rpOwned.total.sl)} · Gate II extra ${gateOf(slOwned, 2).extra}`
  );
  const multi = liveCore.solveMany(owned, ["saab_jas39e", "saab_105g"], "rp");
  gateEq("Mehrziel mit Extras: Gate II 4/6", `${gateOf(multi, 2).current}/${gateOf(multi, 2).required}`, "4/6");
  gateEq("Mehrziel mit Extras: 4 Extras zählen, kein Researchable nötig", `${gateOf(multi, 2).extra}+${gateOf(multi, 2).bought}`, "4+0");
  gateOk(
    "Mehrziel mit Extras: jeder Plan-Knoten einmal",
    new Set(planIds(multi)).size === multi.plan.length && !multi.plan.some((entry) => entry.extra)
  );
  const singleTotal = liveCore.solveMany(owned, ["saab_jas39e"], "rp").total.rp;
  gateOk(
    "Mehrziel mit Extras: RP mindestens so hoch wie ein Ziel",
    multi.total.rp >= singleTotal,
    `${num(multi.total.rp)} >= ${num(singleTotal)}`
  );
}

/* off-plan marker "counts for rank gate" on owned extras */
{
  const status = ownedStatus([...RANK2_PREMIUMS]);
  const res = liveCore.solveMany(status, ["saab_jas39e"], "rp");
  const info = planCardInfo(res, ["saab_jas39e"], status, liveCore.byId);
  gateOk(
    "Off-Plan: Rank-II-Extras füllen die offenen Gate-II-Plätze",
    RANK2_PREMIUMS.every((id) => info.offPlan[id] && info.offPlan[id].gateUseful === true && info.offPlan[id].reason === "owned-extra-gate"),
    JSON.stringify(RANK2_PREMIUMS.map((id) => info.offPlan[id] && info.offPlan[id].gateUseful))
  );
  gateEq(
    "Off-Plan: Rank-II-Extras tragen Gate II",
    info.offPlan[RANK2_PREMIUMS[0]].gateRank,
    2
  );
  const over = ownedStatus([...RANK1_EXTRAS, ...RANK2_PREMIUMS, ...RANK7_EXTRAS]);
  const infoOver = planCardInfo(liveCore.solveMany(over, ["saab_jas39e"], "rp"), ["saab_jas39e"], over, liveCore.byId);
  gateOk(
    "Off-Plan: Extras füllen nur die zwei offenen Gate-II-Slots",
    RANK2_PREMIUMS.filter((id) => infoOver.offPlan[id] && infoOver.offPlan[id].gateUseful).length,
    2,
    JSON.stringify(RANK7_EXTRAS.map((id) => infoOver.offPlan[id] && infoOver.offPlan[id].gateUseful))
  );
}

/* extras stay out of the researchable plan; direct targets remain */
{
  const status = ownedStatus([J35XS]);
  const res = liveCore.solveMany(status, ["saab_jas39e", J35XS], "rp");
  gateOk(
    "Extras bleiben aus dem researchable Plan (nur Direktziel-Zeile)",
    res.plan.filter((entry) => entry.extra).length === 0 && !res.selected.includes(J35XS),
    `${res.plan.filter((entry) => entry.extra).length} Extra-Zeilen`
  );
  gateEq("Direktziel im Besitz: keine Zeile, 0 GE", res.total.ge, 0);
  gateOk(
    "Gekauftes Extra-Ziel bleibt gewählt, aber ohne Zeile",
    !res.plan.some((entry) => entry.extra) && res.plan.length === 38,
    `${res.plan.length} Zeilen`
  );
  const unknown = liveCore.solve({}, "unknown_vehicle_id", "rp");
  gateEq("Unbekanntes Ziel bleibt unknown-target", unknown.error, "unknown-target");
  gateEq("Schweden: 56 researchable Knoten (Invariante)", liveCore.nodes.filter((n) => !n._extra).length, 56);
}

/* ---------- start rank (former grind calculator's "from rank N") ---------- */
let startChecks = 0;
let startFailures = 0;
{
  console.log("\nStartrang (Solver)");
  const startOk = (name, condition, detail) => {
    if (!checkSelected("start", name)) return;
    startChecks += 1;
    if (condition) {
      console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
    } else {
      startFailures += 1;
      console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
    }
  };
  const solve = (status, objective, startRank) =>
    liveCore.solveMany(status || {}, ["saab_jas39e"], objective || "rp", { startRank });
  const base = solve({}, "rp", 1);
  startOk(
    "Start ab Rank I = klassischer Plan",
    base.total.rp === 3641000 &&
      base.total.sl === 10836200 &&
      base.plan.length === 39 &&
      base.gatesRequired === 8 &&
      base.startRank === 1,
    `${num(base.total.rp)} RP / ${num(base.total.sl)} SL / ${base.plan.length} / ${base.gatesMet}/${base.gatesRequired}`
  );
  const from2 = solve({}, "rp", 2);
  startOk(
    "Start ab Rank II: 3.628.300 RP / 10.832.000 SL / 33 Fahrzeuge / 7/7",
    from2.total.rp === 3628300 &&
      from2.total.sl === 10832000 &&
      from2.plan.length === 33 &&
      from2.gatesMet === 7 &&
      from2.gatesRequired === 7 &&
      from2.startRank === 2,
    `${num(from2.total.rp)} RP / ${num(from2.total.sl)} SL / ${from2.plan.length} / ${from2.gatesMet}/${from2.gatesRequired}`
  );
  startOk(
    "Start ab Rank II: Rank-I-Gate aus, höhere Gates unverändert",
    JSON.stringify(from2.req) === JSON.stringify([0, 6, 6, 3, 5, 4, 5, 3]),
    JSON.stringify(from2.req)
  );
  startOk(
    "Start ab Rank II: keine Rank-I-Fahrzeuge mehr im Plan",
    from2.plan.every((entry) => entry.rank > 1),
    `${from2.plan.filter((entry) => entry.rank > 1).length} Fahrzeuge ab Rank II`
  );
  const from2sl = solve({}, "sl", 2);
  startOk(
    "Start ab Rank II, minimale SL: 3.637.300 RP / 10.803.000 SL / 33 Fahrzeuge",
    from2sl.total.rp === 3637300 && from2sl.total.sl === 10803000 && from2sl.plan.length === 33,
    `${num(from2sl.total.rp)} RP / ${num(from2sl.total.sl)} SL / ${from2sl.plan.length}`
  );
  const from3 = solve({}, "rp", 3);
  startOk(
    "Start ab Rank III: 3.628.300 RP / 10.832.000 SL / 33 Fahrzeuge / 6/6",
    from3.total.rp === 3628300 &&
      from3.total.sl === 10832000 &&
      from3.plan.length === 33 &&
      from3.gatesMet === 6 &&
      from3.gatesRequired === 6 &&
      from3.startRank === 3,
    `${num(from3.total.rp)} RP / ${num(from3.total.sl)} SL / ${from3.plan.length} / ${from3.gatesMet}/${from3.gatesRequired}`
  );
  startOk(
    "Start ab Rank III: Gates I→II und II→III aus",
    JSON.stringify(from3.req) === JSON.stringify([0, 0, 6, 3, 5, 4, 5, 3]),
    JSON.stringify(from3.req)
  );
  const from4 = solve({}, "rp", 4);
  startOk(
    "Start ab Rank IV: 3.576.200 RP / 10.654.000 SL / 29 Fahrzeuge / 5/5",
    from4.total.rp === 3576200 &&
      from4.total.sl === 10654000 &&
      from4.plan.length === 29 &&
      from4.gatesMet === 5 &&
      from4.gatesRequired === 5 &&
      from4.startRank === 4,
    `${num(from4.total.rp)} RP / ${num(from4.total.sl)} SL / ${from4.plan.length} / ${from4.gatesMet}/${from4.gatesRequired}`
  );
  const from5 = solve({}, "rp", 5);
  startOk(
    "Start ab Rank V: 3.576.200 RP / 10.654.000 SL / 29 Fahrzeuge / 4/4",
    from5.total.rp === 3576200 && from5.total.sl === 10654000 && from5.plan.length === 29 && from5.gatesMet === 4 && from5.gatesRequired === 4,
    `${num(from5.total.rp)} RP / ${num(from5.total.sl)} SL / ${from5.plan.length} / ${from5.gatesMet}/${from5.gatesRequired}`
  );
  const from6 = solve({}, "rp", 6);
  startOk(
    "Start ab Rank VI: 3.576.200 RP / 10.654.000 SL / 29 Fahrzeuge / 3/3",
    from6.total.rp === 3576200 && from6.total.sl === 10654000 && from6.plan.length === 29 && from6.gatesMet === 3 && from6.gatesRequired === 3,
    `${num(from6.total.rp)} RP / ${num(from6.total.sl)} SL / ${from6.plan.length} / ${from6.gatesMet}/${from6.gatesRequired}`
  );
  const from7 = solve({}, "rp", 7);
  startOk(
    "Start ab Rank VII: 3.280.100 RP / 9.826.000 SL / 23 Fahrzeuge / 2/2",
    from7.total.rp === 3280100 &&
      from7.total.sl === 9826000 &&
      from7.plan.length === 23 &&
      from7.gatesMet === 2 &&
      from7.gatesRequired === 2 &&
      from7.startRank === 7,
    `${num(from7.total.rp)} RP / ${num(from7.total.sl)} SL / ${from7.plan.length} / ${from7.gatesMet}/${from7.gatesRequired}`
  );
  const from8 = solve({}, "rp", 8);
  startOk(
    "Start ab Rank VIII: 2.248.100 RP / 6.598.000 SL / 14 Fahrzeuge / 1/1",
    from8.total.rp === 2248100 &&
      from8.total.sl === 6598000 &&
      from8.plan.length === 14 &&
      from8.gatesMet === 1 &&
      from8.gatesRequired === 1 &&
      from8.startRank === 8,
    `${num(from8.total.rp)} RP / ${num(from8.total.sl)} SL / ${from8.plan.length} / ${from8.gatesMet}/${from8.gatesRequired}`
  );
  const from3sl = solve({}, "sl", 3);
  startOk(
    "Start ab Rank III, minimale SL: 3.637.300 RP / 10.803.000 SL / 33 Fahrzeuge",
    from3sl.total.rp === 3637300 && from3sl.total.sl === 10803000 && from3sl.plan.length === 33,
    `${num(from3sl.total.rp)} RP / ${num(from3sl.total.sl)} SL / ${from3sl.plan.length}`
  );
  const from7sl = solve({}, "sl", 7);
  startOk(
    "Start ab Rank VII, minimale SL: 3.410.100 RP / 9.746.000 SL / 23 Fahrzeuge",
    from7sl.total.rp === 3410100 && from7sl.total.sl === 9746000 && from7sl.plan.length === 23,
    `${num(from7sl.total.rp)} RP / ${num(from7sl.total.sl)} SL / ${from7sl.plan.length}`
  );
  const starts = [1, 2, 3, 4, 5, 6, 7, 8].map((rank) => solve({}, "rp", rank));
  startOk(
    "Startrang monoton: RP, Fahrzeuge und Gates steigen nie mit höherem Startrang",
    starts.every(
      (entry, index) =>
        index === 0 ||
        (entry.total.rp <= starts[index - 1].total.rp &&
          entry.plan.length <= starts[index - 1].plan.length &&
          entry.gatesRequired <= starts[index - 1].gatesRequired)
    ),
    starts.map((entry) => `${entry.startRank}:${entry.total.rp}/${entry.plan.length}/${entry.gatesRequired}`).join(" · ")
  );
  const from9 = solve({}, "rp", 9);
  startOk(
    "Startrang über dem Ziel wird ignoriert (kein leerer Plan)",
    from9.total.rp === base.total.rp && from9.plan.length === base.plan.length && from9.startRank === 1,
    `startRank ${from9.startRank}, ${from9.plan.length} Fahrzeuge`
  );
  startOk(
    "Startrang außerhalb 1..maxRank wird ignoriert",
    solve({}, "rp", 0).startRank === 1 && solve({}, "rp", 99).startRank === 1 && solve({}, "rp", NaN).startRank === 1
  );
  startOk("core.startRankApplies: 1 nein, 2 ja, 9 nein", !liveCore.startRankApplies(1, 9) && liveCore.startRankApplies(2, 9) && !liveCore.startRankApplies(9, 9));
  startOk(
    "Start ab Rank II ohne Ziel: kein Plan",
    liveCore.solveMany({}, [], "rp", { startRank: 2 }).error === "unknown-target"
  );
  const owned2 = liveCore.solveMany(liveCore.applyStatus({}, "saab_jas39e", 2).status, ["saab_jas39e"], "rp", { startRank: 2 });
  startOk(
    "Start ab Rank II, Ziel im Besitz: Restarray bleibt 0/0",
    owned2.alreadyOwned === true && owned2.plan.length === 0 && owned2.gatesRequired === 0
  );
  const mixed = liveCore.solveMany({}, ["saab_jas39e", J35XS], "rp", { startRank: 2 });
  startOk(
    "Start ab Rank II mit Direktziel: Zusatz ohne RP, Gate nur für researchable Ziele",
    mixed.total.rp === from2.total.rp && mixed.total.ge === 9270 && mixed.gatesRequired === 7,
    `${num(mixed.total.rp)} RP / ${num(mixed.total.ge)} GE / ${mixed.gatesMet}/${mixed.gatesRequired}`
  );

  /* The tree presets and the start select are wired in tree.js/tree.html. */
  const treeSource = fs.readFileSync(path.join(ROOT, "tree.js"), "utf8");
  const treeHtml = fs.readFileSync(path.join(ROOT, "tree.html"), "utf8");
  const i18nSource = fs.readFileSync(path.join(ROOT, "i18n.js"), "utf8");
  startOk(
    "Tree-Solver ruft solveMany mit startRank der aktiven Zielliste",
    /core\.solveMany\(status, targetIds, activeObjective\(\), \{ startRank: activeStartRank\(\) \}\)/.test(treeSource)
  );
  startOk(
    "Tree-HTML: Start-Select + Schnellstart-Buttons",
    /id="startRank"/.test(treeHtml) &&
      ["rank1", "rank2", "sl", "off"].every((preset) => treeHtml.includes(`data-preset="${preset}"`))
  );
  /* Quick starts are neutral: they never switch the tree and use the active
     tree's default target, so all 44 trees are treated alike in the UI. */
  const applyPresetBody = (treeSource.match(/function applyPreset\(name\) \{[\s\S]*?\n  \}/) || [""])[0];
  startOk(
    "Tree-UI: Presets setzen Default-Ziel, Optimierung und Startrang (kein Baumwechsel)",
    /function applyPreset\(name\)/.test(treeSource) &&
      /normalizeStartRank\(rank, key\)/.test(treeSource) &&
      /defaultTarget\(activeData\(\), key\)/.test(applyPresetBody) &&
      !/sweden|jas|saab_jas39e/.test(applyPresetBody),
    applyPresetBody.length ? `${applyPresetBody.length} Zeichen` : "applyPreset fehlt"
  );
  /* One English dictionary: every start/preset string exists exactly once. */
  const dictEntries = (key) => {
    const hits = i18nSource.match(new RegExp(`^\\s*"${key.replace(/\./g, "\\.")}":`, "gm"));
    return hits ? hits.length : 0;
  };
  startOk(
    "i18n: Start-/Preset-Texte im englischen Wörterbuch",
    ["tree.start", "tree.start.aria", "tree.start.rank1", "tree.start.rankN", "tree.presets", "tree.preset.rank1", "tree.preset.rank2", "tree.preset.sl", "tree.preset.reset", "tree.startNote"]
      .every((key) => dictEntries(key) === 1),
    ["tree.start", "tree.presets", "tree.startNote"].map((key) => `${key}:${dictEntries(key)}`).join(", ")
  );
  /* Neutrality of the UI across all 44 trees: every tree has a target and
     the default plan solves. One pin per tree detects a change of a single
     nation without relying on the Sweden example. */
  const ALL_TREE_PINS = {
  "usa:aviation": { rp: 4193200, sl: 12380800, count: 48, gates: "8/8" },
  "usa:army": { rp: 4304600, sl: 12864800, count: 42, gates: "7/7" },
  "germany:aviation": { rp: 4510200, sl: 13236900, count: 47, gates: "8/8" },
  "germany:army": { rp: 4120900, sl: 13198500, count: 42, gates: "7/7" },
  "ussr:aviation": { rp: 4569100, sl: 13463500, count: 46, gates: "8/8" },
  "ussr:army": { rp: 3473900, sl: 10557800, count: 43, gates: "7/7" },
  "britain:aviation": { rp: 4741000, sl: 13663100, count: 47, gates: "8/8" },
  "britain:army": { rp: 3552900, sl: 10671800, count: 43, gates: "7/7" },
  "japan:aviation": { rp: 5095200, sl: 14300500, count: 57, gates: "8/8" },
  "japan:army": { rp: 3641100, sl: 11670100, count: 41, gates: "7/7" },
  "china:aviation": { rp: 4048000, sl: 12304600, count: 45, gates: "8/8" },
  "china:army": { rp: 4421100, sl: 13014400, count: 42, gates: "7/7" },
  "italy:aviation": { rp: 4640800, sl: 13369200, count: 44, gates: "8/8" },
  "italy:army": { rp: 3695600, sl: 10966200, count: 40, gates: "7/7" },
  "france:aviation": { rp: 4005500, sl: 11786500, count: 43, gates: "8/8" },
  "france:army": { rp: 5087200, sl: 14142700, count: 51, gates: "7/7" },
  "sweden:aviation": { rp: 3641000, sl: 10836200, count: 39, gates: "8/8" },
  "sweden:army": { rp: 5224200, sl: 15004600, count: 51, gates: "7/7" },
  "israel:aviation": { rp: 3961000, sl: 11220000, count: 24, gates: "5/5" },
  "israel:army": { rp: 3709000, sl: 11380000, count: 24, gates: "4/4" },
  "usa:helicopters": { rp: 1809000, sl: 5300000, count: 7, gates: "2/2" },
  "germany:helicopters": { rp: 1280000, sl: 3870000, count: 5, gates: "2/2" },
  "ussr:helicopters": { rp: 2070000, sl: 5910000, count: 7, gates: "2/2" },
  "britain:helicopters": { rp: 1690000, sl: 4910000, count: 6, gates: "2/2" },
  "japan:helicopters": { rp: 1540000, sl: 4420000, count: 5, gates: "2/2" },
  "china:helicopters": { rp: 1320000, sl: 3920000, count: 5, gates: "2/2" },
  "italy:helicopters": { rp: 2130000, sl: 5980000, count: 7, gates: "2/2" },
  "france:helicopters": { rp: 1700000, sl: 4920000, count: 6, gates: "2/2" },
  "sweden:helicopters": { rp: 1280000, sl: 3870000, count: 5, gates: "2/2" },
  "israel:helicopters": { rp: 1530000, sl: 4400000, count: 5, gates: "2/2" },
  "usa:ships": { rp: 3542200, sl: 10607100, count: 34, gates: "6/6" },
  "usa:boats": { rp: 1221000, sl: 3672900, count: 20, gates: "4/4" },
  "germany:ships": { rp: 3023200, sl: 9007600, count: 30, gates: "6/6" },
  "germany:boats": { rp: 1395200, sl: 4174700, count: 20, gates: "4/4" },
  "ussr:ships": { rp: 2482200, sl: 7420500, count: 27, gates: "6/6" },
  "ussr:boats": { rp: 1635900, sl: 4764400, count: 25, gates: "4/4" },
  "britain:ships": { rp: 3256200, sl: 9768500, count: 35, gates: "6/6" },
  "britain:boats": { rp: 1270600, sl: 3715100, count: 24, gates: "4/4" },
  "japan:ships": { rp: 3297900, sl: 9900500, count: 34, gates: "6/6" },
  "japan:boats": { rp: 1216800, sl: 3504100, count: 21, gates: "4/4" },
  "italy:ships": { rp: 1972500, sl: 5897500, count: 26, gates: "6/6" },
  "italy:boats": { rp: 1337100, sl: 3917900, count: 18, gates: "4/4" },
  "france:ships": { rp: 1635200, sl: 4857600, count: 27, gates: "6/6" },
  "france:boats": { rp: 728000, sl: 2148100, count: 16, gates: "4/4" },
  };
  const pinMisses = Object.entries(ALL_TREE_PINS).filter(([key, pin]) => {
    const [nation, type] = key.split(":");
    const tree = TREES[nation][type];
    const solved = coreLib.create(tree).solveMany({}, [tree.targetDefault], "rp");
    return (
      solved.error ||
      solved.total.rp !== pin.rp ||
      solved.total.sl !== pin.sl ||
      solved.plan.length !== pin.count ||
      `${solved.gatesMet}/${solved.gatesRequired}` !== pin.gates
    );
  });
  startOk(
    "alle 44 Bäume: Default-Ziel löst (ein Pin je Baum)",
    Object.keys(ALL_TREE_PINS).length === 44 && pinMisses.length === 0,
    pinMisses.map(([key]) => key).join(", ") || "44 Bäume"
  );
  startOk(
    "Share-Payload bleibt sprachneutral (Startrang als r)",
    /r: value\.r/.test(treeSource) && !/startRank.*lang/.test(treeSource)
  );
}

/* ---------- solver stress / core invariants ---------- */
let stressChecks = 0;
let stressFailures = 0;
{
  console.log("\nSolver-Stresstest / Kern-Invarianten");
  const stressOk = (name, condition, detail) => {
    if (!checkSelected("stress", name)) return;
    stressChecks += 1;
    if (condition) {
      console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
    } else {
      stressFailures += 1;
      console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
    }
  };

  /* stats().researchable counts the RP tree only; extras are separate. */
  const usaAviation = coreLib.create(TREES.usa.aviation);
  const usaStats = usaAviation.stats({});
  stressOk(
    "stats().researchable: USA Aviation 134 (nicht 218 inkl. Extras)",
    usaStats.researchable === 134 && usaStats.extraTotal === 84 && usaAviation.nodes.length === 218,
    `${usaStats.researchable} researchable / ${usaStats.extraTotal} extras / ${usaAviation.nodes.length} nodes`
  );
  stressOk(
    "stats().researchable: Schweden 56 (nicht 77 inkl. Extras)",
    liveCore.stats({}).researchable === 56 && liveCore.stats({}).extraTotal === 21 && liveCore.nodes.length === 77,
    `${liveCore.stats({}).researchable} researchable / ${liveCore.stats({}).extraTotal} extras / ${liveCore.nodes.length} nodes`
  );
  let researchableSum = 0;
  let extraSum = 0;
  for (const group of Object.values(TREES)) {
    for (const tree of Object.values(group)) {
      const treeStats = coreLib.create(tree).stats({});
      researchableSum += treeStats.researchable;
      extraSum += treeStats.extraTotal;
    }
  }
  stressOk(
    "stats().researchable summiert 2.328 (Extras separat 1.056)",
    researchableSum === 2328 && extraSum === 1056,
    `${researchableSum} researchable / ${extraSum} extras`
  );

  /* The largest state space (USA Aviation, 2,074,464 dense states) must
   * solve exactly with a small solver buffer.  The old dense DP allocated
   * two Float64/Int32 buffers (~126 MiB arrayBuffers); the sparse DP keeps
   * only reachable states. */
  const t0 = process.hrtime.bigint();
  const stress = usaAviation.solve({}, "f_15ex", "rp");
  const t1 = process.hrtime.bigint();
  stressOk(
    "USA Aviation (größter Baum): 4.193.200 RP / 12.380.800 SL / 48 / 8/8",
    !stress.error &&
      stress.total.rp === 4193200 &&
      stress.total.sl === 12380800 &&
      stress.plan.length === 48 &&
      stress.gatesMet === 8 &&
      stress.gatesRequired === 8,
    stress.error || `${num(stress.total.rp)} RP / ${num(stress.total.sl)} SL / ${stress.plan.length} / ${stress.gatesMet}/${stress.gatesRequired}`
  );
  /* Isolated child process: a clean arrayBuffers baseline makes the memory
   * assertion independent of GC state in the test runner.  The former dense
   * DP allocated ~126 MiB here. */
  const probeScript = [
    'const fs=require("fs"),vm=require("vm");',
    `const core=require(${JSON.stringify(path.join(ROOT, "tree-core.js"))});`,
    `const sb={window:{}};vm.runInNewContext(fs.readFileSync(${JSON.stringify(path.join(ROOT, "grind-data.js"))},"utf8"),sb);`,
    'const c=core.create(sb.window.WT_TREES.usa.aviation);',
    'if(global.gc)global.gc();',
    'const before=process.memoryUsage().arrayBuffers;',
    'const r=c.solve({},"f_15ex","rp");',
    'const after=process.memoryUsage().arrayBuffers;',
    'process.stdout.write(JSON.stringify({delta:after-before,rp:r.total.rp,sl:r.total.sl,plan:r.plan.length,gates:r.gatesMet+"/"+r.gatesRequired}));',
  ].join("\n");
  const probeOut = JSON.parse(
    require("child_process").execFileSync(process.execPath, ["--expose-gc", "-e", probeScript], {
      encoding: "utf8",
      timeout: 60000,
    })
  );
  const probeMiB = Math.max(0, probeOut.delta) / 1048576;
  stressOk(
    "Solver-Puffer unter 50 MiB (isolierter Prozess)",
    probeMiB < 50 &&
      probeOut.rp === 4193200 &&
      probeOut.sl === 12380800 &&
      probeOut.plan === 48 &&
      probeOut.gates === "8/8",
    `${probeMiB.toFixed(1)} MiB arrayBuffers · ${Math.round(Number(t1 - t0) / 1e6)} ms`
  );

  /* Determinism: two identical solves must produce byte-identical results. */
  const runA = JSON.stringify(usaAviation.solve({}, "f_15ex", "rp"));
  const runB = JSON.stringify(usaAviation.solve({}, "f_15ex", "rp"));
  stressOk("Determinismus: zweimal lösen = gleiches Ergebnis", runA === runB, `${runA.length} Zeichen`);
  const manyA = JSON.stringify(usaAviation.solveMany({}, ["f_15ex", "f_35a"], "sl", { startRank: 2 }));
  const manyB = JSON.stringify(usaAviation.solveMany({}, ["f_15ex", "f_35a"], "sl", { startRank: 2 }));
  stressOk("Determinismus: solveMany zweimal = gleiches Ergebnis", manyA === manyB, `${manyA.length} Zeichen`);

  /* Result cache: keyed by (status, target, objective, start rank); identical
     calls hit the cache, adding a target only solves the new target, removing
     it reuses the old result, returned values are clones and a state change
     cleanly invalidates the cached entries. */
  {
    const cacheCore = coreLib.create(TREES.sweden.aviation);
    const baseIds = ["saab_jas39e", "saab_105g"];
    const first = cacheCore.solveMany({}, baseIds, "rp", { startRank: 1 });
    const firstString = JSON.stringify(first);
    const firstRp = first.total.rp;
    const size1 = cacheCore.solveCacheSize();
    const second = cacheCore.solveMany({}, baseIds, "rp", { startRank: 1 });
    const size2 = cacheCore.solveCacheSize();
    stressOk(
      "Solver-Cache: identischer Aufruf trifft Cache (2 Ziele = 2 Einträge)",
      firstString === JSON.stringify(second) && size1 === 2 && size2 === size1,
      `${size1} Einträge · ${first.plan.length} Plan-Knoten`
    );
    const added = cacheCore.solveMany({}, [...baseIds, "saab_j35d"], "rp", { startRank: 1 });
    const freshAdded = coreLib.create(TREES.sweden.aviation).solveMany(
      {},
      [...baseIds, "saab_j35d"],
      "rp",
      { startRank: 1 }
    );
    const size3 = cacheCore.solveCacheSize();
    stressOk(
      "Solver-Cache: neues Ziel löst nur das neue Ziel (Wiederverwendung)",
      JSON.stringify(added) === JSON.stringify(freshAdded) && size3 === size1 + 1,
      `${size1} -> ${size3} Einträge`
    );
    const removed = cacheCore.solveMany({}, baseIds, "rp", { startRank: 1 });
    stressOk(
      "Solver-Cache: Ziel entfernen erzeugt keinen neuen Eintrag",
      JSON.stringify(removed) === firstString && cacheCore.solveCacheSize() === size3,
      `${cacheCore.solveCacheSize()} Einträge`
    );
    first.plan[0].id = "mutated";
    first.status.saab_jas39e = 0;
    first.total.rp = 0;
    first.gates[0].required = 999;
    const afterMutation = cacheCore.solveMany({}, baseIds, "rp", { startRank: 1 });
    stressOk(
      "Solver-Cache: Rückgabewerte sind Klone, Cache bleibt unverändert",
      JSON.stringify(afterMutation) === firstString,
      `${afterMutation.plan.length} Plan-Knoten`
    );
    const changedStatus = cacheCore.applyStatus({}, "saab_j35d", 2).status;
    const changed = cacheCore.solveMany(changedStatus, baseIds, "rp", { startRank: 1 });
    const freshChanged = coreLib.create(TREES.sweden.aviation).solveMany(
      changedStatus,
      baseIds,
      "rp",
      { startRank: 1 }
    );
    const again = cacheCore.solveMany({}, baseIds, "rp", { startRank: 1 });
    stressOk(
      "Solver-Cache: Statuswechsel invalidiert sauber, alter Status bleibt korrekt",
      JSON.stringify(changed) === JSON.stringify(freshChanged) &&
        changed.total.rp < firstRp &&
        JSON.stringify(again) === firstString &&
        cacheCore.solveCacheSize() > size3,
      `${firstRp} -> ${changed.total.rp} RP · ${cacheCore.solveCacheSize()} Einträge`
    );
    const beforeKeys = cacheCore.solveCacheSize();
    const sl = cacheCore.solveMany({}, baseIds, "sl", { startRank: 1 });
    const freshSl = coreLib.create(TREES.sweden.aviation).solveMany({}, baseIds, "sl", { startRank: 1 });
    const afterSl = cacheCore.solveCacheSize();
    const rank2 = cacheCore.solveMany({}, baseIds, "rp", { startRank: 2 });
    const freshRank2 = coreLib.create(TREES.sweden.aviation).solveMany(
      {},
      baseIds,
      "rp",
      { startRank: 2 }
    );
    const afterRank = cacheCore.solveCacheSize();
    stressOk(
      "Solver-Cache: Zielobjektiv und Startrang sind Teil des Schlüssels",
      JSON.stringify(sl) === JSON.stringify(freshSl) &&
        JSON.stringify(rank2) === JSON.stringify(freshRank2) &&
        afterSl === beforeKeys + 2 &&
        afterRank === beforeKeys + 4 &&
        rank2.total.rp !== firstRp,
      `${beforeKeys} -> ${afterSl} -> ${afterRank} Einträge`
    );
  }

  /* 16-target budget: a fresh cold solve of 16 targets in the largest tree
     must stay within the main-thread budget; repeating uses the result cache. */
  {
    const data = TREES.usa.aviation;
    const all = [];
    for (const segment of data.segments) {
      for (const node of [...(segment.main || []), ...(segment.optional || [])]) {
        if (node && node.id && !all.includes(node.id)) all.push(node.id);
      }
    }
    const targetIds = [data.targetDefault, ...all.filter((id) => id !== data.targetDefault)].slice(0, 16);
    const budgetCore = coreLib.create(data);
    const before = process.hrtime.bigint();
    const result = budgetCore.solveMany({}, targetIds, "rp", { startRank: 1 });
    const coldMs = Number(process.hrtime.bigint() - before) / 1e6;
    const beforeWarm = process.hrtime.bigint();
    const again = budgetCore.solveMany({}, targetIds, "rp", { startRank: 1 });
    const warmMs = Number(process.hrtime.bigint() - beforeWarm) / 1e6;
    stressOk(
      `16-Ziel-Budget: cold < ${PERF_COLD_BUDGET_MS} ms, warm < ${PERF_WARM_BUDGET_MS} ms, Plan korrekt`,
      !result.error &&
        result.plan.filter((entry) => entry.isTarget).length === 16 &&
        result.gatesMet === result.gatesRequired &&
        coldMs < PERF_COLD_BUDGET_MS &&
        warmMs < PERF_WARM_BUDGET_MS &&
        again.plan.length === result.plan.length &&
        again.total.rp === result.total.rp,
      `cold ${coldMs.toFixed(0)} ms · warm ${warmMs.toFixed(2)} ms · Budget ${PERF_COLD_BUDGET_MS}/${PERF_WARM_BUDGET_MS} ms${
        STRICT_PERF ? " (strict)" : ""
      } · ${result.plan.length} vehicles · ${result.gatesMet}/${result.gatesRequired}`
    );
  }

  /* Start rank above the target is ignored, never an empty plan. */
  const aboveBase = usaAviation.solveMany({}, ["f_15ex"], "rp");
  const above = usaAviation.solveMany({}, ["f_15ex"], "rp", { startRank: 9 });
  stressOk(
    "Startrang über dem Ziel wird ignoriert (USA Aviation)",
    above.startRank === 1 && above.total.rp === aboveBase.total.rp && above.plan.length === aboveBase.plan.length,
    `startRank ${above.startRank} · ${num(above.total.rp)} RP · ${above.plan.length} Fahrzeuge`
  );

  /* Extras beyond needBuy are capped for the gate but stay owned. */
  const capCore = coreLib.create({
    segments: [
      {
        line: 0,
        main: [
          { id: "cap_r1", name: "Cap R1", rank: 1, br: "1.0", rp: 0, sl: 0, train: 0 },
          { id: "cap_r2", name: "Cap R2", rank: 2, br: "2.0", rp: 1000, sl: 1000, train: 0 },
        ],
        optional: [],
      },
    ],
    rankRequirements: [1],
    extras: [1, 2, 3, 4, 5].map((n) => ({
      id: `cap_e${n}`,
      name: `Cap E${n}`,
      kind: "premium",
      rank: 1,
      rankSource: "datamine",
      priceType: "ge",
      price: 100,
    })),
  });
  let capStatus = {};
  for (let n = 1; n <= 5; n++) capStatus = capCore.applyStatus(capStatus, `cap_e${n}`, 2).status;
  const capStats = capCore.stats(capStatus);
  stressOk(
    "Extras > needBuy: Gate bleibt auf 1 gekappt, 5 bleiben Besitz",
    capStats.gateCountByRank[0] === 1 && capStats.extraGateByRank[0] === 1 && capStats.extraOwned === 5,
    `gate ${capStats.gateCountByRank[0]}/1 · extraGate ${capStats.extraGateByRank[0]} · owned ${capStats.extraOwned}`
  );

  /* Empty/missing type: no crash, no phantom researchable nodes. */
  let missingType = null;
  try {
    coreLib.create(null);
  } catch (error) {
    missingType = error.message;
  }
  stressOk("Fehlender Typ wirft einen klaren Fehler", /segments/i.test(missingType || ""), missingType || "kein Fehler");
  stressOk("China hat keinen Marine-Typ", !TREES.china.ships && !TREES.china.boats, "ships/boats fehlen");
  const emptyTree = coreLib.create({ segments: [] });
  const emptyStats = emptyTree.stats({});
  stressOk(
    "Leerer Typ: 0 researchable / 0 Extras, kein Absturz",
    emptyStats.researchable === 0 && emptyStats.extraTotal === 0 && emptyTree.nodes.length === 0,
    `${emptyStats.researchable}/${emptyStats.extraTotal}`
  );
  stressOk(
    "Leerer Typ: unbekanntes Ziel bleibt unknown-target",
    emptyTree.solve({}, "missing", "rp").error === "unknown-target",
    emptyTree.solve({}, "missing", "rp").error
  );

  /* Cross-line plans stay closed: AH-6M must plan the foreign UH-1B line. */
  const heliCore = coreLib.create(TREES.usa.helicopters);
  const ah6 = heliCore.solve({}, "ah_6m", "rp");
  const ah6Ids = new Set((ah6.plan || []).map((entry) => entry.id));
  const ah6Closed = (ah6.plan || []).every((entry) =>
    entry.node.prereq.every((parentId) => ah6Ids.has(parentId) || (ah6.status[parentId] || 0) === 2)
  );
  stressOk(
    "Cross-Line-Plan geschlossen: AH-6M plant UH-1B mit",
    !ah6.error && ah6Closed && ah6Ids.has("uh_1b") && ah6.total.rp === 469000 && ah6.plan.length === 3,
    ah6.error || `${ah6.total.rp} RP · ${ah6.plan.length} Fahrzeuge`
  );

  /* Deep synthetic line: the old fixed 100-pass normalizeStatus guard left
     ancestors of a 105-node line open. The worklist must close every prefix
     deterministically while still dropping unknown IDs and preserving extras. */
  const deepLine = coreLib.create({
    segments: [
      {
        line: 0,
        main: Array.from({ length: 105 }, (_, index) => ({
          id: `deep_${index}`,
          name: `Deep ${index}`,
          rank: 1,
          br: "1.0",
          rp: 1000,
          sl: 1000,
          train: 0,
        })),
        optional: [],
      },
    ],
    rankRequirements: [],
    extras: [
      { id: "deep_extra", name: "Deep Extra", kind: "premium", rank: 1, priceType: "ge", price: 100 },
    ],
  });
  const deepOwned = deepLine.normalizeStatus({ deep_104: 2, deep_extra: 2, unknown_id: 2 });
  const deepOpened = deepLine.normalizeStatus({ deep_104: 1 });
  const deepOwnedClosed = Array.from(
    { length: 105 },
    (_, index) => deepOwned[`deep_${index}`] === 2
  ).every(Boolean);
  const deepOpenedClosed = Array.from(
    { length: 105 },
    (_, index) => deepOpened[`deep_${index}`] === 1
  ).every(Boolean);
  stressOk(
    "normalizeStatus: 105-Knoten-Linie hebt alle Vorfahren an (kein 100-Pass-Limit)",
    deepOwnedClosed &&
      deepOpenedClosed &&
      !("unknown_id" in deepOwned) &&
      deepOwned.deep_extra === 2 &&
      Object.keys(deepOwned).filter((id) => id !== "deep_extra").length === 105,
    `deep_0=${deepOwned.deep_0} · deep_104=${deepOwned.deep_104} · ${Object.keys(deepOwned).length} IDs`
  );
}

/* ---------- DOM-free UI helpers (tree-core.js policy functions) ---------- */
let helperChecks = 0;
let helperFailures = 0;

function helperOk(name, condition, detail) {
  if (!checkSelected("helpers", name)) return;
  helperChecks += 1;
  if (condition) {
    console.log(`PASS  helper ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    helperFailures += 1;
    console.error(`FAIL  helper ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

{
  console.log("\nDOM-freie UI-Helfer");
  const trimmed = coreLib.validateProfileName("  Main Account  ");
  helperOk(
    "Profilname: trimmen und gültigen Namen liefern",
    trimmed.ok && trimmed.name === "Main Account" && trimmed.error === null,
    JSON.stringify(trimmed)
  );
  const emptyName = coreLib.validateProfileName("   ");
  const longName = coreLib.validateProfileName("a".repeat(65));
  const maxName = coreLib.validateProfileName("a".repeat(64));
  helperOk(
    "Profilname: leer -> err.nameRequired, 65 Zeichen -> err.nameTooLong, 64 ok",
    !emptyName.ok &&
      emptyName.error === "err.nameRequired" &&
      !longName.ok &&
      longName.error === "err.nameTooLong" &&
      maxName.ok &&
      maxName.name.length === 64,
    `${emptyName.error}/${longName.error}/${maxName.ok}`
  );
  const controlNames = ["a\u0000b", "a\u001fb", "a\u007fb", "a\u0085b", "a\tb"];
  helperOk(
    "Profilname: C0/DEL/C1-Steuerzeichen werden abgelehnt",
    controlNames.every((value) => {
      const result = coreLib.validateProfileName(value);
      return !result.ok && result.error === "err.nameControl";
    }) && coreLib.validateProfileName("Müller").ok,
    `${controlNames.length} Steuerzeichen`
  );
  helperOk(
    "Profil-Slug: Akzente/Leerzeichen normalisieren, leer -> profile",
    coreLib.profileSlug("Main Account") === "main-account" &&
      coreLib.profileSlug("Crème Brûlée") === "creme-brulee" &&
      coreLib.profileSlug("default") === "default" &&
      coreLib.profileSlug("") === "profile" &&
      coreLib.profileSlug("...") === "profile" &&
      coreLib.profileSlug("x".repeat(80)).length === 48,
    coreLib.profileSlug("Crème Brûlée")
  );
  const dup2 = coreLib.uniqueProfileDisplayName("Main Account", ["main account"]);
  const dup3 = coreLib.uniqueProfileDisplayName("Main Account", ["Main Account", "main account (2)"]);
  const customSuffix = coreLib.uniqueProfileDisplayName("Main", ["main"], {
    suffix: (n) => `[${n}]`,
  });
  helperOk(
    "Anzeigename: Duplikate case-insensitiv mit (2)/(3), Suffix anpassbar",
    dup2 === "Main Account (2)" &&
      dup3 === "Main Account (3)" &&
      customSuffix === "Main[2]" &&
      coreLib.uniqueProfileDisplayName("  Fresh  ", []) === "Fresh",
    `${dup2} / ${dup3} / ${customSuffix}`
  );
  const longBase = "n".repeat(64);
  const truncatedName = coreLib.uniqueProfileDisplayName(longBase, [longBase]);
  helperOk(
    "Anzeigename: 64-Zeichen-Grenze wird mit Suffix eingehalten",
    truncatedName.length <= 64 && truncatedName.endsWith(" (2)") && truncatedName.startsWith("n"),
    `${truncatedName.length} Zeichen: ${truncatedName.slice(-8)}`
  );
  helperOk(
    "Profil-ID: default reserviert, Kollision -> Suffix, leerer Slug -> profile",
    coreLib.uniqueProfileId({}, "Main Account") === "main-account" &&
      coreLib.uniqueProfileId({}, "default") === "default-2" &&
      coreLib.uniqueProfileId({ "main-account": {} }, "Main Account") === "main-account-2" &&
      coreLib.uniqueProfileId({ profile: {}, "profile-2": {} }, "...") === "profile-3",
    [
      coreLib.uniqueProfileId({}, "default"),
      coreLib.uniqueProfileId({ "main-account": {} }, "Main Account"),
    ].join(" / ")
  );
  const unsafeProfileIds = ["__proto__", "constructor", "prototype", "toString", "valueOf"].map(
    (name) => coreLib.uniqueProfileId({}, name)
  );
  const unsafeProfileSet = new Set(["__proto__", "constructor", "prototype", "toString", "valueOf"]);
  const protoStore = JSON.parse(
    '{"active":"constructor","profiles":{"default":{"name":"default"},"main":{"name":"Main"},"__proto__":{"name":"Proto"},"constructor":{"name":"Ctor"},"toString":{"name":"Str"}}}'
  );
  helperOk(
    "Profil-ID/Lookup: Prototypen-Schlüssel werden gemieden und nie geerbt",
    unsafeProfileIds.every((id) => typeof id === "string" && id && !unsafeProfileSet.has(id)) &&
      coreLib.uniqueProfileId({}, "constructor") === "constructor-2" &&
      coreLib.uniqueProfileId({}, "prototype") === "prototype-2" &&
      coreLib.activeLocalProfileId(protoStore, "constructor") === "default" &&
      coreLib.activeLocalProfileId(protoStore, "__proto__") === "default" &&
      coreLib.activeLocalProfileId(
        { active: "toString", profiles: { main: { name: "Main" } } },
        "toString"
      ) === "main",
    unsafeProfileIds.join(", ")
  );
  helperOk(
    "Scratch-Erkennung: shared:link/scratch-Flag, Nutzerprofil 'Shared link' bleibt lokal",
    coreLib.isScratchProfile("shared:link", { name: "x" }) === true &&
      coreLib.isScratchProfile("shared:link:2", { scratch: true }) === true &&
      coreLib.isScratchProfile("shared-link", { name: "Shared link" }) === false &&
      coreLib.isScratchProfile("main", { name: "Shared link", scratch: false }) === false,
    "id/flag getrennt vom Anzeigenamen"
  );
  const localStore = {
    active: "shared:link",
    profiles: {
      default: { name: "default" },
      main: { name: "Main Account" },
      "shared-link": { name: "Shared link" },
      "shared:link": { name: "Shared link", scratch: true },
    },
  };
  helperOk(
    "Lokales Profil: gespeicherte ID gewinnt, Scratch fällt auf lokales Profil zurück",
    coreLib.activeLocalProfileId(localStore, "main") === "main" &&
      coreLib.activeLocalProfileId(localStore, null) === "default" &&
      coreLib.activeLocalProfileId(localStore, "shared:link") === "default" &&
      coreLib.activeLocalProfileId(localStore, "shared-link") === "shared-link" &&
      coreLib.activeLocalProfileId(
        { active: "shared:link", profiles: { main: { name: "Main" }, "shared:link": { scratch: true } } },
        null
      ) === "main",
    "saved > active > default > erster lokaler Eintrag"
  );
  helperOk(
    "Hash-Wechsel: gültig anwenden, Back/ungültig aus Scratch zurück, lokal ignorieren",
    coreLib.hashChangeAction({
      hasParam: true,
      hasPayload: true,
      applied: true,
      currentScratch: false,
      unsaved: false,
    }) === "apply-share" &&
      coreLib.hashChangeAction({
        hasParam: false,
        hasPayload: false,
        applied: false,
        currentScratch: true,
        unsaved: false,
      }) === "restore-local" &&
      coreLib.hashChangeAction({
        hasParam: true,
        hasPayload: false,
        applied: false,
        currentScratch: true,
        unsaved: false,
      }) === "restore-local-clear-hash" &&
      coreLib.hashChangeAction({
        hasParam: true,
        hasPayload: true,
        applied: false,
        currentScratch: false,
        unsaved: false,
      }) === "ignore" &&
      coreLib.hashChangeAction({
        hasParam: false,
        hasPayload: false,
        applied: false,
        currentScratch: false,
        unsaved: true,
      }) === "restore-local",
    "apply-share/ignore/restore-local(-clear-hash)"
  );

  /* Start-rank policy: existing ranks only, highest open target limits the
   * choices, ignored stored ranks reset to the first rank. */
  const israelState = coreLib.startRankState(
    [4, 5, 6, 7, 8, 9],
    { t4: 4, t9: 9 },
    ["t9"],
    {}
  );
  helperOk(
    "Startrang: Israel bietet nur IV–VIII für ein Rang-IX-Ziel",
    JSON.stringify(israelState.ranks) === "[4,5,6,7,8,9]" &&
      israelState.first === 4 &&
      israelState.highestOpen === 9 &&
      JSON.stringify(israelState.choices) === "[4,5,6,7,8]",
    JSON.stringify(israelState.choices)
  );
  helperOk(
    "Startrang: normalisieren (erster Rang, gültige Wahl, ignorierte/ungültige Werte)",
    coreLib.normalizeStartRank(2, israelState) === 4 &&
      coreLib.normalizeStartRank(7, israelState) === 7 &&
      coreLib.normalizeStartRank(9, israelState) === 4 &&
      coreLib.normalizeStartRank(99, israelState) === 4 &&
      coreLib.normalizeStartRank("bad", israelState) === 4 &&
      coreLib.normalizeStartRank(6.9, israelState) === 6,
    "2->4, 7->7, 9->4, 99->4, bad->4, 6.9->6"
  );
  const ownedIsraelState = coreLib.startRankState(
    [4, 5, 6, 7, 8, 9],
    { t4: 4, t9: 9 },
    ["t4"],
    { t4: 2 }
  );
  helperOk(
    "Startrang: besessenes Ziel begrenzt nicht, gespeicherter Rang bleibt",
    ownedIsraelState.highestOpen === 0 &&
      JSON.stringify(ownedIsraelState.choices) === "[4,5,6,7,8,9]" &&
      coreLib.normalizeStartRank(7, ownedIsraelState) === 7 &&
      coreLib.normalizeStartRank(2, ownedIsraelState) === 4 &&
      coreLib.normalizeStartRank(99, ownedIsraelState) === 9,
    "alle Ränge IV–IX"
  );
  const gapState = coreLib.startRankState([1, 3, 5, 0, 5], { t5: 5 }, ["t5"], {});
  const heliState = coreLib.startRankState(
    [7, 5, 6, 5],
    { mi_28nm: 7 },
    ["mi_28nm"],
    {}
  );
  helperOk(
    "Startrang: Lücken schnappen aufwärts, Hubschrauber V–VII, Extra ohne Rang ignoriert",
    JSON.stringify(gapState.ranks) === "[1,3,5]" &&
      JSON.stringify(gapState.choices) === "[1,3]" &&
      coreLib.normalizeStartRank(2, gapState) === 3 &&
      JSON.stringify(heliState.ranks) === "[5,6,7]" &&
      JSON.stringify(heliState.choices) === "[5,6]" &&
      coreLib.startRankState([1, 2], { e: null }, ["e"], {}).highestOpen === 0,
    `${gapState.choices.join(",")} / ${heliState.choices.join(",")}`
  );

  /* Sidebar plan echo: direct extra targets count their pending vehicle while
   * owned targets show zero; error solves use the dash placeholder; crew adds
   * training to SL. */
  const pendingDirect = liveCore.solveMany({}, [J35XS], "rp", { startRank: 1 });
  const ownedDirectStatus = liveCore.applyStatus({}, J35XS, 2).status;
  const ownedDirect = liveCore.solveMany(ownedDirectStatus, [J35XS], "rp", { startRank: 1 });
  const pendingMetrics = coreLib.planSummaryMetrics(pendingDirect, { crew: false });
  const ownedMetrics = coreLib.planSummaryMetrics(ownedDirect, { crew: false });
  const errorMetrics = coreLib.planSummaryMetrics({ error: "no-plan" }, { crew: true });
  const researchResult = liveCore.solveMany({}, ["saab_jas39e"], "rp", { startRank: 1 });
  const noCrewMetrics = coreLib.planSummaryMetrics(researchResult, { crew: false });
  const crewMetrics = coreLib.planSummaryMetrics(researchResult, { crew: true });
  helperOk(
    "Sidebar-Plan: offenes Direktziel zählt 1 Fahrzeug (0 RP/SL), gekauft 0",
    pendingMetrics.ok &&
      !pendingMetrics.owned &&
      pendingMetrics.vehicles === 1 &&
      pendingMetrics.rp === 0 &&
      pendingMetrics.sl === 0 &&
      ownedMetrics.ok &&
      ownedMetrics.owned &&
      ownedMetrics.vehicles === 0 &&
      ownedMetrics.rp === 0 &&
      ownedMetrics.sl === 0,
    `offen ${pendingMetrics.vehicles} / gekauft ${ownedMetrics.vehicles}`
  );
  helperOk(
    "Sidebar-Plan: Fehler -> ok:false, Crew addiert Training auf SL",
    errorMetrics.ok === false &&
      errorMetrics.vehicles === null &&
      errorMetrics.rp === null &&
      errorMetrics.sl === null &&
      noCrewMetrics.vehicles === 39 &&
      noCrewMetrics.gatesMet === 8 &&
      noCrewMetrics.sl === researchResult.total.sl &&
      crewMetrics.sl === researchResult.total.sl + researchResult.total.train,
    `${noCrewMetrics.vehicles} Fahrzeuge · SL ${noCrewMetrics.sl} -> ${crewMetrics.sl}`
  );

  /* index.js neutral fallback: without WT_SUMMARY the static placeholders stay
     untouched; with a complete summary the three counts are filled. */
  const runIndexJs = (summary) => {
    const elements = {
      "[data-plan-count]": { textContent: "static count" },
      "[data-plan-trees]": { textContent: "static trees" },
      "[data-plan-nations]": { textContent: "static nations" },
    };
    const browserWindow = {
      WT_I18N: {
        n: (value) => String(value),
        t: (key, params) => `${key}:${JSON.stringify(params)}`,
      },
    };
    if (summary !== undefined) browserWindow.WT_SUMMARY = summary;
    const sandbox = {
      window: browserWindow,
      document: {
        readyState: "complete",
        querySelector: (selector) => elements[selector] || null,
      },
    };
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, "index.js"), "utf8"), sandbox);
    return elements;
  };
  const neutralIndex = runIndexJs(undefined);
  const filledIndex = runIndexJs({ trees: 44, nations: 10, researchable: 2328 });
  const invalidIndex = runIndexJs({ trees: 44, nations: "x" });
  helperOk(
    "index.js: neutrale Platzhalter ohne Summary, Zahlen mit vollständiger Summary",
    neutralIndex["[data-plan-count]"].textContent === "static count" &&
      invalidIndex["[data-plan-trees]"].textContent === "static trees" &&
      filledIndex["[data-plan-count]"].textContent === 'index.tree.li1:{"count":"2328"}' &&
      filledIndex["[data-plan-trees]"].textContent === 'index.tree.trees:{"count":"44"}' &&
      filledIndex["[data-plan-nations]"].textContent ===
        'index.tree.li6:{"nations":"10","trees":"44"}',
    "neutral + 44/10/2328"
  );

  if (!FILTER_NORM) console.log(`\n${helperChecks} UI-Helfer-Checks · ${helperFailures} Fehler`);
}

/* ---------- result hash over 396 solver cases (44 trees × 9) ---------- */
let hashChecks = 0;
let hashFailures = 0;

function hashOk(name, condition, detail) {
  if (!checkSelected("hash", name)) return;
  hashChecks += 1;
  if (condition) {
    console.log(`PASS  hash ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    hashFailures += 1;
    console.error(`FAIL  hash ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

/* Case matrix (44 trees sorted by "nation:type" × 9 deterministic cases):
 *   1 default target, empty status, objective rp, start rank 1
 *   2 default target, empty status, objective sl, start rank 1
 *   3 second researchable target (highest rank != default, order/id tie-break),
 *     empty status, rp, start rank 1
 *   4 multi-target [default, second], empty status, rp, start rank 1
 *   5 default target, empty status, rp, highest existing rank below the
 *     default target (the first rank when the target is in the first rank)
 *   6 same as 5 with objective sl
 *   7 default target, partial status (bought first 3 rank-I nodes by
 *     segment/order/id, researched 4th), rp, start rank 1
 *   8 default target, same partial status plus one owned ranked extra below
 *     the target (or first ranked extra), sl, start rank 1
 *   9 pending direct extra target (lowest rank then id, extras without rank
 *     last), empty status, rp, start rank 1
 * Every result is reduced to its canonical solver fields (objective, start
 * rank, totals, gates, selected/plan order, byRank counts, target results,
 * target path, chosen); the SHA-256 over the sorted case lines is pinned.
 * Deliberate data or solver changes update this hash; accidental tie-break,
 * plan-order or gate-result changes fail. */
{
  const HASH_CHECK_NAME =
    "396-Fall-Matrix: 44 Bäume × 9 Fälle, kanonische Solver-Ergebnisse, SHA-256";
  if (!FILTER_NORM || checkSelected("hash", HASH_CHECK_NAME)) {
    console.log("\nResult-Hash (44 Bäume × 9 Fälle = 396)");
    const EXPECTED_RESULT_HASH =
      "fc342442eb1191ed9eac75d07007a5cd122c1adfc638bfce5ebf01d4a666ef16";
    const canonicalResult = (res) => {
      if (!res || res.error) return { error: res && res.error ? res.error : "missing" };
      return {
        error: null,
        objective: res.objective,
        startRank: res.startRank,
        alreadyOwned: !!res.alreadyOwned,
        allOwned: !!res.allOwned,
        someOwned: !!res.someOwned,
        direct: !!res.direct,
        total: [res.total.rp, res.total.sl, res.total.train, res.total.ge],
        gatesRequired: res.gatesRequired,
        gatesMet: res.gatesMet,
        req: res.req,
        fixed: res.fixed,
        extraCover: res.extraCover,
        gates: res.gates.map((gate) => [
          gate.rank,
          gate.required,
          gate.current,
          gate.bought,
          gate.extra,
          gate.extrasOwned,
          gate.added,
          gate.after,
          gate.needBuy,
          !!gate.met,
        ]),
        selected: res.selected,
        plan: res.plan.map((entry) => [
          entry.id,
          entry.rank,
          entry.segIndex,
          entry.rp,
          entry.sl,
          entry.train,
          !!entry.isTarget,
          !!entry.onPath,
          !!entry.isGate,
          !!entry.extra,
          entry.priceType || "",
          entry.price || 0,
          entry.was,
        ]),
        byRank: res.byRank.map((rank) => [
          rank.rank,
          rank.count,
          rank.rp,
          rank.sl,
          rank.train,
        ]),
        targetResults: res.targetResults.map((target) => [
          target.target && target.target.id,
          target.statusLevel,
          !!target.alreadyOwned,
          target.total.rp,
          target.total.sl,
          target.total.train,
          target.planCount,
          target.error || null,
        ]),
        targetPath: res.targetPath ? [...res.targetPath] : [],
        targets: (res.targets || []).map((target) => target.id),
        chosen: (res.chosen || []).map((entry) => entry.id || JSON.stringify(entry)),
        planCount: res.plan.length,
        selectedCount: res.selected.length,
      };
    };
    const treeKeys = [];
    for (const [nation, types] of Object.entries(TREES)) {
      for (const [type, data] of Object.entries(types || {})) {
        if (data && Array.isArray(data.segments)) treeKeys.push(`${nation}:${type}`);
      }
    }
    treeKeys.sort();
    const lines = [];
    const errors = [];
    for (const key of treeKeys) {
      const [nation, type] = key.split(":");
      const data = TREES[nation][type];
      const treeCore = coreLib.create(data);
      const researchable = treeCore.nodes.filter((node) => !node._extra);
      const defaultNode =
        treeCore.byId.get(data.targetDefault) ||
        researchable
          .slice()
          .sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id))[0];
      const defaultId = defaultNode.id;
      const sortedResearchable = researchable
        .slice()
        .sort(
          (a, b) =>
            b.rank - a.rank || a._order - b._order || a.id.localeCompare(b.id)
        );
      const secondNode =
        sortedResearchable.find((node) => node.id !== defaultId) || defaultNode;
      const ranks = treeCore.ranks;
      const belowTarget = ranks.filter((rank) => rank < defaultNode.rank);
      const maxStart = belowTarget.length ? belowTarget[belowTarget.length - 1] : ranks[0];
      let partialStatus = {};
      const lowestRankNodes = researchable
        .filter((node) => node.rank === ranks[0])
        .slice()
        .sort(
          (a, b) =>
            a._seg - b._seg ||
            a._order - b._order ||
            a.id.localeCompare(b.id)
        );
      for (const node of lowestRankNodes.slice(0, 3)) {
        partialStatus = treeCore.applyStatus(partialStatus, node.id, 2).status;
      }
      if (lowestRankNodes.length > 3) {
        partialStatus = treeCore.applyStatus(partialStatus, lowestRankNodes[3].id, 1).status;
      }
      const rankedExtras = treeCore.extras
        .filter((extra) => extra.rank != null)
        .slice()
        .sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id));
      const gateExtra =
        rankedExtras.find((extra) => extra.rank < defaultNode.rank) || rankedExtras[0] || null;
      const withExtraStatus = gateExtra
        ? treeCore.applyStatus(partialStatus, gateExtra.id, 2).status
        : partialStatus;
      const directExtra =
        treeCore.extras
          .slice()
          .sort(
            (a, b) =>
              (a.rank == null ? 999 : a.rank) - (b.rank == null ? 999 : b.rank) ||
              a.id.localeCompare(b.id)
          )[0] || null;
      const cases = [
        ["default-empty-rp-rank1", [defaultId], {}, "rp", 1],
        ["default-empty-sl-rank1", [defaultId], {}, "sl", 1],
        ["second-empty-rp-rank1", [secondNode.id], {}, "rp", 1],
        ["multi-empty-rp-rank1", [defaultId, secondNode.id], {}, "rp", 1],
        ["default-empty-rp-maxstart", [defaultId], {}, "rp", maxStart],
        ["default-empty-sl-maxstart", [defaultId], {}, "sl", maxStart],
        ["default-partial-rp-rank1", [defaultId], partialStatus, "rp", 1],
        ["default-partial-extra-sl-rank1", [defaultId], withExtraStatus, "sl", 1],
        directExtra
          ? ["direct-extra-empty-rp-rank1", [directExtra.id], {}, "rp", 1]
          : ["fallback-empty", [defaultId], partialStatus, "sl", 1],
      ];
      for (const [name, targets, status, objective, startRank] of cases) {
        const result = treeCore.solveMany(status, targets, objective, { startRank });
        if (!result || result.error) {
          errors.push(`${key}:${name}:${(result && result.error) || "missing"}`);
        }
        const sortedStatus = Object.fromEntries(
          Object.entries(status).sort(([a], [b]) => a.localeCompare(b))
        );
        lines.push(
          JSON.stringify({
            tree: key,
            case: name,
            targets,
            objective,
            startRank,
            status: sortedStatus,
            result: canonicalResult(result),
          })
        );
      }
    }
    const hash = crypto
      .createHash("sha256")
      .update(lines.join("\n"), "utf8")
      .digest("hex");
    hashOk(
      HASH_CHECK_NAME,
      treeKeys.length === 44 &&
        lines.length === 396 &&
        errors.length === 0 &&
        hash === EXPECTED_RESULT_HASH,
      `${lines.length} Fälle aus ${treeKeys.length} Bäumen · Fehler ${errors.length} · SHA-256 ${hash}${
        hash === EXPECTED_RESULT_HASH ? "" : ` (erwartet ${EXPECTED_RESULT_HASH})`
      }`
    );
    if (!FILTER_NORM) console.log(`\n${hashChecks} Result-Hash-Checks · ${hashFailures} Fehler`);
  }
}

/* summary of extras per tree */
if (!FILTER_NORM) {
  console.log("\nExtras pro Nation/Typ (Premium/Event/Staffel)");
  for (const nation of EXPECTED_NATIONS) {
    for (const type of Object.keys(TREES[nation])) {
      const tree = TREES[nation][type];
      const counts = tree.extraCounts || { premium: 0, event: 0, squadron: 0 };
      console.log(
        `  ${treeKey(nation, type).padEnd(18)} ${String(counts.premium).padStart(3)} Premium · ${String(
          counts.event
        ).padStart(3)} Event · ${String(counts.squadron).padStart(2)} Staffel`
      );
    }
  }
}

/* ---------- global vehicle search ---------- */
let searchChecks = 0;
let searchFailures = 0;

function searchOk(name, condition, detail) {
  if (!checkSelected("search", name)) return;
  searchChecks += 1;
  if (condition) {
    console.log(`PASS  search ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    searchFailures += 1;
    console.error(`FAIL  search ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

{
  console.log("\nGlobale Fahrzeugsuche");
  const searchLib = coreLib;
  const index = searchLib.buildSearchIndex(TREES);
  const treeCount = new Set(index.map((entry) => `${entry.nationKey}:${entry.typeKey}`)).size;
  const researchable = index.filter((entry) => !entry.extra).length;
  const extras = index.filter((entry) => entry.extra).length;
  searchOk("Index: 3.384 Fahrzeuge", index.length === 3384, `${index.length}`);
  searchOk("Index: alle 44 Bäume", treeCount === 44, `${treeCount}`);
  searchOk(
    "Index: 2.328 researchable + 1.056 Extras",
    researchable === 2328 && extras === 1056,
    `${researchable} + ${extras}`
  );

  const fletcher = searchLib.searchVehicles(index, "Fletcher");
  searchOk(
    "Fletcher: erster Treffer ist USS Fletcher (USA Bluewater)",
    fletcher.items[0] &&
      fletcher.items[0].id === "us_destroyer_fletcher" &&
      fletcher.items[0].nationKey === "usa" &&
      fletcher.items[0].typeKey === "ships" &&
      fletcher.items[0].kind === "researchable",
    fletcher.items[0] ? `${fletcher.items[0].name} ${fletcher.items[0].nationKey}:${fletcher.items[0].typeKey}` : "kein Treffer"
  );
  searchOk("Fletcher: genau ein Name-Treffer", fletcher.total === 1, `${fletcher.total}`);

  const jas = searchLib.searchVehicles(index, "JAS39E");
  searchOk(
    "JAS39E: erster Treffer ist Sweden Aviation",
    jas.items[0] &&
      jas.items[0].id === "saab_jas39e" &&
      jas.items[0].nationKey === "sweden" &&
      jas.items[0].typeKey === "aviation",
    jas.items[0] ? `${jas.items[0].name} ${jas.items[0].nationKey}:${jas.items[0].typeKey}` : "kein Treffer"
  );
  searchOk(
    "JAS39E: exakt vor Prefix (JAS39EBS)",
    jas.total === 2 && jas.items[1] && jas.items[1].id === "saab_jas39c_hungary",
    `${jas.total} Treffer`
  );

  const iacobi = searchLib.searchVehicles(index, "Iacobi");
  searchOk(
    "Extras: Iacobi's J8A ist Premium",
    iacobi.items[0] &&
      iacobi.items[0].id === "gladiator_j8a_iacobi" &&
      iacobi.items[0].kind === "premium" &&
      iacobi.items[0].extra === true,
    iacobi.items[0] ? `${iacobi.items[0].name} ${iacobi.items[0].kind}` : "kein Treffer"
  );

  const byNationType = searchLib.searchVehicles(index, "USA Bluewater", { limit: 100 });
  searchOk(
    "Nation + Typ: USA Bluewater filtert auf USA-Schiffe",
    byNationType.total === 61 &&
      byNationType.items.every((entry) => entry.nationKey === "usa" && entry.typeKey === "ships"),
    `${byNationType.total} Treffer`
  );
  const byNation = searchLib.searchVehicles(index, "Germany", { limit: 100 });
  searchOk(
    "Nation: Germany filtert auf deutsche Fahrzeuge",
    byNation.total > 0 && byNation.items.every((entry) => entry.nationKey === "germany"),
    `${byNation.total} Treffer`
  );
  const byType = searchLib.searchVehicles(index, "helicopters", { limit: 100 });
  searchOk(
    "Typ: helicopters filtert auf Hubschrauber",
    byType.total > 0 && byType.items.every((entry) => entry.typeKey === "helicopters"),
    `${byType.total} Treffer`
  );

  const rank7 = searchLib.searchVehicles(index, "rank 7", { limit: 100 });
  searchOk(
    "Rang: rank 7 filtert auf Rang VII",
    rank7.total > 0 && rank7.items.every((entry) => entry.rank === 7),
    `${rank7.total} Treffer`
  );
  const rankRoman = searchLib.searchVehicles(index, "rank vii", { limit: 100 });
  searchOk(
    "Rang: rank vii ist derselbe Filter",
    rankRoman.total === rank7.total,
    `${rankRoman.total} === ${rank7.total}`
  );
  const br47 = searchLib.searchVehicles(index, "BR 4.7", { limit: 100 });
  searchOk(
    "BR: BR 4.7 filtert auf 4.7",
    br47.total > 0 && br47.items.every((entry) => entry.br === "4.7"),
    `${br47.total} Treffer`
  );
  const lineLabel = searchLib.searchVehicles(index, "Finland", { limit: 100 });
  searchOk(
    "Linie: keine Liniennamen im Suchindex (Finland trifft nichts)",
    lineLabel.total === 0 &&
      !index.some((entry) => "lineName" in entry || "lineNorm" in entry),
    `${lineLabel.total} Treffer`
  );
  const lineNumber = searchLib.searchVehicles(index, "line 4", { limit: 100 });
  searchOk(
    "Linie: line 4 filtert auf die vierte Linie (0-basiert 3)",
    lineNumber.total > 0 && lineNumber.items.every((entry) => entry.line === 3),
    `${lineNumber.total} Treffer`
  );

  const duplicates = searchLib.searchVehicles(index, "F-16A", { limit: 50 });
  searchOk(
    "Duplikate: F-16A kommt in mehreren Nationen/Typen vor",
    new Set(duplicates.items.map((entry) => `${entry.nationKey}:${entry.typeKey}`)).size > 1,
    `${duplicates.total} Treffer`
  );
  const b239 = searchLib.searchVehicles(index, "B-239");
  searchOk(
    "B-239: eindeutiger Treffer in Sweden Aviation",
    b239.total === 1 &&
      b239.items[0].id === "b_239_finland" &&
      b239.items[0].nationKey === "sweden" &&
      b239.items[0].typeKey === "aviation",
    `${b239.total} Treffer`
  );
  const idSearch = searchLib.searchVehicles(index, "saab_jas39e");
  searchOk(
    "ID-Suche mit Unterstrich: saab_jas39e",
    idSearch.total === 1 && idSearch.items[0].id === "saab_jas39e",
    `${idSearch.total} Treffer`
  );
  const noIdLeak = searchLib.searchVehicles(index, "Fletcher");
  searchOk(
    "Kein ID-Leak ohne Unterstrich: Fletcher findet keine Geniere",
    noIdLeak.total === 1,
    `${noIdLeak.total} Treffer`
  );

  const premium = searchLib.searchVehicles(index, "premium");
  searchOk(
    "Limit: Standard 24 Treffer, Gesamtzahl 809",
    premium.items.length === 24 && premium.total === 809,
    `${premium.items.length}/${premium.total}`
  );
  searchOk(
    "Limit: Hinweisgrund total > items",
    premium.total > premium.items.length,
    `${premium.total} > ${premium.items.length}`
  );
  const limited = searchLib.searchVehicles(index, "premium", { limit: 3 });
  searchOk(
    "Limit: limit 3 wird eingehalten",
    limited.items.length === 3 && limited.total === 809,
    `${limited.items.length}/${limited.total}`
  );
  const clamped = searchLib.searchVehicles(index, "premium", { limit: 500 });
  searchOk("Limit: Obergrenze 100", clamped.items.length === 100, `${clamped.items.length}`);
  const zeroLimit = searchLib.searchVehicles(index, "premium", { limit: 0 });
  searchOk("Limit: 0 fällt auf 24 zurück", zeroLimit.items.length === 24, `${zeroLimit.items.length}`);

  const none = searchLib.searchVehicles(index, "zzzz-not-a-vehicle");
  searchOk("Keine Treffer: leer und total 0", none.items.length === 0 && none.total === 0, `${none.total}`);
  const empty = searchLib.searchVehicles(index, "   ");
  searchOk("Leere Suche: keine Treffer", empty.items.length === 0 && empty.total === 0, `${empty.total}`);
  const emptyIndex = searchLib.searchVehicles([], "Fletcher");
  searchOk("Leerer Index: kein Absturz", emptyIndex.items.length === 0 && emptyIndex.total === 0, "0");

  /* Ranking on a tiny synthetic tree: exact > prefix > substring, extras
     share the exact tier with researchable entries (no kind penalty). */
  const synthetic = {
    testland: {
      aviation: {
        nationKey: "testland",
        typeKey: "aviation",
        segments: [
          {
            line: 0,
            main: [
              { id: "exact", name: "Falcon", rank: 1, br: "1.0", rp: 0, sl: 0 },
              { id: "prefix", name: "Falcon Mk II", rank: 2, br: "2.0", rp: 0, sl: 0 },
              { id: "substring", name: "Super Falcon", rank: 3, br: "3.0", rp: 0, sl: 0 },
              { id: "named", name: "Testbed", rank: 4, br: "4.0", rp: 0, sl: 0 },
            ],
            optional: [],
          },
        ],
        extras: [
          { id: "extra", name: "Falcon", rank: 1, br: "1.0", kind: "premium", priceType: "ge", price: 100 },
        ],
      },
    },
  };
  const syntheticIndex = searchLib.buildSearchIndex(synthetic);
  const ranking = searchLib.searchVehicles(syntheticIndex, "Falcon");
  searchOk(
    "Ranking: exakt vor Prefix vor Substring",
    ranking.items.map((entry) => entry.id).join(",") === "exact,extra,prefix,substring",
    ranking.items.map((entry) => entry.id).join(",")
  );
  searchOk(
    "Ranking: Extras ohne Abzug (exakt gleichauf)",
    ranking.items[0].extra === false && ranking.items[1].extra === true,
    `${ranking.items[0].id}/${ranking.items[1].id}`
  );
  const nameBeforeNation = searchLib.searchVehicles(syntheticIndex, "test");
  searchOk(
    "Ranking: Name vor Nation",
    nameBeforeNation.items[0] && nameBeforeNation.items[0].id === "named",
    nameBeforeNation.items[0] ? nameBeforeNation.items[0].id : "kein Treffer"
  );
  const syntheticRank = searchLib.searchVehicles(syntheticIndex, "rank 2");
  searchOk(
    "Synthetisch: rank 2 filtert",
    syntheticRank.total === 1 && syntheticRank.items[0].id === "prefix",
    `${syntheticRank.total}`
  );
  const syntheticBr = searchLib.searchVehicles(syntheticIndex, "BR 1.0");
  searchOk(
    "Synthetisch: BR 1.0 filtert (researchable + Extra)",
    syntheticBr.total === 2 && syntheticBr.items.every((entry) => entry.br === "1.0"),
    `${syntheticBr.total}`
  );
  const syntheticLine = searchLib.searchVehicles(syntheticIndex, "line 1");
  searchOk(
    "Synthetisch: line 1 filtert researchable, Extras ohne Linie fallen raus",
    syntheticLine.total === 4 && syntheticLine.items.every((entry) => !entry.extra),
    `${syntheticLine.total}`
  );
  const syntheticKind = searchLib.searchVehicles(syntheticIndex, "premium");
  searchOk(
    "Synthetisch: premium filtert Extras",
    syntheticKind.total === 1 && syntheticKind.items[0].kind === "premium",
    `${syntheticKind.total}`
  );
  const syntheticCase = searchLib.searchVehicles(syntheticIndex, "fAlCoN");
  searchOk(
    "Synthetisch: Groß-/Kleinschreibung egal",
    syntheticCase.total === ranking.total,
    `${syntheticCase.total} === ${ranking.total}`
  );
  const syntheticDiacritic = searchLib.buildSearchIndex({
    testland: {
      aviation: {
        nationKey: "testland",
        typeKey: "aviation",
        segments: [{ line: 0, main: [{ id: "umlaut", name: "Zerstörer", rank: 1, br: "1.0" }], optional: [] }],
        extras: [],
      },
    },
  });
  const diacritic = searchLib.searchVehicles(syntheticDiacritic, "zerstorer");
  searchOk(
    "Synthetisch: Diakritika werden normalisiert",
    diacritic.total === 1 && diacritic.items[0].id === "umlaut",
    `${diacritic.total}`
  );
  const parsed = searchLib.parseSearchQuery("USA Bluewater rank 7 BR 4.7 Fletcher");
  searchOk(
    "Parser: Nation/Typ/Rang/BR als Filter, Fletcher als Freitext",
    parsed.nations.join(",") === "usa" &&
      parsed.types.join(",") === "ships" &&
      parsed.ranks.join(",") === "7" &&
      parsed.brs.join(",") === "4.7" &&
      parsed.terms.join(",") === "fletcher",
    JSON.stringify(parsed)
  );

  /* The search index is built lazily on first open (dialog/shortcut) and the
     input is debounced; the scope counter comes from the loaded data. */
  const searchTreeSource = fs.readFileSync(path.join(ROOT, "tree.js"), "utf8");
  const chromeBody =
    (searchTreeSource.match(/function buildGlobalSearchChrome\(\) \{[\s\S]*?\n  \}/) || [""])[0];
  searchOk(
    "Suche: Boot baut keinen Index, Scope-Zähler kommt aus den Daten",
    chromeBody.length > 0 &&
      !/ensureSearchIndex/.test(chromeBody) &&
      /const vehicleCount = allNodeIds\.size/.test(chromeBody) &&
      /searchIndexSize: \(\) => \(globalSearch\.index \? globalSearch\.index\.length : 0\)/.test(
        searchTreeSource
      ) &&
      /ensureSearchIndex\(\)/.test(searchTreeSource),
    "lazy Index + allNodeIds.size"
  );
  searchOk(
    "Suche: Eingabe debounced 100 ms mit Cancel/Flush",
    /GLOBAL_SEARCH_DEBOUNCE_MS = 100/.test(searchTreeSource) &&
      /function scheduleGlobalSearchResults/.test(searchTreeSource) &&
      /clearGlobalSearchTimer\(\)/.test(searchTreeSource) &&
      /function flushGlobalSearchResults/.test(searchTreeSource) &&
      /input\.addEventListener\("input", \(\) => scheduleGlobalSearchResults\(input\.value\)\)/.test(
        searchTreeSource
      ),
    "100 ms + Timer-Abbruch + Flush"
  );
  searchOk(
    "Suche: Pfeile/Enter flushen den Timer, Escape/Close bricht ihn ab",
    /if \(e\.key === "Escape"\) \{\s*e\.preventDefault\(\);\s*closeGlobalSearch\(\);\s*return;\s*\}\s*flushGlobalSearchResults\(\)/.test(
      searchTreeSource
    ) &&
      /function openGlobalSearch[\s\S]{0,300}clearGlobalSearchTimer\(\)/.test(searchTreeSource) &&
      /function closeGlobalSearch\(\) \{\s*clearGlobalSearchTimer\(\)/.test(searchTreeSource),
    "Flush vor Navigation + Cancel bei Escape/Close"
  );
}

/* ---------- i18n: English only ---------- */
let i18nChecks = 0;
let i18nFailures = 0;

function i18nOk(name, condition, detail) {
  if (!checkSelected("i18n", name)) return;
  i18nChecks += 1;
  if (condition) {
    console.log(`PASS  i18n ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    i18nFailures += 1;
    console.error(`FAIL  i18n ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function i18nEq(name, actual, expected) {
  i18nOk(name, actual === expected, `${JSON.stringify(actual)} === ${JSON.stringify(expected)}`);
}

/* i18n.js only needs Intl; it never reads navigator, localStorage, location
   or document any more (the site has one language and no switch). */
function loadI18n() {
  const ctx = { window: {}, Intl };
  ctx.window = { Intl };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "i18n.js"), "utf8"), ctx);
  return ctx.window.WT_I18N;
}

const I18N = loadI18n();
const EN = I18N.DICT;

const render = (value, params) =>
  typeof value === "function" ? value(params || {}) : I18N.interpolate(value, params);

/* Static usage scan: every t("key"), callMessage("key") and message key used
   in the page scripts, and every message key that may reach t() through the
   error/message objects (I18N_KEYS below mirrors those constructors). */
/* Keys that only i18n.js itself or the number/date formatting uses. */
const I18N_OWN_REFS = ["price.ge", "price.sl", "price.unknown"];

/* Dictionary entries that mirror static English HTML (no data-i18n): the
 * labels, legends, dialog copy and meta text are written directly in the
 * pages. They are an exact allowlist, not a namespace prefix: a key listed
 * here must be the one that is actually in the HTML, and a dead sibling key
 * (tree.hint, old extras group labels, …) is removed instead of covered by a
 * broad "tree." / "extras." prefix. */
const I18N_STATIC_HTML = [
  "estimate.aria",
  "estimate.avgRp",
  "estimate.avgSl",
  "estimate.detailIdle",
  "estimate.hint",
  "estimate.placeholderRp",
  "estimate.placeholderSl",
  "estimate.title",
  "extras.label",
  "gates.aria",
  "gates.note",
  "gates.title",
  "index.foot.legal",
  "index.tree.li2",
  "index.tree.li3",
  "index.tree.li4",
  "index.tree.li5",
  "index.tree.link",
  "legend.bought",
  "legend.event",
  "legend.open",
  "legend.planGate",
  "legend.planPath",
  "legend.premium",
  "legend.researched",
  "legend.squadron",
  "legend.target",
  "meta.index.desc",
  "meta.index.title",
  "meta.tree.titleFallback",
  "notes.data",
  "notes.dataSource",
  "notes.legal",
  "notes.privacy",
  "profile.close",
  "profile.closeBtn",
  "profile.create",
  "profile.export",
  "profile.exportAll",
  "profile.foot",
  "profile.import",
  "profile.intro",
  "profile.nameLabel",
  "profile.namePlaceholder",
  "profile.rename",
  "profile.title",
  "spent.close",
  "spent.closeBtn",
  "spent.colExtras",
  "spent.colNation",
  "spent.colOwned",
  "spent.colResearched",
  "spent.colRp",
  "spent.colSl",
  "spent.colType",
  "spent.intro",
  "spent.open",
  "spent.title",
  "summary.aria",
  "summary.count",
  "summary.gates",
  "summary.rp",
  "summary.sl",
  "summary.owned",
  "summary.targets",
  "tree.crew",
  "tree.extras.aria",
  "tree.kindFilter",
  "tree.kindFilter.aria",
  "tree.nation.aria",
  "tree.objective",
  "tree.preset.reset",
  "tree.preset.sl",
  "tree.presets",
  "tree.profile.label",
  "tree.profile.manage",
  "tree.profile.manageTitle",
  "tree.profile.select",
  "tree.reset",
  "tree.search.aria",
  "tree.search.placeholder",
  "tree.share",
  "tree.sidebar.activity",
  "tree.sidebar.plan",
  "tree.sidebar.type",
  "tree.start",
  "tree.targetAdd",
  "tree.update.badge",
];

const I18N_KEYS = {
  errors: [
    "err.maxProfiles", "err.profileNotFound", "err.defaultDelete", "err.nameRequired", "err.nameTooLong",
    "err.nameControl", "err.nameReserved", "err.createFailed", "err.renameFailed", "err.deleteFailed", "err.exportFailed",
    "imp.objectExpected", "imp.ownedArray", "imp.researchedArray", "imp.idStrings",
    "imp.targetsObject", "imp.targetNotObject", "imp.targetsNonString", "imp.fieldArray",
    "imp.fieldNonString", "imp.targetIdString", "imp.targetIdsArray", "imp.tooManyTargets",
    "imp.noProfiles", "imp.tooManyProfiles", "imp.tooManyTotal", "imp.badJson", "imp.failed",
    "imp.storageFailed", "msg.profileNotSaved",
  ],
  dynamic: [
    "nation.usa", "nation.germany", "nation.ussr", "nation.britain", "nation.japan", "nation.china",
    "nation.italy", "nation.france", "nation.sweden", "nation.israel",
    "type.aviation", "type.army", "type.helicopters", "type.ships", "type.boats",
    "tree.store.reason.quota", "tree.store.reason.security",
    "tree.store.reason.unavailable", "tree.store.reason.unknown",
    "status.open", "status.researched", "status.bought",
    "kind.premium", "kind.event", "kind.squadron", "kind.researchable",
    "price.ge", "price.sl", "price.unknown",
    "targets.aria", "targets.ariaOne", "targets.directAria", "targets.directAriaOne",
    "summary.directTargetNoGate", "summary.directTargetNoGateOne",
    "plan.offPlan", "plan.offPlanOne",
    "gates.extraOne", "gates.extraMany",
    "tree.objective.rp", "tree.objective.sl",
    "node.badgeGate",
    "toast.depRemoved", "toast.depRemovedOne", "toast.raised", "toast.raisedOne",
    "toast.shareCopied", "toast.shareManual",
    "msg.shareLoaded", "toast.reopen",
  ],
};

{
  console.log("\nÜbersetzung / i18n · English only");
  const enKeys = Object.keys(EN).sort();
  i18nOk("ein englischer Wörterbuch-Satz", enKeys.length >= 400, `${enKeys.length} Keys`);
  i18nOk(
    "keine zweite Sprache mehr (DICT.de/DICT.en/LANGS/getLang/onChange)",
    !/DICT\.de|DICT\.en|\bLANGS\b|FALLBACK_LANG|getLang|setLang|choose\(|onChange|browserLang|syncSwitches|setLang/i.test(
      fs.readFileSync(path.join(ROOT, "i18n.js"), "utf8")
    ) &&
      Object.keys(I18N).every((name) => /^(LOCALE|DICT|init|t|has|n|roman|kindLabel|formatPrice|dateTime|timeOnly|indexLocale|getFormats|missingKeys|resetMissing|keys|interpolate)$/.test(name)),
    Object.keys(I18N).join(",")
  );
  i18nOk(
    "Sprachwahl-Code weg (wt-lang-v1, ?lang=/#lang=, data-lang-set, boot-i18n)",
    !/wt-lang|readUrlLang|readStored|writeStored|URLSearchParams|data-lang-set|navigator|localStorage/.test(
      fs.readFileSync(path.join(ROOT, "i18n.js"), "utf8")
    ) && !fs.existsSync(path.join(ROOT, "boot-i18n.js")),
    "i18n.js ohne Sprachwahl, boot-i18n.js gelöscht"
  );

  /* No German text left in the dictionary: no umlauts/ß and none of the old
     German UI words. */
  const GERMAN_WORD =
    /[ÄÖÜäöüß]|\b(der|die|das|und|nicht|kein|keine|Ziel|Ziele|Fahrzeug|Fahrzeuge|Forschungsbaum|Besitz|nötig|Rang|Spiel|Spiele|gespeichert|geladen|löschen|schließen)\b/;
  const SAMPLE = { n: "2", count: 2, name: "JAS39E", nation: "Sweden", type: "Aviation", rank: "IX", br: "14.7",
    kind: "Premium", status: "purchased", price: "9,270 GE", prices: "9,270 GE", date: "12/09/2026", dataDate: "2026-12-09",
    commit: "abc", interval: "every 24 h", error: "x", success: "12/08/2026", ge: "9,270", unknown: "", extras: "",
    key: "sweden:aviation", field: "ids", summary: "x", names: "JAS39E", rest: "", targets: "1 target", update: "Update –",
    reason: "browser storage is full",
    crew: "1,000", path: "13", gates: "6", nodes: "1,826", rp: "3,641,000", sl: "10,836,200", owned: "1", researched: "0",
    required: "6", current: "6", added: "3", met: "8", needed: "8", trees: "20", premium: "18", event: "1", squadron: "2",
    hits: "3", total: "56", last: "IX", first: "I", lines: "4", researchable: "56", plan: "met", state: "owned",
    reserve: "", target: "", source: "2026-12-09", shown: "21", extra: "3", bought: "4", list: "rank VII: 1",
    saved: " · 400,000 RP saved", need: "3", ranks: "rank VII: 1", start: "II", objective: "min. RP", nations: "10",
    query: "Fletcher", vehicles: "3,384", existing: "default" };
  const germanValues = enKeys.filter((key) => GERMAN_WORD.test(String(render(EN[key], SAMPLE))));
  i18nOk("keine deutschen Werte im Wörterbuch", germanValues.length === 0, germanValues.join(", ") || `${enKeys.length} Keys geprüft`);

  /* Pages: static English text, no annotations, no switch, <html lang="en">. */
  const htmlFiles = ["index.html", "tree.html", "grind.html"];
  const htmlSources = htmlFiles.map((file) => [file, fs.readFileSync(path.join(ROOT, file), "utf8")]);
  /* The static mirror keys are not used at runtime; they exist only to pin the
     plain-English HTML. Check the real copy, not just the key name: normalize
     whitespace and decode the common entities while keeping the markup, and
     require the rendered DICT text (including tags such as <b>/<span>) in the
     page markup plus the title/aria/placeholder/meta content attributes. A
     drifted sentence or tag fails like a missing key. */
  const normalizeStaticCopy = (value) =>
    String(value)
      .replace(/&nbsp;/g, " ")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ")
      .trim();
  const staticHtmlCopy = htmlSources
    .map(([, html]) => {
      const visible = html.replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, " ");
      const attributes = [...visible.matchAll(/\b(?:title|aria-label|placeholder|content)="([^"]*)"/g)]
        .map((match) => normalizeStaticCopy(match[1]));
      return `${normalizeStaticCopy(visible)} ${attributes.join(" ")}`;
    })
    .join(" ");
  const staticDrift = I18N_STATIC_HTML.filter((key) => {
    const text = normalizeStaticCopy(render(EN[key], {}));
    return !text || !staticHtmlCopy.includes(text);
  });
  i18nOk(
    "statische HTML-Spiegel: DICT-Text und Markup stimmen normalisiert mit der Seite überein",
    staticDrift.length === 0,
    staticDrift.join(", ") || `${I18N_STATIC_HTML.length} Keys`
  );
  const annotated = [];
  const langSwitches = [];
  for (const [file, html] of htmlSources) {
    for (const m of html.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) annotated.push(`${file}:${m[1]}`);
    if (/data-lang-set|data-lang-label|data-lang-current|\?lang=|#lang=/.test(html)) langSwitches.push(file);
  }
  i18nOk("keine data-i18n-Attribute mehr im HTML", annotated.length === 0, annotated.join(", ") || "0 Attribute");
  i18nOk("kein Sprachschalter / ?lang= mehr im HTML", langSwitches.length === 0, langSwitches.join(", ") || "0 Schalter");
  const scriptTags = htmlSources.filter(([, html]) => /boot-i18n\.js/.test(html));
  i18nOk("kein boot-i18n.js-Script mehr", scriptTags.length === 0, scriptTags.map(([file]) => file).join(", ") || "keine");

  const htmlLang = htmlSources.map(([file, html]) => [file, (html.match(/<html[^>]*\blang="([^"]*)"/) || [])[1]]);
  i18nOk(
    "HTML: alle Seiten deklarieren lang=\"en\"",
    htmlLang.every(([, value]) => value === "en"),
    htmlLang.map(([file, value]) => `${file}:${value}`).join(", ")
  );
  const staticTitles = htmlSources.map(([file, html]) => [file, (html.match(/<title[^>]*>([^<]*)<\/title>/) || [])[1]]);
  i18nOk(
    "HTML: Title ist statischer englischer Text ohne Annotation",
    staticTitles.every(([file, title]) => {
      if (/grind/.test(file)) return title === "Redirect — War Thunder Planner";
      const key = /INDEX|^index/.test(file) ? "meta.index.title" : "meta.tree.titleFallback";
      return title && title.replace(/&amp;/g, "&").trim() === String(EN[key]).replace(/&amp;/g, "&");
    }),
    staticTitles.map(([file, title]) => `${file}: ${title}`).join(" | ")
  );
  const indexDesc = htmlSources.find(([file]) => file === "index.html")[1];
  const indexDescTag = (indexDesc.match(/<meta name="description"[^>]*>/) || [""])[0];
  const indexDescContent = (/content="([^"]*)"/.exec(indexDescTag) || [])[1];
  i18nOk(
    "HTML: index meta description entspricht meta.index.desc (ohne data-i18n-title)",
    !/data-i18n-title/.test(indexDescTag) && indexDescContent === String(EN["meta.index.desc"]).replace(/&/g, "&amp;"),
    indexDescContent || "fehlt"
  );
  const pageDescriptions = htmlSources.map(([file, html]) => [
    file,
    (/<meta name="description" content="([^"]*)"/.exec(html) || [])[1] || "",
  ]);
  i18nOk(
    "HTML: jede Seite hat eine statische englische meta description",
    pageDescriptions.every(([, value]) => value.length >= 40 && /[A-Za-z]/.test(value)) &&
      pageDescriptions.every(([, value]) => !/[ÄÖÜäöüß]/.test(value)),
    pageDescriptions.map(([file, value]) => `${file}: ${value.length}`).join(", ")
  );
  const treeHtmlSource = htmlSources.find(([file]) => file === "tree.html")[1];
  const treeStaticTitle = (treeHtmlSource.match(/<title[^>]*>([^<]*)<\/title>/) || [])[1] || "";
  const treeStaticDesc = (/<meta name="description" content="([^"]*)"/.exec(treeHtmlSource) || [])[1] || "";
  const treeStaticSubtitle = (/id="pageSubtitle"[^>]*>([^<]*)</.exec(treeHtmlSource) || [])[1] || "";
  const singleNationWord = /\b(USA|Germany|USSR|Great Britain|Japan|China|Italy|France|Sweden|Israel)\b/;
  i18nOk(
    "tree.html: statischer Titel/Description/Untertitel neutral (keine Nation, kein 44, kein Ground (Army))",
    !/\b44\b/.test(treeStaticDesc) &&
      !/Ground \(Army\)/.test(`${treeStaticTitle} ${treeStaticDesc} ${treeStaticSubtitle}`) &&
      !singleNationWord.test(`${treeStaticTitle} ${treeStaticDesc} ${treeStaticSubtitle}`) &&
      /Research Tree/.test(treeStaticTitle) &&
      treeStaticSubtitle.length > 10,
    `${treeStaticTitle} | ${treeStaticDesc.slice(0, 48)}… | ${treeStaticSubtitle}`
  );

  /* No German plain text or attributes left on any page; the UI is English. */
  const GERMAN_HTML =
    /[ÄÖÜäöüß]|\b(Forschungsbaum|Forschungsbäume|Forschung|Fahrzeug|Fahrzeuge|Ziel|Ziele|Zielpfad|Besitz|Rest|Ausgaben|Suche|Optimierung|Anzeige|Schließen|Hinweise|Spiele?|Linie|Staffel|nötig|kein|keine|nicht|Alle|Kopieren|Exportieren|Importieren|Anlegen|Löschen|Umbenennen|Gesamt|Datenstand|gespeichert|geladen|Rang|Umfang|Kosten|Teilen|Deutsch|offen|erforscht|gekauft)\b/;
  const germanHtml = [];
  for (const [file, html] of htmlSources) {
    const body = html.replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, " ");
    for (const m of body.matchAll(/([\w-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
      const value = m[3] != null ? m[3] : m[4];
      if (GERMAN_HTML.test(value)) germanHtml.push(`${file} @${m[1]}="${value.slice(0, 40)}"`);
    }
    const text = body.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&");
    for (const m of text.matchAll(/[^.!?·|]{1,80}/g)) {
      const value = m[0].replace(/\s+/g, " ").trim();
      if (!value || !GERMAN_HTML.test(value)) continue;
      germanHtml.push(`${file} "${value.slice(0, 60)}"`);
    }
  }
  i18nOk("kein deutscher Text/Attribute im HTML", germanHtml.length === 0, germanHtml.slice(0, 8).join(" | ") || "ok");

  /* grind.html is kept as a redirect page only (old bookmarks), in English. */
  {
    const redirect = fs.readFileSync(path.join(ROOT, "grind.html"), "utf8");
    i18nOk(
      "grind.html leitet auf tree.html um (Meta-Refresh + Link, kein Rechner)",
      /<meta http-equiv="refresh" content="0; url=tree\.html">/.test(redirect) &&
        /<script src="grind-redirect\.js/.test(redirect) &&
        !/<script>location\.replace/.test(redirect) &&
        /href="tree\.html"/.test(redirect) &&
        !/lang="de"/.test(redirect) &&
        !/<script src="grind\.js/.test(redirect) &&
        !/id="target"|id="rankRows"|id="sumRp"/.test(redirect),
      `${redirect.length} Bytes`
    );
  }
  const treePage = htmlSources.find(([file]) => file === "tree.html")[1];
  i18nOk(
    "tree.html: keine Verhaltens-/Technik-Hinweisblöcke mehr (notes-grid, notesTests, notesScope, updateStatus)",
    !/notes-grid|notes\.status\.|notes\.cost\.|notes\.persist\.|notes\.scope\.|id="notesTests"|id="notesScope"|id="updateStatus"|id="sourceDate"|id="updateBadgeText"/.test(treePage) &&
      /id="dataDate"/.test(treePage) &&
      /Progress stays in this browser only/.test(treePage) &&
      /War Thunder Datamine<\/a>/.test(treePage),
    `${treePage.length} Bytes`
  );
  const indexPage = htmlSources.find(([file]) => file === "index.html")[1];
  i18nOk(
    "index.html: Datenstand-/Container-Karte und README-Link entfernt, Disclaimer bleibt",
    !/index\.note\.|index\.foot\.static|index\.hero\.readme|href="README\.md"/.test(indexPage) &&
      /Not an official offering/.test(indexPage),
    `${indexPage.length} Bytes`
  );

  /* Storage failures and keyboard use need visible English copy; the static
     page must not claim "Saved locally" before a write succeeded. */
  const storeCopyKeys = [
    "tree.store.text",
    "tree.store.checking",
    "tree.store.notSaved",
    "tree.store.errorTitle",
    "tree.store.reason.quota",
    "tree.store.reason.security",
    "tree.store.reason.unavailable",
    "tree.store.reason.unknown",
    "toast.storageError",
    "toast.storageRecovered",
  ];
  i18nOk(
    "Speicherzustand: englische Badge-/Toast-Texte",
    storeCopyKeys.every((key) => key in EN) &&
      /Not saved/.test(String(EN["tree.store.notSaved"])) &&
      /NOT saved/.test(String(EN["toast.storageError"])),
    `${storeCopyKeys.length} Keys`
  );
  const treeScript = fs.readFileSync(path.join(ROOT, "tree.js"), "utf8");
  i18nOk(
    "tree.html: <noscript> erklärt JavaScript, statische Daten und Browser-Speicher",
    /<noscript>[\s\S]*?JavaScript is required[\s\S]*?static[\s\S]*?browser[\s\S]*?<\/noscript>/.test(treePage),
    "<noscript> vorhanden"
  );
  i18nOk(
    "Speicherfehler: Badge verlässt 'Saved locally' bei Quota/Security und kehrt nach Erfolg zurück",
    /QuotaExceededError/.test(treeScript) &&
      /SecurityError/.test(treeScript) &&
      /dataset\.mode = "error"/.test(treeScript) &&
      /tree\.store\.notSaved/.test(treeScript) &&
      /noteStorageResult\(true\)/.test(treeScript),
    "Quota/Security + Rückkehr nach Erfolg"
  );
  i18nOk(
    "tree.html: Speicher-Badge startet neutral, nicht als Erfolgsmeldung",
    /id="storeBadge"[^>]*data-mode="checking"/.test(treePage) &&
      /id="storeBadgeText">Checking storage…/.test(treePage) &&
      !/id="storeBadgeText">Saved locally/.test(treePage),
    "data-mode=checking"
  );
  i18nOk(
    "Tastatur: Roving-Tabindex, Pfeile/Home/End, P und Escape in tree.js",
    /tabindex="-1" role="button" aria-keyshortcuts="Enter Space P"/.test(treeScript) &&
      /function applyRoving/.test(treeScript) &&
      /ArrowRight/.test(treeScript) &&
      /"Home"/.test(treeScript) &&
      /"End"/.test(treeScript) &&
      /e\.key === "Escape"/.test(treeScript) &&
      /class="pinbtn[^"]*"[^>]*tabindex="-1"/.test(treeScript),
    "eine Karte pro Gruppe tabbable"
  );
  i18nOk(
    "Globale Suche: Button, Combobox/Listbox, Index, Limit und Reveal in tree.html/tree.js",
    /id="globalSearchOpen"/.test(treePage) &&
      /id="globalSearchModal"/.test(treePage) &&
      /role="combobox"/.test(treePage) &&
      /role="listbox"/.test(treePage) &&
      /aria-controls="globalSearchList"/.test(treePage) &&
      /aria-activedescendant/.test(treeScript) &&
      /buildSearchIndex/.test(treeScript) &&
      /searchVehicles/.test(treeScript) &&
      /GLOBAL_SEARCH_LIMIT = 24/.test(treeScript) &&
      /search-reveal/.test(treeScript) &&
      /e\.key === "Escape"/.test(treeScript),
    "Ctrl/Cmd+K, ARIA-Combobox, 24 Treffer, Reveal"
  );

  /* Script keys: every t()/callMessage() literal and every dynamically built
     key exists in the one dictionary, and nothing is orphaned. */
  const jsFiles = ["tree.js", "index.js", "pwa.js", "tree-core.js"];
  const jsKeys = new Set();
  for (const file of jsFiles) {
    const source = fs.readFileSync(path.join(ROOT, file), "utf8");
    for (const m of source.matchAll(/\bt\(\s*"([^"]+)"/g)) jsKeys.add(m[1]);
    for (const m of source.matchAll(/callMessage\(\s*"([^"]+)"/g)) jsKeys.add(m[1]);
    for (const m of source.matchAll(/(?:errorKey|i18nError)\(\s*"([^"]+)"/g)) jsKeys.add(m[1]);
  }
  const jsStatic = [...jsKeys].sort();
  const jsMissing = jsStatic.filter((key) => !(key in EN));
  i18nOk("alle t()/callMessage()-Keys in den Seiten-Skripten existieren", jsMissing.length === 0, `${jsStatic.length} Keys · fehlend: ${jsMissing.join(", ")}`);
  const dynamicAll = [...new Set([...I18N_KEYS.errors, ...I18N_KEYS.dynamic])];
  const dynamicMissing = dynamicAll.filter((key) => !(key in EN));
  i18nOk("dynamische und Fehler-Keys existieren", dynamicMissing.length === 0, dynamicMissing.join(", ") || `${dynamicAll.length} Keys`);
  const sourceAll = jsFiles.map((file) => fs.readFileSync(path.join(ROOT, file), "utf8")).join("\n");
  const missingSourceKeys = dynamicAll.filter(
    (key) => !sourceAll.includes(key) && !sourceAll.includes(key.replace(/^(nation|type|status|kind|price)\./, ""))
  );
  i18nOk("dynamische Keys werden im Skript tatsächlich gebildet", missingSourceKeys.length === 0, missingSourceKeys.join(", ") || "ok");
  const productionFiles = ["tree.js", "index.js"];
  const rpStringsInJs = productionFiles.filter((file) => {
    const source = fs.readFileSync(path.join(ROOT, file), "utf8");
    return /toLocaleString\(|"de-DE"|"3\.641\.000"|"10\.836\.200"|new Intl\.(NumberFormat|DateTimeFormat)/.test(source);
  });
  i18nOk("keine hartkodierten de-DE-Zahlen/Locales in den Seiten-Skripten", rpStringsInJs.length === 0, rpStringsInJs.join(", ") || "alle Zahlen über I18N.n()/dateTime()");
  const languageState = jsFiles.filter((file) => /WT_I18N\.onChange|WT_I18N\.getLang|setLang\(|data-lang|wt-lang|lang\.switched/.test(fs.readFileSync(path.join(ROOT, file), "utf8")));
  i18nOk("keine Sprachwechsel-Logik in den Seiten-Skripten", languageState.length === 0, languageState.join(", ") || "keine");

  /* Texts are never empty and never leak an unresolved {placeholder}. */
  const empty = enKeys.filter((key) => !String(render(EN[key], { n: "2", count: 2, raw: 2 })).trim());
  i18nOk("keine leeren Texte", empty.length === 0, empty.join(", ") || `${enKeys.length} Keys`);
  const unresolved = enKeys.filter((key) => /\{[^}]+\}/.test(String(render(EN[key], SAMPLE))));
  i18nOk("englische Texte lösen alle Platzhalter auf", unresolved.length === 0, unresolved.map((key) => `${key}: ${render(EN[key], SAMPLE)}`).join(" | ") || "ok");

  /* No orphaned keys: exact allowlist, no namespace prefixes. Every key must
     be referenced literally by a page script, listed as a dynamic/error key,
     built by i18n.js itself, or be one of the static HTML labels above. */
  const staticRefs = [
    ...jsStatic,
    ...I18N_KEYS.dynamic,
    ...I18N_KEYS.errors,
    ...I18N_OWN_REFS,
    ...I18N_STATIC_HTML,
  ];
  const referenced = new Set(staticRefs);
  const missingStatic = I18N_STATIC_HTML.filter((key) => !(key in EN));
  i18nOk(
    "statische HTML-Allowlist ist vollständig und exakt",
    missingStatic.length === 0,
    missingStatic.join(", ") || `${I18N_STATIC_HTML.length} Keys`
  );
  const orphans = enKeys.filter((key) => !referenced.has(key));
  i18nOk("keine verwaisten Keys (exakte Allowlist, keine Namensraum-Praefixe)", orphans.length === 0, orphans.join(", ") || `${enKeys.length} Keys referenziert`);
  const removedKeys = ["lang.switch", "lang.switched", "lang.de", "lang.en", "node.badgeGateLong"];
  const stillThere = removedKeys.filter((key) => key in EN);
  i18nOk("Sprawechsel-Keys restlos entfernt", stillThere.length === 0, stillThere.join(", ") || removedKeys.join(", ") + " fehlen");
  const deadBrandKeys = [
    "brand.planer", "meta.header.title", "nav.home", "nav.tree",
    "brand.tagline", "brand.groundTagline", "brand.helicopterTagline", "brand.navalTagline",
  ];
  i18nOk(
    "tote brand/meta/nav-Keys und #brandTagline-Zweig entfernt",
    deadBrandKeys.every((key) => !(key in EN)) &&
      !/brandTagline|brand\.tagline|brand\.groundTagline|brand\.helicopterTagline|brand\.navalTagline/.test(treeScript) &&
      !deadBrandKeys.some((key) => I18N_STATIC_HTML.includes(key) || I18N_KEYS.dynamic.includes(key)),
    deadBrandKeys.join(", ") + " fehlen"
  );
  const grindDataText = fs.readFileSync(path.join(ROOT, "grind-data.js"), "utf8");
  const treeCoreScript = fs.readFileSync(path.join(ROOT, "tree-core.js"), "utf8");
  i18nOk(
    "Daten: keine Liniennamen im Payload/UI (einheitlich Line N)",
    Object.values(TREES).every((types) =>
      Object.values(types).every((tree) => !("lineNames" in tree))
    ) &&
      !/lineNames|Finnland/.test(grindDataText) &&
      !/lineName|Finnland/.test(treeScript) &&
      !/lineName|Finnland/.test(treeCoreScript) &&
      EN["plan.lineHead"] === "<b>Line {n}</b>" &&
      !/Finnland/.test(String(EN["notes.dataSource"]) + JSON.stringify(EN)),
    EN["plan.lineHead"]
  );
  const grindLeftovers = enKeys.filter((key) => /(^|\.)grind\.|^nav\.grind$|^brand\.grindTagline$|Grind Calculator|grind calculator/i.test(key + " " + EN[key]));
  i18nOk("keine Keys des entfernten Grind-Rechners mehr", grindLeftovers.length === 0, grindLeftovers.join(", ") || "ok");

  /* The page footer is visitor-facing and short: no updater internals, no
     storage/container technology and no test/scraper details. */
  const TECHNICAL_KEYS =
    /^(update\.(standby|none|lastNone|interval|intervalHours|intervalSeconds|disabled|okLabel|okNote|okTitle|starting|startingNote|startingTitle|errorLabel|errorNote|errorTitle|disabledLabel|disabledNote|disabledTitle|unknownTitle|unknownError)|notes\.(title|meta|status\.|cost\.|persist\.|scope\.)|index\.note\.|index\.foot\.static|index\.hero\.readme)$/;
  const technicalKeys = enKeys.filter((key) => TECHNICAL_KEYS.test(key));
  i18nOk("keine Technik-/Updater-Keys für die Seiten-Fußzeile", technicalKeys.length === 0, technicalKeys.join(", ") || "ok");
  const TECHNICAL_WORDS =
    /localStorage|Datamine|datamine|gszabi99|grind-data|name cache|Name-Cache|<code>|\bCommit\b|UPDATE_INTERVAL|24 hours|Container|backup|Backup|wpcost|shop\.blkx|file:\/\/|test-tree|test_update|Snapshot/i;
  /* notes.dataSource is the one allowed source credit; it only links out. */
  const technicalCopy = enKeys.filter((key) => key !== "notes.dataSource" && TECHNICAL_WORDS.test(String(render(EN[key], SAMPLE))));
  i18nOk(
    "keine Techniktexte in den UI-Texten (Datamine, Container, localStorage, Update-Intervall, Tests)",
    technicalCopy.length === 0,
    technicalCopy.join(", ") || `${enKeys.length} Keys geprüft`
  );
  const footerKeys = ["notes.data", "notes.dataSource", "notes.privacy", "notes.legal"];
  i18nOk(
    "Fußzeile: Datenstand, Quelle, lokaler Speicher, Disclaimer",
    footerKeys.every((key) => key in EN) &&
      /dataDate/.test(String(EN["notes.data"])) &&
      /browser/i.test(String(EN["notes.privacy"])) &&
      /export/.test(String(EN["notes.privacy"])),
    footerKeys.join(", ")
  );

  /* Number, price, plural and date formatting is en-US only. */
  const priceEn = (node) => I18N.formatPrice(node, { core: coreLib });
  i18nEq("en-US: JAS39E RP", I18N.n(3641000), "3,641,000");
  i18nEq("en-US: JAS39E SL", I18N.n(10836200), "10,836,200");
  i18nEq("en-US: 1826 vehicles", I18N.n(1826), "1,826");
  i18nEq("en-US: Locale", I18N.indexLocale(), "en-US");
  i18nEq("en-US: 1 match", I18N.t("estimate.gamesUnit", { raw: 1 }), "match");
  i18nEq("en-US: 2 matches", I18N.t("estimate.gamesUnit", { raw: 2 }), "matches");
  i18nEq("en-US: 1 gate", I18N.t("summary.partGates", { n: I18N.n(1), raw: 1 }), "1 gate");
  i18nEq("en-US: 2 gates", I18N.t("summary.partGates", { n: I18N.n(2), raw: 2 }), "2 gates");
  i18nEq("en-US: 1 extra in a rank cell", I18N.t("extras.blockCount", { n: I18N.n(1) }), " · 1 extra");
  i18nEq("en-US: 2 extras in a rank cell", I18N.t("extras.blockCount", { n: I18N.n(2) }), " · 2 extras");
  i18nEq(
    "en-US: 1 spent extra",
    I18N.t("spent.noteExtras", { count: I18N.n(1), ge: "", unknown: "" }),
    " · 1 extra"
  );
  i18nEq(
    "en-US: 2 spent extras",
    I18N.t("spent.noteExtras", { count: I18N.n(2), ge: "", unknown: "" }),
    " · 2 extras"
  );
  i18nEq(
    "en-US: 1 extra without price",
    I18N.t("spent.metaUnknown", { n: I18N.n(1) }),
    " · 1 extra without price"
  );
  i18nEq(
    "en-US: 1 direct vehicle",
    I18N.t("targets.direct", { count: I18N.n(1), ge: "" }),
    "Direct purchase: <b>1</b> vehicle · no RP"
  );
  i18nEq(
    "en-US: 2 direct vehicles",
    I18N.t("targets.direct", { count: I18N.n(2), ge: "" }),
    "Direct purchase: <b>2</b> vehicles · no RP"
  );
  i18nEq(
    "en-US: 1 remaining vehicle",
    I18N.t("targets.rest", { rp: "1,000", sl: "2,000", ge: "", count: I18N.n(1) }),
    "Total left: <b>1,000 RP</b> · <b>2,000 SL</b> · 1 vehicle"
  );
  i18nEq(
    "en-US: 2 remaining vehicles",
    I18N.t("targets.rest", { rp: "1,000", sl: "2,000", ge: "", count: I18N.n(2) }),
    "Total left: <b>1,000 RP</b> · <b>2,000 SL</b> · 2 vehicles"
  );
  i18nEq(
    "en-US: plan with 1 vehicle",
    I18N.t("plan.info", {
      count: I18N.n(1),
      rp: "1,000",
      sl: "2,000",
      ge: "",
      targets: "1 target",
      offPlan: "",
    }),
    "1 vehicle · 1,000 RP · 2,000 SL · 1 target"
  );
  i18nEq(
    "en-US: plan line with 1 vehicle",
    I18N.t("plan.lineSum", { count: I18N.n(1), rp: "1,000", sl: "2,000" }),
    "1 vehicle · 1,000 RP · 2,000 SL"
  );
  i18nEq(
    "en-US: plan extras with 1 vehicle",
    I18N.t("plan.extrasSum", { count: I18N.n(1), ge: "", sl: "", unknown: "" }),
    "1 vehicle"
  );
  i18nEq(
    "en-US: 1 owned extra in the summary",
    I18N.t("summary.ownedNoteExtras", { owned: I18N.n(0), count: I18N.n(1) }),
    " + 0/1 extra"
  );
  i18nEq(
    "en-US: tree meta with 1 extra",
    I18N.t("tree.meta.researchableSpecials", { researchable: I18N.n(12), count: I18N.n(1) }),
    "12 researchable · 1 extra"
  );
  i18nEq(
    "en-US: first target toast",
    I18N.t("toast.targetAdded", { name: "JAS39E", count: I18N.n(1) }),
    "Target added: JAS39E · 1 target."
  );
  i18nEq(
    "en-US: import summary with 1 target",
    I18N.t("imp.summaryOne", {
      name: "Test",
      owned: I18N.n(1),
      researched: I18N.n(0),
      targets: I18N.n(1),
    }),
    "Test: 1 purchased, 0 researched, 1 target"
  );
  i18nEq(
    "en-US: 1 of 1 extra in the extras table",
    I18N.t("extras.tableIntro", { count: I18N.n(1), total: I18N.n(1) }),
    "1 of 1 extra in this tree"
  );
  i18nEq(
    "en-US: 1 extra without a rank",
    I18N.t("extras.noRankSummary", { count: I18N.n(1) }),
    "1 extra without a rank: listed separately, placed in no rank and no gate effect."
  );
  i18nEq("en-US: GE-Preis", priceEn({ priceType: "ge", price: 9270 }), "9,270 GE");
  i18nEq("en-US: Preis unbekannt", priceEn({ priceType: "unknown", price: 0 }), "Price unknown");
  i18nEq("en-US: Preis unbekannt ohne price-Key", priceEn({ priceType: "unknown" }), "Price unknown");
  i18nEq("en-US: Plan-Badge Ziel", I18N.t("node.badgeTarget"), "TARGET");
  i18nEq("en-US: Plan-Badge Pfad", I18N.t("node.badgePath"), "PATH");
  i18nEq("en-US: Plan-Badge Gate", I18N.t("node.badgeGate"), "Gate");
  i18nEq("en-US: Plan-Badge Gate owned", I18N.t("node.badgeGateOwned"), "Gate");
  i18nEq("en-US: Plan-Rolle Gate", I18N.t("node.planGate"), "rank gate");
  i18nEq("en-US: Status purchased", I18N.t("status.bought"), "purchased");
  i18nEq("en-US: Kind Squadron", I18N.t("kind.squadron"), "Squadron");
  i18nEq("en-US: Nation Germany", I18N.t("nation.germany"), "Germany");
  i18nEq("en-US: Typ Army", I18N.t("type.army"), "Ground (Army)");
  i18nEq("en-US: Römisch IX", I18N.roman(9), "IX");
  i18nOk("en-US: Datum MM/DD/YYYY", /^\d{2}\/\d{2}\/\d{4}/.test(I18N.dateTime("2026-12-09T14:30:00Z")), I18N.dateTime("2026-12-09T14:30:00Z"));
  i18nOk(
    "en-US: partPath Plural (1 target path / 2 target paths)",
    I18N.t("summary.partPath", { n: I18N.n(1), raw: 1 }) === "1 target path" &&
      I18N.t("summary.partPath", { n: I18N.n(2), raw: 2 }) === "2 target paths" &&
      I18N.t("summary.partPath", { n: "1" }) === "1 target path" &&
      I18N.t("summary.partPath", { n: "2" }) === "2 target paths",
    I18N.t("summary.partPath", { n: "2", raw: 2 })
  );
  const sampleTime = new Date(2026, 11, 9, 14, 30, 0);
  const formattedSampleTime = I18N.getFormats().time.format(sampleTime);
  i18nOk(
    "en-US: timeOnly parst Date, ISO-String und Timestamp",
    I18N.timeOnly(sampleTime) === formattedSampleTime &&
      I18N.timeOnly(sampleTime.toISOString()) === formattedSampleTime &&
      I18N.timeOnly(sampleTime.getTime()) === formattedSampleTime &&
      /^\d{2}:\d{2}\s[AP]M$/.test(formattedSampleTime),
    `${formattedSampleTime} · ${I18N.timeOnly(sampleTime.toISOString())}`
  );
  i18nOk(
    "en-US: timeOnly behandelt null/undefined/ungueltig wie dateTime",
    I18N.timeOnly(null) === "–" &&
      I18N.timeOnly(undefined) === "–" &&
      I18N.timeOnly("") === "–" &&
      I18N.timeOnly("not-a-date") === "not-a-date" &&
      I18N.timeOnly("not-a-date") === I18N.dateTime("not-a-date") &&
      I18N.timeOnly(new Date(NaN)) === String(new Date(NaN)),
    `${JSON.stringify([I18N.timeOnly(null), I18N.timeOnly("not-a-date")])}`
  );
  i18nEq("priceText default ohne n()", coreLib.priceText({ priceType: "ge", price: 9270 }, { t: I18N.t }), "9,270 GE");

  /* Unknown keys are reported, never printed as a raw key. */
  I18N.resetMissing();
  i18nEq("Fallback: unbekannter Key liefert den Key", I18N.t("key.der.nicht.existiert"), "key.der.nicht.existiert");
  i18nEq("Fallback: fehlende Keys werden gemeldet", I18N.missingKeys().join(","), "key.der.nicht.existiert");

  /* Canonical state stays language-neutral: share links and profile exports
     carry IDs/status only, never a language. */
  const payload = {
    v: 3,
    tree: "sweden:aviation",
    t: "saab_jas39e",
    trees: { "sweden:aviation": { ids: ["saab_jas39e", "saab_105g"], o: "rp" } },
    c: 1,
    s: liveCore.applyStatus({}, "saab_105g", 2).status,
  };
  const share = coreLib.encodeShare(payload);
  i18nEq("State: Share-Link ist stabil", coreLib.encodeShare(coreLib.decodeShare(share)), share);
  i18nOk("State: Share-Link enthält keine Sprachwahl", !/lang=/.test(share) && !/wt-lang/.test(share), `${share.length} Zeichen`);

  /* Toast entries keep keys + params and resolve through t(); mirrors
     messageText() in tree.js. */
  const toastEntry = {
    parts: [
      { key: "toast.status", params: { name: "JAS39E", statusFrom: "status.researched" } },
      { key: "toast.targetAdded", params: { name: "JAS39E", count: I18N.n(3) } },
    ],
  };
  const message = (entry) =>
    entry.parts
      .map((part) => {
        const params = { ...part.params };
        if (params.statusFrom) {
          params.status = I18N.t(params.statusFrom);
          delete params.statusFrom;
        }
        return I18N.t(part.key, params);
      })
      .join("");
  const toast = message(toastEntry);
  i18nOk(
    "Toast: Key + Params ergeben englischen Text",
    /JAS39E → researched\./.test(toast) && /Target added: JAS39E · 3 targets\./.test(toast) && !/[ÄÖÜäöüß]/.test(toast),
    toast
  );

  if (!FILTER_NORM) console.log(`\n${i18nChecks} i18n-Checks · ${i18nFailures} Fehler`);
}

/* ---------- PWA: manifest, icons, service worker, registration ---------- */
let pwaChecks = 0;
let pwaFailures = 0;

function pwaOk(name, condition, detail) {
  if (!checkSelected("pwa", name)) return;
  pwaChecks += 1;
  if (condition) {
    console.log(`PASS  pwa ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    pwaFailures += 1;
    console.error(`FAIL  pwa ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function pngSize(file) {
  const buffer = fs.readFileSync(file);
  if (buffer.length < 24 || buffer.toString("ascii", 1, 4) !== "PNG") return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

{
  console.log("\nPWA / Manifest + Service Worker");
  const manifestPath = path.join(ROOT, "manifest.webmanifest");
  const swPath = path.join(ROOT, "sw.js");
  const pwaPath = path.join(ROOT, "pwa.js");
  const manifestSource = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, "utf8") : "";
  const swSource = fs.existsSync(swPath) ? fs.readFileSync(swPath, "utf8") : "";
  const pwaSource = fs.existsSync(pwaPath) ? fs.readFileSync(pwaPath, "utf8") : "";
  let manifest = null;
  try {
    manifest = JSON.parse(manifestSource);
  } catch (error) {
    manifest = null;
  }

  pwaOk(
    "Manifest, Worker, Bootstrap und Icons liegen im Repository",
    ["manifest.webmanifest", "sw.js", "pwa.js", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png", "icons/apple-touch-icon.png"].every(
      (file) => fs.existsSync(path.join(ROOT, file))
    ),
    "manifest + sw + pwa + 4 PNGs"
  );
  pwaOk("Manifest ist gültiges JSON", !!manifest && typeof manifest === "object", manifest ? "JSON" : "Parse-Fehler");
  pwaOk(
    "Manifest: name/short_name/description/start_url/scope",
    !!manifest &&
      typeof manifest.name === "string" &&
      manifest.name.length > 0 &&
      typeof manifest.short_name === "string" &&
      manifest.short_name.length > 0 &&
      typeof manifest.description === "string" &&
      manifest.description.length > 0 &&
      manifest.start_url === "./tree.html" &&
      manifest.scope === "./",
    manifest ? `${manifest.name} · ${manifest.start_url}` : "fehlt"
  );
  pwaOk(
    "Manifest: standalone display, dark theme/background",
    !!manifest &&
      manifest.display === "standalone" &&
      /^#[0-9a-f]{6}$/i.test(manifest.theme_color || "") &&
      /^#[0-9a-f]{6}$/i.test(manifest.background_color || "") &&
      manifest.theme_color.toLowerCase() === "#1d232a" &&
      manifest.background_color.toLowerCase() === "#1d232a",
    manifest ? `${manifest.display} · ${manifest.theme_color}` : "fehlt"
  );
  const startUrl = manifest ? new URL(manifest.start_url, "https://example.test/") : null;
  const scopeUrl = manifest ? new URL(manifest.scope, "https://example.test/") : null;
  pwaOk(
    "Manifest: start_url liegt im scope",
    !!startUrl && !!scopeUrl && startUrl.href.startsWith(scopeUrl.href),
    startUrl && scopeUrl ? `${startUrl.pathname} in ${scopeUrl.pathname}` : "fehlt"
  );

  const icons = (manifest && Array.isArray(manifest.icons) ? manifest.icons : []).map((icon) => {
    const size = icon.sizes || "";
    const file = path.join(ROOT, String(icon.src || "").replace(/^\.\//, ""));
    return { ...icon, size, file, png: fs.existsSync(file) ? pngSize(file) : null };
  });
  const icon192 = icons.find((icon) => icon.size === "192x192");
  const icon512 = icons.find((icon) => icon.size === "512x512" && /(^|\s)any(\s|$)/.test(icon.purpose || "any"));
  const maskable = icons.find((icon) => icon.size === "512x512" && /maskable/.test(icon.purpose || ""));
  pwaOk(
    "Icons: 192x192 und 512x512 vorhanden und echte PNGs",
    !!icon192 && !!icon512 && !!icon192.png && !!icon512.png &&
      icon192.png.width === 192 && icon192.png.height === 192 &&
      icon512.png.width === 512 && icon512.png.height === 512,
    icon192 && icon512 ? `${icon192.png.width} / ${icon512.png.width}` : "fehlt"
  );
  pwaOk(
    "Icons: maskable 512x512 und Apple-Touch-Icon 180x180",
    !!maskable && !!maskable.png && maskable.png.width === 512 && maskable.png.height === 512 &&
      (() => {
        const apple = pngSize(path.join(ROOT, "icons", "apple-touch-icon.png"));
        return !!apple && apple.width === 180 && apple.height === 180;
      })(),
    maskable ? `maskable ${maskable.png ? maskable.png.width : "?"} · apple 180` : "fehlt"
  );
  pwaOk(
    "Manifest: alle Icon-Pfade relativ und vorhanden",
    icons.length >= 3 && icons.every((icon) => icon.src && !/^[a-z]+:/i.test(icon.src) && fs.existsSync(icon.file)),
    icons.map((icon) => icon.src).join(", ")
  );

  pwaOk(
    "Worker: versionierter Cache und Precaching der App-Shell",
    /const CACHE_PREFIX = "wt-pwa-"/.test(swSource) &&
      /const CACHE_VERSION = "/.test(swSource) &&
      /const CACHE_NAME = `\$\{CACHE_PREFIX\}\$\{CACHE_VERSION\}`/.test(swSource) &&
      /cache\.addAll\(/.test(swSource),
    "wt-pwa-<version> + addAll"
  );
  const shellRequired = [
    "./index.html", "./tree.html", "./grind.html", "./style.css", "./tree.css",
    "./i18n.js", "./index.js", "./tree-core.js", "./tree.js", "./pwa.js", "./grind-redirect.js",
    "./manifest.webmanifest", "./icons/icon-192.png", "./icons/icon-512.png",
    "./icons/icon-maskable-512.png", "./icons/apple-touch-icon.png",
  ];
  pwaOk(
    "Worker: App-Shell vollständig im Precache",
    shellRequired.every((entry) => swSource.includes(`"${entry}"`)),
    `${shellRequired.length} Shell-Dateien`
  );
  pwaOk(
    "Worker: Datenstand (grind-data.js, site-summary.js) im Precache",
    /const DATA_FILES = \["grind-data\.js", "site-summary\.js", "update-status\.json"\]/.test(swSource) &&
      swSource.includes('"./grind-data.js"') &&
      swSource.includes('"./site-summary.js"'),
    "Daten + Status"
  );
  pwaOk(
    "Worker: Daten network-first mit Cache-Fallback",
    /function networkFirstData/.test(swSource) &&
      /cache: "no-store"/.test(swSource) &&
      /cache\.match\(key\)/.test(swSource) &&
      /isDataRequest\(url\)/.test(swSource),
    "network-first + Fallback"
  );
  pwaOk(
    "Worker: Navigation network-first mit Cache-Fallback",
    /function networkFirstNavigation/.test(swSource) &&
      /request\.mode === "navigate"/.test(swSource) &&
      /cache\.match\(request, \{ ignoreSearch: true \}\)/.test(swSource),
    "Navigation"
  );
  pwaOk(
    "Worker: statische Assets stale-while-revalidate (Icons)",
    /function staleWhileRevalidate/.test(swSource) &&
      /event\.waitUntil\(network\)/.test(swSource) &&
      /isStaticAsset\(url\)/.test(swSource),
    "SWR"
  );
  pwaOk(
    "Worker: JS/CSS mit ?v=-Query network-first (kein veralteter Code-Cache, 5xx-Fallback)",
    /function isCodeAsset/.test(swSource) &&
      /function networkFirstCode/.test(swSource) &&
      /isCodeAsset[\s\S]{0,200}css\|js\|mjs\|webmanifest/.test(swSource) &&
      swSource.indexOf("if (isCodeAsset(url))") >= 0 &&
      swSource.indexOf("if (isCodeAsset(url))") < swSource.indexOf("if (isStaticAsset(url))") &&
      /networkFirstCode\(request, url\)/.test(swSource) &&
      /response\.status >= 500/.test(swSource.slice(swSource.indexOf("function networkFirstCode"), swSource.indexOf("async function staleWhileRevalidate"))) &&
      /putCachedResponse\(cache, key, response, key, "code"\)/.test(swSource) &&
      /ignoreSearch: true/.test(swSource),
    "isCodeAsset -> networkFirstCode vor SWR + 5xx-Fallback"
  );
  pwaOk(
    "Worker: Cache-Schutz (Status 200, basic, nicht redirected, same-origin, Content-Type) + put-Fehler isoliert",
    /function isCacheableResponse/.test(swSource) &&
      /response\.status !== 200/.test(swSource) &&
      /response\.type !== "basic"/.test(swSource) &&
      /response\.redirected/.test(swSource) &&
      /function mimeMatches/.test(swSource) &&
      /function putCachedResponse/.test(swSource) &&
      /await cache\.put\(key, copy\)/.test(swSource) &&
      /try\s*\{[\s\S]{0,160}cache\.put\(key, copy\)[\s\S]{0,120}catch \(error\)/.test(swSource),
    "isCacheableResponse + putCachedResponse"
  );
  pwaOk(
    "HTML: versionierte Asset-Queries ?v=2026-12-27.2",
    ["index.html", "tree.html", "grind.html"].every((file) =>
      /\?v=2026-12-27\.2/.test(fs.readFileSync(path.join(ROOT, file), "utf8"))
    ),
    "?v=2026-12-27.2"
  );
  pwaOk(
    "Worker: alte Caches werden gelöscht",
    /caches\.keys\(\)/.test(swSource) &&
      /key\.startsWith\(CACHE_PREFIX\) && key !== CACHE_NAME/.test(swSource) &&
      /caches\.delete\(key\)/.test(swSource),
    "Cleanup"
  );
  pwaOk(
    "Worker: skipWaiting/clients.claim ohne erzwungenen Reload",
    /self\.skipWaiting\(\)/.test(swSource) &&
      /self\.clients\.claim\(\)/.test(swSource) &&
      !/location\.reload|clients\.matchAll/.test(swSource),
    "kein Reload-Loop"
  );
  pwaOk(
    "Worker: nur same-origin GET, keine externen Ziele",
    /request\.method !== "GET"/.test(swSource) &&
      /url\.origin !== self\.location\.origin/.test(swSource) &&
      !/fetch\(["']https?:/i.test(swSource),
    "same-origin"
  );

  pwaOk(
    "pwa.js: Registrierung nur auf http(s), mit Fehlerfang",
    /location\.protocol !== "http:" && window\.location\.protocol !== "https:"/.test(pwaSource) &&
      /navigator\.serviceWorker\.register\("sw\.js", \{ scope: "\.\/" \}\)/.test(pwaSource) &&
      /\.catch\(function \(\)/.test(pwaSource) &&
      !/location\.reload/.test(pwaSource),
    "Protokoll-Guard + catch"
  );
  pwaOk(
    "pwa.js: Offline-Hinweis über online/offline-Events",
    /navigator\.onLine === false/.test(pwaSource) &&
      /addEventListener\("online"/.test(pwaSource) &&
      /addEventListener\("offline"/.test(pwaSource) &&
      /data-connection/.test(pwaSource),
    "online/offline"
  );

  const pwaPages = ["index.html", "tree.html"].map((file) => [file, fs.readFileSync(path.join(ROOT, file), "utf8")]);
  pwaOk(
    "index.html und tree.html tragen Manifest, Theme und Apple-Icon",
    pwaPages.every(([, html]) =>
      /<template id="pwaManifest"><link rel="manifest" href="manifest\.webmanifest"><\/template>/.test(html) &&
      /<meta name="theme-color" content="#1d232a">/.test(html) &&
      /<link rel="apple-touch-icon" href="icons\/apple-touch-icon\.png">/.test(html)
    ) &&
      /function activateManifest/.test(pwaSource) &&
      /document\.head\.appendChild\(template\.content\.cloneNode\(true\)\)/.test(pwaSource),
    "Template + theme-color + apple-touch-icon + Aktivierung"
  );
  pwaOk(
    "index.html und tree.html laden pwa.js und enthalten den Offline-Hinweis",
    pwaPages.every(([, html]) =>
      /<script src="pwa\.js\?v=/.test(html) &&
      /id="offlineHintText"/.test(html) &&
      /class="[^"]*offline-hint/.test(html)
    ),
    "pwa.js + #offlineHintText"
  );
  const styleCss = fs.readFileSync(path.join(ROOT, "style.css"), "utf8");
  pwaOk(
    "style.css: Offline-Hinweis standardmäßig verborgen, nur offline sichtbar",
    /\.offline-hint\s*\{\s*display:\s*none;/.test(styleCss) &&
      /html\[data-connection="offline"\]\s+\.offline-hint\s*\{\s*display:\s*block;/.test(styleCss),
    "display none/block"
  );
  pwaOk(
    "i18n: Offline-Text im einen Wörterbuch und in pwa.js referenziert",
    typeof EN["pwa.offline"] === "string" &&
      /offline/i.test(EN["pwa.offline"]) &&
      /t\("pwa\.offline"\)/.test(pwaSource),
    EN["pwa.offline"] ? "pwa.offline" : "fehlt"
  );

  const nginxSource = fs.readFileSync(path.join(ROOT, "nginx.conf"), "utf8");
  pwaOk(
    "nginx: Manifest-MIME application/manifest+json",
    /location = \/manifest\.webmanifest\s*\{[^}]*default_type application\/manifest\+json;/.test(nginxSource),
    "manifest.webmanifest"
  );
  pwaOk(
    "nginx: sw.js ohne langlebigen Cache",
    /location = \/sw\.js\s*\{[^}]*expires -1;/.test(nginxSource),
    "sw.js no-cache"
  );
  pwaOk(
    "nginx: Icons mit Cache-Regel",
    /location \^~ \/icons\/\s*\{[^}]*expires 30d;/.test(nginxSource),
    "icons 30d"
  );
  pwaOk(
    "CSP: worker-src 'self' und manifest-src 'self'",
    /worker-src 'self'/.test(nginxSource) && /manifest-src 'self'/.test(nginxSource),
    "CSP"
  );
  const dockerSource = fs.readFileSync(path.join(ROOT, "Dockerfile"), "utf8");
  const ignoreSource = fs.readFileSync(path.join(ROOT, ".dockerignore"), "utf8");
  pwaOk(
    "Dockerfile: Manifest, Worker, pwa.js und Icons im Runtime-Image",
    /manifest\.webmanifest/.test(dockerSource) &&
      /sw\.js/.test(dockerSource) &&
      /pwa\.js/.test(dockerSource) &&
      /COPY icons\//.test(dockerSource),
    "COPY"
  );
  pwaOk(
    ".dockerignore schließt die PWA-Dateien nicht aus",
    !/^\s*(manifest\.webmanifest|sw\.js|pwa\.js|icons\/?)\s*$/m.test(ignoreSource),
    "nicht ignoriert"
  );

  /* Functional service-worker probe: load sw.js in a sandbox with a fake
     CacheStorage and a scripted fetch(), then drive the real fetch listener.
     This pins network-first with HTTP-error cache fallback (5xx and 404 for
     data, 5xx for navigation) without needing a browser or a server. */
  const swProbeScript = String.raw`
const fs = require("fs");
const vm = require("vm");
const source = fs.readFileSync(process.argv[1], "utf8");
const SCOPE = "https://planner.test/";
function rawKey(req) {
  if (typeof req === "string") return req;
  return req.url || String(req);
}
function keyOf(req) {
  const url = new URL(rawKey(req));
  url.search = "";
  url.hash = "";
  return url.href;
}
function createSandbox() {
  const entries = new Map();
  let putError = null;
  const cache = {
    async match(request, options) {
      const raw = rawKey(request);
      if (entries.has(keyOf(raw))) return entries.get(keyOf(raw)).clone();
      if (options && options.ignoreSearch) {
        for (const [key, value] of entries) {
          if (new URL(key).pathname === new URL(raw).pathname) return value.clone();
        }
      }
      return undefined;
    },
    async put(request, response) {
      if (putError) throw putError;
      entries.set(keyOf(rawKey(request)), response.clone());
    }
  };
  const listeners = {};
  const fetchCalls = [];
  let fetchImpl = async () => new Response("no-fetch-mock");
  const sandbox = {
    URL, Request, Response, Headers, Set, Promise, console,
    caches: {
      async open() { return cache; },
      async keys() { return []; },
      async delete() { return true; }
    },
    fetch: async (request, init) => {
      fetchCalls.push({ url: rawKey(request), init });
      return fetchImpl(request, init);
    },
    self: {
      registration: { scope: SCOPE },
      location: { origin: new URL(SCOPE).origin },
      addEventListener(type, fn) { listeners[type] = fn; },
      async skipWaiting() {},
      clients: { async claim() {} }
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: "sw.js" });
  return {
    cache, fetchCalls,
    setFetch(fn) { fetchImpl = fn; },
    setPutError(error) { putError = error; },
    has(path) { return entries.has(new URL(path, SCOPE).href); },
    put(path, body) {
      entries.set(new URL(path, SCOPE).href, new Response(body, { status: 200 }));
    },
    dispatch(request) {
      let promise = null;
      listeners.fetch({
        request,
        respondWith(value) { promise = value; },
        waitUntil() {}
      });
      if (!promise) throw new Error("fetch listener did not respondWith");
      return promise;
    }
  };
}
function reply(status, body, options) {
  const opts = options || {};
  const response = new Response(body, {
    status,
    headers: { "Content-Type": opts.contentType || "text/html" }
  });
  Object.defineProperty(response, "type", { value: opts.type || "basic" });
  Object.defineProperty(response, "url", {
    value: opts.url !== undefined ? opts.url : ""
  });
  Object.defineProperty(response, "redirected", { value: !!opts.redirected });
  return response;
}
(async () => {
  const results = [];
  const add = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || "" });
  const dataRequest = (file) => ({ method: "GET", mode: "cors", url: SCOPE + file });
  const codeRequest = (file) => ({ method: "GET", mode: "cors", url: SCOPE + file });
  const navRequest = (file) => ({ method: "GET", mode: "navigate", url: new URL(file, SCOPE).href });
  const staticRequest = (file) => ({ method: "GET", mode: "cors", url: SCOPE + file });

  {
    const s = createSandbox();
    s.put("grind-data.js", "old-stand");
    s.setFetch(async (request) => reply(200, "new-stand", {
      contentType: "text/javascript", url: rawKey(request)
    }));
    const response = await s.dispatch(dataRequest("grind-data.js"));
    const body = await response.text();
    const cached = await (await s.cache.match(SCOPE + "grind-data.js")).text();
    add("data_ok", body === "new-stand" && cached === "new-stand" &&
      s.fetchCalls.length === 1 && s.fetchCalls[0].init.cache === "no-store",
      JSON.stringify({ body, cached }));
  }
  {
    const s = createSandbox();
    s.put("grind-data.js", "cached-stand");
    s.setFetch(async () => reply(503, "proxy error"));
    const response = await s.dispatch(dataRequest("grind-data.js"));
    const body = await response.text();
    const cached = await (await s.cache.match(SCOPE + "grind-data.js")).text();
    add("data_503_cached", body === "cached-stand" && cached === "cached-stand" && response.status === 200,
      JSON.stringify({ body, status: response.status, cached }));
  }
  {
    const s = createSandbox();
    s.put("site-summary.js", "cached-summary");
    s.setFetch(async () => reply(404, "not found"));
    const response = await s.dispatch(dataRequest("site-summary.js"));
    add("data_404_cached", (await response.text()) === "cached-summary", "Fallback auf gecachten Datenstand");
  }
  {
    const s = createSandbox();
    s.setFetch(async () => reply(500, "network-500"));
    const response = await s.dispatch(dataRequest("grind-data.js"));
    add("data_500_miss", (await response.text()) === "network-500" && response.status === 500,
      "ohne Cache wird die Netzwerkantwort durchgereicht");
  }
  {
    const s = createSandbox();
    s.setFetch(async () => reply(404, "network-404"));
    const response = await s.dispatch(dataRequest("update-status.json"));
    add("data_404_miss", (await response.text()) === "network-404" && response.status === 404,
      "ohne Cache bleibt 404 erhalten");
  }
  {
    const s = createSandbox();
    s.put("grind-data.js", "cached-stand");
    s.setFetch(async (request) => reply(206, "partial-stand", {
      contentType: "text/javascript", url: rawKey(request)
    }));
    const response = await s.dispatch(dataRequest("grind-data.js"));
    const body = await response.text();
    const cached = await (await s.cache.match(SCOPE + "grind-data.js")).text();
    add("data_partial_206_not_cached", response.status === 206 && body === "partial-stand" &&
      cached === "cached-stand", JSON.stringify({ status: response.status, cached }));
  }
  {
    const s = createSandbox();
    s.put("grind-data.js", "cached-stand");
    s.setFetch(async (request) => reply(200, "redirected-stand", {
      contentType: "text/javascript", url: rawKey(request), redirected: true
    }));
    const response = await s.dispatch(dataRequest("grind-data.js"));
    const body = await response.text();
    const cached = await (await s.cache.match(SCOPE + "grind-data.js")).text();
    add("data_redirected_not_cached", body === "redirected-stand" && cached === "cached-stand",
      JSON.stringify({ body, cached }));
  }
  {
    const s = createSandbox();
    s.put("grind-data.js", "cached-stand");
    s.setFetch(async (request) => reply(200, "cross-origin-stand", {
      contentType: "text/javascript", url: "https://evil.test/grind-data.js"
    }));
    const response = await s.dispatch(dataRequest("grind-data.js"));
    const body = await response.text();
    const cached = await (await s.cache.match(SCOPE + "grind-data.js")).text();
    add("data_cross_origin_not_cached", body === "cross-origin-stand" && cached === "cached-stand",
      JSON.stringify({ body, cached }));
  }
  {
    const s = createSandbox();
    s.put("grind-data.js", "cached-stand");
    s.setFetch(async (request) => reply(200, "opaque-stand", {
      contentType: "text/javascript", url: rawKey(request), type: "opaque"
    }));
    const response = await s.dispatch(dataRequest("grind-data.js"));
    const body = await response.text();
    const cached = await (await s.cache.match(SCOPE + "grind-data.js")).text();
    add("data_opaque_not_cached", body === "opaque-stand" && cached === "cached-stand",
      JSON.stringify({ body, cached }));
  }
  {
    const s = createSandbox();
    s.put("grind-data.js", "cached-stand");
    s.setFetch(async (request) => reply(200, "<html>login</html>", {
      contentType: "text/html", url: rawKey(request)
    }));
    const response = await s.dispatch(dataRequest("grind-data.js"));
    const body = await response.text();
    const cached = await (await s.cache.match(SCOPE + "grind-data.js")).text();
    add("data_wrong_type_not_cached", body === "<html>login</html>" && cached === "cached-stand",
      JSON.stringify({ body, cached }));
  }
  {
    const s = createSandbox();
    s.setPutError(new Error("QuotaExceededError"));
    s.setFetch(async (request) => reply(200, "fresh-data", {
      contentType: "text/javascript", url: rawKey(request)
    }));
    const response = await s.dispatch(dataRequest("grind-data.js"));
    const body = await response.text();
    add("data_put_failure_still_returns", body === "fresh-data" && response.status === 200 &&
      !s.has("grind-data.js"), JSON.stringify({ body, status: response.status, cached: s.has("grind-data.js") }));
  }
  {
    const s = createSandbox();
    s.put("tree.html", "cached-tree");
    s.put("index.html", "cached-index");
    s.setFetch(async () => reply(503, "bad gateway"));
    const response = await s.dispatch(navRequest("tree.html"));
    add("nav_503_tree", (await response.text()) === "cached-tree", "Navigation nutzt gecachtes tree.html");
  }
  {
    const s = createSandbox();
    s.put("index.html", "cached-index");
    s.setFetch(async () => reply(502, "bad gateway"));
    const response = await s.dispatch(navRequest("/"));
    add("nav_503_root_index", (await response.text()) === "cached-index",
      "5xx auf / nutzt gecachtes index.html");
  }
  {
    const s = createSandbox();
    s.put("index.html", "cached-index");
    s.setFetch(async () => reply(404, "not found"));
    const response = await s.dispatch(navRequest("missing.html"));
    add("nav_404_unknown", (await response.text()) === "not found" && response.status === 404,
      "unbekannter Pfad bleibt 404");
  }
  {
    const s = createSandbox();
    s.put("tree.html", "old-tree");
    s.setFetch(async (request) => reply(200, "new-tree", {
      contentType: "text/html", url: rawKey(request)
    }));
    const response = await s.dispatch(navRequest("tree.html"));
    const body = await response.text();
    const cached = await (await s.cache.match(SCOPE + "tree.html")).text();
    add("nav_ok_refresh", body === "new-tree" && cached === "new-tree",
      JSON.stringify({ body, cached }));
  }
  {
    const s = createSandbox();
    s.setPutError(new Error("QuotaExceededError"));
    s.setFetch(async (request) => reply(200, "new-tree", {
      contentType: "text/html", url: rawKey(request)
    }));
    const response = await s.dispatch(navRequest("tree.html"));
    const body = await response.text();
    add("nav_put_failure_still_returns", body === "new-tree" && response.status === 200 &&
      !s.has("tree.html"), JSON.stringify({ body, status: response.status, cached: s.has("tree.html") }));
  }
  {
    const s = createSandbox();
    s.put("tree.js", "cached-code");
    s.setFetch(async () => reply(503, "proxy error"));
    const response = await s.dispatch(codeRequest("tree.js?v=2026-12-27.2"));
    add("code_503_cached", (await response.text()) === "cached-code" && response.status === 200,
      "5xx fuer JS/CSS nutzt den Cache");
  }
  {
    const s = createSandbox();
    s.put("tree.js", "cached-code");
    s.setFetch(async () => reply(404, "not found"));
    const response = await s.dispatch(codeRequest("tree.js?v=2026-12-27.2"));
    add("code_404_passthrough", (await response.text()) === "not found" && response.status === 404,
      "4xx bleibt die Netzwerkantwort");
  }
  {
    const s = createSandbox();
    s.setFetch(async () => reply(503, "network-503"));
    const response = await s.dispatch(codeRequest("tree.js?v=2026-12-27.2"));
    add("code_503_miss", (await response.text()) === "network-503" && response.status === 503,
      "5xx ohne Cache wird durchgereicht");
  }
  {
    const s = createSandbox();
    s.put("tree.js", "old-code");
    s.setFetch(async (request) => reply(200, "new-code", {
      contentType: "text/javascript", url: rawKey(request)
    }));
    const response = await s.dispatch(codeRequest("tree.js?v=2026-12-27.2"));
    const body = await response.text();
    const cached = await (await s.cache.match(SCOPE + "tree.js")).text();
    add("code_ok_refresh", body === "new-code" && cached === "new-code",
      JSON.stringify({ body, cached }));
  }
  {
    const s = createSandbox();
    s.setPutError(new Error("QuotaExceededError"));
    s.setFetch(async (request) => reply(200, "new-code", {
      contentType: "text/javascript", url: rawKey(request)
    }));
    const response = await s.dispatch(codeRequest("tree.js?v=2026-12-27.2"));
    const body = await response.text();
    add("code_put_failure_still_returns", body === "new-code" && response.status === 200 &&
      !s.has("tree.js"), JSON.stringify({ body, status: response.status, cached: s.has("tree.js") }));
  }
  {
    const s = createSandbox();
    s.put("style.css", "cached-css");
    s.setFetch(async () => { throw new TypeError("offline"); });
    const response = await s.dispatch(codeRequest("style.css?v=2026-12-27.2"));
    add("code_offline_cached", (await response.text()) === "cached-css" && response.status === 200,
      "Offline-Cache mit ?v=-Query");
  }
  {
    const s = createSandbox();
    s.setFetch(async (request) => reply(200, "new-icon", {
      contentType: "image/png", url: rawKey(request)
    }));
    const response = await s.dispatch(staticRequest("icons/icon-192.png"));
    const body = await response.text();
    const cached = await (await s.cache.match(SCOPE + "icons/icon-192.png")).text();
    add("swr_ok_caches", body === "new-icon" && cached === "new-icon",
      JSON.stringify({ body, cached }));
  }
  {
    const s = createSandbox();
    s.setPutError(new Error("QuotaExceededError"));
    s.setFetch(async (request) => reply(200, "new-icon", {
      contentType: "image/png", url: rawKey(request)
    }));
    const response = await s.dispatch(staticRequest("icons/icon-192.png"));
    const body = await response.text();
    add("swr_put_failure_still_returns", body === "new-icon" && response.status === 200 &&
      !s.has("icons/icon-192.png"),
      JSON.stringify({ body, status: response.status, cached: s.has("icons/icon-192.png") }));
  }
  {
    const s = createSandbox();
    s.setFetch(async (request) => reply(200, "redirected-icon", {
      contentType: "image/png", url: rawKey(request), redirected: true
    }));
    const response = await s.dispatch(staticRequest("icons/icon-192.png"));
    const body = await response.text();
    add("swr_redirected_not_cached", body === "redirected-icon" && !s.has("icons/icon-192.png"),
      JSON.stringify({ body, cached: s.has("icons/icon-192.png") }));
  }
  {
    const s = createSandbox();
    s.put("tree.html", "cached-tree");
    s.put("grind-data.js", "cached-data");
    s.setFetch(async () => { throw new TypeError("offline"); });
    const nav = await s.dispatch(navRequest("tree.html"));
    const data = await s.dispatch(dataRequest("grind-data.js"));
    const navBody = await nav.text();
    const dataBody = await data.text();
    add("offline_fallback", navBody === "cached-tree" && dataBody === "cached-data",
      JSON.stringify({ navBody, dataBody }));
  }
  console.log(JSON.stringify({ results }));
})();

`;
  let swProbe = { results: [] };
  try {
    const out = require("child_process").execFileSync(
      process.execPath,
      ["-e", swProbeScript, swPath],
      { encoding: "utf8", timeout: 15000 }
    );
    swProbe = JSON.parse(out.trim());
  } catch (error) {
    swProbe = { results: [], error: error.message };
  }
  const swResult = new Map((swProbe.results || []).map((entry) => [entry.name, entry]));
  const swOk = (key, name) => {
    const entry = swResult.get(key);
    pwaOk(name, !!entry && entry.ok, entry ? entry.detail : (swProbe.error || "Probe fehlgeschlagen"));
  };
  swOk("data_ok", "Worker: Daten network-first, Erfolg aktualisiert den Cache");
  swOk("data_503_cached", "Worker: Daten 503 nutzt den gecachten Stand");
  swOk("data_404_cached", "Worker: Daten 404 nutzt den gecachten Stand");
  swOk("data_500_miss", "Worker: Daten 500 ohne Cache reicht die Netzwerkantwort durch");
  swOk("data_404_miss", "Worker: Daten 404 ohne Cache reicht die Netzwerkantwort durch");
  swOk("nav_503_tree", "Worker: Navigation 503 nutzt die gecachte Seite");
  swOk("nav_503_root_index", "Worker: Navigation 502 auf / nutzt die gecachte index.html");
  swOk("nav_404_unknown", "Worker: Navigation 404 für unbekannten Pfad bleibt 404");
  swOk("nav_ok_refresh", "Worker: Navigation network-first aktualisiert den Cache");
  swOk("code_503_cached", "Worker: JS/CSS 503 nutzt den gecachten Code");
  swOk("code_404_passthrough", "Worker: JS/CSS 404 bleibt die Netzwerkantwort");
  swOk("code_503_miss", "Worker: JS/CSS 503 ohne Cache wird durchgereicht");
  swOk("code_ok_refresh", "Worker: JS/CSS network-first aktualisiert den Cache");
  swOk("code_offline_cached", "Worker: JS/CSS offline nutzt den gecachten Code (?v=-Query)");
  swOk("data_partial_206_not_cached", "Worker: 206-Partialresponse wird nicht gecacht");
  swOk("data_redirected_not_cached", "Worker: Redirected Response wird nicht gecacht");
  swOk("data_cross_origin_not_cached", "Worker: Cross-Origin-Response wird nicht gecacht");
  swOk("data_opaque_not_cached", "Worker: Opaque-Response wird nicht gecacht");
  swOk("data_wrong_type_not_cached", "Worker: falscher Content-Type wird nicht gecacht");
  swOk("data_put_failure_still_returns", "Worker: cache.put-Fehler liefert Daten-Netzwerkantwort trotzdem");
  swOk("nav_put_failure_still_returns", "Worker: cache.put-Fehler liefert Navigationsantwort trotzdem");
  swOk("code_put_failure_still_returns", "Worker: cache.put-Fehler liefert Code-Netzwerkantwort trotzdem");
  swOk("swr_ok_caches", "Worker: SWR-Asset wird bei gültiger Antwort aktualisiert");
  swOk("swr_put_failure_still_returns", "Worker: cache.put-Fehler liefert SWR-Netzwerkantwort trotzdem");
  swOk("swr_redirected_not_cached", "Worker: SWR cached keine Redirected Response");
  swOk("offline_fallback", "Worker: Offline-Fallback für Navigation und Daten bleibt erhalten");

  if (!FILTER_NORM) console.log(`\n${pwaChecks} PWA-Checks · ${pwaFailures} Fehler`);
}

/* ---------- UI: plain CSS design system ---------- */
let uiChecks = 0;
let uiFailures = 0;
{
  console.log("\nUI / eigenes CSS");
  const uiOk = (name, condition, detail) => {
    if (!checkSelected("ui", name)) return;
    uiChecks += 1;
    if (condition) {
      console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
    } else {
      uiFailures += 1;
      console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
    }
  };
  const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
  const pages = ["index.html", "tree.html"].map((file) => [file, read(file)]);
  const allPages = [...pages, ["grind.html", read("grind.html")]];
  const pageSources = [
    ...allPages,
    ["tree.js", read("tree.js")],
    ["index.js", read("index.js")],
  ];
  const styleCss = read("style.css");
  const treeCss = read("tree.css");
  const dockerfile = read("Dockerfile");
  const dockerignore = read(".dockerignore");
  const nginxConf = read("nginx.conf");
  const treePage = pages.find(([file]) => file === "tree.html")[1];
  const indexPage = pages.find(([file]) => file === "index.html")[1];
  const grindPage = read("grind.html");
  const treeJs = read("tree.js");
  const indexJs = read("index.js");
  const summaryPath = path.join(ROOT, "site-summary.js");
  const summaryText = fs.existsSync(summaryPath) ? fs.readFileSync(summaryPath, "utf8") : "";
  const summaryMatch = summaryText.match(/window\.WT_SUMMARY = (\{.*\});/);
  let summary = null;
  try {
    summary = summaryMatch ? JSON.parse(summaryMatch[1]) : null;
  } catch (err) {
    summary = null;
  }

  /* The old toolchain is gone: no sources, no lockfile, no build output. */
  const removedFiles = [
    "package.json",
    "pnpm-lock.yaml",
    "input.css",
    "tailwind.config.js",
    "assets/app.css",
  ];
  uiOk(
    "Tailwind/DaisyUI/pnpm entfernt (keine Quellen, kein Build-Output, kein node_modules)",
    removedFiles.every((file) => !fs.existsSync(path.join(ROOT, file))) &&
      !fs.existsSync(path.join(ROOT, "assets")) &&
      !fs.existsSync(path.join(ROOT, "node_modules")),
    removedFiles.filter((file) => fs.existsSync(path.join(ROOT, file))).join(", ") || "0 Reste"
  );

  /* No Tailwind directives, no DaisyUI plugin, no DaisyUI theme variables. */
  const cssAll = styleCss + "\n" + treeCss;
  uiOk(
    "CSS ohne @tailwind/@apply/DaisyUI-Plugin und ohne DaisyUI-Farbvariablen",
    !/@tailwind|@apply|require\("daisyui"\)/.test(cssAll) &&
      !/--(?:bc|b1|b2|b3|p|pc|s|a|in|su|wa|er)\b/.test(cssAll),
    "keine Utility-Direktiven, keine --bc/--p-Token"
  );

  /* No DaisyUI component classes or Tailwind utilities in class attributes. */
  const classTokens = [];
  for (const [file, source] of pageSources) {
    for (const match of source.matchAll(/class="([^"]*)"/g)) {
      for (const token of match[1].split(/\s+/)) {
        if (!token || token.includes("${")) continue;
        classTokens.push({ file, token });
      }
    }
  }
  const daisyExact = new Set([
    "btn", "badge", "card", "alert", "select", "input", "checkbox", "toggle",
    "tabs", "tab", "join", "join-item", "kbd", "table", "modal", "modal-box",
    "modal-backdrop", "toast", "toast-end", "toast-bottom", "menu", "link",
    "footer", "footer-center", "navbar", "drawer", "hero", "stats", "stat",
    "loading", "progress", "range", "radio", "textarea", "file-input",
  ]);
  const daisyPrefix = /^(?:btn|badge|card|alert|modal|toast|table|join|tab)-/;
  const utilityPattern =
    /^(?:-?(?:m[trblxy]?|p[trblxy]?)-|w-|h-|min-|max-|gap-|space-|bg-|border-|rounded|shadow|font-|items-|justify-|flex-|grid$|hidden$|uppercase$|tracking-|leading-|basis-|col-span-|overflow-|place-|sticky$|top-|z-|list-|marker:|transition$|hover:|md:|pointer-events-|shrink-|grow$)/;
  const classHits = classTokens.filter(({ token }) => {
    if (daisyExact.has(token) || daisyPrefix.test(token)) return true;
    if (token === "text-input") return false;
    return utilityPattern.test(token);
  });
  uiOk(
    "keine DaisyUI-Komponenten oder Tailwind-Utilities in HTML/JS-Klassen",
    classHits.length === 0,
    classHits.slice(0, 8).map(({ file, token }) => `${file}:${token}`).join(", ") || `${classTokens.length} Klassen geprüft`
  );

  uiOk(
    "alle Seiten laden das eigene CSS (index/grind style.css, tree style.css + tree.css)",
    /<link rel="stylesheet" href="style\.css\?v=/.test(indexPage) &&
      /<link rel="stylesheet" href="style\.css\?v=/.test(grindPage) &&
      /<link rel="stylesheet" href="style\.css\?v=/.test(treePage) &&
      /<link rel="stylesheet" href="tree\.css\?v=/.test(treePage) &&
      allPages.every(([, html]) => !/assets\/app\.css/.test(html)),
    "style.css + tree.css, kein assets/app.css"
  );

  uiOk(
    "hidden-Attribut bleibt wirksam: .button-dargestellte Toggles werden nicht überstimmt",
    /(?:^|\n)\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/.test(styleCss) &&
      /\.button\s*\{[\s\S]*?display:\s*inline-flex/.test(styleCss) &&
      /toggle\.hidden = !core\.extras\.length/.test(treeJs),
    "[hidden] { display: none !important } im style.css"
  );

  uiOk(
    "Dark-Theme-Token und eine Akzentfarbe in :root",
    /:root\s*\{[\s\S]*?--bg:\s*#1d232a;[\s\S]*?--accent:\s*#7aa7ff;/.test(styleCss) &&
      /--success:\s*#6fd39a;/.test(styleCss) &&
      /--warning:\s*#e6b95c;/.test(styleCss) &&
      /--danger:\s*#f28b8b;/.test(styleCss) &&
      /--text:\s*#e7ebf0;/.test(styleCss) &&
      /--muted:\s*#b8c1cc;/.test(styleCss),
    "bg #1d232a · accent #7aa7ff · success/warning/danger"
  );

  const semantic = [
    "button", "panel", "tag", "notice", "app-dialog", "text-input",
    "select-input", "check-input", "tree-topbar", "tree-switcher",
    "nation-tabs", "nation-tab",
    "tree-overview", "summary-strip", "summary-stat", "tree-board",
    "tree-filter-bar", "plan-details", "plan-tab", "plan-breakdown",
    "settings-dialog", "help-panel", "mobile-dock", "tree-extras-head",
    "tree-extras-cell", "gate", "plan-line", "global-search-box",
  ];
  uiOk(
    "semantische Komponenten sind in CSS und Markup vorhanden",
    semantic.every((name) => cssAll.includes(`.${name}`) && (treePage + indexPage + treeJs).includes(name)),
    `${semantic.length} Komponenten`
  );

  uiOk(
    "keine externen Assets, Fonts oder @import im CSS",
    !/@import|@font-face|url\(\s*['"]?https?:/i.test(cssAll) &&
      !/<link[^>]+href="https?:/i.test(treePage + indexPage),
    "nur lokale Dateien/data:-URI"
  );

  uiOk(
    "Fokus ist sichtbar (Tastatur) und Karten haben einen eigenen Fokusring",
    /:focus-visible\s*\{[\s\S]*?outline:\s*2px solid var\(--accent\)/.test(styleCss) &&
      /\.node:focus-visible\s*\{[\s\S]*?outline:\s*2px solid var\(--accent\)/.test(treeCss),
    ":focus-visible + .node:focus-visible"
  );

  /* Docker: no Node stage, CSS directly in the runtime image. */
  uiOk(
    "Dockerfile ohne Node-/pnpm-Builder, CSS direkt im Runtime-Image",
    !/FROM[^\n]*node:|corepack|COPY --from=css|pnpm (?:install|build)/.test(dockerfile) &&
      /COPY index\.html tree\.html grind\.html/.test(dockerfile) &&
      /style\.css tree\.css/.test(dockerfile),
    "nginx-Runtime + style.css/tree.css"
  );
  uiOk(
    "Dockerfile kopiert keine gelöschten Grind-Dateien",
    !/grind\.js|grind\.css/.test(dockerfile),
    "kein grind.js/grind.css"
  );
  uiOk(
    ".dockerignore ohne node_modules/assets/pnpm-Reste",
    !/node_modules|^assets\/?$|pnpm-store|\.npm\//m.test(dockerignore),
    "keine Build-Tooling-Ausschlüsse"
  );

  /* PWA: the app shell precaches the two CSS files and no build output. */
  const swSource = read("sw.js");
  uiOk(
    "Service Worker: style.css/tree.css im Precache, kein assets/app.css",
    /"\.\/style\.css"/.test(swSource) &&
      /"\.\/tree\.css"/.test(swSource) &&
      !/assets\/app\.css/.test(swSource) &&
      /const CACHE_VERSION = "2026-12-27\.2"/.test(swSource),
    "CACHE_VERSION 2026-12-27.2"
  );

  /* Small landing-page summary: index.html must not load the full data file. */
  uiOk(
    "index.html lädt site-summary.js statt grind-data.js/tree-core.js",
    /<script src="site-summary\.js/.test(indexPage) &&
      !/grind-data\.js/.test(indexPage) &&
      !/tree-core\.js/.test(indexPage),
    "site-summary.js"
  );
  uiOk(
    "site-summary.js: gültige Summary mit den Live-Zahlen",
    !!summary &&
      summary.trees === 44 &&
      summary.nations === 10 &&
      summary.researchable === 2328 &&
      summary.extras === 1056 &&
      summary.formatVersion === 14 &&
      /^\d{4}-\d{2}-\d{2}$/.test(summary.dataDate || "") &&
      !/\/home\/|\/Users\/|[A-Za-z]:\\/.test(summaryText),
    summary ? `${summary.trees}/${summary.nations}/${summary.researchable}/${summary.extras}` : "fehlt"
  );
  uiOk(
    "Dockerfile kopiert Summary und externen Redirect",
    /site-summary\.js/.test(dockerfile) && /grind-redirect\.js/.test(dockerfile),
    "site-summary.js, grind-redirect.js"
  );

  /* CSP: no inline script may be blocked by script-src 'self'. */
  const inlineScripts = [];
  const inlineHandlers = [];
  for (const [file, html] of allPages) {
    for (const match of html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/gi)) {
      inlineScripts.push(`${file}:${match[0].slice(0, 40)}`);
    }
    for (const match of html.matchAll(/\s(on(?:click|load|error|change|submit|input|keydown))\s*=/gi)) {
      inlineHandlers.push(`${file}:${match[1]}`);
    }
  }
  uiOk(
    "CSP: keine Inline-Scripts/Handler auf den Seiten",
    inlineScripts.length === 0 && inlineHandlers.length === 0,
    inlineScripts.concat(inlineHandlers).join(", ") || "0 inline"
  );
  uiOk(
    "Steuerelemente: aria-pressed-Gruppen fuer Nation/Objective/Filter, Tablist nur fuer Plan-Karten",
    /id="objective"[^>]*role="group"/.test(treePage) &&
      /id="kindFilter"[^>]*role="group"/.test(treePage) &&
      /id="nationTabs"[^>]*role="group"[^>]*aria-label="Nation"/.test(treePage) &&
      /\.segmented button\[aria-pressed="true"\]/.test(treeCss) &&
      /\.filter-button\[aria-pressed="true"\]/.test(treeCss) &&
      /\.nation-tab\[aria-pressed="true"\]::after/.test(treeCss) &&
      /class="plan-tabs" role="tablist" aria-label="Plan and details"/.test(treePage) &&
      (treePage.match(/role="tablist"/g) || []).length === 1,
    "nationTabs/objective/kindFilter als aria-pressed-Gruppen + eine Plan-Tablist (Fokus/ARIA im Browser-Smoke)"
  );
  uiOk(
    "Zielpfad: Info-Kante, getoente Flaeche, gefuellte PATH-Pille und Legende",
    /\.node\.plan-path\s*\{[\s\S]*?border-color: var\(--info-line\)[\s\S]*?background: var\(--info-soft-strong\)/.test(treeCss) &&
      /\.node\.plan-path\.researched[\s\S]{0,220}background: var\(--success-soft\)/.test(treeCss) &&
      /\.plan-badge\.path\s*\{[\s\S]*?border-radius: 999px[\s\S]*?background: var\(--info-soft-pill\)/.test(treeCss) &&
      /\.sw\.plan-path\s*\{\s*background: var\(--info-strong\); border: 2px solid var\(--info\)/.test(styleCss) &&
      /--info:\s*#9fa8ff;/.test(styleCss) &&
      /--info-strong:\s*#485be8;/.test(styleCss) &&
      /class="legend-item"><i class="sw plan-path"><\/i><span>Target path<\/span>/.test(treePage) &&
      /plan: blue target, indigo path, amber gate/.test(treePage),
    "info-line + info-soft-strong + PATH-Pille + Legende"
  );
  uiOk(
    "CSP: script-src/style-src 'self' ohne unsafe-inline, keine Inline-Style-Attribute",
    (() => {
      const match = nginxConf.match(/Content-Security-Policy "([^"]+)"/);
      if (!match) return false;
      const directives = match[1].split(";").map((part) => part.trim());
      const script = directives.find((part) => part.startsWith("script-src"));
      const style = directives.find((part) => part.startsWith("style-src"));
      const inlineStyleHits = [];
      for (const [file, source] of pageSources) {
        if (/<style\b/i.test(source)) inlineStyleHits.push(`${file}:<style>`);
        for (const hit of source.matchAll(/\sstyle\s*=/gi)) inlineStyleHits.push(`${file}:${hit[0].trim()}`);
        if (/setAttribute\(\s*["']style["']/i.test(source)) inlineStyleHits.push(`${file}:setAttribute(style)`);
        if (/\.style\s*\.cssText\s*=/.test(source)) inlineStyleHits.push(`${file}:cssText`);
      }
      return (
        script === "script-src 'self'" &&
        style === "style-src 'self'" &&
        inlineStyleHits.length === 0
      );
    })(),
    "script-src/style-src 'self', keine Inline-Styles"
  );
  uiOk(
    "grind.html: Meta-Refresh und externer Redirect, kein Inline-Script",
    /<meta http-equiv="refresh" content="0; url=tree\.html">/.test(grindPage) &&
      /<script src="grind-redirect\.js/.test(grindPage) &&
      !/<script>location\.replace/.test(grindPage),
    "Meta-Refresh + externes grind-redirect.js (Hash-Erhalt im Browser-Smoke)"
  );
  uiOk(
    "nginx: Dotfile-Deny steht vor der Extension-Regex",
    nginxConf.indexOf("location ~ /\\.") >= 0 &&
      nginxConf.indexOf("location ~ /\\.") < nginxConf.indexOf("location ~* \\.(?:html?"),
    "location ~ /\\. zuerst"
  );
  const compose = read("docker-compose.yml");
  uiOk(
    "Container-Härtung: cap_drop ALL, no-new-privileges, kein read_only",
    /cap_drop:\s*\n\s*-\s*ALL/.test(compose) &&
      /cap_add:\s*\n(?:\s*-\s*\w+\n)+/.test(compose) &&
      /no-new-privileges:true/.test(compose) &&
      !/read_only:/.test(compose),
    "compose caps"
  );
  uiOk(
    "Dockerfile: Updater läuft über su-exec als nginx",
    /apk add --no-cache python3 ca-certificates su-exec/.test(dockerfile) &&
      /chown -R nginx:nginx/.test(dockerfile) &&
      /su-exec nginx:nginx/.test(read(path.join("docker", "entrypoint.sh"))),
    "su-exec nginx"
  );

  const cssRule = (css, selector) =>
    (css.match(new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*\\{([^}]*)\\}")) || [])[1] || "";
  const metaRule = cssRule(treeCss, ".node-meta");
  const costRule = cssRule(treeCss, ".node-cost");
  const rankRule = cssRule(treeCss, ".tree-rank small");
  const planCostsRule = cssRule(treeCss, ".plan-costs");
  uiOk(
    "Kontrast/Größe: Karten-Meta, Kosten, Rang und Plan-Kosten >= 12px und var(--muted)",
    [metaRule, costRule, rankRule, planCostsRule].every(
      (rule) => /font-size:\s*0\.75rem/.test(rule) && /color:\s*var\(--muted\)/.test(rule)
    ),
    "node-meta/node-cost/tree-rank small/plan-costs"
  );
  const allFontSizes = [...`${styleCss}\n${treeCss}`.matchAll(/font-size:\s*([0-9]*\.?[0-9]+)(rem|em|px)/g)].map(
    (match) => ({ raw: match[0], value: Number(match[1]), unit: match[2] })
  );
  const tooSmall = allFontSizes.filter((entry) =>
    entry.unit === "px" ? entry.value < 12 : entry.unit === "rem" ? entry.value < 0.75 : entry.value < 0.75
  );
  uiOk(
    "Schriftgrößen: keine sichtbare UI-Schrift unter 0.75rem (12px)",
    allFontSizes.length > 0 && tooSmall.length === 0,
    tooSmall.map((entry) => entry.raw).join(", ") || `${allFontSizes.length} font-size-Regeln`
  );
  uiOk(
    "Ruhige Karten: keine Reserve/Optional/Kind/Target-Tag-Wolke, Badges >= 0.75rem",
    !/reserve-tag|opt-tag|kind-tag|target-flag/.test(treeCss + treeJs + treePage) &&
      /\.plan-badge\s*\{[\s\S]*?font-size:\s*0\.75rem/.test(treeCss) &&
      !/class="plan-badge offplan"|plan-badge.*offplan/.test(treeJs) &&
      /isTarget\s*\?\s*`<span class="plan-badge target"/.test(treeJs),
    "nur Ziel-/Pfad-/Gate-Badges, keine Tag-Wolke auf normalen Karten"
  );
  uiOk(
    "Topbar & Sidebar entfernt: Nation-Tab-Leiste + Typ-Select, Plan-settings-Button, kein Sidebar-Markup",
    /<div class="nation-tabs" id="nationTabs" role="group" aria-label="Nation"><\/div>/.test(treePage) &&
      !/id="treeNation"/.test(treePage) &&
      /id="treeType"[^>]*aria-label="Type"/.test(treePage) &&
      /id="settingsOpen"[^>]*aria-haspopup="dialog"[^>]*aria-expanded="false"[^>]*aria-controls="settingsDialog"/.test(treePage) &&
      !/id="treeControls"|id="controlsToggle"|id="typeButtons"|id="moreToggle"|id="moreFields"|class="tree-sidebar/.test(treePage) &&
      /\.tree-topbar\s*\{/.test(treeCss) &&
      /\.nation-tabs\s*\{[\s\S]*?display:\s*flex;[\s\S]*?overflow-x:\s*auto;/.test(treeCss) &&
      /\.nation-tab\s*\{[\s\S]*?min-height:\s*2rem;[\s\S]*?font-size:\s*0\.8125rem;/.test(treeCss) &&
      /\.nation-tab\[aria-pressed="true"\]\s*\{[\s\S]*?color:\s*var\(--text\);/.test(treeCss) &&
      /\.nation-tab\[aria-pressed="true"\]::after\s*\{[\s\S]*?background:\s*var\(--accent\);/.test(treeCss) &&
      !/\.tree-sidebar|\.tree-controls|\.tree-controls-toggle|\.tree-toolbar/.test(treeCss) &&
      /function buildNationTabs/.test(treeJs) &&
      /strip\.querySelectorAll\("\[data-nation\]"\)\.length !== nations\.length/.test(treeJs) &&
      /btn\.dataset\.nation = key/.test(treeJs) &&
      /btn\.setAttribute\("aria-pressed", active \? "true" : "false"\)/.test(treeJs) &&
      /function buildTreeSelectors/.test(treeJs) &&
      /nationTabs\.addEventListener\("click"/.test(treeJs) &&
      /nationTabs\.addEventListener\("keydown"/.test(treeJs) &&
      /e\.key === "ArrowRight"[\s\S]{0,160}e\.key === "ArrowLeft"[\s\S]{0,160}e\.key === "Home"[\s\S]{0,160}e\.key === "End"/.test(treeJs) &&
      /btn\.focus\(\{ preventScroll: true \}\)/.test(treeJs) &&
      /keepNationTabVisible/.test(treeJs) &&
      !/treeNation|#treeNation|buildTypeButtons|typeButtons|controlsToggle|moreToggle|sidePlanBody|renderSidebarPlan/.test(treeJs),
    "nationTabs/treeType + Plan settings; alte Sidebar/Controls-Bar entfernt"
  );
  uiOk(
    "Plan settings drawer: Dialog-ARIA, Fokus/Escape und alle Aktionen im Drawer",
    (() => {
      const start = treePage.indexOf('id="settingsDialog"');
      const help = treePage.indexOf('id="helpDialog"');
      const slice = start >= 0 && help > start ? treePage.slice(start, help) : "";
      return (
        /<dialog class="app-dialog settings-dialog" id="settingsDialog"/.test(treePage) &&
        /id="settingsClose"/.test(slice) &&
        /id="startRank"/.test(slice) &&
        /id="crew"/.test(slice) &&
        /id="share"/.test(slice) &&
        /id="reset"/.test(slice) &&
        /id="kindFilter"/.test(slice) &&
        /data-preset="rank1"/.test(slice) &&
        /data-obj="rp"/.test(slice) &&
        /id="share"/.test(slice) &&
        /function openSettings/.test(treeJs) &&
        /function closeSettings/.test(treeJs) &&
        /function handleSettingsClose/.test(treeJs) &&
        /\.showModal\(\)/.test(treeJs) &&
        /addEventListener\("cancel"/.test(treeJs) &&
        /\.settings-dialog \.dialog-panel\s*\{/.test(treeCss)
      );
    })(),
    "Start rank, Quick starts, Crew, Filter, Reset, Copy link im Drawer (Fokus/Escape im Browser-Smoke)"
  );
  uiOk(
    "Uebersicht: drei Kennzahlen + Objective inline, Breakdown im Plan, kein Sidebar-Echo",
    (() => {
      const overviewStart = treePage.indexOf('class="panel tree-overview"');
      const boardStart = treePage.indexOf('class="panel tree-board"');
      const overview = overviewStart >= 0 && boardStart > overviewStart ? treePage.slice(overviewStart, boardStart) : "";
      const planStart = treePage.indexOf('id="planPanel"');
      const gatesStart = treePage.indexOf('id="gatesPanel"');
      const plan = planStart >= 0 && gatesStart > planStart ? treePage.slice(planStart, gatesStart) : "";
      return (
        /id="sumRp"/.test(overview) &&
        /id="sumSl"/.test(overview) &&
        /id="sumCount"/.test(overview) &&
        !/sumOwned|sumTarget|sumGates|spentLabel|spentOpen/.test(overview) &&
        /id="objective"[^>]*role="group"/.test(overview) &&
        /class="summary-strip"/.test(overview) &&
        /class="plan-breakdown"/.test(plan) &&
        /id="sumOwned"/.test(plan) &&
        /id="sumTarget"/.test(plan) &&
        /id="sumGates"/.test(plan) &&
        !/summary-card|sidePlanBody|side-plan-grid/.test(treePage + treeCss) &&
        !/renderSidebarPlan|sidePlanBody|side-plan/.test(treeJs)
      );
    })(),
    "RP/SL/Vehicles + Objective oben, Owned/Targets/Gates im Plan-Tab (Werte im Browser-Smoke)"
  );
  uiOk(
    "Plan & details: ein Dialog mit 5 Tabs, ARIA/versteckten Panels und Pfeiltasten",
    (() => {
      const start = treePage.indexOf('<dialog class="plan-details"');
      const notes = treePage.indexOf('class="panel tree-notes"');
      const planHtml = start >= 0 && notes > start ? treePage.slice(start, notes) : "";
      return (
        /<dialog class="plan-details" id="planDetails"/.test(planHtml) &&
        /class="plan-tabs" role="tablist"/.test(planHtml) &&
        (planHtml.match(/role="tab"/g) || []).length === 5 &&
        (planHtml.match(/data-plan-tab=/g) || []).length === 5 &&
        (planHtml.match(/role="tabpanel"/g) || []).length === 5 &&
        (planHtml.match(/role="tabpanel"[^>]*hidden/g) || []).length === 4 &&
        /aria-controls="planPanel"/.test(planHtml) &&
        /aria-labelledby="planTabPlan"/.test(planHtml) &&
        /function selectPlanTab/.test(treeJs) &&
        /PLAN_TABS = \["plan", "gates", "spending", "extras", "estimate"\]/.test(treeJs) &&
        /e\.key === "ArrowRight"/.test(treeJs) &&
        /e\.key === "ArrowLeft"/.test(treeJs) &&
        /e\.key === "Home"/.test(treeJs) &&
        /e\.key === "End"/.test(treeJs) &&
        !/class="tree-dashboard"|class="tree-plan-panel"|class="tree-gates"|<details class="panel tree-estimate"|<details class="panel tree-extras"/.test(treePage)
      );
    })(),
    "Plan · Rank gates · Spending · Extras · Match estimate; gestapelte Panels entfernt"
  );
  uiOk(
    "Extras-Spalte standardmaessig eingeklappt, Toggle mit Anzahl",
    /let extrasCollapsed = true;/.test(treeJs) &&
      /id="extrasToggle"[^>]*aria-expanded="false"[^>]*aria-controls="treeGrid"/.test(treePage) &&
      /Extras \(<span id="extrasToggleCount">0<\/span>\)/.test(treePage) &&
      /setExtrasCollapsed\(extrasCollapsed\)/.test(treeJs) &&
      /\.tree-grid\.extras-collapsed \.tree-extras-head/.test(treeCss),
    "collapsed default + aria-expanded false + Extras (N)"
  );
  uiOk(
    "Mobile Dock: Plan/Settings-Bottom-Sheets, Topbar ohne Settings-Button, kompakter Kopf",
    /id="mobilePlanOpen"[^>]*aria-haspopup="dialog"[^>]*aria-controls="planDetails"/.test(treePage) &&
      /id="mobileSettingsOpen"[^>]*aria-haspopup="dialog"[^>]*aria-controls="settingsDialog"/.test(treePage) &&
      /\.mobile-dock\s*\{\s*display:\s*none;/.test(treeCss) &&
      /@media \(max-width: 820px\)[\s\S]*?\.mobile-dock\s*\{[\s\S]*?display:\s*flex;/.test(treeCss) &&
      /@media \(max-width: 820px\)[\s\S]*?dialog\.plan-details\[open\]\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?bottom:\s*0;/.test(treeCss) &&
      /@media \(max-width: 820px\)[\s\S]*?\.settings-dialog \.dialog-panel\s*\{[\s\S]*?inset:\s*auto 0 0 0;[\s\S]*?margin:\s*0;/.test(treeCss) &&
      /@media \(max-width: 820px\)[\s\S]*?\.topbar-actions\s*\{[\s\S]*?display:\s*none;/.test(treeCss) &&
      /@media \(max-width: 520px\)[\s\S]*?#updateBadge\s*\{\s*display:\s*none;/.test(styleCss) &&
      /@media \(max-width: 520px\)[\s\S]*?\.header-profile \.select-input\s*\{[\s\S]*?width:\s*6\.75rem;/.test(styleCss),
    "Dock opens planDetails/settingsDialog; Bottom-Sheet-CSS + kompakter Header"
  );
  uiOk(
    "Mobil (390px): Header-Aktionen bleiben einzeilig, Profil-Select schrumpft bei breiten Fonts",
    /@media \(max-width: 520px\)\s*\{[\s\S]*?\.header-actions\s*\{[\s\S]*?flex-wrap:\s*nowrap;[\s\S]*?min-width:\s*0;[\s\S]*?max-width:\s*100%;/.test(styleCss) &&
      /@media \(max-width: 520px\)\s*\{[\s\S]*?\.header-profile \.select-input\s*\{[\s\S]*?width:\s*6\.75rem;[\s\S]*?min-width:\s*0;/.test(styleCss),
    "nowrap + shrinkbares Select (6.75rem bevorzugt) gegen Font-Metrik-Wrap"
  );
  uiOk(
    "Hilfe-Dialog: Kartensteuerung, Legende und Activity erreichbar",
    /id="helpOpen"[^>]*aria-haspopup="dialog"/.test(treePage) &&
      /id="helpDialog"/.test(treePage) &&
      /id="helpClose"/.test(treePage) &&
      /id="logList"/.test(treePage) &&
      /class="legend-item"><i class="sw plan-path"><\/i><span>Target path<\/span>/.test(treePage) &&
      /plan: blue target, indigo path, amber gate/.test(treePage) &&
      /function openHelp/.test(treeJs) &&
      /function closeHelp/.test(treeJs),
    "Hilfe-Button oeffnet helpDialog mit Legende und Activity"
  );
  uiOk(
    "Mobil: offene Extras-Tabelle bleibt in der 390px-Seite und scrollt im Wrapper",
    /\.tree-workspace\s*\{[\s\S]*?min-width:\s*0;/.test(treeCss) &&
      /\.extras-panel-body\s*\{[\s\S]*?min-width:\s*0;/.test(treeCss) &&
      /\.extras-table-wrap\s*\{[\s\S]*?max-width:\s*100%;[\s\S]*?overflow-x:\s*auto;/.test(treeCss),
    "min-width:0 auf Workspace/.extras-panel-body + overflow-x:auto"
  );
  uiOk(
    "Globale Suche: mobiler Vollbreiten-Dialog, scrollbare Liste und Reveal-Highlight",
    /\.global-search-box\s*\{[\s\S]*?max-width:\s*42rem/.test(treeCss) &&
      /\.global-search-list\s*\{[\s\S]*?overflow-y:\s*auto/.test(treeCss) &&
      /@media \(max-width: 520px\)[\s\S]*?\.global-search-box\s*\{[\s\S]*?width:\s*100%/.test(treeCss) &&
      /\.node-wrap\.search-reveal > \.node/.test(treeCss),
    "42rem Desktop / 100% Mobile / scrollbare Liste / Highlight"
  );

  /* The premium/event/squadron vehicles are part of the tree grid: one header
   * cell and one cell per rank row, no second aside/panel beside the board. */
  uiOk(
    "Extras im Tree-Grid: Header + Rang-Zelle, kein separates aside",
    !/id="extrasColumn"/.test(treePage) &&
      !/tree-extras-col/.test(treePage + treeCss) &&
      /aria-controls="treeGrid"/.test(treePage) &&
      /\.tree-extras-head\s*\{[\s\S]*?position:\s*sticky/.test(treeCss),
    "Header/Zelle im Grid-Markup + sticky Head (Ausrichtung im Browser-Smoke)"
  );
  uiOk(
    "Extras-Spalte: Collapse- und Trenner-Regeln im CSS",
    /\.tree-grid\.extras-collapsed \.tree-extras-head/.test(treeCss) &&
      /\.tree-grid\.extras-collapsed \.tree-extras-cell/.test(treeCss) &&
      /\.tree-extras-cell\s*\{[\s\S]*?border-left:\s*1px solid var\(--line-strong\)/.test(treeCss),
    "extras-collapsed + border-left (Breite/Sticky im Browser-Smoke)"
  );
  uiOk(
    "Extras-Kopf: voller Titel mit 0.75rem und kompaktem Abstand",
    /\.tree-extras-head\s*\{[\s\S]*?gap:\s*0\.2rem/.test(treeCss) &&
      /\.tree-extras-head b\s*\{[\s\S]*?font-size:\s*0\.75rem/.test(treeCss),
    "0.75rem title, 0.2rem gap (Tooltip-Zähler im Browser-Smoke)"
  );
  uiOk(
    "Tree-Breiten CSS: Workspace ohne Sidebar, Grid min-width, Zeilen-Clamp und Scrollcontainer",
    /\.tree-workspace\s*\{[\s\S]*?display:\s*flex;[\s\S]*?flex-direction:\s*column;/.test(treeCss) &&
      !/grid-template-columns:\s*clamp\(220px/.test(treeCss) &&
      /\.tree-grid\s*\{[\s\S]*?width:\s*100%;[\s\S]*?min-width:\s*760px;/.test(treeCss) &&
      /\.node-name\s*\{[\s\S]*?-webkit-line-clamp:\s*2/.test(treeCss) &&
      /\.tree-scroll\s*\{[\s\S]*?overflow-x:\s*auto/.test(treeCss),
    "full-width workspace, min-width 760, line-clamp 2, tree-scroll (Breiten/equal heights im Browser-Smoke)"
  );
  uiOk(
    "Tree-Scroll: volle Grid-Hoehe (max-height none, overflow-x auto, overflow-y visible), kein Desktop-Clamp, kein Scroll-Anchoring im Grid",
    /\.tree-scroll\s*\{[^}]*overflow-x:\s*auto;[^}]*overflow-y:\s*visible;[^}]*max-height:\s*none;/.test(treeCss) &&
      !/max-height:\s*clamp\(/.test(treeCss) &&
      /@media \(max-width: 820px\)[\s\S]*?\.tree-scroll\s*\{\s*max-height:\s*none;\s*\}/.test(treeCss) &&
      /\.tree-grid\s*\{[^}]*overflow-anchor:\s*none;/.test(treeCss) &&
      !/overflow-anchor:\s*none/.test(styleCss),
    "full-height tree container without max-height cap, no vertical inner scroll, overflow-anchor none only on .tree-grid (Hoehe/Karten/Scroll-Stabilitaet im Browser-Smoke)"
  );
  uiOk(
    "Mobil: Extras-Zelle pro Rang, Label und ausgeblendeter Header im CSS",
    /@media \(max-width: 820px\)[\s\S]*?\.tree-extras-head\s*\{\s*display:\s*none/.test(treeCss) &&
      /@media \(max-width: 820px\)[\s\S]*?\.tree-extras-cell\s*\{[\s\S]*?flex:\s*1 1 100%/.test(treeCss) &&
      /\.tree-extras-cell::before\s*\{[\s\S]*?content:\s*attr\(data-extra-label\)/.test(treeCss),
    "einspaltig, data-extra-label-CSS, Header aus (Label/Wert im Browser-Smoke)"
  );
  uiOk(
    "Skip-Link-CSS: Fokus macht den Link sichtbar",
    /\.skip-link:focus\s*\{[\s\S]*?top:\s*0\.5rem/.test(styleCss),
    ".skip-link:focus (DOM/Fokus/Ziel im Browser-Smoke)"
  );
  uiOk(
    "Mobil: Nation-Tab-Leiste scrollt in der Leiste, Typ-Select kompakt, Filterleiste ueber dem Grid",
    /id="nationTabs"/.test(treePage) &&
      !/id="treeNation"/.test(treePage) &&
      /id="treeType"/.test(treePage) &&
      !/id="boardNationSelect"|id="boardTypeSelect"|id="typeSelectMobile"/.test(treePage) &&
      /@media \(max-width: 820px\)[\s\S]*?\.tree-switcher\s*\{[\s\S]*?flex-wrap:\s*nowrap;/.test(treeCss) &&
      /@media \(max-width: 820px\)[\s\S]*?\.nation-tabs\s*\{[\s\S]*?flex:\s*1 1 auto;[\s\S]*?min-width:\s*0;/.test(treeCss) &&
      /@media \(max-width: 820px\)[\s\S]*?\.topbar-select \.field-label\s*\{\s*display:\s*none;/.test(treeCss) &&
      /@media \(max-width: 820px\)[\s\S]*?\.topbar-select \.select-input\s*\{[\s\S]*?max-width:\s*6\.5rem;/.test(treeCss) &&
      /@media \(max-width: 820px\)[\s\S]*?\.tree-filter-bar \.tree-search\s*\{[\s\S]*?flex:\s*1 1 100%;/.test(treeCss),
    "nationTabs/treeType + .tree-filter-bar (Fokus/Switch im Browser-Smoke)"
  );
  uiOk(
    "Touch-Ziele >= 24px und Fokus-Sichtbarkeit (dim, file-btn)",
    /\.pinbtn\s*\{[\s\S]*?width:\s*1\.5rem;[\s\S]*?height:\s*1\.5rem/.test(treeCss) &&
      /\.chip-remove\s*\{[\s\S]*?width:\s*1\.5rem;[\s\S]*?height:\s*1\.5rem/.test(styleCss) &&
      /\.file-btn:focus-within\s*\{[\s\S]*?outline:\s*2px solid var\(--accent\)/.test(styleCss) &&
      /\.node-wrap\.dim:focus-within\s*\{[\s\S]*?opacity:\s*1/.test(treeCss),
    "1.5rem pin/chip + focus-within Regeln"
  );
  uiOk(
    "Lokale Suche: schmale Filterleiste direkt ueber dem Grid, Status sichtbar, Kein-Treffer-CSS",
    /id="searchCount" role="status" aria-live="polite"/.test(treePage) &&
      /class="tree-filter-bar"/.test(treePage) &&
      treePage.indexOf('id="search"') > treePage.indexOf('class="panel tree-board"') &&
      treePage.indexOf('id="search"') < treePage.indexOf('class="tree-scroll"') &&
      treePage.indexOf('id="searchCount"') < treePage.indexOf('class="tree-scroll"') &&
      !/tree-board-foot/.test(treePage) &&
      /\.tree-search-status\.is-empty\s*\{\s*color:\s*var\(--warning\);/.test(treeCss) &&
      (() => {
        const match = treeCss.match(/\.node-wrap\.dim\s*\{\s*opacity:\s*([0-9.]+);/);
        const value = match ? Number(match[1]) : NaN;
        return value >= 0.35 && value <= 0.45;
      })(),
    "Filterleiste ueber dem Grid + sichtbarer Status + Kein-Treffer + Dim-Opacity 0.4 (Verhalten im Browser-Smoke)"
  );
  uiOk(
    "Profil-Import-Konflikt: Vergleichspanel, Override/Create/Cancel, atomarer Store-Override",
    /<section class="import-conflict" id="importConflict"[\s\S]*?id="importConflictTitle"[\s\S]*?id="importConflictDiff"[\s\S]*?id="importConflictOverride"[\s\S]*?id="importConflictNew"[\s\S]*?id="importConflictCancel"/.test(treePage) &&
      /\.import-conflict-diff\s*\{[\s\S]*?overflow-y:\s*auto/.test(treeCss) &&
      /function profileConflictTarget/.test(treeJs) &&
      /function computeImportDiff/.test(treeJs) &&
      /function showImportConflict/.test(treeJs) &&
      /function handleImportOverride/.test(treeJs) &&
      /function handleImportCreateNew/.test(treeJs) &&
      /cancelPendingImportConflict/.test(treeJs) &&
      /showImportConflict\(conflict, validated\[0\]\.imported\)/.test(treeJs) &&
      /const outcome = ProgressStore\.overrideLocalProfile\(state\.existing\.id, state\.imported\.payload\)/.test(treeJs) &&
      /overrideLocalProfile\(id, importedPayload\)\s*\{[\s\S]*?return this\.updateLocalStore\(\(store\) => \{[\s\S]*?entry\.payload = importedPayload;[\s\S]*?store\.active = id;/.test(treeJs) &&
      /modal\.addEventListener\("cancel"/.test(treeJs) &&
      /modal\.addEventListener\("close"/.test(treeJs),
    "Panel-Markup, scrollbare Diff-Liste, Escape/Cancel, ein updateLocalStore fuer Override"
  );
  if (!FILTER_NORM) console.log(`\n${uiChecks} UI-Checks · ${uiFailures} Fehler`);
}

/* ---------- summary ---------- */
{
  const suiteRows = [
    ["Snapshot-Checks", checks, failures],
    ["Live-Checks", liveChecks, liveFailures],
    ["Baum-Checks", allChecks, allFailures],
    ["Ausgaben-Checks", spentChecks, spentFailures],
    ["Plan-Karten-Checks", planChecks, planFailures],
    ["Multi-Ziel-/Share-Checks", multiChecks, multiFailures],
    ["Extras-Checks", extraChecks, extraFailures],
    ["Rank-Gate-/Extras-Rank-Checks", gateChecks, gateFailures],
    ["Startrang-Checks", startChecks, startFailures],
    ["Solver-/Kern-Checks", stressChecks, stressFailures],
    ["UI-Helfer-Checks", helperChecks, helperFailures],
    ["Result-Hash-Checks", hashChecks, hashFailures],
    ["Globale-Suche-Checks", searchChecks, searchFailures],
    ["i18n-Checks", i18nChecks, i18nFailures],
    ["PWA-Checks", pwaChecks, pwaFailures],
    ["UI-Checks", uiChecks, uiFailures],
  ];
  const total = suiteRows.reduce((sum, [, count]) => sum + count, 0);
  const failed = suiteRows.reduce((sum, [, , errors]) => sum + errors, 0);
  if (FILTER_NORM) {
    if (total === 0) {
      console.error(`Keine Checks matchen Filter "${FILTER_TEXT}".`);
      process.exit(2);
    }
    for (const [label, count, errors] of suiteRows) {
      if (count > 0) console.log(`${label}: ${count} Checks · ${errors} Fehler`);
    }
    console.log(`Filter "${FILTER_TEXT}": ${total} Checks · ${failed} Fehler`);
  } else {
    console.log("\nValidierungs-Übersicht");
    console.log(`  (a) leer + JAS39E:        ${num(a.total.rp)} RP / ${num(a.total.sl)} SL / ${a.plan.length} Fahrzeuge / ${a.gatesMet}/${a.gatesRequired} Gates`);
    console.log(`  (b) Rank I–II gekauft:    ${num(b.total.rp)} RP / ${num(b.total.sl)} SL / ${b.plan.length} Fahrzeuge / ${b.gatesMet}/${b.gatesRequired} Gates`);
    console.log(`  (c) Ziel gekauft:         ${num(c.total.rp)} RP / ${num(c.total.sl)} SL / ${c.plan.length} Fahrzeuge (alreadyOwned=${c.alreadyOwned})`);
    console.log(`  (d) Fokker erforscht:     ${num(d.total.rp)} RP / ${num(d.total.sl)} SL / ${d.plan.length} Fahrzeuge; Fokker ${num(fokker.rp)} RP + ${num(fokker.sl)} SL; Gate I ${d.gates[0].current}/${d.gates[0].required} → +${d.gates[0].added}`);
    console.log("");
    for (const [label, count, errors] of suiteRows) {
      console.log(`${count} ${label} · ${errors} Fehler`);
    }
    console.log(`${total} Checks gesamt · ${failed} Fehler`);
  }
  if (failed) process.exit(1);
  console.log(FILTER_NORM ? "Alle gefilterten Tests bestanden." : "Alle Tests bestanden.");
}
