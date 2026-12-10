/* grind.js — Sweden aviation grind calculator: rank gates + minimum RP/SL.
 * All copy and numbers come from WT_I18N (t(), n(), roman()); a language
 * switch re-renders the whole page from the unchanged form state.
 */
(() => {
  "use strict";

  const DATA = window.WT_GRIND;
  const SEGMENTS = DATA.segments;
  const I18N = window.WT_I18N;
  const t = (key, params) => I18N.t(key, params);
  const fmt = (value) => I18N.n(value);
  const ROMAN = [
    "",
    "I",
    "II",
    "III",
    "IV",
    "V",
    "VI",
    "VII",
    "VIII",
    "IX",
    "X",
    "XI",
    "XII",
    "XIII",
    "XIV",
    "XV",
    "XVI",
    "XVII",
    "XVIII",
    "XIX",
    "XX",
  ];
  const NODE = new Map();

  SEGMENTS.forEach((seg, si) => {
    seg.main.forEach((n, i) => {
      n._seg = si;
      n._main = i;
      n._optional = false;
      NODE.set(n.id, n);
    });
    seg.optional.forEach((n, i) => {
      n._seg = si;
      n._optional = true;
      n._optIndex = i;
      NODE.set(n.id, n);
    });
  });

  const MAX_RANK = Math.max(
    1,
    ...[...NODE.values()].map((n) => (Number.isFinite(Number(n.rank)) ? Number(n.rank) : 0))
  );
  const REQ = (DATA.rankRequirements || []).slice(
    0,
    Math.min((DATA.rankRequirements || []).length, Math.max(0, MAX_RANK - 1))
  );
  const GATE_RANKS = REQ.length;

  const $ = (sel) => document.querySelector(sel);
  const roman = (r) => ROMAN[r] || String(r);
  const brNum = (n) => parseFloat(n.br) || 0;
  const collator = () => new Intl.Collator(I18N.indexLocale());

  function findTarget(id) {
    for (let si = 0; si < SEGMENTS.length; si++) {
      const seg = SEGMENTS[si];
      const mi = seg.main.findIndex((n) => n.id === id);
      if (mi >= 0) return { segIndex: si, kind: "main", index: mi, node: seg.main[mi] };
      const oi = seg.optional.findIndex((n) => n.id === id);
      if (oi >= 0) return { segIndex: si, kind: "optional", index: oi, node: seg.optional[oi] };
    }
    return null;
  }

  function targetPathIds(target) {
    const seg = SEGMENTS[target.segIndex];
    const ids = new Set();
    if (target.kind === "main") {
      for (let i = 0; i <= target.index; i++) ids.add(seg.main[i].id);
    } else {
      const node = seg.optional[target.index];
      for (let i = 0; i <= node.parent; i++) ids.add(seg.main[i].id);
      ids.add(node.id);
    }
    return ids;
  }

  function better(a, b, objective) {
    if (objective === "sl") return a.sl < b.sl || (a.sl === b.sl && a.rp < b.rp);
    return a.rp < b.rp || (a.rp === b.rp && a.sl < b.sl);
  }

  function segmentOptions(segIndex, target, objective) {
    const seg = SEGMENTS[segIndex];
    const isTargetSeg = target && target.segIndex === segIndex;
    let prefixLengths;
    if (isTargetSeg) {
      prefixLengths = [
        target.kind === "main" ? target.index + 1 : seg.optional[target.index].parent + 1,
      ];
    } else {
      prefixLengths = Array.from({ length: seg.main.length + 1 }, (_, i) => i);
    }

    const options = [];
    for (const plen of prefixLengths) {
      const available = seg.optional.filter((o) => o.parent < plen);
      for (let mask = 0; mask < 1 << available.length; mask++) {
        if (isTargetSeg && target.kind === "optional") {
          const idx = available.findIndex((o) => o.id === target.node.id);
          if (idx < 0 || !(mask & (1 << idx))) continue;
        }
        const ids = [];
        const counts = Array(MAX_RANK).fill(0);
        let rp = 0, sl = 0, train = 0;
        const add = (n) => {
          ids.push(n.id);
          counts[n.rank - 1] += 1;
          rp += n.rp;
          sl += n.sl;
          train += n.train;
        };
        for (let i = 0; i < plen; i++) add(seg.main[i]);
        for (let j = 0; j < available.length; j++) if (mask & (1 << j)) add(available[j]);
        options.push({ ids, counts, rp, sl, train });
      }
    }

    const byCounts = new Map();
    for (const opt of options) {
      const key = opt.counts.join(",");
      const prev = byCounts.get(key);
      if (!prev || better(opt, prev, objective)) byCounts.set(key, opt);
    }
    return [...byCounts.values()];
  }

  function solve(targetId, includeRank1, objective) {
    const target = findTarget(targetId);
    if (!target) return null;

    const req = REQ.slice();
    if (!includeRank1 && req.length) req[0] = 0;
    for (let i = target.node.rank - 1; i < GATE_RANKS; i++) req[i] = 0;

    const optionsBySegment = SEGMENTS.map((_, si) =>
      segmentOptions(si, target, objective)
    );

    let dp = new Map([[Array(GATE_RANKS).fill(0).join(","), { rp: 0, sl: 0, train: 0 }]]);
    const parents = [];

    for (let si = 0; si < SEGMENTS.length; si++) {
      const next = new Map();
      const parent = new Map();
      for (const [stateKey, val] of dp) {
        const state = stateKey.split(",").map(Number);
        for (const opt of optionsBySegment[si]) {
          const ns = state.slice();
          for (let i = 0; i < GATE_RANKS; i++) ns[i] = Math.min(req[i], ns[i] + opt.counts[i]);
          const key = ns.join(",");
          const cand = { rp: val.rp + opt.rp, sl: val.sl + opt.sl, train: val.train + opt.train };
          const prev = next.get(key);
          if (!prev || better(cand, prev, objective)) {
            next.set(key, cand);
            parent.set(key, { prev: stateKey, opt });
          }
        }
      }
      dp = next;
      parents.push(parent);
    }

    const goal = req.join(",");
    if (!dp.has(goal)) return null;

    let key = goal;
    const chosen = [];
    for (let si = SEGMENTS.length - 1; si >= 0; si--) {
      const p = parents[si].get(key);
      if (!p) return null;
      chosen.push({ segIndex: si, opt: p.opt });
      key = p.prev;
    }
    chosen.reverse();

    const byRank = {};
    for (let r = 1; r <= MAX_RANK; r++) byRank[r] = { count: 0, rp: 0, sl: 0, train: 0, names: [] };
    const selected = new Set();
    let total = { rp: 0, sl: 0, train: 0 };
    for (const { opt } of chosen) {
      total.rp += opt.rp;
      total.sl += opt.sl;
      total.train += opt.train;
      for (const id of opt.ids) {
        if (selected.has(id)) continue;
        selected.add(id);
        const n = NODE.get(id);
        byRank[n.rank].count += 1;
        byRank[n.rank].rp += n.rp;
        byRank[n.rank].sl += n.sl;
        byRank[n.rank].train += n.train;
        byRank[n.rank].names.push(n.name);
      }
    }

    const gateRanks = [];
    for (let r = 1; r < target.node.rank && r <= GATE_RANKS; r++) if (req[r - 1] > 0) gateRanks.push(r);

    return {
      target,
      req,
      chosen,
      selected,
      total,
      byRank,
      targetPath: targetPathIds(target),
      gateRanks,
    };
  }

  function targetOptionText(n) {
    return t("grind.option", { name: n.name, rank: roman(n.rank), br: n.br });
  }

  function buildTargetSelect() {
    const nodes = [...NODE.values()].sort(
      (a, b) => a.rank - b.rank || brNum(a) - brNum(b) || collator().compare(a.name, b.name)
    );
    const sel = $("#target");
    const previous = sel.value;
    sel.innerHTML = "";
    for (const n of nodes) {
      const opt = document.createElement("option");
      opt.value = n.id;
      opt.textContent = targetOptionText(n);
      sel.appendChild(opt);
    }
    const fallback = NODE.has(DATA.targetDefault) ? DATA.targetDefault : nodes[nodes.length - 1].id;
    sel.value = NODE.has(previous) ? previous : fallback;
  }

  function render() {
    const targetId = $("#target").value;
    const includeRank1 = $("#start").value === "rank1";
    const objective = $("#objective").value;
    const crew = $("#crew").checked;
    const res = solve(targetId, includeRank1, objective);
    if (!res) {
      $("#sumRp").textContent = t("misc.dash");
      $("#sumSl").textContent = t("misc.dash");
      $("#sumCount").textContent = t("misc.dash");
      $("#sumGates").textContent = t("misc.dash");
      $("#plan").innerHTML = `<p class="muted">${t("grind.noPlan")}</p>`;
      $("#targetInfo").textContent = "";
      return;
    }

    const totalSl = res.total.sl + (crew ? res.total.train : 0);
    const gateMet = res.gateRanks.filter((r) => res.byRank[r].count >= res.req[r - 1]).length;
    const target = res.target.node;

    $("#sumRp").textContent = fmt(res.total.rp);
    $("#sumRpNote").textContent = objective === "rp" ? t("grind.note.minRp") : t("grind.note.sl");
    $("#sumSl").textContent = fmt(totalSl);
    $("#sumSlNote").textContent = crew
      ? t("grind.note.crew", { crew: fmt(res.total.train) })
      : t("grind.note.noCrew");
    $("#sumCount").textContent = fmt(res.selected.size);
    $("#sumCountNote").textContent = t("grind.note.count", {
      path: fmt(res.targetPath.size),
      gates: fmt(res.selected.size - res.targetPath.size),
    });
    $("#sumGates").textContent = `${fmt(gateMet)}/${fmt(res.gateRanks.length)}`;
    $("#sumGatesNote").textContent =
      gateMet === res.gateRanks.length ? t("grind.note.allMet") : t("grind.note.notMet");
    $("#targetInfo").textContent = t("grind.targetInfo", {
      name: target.name,
      rank: roman(target.rank),
      br: target.br,
    });

    renderRankTable(res, targetId);
    renderPlan(res, targetId);
    renderNotes(res, target, totalSl);
  }

  function renderRankTable(res, targetId) {
    const rows = [];
    for (let r = 1; r <= MAX_RANK; r++) {
      const data = res.byRank[r];
      const req = res.req[r - 1] || 0;
      const isTargetRank = res.target.node.rank === r;
      if (data.count === 0 && req === 0 && !isTargetRank) continue;
      const status = req > 0 ? (data.count >= req ? "rank-ok" : "rank-missing") : "";
      const names = data.names.length
        ? `${isTargetRank ? `<span class="tag2 target">${t("grind.tagTarget")}</span> ` : ""}${data.names.map(escapeHTML).join(", ")}`
        : t("misc.dash");
      rows.push(`<tr>
        <td class="rank-name ${status}">${roman(r)}</td>
        <td class="num">${req > 0 ? fmt(req) : t("misc.dash")}</td>
        <td class="num ${status}">${fmt(data.count)}</td>
        <td class="num">${fmt(data.rp)}</td>
        <td class="num">${fmt(data.sl)}</td>
        <td class="rank-names">${names}</td>
      </tr>`);
    }
    $("#rankRows").innerHTML = rows.join("");
    $("#rankFoot").innerHTML = `<tr>
      <td>${t("grind.total")}</td><td class="num">${t("misc.dash")}</td><td class="num">${fmt(res.selected.size)}</td>
      <td class="num">${fmt(res.total.rp)}</td><td class="num">${fmt(res.total.sl)}</td>
      <td class="rank-names">${fmt(res.total.rp)} RP / ${fmt(res.total.sl)} SL</td>
    </tr>`;
  }

  function renderPlan(res, targetId) {
    const parts = [];
    for (const { segIndex, opt } of res.chosen) {
      if (!opt.ids.length) continue;
      const seg = SEGMENTS[segIndex];
      const selectedHere = new Set(opt.ids);
      const mainSelected = seg.main.filter((n) => selectedHere.has(n.id));
      const ordered = [];
      for (let i = 0; i < mainSelected.length; i++) {
        ordered.push(mainSelected[i]);
        for (const o of seg.optional) {
          if (o.parent === i && selectedHere.has(o.id)) ordered.push(o);
        }
      }
      const first = mainSelected[0] || ordered[0];
      const last = mainSelected[mainSelected.length - 1] || ordered[ordered.length - 1];
      const rows = ordered.map((n) => {
        const id = n.id;
        const tags = [];
        if (id === targetId) tags.push(`<span class="tag2 target">${t("grind.tagTarget")}</span>`);
        if (res.targetPath.has(id) && id !== targetId) tags.push(`<span class="tag2 path">${t("grind.tagPath")}</span>`);
        if (!res.targetPath.has(id)) tags.push(`<span class="tag2 gate">${t("grind.tagGate")}</span>`);
        if (n._optional) tags.push(`<span class="tag2 opt">${t("grind.tagOptional")}</span>`);
        return `<div class="veh">
          <div class="veh-name"><b>${escapeHTML(n.name)}</b><span class="veh-sub">${t("node.rank", { rank: roman(n.rank) })} · BR ${n.br}</span></div>
          <div class="cost">${fmt(n.rp)}<small>RP</small></div>
          <div class="cost">${fmt(n.sl)}<small>SL</small></div>
          <div class="tags">${tags.join("")}</div>
        </div>`;
      }).join("");
      parts.push(`<div class="plan-line">
        <div class="plan-line-head"><span><b>${t("grind.line", { n: fmt(seg.line + 1) })}</b> · ${escapeHTML(first.name)} → ${escapeHTML(last.name)}</span><span>${t("grind.lineSum", {
          count: fmt(ordered.length),
          rp: fmt(opt.rp),
          sl: fmt(opt.sl),
        })}</span></div>
        <div class="plan-line-body">${rows}</div>
      </div>`);
    }
    $("#plan").innerHTML = parts.join("") || `<p class="muted">${t("grind.plan.none")}</p>`;
  }

  function renderNotes(res, target, totalSl) {
    const gateText = res.req
      .map((n, i) => (n > 0 ? `${roman(i + 1)}→${roman(i + 2)}: ${fmt(n)}` : null))
      .filter(Boolean)
      .join(" · ");
    $("#gateList").textContent = gateText || t("grind.gates.none");
    $("#compare").innerHTML =
      t("grind.compare.full", {
        rp: fmt(DATA.fullTree.rp),
        sl: fmt(DATA.fullTree.sl),
        count: fmt(DATA.fullTree.count),
      }) +
      t("grind.compare.path", {
        rp: fmt(sumPath(res, "rp")),
        sl: fmt(sumPath(res, "sl")),
        count: fmt(res.targetPath.size),
      }) +
      t("grind.compare.plan", {
        rp: fmt(res.total.rp),
        sl: fmt(totalSl),
        count: fmt(res.selected.size),
      });
    $("#source").textContent = t("grind.source.text", { date: DATA.dataDate });
  }

  function sumPath(res, key) {
    let sum = 0;
    for (const id of res.targetPath) sum += NODE.get(id)[key];
    return sum;
  }

  function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function applyPreset(name) {
    if (name === "jas-rank1") {
      $("#target").value = "saab_jas39e";
      $("#start").value = "rank1";
      $("#objective").value = "rp";
    } else if (name === "jas-rank2") {
      $("#target").value = "saab_jas39e";
      $("#start").value = "rank2";
      $("#objective").value = "rp";
    } else if (name === "jas-sl") {
      $("#target").value = "saab_jas39e";
      $("#start").value = "rank2";
      $("#objective").value = "sl";
    } else if (name === "reset") {
      $("#target").value = DATA.targetDefault;
      $("#start").value = "rank1";
      $("#objective").value = "rp";
      $("#crew").checked = false;
    }
    render();
  }

  function bind() {
    for (const id of ["#target", "#start", "#objective", "#crew"]) {
      $(id).addEventListener("change", render);
    }
    document.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => applyPreset(btn.dataset.preset));
    });
  }

  function boot() {
    buildTargetSelect();
    bind();
    render();
    I18N.onChange(() => {
      buildTargetSelect();
      render();
    });
  }

  boot();
})();
