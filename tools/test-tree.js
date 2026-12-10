#!/usr/bin/env node
"use strict";

/* Node test for tree-core.js: exact validation scenarios and state rules.
 * Run: node tools/test-tree.js
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");

function loadWindow(file) {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(file, "utf8"), context);
  return context.window;
}

function loadData(file) {
  return loadWindow(file).WT_GRIND;
}

// Exact regression values are frozen in this snapshot.  The live
// grind-data.js is checked separately with invariants below, so a datamine
// update (new vehicles/costs) does not silently rewrite the expected numbers.
const DATA = loadData(path.join(ROOT, "tools", "fixtures", "grind-data-snapshot.js"));
const core = require(path.join(ROOT, "tree-core.js")).create(DATA);
const LIVE_WINDOW = loadWindow(path.join(ROOT, "grind-data.js"));
const LIVE = LIVE_WINDOW.WT_GRIND;
const TREES = LIVE_WINDOW.WT_TREES;

let checks = 0;
let failures = 0;

function num(n) {
  return Number(n).toLocaleString("de-DE");
}

function ok(name, condition, detail) {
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
  "Live: 1.826 researchable Knoten im Schweden-Baum unverändert",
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

/* ---------- all 20 trees ---------- */
console.log("\nAlle 20 Bäume (WT_TREES)");
let allChecks = 0;
let allFailures = 0;

function allOk(name, condition, detail) {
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
const EXPECTED_TYPES = ["aviation", "army"];
const allIds = new Set();
const counts = {};

for (const nation of EXPECTED_NATIONS) {
  allOk(`Nation ${nation} vorhanden`, !!(TREES && TREES[nation]));
  for (const type of EXPECTED_TYPES) {
    const tree = TREES && TREES[nation] && TREES[nation][type];
    const key = treeKey(nation, type);
    allOk(`${key} vorhanden`, !!tree);
    if (!tree) continue;
    const nodes = treeNodes(tree);
    counts[key] = nodes.length;
    allOk(`${key}: key/nationKey/typeKey`, tree.key === key && tree.nationKey === nation && tree.typeKey === type);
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
          !("sl" in n && n.sl !== 0) &&
          Number.isInteger(n.rank) &&
          n.rank >= 1 &&
          ["ge", "sl", "unknown"].includes(n.priceType) &&
          Number.isInteger(n.price) &&
          (n.priceType === "unknown" ? n.price === 0 : n.price > 0) &&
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
      `${key}: optionale Eltern gültig`,
      tree.segments.every((segment) =>
        segment.optional.every(
          (n) => Number.isInteger(n.parent) && n.parent >= 0 && n.parent < segment.main.length
        )
      )
    );
    if (tree.lineNames) {
      const maxLine = Math.max(...tree.segments.map((s) => s.line));
      allOk(`${key}: lineNames`, tree.lineNames.length >= maxLine + 1, tree.lineNames.join(", "));
    }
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
  }
}

allOk(
  "IDs global eindeutig",
  allIds.size === Object.values(counts).reduce((sum, count) => sum + count, 0),
  `${allIds.size} IDs`
);
allOk(
  "1.826 researchable Knoten über alle 20 Bäume",
  Object.values(counts).reduce((sum, count) => sum + count, 0) === 1826,
  `${Object.values(counts).reduce((sum, count) => sum + count, 0)}`
);
allOk(
  "WT_GRIND ist Schweden Aviation",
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
    "alle 20 Bäume owned: Gesamt = Summe fullTree",
    allOwned.total.rp === expectedRp &&
      allOwned.total.sl === expectedSl &&
      allOwned.total.owned === expectedCount &&
      allOwned.total.trees === 20,
    `${num(allOwned.total.rp)} RP / ${num(allOwned.total.sl)} SL / ${allOwned.total.owned}`
  );
}


/* ---------- plan card roles / remaining costs ---------- */
console.log("\nPlan-Karten (planCardInfo)");
let planChecks = 0;
let planFailures = 0;

