#!/usr/bin/env node
"use strict";

/* Reproducible Node benchmark for the Performance & Share round.
 * Run from anywhere: node tools/bench_perf.js
 * Uses only built-ins; no browser, no network.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const context = { window: {} };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(ROOT, "grind-data.js"), "utf8"), context);
const TREES = context.window.WT_TREES;
const Core = require(path.join(ROOT, "tree-core.js"));

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}
function time(fn, runs = 3) {
  const samples = [];
  let result;
  for (let i = 0; i < runs; i++) {
    const t0 = process.hrtime.bigint();
    result = fn();
    const t1 = process.hrtime.bigint();
    samples.push(Number(t1 - t0) / 1e6);
  }
  return { ms: median(samples), samples, result };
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

// Warm V8/JIT on a small tree.
{
  const warm = Core.create(TREES.sweden.aviation);
  for (let i = 0; i < 3; i++) {
    warm.solveMany({}, [TREES.sweden.aviation.targetDefault], "rp", { startRank: 1 });
  }
}

const usaData = TREES.usa.aviation;
const ussrData = TREES.ussr.army;

console.log("== First solve (fresh core, empty status) — cold ==");
for (const n of [1, 4, 8, 16]) {
  const ids = treeTargets(usaData, n);
  const times = [];
  for (let run = 0; run < 3; run++) {
    const core = Core.create(usaData);
    const t0 = process.hrtime.bigint();
    const result = core.solveMany({}, ids, "rp", { startRank: 1 });
    const t1 = process.hrtime.bigint();
    if (result.error) throw new Error(`solve error ${result.error}`);
    times.push(Number(t1 - t0) / 1e6);
  }
  console.log(
    `USA Aviation ${n} targets cold: ${median(times).toFixed(1)} ms (${times
      .map((x) => x.toFixed(1))
      .join("/")})`
  );
}
{
  const ids = treeTargets(ussrData, 16);
  const times = [];
  for (let run = 0; run < 3; run++) {
    const core = Core.create(ussrData);
    const t0 = process.hrtime.bigint();
    const result = core.solveMany({}, ids, "rp", { startRank: 1 });
    const t1 = process.hrtime.bigint();
    if (result.error) throw new Error(`solve error ${result.error}`);
    times.push(Number(t1 - t0) / 1e6);
  }
  console.log(
    `USSR Army 16 targets cold: ${median(times).toFixed(1)} ms (${times
      .map((x) => x.toFixed(1))
      .join("/")})`
  );
}

console.log("\n== Interaction: add targets 1→16 one by one (same core) ==");
for (const [label, data] of [
  ["USA Aviation", usaData],
  ["USSR Army", ussrData],
]) {
  const ids = treeTargets(data, 16);
  const core = Core.create(data);
  const t0 = process.hrtime.bigint();
  for (let n = 1; n <= 16; n++) core.solveMany({}, ids.slice(0, n), "rp", { startRank: 1 });
  const t1 = process.hrtime.bigint();
  console.log(`${label} add 16 targets incrementally: ${(Number(t1 - t0) / 1e6).toFixed(1)} ms`);
}

console.log("\n== Repeated render (same status/targets) — warm ==");
for (const [label, data] of [
  ["USA Aviation", usaData],
  ["USSR Army", ussrData],
]) {
  const ids = treeTargets(data, 16);
  const core = Core.create(data);
  const first = time(() => core.solveMany({}, ids, "rp", { startRank: 1 }), 1);
  const second = time(() => core.solveMany({}, ids, "rp", { startRank: 1 }), 5);
  console.log(`${label} 16 targets first ${first.ms.toFixed(1)} ms · repeat ${second.ms.toFixed(2)} ms`);
}

console.log("\n== Owned extras: main solve + baseline solve ==");
for (const [label, data, n] of [
  ["USA Aviation 1 target", usaData, 1],
  ["USA Aviation 16 targets", usaData, 16],
  ["USSR Army 16 targets", ussrData, 16],
]) {
  const ids = treeTargets(data, n);
  const core = Core.create(data);
  const status = ownedExtrasStatus(data, 1);
  const baseStatus = stripExtras(core, status);
  const t0 = process.hrtime.bigint();
  const main = core.solveMany(status, ids, "rp", { startRank: 1 });
  const t1 = process.hrtime.bigint();
  const base = core.solveMany(baseStatus, ids, "rp", { startRank: 1 });
  const t2 = process.hrtime.bigint();
  const mainMs = Number(t1 - t0) / 1e6;
  const baseMs = Number(t2 - t1) / 1e6;
  console.log(
    `${label}: main ${mainMs.toFixed(1)} ms + baseline ${baseMs.toFixed(1)} ms = ${(mainMs + baseMs).toFixed(1)} ms (saved ${Math.max(0, base.total.rp - main.total.rp)} RP)`
  );
}

console.log("\n== Auxiliary measurements ==");
{
  const built = time(() => Core.buildSearchIndex(TREES), 3);
  console.log(`buildSearchIndex: ${built.ms.toFixed(1)} ms (${built.result.length} entries)`);
  for (const query of ["f", "fl", "Fletcher", "f-16a"]) {
    const searched = time(() => Core.searchVehicles(built.result, query, { limit: 24 }), 5);
    console.log(`searchVehicles('${query}'): ${searched.ms.toFixed(2)} ms (${searched.result.total} matches)`);
  }
}
{
  const all = time(() => Core.computeSpent(TREES, [], []), 5);
  console.log(`computeSpent all 44 trees: ${all.ms.toFixed(2)} ms`);
  const one = time(() => Core.computeSpent([usaData], [], []), 5);
  console.log(`computeSpent 1 tree: ${one.ms.toFixed(3)} ms`);
}
