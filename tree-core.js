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

  const MAX_RANK = 9;
  const KIND = {
    researchable: "researchable",
    premium: "premium",
    event: "event",
    squadron: "squadron",
  };
  const EXTRA_KINDS = [KIND.premium, KIND.event, KIND.squadron];
  const PRICE_TYPE_LABELS = { ge: "GE", sl: "SL", unknown: "Price unknown" };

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
  function priceText(node, options) {
    if (!node || typeof node !== "object") return "";
    const opts = options || {};
    const format = typeof opts.n === "function" ? opts.n : (value) => cost(value).toLocaleString("en-US");
    const t = typeof opts.t === "function" ? opts.t : null;
    const unit = (key, value) => (t ? t(key, { n: format(value) }) : `${format(value)} ${PRICE_TYPE_LABELS[key]}`);
    if (node.priceType === "ge") return unit("price.ge", node.price);
    if (node.priceType === "sl") return unit("price.sl", node.price);
    return t ? t("price.unknown") : PRICE_TYPE_LABELS.unknown;
  }

  /* Normalize the premium/event/squadron list of one tree.
   *
   * Accepts raw ``extras`` entries and keeps every entry with a known kind and
   * a string id.  A missing/implausible rank is not dropped silently: the node
   * is returned with ``rank: null`` so the UI can list it under "no rank"
   * instead of guessing a wrong tier row.  A missing price is 0; an unknown
   * price is expressed by ``priceType`` alone (the payload omits ``price``).
   *
   * The returned nodes never have prerequisites and are always kind
   * premium/event/squadron. */
  function normalizeExtras(data) {
    const out = [];
    if (!data || !Array.isArray(data.extras)) return out;
    for (const raw of data.extras) {
      if (!raw || typeof raw !== "object") continue;
      if (typeof raw.id !== "string" || !raw.id) continue;
      const kind = EXTRA_KINDS.includes(raw.kind) ? raw.kind : KIND.premium;
      const rank = Number(raw.rank);
      const known = Number.isFinite(rank) && rank >= 1;
      const rankPos = Number(raw.rankPos);
      out.push({
        ...raw,
        kind,
        rank: known ? Math.min(MAX_RANK, Math.trunc(rank)) : null,
        rankPos: Number.isFinite(rankPos) ? Math.trunc(rankPos) : 0,
        price: cost(raw.price),
      });
    }
    return out;
  }

  function extraCounts(data) {
    const counts = { premium: 0, event: 0, squadron: 0 };
    for (const node of normalizeExtras(data)) counts[node.kind] += 1;
    return counts;
  }

  /* Extras without a known rank: listed under "no rank" in the UI and never
   * counted for a rank gate. */
  function extrasWithoutRank(data) {
    return normalizeExtras(data).filter((node) => node.rank == null);
  }

  /* ---- global vehicle search --------------------------------------------
   *
   * tree.html builds one flat index from WT_TREES at boot and calls
   * searchVehicles() on every keystroke. The search is DOM-free and only
   * reads the loaded payload: there is no search data file, no network and
   * no duplicate of the tree data.
   *
   * Matched fields: name, nation, type, line, kind and id. "rank N"/"tier N",
   * "BR 4.7" and "line N" are field filters; a bare number 1-9 is a rank and
   * a number with a decimal point is a BR. Ranking is name exact > name
   * prefix > name word prefix > name substring > nation/type/line/kind.
   * Premium/event/squadron entries get no penalty, so they can appear at the
   * same rank as a researchable vehicle. The result list is capped by the
   * caller; the total is returned so the UI can say how many matches remain.
   */
  const SEARCH_NATION_ALIASES = {
    usa: ["usa", "us", "america", "american", "united states"],
    germany: ["germany", "german", "deutschland"],
    ussr: ["ussr", "soviet", "soviet union", "russia", "russian"],
    britain: ["britain", "british", "great britain", "uk", "united kingdom", "england", "english"],
    japan: ["japan", "japanese"],
    china: ["china", "chinese"],
    italy: ["italy", "italian"],
    france: ["france", "french"],
    sweden: ["sweden", "swedish", "sverige"],
    israel: ["israel", "israeli"],
  };
  const SEARCH_TYPE_ALIASES = {
    aviation: ["aviation", "air", "aircraft", "plane", "planes", "air force"],
    army: ["army", "ground", "tank", "tanks", "ground forces"],
    helicopters: ["helicopters", "helicopter", "heli", "helis", "rotary"],
    ships: ["ships", "ship", "bluewater", "blue water", "naval", "navy", "destroyer", "cruiser", "battleship"],
    boats: ["boats", "boat", "coastal", "naval", "navy", "patrol"],
  };
  const SEARCH_KIND_ALIASES = {
    researchable: ["researchable", "regular", "tech tree", "techtree"],
    premium: ["premium", "premiums"],
    event: ["event", "events"],
    squadron: ["squadron", "squadrons", "clan"],
  };
  const SEARCH_ROMAN = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9 };
  const SEARCH_COLLATOR = new Intl.Collator("en", { sensitivity: "base" });

  function normalizeSearchText(value) {
    return String(value == null ? "" : value)
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[’']/g, "")
      .replace(/[^a-z0-9._\-+/ ]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function searchAliasText(key, aliases) {
    const list = (aliases && aliases[key]) || [];
    return normalizeSearchText([key || "", ...list].join(" "));
  }

  /* A token/phrase that names a nation, type or kind is a filter, not a free
   * text term. That keeps "USA Bluewater" a clean nation+type query instead
   * of also matching "USA" inside an unrelated name. Longest phrase first so
   * "great britain"/"blue water" win over their single words. */
  const SEARCH_META = (() => {
    const map = new Map();
    const add = (field, groups) => {
      for (const [key, aliases] of Object.entries(groups)) {
        for (const alias of [key, ...aliases]) {
          const phrase = normalizeSearchText(alias);
          if (!phrase) continue;
          const existing = map.get(phrase);
          if (existing) {
            if (!existing.values.includes(key)) existing.values.push(key);
          } else {
            map.set(phrase, { field, values: [key] });
          }
        }
      }
    };
    add("nation", SEARCH_NATION_ALIASES);
    add("type", SEARCH_TYPE_ALIASES);
    add("kind", SEARCH_KIND_ALIASES);
    return map;
  })();
  const SEARCH_META_PHRASES = [...SEARCH_META.keys()].sort(
    (a, b) => b.split(" ").length - a.split(" ").length || b.length - a.length
  );
  const SEARCH_META_PATTERN = new Map(
    SEARCH_META_PHRASES.map((phrase) => [
      phrase,
      new RegExp(`(^|\\s)${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s|$)`, "g"),
    ])
  );

  function searchRankValue(value) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric >= 1 && numeric <= MAX_RANK) {
      return Math.trunc(numeric);
    }
    return SEARCH_ROMAN[String(value || "").toLowerCase()] || null;
  }

  function searchEntry(node, meta) {
    const name = typeof node.name === "string" && node.name ? node.name : node.id;
    const rankValue = Number(node.rank);
    const rank = Number.isFinite(rankValue) && rankValue >= 1 ? Math.min(MAX_RANK, Math.trunc(rankValue)) : null;
    const br = node.br == null ? "" : String(node.br);
    return {
      id: node.id,
      name,
      nameNorm: normalizeSearchText(name),
      nationKey: meta.nationKey,
      typeKey: meta.typeKey,
      nationNorm: meta.nationNorm,
      typeNorm: meta.typeNorm,
      rank,
      br,
      brNum: Number(br) || 0,
      kind: meta.kind,
      extra: !!meta.extra,
      line: meta.line,
      kindNorm: normalizeSearchText(`${meta.kind} ${SEARCH_KIND_ALIASES[meta.kind] || ""}`),
      idNorm: normalizeSearchText(node.id),
    };
  }

  /* Flat search index over all trees. Researchable nodes keep their line;
   * extras have no line in the payload and therefore match no line filter. */
  function buildSearchIndex(trees) {
    const index = [];
    for (const { data, nationKey, typeKey } of treeEntries(trees)) {
      const nationNorm = searchAliasText(nationKey, SEARCH_NATION_ALIASES);
      const typeNorm = searchAliasText(typeKey, SEARCH_TYPE_ALIASES);
      for (const segment of data.segments) {
        const rawLine = Number(segment.line);
        const line = Number.isFinite(rawLine) ? Math.trunc(rawLine) : null;
        for (const node of [
          ...(Array.isArray(segment.main) ? segment.main : []),
          ...(Array.isArray(segment.optional) ? segment.optional : []),
        ]) {
          if (!node || typeof node.id !== "string" || !node.id) continue;
          index.push(
            searchEntry(node, {
              nationKey,
              typeKey,
              nationNorm,
              typeNorm,
              kind: KIND.researchable,
              extra: false,
              line,
            })
          );
        }
      }
      for (const node of normalizeExtras(data)) {
        index.push(
          searchEntry(node, {
            nationKey,
            typeKey,
            nationNorm,
            typeNorm,
            kind: node.kind,
            extra: true,
            line: null,
          })
        );
      }
    }
    return index;
  }

  /* Split the query into free terms and field filters. The returned object is
   * stable and cheap to inspect in tests and the UI. */
  function parseSearchQuery(query) {
    const raw = String(query == null ? "" : query).trim();
    let text = normalizeSearchText(raw);
    const ranks = [];
    const brs = [];
    const lines = [];
    const nations = [];
    const types = [];
    const kinds = [];
    text = text.replace(
      /\b(?:rank|tier)\s+(ix|viii|vii|vi|v|iv|iii|ii|i|[1-9])\b/g,
      (match, value) => {
        const rank = searchRankValue(value);
        if (rank) ranks.push(rank);
        return " ";
      }
    );
    text = text.replace(/\bbr\s+(\d+(?:\.\d+)?)\b/g, (match, value) => {
      const br = Number(value);
      if (Number.isFinite(br)) brs.push(br);
      return " ";
    });
    text = text.replace(/\bline\s+(\d+)\b/g, (match, value) => {
      const line = Number(value);
      if (Number.isFinite(line)) lines.push(line);
      return " ";
    });
    for (const phrase of SEARCH_META_PHRASES) {
      const pattern = SEARCH_META_PATTERN.get(phrase);
      const before = text;
      text = text.replace(pattern, " ");
      if (text === before) continue;
      const meta = SEARCH_META.get(phrase);
      const target =
        meta.field === "nation" ? nations : meta.field === "type" ? types : kinds;
      for (const value of meta.values) {
        if (!target.includes(value)) target.push(value);
      }
    }
    const terms = [];
    for (const token of text.split(" ").filter(Boolean)) {
      if (/^\d+\.\d+$/.test(token)) {
        const br = Number(token);
        if (Number.isFinite(br)) brs.push(br);
        continue;
      }
      if (/^[1-9]$/.test(token)) {
        ranks.push(Number(token));
        continue;
      }
      if (!terms.includes(token)) terms.push(token);
    }
    const unique = (values) => [...new Set(values)];
    return {
      raw,
      terms,
      ranks: unique(ranks),
      brs: unique(brs),
      lines: unique(lines),
      nations: unique(nations),
      types: unique(types),
      kinds: unique(kinds),
    };
  }

  function fieldMatchScore(haystack, term) {
    if (!haystack || !term) return 0;
    if (haystack === term) return 60;
    if (haystack.startsWith(term)) return 55;
    if (haystack.split(" ").some((word) => word.startsWith(term))) return 50;
    if (haystack.includes(term)) return 40;
    return 0;
  }

  function nameMatchScore(name, term) {
    if (!name || !term) return 0;
    if (name === term) return 100;
    if (name.startsWith(term)) return 90;
    if (name.split(/[\s\-/]+/).some((word) => word.startsWith(term))) return 80;
    if (name.includes(term)) return 70;
    return 0;
  }

  /* Search the flat index. Returns { items, total, limit, query, terms,
   * ranks, brs, lines }; total counts every match, items is the capped list. */
  function searchVehicles(index, query, options) {
    const parsed = parseSearchQuery(query);
    const requested = Number(options && options.limit);
    const limit =
      Number.isFinite(requested) && requested > 0
        ? Math.min(100, Math.max(1, Math.trunc(requested)))
        : 24;
    const result = { items: [], total: 0, limit, ...parsed };
    if (!Array.isArray(index) || !index.length) return result;
    if (
      !parsed.terms.length &&
      !parsed.ranks.length &&
      !parsed.brs.length &&
      !parsed.lines.length &&
      !parsed.nations.length &&
      !parsed.types.length &&
      !parsed.kinds.length
    ) {
      return result;
    }
    const phrase = parsed.terms.join(" ");
    const matches = [];
    for (const entry of index) {
      if (parsed.nations.length && !parsed.nations.includes(entry.nationKey)) continue;
      if (parsed.types.length && !parsed.types.includes(entry.typeKey)) continue;
      if (parsed.kinds.length && !parsed.kinds.includes(entry.kind)) continue;
      if (parsed.ranks.length && !parsed.ranks.includes(entry.rank)) continue;
      if (
        parsed.brs.length &&
        !parsed.brs.some((br) => Math.abs(br - entry.brNum) < 1e-9)
      ) {
        continue;
      }
      if (
        parsed.lines.length &&
        !(entry.line != null && parsed.lines.includes(entry.line + 1))
      ) {
        continue;
      }
      let score = 0;
      let matched = true;
      for (const term of parsed.terms) {
        /* Canonical ids are searchable only with an underscore, so a plain
         * word like "Fletcher" does not surface a vehicle whose display name
         * is "Geniere" just because its id is it_destroyer_fletcher_geniere. */
        const idScore = term.includes("_")
          ? entry.idNorm === term
            ? 50
            : entry.idNorm.includes(term)
              ? 20
              : 0
          : 0;
        const best = Math.max(
          nameMatchScore(entry.nameNorm, term),
          fieldMatchScore(entry.nationNorm, term),
          fieldMatchScore(entry.typeNorm, term),
          fieldMatchScore(entry.kindNorm, term),
          idScore
        );
        if (!best) {
          matched = false;
          break;
        }
        score += best;
      }
      if (!matched) continue;
      if (phrase) {
        if (entry.nameNorm === phrase) score += 300;
        else if (entry.nameNorm.startsWith(phrase)) score += 150;
        else if (entry.nameNorm.includes(phrase)) score += 80;
      }
      matches.push({ entry, score });
    }
    matches.sort(
      (a, b) =>
        b.score - a.score ||
        SEARCH_COLLATOR.compare(a.entry.name, b.entry.name) ||
        (a.entry.rank == null ? MAX_RANK + 1 : a.entry.rank) -
          (b.entry.rank == null ? MAX_RANK + 1 : b.entry.rank) ||
        SEARCH_COLLATOR.compare(a.entry.nationKey, b.entry.nationKey) ||
        SEARCH_COLLATOR.compare(a.entry.typeKey, b.entry.typeKey) ||
        SEARCH_COLLATOR.compare(a.entry.id, b.entry.id)
    );
    result.total = matches.length;
    result.items = matches.slice(0, limit).map((match) => match.entry);
    return result;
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
   * Extras (premium/event/squadron) keep the researchable totals untouched
   * because they have no RP and no RP-tree purchase SL. They are reported
   * separately: ``ge`` (Gold Eagle purchases), ``sl`` (SL purchases) and
   * ``unknownPrice`` (owned extras whose purchase price the datamine does not
   * state) plus the ``premium``/``event``/``squadron`` owned counters. An
   * extra set to level 1 ("researched" in the cycle) still counts as owned:
   * these vehicles have no research of their own.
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
      extras: { owned: 0, premium: 0, event: 0, squadron: 0, ge: 0, sl: 0, unknownPrice: 0 },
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
        extras: { owned: 0, premium: 0, event: 0, squadron: 0, ge: 0, sl: 0, unknownPrice: 0 },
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
        else if (node.priceType === "sl") entry.extras.sl += cost(node.price);
        else entry.extras.unknownPrice += 1;
      }
      perTree[key] = entry;
      total.rp += entry.rp;
      total.sl += entry.sl;
      total.owned += entry.owned;
      total.researched += entry.researched;
      total.trees += 1;
      for (const field of ["owned", "premium", "event", "squadron", "ge", "sl", "unknownPrice"]) {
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
          /* Target ids never become off-plan, even when the target itself is
           * an owned extra: the target card is already rendered as a target
           * and the plan panel reports "target already owned". */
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
    /* How many of a gate's current slots are covered by owned extras (0 when
     * the bought researchable vehicles already fill the gate). */
    const extraCoverOf = (gate) => (gate && Number.isFinite(gate.extra) ? gate.extra : 0);
    const statusEntries =
      status && typeof status.entries === "function"
        ? [...status.entries()]
        : Object.entries(status || {});
    const sideEntries = [];
    for (const [id, rawLevel] of statusEntries) {
      const state = clampLevel(rawLevel);
      if (state < 1 || targetSet.has(id) || info.nodes[id]) continue;
      const node = lookupNode(id);
      /* Unknown ids (not part of this tree) are ignored. */
      if (!node) continue;
      const isExtra = !!node._extra || node.kind === "premium" || node.kind === "event" || node.kind === "squadron";
      if (isExtra) {
        /* An owned extra of a ranked gate counts for that rank's gate
         * ("counts for rank gate") when the bought researchable vehicles alone
         * would leave the gate short. Extras at rank 1, in a rank without a
         * gate, or already covered by bought researchable vehicles are "not in
         * plan". */
        const rank = node.rank;
        const gate = state === 2 && Number.isFinite(rank) && rank >= 1 ? gateForRank(rank) : null;
        const cover = extraCoverOf(gate);
        /* The extra fills an open slot when the bought researchable vehicles
         * of the plan would otherwise leave the gate short. */
        const gateUseful = !!gate && gate.required > 0 && gate.bought < gate.required && cover > 0;
        info.offPlan[id] = {
          id,
          state,
          owned: state === 2,
          researched: state === 1,
          rank: node.rank,
          gateRank: gateUseful ? rank : null,
          gateUseful,
          kind: node.kind || "premium",
          extra: true,
          reason: gateUseful ? "owned-extra-gate" : "owned-extra",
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
        gate.after - 1 < gate.required;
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

  /* ---- pure UI helpers (DOM-free) ---------------------------------------
   * Policy helpers extracted from tree.js so they can be tested in Node:
   * profile names/ids, scratch/local profile selection, share-hash change
   * decisions, start-rank limits and the sidebar plan echo. They never touch
   * the DOM, localStorage or the solver; callers pass plain data in.
   */
  const PROFILE_NAME_MAX = 64;
  const PROFILE_ID_MAX = 64;
  const PROFILE_DEFAULT_ID = "default";
  const PROFILE_SHARED_ID = "shared:link";
  const PROFILE_UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

  /* Plain profile maps inherit Object.prototype. Never resolve or create a
     profile under an inherited prototype key; such ids are reserved and
     skipped when slugging a new profile name. */
  function isUnsafeProfileKey(key) {
    return (
      typeof key !== "string" ||
      !key ||
      PROFILE_UNSAFE_KEYS.has(key) ||
      Object.prototype.hasOwnProperty.call(Object.prototype, key)
    );
  }

  /* Validate a requested profile name. Returns { ok, name, error, params }
   * instead of throwing so tree.js can wrap the error with the i18n text. */
  function validateProfileName(value) {
    const name = String(value == null ? "" : value).trim();
    if (!name) return { ok: false, name, error: "err.nameRequired", params: null };
    if (name.length > PROFILE_NAME_MAX) {
      return { ok: false, name, error: "err.nameTooLong", params: null };
    }
    if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) {
      return { ok: false, name, error: "err.nameControl", params: null };
    }
    return { ok: true, name, error: null, params: null };
  }

  function profileSlug(name) {
    const normalized = String(name || "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    const slug = normalized
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^[._-]+|[._-]+$/g, "")
      .slice(0, 48);
    return slug || "profile";
  }

  /* Display names stay distinguishable in the profile select/list: a
   * duplicate gets a numeric suffix ("(2)", "(3)", …) instead of exposing
   * the internal id slug. options.suffix(n) lets tree.js use its i18n text. */
  function uniqueProfileDisplayName(base, taken, options) {
    const suffixFor =
      options && typeof options.suffix === "function" ? options.suffix : (n) => ` (${n})`;
    const fallback = String(base == null ? "" : base).trim().slice(0, PROFILE_NAME_MAX);
    const names = new Set((taken || []).map((name) => String(name || "").toLowerCase()));
    if (!names.has(fallback.toLowerCase())) return fallback;
    let suffix = 2;
    while (true) {
      const marker = String(suffixFor(suffix));
      const room = Math.max(0, PROFILE_NAME_MAX - marker.length);
      const candidate = `${fallback.slice(0, room).trimEnd()}${marker}`;
      if (!names.has(candidate.toLowerCase())) return candidate;
      suffix += 1;
    }
  }

  /* A locally created/restored profile id: slug of the name, never the
   * reserved "default" id, never the reserved scratch prefix, never an
   * existing profile id. */
  function uniqueProfileId(profiles, name) {
    const map = profiles && typeof profiles === "object" ? profiles : {};
    const base = profileSlug(name);
    let candidate = base.slice(0, PROFILE_ID_MAX);
    let suffix = 2;
    while (
      candidate === PROFILE_DEFAULT_ID ||
      candidate === PROFILE_SHARED_ID ||
      candidate.startsWith(PROFILE_SHARED_ID) ||
      isUnsafeProfileKey(candidate) ||
      Object.hasOwn(map, candidate)
    ) {
      candidate = `${base}-${suffix}`.slice(0, PROFILE_ID_MAX);
      suffix += 1;
    }
    return candidate;
  }

  function isScratchProfile(id, entry) {
    return id === PROFILE_SHARED_ID || !!(entry && entry.scratch === true);
  }

  /* The stored active local profile, never a scratch share view. savedId is
   * the optional per-tab/profile preference id from localStorage. */
  function activeLocalProfileId(store, savedId) {
    const profiles =
      store && store.profiles && typeof store.profiles === "object" ? store.profiles : {};
    let id = (store && store.active) || PROFILE_DEFAULT_ID;
    if (
      typeof savedId === "string" &&
      !isUnsafeProfileKey(savedId) &&
      Object.hasOwn(profiles, savedId) &&
      profiles[savedId]
    ) {
      id = savedId;
    }
    if (
      isUnsafeProfileKey(id) ||
      !Object.hasOwn(profiles, id) ||
      !profiles[id] ||
      isScratchProfile(id, profiles[id])
    ) {
      id = PROFILE_DEFAULT_ID;
      for (const [candidate, entry] of Object.entries(profiles)) {
        if (isUnsafeProfileKey(candidate)) continue;
        if (!isScratchProfile(candidate, entry)) {
          id = candidate;
          break;
        }
      }
    }
    return id;
  }

  /* What should applyHashChange() do after a share hash arrives/changes?
   * "apply-share": valid decoded payload applied; "ignore": no share view
   * active and nothing unsaved; "restore-local-clear-hash": drop an unusable
   * hash and return to the stored local profile; "restore-local": Back/removed
   * hash while the share view was active. */
  function hashChangeAction(input) {
    const info = input || {};
    if (info.hasParam && info.hasPayload && info.applied) return "apply-share";
    if (!info.currentScratch && !info.unsaved) return "ignore";
    return info.hasParam ? "restore-local-clear-hash" : "restore-local";
  }

  /* Start-rank options for one tree. ranks = researchable ranks present in the
   * tree payload (sorted by caller or here), nodeRanks = id -> rank lookup
   * (Map or object), targetIds = open/owned targets, status = level map. Ranks
   * at or above the highest open researchable target are ignored by the
   * solver, so they are not offered; an ignored stored value resets to the
   * tree's first rank instead of being persisted (e.g. r=9 for a rank-IX
   * target). Ranks without vehicles (e.g. Israel starts at IV) never appear. */
  function startRankState(ranks, nodeRanks, targetIds, status) {
    const values = [];
    for (const raw of ranks || []) {
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 1) continue;
      const rank = Math.trunc(n);
      if (!values.includes(rank)) values.push(rank);
    }
    values.sort((a, b) => a - b);
    const existing = values.length ? values : [1];
    const first = existing[0];
    const lookup = (id) => {
      if (!nodeRanks) return null;
      if (typeof nodeRanks.get === "function") return nodeRanks.get(id);
      if (typeof nodeRanks === "function") return nodeRanks(id);
      return nodeRanks[id];
    };
    let highestOpen = 0;
    for (const id of targetIds || []) {
      const rawRank = lookup(id);
      const rank = Number(rawRank);
      if (!Number.isFinite(rank) || rank < 1) continue;
      const level = status && status[id] != null ? status[id] : 0;
      if (level < 2) highestOpen = Math.max(highestOpen, Math.trunc(rank));
    }
    const choices =
      highestOpen > 0
        ? existing.filter((rank) => rank === first || rank < highestOpen)
        : existing;
    return {
      ranks: existing,
      first,
      highestOpen,
      choices: choices.length ? choices : [first],
    };
  }

  function normalizeStartRank(value, state) {
    const info = state || {};
    const ranks =
      Array.isArray(info.ranks) && info.ranks.length
        ? info.ranks.slice().sort((a, b) => a - b)
        : [1];
    const first = ranks[0];
    const highestOpen = Number(info.highestOpen) || 0;
    const choices =
      Array.isArray(info.choices) && info.choices.length
        ? info.choices
        : highestOpen > 0
          ? ranks.filter((rank) => rank === first || rank < highestOpen)
          : ranks;
    const rank = Number(value);
    const wanted = Number.isFinite(rank) ? Math.max(1, Math.trunc(rank)) : first;
    if (highestOpen > 0) {
      if (wanted <= first) return first;
      if (choices.includes(wanted)) return wanted;
      /* A start rank at or above the highest open target is ignored by the
       * solver: reset to the classic full-tree rank instead of persisting it. */
      if (wanted >= highestOpen) return first;
      return choices.find((candidate) => candidate >= wanted) || first;
    }
    /* No open researchable target: preserve a stored existing rank (imported
     * share/profile round-trips) but still snap it to a rank that exists. */
    return ranks.find((candidate) => candidate >= wanted) || ranks[ranks.length - 1];
  }

  /* Numeric values for the compact sidebar plan echo. error/invalid solves
   * report ok:false so the caller can print its dash placeholder; an owned
   * target has no remaining vehicles/costs; a pending direct-extra target has
   * plan.length 1 and zero RP/SL (it is still one pending vehicle). */
  function planSummaryMetrics(result, options) {
    const crew = !!(options && options.crew);
    const ok = !!(result && !result.error);
    if (!ok) {
      return {
        ok: false,
        owned: false,
        vehicles: null,
        gatesMet: null,
        gatesRequired: null,
        rp: null,
        sl: null,
        train: null,
      };
    }
    const owned = !!result.alreadyOwned;
    const total = result.total && typeof result.total === "object" ? result.total : {};
    const train = Number(total.train) || 0;
    return {
      ok: true,
      owned,
      vehicles: owned ? 0 : Array.isArray(result.plan) ? result.plan.length : 0,
      gatesMet: Number(result.gatesMet) || 0,
      gatesRequired: Number(result.gatesRequired) || 0,
      rp: owned ? 0 : Number(total.rp) || 0,
      sl: owned ? 0 : (Number(total.sl) || 0) + (crew ? train : 0),
      train,
    };
  }

  function create(data) {
    if (!data || !Array.isArray(data.segments)) {
      throw new Error("tree data missing (segments expected)");
    }

    const rawNodes = data.segments.flatMap((raw) => [
      ...(Array.isArray(raw.main) ? raw.main : []),
      ...(Array.isArray(raw.optional) ? raw.optional : []),
    ]);
    const maxRank = Math.max(
      1,
      ...rawNodes.map((n) => (Number.isFinite(Number(n.rank)) ? Number(n.rank) : 0))
    );
    /* Ranks that actually contain researchable vehicles.  A tree may start
     * above rank I (the Israeli trees start at IV); the UI uses this list for
     * the start-rank select instead of assuming I..maxRank. */
    const ranks = [...new Set(rawNodes.map((n) => Number(n.rank)).filter((r) => r >= 1))].sort(
      (a, b) => a - b
    );
    const gateRanks = Math.min(
      Array.isArray(data.rankRequirements) ? data.rankRequirements.length : 0,
      Math.max(0, maxRank - 1)
    );

    const rawById = new Map();
    for (const raw of data.segments) {
      for (const n of [...(Array.isArray(raw.main) ? raw.main : []), ...(Array.isArray(raw.optional) ? raw.optional : [])]) {
        if (n && typeof n.id === "string") rawById.set(n.id, n);
      }
    }
    const segments = data.segments.map((raw, si) => {
      const main = raw.main.map((n, i) => ({
        ...n,
        _seg: si,
        _line: raw.line,
        _kind: "main",
        _mainIndex: i,
        _order: i * 100,
        _parentIndex: null,
      }));
      const optional = raw.optional.map((n, i) => ({
        ...n,
        _seg: si,
        _line: raw.line,
        _kind: "optional",
        _optIndex: i,
        _order: n.parent * 100 + 50 + i,
        _parentIndex: n.parent,
      }));
      const seg = { index: si, line: raw.line, main, optional, nodes: [...main, ...optional] };
      const declaredPrereq = (node) => {
        const rawNode = rawById.get(node.id);
        return rawNode && Array.isArray(rawNode.prereq)
          ? rawNode.prereq.filter((id) => typeof id === "string" && id && id !== node.id)
          : [];
      };
      for (let i = 0; i < main.length; i++) {
        main[i].prereq = i > 0 ? [main[i - 1].id] : [];
        for (const parentId of declaredPrereq(main[i])) {
          if (!main[i].prereq.includes(parentId)) main[i].prereq.push(parentId);
        }
      }
      for (const n of optional) {
        n.prereq = [main[n._parentIndex].id];
        for (const parentId of declaredPrereq(n)) {
          if (!n.prereq.includes(parentId)) n.prereq.push(parentId);
        }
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

    /* Prerequisite references and cycles.  The positional chain is acyclic by
     * construction; only the payload ``prereq`` entries can close a cycle. */
    for (const n of nodes) {
      for (const parentId of n.prereq) {
        if (!byId.has(parentId)) {
          throw new Error(`tree data: ${n.id} requires unknown node ${parentId}`);
        }
      }
    }
    {
      const state = new Map();
      const visit = (id, path) => {
        const mark = state.get(id);
        if (mark === 2) return;
        if (mark === 1) {
          const start = path.indexOf(id);
          const cycle = (start >= 0 ? path.slice(start) : path.slice()).concat(id);
          throw new Error(`tree data prerequisite cycle: ${cycle.join(" -> ")}`);
        }
        state.set(id, 1);
        path.push(id);
        for (const parentId of byId.get(id).prereq) visit(parentId, path);
        path.pop();
        state.set(id, 2);
      };
      for (const n of nodes) visit(n.id, []);
    }

    for (const seg of segments) {
      seg._cross = seg.nodes.some((n) =>
        n.prereq.some((p) => {
          const parent = byId.get(p);
          return parent && parent._seg !== seg.index;
        })
      );
    }

    /* Premium/event/squadron vehicles: no prerequisites, no RP. They sit in
     * the right-hand column on their rank row; owning is counted separately
     * for the rank gates (extras never enter the RP plan). */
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

    /* Group the extras for the right-hand column: one bucket per known rank
     * (including ranks above the highest researchable rank) plus a separate
     * null-rank bucket that is never placed in a tier row. Sorted by shop
     * rank position, then name. */
    function extrasByRankColumn() {
      const collator = new Intl.Collator("en");
      const byRank = new Map();
      for (const n of extras) {
        const key = n.rank == null ? null : n.rank;
        if (!byRank.has(key)) byRank.set(key, []);
        byRank.get(key).push(n);
      }
      for (const list of byRank.values()) {
        list.sort((a, b) => a._rankPos - b._rankPos || collator.compare(a.name, b.name));
      }
      const columns = [];
      const rankSet = new Set(ranks);
      for (const r of [...new Set(extras.map((n) => n.rank).filter((r) => r != null))].sort((a, b) => a - b)) {
        rankSet.add(r);
      }
      for (const r of [...rankSet].sort((a, b) => a - b)) columns.push({ rank: r, extras: byRank.get(r) || [] });
      return { ranks: columns, withoutRank: byRank.get(null) || [] };
    }

    /* Same id map, now including the extras so UI lookups and target
     * resolution find every vehicle of the tree group. */
    const researchableCount = nodes.length;
    for (const n of extras) {
      nodes.push(n);
      byId.set(n.id, n);
    }
    const dependents = new Map(nodes.filter((n) => !n._extra).map((n) => [n.id, []]));
    for (const n of nodes) {
      for (const p of n.prereq) dependents.get(p).push(n.id);
    }

    const rankRequirements = (data.rankRequirements || []).slice(0, gateRanks);

    /* Gate requirement for a solve that starts from a later rank.
     *
     * options.startRank (1..maxRank, default 1): the rank the player wants to
     * begin at. Ranks below it are treated as already finished, exactly as if
     * the player owned every vehicle of the shorter chains there: their rank
     * gates are not part of the remaining plan and their researchable
     * vehicles are not bought a second time. The option is only honoured when
     * there is still work above it - starting at rank IX for a rank IX target
     * leaves no plan and is ignored, so the classic "from the beginning" solve
     * is never replaced by an empty one. Only the gates change: target paths
     * and the solver itself are untouched (a target card still lists its full
     * predecessor chain as path, and those vehicles stay part of the rest
     * cost - the start rank makes the remaining gates cheaper, it does not
     * claim vehicles as owned). */
    function startRankApplies(startRank, maxOpenRank) {
      const start = Number(startRank);
      if (!Number.isFinite(start) || start <= 1 || start > maxRank) return false;
      return maxOpenRank > start;
    }

    /* Starting at rank N means every gate below N is already open: disable
     * all of them, not only the last one. Index i is the gate between rank
     * i+1 and i+2, so 0..startRank-2 covers every gate below startRank. */
    function applyStartRank(req, startRank) {
      if (!startRankApplies(startRank, req.maxOpenRank)) return req;
      const count = Math.min(Math.max(0, Number(startRank) - 1), req.length);
      for (let index = 0; index < count; index += 1) req[index] = 0;
      return req;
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
      /* Deterministic worklist propagation: each raised node pushes its
       * prerequisites until the whole prefix closure is owned/researched.
       * No fixed pass cap, so arbitrarily deep lines normalize completely. */
      const queue = [];
      for (const n of nodes) {
        if (!n._extra && (next[n.id] || 0) > 0) queue.push(n.id);
      }
      let head = 0;
      while (head < queue.length) {
        const id = queue[head++];
        const childLevel = next[id] || 0;
        if (!childLevel) continue;
        const node = byId.get(id);
        if (!node || node._extra) continue;
        for (const parentId of node.prereq || []) {
          if (childLevel > (next[parentId] || 0)) {
            next[parentId] = childLevel;
            queue.push(parentId);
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
     * gates stay exactly as before and are solved from these arrays. An owned
     * premium/event/squadron vehicle fills exactly one slot of its own rank's
     * gate; the combined count is ``gateCountByRank`` below.
     *
     * ``ownedByRank`` counts every purchased vehicle of the tree group,
     * researchable plus premium/event/squadron. The UI's gate overview uses
     * possession (ownedByRank) against the same requirement.
     *
     * ``gateCountByRank`` is the gate-relevant count: researchable bought plus
     * owned extras that still fill an open slot of that rank. Extras never
     * count beyond the requirement and never for a slot that bought
     * researchable vehicles already fill, so ``gateCountByRank`` equals
     * ``bought`` plus ``extraGateByRank``.
     *
     * ``gateThreshold`` is the first rank that has a gate (typically 2:
     * research opens after the previous rank). An owned extra at rank 1 or in
     * a rank without a gate never changes a gate; ``rank == null`` extras are
     * never counted. */
    function stats(status) {
      return computeStatsFromNormalized(normalizeStatus(status));
    }

    function computeStatsFromNormalized(s) {
      const bought = Array(maxRank).fill(0);
      const researched = Array(maxRank).fill(0);
      const ownedByRank = Array(maxRank).fill(0);
      const extrasByRank = Array(maxRank).fill(0);
      const extraGateByRank = Array(maxRank).fill(0);
      const gateCountByRank = Array(maxRank).fill(0);
      let owned = 0;
      let researchedCount = 0;
      let extraOwned = 0;
      let extraWithoutRank = 0;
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
      let gateThreshold = 1;
      for (let r = 1; r <= gateRanks; r++) {
        if ((rankRequirements[r - 1] || 0) > 0) {
          gateThreshold = r;
          break;
        }
      }
      /* Gate rule, exactly: every owned extra (status researched or bought,
       * the card is shown as owned) adds exactly ONE vehicle to the gate of
       * its own rank. Kind, price and subtype never weight it; one vehicle
       * counts once; an extra without a rank counts for no rank at all. */
      for (const n of extras) {
        if (!(s[n.id] || 0)) continue;
        extraOwned += 1;
        if (n.rank == null) {
          extraWithoutRank += 1;
          continue;
        }
        /* Extras above the highest researchable rank have no gate and no
         * entry in the 1..maxRank gate arrays; ownedByRank/extrasByRank stay
         * bounded and the UI still renders the extra via
         * extrasByRankColumn(). */
        if (n.rank < 1 || n.rank > maxRank) continue;
        extrasByRank[n.rank - 1] += 1;
        ownedByRank[n.rank - 1] += 1;
      }
      for (let r = 1; r <= maxRank; r++) {
        const required = r <= gateRanks ? rankRequirements[r - 1] || 0 : 0;
        const gateActive = r >= gateThreshold && required > 0;
        /* gate(R) = bought researchable of R + owned extras of R, capped at
         * needBuy(R): extras beyond the requirement add nothing, and a
         * rank without a gate is never changed by extras. */
        const extra = gateActive ? Math.max(0, Math.min(extrasByRank[r - 1], required - bought[r - 1])) : 0;
        extraGateByRank[r - 1] = extra;
        gateCountByRank[r - 1] = Math.min(required, bought[r - 1] + extra);
      }
      return {
        status: s,
        bought,
        researched,
        owned,
        researchedCount,
        ownedByRank,
        extrasByRank,
        extraGateByRank,
        gateCountByRank,
        gateThreshold,
        extraOwned,
        extraWithoutRank,
        /* RP-tree nodes only (extras are reported by extraTotal). */
        researchable: researchableCount,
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
      /* Lexicographic objective order: for minimum SL a lower SL dominates
       * regardless of RP (and vice versa for minimum RP); equal primary
       * values are decided by the secondary resource, then crew cost. */
      if (objective === "sl") {
        if (a.sl !== b.sl) return a.sl < b.sl;
        if (a.rp !== b.rp) return a.rp < b.rp;
      } else {
        if (a.rp !== b.rp) return a.rp < b.rp;
        if (a.sl !== b.sl) return a.sl < b.sl;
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

    function emptyByRank() {
      const out = [];
      for (let r = 1; r <= maxRank; r++) {
        out.push({ rank: r, count: 0, rp: 0, sl: 0, train: 0, names: [] });
      }
      return out;
    }

    /* Gate tiles.
     *
     * ``fixed`` is stats().gateCountByRank: the gate of each rank as covered
     * by the current state, i.e. the researchable part (researched/planned
     * vehicles) plus the owned extras of that rank, capped at the
     * requirement. ``extraCover`` is stats().extraGateByRank, the part of
     * that count which comes from owned extras.
     *
     * The gate rule, exactly: every owned extra counts as ONE vehicle of its
     * own rank; nothing is weighted by kind or price and no vehicle is ever
     * counted twice. gate(R) = researchable of R + owned extras of R >=
     * needBuy(R). One owned extra in rank VII therefore shows 1/5 on a
     * five-gate, three extras show 3/5.
     *
     * current = fixed (extras included once); bought = researchable part;
     * extra = owned extras inside current; after = current + plan;
     * needBuy = still missing after the plan. */
    function gateStatus(req, fixed, byRank, extraCover) {
      const gates = [];
      for (let r = 1; r <= gateRanks; r++) {
        const required = req[r - 1] || 0;
        const planned = byRank && byRank[r - 1] ? byRank[r - 1].count : 0;
        const covered = Math.min(required, fixed[r - 1] || 0);
        const available = extraCover && extraCover[r - 1] ? extraCover[r - 1] : 0;
        /* An extra is one vehicle: it only fills a slot the researchable part
         * leaves open and never more slots than the requirement. */
        const extra = Math.max(0, Math.min(available, covered));
        const bought = Math.max(0, covered - extra);
        const current = Math.min(required, bought + extra);
        const added = planned;
        const after = current + added;
        gates.push({
          rank: r,
          required,
          current,
          bought,
          extra,
          extrasOwned: available,
          added,
          after,
          needBuy: Math.max(0, required - after),
          met: required === 0 || after >= required,
        });
      }
      return gates;
    }
    /* Cross-line prerequisites: the positional chain plus the payload
     * ``prereq`` entries.  requirementFor() returns the minimal main prefix
     * length per segment and the optional nodes that must be planned to
     * include a node and all its ancestors. */
    const requirementMemo = new Map();
    function requirementFor(id) {
      if (requirementMemo.has(id)) return requirementMemo.get(id);
      const node = byId.get(id);
      const out = { prefix: new Map(), optional: new Set() };
      if (!node || node._extra) {
        requirementMemo.set(id, out);
        return out;
      }
      if (node._kind === "main") {
        out.prefix.set(node._seg, node._mainIndex + 1);
      } else {
        out.prefix.set(node._seg, node._parentIndex + 1);
        out.optional.add(node.id);
      }
      for (const parentId of node.prereq) {
        const parentReq = requirementFor(parentId);
        for (const [segIndex, length] of parentReq.prefix) {
          if (length > (out.prefix.get(segIndex) || 0)) out.prefix.set(segIndex, length);
        }
        for (const optionalId of parentReq.optional) out.optional.add(optionalId);
      }
      requirementMemo.set(id, out);
      return out;
    }

    function guaranteedFrom(req) {
      const ids = new Set();
      for (const [segIndex, length] of req.prefix) {
        const seg = segments[segIndex];
        if (!seg) continue;
        for (let i = 0; i < Math.min(length, seg.main.length); i++) ids.add(seg.main[i].id);
      }
      for (const id of req.optional) ids.add(id);
      return ids;
    }

    /* Segments that are the target of a cross-line prerequisite.  Their main
     * prefix length couples the branches: choosing a longer prefix unlocks
     * more cross-line nodes.  The helicopter data has one such anchor (the
     * main line); the enumeration keeps the solver exact if a tree ever grows
     * a second one. */
    const crossEdges = [];
    for (const node of nodes) {
      if (node._extra) continue;
      for (const parentId of node.prereq) {
        const parent = byId.get(parentId);
        if (parent && parent._seg !== node._seg) crossEdges.push({ node, parent });
      }
    }
    const anchorSegments = [...new Set(crossEdges.map((edge) => edge.parent._seg))].sort(
      (a, b) => a - b
    );

    function anchorCovered(node, anchorPrefix, forcedOptional) {
      if (!node) return false;
      const length = anchorPrefix.get(node._seg);
      if (node._kind === "main") return (length || 0) > node._mainIndex;
      return forcedOptional.has(node.id);
    }

    function anchorCandidates(target, targetReq, status) {
      let combos = [new Map()];
      for (const segIndex of anchorSegments) {
        const seg = segments[segIndex];
        const bought = boughtPrefix(seg, status);
        let minimum = Math.max(bought, targetReq.prefix.get(segIndex) || 0);
        if (target && target._seg === segIndex) {
          const own = target._kind === "main" ? target._mainIndex + 1 : target._parentIndex + 1;
          minimum = Math.max(minimum, own);
        }
        const values = [];
        for (let length = minimum; length <= seg.main.length; length++) values.push(length);
        if (!values.length) values.push(Math.min(minimum, seg.main.length));
        const next = [];
        for (const base of combos) {
          for (const length of values) {
            const copy = new Map(base);
            copy.set(segIndex, length);
            next.push(copy);
          }
        }
        combos = next;
        if (combos.length > 512) {
          /* Defensive cap: a pathological tree with many anchors falls back
           * to the first 512 prefix combinations.  The option filter still
           * keeps every returned plan closed. */
          combos = combos.slice(0, 512);
          break;
        }
      }
      return combos;
    }

    /* Every prerequisite of every included node must be part of this plan:
     * earlier in the same segment, guaranteed by the target closure, or
     * covered by the anchor prefix.  This keeps the rank-count DP valid even
     * with cross-line edges. */
    function optionClosed(items, seg, constraints, status) {
      const included = new Set(items.map((it) => it.id));
      for (const item of items) {
        for (const parentId of item.node.prereq) {
          if (included.has(parentId)) continue;
          if ((status[parentId] || 0) === 2) continue;
          if (constraints.guaranteed.has(parentId)) continue;
          const parent = byId.get(parentId);
          if (
            parent &&
            parent._seg !== seg.index &&
            anchorCovered(parent, constraints.anchorPrefix, constraints.forcedOptional)
          ) {
            continue;
          }
          return false;
        }
      }
      return true;
    }

    function segmentOptions(seg, target, req, status, objective, constraints) {
      const b = boughtPrefix(seg, status);
      const isTargetSeg = target && target._seg === seg.index;
      const minPrefix = constraints.minPrefix.get(seg.index) || 0;
      const anchorPrefix = constraints.anchorPrefix.get(seg.index) || 0;
      const forcedOptional = constraints.forcedOptional;
      let minimum = Math.max(b, minPrefix, anchorPrefix);
      for (const optionalId of forcedOptional) {
        const optional = byId.get(optionalId);
        if (optional && optional._seg === seg.index) {
          minimum = Math.max(minimum, optional._parentIndex + 1);
        }
      }
      let lengths = [];
      if (isTargetSeg) {
        if (target._kind === "main") {
          const L = Math.max(minimum, target._mainIndex + 1);
          if (L >= b) lengths = [L];
        } else {
          const L = Math.max(minimum, target._parentIndex + 1);
          if (L <= seg.main.length) lengths = [L];
        }
      } else {
        for (let L = minimum; L <= seg.main.length; L++) lengths.push(L);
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
        const forcedBits = [];
        for (let j = 0; j < eligible.length; j++) {
          if (forcedOptional.has(eligible[j].id)) forcedBits.push(j);
        }

        /* One entry per subset of the optional children, together with the
         * main-chain prefix up to L. */
        const n = eligible.length;
        if (n > 20) {
          /* Defensive limit: an option explosion here would freeze the page. */
          throw new Error(`segment ${seg.index}: too many optional children (${n})`);
        }
        for (let mask = 0; mask < 1 << n; mask++) {
          if (targetBit >= 0 && !(mask & (1 << targetBit))) continue;
          if (forcedBits.some((bit) => !(mask & (1 << bit)))) continue;
          const items = mainItems.slice();
          const counts = Array(maxRank).fill(0);
          let rp = 0;
          let sl = 0;
          let train = 0;
          for (const it of mainItems) {
            counts[it.node.rank - 1] += 1;
            rp += it.rp;
            sl += it.sl;
            train += it.train;
          }
          for (let j = 0; j < n; j++) {
            if (!(mask & (1 << j))) continue;
            const it = eligible[j];
            items.push(it);
            counts[it.node.rank - 1] += 1;
            rp += it.rp;
            sl += it.sl;
            train += it.train;
          }
          if (seg._cross && !optionClosed(items, seg, constraints, status)) continue;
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
      const kept = [...byCounts.values()];
      /* Ranks this option actually advances inside the gate state.  The DP
       * only touches these digits instead of re-encoding all eight ranks per
       * transition; ranks outside gateRanks never enter the state. */
      for (const opt of kept) {
        const active = [];
        for (let i = 0; i < gateRanks; i++) {
          if (opt.counts[i]) active.push(i, opt.counts[i]);
        }
        opt.active = active;
      }
      return kept;
    }

    function planWithConstraints(
      target,
      status,
      objective,
      req,
      fixed,
      extraCover,
      targetPath,
      constraints,
      optionsCache
    ) {
      const optionsBySegment = segments.map((seg) => {
        const isTargetSeg = target && target._seg === seg.index;
        const cacheable = !isTargetSeg && optionsCache && !seg._cross;
        if (cacheable) {
          const cached = optionsCache.get(seg.index);
          if (cached) return cached;
        }
        let options = segmentOptions(
          seg,
          isTargetSeg ? target : cacheable ? null : target,
          req,
          status,
          objective,
          cacheable
            ? { minPrefix: new Map(), forcedOptional: new Set(), anchorPrefix: new Map(), guaranteed: new Set() }
            : constraints
        );
        if (!isTargetSeg) {
          const empty = options.filter((o) => o.counts.every((c) => c === 0));
          if (empty.length) {
            const best = empty.reduce((a, b) => (better(a, b, objective) ? a : b));
            options = options.filter((o) => !o.counts.every((c) => c === 0));
            options.push(best);
          }
        }
        const pruned = pruneOptions(options, objective);
        if (cacheable) optionsCache.set(seg.index, pruned);
        return pruned;
      });

      const order = optionsBySegment
        .map((options, index) => ({ index, size: options.length }))
        /* Larger option sets first: the reachable state space stays much
           smaller and the same DP finishes several times faster (checked
           against the reference results in the test suite). */
        .sort((a, b) => b.size - a.size || a.index - b.index)
        .map((item) => item.index);
      /* Sparse layered DP: only reachable rank-count states are stored.  The
       * previous dense version allocated two buffers of req[0..7]+1 states
       * (2,074,464 for USA Aviation, ~111 MiB) although a solve only ever
       * visits a few thousand.  Each layer keeps the back-pointer of the
       * winning transition; only the current layer's values are held, so the
       * result and the tie-breaking order stay identical (same state order,
       * same strict betterValues comparison). */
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

      let curStates = [startState];
      let curRp = [0];
      let curSl = [0];
      let curTrain = [0];
      let curCount = [0];
      const layers = [];
      const counts = new Uint8Array(gateRanks);
      const nextIndex = new Int32Array(maxStates);
      nextIndex.fill(-1);

      const radices = new Int32Array(gateRanks);
      for (let i = 0; i < gateRanks; i++) radices[i] = req[i] + 1;
      for (let step = 0; step < order.length; step++) {
        const si = order[step];
        const options = optionsBySegment[si];
        const optCount = options.length;
        const optActive = options.map((o) => o.active);
        const optRp = options.map((o) => o.rp);
        const optSl = options.map((o) => o.sl);
        const optTrain = options.map((o) => o.train);
        const optCountV = options.map((o) => o.count);
        const nextStates = [];
        const nextRp = [];
        const nextSl = [];
        const nextTrain = [];
        const nextCount = [];
        const parentIdx = [];
        const parentOpt = [];
        const touched = [];
        for (let ci = 0; ci < curStates.length; ci++) {
          const state = curStates[ci];
          const baseRp = curRp[ci];
          const baseSl = curSl[ci];
          const baseTrain = curTrain[ci];
          const baseCount = curCount[ci];
          let rem = state;
          for (let i = 0; i < gateRanks; i++) {
            const radix = radices[i];
            const c = rem % radix;
            counts[i] = c;
            rem = (rem - c) / radix;
          }
          for (let oi = 0; oi < optCount; oi++) {
            let ns = state;
            const active = optActive[oi];
            for (let ai = 0; ai < active.length; ai += 2) {
              const i = active[ai];
              const before = counts[i];
              let c = before + active[ai + 1];
              if (c > req[i]) c = req[i];
              ns += (c - before) * mult[i];
            }
            const nrp = baseRp + optRp[oi];
            const nsl = baseSl + optSl[oi];
            const ntrain = baseTrain + optTrain[oi];
            const ncount = baseCount + optCountV[oi];
            const existing = nextIndex[ns];
            if (existing === -1) {
              nextIndex[ns] = nextStates.length;
              touched.push(ns);
              nextStates.push(ns);
              nextRp.push(nrp);
              nextSl.push(nsl);
              nextTrain.push(ntrain);
              nextCount.push(ncount);
              parentIdx.push(ci);
              parentOpt.push(oi);
            } else if (
              betterValues(
                nrp,
                nsl,
                ntrain,
                ncount,
                nextRp[existing],
                nextSl[existing],
                nextTrain[existing],
                nextCount[existing],
                objective
              )
            ) {
              nextRp[existing] = nrp;
              nextSl[existing] = nsl;
              nextTrain[existing] = ntrain;
              nextCount[existing] = ncount;
              parentIdx[existing] = ci;
              parentOpt[existing] = oi;
            }
          }
        }
        layers.push({ parentIdx, parentOpt });
        for (const ns of touched) nextIndex[ns] = -1;
        curStates = nextStates;
        curRp = nextRp;
        curSl = nextSl;
        curTrain = nextTrain;
        curCount = nextCount;
      }

      let key = 0;
      if (layers.length) {
        key = curStates.indexOf(goal);
        if (key < 0) return { error: "no-plan" };
      } else if (startState !== goal) {
        return { error: "no-plan" };
      }

      const chosen = [];
      for (let step = order.length - 1; step >= 0; step--) {
        const layer = layers[step];
        const oi = layer.parentOpt[key];
        if (oi === undefined) {
          return { error: "no-plan" };
        }
        const opt = optionsBySegment[order[step]][oi];
        chosen.push({ segIndex: opt.segIndex, opt });
        key = layer.parentIdx[key];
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
          (a.node._order || 0) - (b.node._order || 0)
      );
      for (const e of plan) {
        e.onPath = targetPath.has(e.id);
        e.isGate = !e.onPath;
      }

      const gates = gateStatus(req, fixed, byRank, extraCover);
      const gatesRequired = req.filter((r) => r > 0).length;
      const gatesMet = gates.filter((g) => g.required > 0 && g.after >= g.required).length;

      return {
        total,
        selected: [...selected],
        plan,
        byRank,
        gates,
        gatesRequired,
        gatesMet,
        chosen,
      };
    }

    /* Result cache per (normalized status, target, objective, start rank).
     * The sparse DP is the expensive part; adding/removing targets, toggling
     * the objective or re-rendering with the same state reuses the cached
     * single-target result. Returned values are cloned (plan entries are
     * mutated when solveMany merges several plans) so callers can never
     * corrupt the cache. A state change produces a new status signature and
     * therefore fresh entries; nothing is reused across changed states. */
    const solveCache = new Map();
    const SOLVE_CACHE_LIMIT = 192;
    function statusSignature(status) {
      const keys = Object.keys(status || {}).sort();
      let out = "";
      for (const id of keys) out += `${id}:${status[id]};`;
      return out;
    }
    function cloneSolveResult(result) {
      if (!result || typeof result !== "object") return result;
      const copy = { ...result };
      if (result.status && typeof result.status === "object") copy.status = { ...result.status };
      if (Array.isArray(result.req)) copy.req = result.req.slice();
      if (Array.isArray(result.fixed)) copy.fixed = result.fixed.slice();
      if (Array.isArray(result.extraCover)) copy.extraCover = result.extraCover.slice();
      if (Array.isArray(result.plan)) copy.plan = result.plan.map((entry) => ({ ...entry }));
      if (Array.isArray(result.selected)) copy.selected = result.selected.slice();
      if (Array.isArray(result.gates)) copy.gates = result.gates.map((gate) => ({ ...gate }));
      if (Array.isArray(result.byRank)) {
        copy.byRank = result.byRank.map((rank) => ({
          ...rank,
          names: Array.isArray(rank.names) ? rank.names.slice() : rank.names,
        }));
      }
      if (result.targetPath instanceof Set) copy.targetPath = new Set(result.targetPath);
      if (Array.isArray(result.chosen)) copy.chosen = result.chosen.map((entry) => ({ ...entry }));
      return copy;
    }
    function cacheSolveGet(key) {
      if (!solveCache.has(key)) return null;
      const value = solveCache.get(key);
      solveCache.delete(key);
      solveCache.set(key, value);
      return cloneSolveResult(value);
    }
    function cacheSolveSet(key, result) {
      if (solveCache.size >= SOLVE_CACHE_LIMIT) {
        const oldest = solveCache.keys().next().value;
        solveCache.delete(oldest);
      }
      solveCache.set(key, result);
    }

    function solveNormalized(status, target, objective, startRank, nowStats, optionsCache) {
      if (!target) {
        return { error: "unknown-target", target: null, status };
      }
      /* Premium/event/squadron targets are direct: no RP, no predecessor
       * chain and no rank gate. The plan either names the vehicle (not owned
       * yet) or is a zero plan (already owned). */
      if (extraById.has(target.id)) {
        const owned = (status[target.id] || 0) > 0;
        const now = nowStats;
        const fixed = now.gateCountByRank.slice(0, gateRanks);
        const gates = gateStatus([], fixed, null, now.extraGateByRank);
        return {
          target,
          alreadyOwned: owned,
          direct: true,
          extra: true,
          objective,
          status,
          req: [],
          fixed,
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

      const now = nowStats;
      const targetLevel = status[target.id] || 0;
      const req = rankRequirements.slice(0, gateRanks);
      /* A gate counts opened/planned vehicles, not bought ones (see
       * solveMany); only the researchable trees below the target matter, and
       * an owned extra makes the solver skip researchable vehicles there. */
      for (let i = target.rank - 1; i < gateRanks; i++) req[i] = 0;
      req.maxOpenRank = target.rank;
      applyStartRank(req, startRank);
      /* Owned extras of a rank count for that rank's gate: they reduce the
       * researchable purchases the solver still has to plan. */
      const fixed = now.gateCountByRank.slice(0, gateRanks);
      const extraCover = now.extraGateByRank;
      const targetPath = ancestorsOf(target.id, true);

      if (targetLevel === 2) {
        const byRank = emptyByRank();
        const gates = gateStatus(req, fixed, byRank, extraCover);
        const gatesRequired = req.filter((r) => r > 0).length;
        const gatesMet = gates.filter((g) => g.required > 0 && g.after >= g.required).length;
        return {
          target,
          alreadyOwned: true,
          objective,
          status,
          req,
          fixed,
          extraCover,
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

      const targetReq = requirementFor(target.id);
      const guaranteed = guaranteedFrom(targetReq);
      const candidates = anchorCandidates(target, targetReq, status);
      let best = null;
      let bestKey = null;
      for (const anchorPrefix of candidates) {
        const constraints = {
          minPrefix: targetReq.prefix,
          forcedOptional: targetReq.optional,
          anchorPrefix,
          guaranteed,
        };
        const result = planWithConstraints(
          target,
          status,
          objective,
          req,
          fixed,
          extraCover,
          targetPath,
          constraints,
          optionsCache
        );
        if (result.error) continue;
        const key = {
          rp: result.total.rp,
          sl: result.total.sl,
          train: result.total.train,
          count: result.plan.length,
        };
        if (!best || better(key, bestKey, objective)) {
          best = result;
          bestKey = key;
        }
      }
      if (!best) {
        return { error: "no-plan", target, status, req, fixed, extraCover, targetPath };
      }

      return {
        target,
        alreadyOwned: false,
        objective,
        status,
        req,
        fixed,
        extraCover,
        total: best.total,
        selected: best.selected,
        plan: best.plan,
        byRank: best.byRank,
        gates: best.gates,
        gatesRequired: best.gatesRequired,
        gatesMet: best.gatesMet,
        targetPath,
        chosen: best.chosen,
      };
    }

    /* options.startRank: see gateRequirement(). Default 1 = classic solve. */
    function solve(statusInput, targetId, objective, options) {
      objective = objective === "sl" ? "sl" : "rp";
      const startRank = options && options.startRank ? options.startRank : 1;
      const status = normalizeStatus(statusInput);
      const target = nodeById(targetId);
      if (!target) {
        return { error: "unknown-target", target: null, status };
      }
      const signature = statusSignature(status);
      const key = `${signature}|${objective}|${startRank}|${target.id}`;
      const cached = cacheSolveGet(key);
      if (cached) return cached;
      const nowStats = computeStatsFromNormalized(status);
      const result = solveNormalized(status, target, objective, startRank, nowStats);
      cacheSolveSet(key, result);
      return cloneSolveResult(result);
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
     *
     * options.startRank (1..maxRank, default 1) treats the ranks below it as
     * finished (see gateRequirement()); the result names the honoured value as
     * startRank (1 when no start rank applies).
     */
    function solveMany(statusInput, targetIds, objective, solveOptions) {
      objective = objective === "sl" ? "sl" : "rp";
      const startRank = solveOptions && solveOptions.startRank ? solveOptions.startRank : 1;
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

      const statusSig = statusSignature(status);
      const nowStats = computeStatsFromNormalized(status);
      /* For trees without cross-line prerequisites the non-target segments
         have identical option sets across all targets of this call; cache
         them for the duration of the multi-target solve. */
      const optionsCache = crossEdges.length === 0 ? new Map() : null;
      const results = targets.map((target) => {
        const key = `${statusSig}|${objective}|${startRank}|${target.id}`;
        const cached = cacheSolveGet(key);
        if (cached) return cached;
        const result = solveNormalized(
          status,
          target,
          objective,
          startRank,
          nowStats,
          optionsCache
        );
        cacheSolveSet(key, result);
        return cloneSolveResult(result);
      });
      const openTargets = targets.filter(
        (target) => (status[target.id] || 0) < 2 && !extraById.has(target.id)
      );
      const maxOpenRank = openTargets.length
        ? Math.max(...openTargets.map((target) => target.rank))
        : 0;
      /* A rank gate counts opened/planned vehicles, not bought ones: research
       * starts at rank N+1, so only the ranks below the target need planning.
       * Owned extras above the target are covered by the target path itself
       * and must not shrink the plan for other ranks. With options.startRank
       * the ranks below the chosen start are treated as finished (see
       * gateRequirement). */
      const req = rankRequirements.slice(0, gateRanks);
      if (maxOpenRank > 0) {
        for (let i = maxOpenRank - 1; i < gateRanks; i++) req[i] = 0;
      } else {
        req.fill(0);
      }
      req.maxOpenRank = maxOpenRank;
      applyStartRank(req, startRank);
      const fixed = nowStats.gateCountByRank.slice(0, gateRanks);
      const extraCover = nowStats.extraGateByRank;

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
          (a.node._order || 0) - (b.node._order || 0)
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

      const gates = gateStatus(req, fixed, byRank, extraCover);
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
        extraCover,
        startRank: startRankApplies(startRank, maxOpenRank) ? Number(startRank) : 1,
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
      segments,
      nodes,
      extras,
      byId,
      isExtra,
      rankRequirements,
      normalizeStatus,
      applyStatus,
      stats,
      extrasByRankColumn,
      solve,
      solveMany,
      solveCacheSize: () => solveCache.size,
      estimateGames,
      maxRank,
      ranks,
      gateRanks,
      startRankApplies,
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
   * progress object into { treeKey: { ids, objective, startRank } }. The raw
   * start rank is kept here; tree.js normalizes it against the target tree.
   * Unknown tree keys are kept; the caller validates them against the loaded
   * tree data. */
  function payloadTargets(payload) {
    /* Null-prototype accumulator: an untrusted tree key such as "__proto__"
       must become an ordinary rejected entry, never mutate the result's
       prototype (which could inject a fallback tree). */
    const out = Object.create(null);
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
          /* Local payloads use `r`, profile exports use `startRank`. Keep the
           * raw value here; tree.js normalizes it against the target tree. */
          startRank: value.r != null ? value.r : value.startRank,
        };
      }
    }
    if (!out["sweden:aviation"] && Array.isArray(payload.targetIds) && payload.targetIds.length) {
      out["sweden:aviation"] = {
        ids: targetIdsFromValue(payload.targetIds),
        objective: payload.o === "sl" || payload.objective === "sl" ? "sl" : "rp",
        startRank: payload.r != null ? payload.r : payload.startRank,
      };
    }
    if (!out["sweden:aviation"] && typeof payload.t === "string" && payload.t) {
      out["sweden:aviation"] = {
        ids: [payload.t],
        objective: payload.o === "sl" ? "sl" : "rp",
        startRank: payload.r != null ? payload.r : payload.startRank,
      };
    }
    return out;
  }

  /* ---- share-link codec ------------------------------------------------
   *
   * Old links (v1/v2/v3) are base64url-encoded JSON. They stay readable
   * exactly as before. New links use the compact wire format 4:
   *
   *   "4." + base64url(binary payload)
   *
   * The compact form needs the loaded tree data for encoding and decoding
   * (passed as { trees }); it is still language-neutral, DOM-free, sync and
   * Node-testable. Canonical target IDs stay complete strings, while tree
   * keys use their index in the dataset. The status is stored compactly per
   * tree: researchable lines are prefix-closed, so each line needs only two
   * prefix counts (bought prefix + researched prefix); optional nodes and
   * extras use 2-bit levels. A line that is not a clean prefix falls back to
   * the legacy base64url JSON codec, so arbitrary payloads still round-trip.
   */
  const COMPACT_SHARE_PREFIX = "4.";
  const SHARE_OLD_BASE64 = /^[A-Za-z0-9_-]+$/;
  const SHARE_NEW_BASE64 = /^[A-Za-z0-9_-]+$/;
  const SHARE_MAX_VARINT = 0x3fffffff;
  const SHARE_MAX_STRING_BYTES = 4096;
  /* Legacy v1-v3 links are base64url JSON. The worst measured historical
     payload (all statuses + 128 targets) is ~92 KiB; cap generously at
     256 KiB so oversized hashes are rejected before base64 decoding or
     JSON.parse instead of burning parsing work. Compact "4." links are
     handled by their own bounded decoder and are not affected. */
  const SHARE_LEGACY_MAX_CHARS = 256 * 1024;

  function shareTreesFromOptions(options) {
    if (!options) return null;
    if (options.trees) return options.trees;
    if (typeof options === "object" && !Array.isArray(options)) return options;
    return null;
  }

  function shareEncodeUtf8(text) {
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(String(text));
    return new Uint8Array(Buffer.from(String(text), "utf8"));
  }

  function shareDecodeUtf8(bytes) {
    if (typeof TextDecoder !== "undefined") return new TextDecoder("utf-8").decode(bytes);
    return Buffer.from(bytes).toString("utf8");
  }

  function shareBytesToBase64Url(bytes) {
    if (typeof Buffer !== "undefined" && typeof Buffer.from === "function") {
      return Buffer.from(bytes)
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
    }
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function shareBase64UrlToBytes(value) {
    let text = String(value).replace(/-/g, "+").replace(/_/g, "/");
    while (text.length % 4) text += "=";
    if (typeof Buffer !== "undefined" && typeof Buffer.from === "function") {
      return new Uint8Array(Buffer.from(text, "base64"));
    }
    const bin = atob(text);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function shareWriteVarint(out, value) {
    let v = Number(value);
    if (!Number.isFinite(v) || v < 0) throw new Error("share: invalid number");
    v = Math.trunc(v);
    if (v > SHARE_MAX_VARINT) throw new Error("share: number too large");
    while (v >= 128) {
      out.push((v % 128) | 128);
      v = Math.floor(v / 128);
    }
    out.push(v);
  }

  function shareWriteString(out, value) {
    const bytes = shareEncodeUtf8(String(value == null ? "" : value));
    if (bytes.length > SHARE_MAX_STRING_BYTES) throw new Error("share: string too long");
    shareWriteVarint(out, bytes.length);
    for (let i = 0; i < bytes.length; i++) out.push(bytes[i]);
  }

  function shareReader(bytes) {
    let pos = 0;
    const fail = () => {
      throw new Error("share: invalid compact payload");
    };
    return {
      byte() {
        if (pos >= bytes.length) fail();
        return bytes[pos++];
      },
      varint() {
        let value = 0;
        let mul = 1;
        let count = 0;
        for (;;) {
          const b = this.byte();
          value += (b & 127) * mul;
          if (value > SHARE_MAX_VARINT) fail();
          if (!(b & 128)) return value;
          mul *= 128;
          if (++count > 5) fail();
        }
      },
      raw(length) {
        if (length < 0 || pos + length > bytes.length) fail();
        const out = bytes.slice(pos, pos + length);
        pos += length;
        return out;
      },
      string() {
        const length = this.varint();
        if (length > SHARE_MAX_STRING_BYTES) fail();
        return shareDecodeUtf8(this.raw(length));
      },
      done() {
        return pos === bytes.length;
      },
    };
  }

  function shareTreeCatalog(trees) {
    const entries = [];
    const seen = new Map();
    for (const { data, nationKey, typeKey } of treeEntries(trees)) {
      const key = `${nationKey || data.nationKey || "?"}:${typeKey || data.typeKey || "?"}`;
      if (seen.has(key)) continue;
      const segments = data.segments.map((raw) => ({
        main: (Array.isArray(raw.main) ? raw.main : []).map((n) =>
          n && typeof n.id === "string" ? n.id : ""
        ),
        optional: (Array.isArray(raw.optional) ? raw.optional : []).map((n) =>
          n && typeof n.id === "string" ? n.id : ""
        ),
      }));
      const extras = normalizeExtras(data).map((n) => n.id);
      const optionalIds = [];
      for (const segment of segments) {
        for (const id of segment.optional) optionalIds.push(id);
      }
      const entry = { key, segments, optionalIds, extras };
      let optionalPos = 0;
      entry.optionalStarts = segments.map((segment) => {
        const start = optionalPos;
        optionalPos += segment.optional.length;
        return start;
      });
      seen.set(key, entry);
      entries.push(entry);
    }
    entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const keyMap = new Map();
    const idMap = new Map();
    entries.forEach((entry, treeIndex) => {
      entry.index = treeIndex;
      keyMap.set(entry.key, treeIndex);
      entry.segments.forEach((segment, segIndex) => {
        segment.main.forEach((id, nodeIndex) => {
          if (id) idMap.set(id, { tree: treeIndex, kind: "main", seg: segIndex, index: nodeIndex });
        });
        segment.optional.forEach((id, nodeIndex) => {
          if (id) idMap.set(id, { tree: treeIndex, kind: "optional", seg: segIndex, index: nodeIndex });
        });
      });
      entry.extras.forEach((id, index) => {
        if (id) idMap.set(id, { tree: treeIndex, kind: "extra", index });
      });
    });
    return { entries, keyMap, idMap };
  }

  function shareWriteTreeKey(out, key, catalog) {
    if (typeof key !== "string") return false;
    const index = catalog.keyMap.get(key);
    if (index !== undefined) {
      shareWriteVarint(out, index + 1);
    } else {
      shareWriteVarint(out, 0);
      shareWriteString(out, key);
    }
    return true;
  }

  function shareReadTreeKey(reader, catalog) {
    const index = reader.varint();
    if (index === 0) return reader.string();
    const entry = catalog.entries[index - 1];
    if (!entry) throw new Error("share: unknown tree index");
    return entry.key;
  }

  function sharePackLevels(levels) {
    const bytes = [];
    for (let i = 0; i < levels.length; i += 4) {
      let byte = 0;
      for (let j = 0; j < 4 && i + j < levels.length; j++) {
        byte |= (levels[i + j] & 3) << (j * 2);
      }
      bytes.push(byte);
    }
    return bytes;
  }

  function shareUnpackLevels(bytes, count, fail) {
    if (bytes.length !== Math.ceil(count / 4)) fail();
    const levels = [];
    for (let i = 0; i < count; i++) {
      const value = (bytes[Math.floor(i / 4)] >> ((i % 4) * 2)) & 3;
      if (value > 2) fail();
      levels.push(value);
    }
    return levels;
  }

  function shareWritePacked(out, levels) {
    let any = false;
    for (const level of levels) {
      if (level) {
        any = true;
        break;
      }
    }
    if (!any) {
      shareWriteVarint(out, 0);
      return;
    }
    const bytes = sharePackLevels(levels);
    shareWriteVarint(out, bytes.length);
    for (const byte of bytes) out.push(byte);
  }

  function shareEncodeStatus(out, statusInput, catalog) {
    const status =
      statusInput && typeof statusInput === "object" && !Array.isArray(statusInput)
        ? statusInput
        : {};
    const byTree = new Map();
    for (const [id, raw] of Object.entries(status)) {
      const level = Number(raw);
      if (!Number.isFinite(level) || !Number.isInteger(level) || level < 0 || level > 2) {
        return false;
      }
      if (level === 0) continue;
      const info = catalog.idMap.get(id);
      if (!info) return false;
      let bucket = byTree.get(info.tree);
      if (!bucket) {
        bucket = { main: new Map(), optional: new Map(), extras: new Map() };
        byTree.set(info.tree, bucket);
      }
      if (info.kind === "main") bucket.main.set(`${info.seg}:${info.index}`, level);
      else if (info.kind === "optional") bucket.optional.set(`${info.seg}:${info.index}`, level);
      else bucket.extras.set(info.index, level);
    }
    const prepared = [];
    for (const [treeIndex, bucket] of byTree) {
      const entry = catalog.entries[treeIndex];
      if (!entry) return false;
      const segments = [];
      const optionalLevels = new Array(entry.optionalIds.length).fill(0);
      const extraLevels = new Array(entry.extras.length).fill(0);
      for (let si = 0; si < entry.segments.length; si++) {
        const segment = entry.segments[si];
        const levels = new Array(segment.main.length);
        let anyMain = false;
        let previous = 2;
        let prefix = true;
        let boughtPrefix = 0;
        let openedPrefix = 0;
        for (let ni = 0; ni < segment.main.length; ni++) {
          const level = bucket.main.get(`${si}:${ni}`) || 0;
          levels[ni] = level;
          if (level) anyMain = true;
          if (level > previous) prefix = false;
          previous = level;
          if (level === 2) boughtPrefix += 1;
          if (level >= 1) openedPrefix += 1;
        }
        if (anyMain) {
          if (prefix) {
            segments.push({ segIndex: si, irregular: false, boughtPrefix, openedPrefix });
          } else {
            segments.push({ segIndex: si, irregular: true, bytes: sharePackLevels(levels) });
          }
        }
        const optionalStart = entry.optionalStarts[si];
        for (let oi = 0; oi < segment.optional.length; oi++) {
          optionalLevels[optionalStart + oi] = bucket.optional.get(`${si}:${oi}`) || 0;
        }
      }
      for (const [index, level] of bucket.extras) {
        if (index < 0 || index >= extraLevels.length) return false;
        extraLevels[index] = level;
      }
      prepared.push({ treeIndex, segments, optionalLevels, extraLevels });
    }
    prepared.sort((a, b) => a.treeIndex - b.treeIndex);
    shareWriteVarint(out, prepared.length);
    for (const item of prepared) {
      shareWriteVarint(out, item.treeIndex);
      shareWriteVarint(out, item.segments.length);
      for (const segment of item.segments) {
        shareWriteVarint(out, (segment.segIndex << 1) | (segment.irregular ? 1 : 0));
        if (segment.irregular) {
          for (const byte of segment.bytes) out.push(byte);
        } else {
          shareWriteVarint(out, segment.boughtPrefix);
          shareWriteVarint(out, segment.openedPrefix);
        }
      }
      shareWritePacked(out, item.optionalLevels);
      shareWritePacked(out, item.extraLevels);
    }
    return true;
  }

  function shareEncodeCompact(payload, catalog) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
    if (typeof payload.tree !== "string") return null;
    const source =
      payload.trees && typeof payload.trees === "object" && !Array.isArray(payload.trees)
        ? payload.trees
        : payload.targets && typeof payload.targets === "object" && !Array.isArray(payload.targets)
          ? payload.targets
          : null;
    const out = [];
    out.push(4);
    const crew = payload.c ? 1 : 0;
    const objective = payload.o === "sl" || payload.objective === "sl" ? 1 : 0;
    out.push(crew | (objective << 1));
    if (!shareWriteTreeKey(out, payload.tree, catalog)) return null;
    shareWriteString(out, typeof payload.t === "string" ? payload.t : "");
    const topRank = Number(payload.r != null ? payload.r : payload.startRank);
    const topRankValid = Number.isFinite(topRank) && topRank >= 1 ? Math.trunc(topRank) : 0;
    shareWriteVarint(out, topRankValid);

    const entries = source ? Object.entries(source) : [];
    shareWriteVarint(out, entries.length);
    for (const [key, value] of entries) {
      if (!value || typeof value !== "object" || Array.isArray(value)) return null;
      if (!shareWriteTreeKey(out, key, catalog)) return null;
      const ids = targetIdsFromValue(value);
      shareWriteVarint(out, ids.length);
      for (const id of ids) shareWriteString(out, id);
      const rawRank = value.r != null ? value.r : value.startRank;
      const hasRank = rawRank != null;
      let rank = 0;
      if (hasRank) {
        const number = Number(rawRank);
        if (!Number.isFinite(number) || number < 0) return null;
        rank = Math.trunc(number);
      }
      const flags = (value.o === "sl" || value.objective === "sl" ? 1 : 0) | (hasRank ? 2 : 0);
      out.push(flags);
      if (hasRank) shareWriteVarint(out, rank);
    }

    if (!shareEncodeStatus(out, payload.s, catalog)) return null;
    const encoded = shareBytesToBase64Url(Uint8Array.from(out));
    if (!SHARE_NEW_BASE64.test(encoded)) return null;
    return COMPACT_SHARE_PREFIX + encoded;
  }

  function shareDecodeCompact(value, options) {
    const trees = shareTreesFromOptions(options);
    if (!trees) throw new Error("share: compact link needs tree data");
    if (!SHARE_NEW_BASE64.test(value)) throw new Error("share: invalid compact encoding");
    const catalog = shareTreeCatalog(trees);
    const reader = shareReader(shareBase64UrlToBytes(value));
    const fail = () => {
      throw new Error("share: invalid compact payload");
    };
    if (reader.byte() !== 4) fail();
    const flags = reader.byte();
    if (flags & ~3) fail();
    const tree = shareReadTreeKey(reader, catalog);
    const t = reader.string();
    const topRank = reader.varint();
    const treeCount = reader.varint();
    if (treeCount > 10000) fail();
    const targets = {};
    for (let i = 0; i < treeCount; i++) {
      const key = shareReadTreeKey(reader, catalog);
      const idCount = reader.varint();
      if (idCount > 100000) fail();
      const ids = [];
      for (let j = 0; j < idCount; j++) ids.push(reader.string());
      const entryFlags = reader.byte();
      if (entryFlags & ~3) fail();
      const entry = { ids, t: ids[0] || "", o: entryFlags & 1 ? "sl" : "rp" };
      if (entryFlags & 2) entry.r = reader.varint();
      targets[key] = entry;
    }
    const statusTreeCount = reader.varint();
    if (statusTreeCount > catalog.entries.length) fail();
    const status = {};
    const seenTrees = new Set();
    for (let i = 0; i < statusTreeCount; i++) {
      const treeIndex = reader.varint();
      const entry = catalog.entries[treeIndex];
      if (!entry || seenTrees.has(treeIndex)) fail();
      seenTrees.add(treeIndex);
      const segmentCount = reader.varint();
      if (segmentCount > entry.segments.length) fail();
      const seenSegments = new Set();
      const pending = [];
      for (let j = 0; j < segmentCount; j++) {
        const code = reader.varint();
        const segIndex = code >> 1;
        const irregular = (code & 1) === 1;
        const segment = entry.segments[segIndex];
        if (!segment || seenSegments.has(segIndex)) fail();
        seenSegments.add(segIndex);
        if (irregular) {
          const bytes = reader.raw(Math.ceil(segment.main.length / 4));
          const levels = shareUnpackLevels(bytes, segment.main.length, fail);
          pending.push({ segment, levels });
        } else {
          const boughtPrefix = reader.varint();
          const openedPrefix = reader.varint();
          if (boughtPrefix > openedPrefix || openedPrefix > segment.main.length) fail();
          const levels = new Array(segment.main.length).fill(0);
          for (let ni = 0; ni < openedPrefix; ni++) {
            levels[ni] = ni < boughtPrefix ? 2 : 1;
          }
          pending.push({ segment, levels });
        }
      }
      const optionalLength = reader.varint();
      const optionalBytes = reader.raw(optionalLength);
      const extraLength = reader.varint();
      const extraBytes = reader.raw(extraLength);
      for (const { segment, levels } of pending) {
        levels.forEach((level, index) => {
          if (!level) return;
          const id = segment.main[index];
          if (!id) fail();
          status[id] = level;
        });
      }
      const optionalLevels = optionalLength
        ? shareUnpackLevels(optionalBytes, entry.optionalIds.length, fail)
        : new Array(entry.optionalIds.length).fill(0);
      optionalLevels.forEach((level, index) => {
        if (!level) return;
        const id = entry.optionalIds[index];
        if (!id) fail();
        status[id] = level;
      });
      const extraLevels = extraLength
        ? shareUnpackLevels(extraBytes, entry.extras.length, fail)
        : new Array(entry.extras.length).fill(0);
      extraLevels.forEach((level, index) => {
        if (!level) return;
        const id = entry.extras[index];
        if (!id) fail();
        status[id] = level;
      });
    }
    if (!reader.done()) fail();
    const out = {
      v: 4,
      tree,
      t,
      o: flags & 2 ? "sl" : "rp",
      trees: targets,
      c: flags & 1 ? 1 : 0,
      s: status,
    };
    if (topRank > 0) out.r = topRank;
    return out;
  }

  function encodeShareLegacy(payload) {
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

  function decodeShareLegacy(value) {
    const raw = String(value);
    if (raw.length > SHARE_LEGACY_MAX_CHARS) {
      throw new Error("share: legacy payload too large");
    }
    let text = raw.replace(/-/g, "+").replace(/_/g, "/");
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

  /* encodeShare(payload, options): with options.trees ({ trees: WT_TREES }) a
   * compact "4." link is produced when the payload fits the tree structure;
   * otherwise (and without tree data) the legacy base64url JSON is used. */
  function encodeShare(payload, options) {
    const trees = shareTreesFromOptions(options);
    if (trees) {
      try {
        const catalog = shareTreeCatalog(trees);
        const compact = shareEncodeCompact(payload, catalog);
        if (compact) return compact;
      } catch (err) {
        /* fall back to the legacy codec below */
      }
    }
    return encodeShareLegacy(payload);
  }

  /* decodeShare(value, options) reads both wire formats; compact links need
   * the tree data via options.trees. */
  function decodeShare(value, options) {
    const text = String(value);
    if (text.startsWith(COMPACT_SHARE_PREFIX)) {
      return shareDecodeCompact(text.slice(COMPACT_SHARE_PREFIX.length), options);
    }
    return decodeShareLegacy(text);
  }

  return {
    create,
    computeSpent,
    planCardInfo,
    estimateGames,
    priceText,
    normalizeExtras,
    extraCounts,
    extrasWithoutRank,
    buildSearchIndex,
    searchVehicles,
    parseSearchQuery,
    normalizeSearchText,
    targetIdsFromValue,
    payloadTargets,
    encodeShare,
    decodeShare,
    validateProfileName,
    profileSlug,
    uniqueProfileDisplayName,
    uniqueProfileId,
    isScratchProfile,
    activeLocalProfileId,
    hashChangeAction,
    startRankState,
    normalizeStartRank,
    planSummaryMetrics,
  };
});