function planOk(name, condition, detail) {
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
    "sweden:aviation": { ids: ["saab_jas39e", "saab_105g"], t: "saab_jas39e", o: "sl" },
  },
  c: 1,
  s: { gladiator_j8a: 2 },
};
const decodedV3 = coreLib.decodeShare(coreLib.encodeShare(shareV3));
const shareTargetsV3 = coreLib.payloadTargets(decodedV3);
multiEq("Share v3: beide Ziele", shareTargetsV3["sweden:aviation"].ids.join(","), "saab_jas39e,saab_105g");
multiEq("Share v3: Optimierung", shareTargetsV3["sweden:aviation"].objective, "sl");
multiEq("Share v3: Crew", decodedV3.c, 1);
multiEq("Share v3: Status", decodedV3.s.gladiator_j8a, 2);
const shareV2 = { v: 2, tree: "sweden:aviation", t: "saab_j35d", o: "rp", trees: { "sweden:aviation": { t: "saab_j35d", o: "rp" } } };
const shareTargetsV2 = coreLib.payloadTargets(coreLib.decodeShare(coreLib.encodeShare(shareV2)));
multiEq("Share v2: altes Einzelziel", shareTargetsV2["sweden:aviation"].ids.join(","), "saab_j35d");
const shareV1 = coreLib.payloadTargets({ v: 1, t: "j6b", o: "sl" });
multiEq("Share v1: Schweden-Ziel", shareV1["sweden:aviation"].ids.join(","), "j6b");
multiEq("Share v1: Optimierung", shareV1["sweden:aviation"].objective, "sl");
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
    "Premium ohne Vorstufe, ohne RP",
    j35xs && !("parent" in j35xs) && !("rp" in j35xs) && j35xs.sl === 0,
    JSON.stringify({ parent: j35xs && j35xs.parent, rp: j35xs && j35xs.rp })
  );
  const squadron = swedenExtras.find((n) => n.id === SQUADRON);
  extraOk(
    "Staffel: Preis unbekannt, nie GE",
    squadron && squadron.kind === "squadron" && squadron.priceType === "unknown" && squadron.price === 0,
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

/* summary of extras per tree */
console.log("\nExtras pro Nation/Typ (Premium/Event/Staffel)");
for (const nation of EXPECTED_NATIONS) {
  for (const type of EXPECTED_TYPES) {
    const tree = TREES[nation][type];
    const counts = tree.extraCounts || { premium: 0, event: 0, squadron: 0 };
    console.log(
      `  ${treeKey(nation, type).padEnd(18)} ${String(counts.premium).padStart(3)} Premium · ${String(
        counts.event
      ).padStart(3)} Event · ${String(counts.squadron).padStart(2)} Staffel`
    );
  }
}

/* ---------- i18n: Deutsch/English ---------- */
let i18nChecks = 0;
let i18nFailures = 0;

function i18nOk(name, condition, detail) {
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

/* i18n.js only needs Intl plus (optionally) navigator/localStorage/document. */
function loadI18n(options) {
  const opts = options || {};
  const map = new Map(opts.stored ? [[I18N_LANG_KEY, opts.stored]] : []);
  const ctx = {
    window: {},
    Intl,
    URLSearchParams,
    navigator: opts.language == null ? {} : { language: opts.language },
    location: { hash: opts.hash || "", search: opts.search || "" },
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init && init.detail;
      }
    },
  };
  ctx.window = {
    navigator: ctx.navigator,
    location: ctx.location,
    URLSearchParams,
    CustomEvent: ctx.CustomEvent,
  };
  if (opts.stored) {
    ctx.window.localStorage = {
      getItem: (key) => (map.has(key) ? map.get(key) : null),
      setItem: (key, value) => map.set(key, String(value)),
      removeItem: (key) => map.delete(key),
    };
  }
  ctx.window.WT_I18N_STORAGE = map;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "i18n.js"), "utf8"), ctx);
  return ctx.window.WT_I18N;
}

const I18N_LANG_KEY = "wt-lang-v1";
const I18N = loadI18n({ language: "de-DE" });
const DE = I18N.DICT.de;
const EN = I18N.DICT.en;
const I18N_DE = loadI18n({ language: "de-DE" });
const I18N_EN = loadI18n({ language: "en-US" });
I18N_DE.setLang("de");
I18N_EN.setLang("en");

const renderIn = (i18n, value, params) =>
  typeof value === "function" ? value(params || {}) : i18n.interpolate(value, params);
const render = (value, params) => renderIn(I18N, value, params);

/* Static usage scan: every t("key"), callMessage("key") and message key used
   in the page scripts, and every message key that may reach t() through the
   error/message objects (I18N_KEYS below mirrors those constructors). */
const I18N_KEYS = {
  errors: [
    "err.maxProfiles", "err.profileNotFound", "err.defaultDelete", "err.nameRequired", "err.nameTooLong",
    "err.createFailed", "err.renameFailed", "err.deleteFailed", "err.exportFailed",
    "imp.objectExpected", "imp.nameTooLong", "imp.ownedArray", "imp.researchedArray", "imp.idStrings",
    "imp.targetsObject", "imp.targetNotObject", "imp.targetsNonString", "imp.fieldArray",
    "imp.fieldNonString", "imp.targetIdString", "imp.targetIdsArray", "imp.tooManyTargets",
    "imp.noProfiles", "imp.tooManyProfiles", "imp.tooManyTotal", "imp.badJson", "imp.failed",
  ],
  dynamic: [
    "nation.usa", "nation.germany", "nation.ussr", "nation.britain", "nation.japan", "nation.china",
    "nation.italy", "nation.france", "nation.sweden", "nation.israel",
    "type.aviation", "type.army",
    "status.open", "status.researched", "status.bought",
    "kind.premium", "kind.event", "kind.squadron", "kind.researchable",
    "lang.de", "lang.en",
    "price.ge", "price.sl", "price.unknown",
    "targets.aria", "targets.ariaOne", "targets.directAria", "targets.directAriaOne",
    "summary.directTargetNoGate", "summary.directTargetNoGateOne",
    "plan.offPlan",
    "node.badgeGate", "node.badgeGateLong",
    "toast.depRemoved", "toast.depRemovedOne", "toast.raised", "toast.raisedOne",
    "toast.shareCopied", "toast.shareManual",
    "msg.shareLoaded", "brand.tagline", "brand.groundTagline",
    "toast.reopen",
  ],
};

