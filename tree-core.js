/* tree-core.js — pure data/state/solver logic for the research trees.
 * Works for every nation/type (WT_TREES) and keeps the Swedish aviation
 * compatibility payload working. Browser (window.WTTreeCore) and Node
 * (module.exports); no DOM, no external dependencies.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.WTTreeCore = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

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
  const MAX_RANK = 9;
  const GATE_RANKS = 8;
  const LEVEL = { open: 0, researched: 1, bought: 2 };
  /* Premium/event/squadron vehicles share their rank row with the
     researchable nodes in the tree UI. */
  const EXTRA_RANK_OFFSET = 100;
  const KIND = {
    researchable: "researchable",
    premium: "premium",
    event: "event",
    squadron: "squadron",
  };
  const EXTRA_KINDS = [KIND.premium, KIND.event, KIND.squadron];
  const KIND_LABELS = {
    researchable: "Researchable",
    premium: "Premium",
    event: "Event",
    squadron: "Staffel",
  };
  const PRICE_TYPE_LABELS = { ge: "GE", sl: "SL", unknown: "Preis unbekannt" };
  const TAG_LABELS = {
    marketplace: "Marktplatz",
    promo: "Aktion",
  };

  /* Estimate how many games the remaining costs take. Both resources are
   * earned in the same game, so the limiting resource sets the total.
   * Empty, zero and negative averages are treated as "not set"; negative
   * remaining costs count as zero. Returns null games when no average is
   * usable, so the UI can show a hint instead of NaN/Infinity. */
  function estimateGames(remainingRp, remainingSl, avgRp, avgSl) {
    const number = (value) => {
      if (typeof value === "string" && value.trim() === "") return NaN;
      const n = Number(value);
      return Number.isFinite(n) ? n : NaN;
    };
    const rest = (value) => {
      const n = number(value);
      return Number.isFinite(n) && n > 0 ? n : 0;
    };
    const average = (value) => {
      const n = number(value);
      return Number.isFinite(n) && n > 0 ? n : null;
    };
    const gamesFor = (cost, avg) => {
      if (avg === null) return null;
      const games = Math.ceil(cost / avg);
      return Number.isFinite(games) ? games : null;
    };

    const rpGames = gamesFor(rest(remainingRp), average(avgRp));
    const slGames = gamesFor(rest(remainingSl), average(avgSl));
    let games = null;
    let limiting = null;

    if (rpGames !== null && slGames !== null) {
      games = Math.max(rpGames, slGames);
      limiting = rpGames === slGames ? "both" : rpGames > slGames ? "rp" : "sl";
    } else if (rpGames !== null) {
      games = rpGames;
      limiting = "rp";
    } else if (slGames !== null) {
      games = slGames;
      limiting = "sl";
    }

    return {
      rpGames,
      slGames,
      games,
      limiting,
      hasAverages: rpGames !== null || slGames !== null,
    };
  }

  /* Collect the vehicle ids from an array, Set, Map or plain object map.
   * Unknown/empty input yields an empty Set. */
  function idSet(input) {
    const out = new Set();
    if (!input) return out;
    if (typeof input === "string") {
      out.add(input);
      return out;
    }
    if (typeof input[Symbol.iterator] === "function") {
      for (const value of input) {
        if (typeof value === "string") out.add(value);
        else if (Array.isArray(value) && typeof value[0] === "string") out.add(value[0]);
      }
      return out;
    }
    if (typeof input === "object") {
      for (const [id, value] of Object.entries(input)) {
        if (value) out.add(id);
      }
    }
    return out;
  }

  /* Normalize WT_TREES (nation -> type -> tree) or an array of tree objects
   * into entries with their nation/type keys. */
  function treeEntries(trees) {
    const out = [];
    const push = (data, nationFallback, typeFallback) => {
      if (!data || !Array.isArray(data.segments)) return;
      out.push({
        data,
        nationKey:
          typeof data.nationKey === "string" && data.nationKey ? data.nationKey : nationFallback,
        typeKey:
          typeof data.typeKey === "string" && data.typeKey ? data.typeKey : typeFallback,
      });
    };
    if (Array.isArray(trees)) {
      for (const data of trees) {
        push(data, data && data.nationKey, data && data.typeKey);
      }
      return out;
    }
    if (!trees || typeof trees !== "object") return out;
    for (const [nationKey, group] of Object.entries(trees)) {
      if (!group || typeof group !== "object") continue;
      if (Array.isArray(group.segments)) {
        push(group, nationKey, group.typeKey);
        continue;
      }
      for (const [typeKey, data] of Object.entries(group)) {
        push(data, nationKey, typeKey);
      }
    }
    return out;
  }

  function cost(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }

  /* Label helpers shared by the UI and the tests. */
  function kindLabel(kind) {
    return KIND_LABELS[kind] || KIND_LABELS.researchable;
  }

  function priceText(node, options) {
    if (!node || typeof node !== "object") return "";
    const opts = options || {};
    const format = typeof opts.n === "function" ? opts.n : (value) => cost(value).toLocaleString("de-DE");
    const t = typeof opts.t === "function" ? opts.t : null;
    const unit = (key, value) => (t ? t(key, { n: format(value) }) : `${format(value)} ${PRICE_TYPE_LABELS[key]}`);
    if (node.priceType === "ge") return unit("price.ge", node.price);
    if (node.priceType === "sl") return unit("price.sl", node.price);
    return t ? t("price.unknown") : PRICE_TYPE_LABELS.unknown;
  }

  /* Normalize the premium/event/squadron list of one tree.
   *
   * Accepts raw ``extras`` entries and only keeps usable ones: known kind,
   * string id, rank 1..MAX_RANK.  The returned nodes never have prerequisites
   * and are always kind premium/event/squadron. */
  function normalizeExtras(data) {
    const out = [];
    if (!data || !Array.isArray(data.extras)) return out;
    for (const raw of data.extras) {
      if (!raw || typeof raw !== "object") continue;
      if (typeof raw.id !== "string" || !raw.id) continue;
      const kind = EXTRA_KINDS.includes(raw.kind) ? raw.kind : KIND.premium;
      const rank = Number(raw.rank);
      if (!Number.isFinite(rank) || rank < 1) continue;
      const rankPos = Number(raw.rankPos);
      out.push({
        ...raw,
        kind,
        rank: Math.min(MAX_RANK, Math.trunc(rank)),
        rankPos: Number.isFinite(rankPos) ? Math.trunc(rankPos) : 0,
        price: cost(raw.price),
      });
    }
    return out;
  }

  /* Researchable ids of a tree (segments only). Extras are not researchable. */
  function researchableIds(data) {
    const ids = [];
    if (!data || !Array.isArray(data.segments)) return ids;
    for (const segment of data.segments) {
      for (const node of [
        ...(Array.isArray(segment.main) ? segment.main : []),
        ...(Array.isArray(segment.optional) ? segment.optional : []),
      ]) {
        if (node && typeof node.id === "string") ids.push(node.id);
      }
    }
    return ids;
  }

  function extraCounts(data) {
    const counts = { premium: 0, event: 0, squadron: 0 };
    for (const node of normalizeExtras(data)) counts[node.kind] += 1;
    return counts;
  }

  /* Derive the resources already spent from the current progress state.
   *
   * spentRP = sum of rp for every researchable vehicle that is owned or
   *           researched. Premium/event/squadron vehicles have no RP cost.
   * spentSL = sum of sl for owned researchable vehicles only (researched but
   *           not bought costs 0 SL). Only researchable tree nodes count;
   *           crew training and modifications are not part of the tree data.
   *           A vehicle that is listed in both sets counts once as owned.
   *           Unknown ids are ignored. All prices are list prices.
   *
   * Extras (premium/event/squadron) keep the totals untouched because they
   * have neither RP nor SL in the RP tree. They are reported separately:
   * ``ge`` (Gold Eagle purchases counted from ``price``), ``unknownPrice``
   * (owned extras whose purchase price the datamine does not state) and
   * ``premium``/``event``/``squadron`` owned counters. An extra set to level 1
   * ("researched" in the cycle) still counts as owned: these vehicles have no
   * research of their own.
   *
   * trees: window.WT_TREES (nation -> type -> tree) or an array of trees.
   * owned/researched: array, Set, Map or object map of vehicle ids.
   * Returns { perTree: { "nation:type": {...} }, total: {...} }.
   */
  function computeSpent(trees, owned, researched) {
    const ownedIds = idSet(owned);
    const researchedIds = idSet(researched);
    const perTree = {};
    const total = {
      rp: 0,
      sl: 0,
      owned: 0,
      researched: 0,
      trees: 0,
      extras: { owned: 0, premium: 0, event: 0, squadron: 0, ge: 0, unknownPrice: 0 },
    };

    for (const { data, nationKey, typeKey } of treeEntries(trees)) {
      const key =
        typeof data.key === "string" && data.key
          ? data.key
          : `${nationKey || data.nationKey || "?"}:${typeKey || data.typeKey || "?"}`;
      const entry = {
        key,
        nationKey: nationKey || data.nationKey || "",
        typeKey: typeKey || data.typeKey || "",
        nation: data.nation || nationKey || "",
        type: data.tree || typeKey || "",
        owned: 0,
        researched: 0,
        rp: 0,
        sl: 0,
        extras: { owned: 0, premium: 0, event: 0, squadron: 0, ge: 0, unknownPrice: 0 },
      };
      for (const segment of data.segments) {
        const nodes = [
          ...(Array.isArray(segment.main) ? segment.main : []),
          ...(Array.isArray(segment.optional) ? segment.optional : []),
        ];
        for (const node of nodes) {
          if (!node || typeof node.id !== "string") continue;
          if (ownedIds.has(node.id)) {
            entry.owned += 1;
            entry.rp += cost(node.rp);
            entry.sl += cost(node.sl);
          } else if (researchedIds.has(node.id)) {
            entry.researched += 1;
            entry.rp += cost(node.rp);
          }
        }
      }
      for (const node of normalizeExtras(data)) {
        if (!ownedIds.has(node.id) && !researchedIds.has(node.id)) continue;
        entry.extras.owned += 1;
        entry.extras[node.kind] += 1;
        if (node.priceType === "ge") entry.extras.ge += cost(node.price);
        else if (node.priceType === "sl") entry.sl += cost(node.price);
        else entry.extras.unknownPrice += 1;
      }
      perTree[key] = entry;
      total.rp += entry.rp;
      total.sl += entry.sl;
      total.owned += entry.owned;
      total.researched += entry.researched;
      total.trees += 1;
      for (const field of ["owned", "premium", "event", "squadron", "ge", "unknownPrice"]) {
        total.extras[field] += entry.extras[field];
      }
    }

    return { perTree, total };
  }

  /* Derive the per-card plan roles and remaining costs from a solve() or
   * solveMany() result.
   *
   * result:   the object returned by core.solve()/core.solveMany();
   *           result.plan is the remaining plan in plan order.
   * targetId: one target id, or an array of target ids. Empty/null means
   *           "no target". When omitted, result.targets/result.target is used.
   * states:   status map id -> 0/1/2 (open/researched/bought). When omitted,
   *           result.status is used, then the plan entry's was value.
   * nodeLookup: optional Map (or plain object) id -> node. When given, owned
   *           and researched vehicles that are not part of the remaining plan
   *           are reported in offPlan with their rank and gate relevance.
   *           Without it, offPlan stays empty (the UI always passes core.byId).
   *
   * Roles: "target" (one of the selected targets), "path" (vehicle on one of
   * the target predecessor chains) and "gate" (vehicle only in the plan
   * because of the rank gates). Bought predecessors that are no longer in the
   * remaining plan are returned as a subdued "path" entry with done=true and
   * step=null. A bought target is not emitted as a done path; the tree card
   * still gets its gold target styling.
   *
   * offPlan entries describe already owned/researched vehicles outside the
   * remaining plan, so a correct no-op stays visibly distinct from a stale
   * plan. gateUseful is true for an owned vehicle that is provably needed for
   * a rank gate: removing one bought vehicle at that rank would break the
   * gate. Redundant bought vehicles stay "not in plan".
   *
   * Remaining costs per vehicle: open = rp + sl; researched = 0 RP + sl
   * (purchase still open); bought = 0 RP / 0 SL (owned).
   *
   * Returns { active, targetId, targetIds, targetOwned, reason, total,
   * counts, nodes, offPlan }. nodes is a plain object keyed by vehicle id;
   * each entry has { role, step, restRp, restSl, state, owned, done }. step
   * is the plan-order index; the tree cards render only role and remaining
   * costs. offPlan is keyed by vehicle id and has { id, state, owned,
   * researched, rank, gateRank, gateUseful, reason }.
   */
  function planCardInfo(result, targetId, states, nodeLookup) {
    const clampLevel = (value) => {
      const n = Number(value);
      return n >= 2 ? 2 : n >= 1 ? 1 : 0;
    };
    const info = {
      active: false,
      targetId: null,
      targetIds: [],
      targetOwned: false,
      reason: null,
      total: { rp: 0, sl: 0, train: 0, ge: 0 },
      counts: { target: 0, path: 0, gate: 0, ready: 0, donePath: 0, offPlan: 0 },
      nodes: {},
      offPlan: {},
    };

    if (!result || typeof result !== "object") {
      info.reason = "no-plan";
      return info;
    }

    const collectIds = (value) => {
      const out = [];
      const add = (id) => {
        if (typeof id === "string" && id && !out.includes(id)) out.push(id);
      };
      if (typeof value === "string") add(value);
      else if (Array.isArray(value)) {
        for (const id of value) add(id);
      } else if (value && typeof value === "object" && typeof value[Symbol.iterator] === "function") {
        for (const id of value) add(id);
      }
      return out;
    };
    let resolvedTargets = collectIds(targetId);
    if (!resolvedTargets.length && targetId === undefined) {
      if (Array.isArray(result.targets)) {
        resolvedTargets = collectIds(result.targets.map((target) => target && target.id));
      } else if (result.target && typeof result.target.id === "string") {
        resolvedTargets = [result.target.id];
      }
    }
    if (!resolvedTargets.length) {
      info.reason = "no-target";
      return info;
    }
    info.targetIds = resolvedTargets;
    info.targetId = resolvedTargets[0];

    const status = states && typeof states === "object" ? states : result.status || null;
    const levelOf = (id, fallback) => {
      if (status) {
        if (typeof status.get === "function") return clampLevel(status.get(id));
        return clampLevel(status[id]);
      }
      return clampLevel(fallback);
    };
    const targetSet = new Set(resolvedTargets);
    const lookupNode = (id) => {
      if (!nodeLookup) return null;
      if (typeof nodeLookup.get === "function") return nodeLookup.get(id) || null;
      if (typeof nodeLookup === "object") return nodeLookup[id] || null;
      return null;
    };
    const resultTargets = Array.isArray(result.targets) ? result.targets.filter(Boolean) : [];
    if (result.error === "unknown-target" || (!result.target && !resultTargets.length)) {
      info.reason = "no-target";
      return info;
    }
    if (result.error) {
      info.reason = "no-plan";
      return info;
    }


    const levels = resolvedTargets.map((id) => levelOf(id, 0));
    if (result.alreadyOwned || levels.every((level) => level === 2)) {
      info.targetOwned = true;
      /* The targets are done, but owned vehicles outside them may still be
       * worth reporting (e.g. a premium vehicle next to a bought researchable
       * target). Collect them before the early return. */
      if (nodeLookup && status) {
        const statusEntries =
          typeof status.entries === "function" ? [...status.entries()] : Object.entries(status);
        for (const [id, rawLevel] of statusEntries) {
          const state = clampLevel(rawLevel);
          if (state < 1 || targetSet.has(id)) continue;
          const node = lookupNode(id);
          if (!node) continue;
          const isExtra =
            !!node._extra || node.kind === "premium" || node.kind === "event" || node.kind === "squadron";
          info.offPlan[id] = {
            id,
            state,
            owned: state === 2,
            researched: state === 1,
            rank: node.rank,
            gateRank: null,
            gateUseful: false,
            kind: isExtra ? node.kind : null,
            extra: isExtra,
            reason: isExtra ? "owned-extra" : state === 2 ? "owned" : "researched",
          };
          info.counts.offPlan += 1;
        }
      }
      info.reason = "target-owned";
      return info;
    }

    const entries = Array.isArray(result.plan) ? result.plan : [];
    const planIds = new Set();
    const pathIds = new Set();
    const targetPath = result.targetPath;
    if (targetPath) {
      if (typeof targetPath[Symbol.iterator] === "function") {
        for (const id of targetPath) if (typeof id === "string") pathIds.add(id);
      } else if (typeof targetPath === "object") {
        for (const [id, value] of Object.entries(targetPath)) if (value) pathIds.add(id);
      }
    }

    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index];
      if (!entry || typeof entry.id !== "string") continue;
      const id = entry.id;
      const node = entry.node || {};
      const state = levelOf(id, entry.was);
      const isExtraEntry = !!entry.extra || !!node._extra || node.kind === "premium" || node.kind === "event" || node.kind === "squadron";
      const role =
        entry.isTarget || targetSet.has(id)
          ? "target"
          : isExtraEntry
            ? "ready"
            : entry.onPath || pathIds.has(id)
              ? "path"
              : "gate";
      const restRp = state === 0 && !isExtraEntry ? cost(node.rp != null ? node.rp : entry.rp) : 0;
      const restSl = state === 2 || isExtraEntry ? 0 : cost(node.sl != null ? node.sl : entry.sl);
      planIds.add(id);
      info.nodes[id] = {
        id,
        role,
        step: index + 1,
        restRp,
        restSl,
        state,
        owned: state === 2,
        done: false,
        extra: isExtraEntry,
        priceType: isExtraEntry ? node.priceType || null : null,
        price: isExtraEntry ? cost(node.price) : 0,
      };
      info.total.rp += restRp;
      info.total.sl += restSl;
      if (isExtraEntry) info.total.ge += node.priceType === "ge" ? cost(node.price) : 0;
      if (state !== 2) info.total.train += cost(entry.train);
      info.counts[role] += 1;
    }

    /* Already completed target-path predecessors are not part of the
     * remaining plan, but a subdued path marker keeps the route visible. */
    for (const id of pathIds) {
      if (targetSet.has(id) || planIds.has(id)) continue;
      const state = levelOf(id, 0);
      if (state !== 2) continue;
      info.nodes[id] = {
        id,
        role: "path",
        step: null,
        restRp: 0,
        restSl: 0,
        state,
        owned: true,
        done: true,
      };
      info.counts.donePath += 1;
    }

    /* Owned/researched vehicles outside the remaining plan are not failures
     * of the solver; they are already paid for and either cover a gate or are
     * irrelevant to it. Marking them explicitly keeps a correct no-op from
     * looking like a stale plan. */
    const gateForRank = (rank) => {
      if (!Number.isFinite(rank) || !Array.isArray(result.gates)) return null;
      return result.gates.find((gate) => gate && gate.rank === rank) || null;
    };
    const statusEntries =
      status && typeof status.entries === "function"
        ? [...status.entries()]
        : Object.entries(status || {});
    const sideEntries = [];
    for (const [id, rawLevel] of statusEntries) {
      const state = clampLevel(rawLevel);
      if (state < 1 || targetSet.has(id) || info.nodes[id]) continue;
      const node = lookupNode(id);
      if (!node) continue;
      const isExtra = !!node._extra || node.kind === "premium" || node.kind === "event" || node.kind === "squadron";
      if (isExtra) {
        /* Premium/event/squadron vehicles never take part in a rank gate, so
         * an owned extra outside the plan is only ever "not in plan". */
        info.offPlan[id] = {
          id,
          state,
          owned: state === 2,
          researched: state === 1,
          rank: node.rank,
          gateRank: null,
          gateUseful: false,
          kind: node.kind || "premium",
          extra: true,
          reason: "owned-extra",
        };
        info.counts.offPlan += 1;
        continue;
      }
      sideEntries.push([id, state, node]);
    }
    for (const [id, state, node] of sideEntries) {
      const gate = gateForRank(node.rank);
      /* A bought off-plan vehicle is only provably needed for a gate when
       * removing one bought vehicle at that rank would break it. If the
       * bought count already exceeds what the gate needs, the vehicle may be
       * redundant, so it is reported as "not in plan" instead of claiming a
       * gate slot it might not hold. */
      const gateUseful =
        state === 2 &&
        !!gate &&
        gate.required > 0 &&
        gate.current - 1 + gate.added < gate.required;
      info.offPlan[id] = {
        id,
        state,
        owned: state === 2,
        researched: state === 1,
        rank: node.rank,
        gateRank: gateUseful ? node.rank : null,
        gateUseful,
        reason: gateUseful ? "owned-gate" : state === 2 ? "owned" : "researched",
      };
      info.counts.offPlan += 1;
    }

    info.active = true;
    return info;
  }

  function create(data) {
    if (!data || !Array.isArray(data.segments)) {
      throw new Error("WT_GRIND data missing");
    }

    const rawNodes = data.segments.flatMap((raw) => [
      ...(Array.isArray(raw.main) ? raw.main : []),
      ...(Array.isArray(raw.optional) ? raw.optional : []),
    ]);
    const maxRank = Math.max(
      1,
      ...rawNodes.map((n) => (Number.isFinite(Number(n.rank)) ? Number(n.rank) : 0))
    );
    const gateRanks = Math.min(
      Array.isArray(data.rankRequirements) ? data.rankRequirements.length : 0,
      Math.max(0, maxRank - 1)
    );

    const segments = data.segments.map((raw, si) => {
      const main = raw.main.map((n, i) => ({
        ...n,
        _seg: si,
        _line: raw.line,
        _kind: "main",
        _mainIndex: i,
        _parentIndex: null,
      }));
      const optional = raw.optional.map((n, i) => ({
        ...n,
        _seg: si,
        _line: raw.line,
        _kind: "optional",
        _optIndex: i,
        _parentIndex: n.parent,
      }));
      const seg = { index: si, line: raw.line, main, optional, nodes: [...main, ...optional] };
      for (let i = 0; i < main.length; i++) {
        main[i].prereq = i > 0 ? [main[i - 1].id] : [];
      }
      for (const n of optional) {
        n.prereq = [main[n._parentIndex].id];
      }
      return seg;
    });

    const nodes = [];
    const byId = new Map();
    for (const seg of segments) {
      for (const n of seg.nodes) {
        nodes.push(n);
        byId.set(n.id, n);
      }
    }

    /* Premium/event/squadron vehicles: no prerequisites, no RP, no rank gate.
     * They share the rank row of the researchable nodes (line/rank bucket) or
     * live in the separate extras panel. */
    const extras = normalizeExtras(data).map((n) => ({
      ...n,
      _seg: null,
      _line: Number.isFinite(Number(n.line)) ? Math.trunc(Number(n.line)) : null,
      _kind: n.kind,
      _extra: true,
      _rankPos: Number.isFinite(Number(n.rankPos)) ? Math.trunc(Number(n.rankPos)) : 0,
      prereq: [],
    }));
    const extraById = new Map();
    for (const n of extras) {
      extraById.set(n.id, n);
    }
    const isExtra = (id) => extraById.has(id);
    const nodeById = (id) => byId.get(id) || extraById.get(id) || null;

    /* Same id map, now including the extras so UI lookups and target
     * resolution find every vehicle of the tree group. */
    for (const n of extras) {
      nodes.push(n);
      byId.set(n.id, n);
    }
    const dependents = new Map(nodes.filter((n) => !n._extra).map((n) => [n.id, []]));
    for (const n of nodes) {
      for (const p of n.prereq) dependents.get(p).push(n.id);
    }

    const rankRequirements = (data.rankRequirements || []).slice(0, gateRanks);

    function roman(rank) {
      return ROMAN[rank] || String(rank);
    }

    function level(status, id) {
      return (status && status[id]) || 0;
    }

    function cloneStatus(status) {
      const out = {};
      if (status) {
        for (const [id, v] of Object.entries(status)) {
          if (v > 0) out[id] = v;
        }
      }
      return out;
    }

    function ancestorsOf(id, includeSelf) {
      const out = new Set();
      const start = includeSelf ? [id] : (byId.get(id) ? byId.get(id).prereq : []);
      const stack = start.slice();
      while (stack.length) {
        const cur = stack.pop();
        if (out.has(cur)) continue;
        out.add(cur);
        const n = byId.get(cur);
        if (n) {
          for (const p of n.prereq) {
            if (!out.has(p)) stack.push(p);
          }
        }
      }
      return out;
    }

    function descendantsOf(id, includeSelf) {
      const out = new Set();
      const start = includeSelf ? [id] : (dependents.get(id) || []);
      const stack = start.slice();
      while (stack.length) {
        const cur = stack.pop();
        if (out.has(cur)) continue;
        out.add(cur);
        for (const d of dependents.get(cur) || []) {
          if (!out.has(d)) stack.push(d);
        }
      }
      return out;
    }

    /* Raise all predecessors so that every node is at most as advanced as its
     * prerequisite. Bought (2) implies all ancestors bought; researched (1)
     * implies all ancestors at least researched. */
    function normalizeStatus(status) {
      const next = cloneStatus(status);
      for (const id of Object.keys(next)) {
        if (!byId.has(id) && !extraById.has(id)) {
          delete next[id];
          continue;
        }
        next[id] = Math.max(0, Math.min(2, next[id] | 0));
        if (!next[id]) delete next[id];
      }
      let changed = true;
      let guard = 0;
      while (changed && guard++ < 100) {
        changed = false;
        for (const seg of segments) {
          for (let i = 1; i < seg.main.length; i++) {
            const child = seg.main[i];
            const parent = seg.main[i - 1];
            const cl = next[child.id] || 0;
            const pl = next[parent.id] || 0;
            if (cl > pl) {
              next[parent.id] = cl;
              changed = true;
            }
          }
          for (const o of seg.optional) {
            const parent = seg.main[o._parentIndex];
            const cl = next[o.id] || 0;
            const pl = next[parent.id] || 0;
            if (cl > pl) {
              next[parent.id] = cl;
              changed = true;
            }
          }
        }
      }
      return next;
    }

    /* Set one node to open/researched/bought and return the normalized state.
     * - researched/bought automatically raise every predecessor.
     * - open removes the node and every transitive dependent.
     * Premium/event/squadron vehicles have no predecessors and no dependents;
     * they only ever change their own level. */
    function applyStatus(status, id, targetLevel) {
      const before = cloneStatus(status);
      const next = cloneStatus(status);
      if (!byId.has(id)) {
        const wantExtra = Math.max(0, Math.min(2, targetLevel | 0));
        if (extraById.has(id) && wantExtra > 0) next[id] = wantExtra;
        return {
          status: normalizeStatus(next),
          changed: [id],
          raised: [],
          removed: [],
          extra: extraById.has(id),
        };
      }
      const want = Math.max(0, Math.min(2, targetLevel | 0));

      if (want === 0) {
        const remove = descendantsOf(id, true);
        for (const x of remove) delete next[x];
      } else {
        for (const x of [id, ...ancestorsOf(id)]) {
          const cur = next[x] || 0;
          if (cur < want) next[x] = want;
        }
      }

      const after = normalizeStatus(next);
      const raised = [];
      for (const x of Object.keys(after)) {
        if ((after[x] || 0) > (before[x] || 0) && x !== id) raised.push(x);
      }
      const removed = [];
      for (const x of Object.keys(before)) {
        if ((before[x] || 0) > 0 && !(after[x] || 0)) removed.push(x);
      }
      return { status: after, changed: [id], raised, removed, extra: false };
    }

    /* Rank-gate counters.
     *
     * ``bought``/``researched`` count researchable vehicles only: the RP tree
     * gates stay exactly as before and are solved from these arrays. A
     * premium/event/squadron vehicle never fills a rank gate, because a gate
     * measures the RP vehicles bought at that rank.
     *
     * ``ownedByRank`` counts every purchased vehicle of the tree group,
     * researchable plus premium/event/squadron. The UI's gate overview uses
     * possession (ownedByRank) against the same requirement, which is how a
     * bought extra counts towards the displayed gate coverage. */
    function stats(status) {
      const s = normalizeStatus(status);
      const bought = Array(maxRank).fill(0);
      const researched = Array(maxRank).fill(0);
      const ownedByRank = Array(maxRank).fill(0);
      const extrasByRank = Array(maxRank).fill(0);
      let owned = 0;
      let researchedCount = 0;
      let extraOwned = 0;
      for (const n of nodes) {
        if (n._extra) continue;
        const l = s[n.id] || 0;
        if (l === 2) {
          bought[n.rank - 1] += 1;
          ownedByRank[n.rank - 1] += 1;
          owned += 1;
        } else if (l === 1) {
          researched[n.rank - 1] += 1;
          researchedCount += 1;
        }
      }
      for (const n of extras) {
        if ((s[n.id] || 0) > 0) {
          extrasByRank[n.rank - 1] += 1;
          ownedByRank[n.rank - 1] += 1;
          extraOwned += 1;
        }
      }
      return {
        status: s,
        bought,
        researched,
        owned,
        researchedCount,
        ownedByRank,
        extrasByRank,
        extraOwned,
        researchable: nodes.length,
        extraTotal: extras.length,
      };
    }

    function boughtPrefix(seg, status) {
      let b = 0;
      while (b < seg.main.length && (status[seg.main[b].id] || 0) === 2) b++;
      return b;
    }

    function better(a, b, objective) {
      if (!b) return true;
      if (objective === "sl") {
        if (a.sl !== b.sl) return a.sl < b.sl;
        if (a.rp !== b.rp) return a.rp < b.rp;
      } else {
        if (a.rp !== b.rp) return a.rp < b.rp;
        if (a.sl !== b.sl) return a.sl < b.sl;
      }
      if (a.count !== b.count) return a.count < b.count;
      return a.train < b.train;
    }

    function betterValues(rp, sl, train, count, brp, bsl, btrain, bcount, objective) {
      if (brp === Infinity) return true;
      if (objective === "sl") {
        if (sl !== bsl) return sl < bsl;
        if (rp !== brp) return rp < brp;
      } else {
        if (rp !== brp) return rp < brp;
        if (sl !== bsl) return sl < bsl;
      }
      if (count !== bcount) return count < bcount;
      return train < btrain;
    }

    function dominates(a, b, objective) {
      if (!a.counts.every((c, i) => c >= b.counts[i])) return false;
      if (a.count > b.count) return false;
      if (objective === "sl") {
        if (a.sl > b.sl) return false;
        if (a.sl < b.sl) return a.rp <= b.rp || true;
        if (a.rp > b.rp) return false;
        if (a.rp < b.rp) return true;
      } else {
        if (a.rp > b.rp) return false;
        if (a.rp < b.rp) return a.sl <= b.sl || true;
        if (a.sl > b.sl) return false;
        if (a.sl < b.sl) return true;
      }
      return a.train <= b.train;
    }

    function pruneOptions(options, objective) {
      const kept = [];
      for (const opt of options) {
        let dominated = false;
        for (const k of kept) {
          if (dominates(k, opt, objective)) {
            dominated = true;
            break;
          }
        }
        if (dominated) continue;
        for (let i = kept.length - 1; i >= 0; i--) {
          if (dominates(opt, kept[i], objective)) kept.splice(i, 1);
        }
        kept.push(opt);
      }
      return kept;
    }

    function segmentOptions(seg, target, req, status, objective) {
      const b = boughtPrefix(seg, status);
      const isTargetSeg = target && target._seg === seg.index;
      let lengths = [];

      if (isTargetSeg) {
        if (target._kind === "main") {
          const L = target._mainIndex + 1;
          if (L >= b) lengths = [L];
        } else {
          const L = Math.max(b, target._parentIndex + 1);
          if (L <= seg.main.length) lengths = [L];
        }
      } else {
        for (let L = b; L <= seg.main.length; L++) lengths.push(L);
      }

      const options = [];
      for (const L of lengths) {
        const mainItems = [];
        for (let i = b; i < L; i++) {
          const n = seg.main[i];
          const was = status[n.id] || 0;
          if (was === 2) continue;
          mainItems.push({
            id: n.id,
            node: n,
            was,
            rp: was === 0 ? n.rp : 0,
            sl: n.sl,
            train: n.train,
          });
        }

        const eligible = [];
        for (const o of seg.optional) {
          if (o._parentIndex >= L) continue;
          const was = status[o.id] || 0;
          if (was === 2) continue;
          eligible.push({
            id: o.id,
            node: o,
            was,
            rp: was === 0 ? o.rp : 0,
            sl: o.sl,
            train: o.train,
          });
        }

        let targetBit = -1;
        if (isTargetSeg && target._kind === "optional") {
          targetBit = eligible.findIndex((e) => e.id === target.id);
          if (targetBit < 0) continue;
        }

        const n = eligible.length;
        for (let mask = 0; mask < (1 << n); mask++) {
          if (targetBit >= 0 && !(mask & (1 << targetBit))) continue;
          const items = mainItems.slice();
          for (let j = 0; j < n; j++) {
            if (mask & (1 << j)) items.push(eligible[j]);
          }
          const counts = Array(maxRank).fill(0);
          let rp = 0;
          let sl = 0;
          let train = 0;
          for (const it of items) {
            counts[it.node.rank - 1] += 1;
            rp += it.rp;
            sl += it.sl;
            train += it.train;
          }
          options.push({
            segIndex: seg.index,
            L,
            mask,
            items,
            counts,
            rp,
            sl,
            train,
            count: items.length,
          });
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

    function emptyByRank() {
      const out = [];
      for (let r = 1; r <= maxRank; r++) {
        out.push({ rank: r, count: 0, rp: 0, sl: 0, train: 0, names: [] });
      }
      return out;
    }

    function gateStatus(req, fixed, byRank) {
      const gates = [];
      for (let r = 1; r <= gateRanks; r++) {
        const required = req[r - 1] || 0;
        const current = fixed[r - 1] || 0;
        const added = byRank && byRank[r - 1] ? byRank[r - 1].count : 0;
        const after = current + added;
        gates.push({
          rank: r,
          required,
          current,
          added,
          after,
          met: required === 0 || after >= required,
        });
      }
      return gates;
    }

    function nodeOrder(n) {
      if (n._kind === "main") return n._mainIndex * 100;
      return n._parentIndex * 100 + 50 + n._optIndex;
    }

    function solve(statusInput, targetId, objective) {
      objective = objective === "sl" ? "sl" : "rp";
      const status = normalizeStatus(statusInput);
      const target = nodeById(targetId);
      if (!target) {
        return { error: "unknown-target", target: null, status };
      }
      /* Premium/event/squadron targets are direct: no RP, no predecessor
       * chain and no rank gate. The plan either names the vehicle (not owned
       * yet) or is a zero plan (already owned). */
      if (extraById.has(target.id)) {
        const owned = (status[target.id] || 0) > 0;
        const gates = gateStatus([], stats(status).bought.slice(0, gateRanks), null);
        return {
          target,
          alreadyOwned: owned,
          direct: true,
          extra: true,
          objective,
          status,
          req: [],
          fixed: stats(status).bought.slice(0, gateRanks),
          total: {
            rp: 0,
            sl: 0,
            train: 0,
            ge: owned ? 0 : target.priceType === "ge" ? target.price : 0,
          },
          selected: owned ? [] : [target.id],
          plan: owned
            ? []
            : [
                {
                  id: target.id,
                  node: target,
                  line: target._line == null ? 0 : target._line,
                  segIndex: -1,
                  rank: target.rank,
                  was: 0,
                  rp: 0,
                  sl: 0,
                  train: 0,
                  isTarget: true,
                  onPath: true,
                  isGate: false,
                  extra: true,
                  kind: target.kind,
                  priceType: target.priceType,
                  price: target.price,
                },
              ],
          byRank: emptyByRank(),
          gates,
          gatesRequired: 0,
          gatesMet: 0,
          targetPath: new Set([target.id]),
          chosen: [],
        };
      }

      const now = stats(status);
      const targetLevel = status[target.id] || 0;
      const req = rankRequirements.slice(0, gateRanks);
      for (let i = target.rank - 1; i < gateRanks; i++) req[i] = 0;
      const fixed = now.bought.slice(0, gateRanks);
      const targetPath = ancestorsOf(target.id, true);

      if (targetLevel === 2) {
        const byRank = emptyByRank();
        const gates = gateStatus(req, fixed, byRank);
        const gatesRequired = req.filter((r) => r > 0).length;
        const gatesMet = gates.filter((g) => g.required > 0 && g.after >= g.required).length;
        return {
          target,
          alreadyOwned: true,
          objective,
          status,
          req,
          fixed,
          total: { rp: 0, sl: 0, train: 0 },
          selected: [],
          plan: [],
          byRank,
          gates,
          gatesRequired,
          gatesMet,
          targetPath,
          chosen: [],
        };
      }

      const optionsBySegment = segments.map((seg) => {
        const isTargetSeg = target && target._seg === seg.index;
        let options = segmentOptions(seg, target, req, status, objective);
        if (!isTargetSeg) {
          const empty = options.filter((o) => o.counts.every((c) => c === 0));
          if (empty.length) {
            const best = empty.reduce((a, b) => (better(a, b, objective) ? a : b));
            options = options.filter((o) => !o.counts.every((c) => c === 0));
            options.push(best);
          }
        }
        return pruneOptions(options, objective);
      });

      const order = optionsBySegment
        .map((options, index) => ({ index, size: options.length }))
        .sort((a, b) => a.size - b.size || a.index - b.index)
        .map((item) => item.index);
      const mult = new Array(gateRanks);
      let maxStates = 1;
      for (let i = 0; i < gateRanks; i++) {
        mult[i] = maxStates;
        maxStates *= req[i] + 1;
      }
      const startCounts = new Array(gateRanks);
      let startState = 0;
      for (let i = 0; i < gateRanks; i++) {
        startCounts[i] = Math.min(req[i], fixed[i] || 0);
        startState += startCounts[i] * mult[i];
      }
      const goal = maxStates - 1;

      const makeBuf = () => ({
        rp: new Float64Array(maxStates),
        sl: new Float64Array(maxStates),
        train: new Float64Array(maxStates),
        count: new Int32Array(maxStates),
      });
      let cur = makeBuf();
      let next = makeBuf();
      cur.rp.fill(Infinity);
      cur.sl.fill(Infinity);
      cur.train.fill(Infinity);
      cur.rp[startState] = 0;
      cur.sl[startState] = 0;
      cur.train[startState] = 0;
      cur.count[startState] = 0;
      let curStates = [startState];
      const parents = [];
      const counts = new Uint8Array(gateRanks);
      const bestPrev = new Int32Array(maxStates);
      const bestOpt = new Int32Array(maxStates);

      for (let step = 0; step < order.length; step++) {
        const si = order[step];
        next.rp.fill(Infinity);
        next.sl.fill(Infinity);
        next.train.fill(Infinity);
        next.count.fill(0);
        const nextStates = [];
        const parent = new Map();
        const options = optionsBySegment[si];
        for (const state of curStates) {
          const baseRp = cur.rp[state];
          const baseSl = cur.sl[state];
          const baseTrain = cur.train[state];
          const baseCount = cur.count[state];
          let rem = state;
          for (let i = 0; i < gateRanks; i++) {
            const radix = req[i] + 1;
            counts[i] = rem % radix;
            rem = (rem - counts[i]) / radix;
          }
          for (let oi = 0; oi < options.length; oi++) {
          const opt = options[oi];
            let ns = 0;
            for (let i = 0; i < gateRanks; i++) {
              let c = counts[i] + opt.counts[i];
              if (c > req[i]) c = req[i];
              ns += c * mult[i];
            }
            const nrp = baseRp + opt.rp;
            const nsl = baseSl + opt.sl;
            const ntrain = baseTrain + opt.train;
            const ncount = baseCount + opt.count;
            if (
              betterValues(
                nrp,
                nsl,
                ntrain,
                ncount,
                next.rp[ns],
                next.sl[ns],
                next.train[ns],
                next.count[ns],
                objective
              )
            ) {
              if (next.rp[ns] === Infinity) nextStates.push(ns);
              next.rp[ns] = nrp;
              next.sl[ns] = nsl;
              next.train[ns] = ntrain;
              next.count[ns] = ncount;
              bestPrev[ns] = state;
              bestOpt[ns] = oi;
            }
          }
        }
        for (const ns of nextStates) {
          parent.set(ns, bestPrev[ns] * 65536 + bestOpt[ns]);
        }
        const tmp = cur;
        cur = next;
        next = tmp;
        curStates = nextStates;
        parents.push(parent);
      }

      if (cur.rp[goal] === Infinity) {
        return { error: "no-plan", target, status, req, fixed, targetPath };
      }

      let key = goal;
      const chosen = [];
      for (let step = order.length - 1; step >= 0; step--) {
        const packed = parents[step].get(key);
        if (packed === undefined) return { error: "no-plan", target, status, req, fixed, targetPath };
        const prev = Math.floor(packed / 65536);
        const oi = packed % 65536;
        const opt = optionsBySegment[order[step]][oi];
        chosen.push({ segIndex: opt.segIndex, opt });
        key = prev;
      }
      chosen.reverse();

      const plan = [];
      const selected = new Set();
      const byRank = emptyByRank();
      const total = { rp: 0, sl: 0, train: 0 };

      for (const { segIndex, opt } of chosen) {
        for (const it of opt.items) {
          if (selected.has(it.id)) continue;
          selected.add(it.id);
          const n = it.node;
          plan.push({
            id: n.id,
            node: n,
            line: n._line,
            segIndex,
            rank: n.rank,
            was: it.was,
            rp: it.rp,
            sl: it.sl,
            train: it.train,
            isTarget: n.id === target.id,
            onPath: false,
            isGate: false,
          });
          total.rp += it.rp;
          total.sl += it.sl;
          total.train += it.train;
          byRank[n.rank - 1].count += 1;
          byRank[n.rank - 1].rp += it.rp;
          byRank[n.rank - 1].sl += it.sl;
          byRank[n.rank - 1].train += it.train;
          byRank[n.rank - 1].names.push(n.name);
        }
      }

      plan.sort(
        (a, b) =>
          a.line - b.line ||
          a.rank - b.rank ||
          a.segIndex - b.segIndex ||
          nodeOrder(a.node) - nodeOrder(b.node)
      );
      for (const e of plan) {
        e.onPath = targetPath.has(e.id);
        e.isGate = !e.onPath;
      }

      const gates = gateStatus(req, fixed, byRank);
      const gatesRequired = req.filter((r) => r > 0).length;
      const gatesMet = gates.filter((g) => g.required > 0 && g.after >= g.required).length;

      return {
        target,
        alreadyOwned: false,
        objective,
        status,
        req,
        fixed,
        total,
        selected: [...selected],
        plan,
        byRank,
        gates,
        gatesRequired,
        gatesMet,
        targetPath,
        chosen,
      };
    }

    /* Solve a list of targets in one tree.
     *
     * The combined plan is the union of the individual optimal plans, with
     * vehicles deduplicated by id (a gate chosen for one target that is also
     * on another target's path is counted once). The rank gates are then
     * re-evaluated on the union. This is exact for one target and a documented
     * approximation for several targets: the union is always a valid plan
     * (prefix-closed, all gates met), but it need not be the global optimum
     * that a single multi-commodity solve could produce. The UI and README
     * describe this trade-off.
     *
     * targetIds accepts a string, an array or any iterable of ids. Unknown
     * ids are ignored; if none are known the result is { error:
     * "unknown-target" }.
     *
     * Per-target totals in targetResults are standalone costs for that target
     * (including the gates it needs), so they can share gate vehicles with
     * another target. The combined total counts every plan vehicle once.
     */
    function solveMany(statusInput, targetIds, objective) {
      objective = objective === "sl" ? "sl" : "rp";
      const ids = [];
      const addId = (id) => {
        if (typeof id === "string" && id && !ids.includes(id)) ids.push(id);
      };
      if (typeof targetIds === "string") addId(targetIds);
      else if (Array.isArray(targetIds)) {
        for (const id of targetIds) addId(id);
      } else if (targetIds && typeof targetIds === "object" && typeof targetIds[Symbol.iterator] === "function") {
        for (const id of targetIds) addId(id);
      }

      const status = normalizeStatus(statusInput);
      const targets = ids.map((id) => nodeById(id)).filter(Boolean);
      if (!targets.length) {
        return {
          error: "unknown-target",
          target: null,
          targets: [],
          targetResults: [],
          objective,
          status,
          req: [],
          fixed: [],
          total: { rp: 0, sl: 0, train: 0 },
          selected: [],
          plan: [],
          byRank: [],
          gates: [],
          gatesRequired: 0,
          gatesMet: 0,
          targetPath: new Set(),
          alreadyOwned: false,
          allOwned: false,
          someOwned: false,
        };
      }

      const results = targets.map((target) => solve(status, target.id, objective));
      const openTargets = targets.filter(
        (target) => (status[target.id] || 0) < 2 && !extraById.has(target.id)
      );
      const maxOpenRank = openTargets.length
        ? Math.max(...openTargets.map((target) => target.rank))
        : 0;
      const req = rankRequirements.slice(0, gateRanks);
      if (maxOpenRank > 0) {
        for (let i = maxOpenRank - 1; i < gateRanks; i++) req[i] = 0;
      } else {
        req.fill(0);
      }
      const fixed = stats(status).bought.slice(0, gateRanks);

      const entryMap = new Map();
      const targetPath = new Set();
      const targetResults = [];
      let allOwned = true;
      let someOwned = false;

      for (const res of results) {
        const level = res.target ? status[res.target.id] || 0 : 0;
        const owned = !!res.target && (res.alreadyOwned || level === 2);
        if (owned) someOwned = true;
        else allOwned = false;
        if (res.targetPath) {
          for (const id of res.targetPath) targetPath.add(id);
        }
        if (!res.error && !res.alreadyOwned) {
          for (const entry of res.plan) {
            if (!entryMap.has(entry.id)) entryMap.set(entry.id, entry);
          }
        }
        targetResults.push({
          target: res.target,
          statusLevel: level,
          alreadyOwned: owned,
          total: res.error ? { rp: 0, sl: 0, train: 0 } : res.total,
          planCount: res.error || res.alreadyOwned ? 0 : res.plan.length,
          error: res.error || null,
        });
      }

      const plan = [...entryMap.values()];
      plan.sort(
        (a, b) =>
          (a.extra ? 1 : 0) - (b.extra ? 1 : 0) ||
          a.line - b.line ||
          a.rank - b.rank ||
          a.segIndex - b.segIndex ||
          nodeOrder(a.node) - nodeOrder(b.node)
      );

      const selected = new Set();
      const byRank = emptyByRank();
      const total = { rp: 0, sl: 0, train: 0, ge: 0 };
      for (const entry of plan) {
        if (selected.has(entry.id)) continue;
        selected.add(entry.id);
        entry.isTarget = targets.some((target) => target.id === entry.id);
        entry.onPath = targetPath.has(entry.id);
        entry.isGate = !entry.onPath && !entry.extra;
        if (entry.extra) {
          /* Extras have no RP/SL and do not count for rank gates. */
          if (entry.priceType === "ge") total.ge += entry.price;
          continue;
        }
        total.rp += entry.rp;
        total.sl += entry.sl;
        total.train += entry.train;
        byRank[entry.rank - 1].count += 1;
        byRank[entry.rank - 1].rp += entry.rp;
        byRank[entry.rank - 1].sl += entry.sl;
        byRank[entry.rank - 1].train += entry.train;
        byRank[entry.rank - 1].names.push(entry.node.name);
      }

      const gates = gateStatus(req, fixed, byRank);
      const gatesRequired = req.filter((required) => required > 0).length;
      const gatesMet = gates.filter((gate) => gate.required > 0 && gate.after >= gate.required).length;

      return {
        target: targets[0],
        targets,
        targetResults,
        alreadyOwned: allOwned,
        allOwned,
        someOwned,
        objective,
        status,
        req,
        fixed,
        total,
        selected: [...selected],
        plan,
        byRank,
        gates,
        gatesRequired,
        gatesMet,
        targetPath,
        direct: targets.every((target) => extraById.has(target.id)),
        chosen: [],
      };
    }

    return {
      data,
      segments,
      nodes,
      extras,
      extraById,
      byId,
      nodeById,
      isExtra,
      rankRequirements,
      roman,
      level,
      normalizeStatus,
      applyStatus,
      stats,
      solve,
      solveMany,
      estimateGames,
      ancestorsOf,
      descendantsOf,
      boughtPrefix,
      LEVEL,
      KIND,
      EXTRA_KINDS,
      PRICE_TYPE_LABELS,
      MAX_RANK,
      GATE_RANKS,
      maxRank,
      gateRanks,
    };
  }

  /* Extract a target id list from a target value in any supported shape:
   * { ids: [...] } (v3), { targetIds: [...] } (API), { t } (v2 share) or
   * { targetId } (API). A plain string or array is accepted too. */
  function targetIdsFromValue(value) {
    if (!value) return [];
    if (typeof value === "string") return [value];
    if (Array.isArray(value)) return value.filter((id) => typeof id === "string" && id);
    if (typeof value !== "object") return [];
    if (Array.isArray(value.ids)) return value.ids.filter((id) => typeof id === "string" && id);
    if (Array.isArray(value.targetIds)) {
      return value.targetIds.filter((id) => typeof id === "string" && id);
    }
    if (typeof value.t === "string" && value.t) return [value.t];
    if (typeof value.targetId === "string" && value.targetId) return [value.targetId];
    return [];
  }

  /* Normalize the targets of a share/local payload (v1/v2/v3) or an API
   * progress object into { treeKey: { ids, objective } }. Unknown tree keys
   * are kept; the caller validates them against the loaded tree data. */
  function payloadTargets(payload) {
    const out = {};
    if (!payload || typeof payload !== "object") return out;
    const source =
      payload.trees && typeof payload.trees === "object"
        ? payload.trees
        : payload.targets && typeof payload.targets === "object"
          ? payload.targets
          : null;
    if (source) {
      for (const [key, value] of Object.entries(source)) {
        if (!value || typeof value !== "object") continue;
        out[key] = {
          ids: targetIdsFromValue(value),
          objective: value.o === "sl" || value.objective === "sl" ? "sl" : "rp",
        };
      }
    }
    if (!out["sweden:aviation"] && Array.isArray(payload.targetIds) && payload.targetIds.length) {
      out["sweden:aviation"] = {
        ids: targetIdsFromValue(payload.targetIds),
        objective: payload.o === "sl" || payload.objective === "sl" ? "sl" : "rp",
      };
    }
    if (!out["sweden:aviation"] && typeof payload.t === "string" && payload.t) {
      out["sweden:aviation"] = {
        ids: [payload.t],
        objective: payload.o === "sl" ? "sl" : "rp",
      };
    }
    return out;
  }

  /* Share-link codec used by tree.js and the Node tests. Base64url of the
   * UTF-8 JSON; no eval. Works in the browser (btoa/TextEncoder) and Node
   * (Buffer). */
  function encodeShare(payload) {
    const json = JSON.stringify(payload);
    if (typeof Buffer !== "undefined" && typeof Buffer.from === "function") {
      return Buffer.from(json, "utf8")
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
    }
    const bytes = new TextEncoder().encode(json);
    let bin = "";
    for (const byte of bytes) bin += String.fromCharCode(byte);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function decodeShare(value) {
    let text = String(value).replace(/-/g, "+").replace(/_/g, "/");
    while (text.length % 4) text += "=";
    let json;
    if (typeof Buffer !== "undefined" && typeof Buffer.from === "function") {
      json = Buffer.from(text, "base64").toString("utf8");
    } else {
      const bin = atob(text);
      const bytes = Uint8Array.from(bin, (char) => char.charCodeAt(0));
      json = new TextDecoder().decode(bytes);
    }
    return JSON.parse(json);
  }

  return {
    create,
    computeSpent,
    planCardInfo,
    estimateGames,
    kindLabel,
    priceText,
    normalizeExtras,
    researchableIds,
    extraCounts,
    targetIdsFromValue,
    payloadTargets,
    encodeShare,
    decodeShare,
    ROMAN,
    LEVEL,
    KIND,
    EXTRA_KINDS,
    KIND_LABELS,
    PRICE_TYPE_LABELS,
    TAG_LABELS,
    EXTRA_RANK_OFFSET,
    MAX_RANK,
    GATE_RANKS,
  };
});
