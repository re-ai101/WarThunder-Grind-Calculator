/* i18n.js — English UI copy for the War Thunder planner.
 *
 * One module for all pages. It owns
 *   - the single English dictionary DICT (every dynamic UI string),
 *   - t(key, params) with {name} placeholders and plural functions,
 *   - en-US number/date formatting (n(), dateTime(), timeOnly()), rank
 *     numerals (roman()) and the price text (formatPrice()).
 *
 * The site is English only: there is no second language, no language
 * preference, no ?lang= parameter and no switch. Static page text lives
 * directly in the HTML; only text that is built while the page runs goes
 * through t(). Vehicle/nation names come from the data and stay untranslated.
 *
 * Plural phrases keep a single t() call: a plural key (e.g.
 * "summary.partGates") is a function of the params,
 *     "summary.partGates": (p) => (p.n === 1 ? "1 gate" : `${p.n} gates`)
 * t() calls it with the params; the "…Unit" keys are the same phrase without
 * the count. Optional fragments resolve to "" when their param is absent.
 */
(function (global) {
  "use strict";

  /* Chrome: the page (window). Node tests: the vm context's own window. */
  const env = (typeof window !== "undefined" && window) || global;
  const LOCALE = "en-US";

  const DICT = {

  /* ---- shared header ---- */
  "meta.index.title": "War Thunder Planner — Research Trees & Target Plans",
  "meta.index.desc":
    "All research trees with target plans, optimisation and RP/SL costs up to the target vehicle: offline, without login, progress stays in your browser.",
  "meta.tree.title": "Research Tree — {nation} {type} | War Thunder",
  "meta.tree.titleFallback": "Research Tree — All Nations | War Thunder",
  "type.aviation": "Aviation",
  "type.army": "Ground (Army)",
  "type.helicopters": "Helicopters",
  "type.ships": "Bluewater",
  "type.boats": "Coastal",
  "status.open": "open",
  "status.researched": "researched",
  "status.bought": "purchased",
  "nation.usa": "USA",
  "nation.germany": "Germany",
  "nation.ussr": "USSR",
  "nation.britain": "Great Britain",
  "nation.japan": "Japan",
  "nation.china": "China",
  "nation.italy": "Italy",
  "nation.france": "France",
  "nation.sweden": "Sweden",
  "nation.israel": "Israel",
  "pwa.offline": "You are offline. The last loaded tree and search are available; progress stays in this browser.",
  "index.tree.li1": "{count} researchable vehicles",
  "index.tree.trees": "{count} researchable trees",
  "index.tree.li2": "Optimise for minimum RP or minimum SL",
  "index.tree.li6": "{nations} nations, {trees} researchable trees",
  "index.tree.li3": "Start from any rank, crew training included on request",
  "index.tree.li4": "Profiles, JSON export/import and share links",
  "index.tree.li5": "Match estimate and spending overview",
  "index.tree.link": "Open tree →",
  "index.foot.legal":
    "War Thunder and related trademarks are property of Gaijin Entertainment. Not an official offering.",

  /* ---- tree: header chrome ---- */
  "tree.subtitle": "{nation} · {type} · Ownership, research & target plan",
  "tree.profile.label": "Profile",
  "tree.profile.select": "Active profile",
  "tree.profile.manage": "Profiles…",
  "tree.profile.manageTitle": "Create, rename, delete, import and export profiles",
  "tree.profile.manageTitleActive": "Active profile: {name} · manage profiles",
  "tree.update.badgeTitle":
    "Data date {date}: vehicle names, ranks, battle ratings and costs reflect the game data of that date.",
  "tree.update.badge": "<span class=\"status-prefix\">Data </span><b id=\"dataDateTop\">–</b>",
  "tree.update.stale": "Showing data from {date}; the automatic refresh failed last time.",
  "tree.store.title": "Progress stays in this browser; export regularly.",
  "tree.store.text": "Saved locally",
  "tree.store.checking": "Checking storage…",
  "tree.store.notSaved": "Not saved",
  "tree.store.errorTitle":
    "Progress is not being saved: {reason}. Export your profile via Profiles… and free browser storage or allow local storage for this page.",
  "tree.store.reason.quota": "browser storage is full",
  "tree.store.reason.security": "browser storage is blocked",
  "tree.store.reason.unavailable": "browser storage is unavailable",
  "tree.store.reason.unknown": "the browser refused the write",

  /* ---- tree: toolbar ---- */
  "tree.nation.aria": "Nation",
  "tree.search.placeholder": "Search: name, BR, rank …",
  "tree.search.aria": "Search the tree",

  /* ---- global search (all 44 trees) ---- */
  "search.button": "Search all trees",
  "search.buttonTitle": "Search all {trees} trees (Ctrl+K)",
  "search.title": "Search all trees",
  "search.intro":
    "Find researchable, premium, event and squadron vehicles across all nations and types.",
  "search.placeholder": "Name, nation, type, rank or BR…",
  "search.aria": "Search all trees",
  "search.listAria": "Search results",
  "search.close": "Close search",
  "search.keys": "Arrow keys move · Enter open · Esc close",
  "search.shortcut": "Ctrl K",
  "search.scope": "{trees} trees · {vehicles} vehicles",
  "search.hint":
    "Type a name, nation, type, rank, BR or line. For example: Fletcher, rank 7 or BR 4.7.",
  "search.empty": "No vehicles match {query}.",
  "search.count": (p) => {
    const total = Number(p.total) || 0;
    const shown = Math.min(Number(p.shown) || total, total);
    if (total === 1) return "1 match";
    return shown < total ? `${shown} of ${total} matches` : `${total} matches`;
  },
  "search.refine": "Refine the search to see more.",
  "search.br": "BR {br}",
  "search.optionMeta": "{nation} · {type}",
  "tree.targetAdd": "Add target",
  "tree.targetAdd.placeholder": "+ Add target …",
  "tree.objective": "Optimise",
  "tree.objective.rp": "Min. RP",
  "tree.objective.sl": "Min. SL",
  "tree.kindFilter": "Show",
  "tree.kindFilter.aria": "Show premium, event and squadron vehicles",
  "tree.start": "Start",
  "tree.start.aria": "Start from rank",
  "tree.start.rank1": "From rank I (full tree)",
  "tree.start.rankN": "From rank {rank} (lower done)",
  "tree.presets": "Quick start",
  "tree.preset.rank1": "From rank I",
  "tree.preset.rank2": "From rank II",
  "tree.preset.rankN": "From rank {rank}",
  "tree.preset.sl": "Min. SL",
  "tree.preset.reset": "Default",
  "tree.startNote": "Starting at rank {rank}: the gates below count as done.",
  "tree.start.limited": "Only ranks below the highest open target (rank {rank}) are selectable.",
  "tree.start.noOpen": "No open researchable target – the start rank is ignored.",
  "tree.crew": "Crew training",
  "tree.share": "Copy link",
  "tree.reset": "Reset",

  /* ---- tree: sidebar ---- */
  "tree.sidebar.type": "Type",
  "tree.type.unavailable": "{type} is not available for {nation}.",
  "tree.sidebar.plan": "Plan",
  "tree.sidebar.activity": "Activity",
  "legend.open": "open",
  "legend.researched": "researched",
  "legend.bought": "purchased",
  "legend.target": "target",
  "legend.premium": "Premium",
  "legend.event": "Event",
  "legend.squadron": "Squadron",
  "legend.planTarget": "Target",
  "legend.planPath": "Target path",
  "legend.planGate": "Rank gate",

  /* ---- tree: board ---- */
  "tree.board.aria": "Research tree {nation} {type}",
  "tree.board.title": "Research Tree · {nation} · {type}",
  "tree.board.meta": "{count} researchable vehicles · ranks {first}–{last} · {lines} lines{extras}",
  "tree.board.metaExtras": " · {count} premium/event/squadron (no RP)",
  "tree.extras.aria": "Premium, event and squadron vehicles",
  "tree.meta.researchableSpecials": (p) =>
    `${p.researchable} researchable · ${p.count} ${Number(p.count) === 1 ? "extra" : "extras"}`,
  "tree.meta.researchable": "{count} researchable",
  "tree.line": "Line {n}",
  "tree.rankCorner": "Rank",
  "tree.rankNeeded": "{n} needed",
  "tree.rankNoGate": "no gate",
  "tree.searchCount": "{hits}/{total} matches",
  "tree.searchNoMatch":
    "No vehicles match “{query}” ({total} cards in this tree). Clear the search to show all cards.",

  /* ---- tree: cards ---- */
  "node.rank": "Rank {rank}",
  "node.aria": "{name} · rank {rank} · BR {br}{kind} · {status}{reserve}{target}{plan}",
  "node.titleKind": " · {kind}{price}",
  "node.titlePrice": " · {price}",
  "node.titleReserve": " · reserve",
  "node.titleTarget": " · target",
  "node.planTarget": "plan target",
  "node.planPath": "target path",
  "node.planReady": "target · direct purchase",
  "node.planGate": "rank gate",
  "node.planDone": ", already done",
  "node.gateOwnedCount": "counts toward rank gate {rank} (owned)",
  "node.offPlan": "not in plan",
  "node.owned": "owned",
  "node.reserveCost": "Reserve · 0 RP / 0 SL",
  "node.costResearched": "0 RP · {sl} SL",
  "node.costOpen": "{rp} RP · {sl} SL",
  "node.badgeTarget": "TARGET",
  "node.badgePath": "PATH",
  "node.badgeReady": "BUY",
  "node.badgeGate": "Gate",
  "node.badgeDoneTitle": "Target path already done",
  "node.badgeGateTitle": "Needed to open the next rank gate",
  "node.badgeReadyTitle": "Direct target without prerequisite",
  "node.badgePathTitle": "Target path",
  "node.badgeGateOwnedTitle": "Already owned · counts toward rank gate {rank}",
  "node.badgeGateOwned": "Gate",
  "node.pinRemove": "Remove target",
  "node.pinAdd": "Add as target",
  "node.pinRemoveAria": "Remove {name} as target",
  "node.pinAddAria": "Add {name} as target",

  /* ---- tree: extras ---- */
  "extras.meta": "{premium} premium · {event} event · {squadron} squadron · 0 RP, no gates",
  "extras.columnTitle": "Premium · Event · Squadron",
  "extras.columnMeta": "{shown}/{total}",
  "extras.blockAria": "Rank {rank}: {n} premium/event/squadron",
  "extras.blockCount": (p) =>
    Number(p.raw ?? p.n) === 1 ? " · 1 extra" : ` · ${p.n} extras`,
  "extras.noRankNote": "no rank",
  "extras.noGateNote": "no gate",
  "extras.gateHint": "counts for the gate ({required} needed)",
  "extras.gateCount": "{owned} owned · {required} needed",
  "extras.tableIntro": (p) =>
    `${p.count} of ${p.total} ${Number(p.total) === 1 ? "extra" : "extras"} in this tree`,
  "extras.tableLegend":
    "Every premium, event and squadron card stands in the right-hand column on its rank row. This overview groups the same vehicles by rank; owning them counts for that rank's gate.",
  "extras.noRankRow": "No rank",
  "extras.noRankRowNote": "no rank",
  "extras.noRankSummary": (p) =>
    `${p.count} ${Number(p.count) === 1 ? "extra" : "extras"} without a rank: listed separately, placed in no rank and no gate effect.`,
  "extras.label": "Extras",
  "extras.targetAddGroup": "Premium · Event · Squadron",
  "extras.researchable": "Researchable",
  "extras.filterAll": "All",

  /* ---- tree: summary ---- */
  "summary.aria": "Summary",
  "summary.rp": "RP left",
  "summary.sl": "SL left",
  "summary.count": "Vehicles",
  "summary.owned": "Owned",
  "summary.targets": "Targets",
  "summary.gates": "Rank gates",
  "summary.ownedNote": "of {researchable} researchable{extras}",
  "summary.ownedNoteExtras": (p) =>
    ` + ${p.owned}/${p.count} ${Number(p.count) === 1 ? "extra" : "extras"}`,
  "summary.noTargets": "no targets",
  "summary.fullTreeNote": "Full tree, list prices, no crew",
  "summary.fullTreeCount": "all researchable vehicles",
  "summary.targetLabel": "{count} targets",
  "summary.targetTitle": "{name} · rank {rank} · BR {br}",
  "summary.targetTitleNoRank": "{name} · BR {br}",
  "summary.targetTitleMulti": "{name} · rank {rank} · {status}",
  "summary.targetTitleMultiNoRank": "{name} · {status}",
  "summary.targetNote": "Rank {rank} · {status}",
  "summary.targetNoteNoRank": "{status} · no rank",
  "summary.targetOpen": "{n} open",
  "summary.targetResearched": "{n} researched",
  "summary.targetOwned": "{n} purchased",
  "summary.directNoRp": "Direct purchase without RP",
  "summary.directGe": "+ {ge} GE · no RP",
  "summary.directUnknown": "no RP, price unknown",
  "summary.directAllOwned": "all targets owned",
  "summary.directGates": "Direct targets without rank gate",
  "summary.noPlan": "no valid plan",
  "summary.error": "error",
  "summary.targetOwnedOne": "target already owned",
  "summary.allOwned": "all targets owned",
  "summary.noRest": "no remaining cost",
  "summary.noRestPlan": "no remaining plan",
  "summary.ownedGatesNotNeeded": "targets owned · gates not needed",
  "summary.slOptimized": "SL-optimised",
  "summary.minRp": "minimum RP",
  "summary.combined": " · combined",
  "summary.startRank": " · from rank {rank}",
  "summary.crewIncluded": "incl. crew {crew}",
  "summary.slNoCrew": "purchase SL without crew",
  "summary.geSuffix": " · + {ge} GE",
  "summary.partPath": (p) => (Number(p.raw ?? p.n) === 1 ? "1 target path" : `${p.n} target paths`),
  "summary.partGates": (p) =>
    (Number(p.raw) === 1 ? "1 gate" : `${p.n} gates`) + (p.extra || "") + (p.saved || ""),
  "summary.extraSuffix": " · {n} covered by extras",
  "summary.savedSuffix": " · {rp} RP saved",
  "summary.partDirect": (p) => (Number(p.raw ?? p.n) === 1 ? "1 direct" : `${p.n} direct`),
  "summary.partDirectOne": "1 direct",
  "summary.noVehicle": "no vehicle",
  "summary.targetsDone": (p) => ` · ${p.n} targets done`,
  "summary.targetsDoneOne": " · 1 target done",
  "summary.offPlan": (p) => ` · ${p.n} outside the plan`,
  "summary.gatesMet": "met per plan",
  "summary.gatesOpen": "plan incomplete",
  "summary.directTargetNoGate": (p) => ` · ${p.n} direct targets without gate`,
  "summary.directTargetNoGateOne": " · 1 direct target without gate",

  /* ---- tree: spent ---- */
  "spent.open": "Spending",
  "spent.label": "Spent: <b>{rp}</b> RP / <b>{sl}</b> SL",
  "spent.note": "{owned} purchased · {researched} researched{extras}",
  "spent.noteExtras": (p) =>
    ` · ${p.count} ${Number(p.count) === 1 ? "extra" : "extras"}${p.ge || ""}${p.sl || ""}${p.unknown || ""}`,
  "spent.noteGe": " ({ge} GE)",
  "spent.noteUnknown": " ({n} without price)",
  "spent.title": "Spending",
  "spent.intro":
    "RP = researched + purchased; SL = purchased; without crew/mods; no partial research; list prices. Extras (premium/event/squadron) stay outside the RP/SL tree totals; the <b>Extras</b> column counts them and their known GE/SL prices.",
  "spent.close": "Close spending",
  "spent.closeBtn": "Close",
  "spent.colNation": "Nation",
  "spent.colType": "Type",
  "spent.colOwned": "Owned",
  "spent.colResearched": "Researched",
  "spent.colExtras": "Extras (GE/SL)",
  "spent.colRp": "RP spent",
  "spent.colSl": "SL spent",
  "spent.active": "active",
  "spent.total": "Total ({n} trees)",
  "spent.meta": (p) =>
    `${p.trees} trees · ${p.owned} purchased · ${p.researched} researched · ${p.extras} extras outside RP/SL${p.ge || ""}${p.sl || ""}${p.unknown || ""} · list prices, without crew/mods`,
  "spent.metaGe": " · {ge} GE",
  "spent.metaUnknown": (p) => ` · ${p.n} ${Number(p.n) === 1 ? "extra" : "extras"} without price`,
  "spent.unknownShort": "{n} ?",

  /* ---- tree: estimate ---- */
  "estimate.aria": "Match estimate",
  "estimate.title": "Match estimate",
  "estimate.hint": "Average per match – leave empty or 0 if unknown.",
  "estimate.avgRp": "Avg. RP per match",
  "estimate.avgSl": "Avg. SL per match",
  "estimate.placeholderRp": "e.g. 12000",
  "estimate.placeholderSl": "e.g. 40000",
  "estimate.needInput": "Enter avg. RP/SL per match",
  "estimate.detailIdle": "Both resources are earned at the same time per match.",
  "estimate.noTargets": "No targets",
  "estimate.noTargetsDetail": "Pin, right-click or the selector adds targets.",
  "estimate.noRp": "no RP",
  "estimate.direct": "(direct purchase without RP)",
  "estimate.ownedOne": "(target already owned)",
  "estimate.ownedAll": "(all targets owned)",
  "estimate.directDetail": "Premium/event/squadron cost no RP – purchase with {prices}.",
  "estimate.noRestCost": "No remaining cost – no matches needed.",
  "estimate.noPlan": "No valid plan",
  "estimate.noPlanDetail": "Check the target or the plan.",
  "estimate.enterPositive": "Please enter averages greater than 0",
  "estimate.ignored": "Empty or 0 is ignored.",
  "estimate.gamesUnit": (p) => (Number(p.raw) === 1 ? "match" : "matches"),
  "estimate.gamesEmpty": "matches",
  "estimate.noteBoth": "(RP & SL tie)",
  "estimate.noteRpLimited": "(RP-limited)",
  "estimate.noteSlLimited": "(SL-limited)",
  "estimate.noteOnlyRp": "(RP only)",
  "estimate.noteOnlySl": "(SL only)",
  "estimate.partRp": "RP {n}",
  "estimate.partSl": "SL {n}",

  /* ---- tree: target bar ---- */
  "targets.empty": "No targets – pin, right-click or the selector adds a target.",
  "targets.noneAria": "No targets selected",
  "targets.aria": "{count} targets: {names}{rest}",
  "targets.ariaOne": "1 target: {names}{rest}",
  "targets.chipTitle": "{name} · rank {rank} · BR {br}{price} · {status}",
  "targets.chipTitleNoRank": "{name} · BR {br}{price} · {status}",
  "targets.removeAria": "Remove {name} as target",
  "targets.remove": "Remove target",
  "targets.label": "Targets",
  "targets.direct": (p) => `Direct purchase: <b>${p.count}</b> ${Number(p.count) === 1 ? "vehicle" : "vehicles"}${p.ge} · no RP`,
  "targets.directAria": (p) => `${p.count} direct ${Number(p.count) === 1 ? "purchase" : "purchases"}${p.ge}`,
  "targets.directAriaOne": (p) => `1 direct purchase${p.ge}`,
  "targets.directGe": " · <b>{ge} GE</b>",
  "targets.directAriaGe": ", {ge} GE",
  "targets.restOwned": "Total left: <b>0 RP</b> · <b>0 SL</b> · owned",
  "targets.restOwnedAria": "all targets owned, 0 RP, 0 SL",
  "targets.rest": (p) =>
    `Total left: <b>${p.rp} RP</b> · <b>${p.sl} SL</b>${p.ge} · ${p.count} ${Number(p.count) === 1 ? "vehicle" : "vehicles"}`,
  "targets.restAria": (p) =>
    `Total left ${p.rp} RP, ${p.sl} SL${p.ge}, ${p.count} ${Number(p.count) === 1 ? "vehicle" : "vehicles"}`,
  "targets.restAriaGe": ", {ge} GE",

  /* ---- tree: gates ---- */
  "gates.aria": "Rank gates",
  "gates.title": "Rank gates",
  "gates.note":
    "A rank gate counts <b>purchased researchable vehicles plus owned premium/event/squadron vehicles of that rank</b>. Three owned premiums in rank I reduce the six purchases needed to three. Extras at rank I or in a rank without a gate count for nothing, and extras beyond the requirement are capped. Researched vehicles cost 0 RP, but the purchase SL remain and they only count after purchase.",
  "gates.ownedNote": "Owned {owned}/{required}{extra}",
  "gates.ownedNoteReduced": " · {extra} premium/event/squadron count, {need} left",
  "gates.titleAttr": "Rank {rank}: {current} of {required} owned ({bought} researchable{owned}), plan +{added}",
  "gates.titleOwned": (p) => `, incl. ${p.extras} ${Number(p.extras) === 1 ? "extra" : "extras"}`,
  "gates.extraOne": "1 extra",
  "gates.extraMany": "{n} extras",
  "gates.extraPart": "{n} {kind} count ({extra})",
  "gates.planAdded": "→ plan +{n}{extra}",
  "gates.planAddedReduced": (p) =>
    ` · ${p.extra} ${Number(p.extra) === 1 ? "extra counts" : "extras count"}`,
  "gates.infoExtra": (p) =>
    ` · ${p.extra} gate ${Number(p.extra) === 1 ? "slot" : "slots"} from extras`,
  "gates.ariaOne": "Rank {rank}: {count} counted ({extra}), {plan}",
  "gates.noTargets": "no targets",
  "gates.met": "met",
  "gates.missing": "missing {n}",
  "gates.notNeeded": "not needed",
  "gates.infoOwned": "targets owned · gates not needed",
  "gates.infoDirect": "direct targets · no gates needed",
  "gates.info": "{met}/{needed} gates per plan · highest open target rank {rank}{extra}",

  /* ---- tree: plan ---- */
  "plan.empty": "No targets selected – pin, right-click or the selector above adds targets.",
  "plan.noPlanTargets": "No valid plan was found for these targets.",
  "plan.noPlan": "No plan available.",
  "plan.zero": "0 RP · 0 SL",
  "plan.ownedOne": "Target already owned.",
  "plan.ownedAll": "All targets already owned.",
  "plan.ownedDetail": "No remaining plan needed – 0 RP / 0 SL.",
  "plan.info": (p) => `${Number(p.count) === 1 ? `${p.count} vehicle` : `${p.count} vehicles`} · ${p.rp} RP · ${p.sl} SL${p.ge} · ${p.targets}${p.offPlan}`,
  "plan.ge": " · {ge} GE",
  "plan.targetOne": "1 target",
  "plan.targetMany": (p) => (Number(p.n) === 1 ? "1 target" : `${p.n} targets`),
  "plan.offPlan": (p) => (Number(p.n) === 1 ? " · 1 outside the plan" : ` · ${p.n} outside the plan`),
  "plan.lineHead": "<b>Line {n}</b>",
  "plan.lineSum": (p) =>
    `${p.count} ${Number(p.count) === 1 ? "vehicle" : "vehicles"} · ${p.rp} RP · ${p.sl} SL`,
  "plan.rankLabel": "Rank {rank} <span>{n}</span>",
  "plan.tagTarget": "Target",
  "plan.tagPath": "Target path",
  "plan.tagGate": "Rank gate",
  "plan.tagDirect": "Direct purchase",
  "plan.tagResearched": "already researched",
  "plan.tagOptional": "optional",
  "plan.subOptional": " · optional",
  "plan.crew": "+{n} crew",
  "plan.extrasHead": "<b>Premium · Event · Squadron</b> · direct purchase without RP and without gate",
  "plan.extrasSum": (p) =>
    `${p.count} ${Number(p.count) === 1 ? "vehicle" : "vehicles"}${p.ge}${p.sl}${p.unknown}`,
  "plan.extrasSl": " · {sl} SL",
  "plan.extrasUnknown": " · {n} without price",
  "plan.offPlanExtraGateNote": "Extras counting for a rank gate ({ranks}): {names}",
  "plan.offPlanExtraNote": "Owned extras without a gate effect in the remaining plan: {names}",
  "plan.offPlanOne": " · 1 outside the plan",
  "plan.gateExtraNote": "Owned premium/event/squadron vehicles cover gate slots: {list}",
  "plan.gateExtraItem": "rank {rank}: {n}",
  "plan.rankExtraNote": " · {n} covered by extras",
  "plan.offPlanGateNote": "Counts toward gates (owned): {names}",
  "plan.offPlanOtherNote": "Not in the remaining plan (owned/researched): {names}",
  "plan.moreNames": " … +{n}",
  "plan.emptyNoRest": "No remaining plan.",

  /* ---- tree: footer notes (short, visitor-facing) ---- */
  "notes.data": "Data: <span id=\"dataDate\">–</span> · <span id=\"footerTrees\">researchable trees</span>",
  "notes.trees": "{count} researchable trees",
  "notes.dataSource":
    "War Thunder Datamine",
  "notes.privacy":
    "<span id=\"localHint\">Progress stays in this browser only; export it via Profiles… regularly.</span> Clearing browser data or using another device starts empty.",
  "notes.legal":
    "Not an official Gaijin Entertainment offering. War Thunder and related trademarks are property of Gaijin Entertainment.",

  /* ---- tree: first start without complete data ---- */
  "boot.loadingData": "Data is still loading",
  "boot.loadingDataNote":
    "The vehicle data is built on the first start. The page reloads by itself as soon as the stand is ready.",
  "boot.loadingDataTitle":
    "No complete data stand yet: the first start builds names, BRs and ranks. The page reloads every {n} s.",

  /* ---- tree: profiles ---- */
  "profile.title": "Profiles",
  "profile.intro":
    "Each profile stores ownership, research, targets and optimisation separately. <b>default</b> is kept; a single-profile import with an existing name lets you compare the differences and either override that profile or create a new one, and a full profiles file replaces all profiles after confirmation.",
  "profile.close": "Close profiles",
  "profile.nameLabel": "Profile name",
  "profile.namePlaceholder": "e.g. main account",
  "profile.namePlaceholderNamed": "e.g. {name}",
  "profile.create": "Create profile",
  "profile.rename": "Rename active",
  "profile.export": "Export active profile",
  "profile.exportAll": "Export all profiles",
  "profile.import": "Import profile",
  "profile.foot": "The JSON import is validated; no code is executed. A matching single-profile import shows the differences and offers to override it or create a new profile with a suffixed name; full profiles files restore the saved profile list after confirmation.",
  "profile.closeBtn": "Close",
  "profile.none": "No profiles loaded.",
  "profile.switchTitle": "Switch to {name}",
  "profile.notDeletable": "cannot be deleted",
  "profile.duplicateSuffix": " ({n})",
  "profile.active": "active",
  "profile.delete": "Delete",
  "profile.defaultStays": "default is kept",
  "profile.deleteTitle": "Delete profile",
  "profile.confirmDelete": "Delete profile “{name}” with all progress?", 

  /* profile errors/messages */
  "err.maxProfiles": "At most 50 profiles.",
  "err.profileNotFound": "Profile not found.",
  "err.defaultDelete": "default cannot be deleted.",
  "err.nameRequired": "Please enter a profile name.",
  "err.nameTooLong": "The profile name may have at most 64 characters.",
  "err.nameControl": "The profile name must not contain control characters.",
  "err.nameReserved": "The name “default” is reserved for the default profile.",
  "err.createFailed": "The profile could not be created.",
  "err.renameFailed": "The profile could not be renamed.",
  "err.deleteFailed": "The profile could not be deleted.",
  "err.exportFailed": "The profiles could not be exported.",
  "msg.profileCreated": "Profile “{name}” created.",
  "msg.profileCreatedActive": "Profile “{name}” created and active.",
  "msg.profileRenamed": "Profile renamed: “{name}”.",
  "msg.profileRenamedToast": "Profile renamed: {name}.",
  "msg.profileDeleted": "Profile “{name}” deleted.",
  "msg.profileDeletedToast": "Profile deleted: {name}.",
  "msg.profileSwitched": "Profile switched: {name}.",
  "msg.profileNotSaved": "The profile could not be saved in this browser.",
  "msg.exported": "Active profile “{name}” exported.",
  "msg.exportedAll": "All {count} profiles exported.",
  "msg.stateLoaded": "State loaded from local storage.",
  "msg.shareLoaded": "State loaded from share link.",
  "share.profile": "Shared link",
  "msg.prefixLoad": "{n} prerequisites added automatically while loading.",

  /* import validation */
  "imp.objectExpected": "Profile import: object expected.",
  "imp.ownedArray": "Profile import: owned must be an array.",
  "imp.researchedArray": "Profile import: researched must be an array.",
  "imp.idStrings": "Profile import: owned/researched may only contain strings.",
  "imp.targetsObject": "Profile import: targets must be an object.",
  "imp.targetNotObject": "Profile import: target for {key} is not an object.",
  "imp.targetsNonString": "Profile import: target list for {key} contains non-strings.",
  "imp.fieldArray": "Profile import: {key}.{field} must be an array.",
  "imp.fieldNonString": "Profile import: {key}.{field} contains non-strings.",
  "imp.targetIdString": "Profile import: {key}.targetId must be a string.",
  "imp.targetIdsArray": "Profile import: targetIds must be an array.",
  "imp.tooManyTargets": "Profile import: too many targets (max. {n}).",
  "imp.noProfiles": "Profile import: no profiles in the file.",
  "imp.tooManyProfiles": "Profile import: too many profiles (max. 50).",
  "imp.tooManyTotal": "Profile import: at most 50 profiles in total.",
  "imp.tooLarge": "Profile import: file is larger than 16 MiB.",
  "imp.badJson": "Profile import: invalid JSON.",
  "imp.failed": "Profile import failed.",
  "imp.storageFailed": "Profile import: browser storage is full or blocked; nothing was imported.",
  "imp.summaryOne": (p) =>
    `${p.name}: ${p.owned} purchased, ${p.researched} researched, ${p.targets} ${Number(p.targets) === 1 ? "target" : "targets"}`,
  "imp.done": "Imported: {summary}",
  "imp.toast": "Profile imported: {name}.",
  "imp.confirmRestore": "Replace all current profiles with the {count} profiles from this file?",
  "imp.restoreToast": "Profiles restored: {count}.",
  "imp.importName": "Import",
  "imp.suffixImport": " (Import)",
  "imp.suffixImportN": " (Import {n})",
  "imp.conflictTitle": "Imported profile “{name}” already exists as profile “{existing}”.",
  "imp.conflictIntro": "Compare the current profile with the imported file, then override it or create a new profile.",
  "imp.conflictOverride": "Override {name}",
  "imp.conflictNew": "Create new profile",
  "imp.conflictCancel": "Cancel",
  "imp.diffHeading": "Differences",
  "imp.diffFlow": "Existing → imported (difference)",
  "imp.diffNone": "No differences — the profile already matches this import.",
  "imp.diffPurchased": "Purchased",
  "imp.diffResearched": "Researched",
  "imp.diffTargets": "Targets",
  "imp.diffCrew": "Crew training",
  "imp.diffEstimate": "Estimate inputs",
  "imp.diffRp": "Avg. RP per match",
  "imp.diffSl": "Avg. SL per match",
  "imp.diffOn": "On",
  "imp.diffOff": "Off",
  "imp.diffNotSet": "not set",
  "imp.diffAddedOwned": "Newly owned",
  "imp.diffRemovedOwned": "No longer owned",
  "imp.diffAddedResearched": "Newly researched",
  "imp.diffRemovedResearched": "Research removed",
  "imp.diffAddedTargets": "Targets added",
  "imp.diffRemovedTargets": "Targets removed",
  "imp.diffTargetSettings": "Target settings",
  "imp.diffStartRank": "Start rank",
  "imp.diffObjective": "Objective",
  "imp.diffMore": "+{n} more",
  "imp.overrode": "Overrode profile “{name}”.",
  "imp.overrideToast": "Profile overridden: {name}.",

  /* ---- tree: toasts / log ---- */
  "toast.treeLoaded": (p) => {
    const targets = !p.count
      ? p.noTargets
      : p.count === 1
        ? `target ${p.names}`
        : `${p.count} targets: ${p.names}`;
    return `${p.nation} · ${p.type} loaded · ${targets}.`;
  },
  "toast.noTargets": "no targets",
  "toast.targetOne": "target {name}",
  "toast.targetMany": (p) => (p.count === 1 ? `1 target: ${p.names}` : `${p.count} targets: ${p.names}`),
  "toast.reopen": "{name} → open.",
  "toast.depRemoved": " {n} dependent nodes removed.",
  "toast.depRemovedOne": " 1 dependent node removed.",
  "toast.targetAffected": " At least one target is now open.",
  "toast.extra": "{name} → {status}. {kind} · {price} · no RP / prerequisite / rank gate.",
  "toast.status": "{name} → {status}.",
  "toast.raised": " {n} prerequisites marked automatically{names}.",
  "toast.raisedOne": " 1 prerequisite marked automatically{names}.",
  "toast.raisedNames": " ({names})",
  "toast.targetRemoved": "Target removed: {name}{rest}.",
  "toast.targetRemovedRest": " · {n} remaining",
  "toast.targetRemovedNone": " · no targets",
  "toast.targetMaxTree": "At most {n} targets per tree.",
  "toast.targetMaxTotal": "At most {n} targets per profile.",
  "toast.targetAdded": (p) =>
    `Target added: ${p.name} · ${Number(p.count) === 1 ? "1 target" : `${p.count} targets`}.`,
  "toast.reset": "Active tree reset: nothing owned, no targets, min. RP.",
  "toast.shareCopied": "Share link copied.",
  "toast.shareManual": "Copying the share link failed – allow clipboard access and try again.",
  "toast.undo": "Undone.",
  "toast.storageError":
    "Progress is NOT saved: {reason}. Export your profile via Profiles…, free browser storage or allow local storage, then change a vehicle again.",
  "toast.storageRecovered": "Progress is saved in this browser again.",
  "toast.alreadyTarget": "{name} is already a target.",
  "toast.searchReveal":
    "Showing {name} in {nation} · {type} – not set as target. Press P or pin it to add it.",
  "toast.start": "Start: nothing owned, {targets}, min. RP.",
  "toast.preset": "Quick start: {name} from rank {start} · {objective}.",
  "toast.presetReset": "Default restored: the tree's target, min. RP, from rank {rank}.",

  /* ---- data labels (kind tags, price) ---- */
  "kind.premium": "Premium",
  "kind.event": "Event",
  "kind.squadron": "Squadron",
  "kind.researchable": "Researchable",
  "price.ge": "{n} GE",
  "price.sl": "{n} SL",
  "price.unknown": "Price unknown",

  /* ---- units / misc ---- */
  "misc.dash": "–",
  };

  const missing = [];
  let dom = env.document || null;

  const formats = {
    locale: LOCALE,
    number: new Intl.NumberFormat(LOCALE),
    decimal00: new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    dateTime: new Intl.DateTimeFormat(LOCALE, {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }),
    time: new Intl.DateTimeFormat(LOCALE, { hour: "2-digit", minute: "2-digit" }),
  };

  function interpolate(template, params) {
    if (!template) return "";
    if (!params) return template;
    return template.replace(/\{(\w+)\}/g, (match, key) => {
      if (!Object.prototype.hasOwnProperty.call(params, key)) return match;
      const value = params[key];
      return value == null ? "" : String(value);
    });
  }

  function formatNumber(value) {
    const number = Number(value) || 0;
    try {
      return formats.number.format(Math.round(number));
    } catch (err) {
      return String(Math.round(number));
    }
  }

  function n(value) {
    return formatNumber(value);
  }

  function t(key, params) {
    const template = DICT[key];
    if (template === undefined) {
      if (missing.indexOf(key) === -1) missing.push(key);
      return key;
    }
    if (typeof template === "function") {
      try {
        return template(params || {});
      } catch (err) {
        if (missing.indexOf(key) === -1) missing.push(key);
        return key;
      }
    }
    return interpolate(template, params);
  }

  function has(key) {
    return Object.prototype.hasOwnProperty.call(DICT, key);
  }

  const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV", "XV", "XVI", "XVII", "XVIII", "XIX", "XX"];
  function roman(r) {
    const value = Number(r);
    return ROMAN[value] || String(r);
  }

  /* The site formats in en-US only; kept for callers that pass it to
     Intl.Collator. */
  function indexLocale() {
    return LOCALE;
  }

  function dateTime(value) {
    if (!value) return "–";
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    try {
      return formats.dateTime.format(date);
    } catch (err) {
      return String(value);
    }
  }

  function timeOnly(value) {
    if (!value) return "–";
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    try {
      return formats.time.format(date);
    } catch (err) {
      return String(value);
    }
  }

  function formatPrice(node, options) {
    const core = (options && options.core) || env.WTTreeCore;
    if (core && typeof core.priceText === "function") {
      return core.priceText(node, { t, n });
    }
    return "";
  }

  function kindLabel(kind) {
    const key = `kind.${kind}`;
    return t(has(key) ? key : "kind.researchable");
  }

  /* Diagnostics for the tests and the browser smoke run. */
  function missingKeys() {
    return missing.slice();
  }

  function resetMissing() {
    missing.length = 0;
  }

  function keys() {
    return Object.keys(DICT).sort();
  }

  /* The page scripts call init() once at boot; nothing changes at runtime. */
  function init() {
    return LOCALE;
  }

  global.WT_I18N = {
    LOCALE,
    DICT,
    init,
    t,
    has,
    n,
    roman,
    kindLabel,
    formatPrice,
    dateTime,
    timeOnly,
    indexLocale,
    getFormats: () => formats,
    missingKeys,
    resetMissing,
    keys,
    interpolate,
  };
})(typeof window !== "undefined" ? window : globalThis);