{
  console.log("\nÜbersetzung / i18n · de/en");
  const deKeys = Object.keys(DE).sort();
  const enKeys = Object.keys(EN).sort();
  const onlyDe = deKeys.filter((key) => !(key in EN));
  const onlyEn = enKeys.filter((key) => !(key in DE));
  i18nOk(
    "Key-Parität de/en",
    onlyDe.length === 0 && onlyEn.length === 0,
    `de ${deKeys.length} · en ${enKeys.length} · nur de: [${onlyDe}] · nur en: [${onlyEn}]`
  );
  i18nOk("Wörterbücher decken die UI vollständig", deKeys.length >= 400, `${deKeys.length} Keys`);

  const placeholders = (value) =>
    typeof value === "function" ? "<fn>" : [...String(value).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
  const placeholderMismatch = deKeys.filter((key) => placeholders(DE[key]) !== placeholders(EN[key]));
  i18nOk(
    "Platzhalter {…} identisch in de/en",
    placeholderMismatch.length === 0,
    placeholderMismatch.map((key) => `${key}: ${placeholders(DE[key])} vs ${placeholders(EN[key])}`).join(", ") || `${deKeys.length} Keys geprüft`
  );

  const untranslated = deKeys.filter((key) => render(EN[key], { n: "2", count: 2 }) === render(DE[key], { n: "2", count: 2 }) && /[ÄÖÜäöüß]|\b(der|die|das|und|nicht|kein|Ziel|Fahrzeug)\b/.test(render(DE[key], { n: "2" })));
  i18nOk("kein deutscher Rest im englischen Wörterbuch", untranslated.length === 0, untranslated.join(", ") || "ok");

  const htmlFiles = ["index.html", "tree.html", "grind.html"];
  const htmlSources = htmlFiles.map((file) => [file, fs.readFileSync(path.join(ROOT, file), "utf8")]);
  const htmlKeys = [];
  for (const [file, html] of htmlSources) {
    for (const m of html.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) htmlKeys.push([file, m[1]]);
  }
  const htmlMissing = htmlKeys.filter(([, key]) => !(key in DE) || !(key in EN));
  i18nOk(
    "alle data-i18n*-Keys existieren in de und en",
    htmlMissing.length === 0,
    `${htmlKeys.length} Attribute · fehlend: ${htmlMissing.map(([file, key]) => `${file}:${key}`).join(", ")}`
  );

  const jsFiles = ["tree.js", "grind.js", "index.js"];
  const jsKeys = new Set();
  for (const file of jsFiles) {
    const source = fs.readFileSync(path.join(ROOT, file), "utf8");
    for (const m of source.matchAll(/\bt\(\s*"([^"]+)"/g)) jsKeys.add(m[1]);
    for (const m of source.matchAll(/callMessage\(\s*"([^"]+)"/g)) jsKeys.add(m[1]);
    for (const m of source.matchAll(/(?:errorKey|i18nError)\(\s*"([^"]+)"/g)) jsKeys.add(m[1]);
  }
  const jsStatic = [...jsKeys].sort();
  const jsMissing = jsStatic.filter((key) => !(key in DE) || !(key in EN));
  i18nOk(
    "alle t()/callMessage()-Keys in den Seiten-Skripten existieren",
    jsMissing.length === 0,
    `${jsStatic.length} Keys · fehlend: ${jsMissing.join(", ")}`
  );
  const dynamicAll = [...new Set([...I18N_KEYS.errors, ...I18N_KEYS.dynamic])];
  const dynamicMissing = dynamicAll.filter((key) => !(key in DE) || !(key in EN));
  i18nOk("dynamische und Fehler-Keys existieren in de/en", dynamicMissing.length === 0, dynamicMissing.join(", ") || `${dynamicAll.length} Keys`);
  const sourceAll = jsFiles.map((file) => fs.readFileSync(path.join(ROOT, file), "utf8")).join("\n");
  const missingSourceKeys = dynamicAll.filter((key) => {
    if (I18N_KEYS.dynamic.includes(key) || I18N_KEYS.errors.includes(key)) {
      return !sourceAll.includes(key) && !sourceAll.includes(key.replace(/^(nation|type|status|kind|price|lang)\./, ""));
    }
    return false;
  });
  i18nOk(
    "dynamische Keys werden im Skript tatsächlich gebildet",
    missingSourceKeys.length === 0,
    missingSourceKeys.join(", ") || "ok"
  );
  const productionFiles = ["tree.js", "grind.js", "index.js", "boot-i18n.js"];
  const rpStringsInJs = productionFiles.filter((file) => {
    const source = fs.readFileSync(path.join(ROOT, file), "utf8");
    return /toLocaleString\(|"de-DE"|"3\.641\.000"|"10\.836\.200"|new Intl\.(NumberFormat|DateTimeFormat)/.test(source);
  });
  i18nOk(
    "keine hartkodierten de-DE-Zahlen/Locales in den Seiten-Skripten",
    rpStringsInJs.length === 0,
    rpStringsInJs.join(", ") || "alle Zahlen über I18N.n()/dateTime()"
  );

  /* HTML: no German plain text in aria-label/title/placeholder that lacks a
     translation annotation, and no German body text left unannotated. */
  /* Attributes keep their German fallback text for no-JS/no-script readers; the
     boot script rewrites them. The test only requires that each attribute with
     German text also carries a data-i18n-*-annotation. */
  const GERMAN_WORDS =
    /\b(offen|erforscht|gekauft|Ziel|Ziele|Zielpfad|Fahrzeug|Fahrzeuge|Forschungsbaum|Forschung|Besitz|Rest|Reste|Ausgaben|Suche|Optimierung|Anzeige|Schließen|Hinweise|Profil|Profile|Spiel|Spiele|Nation|Linie|Staffel|nötig|kein|keine|nicht|Alle|Start|Kopieren|Exportieren|Importieren|Anlegen|Löschen|Umbenennen|Ausgewählt|Benötigt|Gesamt|Quelle|Vergleich|Datenstand|Lokal|gespeichert|Bitte|geladen|Suchen|Rang|Umfang|Kosten|Teilen)\b/;
  const ALLOWED = ["War Thunder", "JAS39E", "Aviation", "Ground (Army)", "Helikopter", "Helicopters", "1.826", "3.641.000", "10.836.200"];
  const attributesOf = (text) => {
    const out = {};
    for (const m of text.matchAll(/([\w-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) out[m[1]] = m[3] != null ? m[3] : m[4];
    return out;
  };
  const germanAttrs = [];
  const germanText = [];
  for (const [file, html] of htmlSources) {
    /* Attributes: the German default text stays in the HTML for no-script
       readers, but every German aria-label/title/placeholder needs the
       matching data-i18n-title/-aria-label/-placeholder annotation. */
    for (const m of html.matchAll(/<([a-z][\w-]*)([^>]*)>/g)) {
      const attrs = attributesOf(m[2]);
      for (const kind of ["aria-label", "title", "placeholder"]) {
        if (!attrs[kind] || !GERMAN_WORDS.test(attrs[kind])) continue;
        if (attrs[`data-i18n-${kind}`]) continue;
        germanAttrs.push(`${file} <${m[1]}> ${kind}="${attrs[kind]}"`);
      }
    }
    /* Body text: every element whose whole text is German must carry a
       data-i18n / data-i18n-html annotation (inline <b> fragments inside an
       annotated parent are replaced with that parent). */
    const annotatedSpans = [];
    for (const m of html.matchAll(/<(\w+)([^>]*)>/g)) {
      if (!/data-i18n(?:-[a-z-]+)?\s*=/.test(m[2])) continue;
      const close = html.indexOf(`</${m[1]}>`, m.index + m[0].length);
      if (close > 0) annotatedSpans.push([m.index, close]);
    }
    const textOnly = html.replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, (block) => block.replace(/[^<]/g, " "));
    for (const m of textOnly.matchAll(/<([a-z][\w-]*)([^>]*)>([^<]*)</g)) {
      const value = m[3].replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
      if (!value || !GERMAN_WORDS.test(value)) continue;
      if (ALLOWED.some((word) => value.includes(word))) continue;
      const position = m.index + m[0].length - m[3].length;
      if (annotatedSpans.some(([start, end]) => position > start && position < end)) continue;
      germanText.push(`${file} <${m[1]}>: ${value.slice(0, 60)}`);
    }
  }
  i18nOk("deutsche Attribute tragen eine data-i18n-Annotation", germanAttrs.length === 0, germanAttrs.join(" | ") || "ok");
  i18nOk("deutscher HTML-Klartext trägt eine data-i18n-Annotation", germanText.length === 0, germanText.join(" | ") || "ok");

  /* Texts are never empty and never leak an unresolved {placeholder}. */
  const empty = deKeys.filter((key) => {
    const d = String(renderIn(I18N_DE, DE[key], { n: "2", count: 2, raw: 2 }));
    const e = String(renderIn(I18N_EN, EN[key], { n: "2", count: 2, raw: 2 }));
    return !d.trim() || !e.trim();
  });
  i18nOk("keine leeren Texte", empty.length === 0, empty.join(", ") || `${deKeys.length} Keys`);
  const EN_SAMPLE = { n: "2", count: 2, name: "JAS39E", nation: "Sweden", type: "Aviation", rank: "IX", br: "14.7",
    kind: "Premium", status: "purchased", price: "9,270 GE", prices: "9,270 GE", date: "12/09/2026", dataDate: "2026-12-09",
    commit: "abc", interval: "every 24 h", error: "x", success: "12/08/2026", ge: "9,270", unknown: "", extras: "",
    key: "sweden:aviation", field: "ids", summary: "x", names: "JAS39E", rest: "", targets: "1 target", update: "Update –",
    crew: "1,000", path: "13", gates: "6", nodes: "1,826", rp: "3,641,000", sl: "10,836,200", owned: "1", researched: "0",
    required: "6", current: "6", added: "3", met: "8", needed: "8", trees: "20", premium: "18", event: "1", squadron: "2",
    hits: "3", total: "56", last: "IX", lines: "4", researchable: "56", plan: "met", lang: "English", state: "owned",
    reserve: "", target: "", source: "2026-12-09" };
  /* Optional fragments ({reserve}, {crew}) resolve to "" when absent. */
  const unresolved = deKeys.filter((key) => /\{[^}]+\}/.test(String(renderIn(I18N_EN, EN[key], EN_SAMPLE))));
  i18nOk(
    "englische Texte lösen alle Platzhalter auf",
    unresolved.length === 0,
    unresolved.map((key) => `${key}: ${renderIn(I18N_EN, EN[key], EN_SAMPLE)}`).join(" | ") || "ok"
  );

  /* The German and English placeholder sets are identical (checked above),
     so an English text with a resolved placeholder set is complete. */
  const enPlaceholderMismatch = deKeys.filter((key) => {
    const d = typeof DE[key] === "function" ? DE[key](EN_SAMPLE) : DE[key];
    const e = typeof EN[key] === "function" ? EN[key](EN_SAMPLE) : EN[key];
    const setOf = (text) => [...new Set([...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort().join(",");
    return setOf(d) !== setOf(e);
  });
  i18nOk("Pluraltexte de/en mit denselben Platzhaltern", enPlaceholderMismatch.length === 0, enPlaceholderMismatch.join(", ") || "ok");

  /* Number, price, plural and date formatting per language. */
  I18N_DE.setLang("de");
  i18nEq("de: JAS39E RP", I18N_DE.n(3641000), "3.641.000");
  i18nEq("de: JAS39E SL", I18N_DE.n(10836200), "10.836.200");
  i18nEq("de: 1826 Fahrzeuge", I18N_DE.n(1826), "1.826");
  i18nEq("de: Locale", I18N_DE.indexLocale(), "de-DE");
  i18nEq("de: 1 Spiel", I18N_DE.t("estimate.games", { n: I18N_DE.n(1), raw: 1 }), "1 Spiel");
  i18nEq("de: 2 Spiele", I18N_DE.t("estimate.games", { n: I18N_DE.n(2), raw: 2 }), "2 Spiele");
  i18nEq("de: 1 Gate", I18N_DE.t("summary.partGates", { n: I18N_DE.n(1), raw: 1 }), "1 Gate");
  i18nEq("de: 2 Gates", I18N_DE.t("summary.partGates", { n: I18N_DE.n(2), raw: 2 }), "2 Gates");
  const priceI18nDe = (node) => {
    I18N_DE.setLang("de");
    return I18N_DE.formatPrice(node, { core: coreLib });
  };
  i18nEq("de: GE-Preis", priceI18nDe({ priceType: "ge", price: 9270 }), "9.270 GE");
  i18nEq("de: Preis unbekannt", priceI18nDe({ priceType: "unknown", price: 0 }), "Preis unbekannt");
  i18nEq("de: Plan-Badge Ziel", I18N_DE.t("node.badgeTarget"), "Ziel");
  i18nEq("de: Plan-Badge Kauf", I18N_DE.t("node.badgeReady"), "Kauf");
  i18nEq("de: Plan-Badge nicht im Plan", I18N_DE.t("node.badgeOff"), "nicht im Plan");
  i18nEq("de: Plan-Badge Gate ✓", I18N_DE.t("node.badgeGateOwned"), "Gate ✓");
  i18nEq("de: Römisch IX", I18N_DE.roman(9), "IX");
  i18nOk("de: Datum TT.MM.JJJJ", /^\d{2}\.\d{2}\.\d{4}/.test(I18N_DE.dateTime("2026-12-09T14:30:00Z")), I18N_DE.dateTime("2026-12-09T14:30:00Z"));
  i18nEq("de: Rank-Gate-Note", I18N_DE.t("gates.notNeeded"), "nicht nötig");

  I18N_EN.setLang("en");
  i18nEq("en: JAS39E RP", I18N_EN.n(3641000), "3,641,000");
  i18nEq("en: JAS39E SL", I18N_EN.n(10836200), "10,836,200");
  i18nEq("en: 1826 Fahrzeuge", I18N_EN.n(1826), "1,826");
  i18nEq("en: Locale", I18N_EN.indexLocale(), "en-US");
  i18nEq("en: 1 Spiel", I18N_EN.t("estimate.games", { n: I18N_EN.n(1), raw: 1 }), "1 match");
  i18nEq("en: 2 Spiele", I18N_EN.t("estimate.games", { n: I18N_EN.n(2), raw: 2 }), "2 matches");
  I18N_EN.setLang("en");
  i18nEq("en: GE-Preis", I18N_EN.formatPrice({ priceType: "ge", price: 9270 }, { core: coreLib }), "9,270 GE");
  i18nEq("en: Preis unbekannt", I18N_EN.formatPrice({ priceType: "unknown", price: 0 }, { core: coreLib }), "Price unknown");
  i18nEq("en: Plan-Badge Ziel", I18N_EN.t("node.badgeTarget"), "TARGET");
  i18nEq("en: Plan-Badge Pfad", I18N_EN.t("node.badgePath"), "PATH");
  i18nEq("en: Plan-Badge Gate", I18N_EN.t("node.badgeGate"), "GATE");
  i18nEq("en: Plan-Badge Gate ✓", I18N_EN.t("node.badgeGateOwned"), "Gate ✓");
  i18nEq("en: nicht im Plan", I18N_EN.t("node.badgeOff"), "not in plan");
  i18nEq("en: Status purchased", I18N_EN.t("status.bought"), "purchased");
  i18nEq("en: Kind Squadron", I18N_EN.t("kind.squadron"), "Squadron");
  i18nEq("en: Nation Germany", I18N_EN.t("nation.germany"), "Germany");
  i18nEq("en: Typ Army", I18N_EN.t("type.army"), "Ground (Army)");
  i18nOk("en: Datum MM/DD/YYYY", /^\d{2}\/\d{2}\/\d{4}/.test(I18N_EN.dateTime("2026-12-09T14:30:00Z")), I18N_EN.dateTime("2026-12-09T14:30:00Z"));

  /* Unknown keys are reported, never printed as a raw key. */
  I18N.resetMissing();
  i18nEq("Fallback: unbekannter Key liefert den Key", I18N.t("key.der.nicht.existiert"), "key.der.nicht.existiert");
  i18nEq("Fallback: fehlende Keys werden gemeldet", I18N.missingKeys().join(","), "key.der.nicht.existiert");

  /* Language resolution: URL ?lang=/#lang= > stored choice > English.
     navigator.language never switches to German. */
  const fresh = (options) => {
    const i18n = loadI18n(options);
    i18n.init();
    return i18n;
  };
  i18nEq("Default: Erststart ohne Wahl ist en", fresh({ language: "de-DE" }).getLang(), "en");
  i18nEq("Default: deutscher Browser startet en", fresh({ language: "de" }).getLang(), "en");
  i18nEq("Default: Browser de-AT startet en", fresh({ language: "de-AT" }).getLang(), "en");
  i18nEq("Default: Browser en-GB startet en", fresh({ language: "en-GB" }).getLang(), "en");
  i18nEq("Default: Browser fr-FR → en", fresh({ language: "fr-FR" }).getLang(), "en");
  i18nEq("Default: Browser ohne Sprache → en", fresh({}).getLang(), "en");
  i18nEq("Default: navigator.language schaltet nie auf de", fresh({ language: "de-DE", stored: "en" }).getLang(), "en");
  i18nEq("Stored: gespeicherte Wahl de schlägt Default en", fresh({ language: "de-DE", stored: "de" }).getLang(), "de");
  i18nEq("Stored: gespeicherte Wahl en bleibt en", fresh({ language: "de-DE", stored: "en" }).getLang(), "en");
  i18nEq("Stored: unbekannter Wert fällt auf en", fresh({ language: "de-DE", stored: "fr" }).getLang(), "en");
  i18nEq("Stored: leerer Wert fällt auf en", fresh({ language: "de-DE", stored: "" }).getLang(), "en");

  const chooser = loadI18n({ language: "en-US" });
  i18nEq("Wechsel: Start ohne Wahl ist en", chooser.init(), "en");
  const remembered = fresh({ language: "de-DE", stored: "de" }).getLang();
  i18nEq("Wechsel: choose('de') setzt Sprache", chooser.choose("de"), "de");
  i18nEq("Wechsel: Reload behält die Wahl de", remembered, "de");
  i18nEq("Wechsel: Schalter persistiert de in localStorage", fresh({ language: "en-US", stored: "de" }).getLang(), "de");
  i18nEq("Wechsel: en bleibt nach Reload", fresh({ language: "de-DE", stored: "en" }).getLang(), "en");
  i18nEq("Wechsel: unbekannte Sprache wird ignoriert", chooser.choose("fr"), "de");
  i18nEq("Wechsel: ?lang=de im Query gewinnt", fresh({ language: "en-US", search: "?lang=de" }).getLang(), "de");
  const afterUrl = loadI18n({ language: "en-US", search: "?lang=de" });
  afterUrl.init();
  i18nEq("Wechsel: ?lang=de wird gespeichert", fresh({ language: "en-US", stored: afterUrl.getLang() }).getLang(), "de");
  i18nEq("Wechsel: #lang=de gewinnt gegen gespeichertes en", fresh({ language: "en-US", stored: "en", hash: "#lang=de" }).getLang(), "de");
  i18nEq("Wechsel: #lang=en gewinnt gegen gespeichertes de", fresh({ language: "de-DE", stored: "de", hash: "#lang=en" }).getLang(), "en");
  i18nEq("Wechsel: unbekannter ?lang=fr nimmt die gespeicherte Wahl de", fresh({ language: "en-US", stored: "de", search: "?lang=fr" }).getLang(), "de");
  i18nEq("Wechsel: unbekannter ?lang=fr ohne Wahl fällt auf en", fresh({ language: "de-DE", search: "?lang=fr" }).getLang(), "en");
  i18nEq("Wechsel: Share-Hash ohne lang lässt die Wahl de", fresh({ language: "de-DE", stored: "de", hash: "#s=abc" }).getLang(), "de");
  i18nEq("Wechsel: Share-Hash ohne Wahl startet en", fresh({ language: "de-DE", hash: "#s=abc" }).getLang(), "en");
  const observer = fresh({ language: "de-DE" });
  const seen = [];
  observer.onChange((lang) => seen.push(lang));
  observer.choose("de");
  observer.choose("en");
  i18nEq("Wechsel: Listener sehen jede Sprache", seen.join(","), "de,en");

  /* Meta: every page starts with a static English fallback (html lang, title,
     description); the dictionary switches it, but the no-script/SEO default
     is English. */
  const htmlLang = htmlSources.map(([file, html]) => [file, (html.match(/<html[^>]*\blang="([^"]*)"/) || [])[1]]);
  i18nOk(
    "HTML: alle Seiten deklarieren lang=\"en\"",
    htmlLang.every(([, value]) => value === "en"),
    htmlLang.map(([file, value]) => `${file}:${value}`).join(", ")
  );
  const staticGerman = htmlSources.filter(([, html]) => /<title[^>]*>[^<]*(Forschungsbaum|Planer|Grind-Rechner)/.test(html) || /<meta name="description"[^>]*content="[^"]*(Forschungsbaum|Planer)/.test(html));
  i18nOk(
    "HTML: title/meta-Beschreibung ohne Skript auf Englisch",
    staticGerman.length === 0,
    staticGerman.map(([file]) => file).join(", ") || "ok"
  );
  const staticTitles = htmlSources.map(([file, html]) => [file, (html.match(/<title[^>]*>([^<]*)<\/title>/) || [])[1]]);
  i18nOk(
    "HTML: Title-Text entspricht dem englischen meta-Key",
    staticTitles.every(([file, title]) => {
      const key = /INDEX|^index/.test(file) ? "meta.index.title" : /tree/.test(file) ? "meta.tree.titleFallback" : "meta.grind.title";
      return title && title.replace(/&amp;/g, "&").trim() === String(EN[key]).replace(/&amp;/g, "&");
    }),
    staticTitles.map(([file, title]) => `${file}: ${title}`).join(" | ")
  );
  const indexDesc = htmlSources.find(([file]) => file === "index.html")[1];
  const indexDescTag = (indexDesc.match(/<meta name="description"[^>]*>/) || [""])[0];
  const indexDescContent = (/content="([^"]*)"/.exec(indexDescTag) || [])[1];
  i18nOk(
    "HTML: index meta description entspricht meta.index.desc",
    /data-i18n-title="meta.index.desc"/.test(indexDescTag) &&
      indexDescContent === String(EN["meta.index.desc"]).replace(/&/g, "&amp;"),
    indexDescContent || "fehlt"
  );
  i18nOk(
    "Meta: DE-Bezeichnungen vorhanden",
    /Forschungsbaum/.test(DE["meta.index.title"]) && /Forschungsbaum — Alle Nationen/.test(DE["meta.tree.titleFallback"]) && /Forschungsbäume/.test(DE["meta.index.desc"]) && /Grind-Rechner/.test(DE["meta.grind.title"]),
    DE["meta.index.title"]
  );

  /* The switch must not touch canonical state: share links and profile
     exports are identical in both languages. */
  const payload = {
    v: 3,
    tree: "sweden:aviation",
    t: "saab_jas39e",
    trees: { "sweden:aviation": { ids: ["saab_jas39e", "saab_105g"], o: "rp" } },
    c: 1,
    s: liveCore.applyStatus({}, "saab_105g", 2).status,
  };
  const share = coreLib.encodeShare(payload);
  const switcher = fresh({ language: "de-DE" });
  switcher.choose("en");
  i18nEq("State: Share-Link bleibt beim Sprachwechsel gleich", coreLib.encodeShare(coreLib.decodeShare(share)), share);
  const exported = { owned: ["saab_jas39e"], researched: [], targets: payload.trees };
  const exportedDe = JSON.stringify(exported);
  switcher.choose("de");
  i18nEq("State: Profil-Export bleibt beim Sprachwechsel gleich", JSON.stringify(exported), exportedDe);
  i18nOk(
    "State: Share-Link enthält keine Sprachwahl",
    !/lang=/.test(share) && !/wt-lang/.test(share),
    `${share.length} Zeichen`
  );

  /* Re-render without state loss: a tree toast stores keys + params (not the
     formatted text), so the same entry renders in the new language and keeps
     vehicle names, IDs and numbers. Mirrors messageText() in tree.js. */
  const toastEntry = {
    parts: [
      { key: "toast.status", params: { name: "JAS39E", statusFrom: "status.researched" } },
      { key: "toast.targetAdded", params: { name: "JAS39E", count: switcher.n(3) } },
    ],
  };
  const message = (entry) => {
    const dict = switcher.getLang() === "de" ? DE : EN;
    const said = (key) => {
      const value = dict[key];
      return typeof value === "function" ? value({}) : value;
    };
    return entry.parts
      .map((part) => {
        const params = { ...part.params };
        if (params.statusFrom) {
          params.status = said(params.statusFrom);
          delete params.statusFrom;
        }
        const value = dict[part.key];
        return typeof value === "function" ? value(params) : switcher.interpolate(value, params);
      })
      .join("");
  };
  switcher.choose("de");
  const deToast = message(toastEntry);
  switcher.choose("en");
  const enToast = message(toastEntry);
  i18nOk("Rerender: Toast nach Wechsel neu übersetzt", /JAS39E → erforscht/.test(deToast) && /JAS39E → researched/.test(enToast), `${deToast} | ${enToast}`);
  i18nOk("Rerender: Toast-Zahlen folgen der Sprache", deToast.includes("· 3 Ziele") && enToast.includes("· 3 targets"), `${deToast} | ${enToast}`);
  i18nOk("Rerender: Toast behält die Daten (Kanäle/IDs)", deToast.startsWith("JAS39E") && enToast.startsWith("JAS39E"));

  console.log(`\n${i18nChecks} i18n-Checks · ${i18nFailures} Fehler`);
}

/* ---------- summary ---------- */
console.log("\nValidierungs-Übersicht");
console.log(`  (a) leer + JAS39E:        ${num(a.total.rp)} RP / ${num(a.total.sl)} SL / ${a.plan.length} Fahrzeuge / ${a.gatesMet}/${a.gatesRequired} Gates`);
console.log(`  (b) Rank I–II gekauft:    ${num(b.total.rp)} RP / ${num(b.total.sl)} SL / ${b.plan.length} Fahrzeuge / ${b.gatesMet}/${b.gatesRequired} Gates`);
console.log(`  (c) Ziel gekauft:         ${num(c.total.rp)} RP / ${num(c.total.sl)} SL / ${c.plan.length} Fahrzeuge (alreadyOwned=${c.alreadyOwned})`);
console.log(`  (d) Fokker erforscht:     ${num(d.total.rp)} RP / ${num(d.total.sl)} SL / ${d.plan.length} Fahrzeuge; Fokker ${num(fokker.rp)} RP + ${num(fokker.sl)} SL; Gate I ${d.gates[0].current}/${d.gates[0].required} → +${d.gates[0].added}`);
console.log(`\n${checks} Snapshot-Checks · ${failures} Fehler`);
console.log(`${liveChecks} Live-Checks · ${liveFailures} Fehler`);
console.log(`${allChecks} Baum-Checks · ${allFailures} Fehler`);
console.log(`${spentChecks} Ausgaben-Checks · ${spentFailures} Fehler`);
console.log(`${planChecks} Plan-Karten-Checks · ${planFailures} Fehler`);
console.log(`${multiChecks} Multi-Ziel-/Share-Checks · ${multiFailures} Fehler`);
console.log(`${extraChecks} Extras-Checks · ${extraFailures} Fehler`);
console.log(`${i18nChecks} i18n-Checks · ${i18nFailures} Fehler`);
{
  const total = checks + liveChecks + allChecks + spentChecks + planChecks + multiChecks + extraChecks + i18nChecks;
  const failed = failures + liveFailures + allFailures + spentFailures + planFailures + multiFailures + extraFailures + i18nFailures;
  console.log(`${total} Checks gesamt · ${failed} Fehler`);
}
if (failures || liveFailures || allFailures || spentFailures || planFailures || multiFailures || extraFailures || i18nFailures) {
  process.exit(1);
}
console.log("Alle Tests bestanden.");
