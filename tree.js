/* tree.js — multi-nation research tree UI (Aviation, Ground, Bluewater, Coastal).
 *
 * All dynamic copy goes through WT_I18N (i18n.js): t() for English strings,
 * n() for en-US numbers, roman() for ranks. The page is English only; static
 * text lives in tree.html. Canonical IDs, status levels, share links and
 * profile exports stay language-neutral.
 */
(function () {
  "use strict";

  const TREES = window.WT_TREES || null;

  /* No complete data stand yet (fresh container volume: the first update still
   * builds the catalogue from the datamine). Show "data is still loading"
   * instead of rendering nothing or raw vehicle ids, and reload as soon as the
   * updater has published a stand. A static hosting without updater keeps its
   * last complete grind-data.js, so it never reaches this path. */
  if (!TREES || !window.WTTreeCore || !window.WT_I18N) {
    (function showLoadingNotice() {
      const I18N = window.WT_I18N;
      const t = (key, params) => (I18N ? I18N.t(key, params) : key);
      const n = (value) => (I18N ? I18N.n(value) : String(value));
      const INTERVAL = 30000;
      const box = document.createElement("div");
      box.id = "loadingNotice";
      box.className = "wrap loading-notice";
      box.setAttribute("role", "status");
      box.setAttribute("aria-live", "polite");
      const title = document.createElement("h2");
      title.className = "loading-title";
      title.textContent = t("boot.loadingData");
      const note = document.createElement("p");
      note.className = "loading-note";
      note.textContent = t("boot.loadingDataNote");
      box.title = t("boot.loadingDataTitle", { n: n(INTERVAL / 1000) });
      box.append(title, note);
      const boot = () => {
        const main = document.querySelector("main") || document.body;
        main.prepend(box);
        setInterval(() => window.location.reload(), INTERVAL);
      };
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", boot, { once: true });
      } else {
        boot();
      }
    })();
    return;
  }

  const I18N = window.WT_I18N;
  const t = (key, params) => I18N.t(key, params);
  const fmt = (value) => I18N.n(value);

  /* Canonical tree keys and vehicle data stay English/IDs. Nation and type
     labels are resolved through the one English dictionary. */
  const NATIONS = [
    ["usa", "USA"],
    ["germany", "Germany"],
    ["ussr", "USSR"],
    ["britain", "Great Britain"],
    ["japan", "Japan"],
    ["china", "China"],
    ["italy", "Italy"],
    ["france", "France"],
    ["sweden", "Sweden"],
    ["israel", "Israel"],
  ];
  const NATION_LABELS = Object.fromEntries(NATIONS);
  const TYPES = [
    ["aviation", "aviation"],
    ["army", "army"],
    ["helicopters", "helicopters"],
    ["ships", "ships"],
    ["boats", "boats"],
  ];
  const TYPE_LABELS = Object.fromEntries(TYPES);
  function nationLabel(nation) {
    return t(`nation.${nation}`);
  }
  function typeLabel(type) {
    return t(`type.${type}`);
  }
  /* First available type of a nation, preferring the requested one.  China,
   * Sweden and Israel have no naval trees; switching there while a naval tree
   * is active must land on Aviation instead of leaving a blank board. */
  function availableType(nation, preferred) {
    if (preferred && dataFor(treeKey(nation, preferred))) return preferred;
    for (const [type] of TYPES) {
      if (dataFor(treeKey(nation, type))) return type;
    }
    return null;
  }
  const DEFAULT_TREE = "sweden:aviation";
  const STORAGE_KEY = "wt-tree-v1";
  const STORE_KEY = "wt-tree-profiles-v1";
  const PROFILE_KEY = "wt-tree-profile-v1";
  const ESTIMATE_KEY = "wt-tree-estimate-v1";
  const DEFAULT_PROFILE_ID = "default";
  const MAX_TARGETS_PER_TREE = 16;
  const MAX_TOTAL_TARGETS = 128;
  const MAX_IMPORT_BYTES = 16 * 1024 * 1024;
  const SHARED_PROFILE_ID = "shared:link";
  const PROFILE_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
  const UNSAFE_PROFILE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  /* Profile stores are plain JSON objects. Reject prototype-chain keys as
     profile ids and only read/write own properties, so a crafted import id
     or legacy store cannot reach Object.prototype or resolve inherited
     built-ins as profiles. */
  const isUnsafeProfileKey = (key) =>
    typeof key !== "string" ||
    !key ||
    UNSAFE_PROFILE_KEYS.has(key) ||
    Object.prototype.hasOwnProperty.call(Object.prototype, key);
  const ownProfileEntry = (profiles, id) =>
    profiles && typeof profiles === "object" && !isUnsafeProfileKey(id) && Object.hasOwn(profiles, id)
      ? profiles[id]
      : null;
  const UNDO_LIMIT = 20;
  const STATUS_CLASS = ["open", "researched", "bought"];
  const STATUS_KEYS = ["status.open", "status.researched", "status.bought"];
  const PIN_SVG =
    '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M9 3h6l-1 6 4 3v2H6v-2l4-3-1-6Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M12 14v7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  /* Gate hint icons: a lock for "needed to open the gate", a check for an
     owned gate vehicle. Both inherit the badge colour. */
  const GATE_LOCK_SVG =
    '<svg class="gate-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3.2" y="7" width="9.6" height="6.8" rx="1.4"/><path d="M5.4 7V5.2a2.6 2.6 0 0 1 5.2 0V7"/></svg>';
  const GATE_CHECK_SVG =
    '<svg class="gate-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m3.2 8.4 3.1 3.1 6.5-6.5"/></svg>';

  const $ = (sel) => document.querySelector(sel);
  const brNum = (n) => parseFloat(n.br) || 0;
  const roman = (r) => I18N.roman(r);
  const LOCALE = I18N.LOCALE || "en-US";
  const statusText = (level) => t(STATUS_KEYS[level] || STATUS_KEYS[0]);
  const treeKey = (nation, type) => `${nation}:${type}`;
  const splitKey = (key) => {
    if (typeof key !== "string") return null;
    const index = key.indexOf(":");
    if (index <= 0) return null;
    const nation = key.slice(0, index);
    const type = key.slice(index + 1);
    if (!Object.hasOwn(NATION_LABELS, nation) || !Object.hasOwn(TYPE_LABELS, type)) return null;
    return { nation, type };
  };

  const treeData = new Map();
  const nodeIds = new Map();
  const allNodeIds = new Set();
  /* Every id belongs to exactly one tree group; used to avoid creating all
     44 cores just to normalize a payload's status. */
  const idToTreeKey = new Map();
  /* Lightweight rank lookup per researchable node and per tree: start-rank
     normalization works from the tree payload directly and never creates a
     core for a tree that is not active. */
  const nodeRanks = new Map();
  const treeRankSets = new Map();
  /* Premium/event/squadron vehicles are kept apart from the researchable
     nodes so chains, rank gates and the solver never see them. */
  const extraIds = new Map();
  for (const [nation] of NATIONS) {
    const types = TREES[nation];
    if (!types) continue;
    for (const [type] of TYPES) {
      const data = types[type];
      if (!data || !Array.isArray(data.segments)) continue;
      const key = treeKey(nation, type);
      treeData.set(key, data);
      const ids = new Set();
      const ranks = new Set();
      for (const segment of data.segments) {
        for (const node of [...(segment.main || []), ...(segment.optional || [])]) {
          if (node && typeof node.id === "string") {
            ids.add(node.id);
            allNodeIds.add(node.id);
            idToTreeKey.set(node.id, key);
            const rank = Number(node.rank);
            if (Number.isFinite(rank) && rank >= 1) {
              nodeRanks.set(node.id, Math.trunc(rank));
              ranks.add(Math.trunc(rank));
            }
          }
        }
      }
      nodeIds.set(key, ids);
      treeRankSets.set(key, [...ranks].sort((a, b) => a - b));
      const extras = window.WTTreeCore.normalizeExtras(data);
      const extraSet = new Set();
      for (const node of extras) {
        extraSet.add(node.id);
        allNodeIds.add(node.id);
        idToTreeKey.set(node.id, key);
      }
      extraIds.set(key, extraSet);
    }
  }

  const cores = new Map();
  function coreFor(nation, type) {
    const key = treeKey(nation, type);
    if (cores.has(key)) return cores.get(key);
    const data = treeData.get(key);
    if (!data) return null;
    const core = window.WTTreeCore.create(data);
    cores.set(key, core);
    return core;
  }

  function dataFor(key) {
    return treeData.get(key) || null;
  }

  function coreForKey(key) {
    const parts = splitKey(key);
    return parts ? coreFor(parts.nation, parts.type) : null;
  }

  function defaultTarget(data, key) {
    const ids = nodeIds.get(key);
    if (data && typeof data.targetDefault === "string" && ids && ids.has(data.targetDefault)) {
      return data.targetDefault;
    }
    const nodes = [];
    for (const segment of (data && data.segments) || []) {
      nodes.push(...(segment.main || []), ...(segment.optional || []));
    }
    return nodes.length ? nodes[nodes.length - 1].id : "";
  }

  const ui = {
    nation: "sweden",
    type: "aviation",
    status: {},
    targets: {},
    crew: false,
    search: "",
    /* "all" | "researchable" | "premium" | "event" | "squadron" */
    filter: "all",
    avgRp: "",
    avgSl: "",
    log: [],
    lastResult: null,
    booted: false,
    profileId: DEFAULT_PROFILE_ID,
    profileName: "default",
    profiles: [],
    profileBusy: false,
  };
  const FILTERS = ["all", "researchable", "premium", "event", "squadron"];
  const PLAN_TABS = ["plan", "gates", "spending", "extras", "estimate"];
  /* Global search: one flat index over WT_TREES, built lazily on the first
     open (button, Ctrl/Cmd+K or "/"), never at boot. Input is debounced by
     100 ms; the list is capped and the UI reports the full match count. */
  const GLOBAL_SEARCH_LIMIT = 24;
  const GLOBAL_SEARCH_DEBOUNCE_MS = 100;
  let globalSearchTimer = null;
  const globalSearch = {
    index: null,
    items: [],
    active: -1,
    opener: null,
    pending: null,
    query: "",
  };
  /* Progress storage can fail (quota, blocked storage, private mode). The
     badge must not keep claiming "Saved locally" after such a write. */
  let storeState = { ok: true, reason: null, checked: false };
  const STORE_REASON_KEYS = {
    quota: "tree.store.reason.quota",
    security: "tree.store.reason.security",
    unavailable: "tree.store.reason.unavailable",
    unknown: "tree.store.reason.unknown",
  };

  const KIND_LABELS = { premium: "Premium", event: "Event", squadron: "Squadron" };
  function kindLabel(kind) {
    return t(`kind.${kind && Object.hasOwn(KIND_LABELS, kind) ? kind : "researchable"}`);
  }

  let toastTimer = null;
  let bootNote = null;
  let updateStatus = null;
  let updateRetryTimer = null;
  /* The extras column starts collapsed so the board stays calm; the toggle
     opens it on demand. The state is a view preference only and never touches
     progress/share. */
  let extrasCollapsed = true;
  /* The Plan & details card is tabbed; the Extras table is built lazily when
     its tab is opened. Every render marks it dirty. */
  let activePlanTab = "plan";
  let extrasPanelDirty = true;
  let settingsOpener = null;
  let helpOpener = null;
  let planSheetOpener = null;
  let planSheetWasModal = false;
  let gridResizeObserver = null;
  let shareViewUnsaved = false;
  let pendingImportConflict = null;
  let vehicleNameMap = null;

  function normalizeTargetIds(ids, key) {
    const valid = nodeIds.get(key);
    const extras = extraIds.get(key);
    const out = [];
    const known = (id) => (valid && valid.has(id)) || (extras && extras.has(id));
    if (!valid || !Array.isArray(ids)) return out;
    for (const id of ids) {
      if (typeof id !== "string" || !known(id) || out.includes(id)) continue;
      out.push(id);
      if (out.length >= MAX_TARGETS_PER_TREE) break;
    }
    return out;
  }

  function activeKey() {
    return treeKey(ui.nation, ui.type);
  }

  function activeData() {
    return dataFor(activeKey());
  }

  function activeCore() {
    return coreFor(ui.nation, ui.type);
  }

  function targetEntry(key) {
    if (!ui.targets[key]) {
      const data = dataFor(key);
      if (!data) return null;
      const fallback = defaultTarget(data, key);
      ui.targets[key] = { ids: fallback ? [fallback] : [], o: "rp", r: 1 };
    }
    return ui.targets[key];
  }

  function ensureTarget(key) {
    const entry = targetEntry(key);
    if (!entry) return;
    entry.ids = normalizeTargetIds(entry.ids, key);
    if (entry.o !== "sl") entry.o = "rp";
    entry.r = normalizeStartRank(entry.r, key, entry.ids);
  }

  /* Start rank of a target list: one of the ranks that actually contain
   * researchable vehicles (1..maxRank). A tree may start above rank I (the
   * Israeli trees start at IV), so an unavailable rank snaps up to the next
   * one that exists instead of producing a blank select. Normalize against
   * the target tree, not the active one: a payload may carry several trees.
   * Ranks at or above the highest open researchable target are ignored by the
   * solver (they never change the plan); they are not offered and an ignored
   * stored value is reset to the tree's first rank instead of being persisted
   * (e.g. never keep r=9 for a rank-IX target). This reads ranks/target
   * ranks from the tree payload, never from core.create(). */
  function treeRanksFor(key) {
    const ranks = key ? treeRankSets.get(key) : null;
    if (ranks && ranks.length) return ranks;
    return [1];
  }

  function treeStartState(key, targetIds) {
    const ranks = treeRanksFor(key);
    const ids =
      targetIds !== undefined
        ? targetIds
        : key && ui.targets[key]
          ? ui.targets[key].ids
          : [];
    return window.WTTreeCore.startRankState(ranks, nodeRanks, ids, ui.status);
  }

  function startRankChoices(key, targetIds) {
    return treeStartState(key, targetIds);
  }

  function normalizeStartRank(value, key, targetIds) {
    return window.WTTreeCore.normalizeStartRank(value, treeStartState(key, targetIds));
  }

  function activeStartRank() {
    const key = activeKey();
    const entry = ui.targets[key];
    if (!entry) return treeRanksFor(key)[0] || 1;
    ensureTarget(key);
    return entry.r;
  }

  function activeTargetIds() {
    const key = activeKey();
    const entry = ui.targets[key];
    if (!entry) return [];
    ensureTarget(key);
    return entry.ids.slice();
  }

  function totalTargetCount() {
    let total = 0;
    for (const entry of Object.values(ui.targets)) {
      if (entry && Array.isArray(entry.ids)) total += entry.ids.length;
    }
    return total;
  }

  function activeObjective() {
    const key = activeKey();
    const entry = ui.targets[key];
    if (!entry) return "rp";
    ensureTarget(key);
    return entry.o === "sl" ? "sl" : "rp";
  }

  function treeStatus(core) {
    const out = {};
    if (!core) return out;
    for (const id of core.byId.keys()) {
      const level = ui.status[id] || 0;
      if (level > 0) out[id] = level;
    }
    return out;
  }

  function normalizeGlobalStatus(status) {
    const out = {};
    /* Group only the ids that are present; creating a core (and its solver
     * arrays) for a tree without status would make the boot touch all 44
     * trees. Trees are still created lazily when selected. */
    const grouped = new Map();
    for (const [id, level] of Object.entries(status || {})) {
      const key = idToTreeKey.get(id);
      if (!key) continue;
      if (!grouped.has(key)) grouped.set(key, {});
      grouped.get(key)[id] = level;
    }
    for (const [key, subset] of grouped) {
      const core = coreForKey(key);
      if (core) Object.assign(out, core.normalizeStatus(subset));
    }
    return out;
  }

  function replaceTreeStatus(core, nextTreeStatus) {
    if (!core) return;
    for (const id of [...core.byId.keys()]) delete ui.status[id];
    Object.assign(ui.status, nextTreeStatus);
  }

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[c]));
  }

  function nodeOrder(n) {
    return n._kind === "main" ? n._mainIndex * 100 : n._parentIndex * 100 + 50 + n._optIndex;
  }

  /* "Rank VII" / "no rank" — an extra without a datamine rank must not be
   * printed as "Rank null" anywhere. */
  function rankText(n) {
    return n.rank == null ? t("extras.noRankNote") : t("node.rank", { rank: roman(n.rank) });
  }

  function priceText(node) {
    return I18N.formatPrice(node);
  }

  function payload() {
    const key = activeKey();
    const trees = {};
    for (const [treeKeyValue, value] of Object.entries(ui.targets)) {
      if (!dataFor(treeKeyValue) || !value) continue;
      const ids = normalizeTargetIds(value.ids, treeKeyValue);
      trees[treeKeyValue] = {
        ids,
        t: ids[0] || "",
        o: value.o === "sl" ? "sl" : "rp",
        r: normalizeStartRank(value.r, treeKeyValue, ids),
      };
    }
    const active = trees[key] || { ids: [], t: "", o: "rp", r: 1 };
    return {
      v: 3,
      tree: key,
      t: active.t,
      o: active.o,
      r: active.r,
      trees,
      c: ui.crew ? 1 : 0,
      s: ui.status,
    };
  }

  function encodePayload() {
    return window.WTTreeCore.encodeShare(payload(), { trees: TREES });
  }

  function decodePayload(str) {
    return window.WTTreeCore.decodeShare(str, { trees: TREES });
  }

  /* The share link is language-neutral: only #s=/#state= payloads are read.
     location.hash starts with "#", and other hash parameters may precede the
     payload, so accept both the leading "#" and a later "&". */
  function hashPayloadParam() {
    const m = (location.hash || "").match(/(?:^|[#&])(?:s|state)=([^&]+)/);
    return m ? m[1] : null;
  }

  function readHashPayload() {
    const value = hashPayloadParam();
    if (!value) return null;
    try {
      return decodePayload(value);
    } catch (err) {
      return null;
    }
  }

  /* Search text and the extras kind filter are view state. Loading another
     payload/profile must reset them so the new tree is not left dimmed or
     with its extras hidden by a filter from the previous view. */
  function resetLocalViewState() {
    ui.search = "";
    ui.filter = "all";
    const search = $("#search");
    if (search) search.value = "";
    const statusBar = $(".tree-search-status");
    if (statusBar) statusBar.classList.remove("is-empty");
  }

  function applyPayload(loaded) {
    if (!loaded || typeof loaded !== "object" || Array.isArray(loaded)) return false;
    clearUndo();

    const source =
      loaded.trees && typeof loaded.trees === "object" && !Array.isArray(loaded.trees)
        ? loaded.trees
        : loaded.targets && typeof loaded.targets === "object" && !Array.isArray(loaded.targets)
          ? loaded.targets
          : {};
    const extracted = window.WTTreeCore.payloadTargets(loaded);
    const validKeys = Object.keys(extracted).filter((key) => splitKey(key) && dataFor(key));
    const statusSource =
      loaded.s && typeof loaded.s === "object" && !Array.isArray(loaded.s) ? loaded.s : null;
    const hasKnownStatus =
      !!statusSource &&
      Object.keys(statusSource).some((id) => {
        if (!allNodeIds.has(id)) return false;
        return (Math.max(0, Math.min(2, Number(statusSource[id]) | 0)) > 0);
      });
    const hasLegacyTarget =
      typeof loaded.t === "string" &&
      nodeIds.get(DEFAULT_TREE) &&
      nodeIds.get(DEFAULT_TREE).has(loaded.t);
    const hasLoadedTree =
      typeof loaded.tree === "string" && splitKey(loaded.tree) && dataFor(loaded.tree);
    /* A formally valid JSON hash without any usable tree, target or status
     * must not wipe/block the local profile: report failure so boot falls
     * back to the local profile. */
    if (!validKeys.length && !hasKnownStatus && !hasLegacyTarget && !hasLoadedTree) return false;

    resetLocalViewState();
    ui.status = {};
    ui.targets = {};
    ui.crew = false;

    /* Normalize the loaded status first: the start-rank normalization needs
     * to know which targets are still open (an already owned target no longer
     * limits the selectable start ranks). */
    if (statusSource) {
      const before = {};
      for (const [id, v] of Object.entries(statusSource)) {
        if (!allNodeIds.has(id)) continue;
        const lvl = Math.max(0, Math.min(2, Number(v) | 0));
        if (lvl > 0) before[id] = lvl;
      }
      const after = normalizeGlobalStatus(before);
      const added = Object.keys(after).filter((id) => !before[id]);
      ui.status = after;
      if (added.length) {
        pushLog(callMessage("msg.prefixLoad", { n: added.length }), "info");
      }
    }

    for (const key of validKeys) {
      const value = extracted[key];
      const rawIds = window.WTTreeCore.targetIdsFromValue(source[key]);
      let ids = normalizeTargetIds(value.ids, key);
      if (!ids.length && rawIds.length) {
        // An old link with an invalid target falls back to the tree default;
        // an explicit empty list (reset) stays empty.
        const fallback = defaultTarget(dataFor(key), key);
        ids = fallback ? [fallback] : [];
      }
      ui.targets[key] = {
        ids,
        o: value.objective,
        r: normalizeStartRank(value.startRank, key, ids),
      };
    }

    // v1 share/local payloads only knew the Swedish aviation tree.
    if (!ui.targets[DEFAULT_TREE] && typeof loaded.t === "string") {
      const ids = nodeIds.get(DEFAULT_TREE);
      if (ids && ids.has(loaded.t)) {
        ui.targets[DEFAULT_TREE] = {
          ids: [loaded.t],
          o: loaded.o === "sl" ? "sl" : "rp",
          r: normalizeStartRank(
            loaded.r != null ? loaded.r : loaded.startRank,
            DEFAULT_TREE,
            [loaded.t]
          ),
        };
      }
    }

    let initial = DEFAULT_TREE;
    if (hasLoadedTree) {
      initial = loaded.tree;
    } else if (ui.targets[DEFAULT_TREE]) {
      initial = DEFAULT_TREE;
    } else {
      const first = [...treeData.keys()][0];
      if (first) initial = first;
    }
    const parts = splitKey(initial) || { nation: "sweden", type: "aviation" };
    ui.nation = parts.nation;
    ui.type = parts.type;
    ensureTarget(activeKey());

    /* Enforce the global target budget when loading a payload too (per-tree
     * lists are already capped to MAX_TARGETS_PER_TREE by normalizeTargetIds).
     * The active tree comes first so its targets survive truncation. */
    const cappedKeys = [activeKey(), ...Object.keys(ui.targets).filter((key) => key !== activeKey())];
    let targetTotal = 0;
    for (const key of cappedKeys) {
      const entry = ui.targets[key];
      if (!entry || !Array.isArray(entry.ids)) continue;
      const room = Math.max(0, MAX_TOTAL_TARGETS - targetTotal);
      if (entry.ids.length > room) entry.ids = entry.ids.slice(0, room);
      targetTotal += entry.ids.length;
    }

    ui.crew = !!loaded.c;
    return true;
  }

  function storageReason(err) {
    if (!err) return "unavailable";
    const name = String(err.name || "");
    const code = Number(err.code);
    if (name === "QuotaExceededError" || code === 22 || code === 1014) return "quota";
    if (name === "SecurityError" || name === "InvalidAccessError") return "security";
    if (typeof localStorage === "undefined" || localStorage === null) return "unavailable";
    return "unknown";
  }

  function storeReasonText(reason) {
    return t(Object.hasOwn(STORE_REASON_KEYS, reason) ? STORE_REASON_KEYS[reason] : STORE_REASON_KEYS.unknown);
  }

  function setStoreBadge() {
    const el = $("#storeBadge");
    const text = $("#storeBadgeText");
    if (!el || !text) return;
    if (!storeState.checked) {
      el.dataset.mode = "checking";
      text.textContent = t("tree.store.checking");
      el.title = t("tree.store.title");
      return;
    }
    if (storeState.ok) {
      el.dataset.mode = "local";
      text.textContent = t("tree.store.text");
      el.title = t("tree.store.title");
      return;
    }
    const reason = storeReasonText(storeState.reason);
    el.dataset.mode = "error";
    text.textContent = t("tree.store.notSaved");
    el.title = t("tree.store.errorTitle", { reason });
  }

  /* A write either failed or succeeded. Only a successful write returns the
     badge to "Saved locally"; the toast fires on the transition so repeated
     saves do not spam the activity log. */
  function noteStorageResult(ok, err) {
    const wasOk = storeState.ok;
    if (ok) {
      storeState = { ok: true, reason: null, checked: true };
      setStoreBadge();
      if (!wasOk) toast(callMessage("toast.storageRecovered"), "info");
      return true;
    }
    storeState = { ok: false, reason: storageReason(err), checked: true };
    setStoreBadge();
    if (wasOk) {
      toast(callMessage("toast.storageError", { reason: storeReasonText(storeState.reason) }), "warn");
    }
    return false;
  }

  /* One rule for names created in the dialog and names imported from JSON:
   * 1–64 characters after trimming, no control characters (README promise).
   * The pure validation/slug/duplicate rules live in tree-core.js. */
  function validateProfileName(value) {
    const result = window.WTTreeCore.validateProfileName(value);
    if (!result.ok) throw i18nError(result.error, result.params || undefined);
    return result.name;
  }

  function profileSlug(name) {
    return window.WTTreeCore.profileSlug(name);
  }

  /* Display names must stay distinguishable in the header select and the
     profile list. A duplicate requested name gets a numeric suffix ("(2)",
     "(3)", …) instead of exposing the internal id slug. */
  function uniqueProfileDisplayName(base, taken) {
    return window.WTTreeCore.uniqueProfileDisplayName(base, taken, {
      suffix: (n) => t("profile.duplicateSuffix", { n }),
    });
  }

  /* Errors carry a dictionary key + params so a late catch resolves the
     message through the current dictionary. */
  function i18nError(key, params) {
    const err = new Error(t(key, params));
    err.key = key;
    err.params = params || null;
    return err;
  }
  function errorText(err, fallbackKey) {
    if (err && err.key) return t(err.key, err.params || undefined);
    if (err && err.message) return err.message;
    return fallbackKey ? t(fallbackKey) : "";
  }

  function callMessage(key, params) {
    return { key, params: params || null };
  }
  /* A toast/log entry is either one key or a sequence of key parts; each part
     resolves through the English dictionary when rendered. */
  function messageText(entry) {
    if (!entry) return "";
    if (typeof entry === "string") return entry;
    if (Array.isArray(entry.parts)) {
      return entry.parts
        .filter(Boolean)
        .map((part) => messageText(part))
        .join("");
    }
    return t(entry.key, entry.params || undefined);
  }

  const ProgressStore = {
    memoryStore: null,

    isScratchEntry(id, entry) {
      return window.WTTreeCore.isScratchProfile(id, entry);
    },

    normalizeStore(store) {
      if (!store.profiles || typeof store.profiles !== "object" || Array.isArray(store.profiles)) {
        store.profiles = {};
      }
      for (const key of Object.keys(store.profiles)) {
        if (isUnsafeProfileKey(key)) delete store.profiles[key];
      }
      if (!Object.hasOwn(store.profiles, DEFAULT_PROFILE_ID)) {
        store.profiles[DEFAULT_PROFILE_ID] = { name: "default", payload: null };
      }
      for (const [id, entry] of Object.entries(store.profiles)) {
        if (!entry || typeof entry !== "object") {
          store.profiles[id] = { name: id, payload: null };
          continue;
        }
        if (typeof entry.name !== "string" || !entry.name) entry.name = id;
        if (entry.payload != null && (typeof entry.payload !== "object" || Array.isArray(entry.payload))) {
          entry.payload = null;
        }
        if (id === SHARED_PROFILE_ID) entry.scratch = true;
      }
      if (typeof store.active !== "string" || !ownProfileEntry(store.profiles, store.active)) {
        store.active = DEFAULT_PROFILE_ID;
      }
      return store;
    },

    cloneStore(store) {
      return JSON.parse(JSON.stringify(store));
    },

    readStore() {
      try {
        const raw = localStorage.getItem(STORE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && parsed.profiles && typeof parsed.profiles === "object") {
            this.memoryStore = this.normalizeStore(parsed);
            return this.memoryStore;
          }
        }
      } catch (err) {
        /* fall through to migration / in-memory store */
      }
      if (this.memoryStore) return this.memoryStore;

      const store = this.normalizeStore({ version: 1, active: DEFAULT_PROFILE_ID, profiles: {} });
      try {
        const old = localStorage.getItem(STORAGE_KEY);
        if (old) {
          const parsed = JSON.parse(old);
          if (parsed && typeof parsed === "object") {
            store.profiles[DEFAULT_PROFILE_ID].payload = parsed;
          }
        }
      } catch (err) {
        /* ignore corrupt legacy state */
      }
      try {
        const active = localStorage.getItem(PROFILE_KEY);
        if (active && ownProfileEntry(store.profiles, active)) store.active = active;
      } catch (err) {
        /* ignore unavailable storage */
      }
      this.writeStore(store);
      return store;
    },

    writeStore(store) {
      const previous = this.memoryStore;
      this.memoryStore = store;
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify(store));
        noteStorageResult(true);
        return true;
      } catch (err) {
        /* Keep the previous store (in memory and in localStorage): a failed
           write never persists a partial profile list or a half-imported
           batch. The visitor sees that the progress is not saved. */
        this.memoryStore = previous;
        noteStorageResult(false, err);
        return false;
      }
    },

    initialProfileId() {
      const store = this.readStore();
      try {
        const saved = localStorage.getItem(PROFILE_KEY);
        if (saved && ownProfileEntry(store.profiles, saved)) return saved;
      } catch (err) {
        /* ignore */
      }
      return store.active || DEFAULT_PROFILE_ID;
    },

    setActiveProfile(id) {
      if (isUnsafeProfileKey(id)) return;
      const store = this.cloneStore(this.readStore());
      if (!ownProfileEntry(store.profiles, id)) store.profiles[id] = { name: id, payload: null };
      store.active = id;
      this.writeStore(store);
      try {
        localStorage.setItem(PROFILE_KEY, id);
      } catch (err) {
        noteStorageResult(false, err);
      }
    },

    /* The stored active local profile, never the scratch share view. Used
       when the share hash disappears (Back) so edits return to a profile
       that survives a reload. */
    activeLocalProfileId() {
      const store = this.readStore();
      let saved = null;
      try {
        saved = localStorage.getItem(PROFILE_KEY);
      } catch (err) {
        /* ignore unavailable storage */
      }
      return window.WTTreeCore.activeLocalProfileId(store, saved);
    },

    listLocalProfiles() {
      const store = this.readStore();
      const collator = new Intl.Collator(LOCALE);
      const list = Object.entries(store.profiles)
        .map(([id, entry]) => ({
          id,
          name: entry.name || id,
          createdAt: null,
          updatedAt: null,
          isDefault: id === DEFAULT_PROFILE_ID,
          scratch: this.isScratchEntry(id, entry),
        }))
        .sort(
          (a, b) =>
            (a.id !== DEFAULT_PROFILE_ID) - (b.id !== DEFAULT_PROFILE_ID) ||
            collator.compare(a.name, b.name)
        );
      /* Also disambiguate legacy duplicate names on display without rewriting
         the store; new profiles and renames get their unique name stored. */
      const taken = [];
      for (const profile of list) {
        profile.name = uniqueProfileDisplayName(
          profile.name || (profile.id === DEFAULT_PROFILE_ID ? "default" : t("imp.importName")),
          taken
        );
        taken.push(profile.name);
      }
      return list;
    },

    profileCount(store) {
      return Object.entries(store.profiles).filter(
        ([id, entry]) => !this.isScratchEntry(id, entry)
      ).length;
    },

    uniqueIdInStore(store, name) {
      return window.WTTreeCore.uniqueProfileId(store.profiles, name);
    },

    uniqueLocalId(name) {
      return this.uniqueIdInStore(this.readStore(), name);
    },

    createLocalProfile(name) {
      const cleanName = validateProfileName(name);
      if (cleanName.toLowerCase() === DEFAULT_PROFILE_ID) throw i18nError("err.nameReserved");
      const store = this.cloneStore(this.readStore());
      if (this.profileCount(store) >= 50) {
        throw i18nError("err.maxProfiles");
      }
      const taken = Object.entries(store.profiles).map(([, entry]) => (entry && entry.name) || "");
      const displayName = uniqueProfileDisplayName(cleanName, taken);
      const id = this.uniqueIdInStore(store, cleanName);
      store.profiles[id] = { name: displayName, payload: null };
      if (!this.writeStore(store)) return false;
      return { id, name: displayName, createdAt: null, updatedAt: null, isDefault: false };
    },

    renameLocalProfile(id, name) {
      const store = this.cloneStore(this.readStore());
      const entry = ownProfileEntry(store.profiles, id);
      if (!entry) throw i18nError("err.profileNotFound");
      const cleanName = validateProfileName(name);
      if (id !== DEFAULT_PROFILE_ID && cleanName.toLowerCase() === DEFAULT_PROFILE_ID) {
        throw i18nError("err.nameReserved");
      }
      const taken = Object.entries(store.profiles)
        .filter(([profileId]) => profileId !== id)
        .map(([, item]) => (item && item.name) || "");
      const displayName = uniqueProfileDisplayName(cleanName, taken);
      entry.name = displayName;
      if (!this.writeStore(store)) return false;
      return { id, name: displayName, createdAt: null, updatedAt: null, isDefault: id === DEFAULT_PROFILE_ID };
    },

    deleteLocalProfile(id) {
      if (id === DEFAULT_PROFILE_ID) throw i18nError("err.defaultDelete");
      if (isUnsafeProfileKey(id)) return;
      const store = this.cloneStore(this.readStore());
      if (!ownProfileEntry(store.profiles, id)) return;
      delete store.profiles[id];
      if (store.active === id) store.active = DEFAULT_PROFILE_ID;
      this.writeStore(store);
      try {
        if (localStorage.getItem(PROFILE_KEY) === id) {
          localStorage.removeItem(PROFILE_KEY);
        }
      } catch (err) {
        noteStorageResult(false, err);
      }
    },

    ensureScratchProfile(name) {
      const store = this.cloneStore(this.readStore());
      const baseName = String(name || "Shared link").slice(0, 64);
      const taken = Object.entries(store.profiles).map(([, entry]) => (entry && entry.name) || "");
      let existingId = null;
      for (const [id, entry] of Object.entries(store.profiles)) {
        if (this.isScratchEntry(id, entry)) {
          existingId = id;
          break;
        }
      }
      if (existingId) {
        const entry = store.profiles[existingId];
        if (!entry.scratch) entry.scratch = true;
        return {
          id: existingId,
          name: entry.name || uniqueProfileDisplayName(baseName, taken),
          scratch: true,
          created: false,
        };
      }
      const cleanName = uniqueProfileDisplayName(baseName, taken);
      let id = SHARED_PROFILE_ID;
      let suffix = 2;
      while (Object.hasOwn(store.profiles, id)) {
        id = `${SHARED_PROFILE_ID}:${suffix}`;
        suffix += 1;
      }
      store.profiles[id] = { name: cleanName, payload: null, scratch: true };
      if (!this.writeStore(store)) return null;
      return { id, name: cleanName, scratch: true, created: true };
    },

    /* Atomically apply a store mutation in memory and write it exactly once.
       Any throw or storage failure leaves the old store untouched. */
    updateLocalStore(mutator) {
      const previousMemory = this.memoryStore;
      const current = this.readStore();
      const next = this.cloneStore(current);
      const result = mutator(next);
      if (!this.writeStore(next)) {
        this.memoryStore = previousMemory;
        return { ok: false, result: null };
      }
      return { ok: true, result };
    },

    /* Import validated profiles with ONE store write. In additive mode every
       item gets a fresh non-reserved id and the store keeps existing profiles;
       restore mode replaces the whole profile store (full backup). */
    importProfiles(prepared, options) {
      const restore = !!(options && options.restore);
      return this.updateLocalStore((store) => {
        if (restore) {
          store.profiles = {};
          store.active = DEFAULT_PROFILE_ID;
        } else if (this.profileCount(store) + prepared.length > 50) {
          throw i18nError("imp.tooManyTotal");
        }
        const created = [];
        const usedIds = new Set();
        for (const item of prepared) {
          let id;
          const preferred = item.preferredId;
          if (restore && item.isDefault) {
            id = DEFAULT_PROFILE_ID;
            usedIds.add(DEFAULT_PROFILE_ID);
          } else if (
            restore &&
            typeof preferred === "string" &&
            PROFILE_ID_RE.test(preferred) &&
            !isUnsafeProfileKey(preferred) &&
            preferred !== DEFAULT_PROFILE_ID &&
            preferred !== SHARED_PROFILE_ID &&
            !usedIds.has(preferred) &&
            !Object.hasOwn(store.profiles, preferred)
          ) {
            id = preferred;
            usedIds.add(id);
          } else {
            id = this.uniqueIdInStore(store, item.name);
            usedIds.add(id);
          }
          store.profiles[id] = { name: item.name, payload: item.imported.payload };
          created.push({
            id,
            name: item.name,
            isDefault: id === DEFAULT_PROFILE_ID,
            scratch: false,
          });
        }
        if (restore && !Object.hasOwn(store.profiles, DEFAULT_PROFILE_ID)) {
          store.profiles[DEFAULT_PROFILE_ID] = { name: "default", payload: null };
          created.unshift({ id: DEFAULT_PROFILE_ID, name: "default", isDefault: true, scratch: false });
        }
        if (restore) {
          store.active = DEFAULT_PROFILE_ID;
        } else if (created.length) {
          store.active = created[created.length - 1].id;
        }
        return { created, active: store.active };
      });
    },

    /* Replace ONLY the payload of an existing non-scratch local profile with
       a validated imported payload, keeping its id, name and isDefault and
       making it active. One atomic store write: a failed write leaves the old
       store untouched (the 50-profile cap never applies to an override). */
    overrideLocalProfile(id, importedPayload) {
      if (isUnsafeProfileKey(id)) return { ok: false, result: null };
      return this.updateLocalStore((store) => {
        const entry = ownProfileEntry(store.profiles, id);
        if (!entry || this.isScratchEntry(id, entry)) throw i18nError("err.profileNotFound");
        entry.payload = importedPayload;
        store.active = id;
        return {
          id,
          name: entry.name || (id === DEFAULT_PROFILE_ID ? "default" : id),
          isDefault: id === DEFAULT_PROFILE_ID,
          scratch: false,
        };
      });
    },

    readLocal(profileId) {
      const id = profileId || ui.profileId;
      const store = this.readStore();
      const entry = ownProfileEntry(store.profiles, id);
      return entry && entry.payload ? entry.payload : null;
    },

    writeLocal(profileIdOrPayload, maybePayload) {
      let profileId = ui.profileId;
      let p = profileIdOrPayload;
      if (typeof profileIdOrPayload === "string") {
        profileId = profileIdOrPayload;
        p = maybePayload;
      }
      if (isUnsafeProfileKey(profileId)) return false;
      const store = this.cloneStore(this.readStore());
      if (!ownProfileEntry(store.profiles, profileId)) {
        store.profiles[profileId] = {
          name: profileId === DEFAULT_PROFILE_ID ? "default" : profileId,
          payload: null,
        };
      }
      const entry = ownProfileEntry(store.profiles, profileId);
      if (!entry) return false;
      entry.payload = p;
      if (!entry.name) entry.name = profileId;
      return this.writeStore(store);
    },

    async loadProfiles() {
      setStoreBadge();
      return this.listLocalProfiles();
    },

    async load() {
      const local = this.readLocal(ui.profileId);
      setStoreBadge();
      return { source: local ? "local" : "none", payload: local };
    },

    queueSave(p) {
      this.writeLocal(ui.profileId, p);
      syncHash();
    },

    async flushNow() {
      if (shareViewUnsaved) return;
      this.writeLocal(ui.profileId, payload());
    },
  };

  function saveState() {
    if (shareViewUnsaved) return;
    ProgressStore.queueSave(payload());
  }

  function syncHash() {
    if (!hashPayloadParam()) return;
    const enc = encodePayload();
    const base = location.pathname + location.search;
    try {
      history.replaceState(null, "", `${base}#s=${enc}`);
    } catch (err) {
      try {
        location.hash = `s=${enc}`;
      } catch (err2) {
        /* ignore */
      }
    }
  }

  function clearHash() {
    if (!location.hash) return;
    try {
      history.replaceState(null, "", location.pathname + location.search);
    } catch (err) {
      try {
        location.hash = "";
      } catch (err2) {
        /* ignore */
      }
    }
  }

  /* Undo: before every progress/target/preset mutation a snapshot of the
     whole relevant state is pushed (max 20 entries). Ctrl/Cmd+Z or the Undo
     button restores it. The stack is cleared on profile/share changes. */
  const undoStack = [];
  let applyingUndo = false;

  function snapshotForUndo() {
    return {
      status: { ...ui.status },
      targets: JSON.parse(JSON.stringify(ui.targets)),
      crew: !!ui.crew,
    };
  }

  function updateUndoButton() {
    const btn = $("#undoBtn");
    if (!btn) return;
    btn.disabled = undoStack.length === 0;
    btn.setAttribute("aria-disabled", undoStack.length === 0 ? "true" : "false");
  }

  function pushUndo() {
    if (applyingUndo) return;
    undoStack.push(snapshotForUndo());
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    updateUndoButton();
  }

  function clearUndo() {
    undoStack.length = 0;
    updateUndoButton();
  }

  function undoLastChange() {
    if (!undoStack.length) return;
    const snapshot = undoStack.pop();
    applyingUndo = true;
    try {
      ui.status = { ...snapshot.status };
      ui.targets = JSON.parse(JSON.stringify(snapshot.targets));
      ui.crew = !!snapshot.crew;
      ensureTarget(activeKey());
      const crew = $("#crew");
      if (crew) crew.checked = ui.crew;
      buildTargetSelect();
      buildStartSelect();
      updateObjectiveButtons();
      saveState();
      renderAll();
      toast(callMessage("toast.undo"), "info");
    } finally {
      applyingUndo = false;
      updateUndoButton();
    }
  }

  function pushLog(message, tone, stamp) {
    const time = stamp || I18N.timeOnly(new Date());
    ui.log.unshift({ time, message, tone: tone || "info" });
    if (ui.log.length > 8) ui.log.length = 8;
    renderLog();
  }

  function renderLog() {
    const el = $("#logList");
    if (!el) return;
    el.innerHTML = ui.log
      .map((item) => `<div class="log-item ${esc(item.tone)}"><span>${esc(item.time)}</span>${esc(messageText(item.message))}</div>`)
      .join("");
  }

  function toast(message, tone) {
    pushLog(message, tone);
    const box = $("#toastBox");
    if (!box) return;
    const toneClass =
      tone === "buy" ? "flash--success" : tone === "warn" ? "flash--warning" : "flash--info";
    box.textContent = messageText(message);
    box.className = `flash ${toneClass} show`;
    box.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      box.className = "flash";
      box.hidden = true;
    }, 4600);
  }

  /* Keep the active nation tab inside the horizontally scrollable strip
     without scrolling the page. */
  function keepNationTabVisible(strip, btn) {
    if (!strip || !btn || strip.scrollWidth <= strip.clientWidth + 1) return;
    const sr = strip.getBoundingClientRect();
    const br = btn.getBoundingClientRect();
    if (!sr.width || !br.width) return;
    const pad = 8;
    if (br.left < sr.left + pad) strip.scrollLeft -= sr.left + pad - br.left;
    else if (br.right > sr.right - pad) strip.scrollLeft += br.right - (sr.right - pad);
  }

  /* Nation tab strip: built once and updated in place, so switching never
     rebuilds the buttons or drops keyboard focus. The active tab gets
     aria-pressed="true" and the blue underline. */
  function buildNationTabs() {
    const strip = $("#nationTabs");
    if (!strip) return;
    const nations = NATIONS.filter(([key]) =>
      TYPES.some(([type]) => !!dataFor(treeKey(key, type)))
    );
    if (strip.querySelectorAll("[data-nation]").length !== nations.length) {
      strip.innerHTML = "";
      for (const [key] of nations) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "nation-tab";
        btn.dataset.nation = key;
        btn.textContent = nationLabel(key);
        btn.setAttribute("aria-pressed", "false");
        strip.appendChild(btn);
      }
    }
    let activeBtn = null;
    for (const btn of strip.querySelectorAll("[data-nation]")) {
      const active = btn.dataset.nation === ui.nation;
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.classList.toggle("is-active", active);
      if (active) activeBtn = btn;
    }
    if (activeBtn) keepNationTabVisible(strip, activeBtn);
  }

  /* One compact tree switcher: a horizontal nation tab strip and a type
     select, with unavailable naval types disabled and explained by their
     title. */
  function buildTreeSelectors() {
    buildNationTabs();
    const typeSel = $("#treeType");
    if (!typeSel) return;
    const focused = document.activeElement === typeSel;
    typeSel.innerHTML = "";
    for (const [key] of TYPES) {
      const available = !!dataFor(treeKey(ui.nation, key));
      const opt = document.createElement("option");
      opt.value = key;
      opt.textContent = typeLabel(key);
      opt.disabled = !available;
      if (!available) {
        opt.title = t("tree.type.unavailable", {
          nation: nationLabel(ui.nation),
          type: typeLabel(key),
        });
      }
      typeSel.appendChild(opt);
    }
    const availableTypes = TYPES.filter(([key]) => !!dataFor(treeKey(ui.nation, key))).map(
      ([key]) => key
    );
    typeSel.value = availableTypes.includes(ui.type) ? ui.type : availableTypes[0] || ui.type;
    if (focused) typeSel.focus({ preventScroll: true });
  }

  /* The header badge only states the age of the data a visitor is looking at.
   * Updater details (commit, interval, last attempt, errors) stay in
   * /update-status.json for operators and are deliberately not part of the
   * page, which keeps the footer free of technical status text. */
  function renderUpdateStatus() {
    const badge = $("#updateBadge");
    const dateTop = $("#dataDateTop");
    const data = activeData();
    const dataDate = (data && data.dataDate) || (updateStatus && updateStatus.dataDate) || t("misc.dash");
    if (dateTop) dateTop.textContent = dataDate;
    if (!badge) return;

    if (!updateStatus) {
      badge.dataset.status = "unknown";
      badge.title = t("tree.update.badgeTitle", { date: dataDate });
      return;
    }

    badge.dataset.status = updateStatus.status === "error" ? "error" : updateStatus.status === "ok" ? "ok" : "unknown";
    badge.title = t("tree.update.badgeTitle", { date: dataDate });
    // A failed update keeps serving the previous stand; visitors only need
    // that the data shown is older than the last successful refresh.
    if (badge.dataset.status === "error") {
      const lastSuccess = updateStatus.lastSuccess || updateStatus.dataDate;
      if (lastSuccess) badge.title = t("tree.update.stale", { date: I18N.dateTime(lastSuccess) });
    }
  }

  /* Dataset totals for the visitor footer: the number of existing trees is
   * derived from WT_TREES, never hardcoded (fewer if a nation has no naval
   * block). */
  function datasetStats() {
    let trees = 0;
    let researchable = 0;
    for (const types of Object.values(TREES || {})) {
      for (const tree of Object.values(types || {})) {
        if (!tree || !Array.isArray(tree.segments)) continue;
        trees += 1;
        for (const segment of tree.segments) {
          researchable += (segment.main || []).length + (segment.optional || []).length;
        }
      }
    }
    return { trees, researchable };
  }

  /* The data date sits inside the footer text (notes.data): the span is
   * filled after boot and on every tree change. */
  function renderFooterDate(data) {
    const date = $("#dataDate");
    if (date) {
      const stand = data || activeData();
      const text = (stand && stand.dataDate) || t("misc.dash");
      if (date.textContent !== text) date.textContent = text;
    }
    const trees = $("#footerTrees");
    if (trees) {
      const text = t("notes.trees", { count: fmt(datasetStats().trees) });
      if (trees.textContent !== text) trees.textContent = text;
    }
  }

  async function loadUpdateStatus() {
    // file:// cannot fetch a sibling file in every browser; skip it so the
    // offline page stays free of console errors.
    if (window.location.protocol === "file:") return;
    const result = await requestUpdateStatus();
    if (!result.ok) {
      renderUpdateStatus();
      if (result.networkError) scheduleUpdateStatusRetry();
      return;
    }
    updateStatus = result.payload;
    renderUpdateStatus();
  }

  /* The status file only exists next to a container/updater. A static host
   * (or the local preview) answers 404 without a status; that is not an
   * error, so the page simply keeps the data date from grind-data.js. */
  async function requestUpdateStatus() {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 1500) : null;
    try {
      const response = await fetch("update-status.json", {
        cache: "no-store",
        signal: controller ? controller.signal : undefined,
      });
      if (!response.ok) return { ok: false, networkError: false };
      const payload = await response.json();
      if (!payload || typeof payload !== "object") return { ok: false, networkError: false };
      return { ok: true, payload };
    } catch (err) {
      return { ok: false, networkError: true };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /* One retry after a network error, so a transient failure does not leave
     the badge unknown forever. The page never polls a missing file. */
  function scheduleUpdateStatusRetry() {
    if (updateRetryTimer) return;
    updateRetryTimer = setTimeout(async () => {
      updateRetryTimer = null;
      if (updateStatus) return;
      const result = await requestUpdateStatus();
      if (!result.ok) {
        renderUpdateStatus();
        return;
      }
      updateStatus = result.payload;
      renderUpdateStatus();
    }, 5000);
  }

  function updateTreeChrome() {
    const data = activeData();
    const core = activeCore();
    if (!data || !core) return;
    updateQuickStartLabels(core);
    const nation = nationLabel(ui.nation);
    const type = typeLabel(ui.type);
    const subtitle = $("#pageSubtitle");
    if (subtitle) subtitle.textContent = t("tree.subtitle", { nation, type });
    const title = $("#boardTitle");
    if (title) title.textContent = t("tree.board.title", { nation, type });
    const board = $(".tree-board");
    if (board) board.setAttribute("aria-label", t("tree.board.aria", { nation, type }));
    const boardMeta = $("#treeBoardMeta");
    if (boardMeta) {
      const lines = [...new Set(core.segments.map((s) => s.line))].sort((a, b) => a - b);
      const extras = core.extras.length
        ? t("tree.board.metaExtras", { count: fmt(core.extras.length) })
        : "";
      const displayRanks = core.extrasByRankColumn().ranks.map((entry) => entry.rank);
      const firstRank = displayRanks[0] || (core.ranks && core.ranks[0]) || 1;
      const lastRank = displayRanks.length ? displayRanks[displayRanks.length - 1] : core.maxRank;
      boardMeta.textContent = t("tree.board.meta", {
        count: fmt(core.nodes.filter((n) => !n._extra).length),
        first: roman(firstRank),
        last: roman(lastRank),
        lines: fmt(lines.length),
        extras,
      });
    }
    renderUpdateStatus();
    renderFooterDate(data);
    document.title = t("meta.tree.title", { nation, type });
  }

  function buildTargetSelect() {
    const sel = $("#targetSelect");
    const core = activeCore();
    if (!sel || !core) return;
    const collator = new Intl.Collator(LOCALE);
    const researchable = core.nodes
      .filter((n) => !n._extra)
      .sort((a, b) => a.rank - b.rank || brNum(a) - brNum(b) || collator.compare(a.name, b.name));
    const extras = core.extras
      .slice()
      .sort((a, b) => a.rank - b.rank || collator.compare(a.name, b.name));
    const selected = new Set(activeTargetIds());
    sel.innerHTML = "";
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = t("tree.targetAdd.placeholder");
    sel.appendChild(placeholder);
    const group = document.createElement("optgroup");
    group.label = t("extras.researchable");
    for (const n of researchable) {
      const opt = document.createElement("option");
      opt.value = n.id;
      opt.textContent = `${n.name} · ${t("node.rank", { rank: roman(n.rank) })} · BR ${n.br}${
        selected.has(n.id) ? ` · ${t("legend.planTarget")}` : ""
      }`;
      group.appendChild(opt);
    }
    sel.appendChild(group);
    if (extras.length) {
      const extraGroup = document.createElement("optgroup");
      extraGroup.label = t("extras.targetAddGroup");
      for (const n of extras) {
        const opt = document.createElement("option");
        opt.value = n.id;
        opt.textContent = `${n.name} · ${kindLabel(n.kind)} · ${rankText(n)} · BR ${n.br} · ${priceText(
          n
        )}${selected.has(n.id) ? ` · ${t("legend.planTarget")}` : ""}`;
        extraGroup.appendChild(opt);
      }
      sel.appendChild(extraGroup);
    }
    sel.value = "";
  }

  /* Start rank: every rank that actually contains researchable vehicles.
   * Israeli trees start at IV, so the select must not offer I–III. Ranks at
   * or above the highest open researchable target are ignored by the solver:
   * they are not offered and the hint below the select explains the limit. */
  function buildStartSelect() {
    const sel = $("#startRank");
    const core = activeCore();
    if (!sel || !core) return;
    const key = activeKey();
    const focused = document.activeElement === sel;
    const entry = ui.targets[key] || null;
    if (entry) ensureTarget(key);
    const ids = entry ? entry.ids.slice() : [];
    const { first, highestOpen, choices } = startRankChoices(key, ids);
    const current = normalizeStartRank(entry ? entry.r : first, key, ids);
    if (entry && entry.r !== current) entry.r = current;
    sel.innerHTML = "";
    for (const rank of choices) {
      const opt = document.createElement("option");
      opt.value = String(rank);
      opt.textContent =
        rank === first && first === 1
          ? t("tree.start.rank1")
          : t("tree.start.rankN", { rank: roman(rank) });
      sel.appendChild(opt);
    }
    sel.value = String(current);
    const note = $("#startRankNote");
    const limitText =
      highestOpen > 0
        ? t("tree.start.limited", { rank: roman(highestOpen) })
        : t("tree.start.noOpen");
    if (note) note.textContent = limitText;
    const titleParts = [];
    if (current > first) titleParts.push(t("tree.startNote", { rank: roman(current) }));
    if (highestOpen > 0 && !choices.includes(highestOpen)) titleParts.push(limitText);
    if (highestOpen === 0) titleParts.push(limitText);
    sel.title = titleParts.length ? titleParts.join(" ") : t("tree.start.aria");
    if (focused) sel.focus({ preventScroll: true });
  }

  /* Quick starts follow the active tree's existing ranks: a helicopter tree
   * starts at V, so its buttons must not say "From rank I/II". */
  function updateQuickStartLabels(core) {
    if (!core || !Array.isArray(core.ranks) || !core.ranks.length) return;
    const first = core.ranks[0];
    const second = core.ranks[1];
    const rank1 = document.querySelector('[data-preset="rank1"]');
    if (rank1) {
      rank1.textContent =
        first === 1 ? t("tree.preset.rank1") : t("tree.preset.rankN", { rank: roman(first) });
    }
    const rank2 = document.querySelector('[data-preset="rank2"]');
    if (rank2) {
      rank2.hidden = !second;
      if (second) {
        rank2.textContent =
          second === 2 ? t("tree.preset.rank2") : t("tree.preset.rankN", { rank: roman(second) });
      }
    }
  }

  function setStartRank(rank) {
    const key = activeKey();
    ensureTarget(key);
    const next = normalizeStartRank(rank, key);
    if (!ui.targets[key] || ui.targets[key].r === next) return;
    pushUndo();
    ui.targets[key].r = next;
    saveState();
    buildStartSelect();
    renderAll();
  }

  function filterLabel(key) {
    switch (key) {
      case "all":
        return t("extras.filterAll");
      case "researchable":
        return t("extras.researchable");
      case "premium":
        return t("kind.premium");
      case "event":
        return t("kind.event");
      case "squadron":
        return t("kind.squadron");
      default:
        return key;
    }
  }

  function buildFilterButtons() {
    const wrap = $("#kindFilter");
    if (!wrap) return;
    const focused = wrap.contains(document.activeElement) ? document.activeElement : null;
    wrap.innerHTML = "";
    for (const key of FILTERS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "filter-button";
      btn.dataset.filter = key;
      btn.textContent = filterLabel(key);
      btn.setAttribute("aria-pressed", key === ui.filter ? "true" : "false");
      wrap.appendChild(btn);
    }
    if (focused) {
      const selected = wrap.querySelector(`[data-filter="${ui.filter}"]`);
      if (selected) selected.focus({ preventScroll: true });
    }
  }

  function setFilter(filter) {
    ui.filter = FILTERS.some((key) => key === filter) ? filter : "all";
    buildFilterButtons();
    renderAll();
  }

  function cardHTML(n, core, planInfo) {
    const lvl = ui.status[n.id] || 0;
    const targetIds = activeTargetIds();
    const isTarget = targetIds.includes(n.id);
    const plan = planInfo && planInfo.nodes ? planInfo.nodes[n.id] : null;
    const offPlan = planInfo && planInfo.offPlan ? planInfo.offPlan[n.id] : null;
    const role = plan ? plan.role : "";
    const isExtra = !!n._extra;
    const offClass = offPlan ? (offPlan.gateUseful ? "plan-offplan-gate" : "plan-offplan") : "";
    const cls = ["node", STATUS_CLASS[lvl]];
    if (isExtra) cls.push("extra", `kind-${n.kind}`);
    else if (n._kind === "optional") cls.push("optional");
    if (isTarget) cls.push("target");
    if (role) cls.push(`plan-${role}`);
    if (plan && plan.done) cls.push("plan-done");
    if (offClass) cls.push(offClass);
    const reserve = !isExtra && n.rank === 1 && n.rp === 0 && n.sl === 0;
    if (reserve) cls.push("reserve");
    const price = isExtra ? priceText(n) : "";
    const planTitle = role
      ? ` · ${
          role === "target"
            ? t("node.planTarget")
            : role === "path"
              ? t("node.planPath")
              : role === "ready"
                ? t("node.planReady")
                : t("node.planGate")
        }${plan.done ? t("node.planDone") : ""}`
      : offPlan
        ? ` · ${
            offPlan.gateUseful
              ? t("node.gateOwnedCount", { rank: roman(offPlan.rank) })
              : t("node.offPlan")
          }`
        : "";
    const kindText = isExtra
      ? t("node.titleKind", { kind: kindLabel(n.kind), price: price ? t("node.titlePrice", { price }) : "" })
      : "";
    const title = t("node.aria", {
      name: n.name,
      rank: rankText(n),
      br: n.br,
      kind: kindText,
      status: statusText(lvl),
      reserve: reserve ? t("node.titleReserve") : "",
      target: isTarget ? t("node.titleTarget") : "",
      plan: planTitle,
    });
    const cost = isExtra
      ? lvl > 0
        ? t("node.owned")
        : `${kindLabel(n.kind)} · ${price}`
      : lvl === 2
        ? t("node.owned")
        : lvl === 1
          ? t("node.costResearched", { sl: fmt(n.sl) })
          : reserve
            ? t("node.reserveCost")
            : t("node.costOpen", { rp: fmt(n.rp), sl: fmt(n.sl) });

    const roleLabel =
      role === "target"
        ? t("node.badgeTarget")
        : role === "path"
          ? t("node.badgePath")
          : role === "ready"
            ? t("node.badgeReady")
            : role === "gate"
              ? t("node.badgeGate")
              : "";
    const badgeTone = role === "path" ? "path" : role === "ready" ? "ready" : "target";
    const gateBadge = (done) =>
      `<span class="plan-badge ${
        done ? "gate-flag-done" : "gate-flag"
      }" title="${esc(
        done ? t("node.badgeGateOwnedTitle", { rank: roman(n.rank) }) : t("node.badgeGateTitle")
      )}">${done ? GATE_CHECK_SVG : GATE_LOCK_SVG}${esc(roleLabel)}</span>`;
    /* Quiet by default: only target/path/gate cards carry a badge. Owned
       gate vehicles keep the green check; ordinary cards stay neutral and
       explain themselves through aria-label/title and the plan card. */
    const badge = role
      ? role === "gate"
        ? gateBadge(plan.done)
        : `<span class="plan-badge ${badgeTone}${plan.done ? " is-done" : ""}" title="${
            plan.done
              ? t("node.badgeDoneTitle")
              : role === "ready"
                ? t("node.badgeReadyTitle")
                : t("node.badgePathTitle")
          }">${roleLabel}${plan.done ? " ✓" : ""}</span>`
      : isTarget
        ? `<span class="plan-badge target" title="${t("node.planTarget")}">${t("node.badgeTarget")}</span>`
        : offPlan && offPlan.gateUseful
          ? `<span class="plan-badge gate-flag-done" title="${t("node.badgeGateOwnedTitle", {
              rank: roman(offPlan.rank),
            })}">${GATE_CHECK_SVG}${esc(t("node.badgeGateOwned"))}</span>`
          : "";

    return `<div class="node-wrap${isExtra ? " is-extra" : ""}${isTarget ? " is-target" : ""}${
      role ? ` plan-${role}` : ""
    }${offClass ? ` ${offClass}` : ""}" data-id="${esc(n.id)}">
      <article class="${cls.join(" ")}" data-id="${esc(n.id)}" tabindex="-1" role="button" aria-keyshortcuts="Enter Space P" aria-label="${esc(title)}">
        <div class="node-head">
          <span class="node-name" title="${esc(n.name)}">${esc(n.name)}</span>
        </div>
        <div class="node-meta">${esc(rankText(n))} · BR ${esc(n.br)}</div>
        <div class="node-foot"><span class="node-status">${statusText(lvl)}</span>${badge}<span class="node-cost">${cost}</span></div>
      </article>
      <button class="pinbtn${isTarget ? " active" : ""}" type="button" data-pin="${esc(n.id)}" tabindex="-1" title="${
        isTarget ? t("node.pinRemove") : t("node.pinAdd")
      }" aria-label="${esc(
        isTarget ? t("node.pinRemoveAria", { name: n.name }) : t("node.pinAddAria", { name: n.name })
      )}">${PIN_SVG}</button>
    </div>`;
  }

  function extraVisible(node) {
    if (ui.filter === "all") return true;
    /* "researchable" hides the extras column content but keeps the column. */
    if (ui.filter === "researchable") return false;
    return node.kind === ui.filter;
  }

  /* Gate slot of one rank for the extras column: owned extras that count for
   * that rank's gate, capped at what the gate needs. */
  function rankExtraCover(core, rank) {
    const now = core.stats(treeStatus(core));
    const gate = rank <= core.gateRanks ? core.rankRequirements[rank - 1] || 0 : 0;
    const owned = now.extrasByRank[rank - 1] || 0;
    return { required: gate, owned, counted: now.extraGateByRank[rank - 1] || 0 };
  }

  function extrasColumnNote(core, rank, list, cover) {
    if (!rank) return t("extras.noRankNote");
    if (!cover.required) return t("extras.noGateNote");
    if (!cover.owned) return t("extras.gateHint", { required: fmt(cover.required) });
    return t("extras.gateCount", { owned: fmt(cover.owned), required: fmt(cover.required) });
  }

  function extrasColumnCards(list, core, planInfo) {
    return list.map((n) => cardHTML(n, core, planInfo)).join("");
  }

  /* Roving tabindex: each card group has exactly one tab stop. The researchable
     cells and the premium cells share one grid, but stay two roving groups
     (`.tree-cell` vs `.tree-extras-cell`). Arrow keys move spatially inside the
     group, Home/End jump to the first/last card, Escape leaves the tree. Pin
     buttons stay clickable but out of the tab order; P on the focused card
     toggles the target. */
  const roving = { grid: { id: null }, extras: { id: null } };

  function cardGroupFor(el) {
    return el && el.closest && el.closest(".tree-extras-cell") ? "extras" : "grid";
  }

  function groupCards(group) {
    const scope = $("#treeGrid");
    if (!scope) return [];
    const selector = group === "extras" ? ".tree-extras-cell .node" : ".tree-cell .node";
    return [...scope.querySelectorAll(selector)];
  }

  function applyRoving(group, preferredId) {
    const cards = groupCards(group);
    if (!cards.length) {
      roving[group].id = null;
      return;
    }
    let id = preferredId || roving[group].id;
    if (!id || !cards.some((card) => card.dataset.id === id)) id = cards[0].dataset.id;
    roving[group].id = id;
    for (const card of cards) card.tabIndex = card.dataset.id === id ? 0 : -1;
  }

  function focusCard(group, id) {
    const card = groupCards(group).find((entry) => entry.dataset.id === id);
    if (!card) return;
    roving[group].id = id;
    for (const entry of groupCards(group)) entry.tabIndex = entry === card ? 0 : -1;
    card.focus();
  }

  /* Capture the focused tree card together with its viewport anchor. The
     anchor is restored after the whole render finishes, so a clicked or
     keyboard-toggled card stays in place even when rows above change height
     (for example while the Extras column is open). */
  function captureCardFocus() {
    const el = document.activeElement;
    if (!el || !el.closest) return null;
    const host = el.closest("#treeGrid");
    if (!host) return null;
    const group = cardGroupFor(el);
    const pin = el.closest(".pinbtn");
    const card =
      el.closest(".node") ||
      (pin && pin.closest(".node-wrap") && pin.closest(".node-wrap").querySelector(".node"));
    let saved;
    if (pin) saved = { group, id: pin.dataset.pin, target: "pin" };
    else if (card) saved = { group, id: card.dataset.id, target: "node" };
    else return null;
    const rect = (card || el).getBoundingClientRect();
    const viewH = window.innerHeight || document.documentElement.clientHeight || 0;
    saved.top = rect.top;
    saved.visible = rect.bottom > 0 && rect.top < viewH;
    return saved;
  }

  /* Correct the page scroll once at the end of renderAll so the card that was
     focused before the render sits at the same viewport Y again. Row heights
     above the card can change after a status change, and Chromium's focus
     scroll-chasing would otherwise move the page away from the card. */
  function restoreCardScrollAnchor(anchor) {
    if (!anchor || !anchor.visible || !Number.isFinite(anchor.top)) return;
    const card = groupCards(anchor.group).find((entry) => entry.dataset.id === anchor.id);
    if (!card) return;
    const delta = card.getBoundingClientRect().top - anchor.top;
    if (Math.abs(delta) > 0.5) window.scrollBy(0, delta);
  }

  function restoreCardFocus(saved) {
    if (!saved) return;
    const scope = $("#treeGrid");
    if (!scope) return;
    const id = saved.id;
    if (saved.target === "pin") {
      const pin = [...scope.querySelectorAll(".pinbtn")].find(
        (entry) => entry.dataset.pin === id && cardGroupFor(entry) === saved.group
      );
      if (pin) {
        applyRoving(saved.group, id);
        pin.focus({ preventScroll: true });
        return;
      }
    }
    const card = groupCards(saved.group).find((entry) => entry.dataset.id === id);
    if (!card) {
      const fallback = groupCards(saved.group)[0];
      if (fallback) {
        applyRoving(saved.group, fallback.dataset.id);
        fallback.focus({ preventScroll: true });
      }
      return;
    }
    applyRoving(saved.group, id);
    card.focus({ preventScroll: true });
  }

  function moveCardFocus(group, card, key) {
    const allCards = groupCards(group).filter((entry) => entry.offsetParent !== null);
    if (!allCards.length) return;
    if (key === "Home" || key === "End") {
      focusCard(group, allCards[key === "Home" ? 0 : allCards.length - 1].dataset.id);
      return;
    }
    const cards = allCards.filter((entry) => entry !== card);
    if (!cards.length) return;
    const from = card.getBoundingClientRect();
    const fx = from.left + from.width / 2;
    const fy = from.top + from.height / 2;
    let best = null;
    let bestScore = Infinity;
    for (const entry of cards) {
      const rect = entry.getBoundingClientRect();
      const dx = rect.left + rect.width / 2 - fx;
      const dy = rect.top + rect.height / 2 - fy;
      let primary;
      let cross;
      if (key === "ArrowRight") {
        if (dx <= 1) continue;
        primary = dx;
        cross = Math.abs(dy);
      } else if (key === "ArrowLeft") {
        if (dx >= -1) continue;
        primary = -dx;
        cross = Math.abs(dy);
      } else if (key === "ArrowDown") {
        if (dy <= 1) continue;
        primary = dy;
        cross = Math.abs(dx);
      } else {
        if (dy >= -1) continue;
        primary = -dy;
        cross = Math.abs(dx);
      }
      const score = primary + cross * 1.5;
      if (score < bestScore) {
        bestScore = score;
        best = entry;
      }
    }
    if (best) focusCard(group, best.dataset.id);
  }

  function leaveCardGroup() {
    const title = $("#boardTitle");
    if (title) title.focus();
  }

  /* The premium/event/squadron vehicles are part of the tree grid: one header
     cell in the last column and one cell per rank row. The rank rows therefore
     run through the researchable lines and the premium column without any
     separate height sync; the last column can scroll horizontally with a very
     wide tree, but never leaves the tree panel. */
  function gridColumns(lines) {
    /* The rank column and the line minimums are sized so a five-line tree
     * with the premium column still fits the board at 1440/1366. Narrower
     * boards keep the minimums and scroll inside .tree-scroll; 1fr shares the
     * remaining width equally, so four-line trees get wider cards. */
    const grid = $("#treeGrid");
    const hasExtras = grid ? grid.dataset.extras === "1" : true;
    return `58px repeat(${lines}, minmax(160px, 1fr))${
      hasExtras && !extrasCollapsed ? " clamp(230px, 16vw, 234px)" : ""
    }`;
  }

  function extrasHeadHTML(core, shown) {
    /* The visible header carries the full title; the shown/total counter
       lives in the tooltip/accessible name because the Extras button already
       shows the tree total and the narrow column must not clip the title. */
    const meta = t("extras.columnMeta", { shown: fmt(shown), total: fmt(core.extras.length) });
    const title = t("extras.columnTitle");
    return `<div class="tree-extras-head" id="treeExtrasHead" title="${esc(meta)}" aria-label="${esc(
      `${title} (${meta})`
    )}"><span class="kind-dot-strip" aria-hidden="true"><i class="kind-premium"></i><i class="kind-event"></i><i class="kind-squadron"></i></span><b>${title}</b></div>`;
  }

  function extrasCellHTML(core, rank, list, planInfo) {
    const cover = rankExtraCover(core, rank);
    const coverClass = cover.required && cover.owned ? (cover.owned >= cover.required ? " full" : " partial") : "";
    const label = t("extras.blockAria", { rank: roman(rank), n: fmt(list.length) });
    const count = list.length ? t("extras.blockCount", { n: fmt(list.length) }) : "";
    return `<div class="tree-extras-cell${list.length ? " has-extras" : ""}" id="extras-rank-${rank}" data-rank="${rank}" data-extra-block="${rank}" data-extra-label="${esc(
      t("extras.columnTitle")
    )}${count}" aria-label="${esc(label)}">
      <div class="extra-rank-body">${extrasColumnCards(list, core, planInfo)}</div>
      <div class="extra-cell-note${coverClass}">${esc(extrasColumnNote(core, rank, list, cover))}</div>
    </div>`;
  }

  function renderTree(res, planInfo) {
    const grid = $("#treeGrid");
    const core = activeCore();
    if (!grid || !core) return;
    const focusBefore = captureCardFocus();
    const lines = [...new Set(core.segments.map((s) => s.line))].sort((a, b) => a - b);
    const cellMap = new Map();
    for (const n of core.nodes) {
      if (n._extra) continue;
      const key = `${n._line}:${n.rank}`;
      if (!cellMap.has(key)) cellMap.set(key, []);
      cellMap.get(key).push(n);
    }
    for (const list of cellMap.values()) {
      list.sort((a, b) => nodeOrder(a) - nodeOrder(b));
    }
    const column = core.extrasByRankColumn();
    const visibleByRank = new Map();
    for (const entry of column.ranks) {
      visibleByRank.set(entry.rank, entry.extras.filter(extraVisible));
    }
    const withoutRank = column.withoutRank.filter(extraVisible);
    const shown =
      [...visibleByRank.values()].reduce((sum, list) => sum + list.length, 0) + withoutRank.length;

    grid.dataset.lines = String(lines.length);
    grid.dataset.extras = core.extras.length ? "1" : "0";
    grid.style.gridTemplateColumns = gridColumns(lines.length);

    const parts = [`<div class="tree-corner">${t("tree.rankCorner")}</div>`];
    for (const line of lines) {
      parts.push(
        `<div class="tree-line-head" data-line="${line}"><span class="line-dot l${line % 6}"></span><b>${t("tree.line", { n: fmt(line + 1) })}</b></div>`
      );
    }
    parts.push(extrasHeadHTML(core, shown));

    /* Render every rank row that has researchable vehicles or extras. Extra
       ranks above the highest researchable rank get their own row and stay
       visible without changing maxRank or the solver/gate semantics. */
    for (const entry of column.ranks) {
      const rank = entry.rank;
      const req = rank <= core.gateRanks ? core.rankRequirements[rank - 1] || 0 : 0;
      parts.push(
        `<div class="tree-rank" data-rank="${rank}"><b>${roman(rank)}</b>${
          req ? `<small>${t("tree.rankNeeded", { n: fmt(req) })}</small>` : `<small class="rank-no-gate">${t("tree.rankNoGate")}</small>`
        }</div>`
      );
      for (const line of lines) {
        const list = cellMap.get(`${line}:${rank}`) || [];
        parts.push(
          `<div class="tree-cell${list.length ? " has-cards" : ""}" data-line="${line}" data-rank="${rank}" data-line-name="${esc(
            t("tree.line", { n: fmt(line + 1) })
          )}">${
            list.map((n) => cardHTML(n, core, planInfo)).join("") ||
            '<span class="cell-empty" aria-hidden="true">·</span>'
          }</div>`
        );
      }
      parts.push(extrasCellHTML(core, rank, visibleByRank.get(rank) || [], planInfo));
    }

    /* Extras the datamine cannot place get one full-width row below the rank
       rows instead of a fake tier; the row is not rendered when the tree has
       none (no rank rows are disturbed either way). */
    if (column.withoutRank.length) {
      parts.push(
        `<div class="tree-rank tree-rank-none" data-rank="none"><b>–</b><small>${t("extras.noRankRow")}</small></div>`,
        `<div class="tree-extras-cell tree-extras-none" id="extras-rank-none" data-extra-block="none" data-extra-label="${esc(
          t("extras.noRankRow")
        )}" aria-label="${esc(t("extras.noRankRow"))}">
          <div class="extra-rank-body">${extrasColumnCards(withoutRank, core, planInfo)}</div>
          <div class="extra-cell-note">${esc(t("extras.noRankNote"))}</div>
        </div>`
      );
    }

    grid.innerHTML = parts.join("");
    applyRoving("grid", focusBefore && focusBefore.group === "grid" ? focusBefore.id : null);
    applyRoving("extras", focusBefore && focusBefore.group === "extras" ? focusBefore.id : null);
    const toggle = $("#extrasToggle");
    const count = $("#extrasToggleCount");
    if (count) count.textContent = fmt(core.extras.length);
    if (toggle) {
      toggle.hidden = !core.extras.length;
      toggle.disabled = !core.extras.length;
    }
    if (core.extras.length) setExtrasCollapsed(extrasCollapsed);
    else setExtrasCollapsed(false, false);
    /* Restore focus only after setExtrasCollapsed/equalizeRowCardHeights has
       finalized the row heights; focusing earlier let Chromium scroll-chase
       the card while the cells were still resizing. */
    restoreCardFocus(focusBefore);
    extrasPanelDirty = true;
    renderExtrasPanel(core, planInfo);
    return focusBefore;
  }

  function setExtrasCollapsed(collapsed, persist) {
    if (persist !== false) extrasCollapsed = !!collapsed;
    const effective = !!collapsed;
    const grid = $("#treeGrid");
    const toggle = $("#extrasToggle");
    if (grid) {
      grid.classList.toggle("extras-collapsed", effective);
      const lines = Number(grid.dataset.lines || 0);
      if (lines) grid.style.gridTemplateColumns = gridColumns(lines);
    }
    if (toggle) toggle.setAttribute("aria-expanded", effective ? "false" : "true");
    equalizeRowCardHeights();
  }

  /* One card height per rank row, taken from the tallest card content in that
   * row (researchable cells and the premium cell together). Pure flex stretch
   * would inflate a sparse cell to the full height of the fullest cell; this
   * keeps the row compact while every card in the row shares the same height. */
  function equalizeRowCardHeights() {
    const grid = $("#treeGrid");
    if (!grid) return;
    const cards = [...grid.querySelectorAll(".node")];
    if (!cards.length) return;
    for (const card of cards) card.style.height = "";
    const rows = new Map();
    for (const card of cards) {
      const cell = card.closest(".tree-cell, .tree-extras-cell");
      if (!cell) continue;
      const rank = cell.dataset.rank || cell.dataset.extraBlock || "";
      if (!rank) continue;
      if (!rows.has(rank)) rows.set(rank, []);
      rows.get(rank).push(card);
    }
    for (const group of rows.values()) {
      let height = 0;
      for (const card of group) height = Math.max(height, Math.ceil(card.getBoundingClientRect().height));
      if (!height) continue;
      for (const card of group) card.style.height = `${height}px`;
    }
  }

  /* Secondary extras table inside the tabbed Plan & details card; the cards
   * themselves live in the premium column of the tree grid, this list stays
   * for scanning all extras by rank in one place. */
  function renderExtrasPanel(core, planInfo, force) {
    const body = $("#extrasPanelBody");
    if (!core || !body) return;
    const collator = new Intl.Collator(LOCALE);
    const visible = core.extras
      .filter(extraVisible)
      .sort((a, b) => (a.rank || 0) - (b.rank || 0) || a._rankPos - b._rankPos || collator.compare(a.name, b.name));
    const counts = window.WTTreeCore.extraCounts(activeData());
    const meta = $("#extrasMeta");
    if (meta) {
      meta.textContent = t("extras.meta", {
        premium: fmt(counts.premium),
        event: fmt(counts.event),
        squadron: fmt(counts.squadron),
      });
    }
    /* The table can list up to 84 extras; building it while the Extras tab is
     * closed is wasted work. Keep the dirty flag until the visitor opens it. */
    if (activePlanTab !== "extras") {
      extrasPanelDirty = true;
      return;
    }
    if (!force && !extrasPanelDirty) return;
    if (!visible.length) {
      body.innerHTML = `<div class="extras-notes">
          <p class="muted">${t("extras.tableIntro", {
            count: fmt(0),
            total: fmt(core.extras.length),
          })}</p>
          <p class="muted">${t("extras.tableLegend")}</p>
        </div>`;
      extrasPanelDirty = false;
      return;
    }
    const byRank = new Map();
    for (const n of visible) {
      const key = n.rank == null ? "none" : String(n.rank);
      if (!byRank.has(key)) byRank.set(key, []);
      byRank.get(key).push(n);
    }
    const rankKeys = [...byRank.keys()].sort((a, b) => {
      if (a === "none") return 1;
      if (b === "none") return -1;
      return Number(a) - Number(b);
    });
    const rows = rankKeys
      .map((key) => {
        const list = byRank.get(key);
        const label = key === "none" ? esc(t("extras.noRankRow")) : roman(Number(key));
        return `<tr><th scope="row"${key === "none" ? ` class="no-rank"` : ""}>${label}${
          key === "none" ? `<small>${esc(t("extras.noRankRowNote"))}</small>` : ""
        }</th>${list
          .map(
            (n) =>
              `<td class="${STATUS_CLASS[ui.status[n.id] || 0]}"><b>${esc(n.name)}</b><small>${esc(
                kindLabel(n.kind)
              )} · ${esc(priceText(n))}</small></td>`
          )
          .join("")}</tr>`;
      })
      .join("");
    const withoutRankCount = byRank.get("none")?.length || 0;
    body.innerHTML = `<div class="extras-notes">
        <p class="muted">${t("extras.tableIntro", {
          count: fmt(visible.length),
          total: fmt(core.extras.length),
        })}</p>
        <p class="muted">${t("extras.tableLegend")}</p>
        ${
          withoutRankCount
            ? `<p class="muted extras-no-rank">${t("extras.noRankSummary", { count: fmt(withoutRankCount) })}</p>`
            : ""
        }
      </div>
      <div class="extras-table-wrap"><table class="extras-table"><tbody>${rows}</tbody></table></div>`;
    extrasPanelDirty = false;
  }

  function updateObjectiveButtons() {
    document.querySelectorAll("[data-obj]").forEach((btn) => {
      const active = btn.dataset.obj === activeObjective();
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

  function idleSearchText(core) {
    return core.extras.length
      ? t("tree.meta.researchableSpecials", {
          researchable: fmt(core.nodes.filter((n) => !n._extra).length),
          count: fmt(core.extras.length),
        })
      : t("tree.meta.researchable", { count: fmt(core.nodes.filter((n) => !n._extra).length) });
  }

  /* Local tree search: same field syntax as the global search. Uses the pure
     parser and diacritics normalization from tree-core.js (rank N/rank VII,
     BR x.x, line N, nation/type/kind words and free terms); without a query
     only the old highlight classes are cleared and the idle count is shown. */
  function applySearch() {
    const core = activeCore();
    if (!core) return;
    const count = $("#searchCount");
    const statusBar = count ? count.closest(".tree-search-status") : null;
    const raw = String(ui.search || "").trim();
    const wraps = document.querySelectorAll("#treeGrid .node-wrap");
    if (!raw) {
      for (const wrap of wraps) wrap.classList.remove("dim", "hit");
      if (statusBar) statusBar.classList.remove("is-empty");
      if (count) count.textContent = idleSearchText(core);
      return;
    }
    const parsed = window.WTTreeCore.parseSearchQuery(raw);
    const hasCriteria =
      parsed.terms.length ||
      parsed.ranks.length ||
      parsed.brs.length ||
      parsed.lines.length ||
      parsed.nations.length ||
      parsed.types.length ||
      parsed.kinds.length;
    const normalize = window.WTTreeCore.normalizeSearchText;
    let hits = 0;
    for (const wrap of wraps) {
      const n = core.byId.get(wrap.dataset.id);
      if (!n) continue;
      const lvl = ui.status[n.id] || 0;
      let hit = hasCriteria;
      if (hit && parsed.ranks.length) hit = n.rank != null && parsed.ranks.includes(Number(n.rank));
      if (hit && parsed.brs.length) {
        const br = Number(n.br);
        hit = Number.isFinite(br) && parsed.brs.some((value) => Math.abs(value - br) < 1e-9);
      }
      if (hit && parsed.lines.length) {
        const line = n._line == null ? null : Number(n._line) + 1;
        hit = line != null && parsed.lines.includes(line);
      }
      if (hit && parsed.kinds.length) {
        hit = parsed.kinds.includes(n._extra ? n.kind : "researchable");
      }
      if (hit && parsed.nations.length) hit = parsed.nations.includes(ui.nation);
      if (hit && parsed.types.length) hit = parsed.types.includes(ui.type);
      if (hit && parsed.terms.length) {
        const hay = normalize(
          `${n.name} ${n.id} ${roman(n.rank)} ${n.rank == null ? "" : n.rank} ${n.br} ${statusText(lvl)} ` +
            `line ${n._line == null ? "" : n._line + 1} ` +
            (n._extra
              ? `${kindLabel(n.kind)} ${n.kind} ${priceText(n)} extra extras`
              : `${t("extras.researchable")} researchable`)
        );
        hit = parsed.terms.every((term) => hay.includes(term));
      }
      wrap.classList.toggle("dim", !hit);
      wrap.classList.toggle("hit", hit);
      if (hit) hits += 1;
    }
    const total = core.nodes.length;
    if (statusBar) statusBar.classList.toggle("is-empty", hits === 0);
    if (count) {
      count.textContent =
        hits === 0
          ? t("tree.searchNoMatch", { query: raw, total: fmt(total) })
          : t("tree.searchCount", { hits: fmt(hits), total: fmt(total) });
    }
  }

  /* ---- global search UI -------------------------------------------------
   * The local #search above only dims cards of the active tree. This dialog
   * searches all 44 trees, keeps the tree-core ranking and opens the matching
   * tree/card without touching progress, targets or the share format. */
  function ensureSearchIndex() {
    if (!globalSearch.index) {
      const build = window.WTTreeCore && window.WTTreeCore.buildSearchIndex;
      globalSearch.index = typeof build === "function" ? build(TREES) : [];
    }
    return globalSearch.index;
  }

  function buildGlobalSearchChrome() {
    /* The scope counter comes from the loaded payload (allTreeIds), not from
       the search index: building the index is deferred until the dialog opens. */
    const vehicleCount = allNodeIds.size;
    const setText = (selector, value) => {
      const el = $(selector);
      if (el) el.textContent = value;
    };
    setText("#globalSearchOpenLabel", t("search.button"));
    setText("#globalSearchKbd", t("search.shortcut"));
    setText("#globalSearchTitle", t("search.title"));
    setText("#globalSearchIntro", t("search.intro"));
    setText("#globalSearchKeys", t("search.keys"));
    setText("#globalSearchScope", t("search.scope", {
      trees: fmt(treeData.size),
      vehicles: fmt(vehicleCount),
    }));
    setText("#globalSearchMeta", t("search.hint"));
    const open = $("#globalSearchOpen");
    if (open) {
      open.title = t("search.buttonTitle", { trees: fmt(treeData.size) });
      open.setAttribute("aria-label", t("search.button"));
    }
    const input = $("#globalSearchInput");
    if (input) {
      input.placeholder = t("search.placeholder");
      input.setAttribute("aria-label", t("search.aria"));
    }
    const list = $("#globalSearchList");
    if (list) list.setAttribute("aria-label", t("search.listAria"));
    const close = $("#globalSearchClose");
    if (close) close.setAttribute("aria-label", t("search.close"));
  }

  function globalSearchOptionId(index) {
    return `globalSearchOption-${index}`;
  }

  function globalSearchResultHTML(item, index) {
    const nation = nationLabel(item.nationKey);
    const type = typeLabel(item.typeKey);
    const rank =
      item.rank == null ? t("extras.noRankNote") : t("node.rank", { rank: roman(item.rank) });
    const br = item.br ? t("search.br", { br: item.br }) : "";
    const kind = kindLabel(item.kind);
    return `<li id="${globalSearchOptionId(index)}" class="global-search-result" role="option" aria-selected="${
      index === 0 ? "true" : "false"
    }" data-index="${index}" data-key="${esc(treeKey(item.nationKey, item.typeKey))}" data-id="${esc(item.id)}">
      <span class="gsr-main">
        <span class="gsr-name">${esc(item.name)}</span>
        <span class="gsr-meta">${esc(t("search.optionMeta", { nation, type }))}</span>
        <span class="gsr-stats">${esc(rank)}${br ? ` · ${esc(br)}` : ""}</span>
      </span>
      <span class="gsr-side">
        <span class="result-kind kind-${esc(item.kind)}">${esc(kind)}</span>
      </span>
    </li>`;
  }

  function renderGlobalSearchResults(query) {
    const input = $("#globalSearchInput");
    const list = $("#globalSearchList");
    const meta = $("#globalSearchMeta");
    if (!input || !list || !meta) return;
    globalSearch.query = String(query == null ? "" : query);
    const index = ensureSearchIndex();
    const result = window.WTTreeCore.searchVehicles(index, globalSearch.query, {
      limit: GLOBAL_SEARCH_LIMIT,
    });
    globalSearch.items = result.items;
    globalSearch.active = result.items.length ? 0 : -1;
    const text = globalSearch.query.trim();
    if (!text) {
      list.innerHTML = "";
      meta.textContent = t("search.hint");
      input.removeAttribute("aria-activedescendant");
      return;
    }
    if (!result.items.length) {
      list.innerHTML = "";
      meta.textContent = t("search.empty", { query: text });
      input.removeAttribute("aria-activedescendant");
      return;
    }
    list.innerHTML = result.items.map((item, indexValue) => globalSearchResultHTML(item, indexValue)).join("");
    const count = t("search.count", {
      shown: result.items.length,
      total: result.total,
    });
    meta.textContent =
      result.total > result.items.length ? `${count} · ${t("search.refine")}` : count;
    setGlobalSearchActive(0, false);
    list.scrollTop = 0;
  }

  function setGlobalSearchActive(index, scroll) {
    const list = $("#globalSearchList");
    const input = $("#globalSearchInput");
    if (!list || !input || !globalSearch.items.length) return;
    const count = globalSearch.items.length;
    const wanted = Number(index);
    const next = Number.isFinite(wanted)
      ? Math.max(0, Math.min(count - 1, Math.trunc(wanted)))
      : 0;
    globalSearch.active = next;
    const options = [...list.querySelectorAll('[role="option"]')];
    for (let i = 0; i < options.length; i++) {
      options[i].setAttribute("aria-selected", i === next ? "true" : "false");
    }
    input.setAttribute("aria-activedescendant", globalSearchOptionId(next));
    if (!scroll || !options[next]) return;
    const option = options[next];
    const box = list.getBoundingClientRect();
    const rect = option.getBoundingClientRect();
    if (rect.top < box.top) list.scrollTop -= box.top - rect.top;
    else if (rect.bottom > box.bottom) list.scrollTop += rect.bottom - box.bottom;
  }

  function clearGlobalSearchTimer() {
    if (globalSearchTimer !== null) {
      window.clearTimeout(globalSearchTimer);
      globalSearchTimer = null;
    }
  }

  function scheduleGlobalSearchResults(value) {
    clearGlobalSearchTimer();
    const query = String(value == null ? "" : value);
    globalSearchTimer = window.setTimeout(() => {
      globalSearchTimer = null;
      const input = $("#globalSearchInput");
      renderGlobalSearchResults(input ? input.value : query);
    }, GLOBAL_SEARCH_DEBOUNCE_MS);
  }

  function flushGlobalSearchResults() {
    if (globalSearchTimer === null) return;
    clearGlobalSearchTimer();
    const input = $("#globalSearchInput");
    renderGlobalSearchResults(input ? input.value : "");
  }

  function openGlobalSearch(opener) {
    const dialog = $("#globalSearchModal");
    const input = $("#globalSearchInput");
    if (!dialog || !input) return;
    if (dialog.open) {
      input.focus();
      input.select();
      return;
    }
    clearGlobalSearchTimer();
    ensureSearchIndex();
    globalSearch.opener = opener || document.activeElement;
    globalSearch.pending = null;
    input.value = "";
    input.setAttribute("aria-expanded", "true");
    renderGlobalSearchResults("");
    dialog.showModal();
    document.documentElement.classList.add("global-search-open");
    input.focus();
  }

  function closeGlobalSearch() {
    clearGlobalSearchTimer();
    const dialog = $("#globalSearchModal");
    if (dialog && dialog.open) dialog.close();
  }

  function handleGlobalSearchClose() {
    clearGlobalSearchTimer();
    const input = $("#globalSearchInput");
    const opener = globalSearch.opener;
    const pending = globalSearch.pending;
    globalSearch.opener = null;
    globalSearch.pending = null;
    globalSearch.items = [];
    globalSearch.active = -1;
    globalSearch.query = "";
    document.documentElement.classList.remove("global-search-open");
    if (input) {
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
    }
    if (pending) {
      revealVehicle(pending);
      return;
    }
    if (opener && typeof opener.focus === "function" && document.contains(opener)) {
      opener.focus();
      return;
    }
    const open = $("#globalSearchOpen");
    if (open) open.focus();
  }

  function chooseGlobalSearchResult(index) {
    const item = globalSearch.items[index];
    if (!item) return;
    globalSearch.pending = item;
    closeGlobalSearch();
  }

  /* Switch to the result's tree, clear anything that would hide the card,
     scroll it into view and focus/highlight it. Progress and target lists are
     only read; switchTree keeps its existing per-tree target behaviour. */
  function revealVehicle(item) {
    if (!item) return;
    const key = treeKey(item.nationKey, item.typeKey);
    if (!dataFor(key)) return;
    const isExtra = !!item.extra;
    const filterHides = isExtra && !extraVisible({ kind: item.kind });
    if (filterHides) {
      ui.filter = "all";
      buildFilterButtons();
    }
    if (key === activeKey()) {
      let rerender = filterHides;
      if (ui.search) {
        ui.search = "";
        const search = $("#search");
        if (search) search.value = "";
        rerender = true;
      }
      if (rerender) renderAll();
    } else {
      revealTreeView(item.nationKey, item.typeKey);
    }
    const group = isExtra ? "extras" : "grid";
    const find = () => groupCards(group).find((card) => card.dataset.id === item.id) || null;
    let card = find();
    if (!card) {
      if (isExtra && ui.filter !== "all") {
        ui.filter = "all";
        buildFilterButtons();
      }
      renderAll();
      card = find();
    }
    if (!card) {
      const open = $("#globalSearchOpen");
      if (open) open.focus();
      return;
    }
    /* A collapsed premium column hides the target card (display:none), so a
       focus/scroll would go nowhere. Open the column before focusing; the
       toggle state and aria-expanded follow through setExtrasCollapsed. */
    if (isExtra && extrasCollapsed) setExtrasCollapsed(false);
    focusCard(group, item.id);
    const wrap = card.closest(".node-wrap") || card;
    if (wrap._searchRevealTimer) window.clearTimeout(wrap._searchRevealTimer);
    wrap.classList.remove("search-reveal");
    void wrap.offsetWidth;
    wrap.classList.add("search-reveal");
    wrap._searchRevealTimer = window.setTimeout(() => {
      wrap.classList.remove("search-reveal");
      wrap._searchRevealTimer = null;
    }, 3200);
    const reduce =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    wrap.scrollIntoView({
      behavior: reduce ? "auto" : "smooth",
      block: "center",
      inline: "center",
    });
    if (!activeTargetIds().includes(item.id)) {
      toast(
        callMessage("toast.searchReveal", {
          name: item.name,
          nation: nationLabel(item.nationKey),
          type: typeLabel(item.typeKey),
        }),
        "info"
      );
    }
  }

  function isTypingTarget(target) {
    if (!target || !target.tagName) return false;
    const tag = target.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
  }

  /* True while any modal dialog (Profiles, spending overview, global search,
     Plan settings, help, or the mobile Plan & details sheet) is open; the
     non-modal Plan & details card on desktop is not a modal. Document
     shortcuts must not stack dialogs or act behind them. */
  function anyModalOpen() {
    return [...document.querySelectorAll("dialog[open]")].some((dialog) => {
      try {
        return dialog.matches(":modal");
      } catch (err) {
        return !dialog.classList.contains("plan-details");
      }
    });
  }

  /* ---- Plan & details tabs / mobile sheet, settings drawer, help -------- */
  function isCompactLayout() {
    return typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 820px)").matches
      : window.innerWidth <= 820;
  }

  function selectPlanTab(name, opts) {
    const next = PLAN_TABS.includes(name) ? name : "plan";
    activePlanTab = next;
    document.querySelectorAll("[data-plan-tab]").forEach((btn) => {
      const on = btn.dataset.planTab === next;
      btn.setAttribute("aria-selected", on ? "true" : "false");
      btn.tabIndex = on ? 0 : -1;
    });
    document.querySelectorAll("[data-plan-panel]").forEach((panel) => {
      panel.hidden = panel.dataset.planPanel !== next;
    });
    if (next === "extras") {
      extrasPanelDirty = true;
      renderExtrasPanel(activeCore(), ui.lastPlanInfo, true);
    }
    if (opts && opts.focus) {
      const tab = document.querySelector(`[data-plan-tab="${next}"]`);
      if (tab) tab.focus();
    }
  }

  function syncPlanDetailsLayout() {
    const dialog = $("#planDetails");
    if (!dialog) return;
    if (isCompactLayout()) {
      if (dialog.open) {
        planSheetOpener = null;
        planSheetWasModal = false;
        dialog.close();
      }
    } else {
      if (dialog.open && dialog.matches && dialog.matches(":modal")) {
        planSheetOpener = null;
        planSheetWasModal = false;
        dialog.close();
      }
      if (!dialog.open) dialog.setAttribute("open", "");
      if (planSheetWasModal) planSheetWasModal = false;
      if (planSheetOpener) planSheetOpener = null;
    }
  }

  function openPlanSheet(opener) {
    const dialog = $("#planDetails");
    if (!dialog || !isCompactLayout()) return;
    planSheetOpener = opener || document.activeElement;
    if (!dialog.open) {
      selectPlanTab("plan");
      if (typeof dialog.showModal === "function") {
        dialog.showModal();
      } else {
        dialog.setAttribute("open", "");
      }
      planSheetWasModal = typeof dialog.showModal === "function";
    }
    const active = dialog.querySelector('[data-plan-tab][aria-selected="true"]');
    if (active) active.focus();
  }

  function bindPlanDetails() {
    const list = $(".plan-tabs");
    if (list) {
      list.addEventListener("click", (e) => {
        const tab = e.target.closest("[data-plan-tab]");
        if (!tab) return;
        selectPlanTab(tab.dataset.planTab);
      });
      list.addEventListener("keydown", (e) => {
        const tab = e.target.closest("[data-plan-tab]");
        if (!tab) return;
        const index = PLAN_TABS.indexOf(tab.dataset.planTab);
        let next = null;
        if (e.key === "ArrowRight") next = PLAN_TABS[(index + 1) % PLAN_TABS.length];
        else if (e.key === "ArrowLeft") next = PLAN_TABS[(index - 1 + PLAN_TABS.length) % PLAN_TABS.length];
        else if (e.key === "Home") next = PLAN_TABS[0];
        else if (e.key === "End") next = PLAN_TABS[PLAN_TABS.length - 1];
        if (!next) return;
        e.preventDefault();
        selectPlanTab(next);
        const target = list.querySelector(`[data-plan-tab="${next}"]`);
        if (target) target.focus();
      });
    }
    const dialog = $("#planDetails");
    if (dialog) {
      const closeBtn = $("#planSheetClose");
      if (closeBtn) {
        closeBtn.addEventListener("click", () => {
          if (dialog.open && dialog.matches(":modal")) dialog.close();
        });
      }
      dialog.addEventListener("click", (e) => {
        if (e.target === dialog && dialog.matches(":modal")) dialog.close();
      });
      dialog.addEventListener("cancel", (e) => {
        e.preventDefault();
        if (dialog.open && dialog.matches(":modal")) dialog.close();
      });
      dialog.addEventListener("close", () => {
        if (!planSheetWasModal) return;
        planSheetWasModal = false;
        const opener = planSheetOpener;
        planSheetOpener = null;
        if (opener && document.contains(opener) && typeof opener.focus === "function") {
          opener.focus();
        }
      });
    }
    if (typeof window.matchMedia === "function") {
      const media = window.matchMedia("(max-width: 820px)");
      if (typeof media.addEventListener === "function") {
        media.addEventListener("change", syncPlanDetailsLayout);
      } else if (typeof media.addListener === "function") {
        media.addListener(syncPlanDetailsLayout);
      }
    }
    const mobilePlanOpen = $("#mobilePlanOpen");
    if (mobilePlanOpen) {
      mobilePlanOpen.addEventListener("click", () => openPlanSheet(mobilePlanOpen));
    }
    const mobileSettingsOpen = $("#mobileSettingsOpen");
    if (mobileSettingsOpen) {
      mobileSettingsOpen.addEventListener("click", () => openSettings(mobileSettingsOpen));
    }
    selectPlanTab("plan");
    syncPlanDetailsLayout();
  }

  function setSettingsExpanded(expanded) {
    for (const id of ["#settingsOpen", "#mobileSettingsOpen"]) {
      const btn = $(id);
      if (btn) btn.setAttribute("aria-expanded", expanded ? "true" : "false");
    }
  }

  function openSettings(opener) {
    const dialog = $("#settingsDialog");
    if (!dialog) return;
    settingsOpener = opener || document.activeElement;
    if (typeof dialog.showModal === "function") {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
    setSettingsExpanded(true);
  }

  function closeSettings() {
    const dialog = $("#settingsDialog");
    if (!dialog) return;
    if (typeof dialog.close === "function") {
      if (dialog.open) dialog.close();
    } else {
      dialog.removeAttribute("open");
      handleSettingsClose();
    }
  }

  function handleSettingsClose() {
    setSettingsExpanded(false);
    const opener = settingsOpener;
    settingsOpener = null;
    if (opener && document.contains(opener) && typeof opener.focus === "function") {
      opener.focus();
    }
  }

  function openHelp(opener) {
    const dialog = $("#helpDialog");
    if (!dialog) return;
    helpOpener = opener || document.activeElement;
    if (typeof dialog.showModal === "function") {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
    const btn = $("#helpOpen");
    if (btn) btn.setAttribute("aria-expanded", "true");
  }

  function closeHelp() {
    const dialog = $("#helpDialog");
    if (!dialog) return;
    if (typeof dialog.close === "function") {
      if (dialog.open) dialog.close();
    } else {
      dialog.removeAttribute("open");
      handleHelpClose();
    }
  }

  function handleHelpClose() {
    const btn = $("#helpOpen");
    if (btn) btn.setAttribute("aria-expanded", "false");
    const opener = helpOpener;
    helpOpener = null;
    if (opener && document.contains(opener) && typeof opener.focus === "function") {
      opener.focus();
    }
  }

  function bindTreeDialogs() {
    const settingsOpen = $("#settingsOpen");
    if (settingsOpen) settingsOpen.addEventListener("click", () => openSettings(settingsOpen));
    for (const id of ["#settingsClose", "#settingsClose2"]) {
      const btn = $(id);
      if (btn) btn.addEventListener("click", closeSettings);
    }
    const settingsDialog = $("#settingsDialog");
    if (settingsDialog) {
      settingsDialog.addEventListener("cancel", (e) => {
        e.preventDefault();
        closeSettings();
      });
      settingsDialog.addEventListener("close", handleSettingsClose);
      settingsDialog.addEventListener("click", (e) => {
        if (e.target === settingsDialog) closeSettings();
      });
    }
    const helpOpen = $("#helpOpen");
    if (helpOpen) helpOpen.addEventListener("click", () => openHelp(helpOpen));
    for (const id of ["#helpClose", "#helpClose2"]) {
      const btn = $(id);
      if (btn) btn.addEventListener("click", closeHelp);
    }
    const helpDialog = $("#helpDialog");
    if (helpDialog) {
      helpDialog.addEventListener("cancel", (e) => {
        e.preventDefault();
        closeHelp();
      });
      helpDialog.addEventListener("close", handleHelpClose);
      helpDialog.addEventListener("click", (e) => {
        if (e.target === helpDialog) closeHelp();
      });
    }
  }

  function bindGlobalSearch() {
    const dialog = $("#globalSearchModal");
    const input = $("#globalSearchInput");
    const list = $("#globalSearchList");
    const open = $("#globalSearchOpen");
    const close = $("#globalSearchClose");
    if (open) {
      open.addEventListener("click", () => openGlobalSearch(open));
    }
    if (close) {
      close.addEventListener("click", closeGlobalSearch);
    }
    if (input) {
      input.addEventListener("input", () => scheduleGlobalSearchResults(input.value));
      input.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          closeGlobalSearch();
          return;
        }
        flushGlobalSearchResults();
        if (e.key === "ArrowDown") {
          e.preventDefault();
          if (globalSearch.items.length) {
            setGlobalSearchActive(
              globalSearch.active < 0 ? 0 : (globalSearch.active + 1) % globalSearch.items.length,
              true
            );
          }
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          if (globalSearch.items.length) {
            setGlobalSearchActive(
              globalSearch.active <= 0
                ? globalSearch.items.length - 1
                : globalSearch.active - 1,
              true
            );
          }
        } else if (e.key === "Enter") {
          if (globalSearch.items.length) {
            e.preventDefault();
            chooseGlobalSearchResult(globalSearch.active < 0 ? 0 : globalSearch.active);
          }
        }
      });
    }
    if (list) {
      list.addEventListener("click", (e) => {
        const option = e.target.closest('[role="option"]');
        if (option) chooseGlobalSearchResult(Number(option.dataset.index));
      });
      list.addEventListener("mousemove", (e) => {
        const option = e.target.closest('[role="option"]');
        if (option) setGlobalSearchActive(Number(option.dataset.index), false);
      });
    }
    if (dialog) {
      dialog.addEventListener("cancel", (e) => {
        e.preventDefault();
        closeGlobalSearch();
      });
      dialog.addEventListener("close", handleGlobalSearchClose);
      dialog.addEventListener("click", (e) => {
        if (e.target === dialog) closeGlobalSearch();
      });
    }
    document.addEventListener("keydown", (e) => {
      const key = String(e.key || "").toLowerCase();
      const modifier = e.ctrlKey || e.metaKey;
      const searchOpen = !!(dialog && dialog.open);
      if (!searchOpen && anyModalOpen()) return;
      if (modifier && !e.altKey && key === "k") {
        e.preventDefault();
        if (searchOpen) {
          if (input) {
            input.focus();
            input.select();
          }
        } else {
          openGlobalSearch(document.activeElement);
        }
        return;
      }
      if (!modifier && !e.altKey && key === "/" && !isTypingTarget(e.target)) {
        e.preventDefault();
        openGlobalSearch(document.activeElement);
      }
    });
  }

  function renderSummary(res, planInfo) {
    const core = activeCore();
    if (!core) return;
    const now = core.stats(treeStatus(core));
    const offPlanCount = planInfo && planInfo.offPlan ? Object.keys(planInfo.offPlan).length : 0;
    const targetIds = activeTargetIds();
    const targets = targetIds.map((id) => core.byId.get(id)).filter(Boolean);
    const levels = targets.map((target) => ui.status[target.id] || 0);
    const ownedTargets = levels.filter((level) => level > 0).length;
    const researchedTargets = levels.filter((level) => level === 1).length;
    const openTargets = levels.filter((level) => level === 0).length;
    const extraTargets = targets.filter((target) => target._extra).length;

    $("#sumOwned").textContent = fmt(now.owned + now.extraOwned);
    $("#sumOwnedNote").textContent = t("summary.ownedNote", {
      researchable: fmt(core.nodes.filter((n) => !n._extra).length),
      extras: core.extras.length
        ? t("summary.ownedNoteExtras", { owned: fmt(now.extraOwned), count: fmt(core.extras.length) })
        : "",
    });

    if (!targets.length) {
      $("#sumTarget").textContent = t("misc.dash");
      $("#sumTarget").title = "";
      $("#sumTargetNote").textContent = t("summary.noTargets");
    } else if (targets.length === 1) {
      const target = targets[0];
      const lvl = levels[0];
      $("#sumTarget").textContent = target.name;
      $("#sumTarget").title =
        target.rank == null
          ? t("summary.targetTitleNoRank", { name: target.name, br: target.br })
          : t("summary.targetTitle", {
              name: target.name,
              rank: roman(target.rank),
              br: target.br,
            });
      $("#sumTargetNote").textContent =
        target.rank == null
          ? t("summary.targetNoteNoRank", { status: statusText(lvl) })
          : t("summary.targetNote", {
              rank: roman(target.rank),
              status: statusText(lvl),
            });
    } else {
      $("#sumTarget").textContent = t("summary.targetLabel", { count: fmt(targets.length) });
      $("#sumTarget").title = targets
        .map((target) =>
          target.rank == null
            ? t("summary.targetTitleMultiNoRank", {
                name: target.name,
                status: statusText(ui.status[target.id] || 0),
              })
            : t("summary.targetTitleMulti", {
                name: target.name,
                rank: roman(target.rank),
                status: statusText(ui.status[target.id] || 0),
              })
        )
        .join("\n");
      const parts = [];
      if (openTargets) parts.push(t("summary.targetOpen", { n: fmt(openTargets) }));
      if (researchedTargets) parts.push(t("summary.targetResearched", { n: fmt(researchedTargets) }));
      if (ownedTargets) parts.push(t("summary.targetOwned", { n: fmt(ownedTargets) }));
      $("#sumTargetNote").textContent = parts.join(" · ");
    }

    if (!targets.length) {
      const data = activeData();
      const full = data && data.fullTree && typeof data.fullTree === "object" ? data.fullTree : null;
      if (full && Number.isFinite(Number(full.rp)) && Number.isFinite(Number(full.sl))) {
        $("#sumRp").textContent = fmt(full.rp);
        $("#sumRpNote").textContent = t("summary.fullTreeNote");
        $("#sumSl").textContent = fmt(full.sl);
        $("#sumSlNote").textContent = t("summary.fullTreeNote");
        $("#sumCount").textContent = fmt(full.count || 0);
        $("#sumCountNote").textContent = t("summary.fullTreeCount");
      } else {
        $("#sumRp").textContent = t("misc.dash");
        $("#sumRpNote").textContent = t("summary.noTargets");
        $("#sumSl").textContent = t("misc.dash");
        $("#sumSlNote").textContent = "";
        $("#sumCount").textContent = t("misc.dash");
        $("#sumCountNote").textContent = "";
      }
      $("#sumGates").textContent = t("misc.dash");
      $("#sumGatesNote").textContent = t("summary.noTargets");
      return;
    }

    const onlyExtras = extraTargets === targets.length;
    if (onlyExtras) {
      /* Direct targets have no RP tree plan; show their GE/SL purchase. */
      const pending = targets.filter((target) => !(ui.status[target.id] || 0));
      const ge = pending.reduce(
        (sum, target) => sum + (target.priceType === "ge" ? Number(target.price) || 0 : 0),
        0
      );
      const sl = pending.reduce(
        (sum, target) => sum + (target.priceType === "sl" ? Number(target.price) || 0 : 0),
        0
      );
      $("#sumRp").textContent = "0";
      $("#sumRpNote").textContent = t("summary.directNoRp");
      $("#sumSl").textContent = fmt(sl);
      $("#sumSlNote").textContent =
        ge > 0 ? t("summary.directGe", { ge: fmt(ge) }) : t("summary.directUnknown");
      $("#sumCount").textContent = fmt(pending.length);
      $("#sumCountNote").textContent =
        pending.length === 1
          ? t("summary.partDirectOne")
          : pending.length
            ? t("summary.partDirect", { n: fmt(pending.length), raw: pending.length })
            : t("summary.directAllOwned");
      $("#sumGates").textContent = "0/0";
      $("#sumGatesNote").textContent = t("summary.directGates");
      return;
    }

    if (!res || res.error) {
      $("#sumRp").textContent = t("misc.dash");
      $("#sumRpNote").textContent = res && res.error === "no-plan" ? t("summary.noPlan") : t("summary.error");
      $("#sumSl").textContent = t("misc.dash");
      $("#sumSlNote").textContent = "";
      $("#sumCount").textContent = t("misc.dash");
      $("#sumCountNote").textContent = "";
      $("#sumGates").textContent = t("misc.dash");
      $("#sumGatesNote").textContent = "";
      return;
    }

    if (res.alreadyOwned || (targets.length && !res.plan.length)) {
      $("#sumRp").textContent = "0";
      $("#sumRpNote").textContent =
        targets.length === 1 ? t("summary.targetOwnedOne") : t("summary.allOwned");
      $("#sumSl").textContent = "0";
      $("#sumSlNote").textContent = t("summary.noRest");
      $("#sumCount").textContent = "0";
      $("#sumCountNote").textContent = t("summary.noRestPlan");
      $("#sumGates").textContent = `${res.gatesMet}/${res.gatesRequired}`;
      $("#sumGatesNote").textContent = t("summary.ownedGatesNotNeeded");
      return;
    }

    const sl = res.total.sl + (ui.crew ? res.total.train : 0);
    const pathCount = res.plan.filter((p) => p.onPath && !p.extra).length;
    const gateCount = res.plan.filter((p) => !p.onPath && !p.extra).length;
    const directCount = res.plan.filter((p) => p.extra).length;
    $("#sumRp").textContent = fmt(res.total.rp);
    $("#sumRpNote").textContent =
      (res.objective === "sl" ? t("summary.slOptimized") : t("summary.minRp")) +
      (targets.length > 1 ? t("summary.combined") : "") +
      (res.startRank > 1 ? t("summary.startRank", { rank: roman(res.startRank) }) : "");
    $("#sumSl").textContent = fmt(sl);
    const slNote = ui.crew
      ? t("summary.crewIncluded", { crew: fmt(res.total.train) })
      : t("summary.slNoCrew");
    $("#sumSlNote").textContent =
      res.total.ge > 0 ? `${slNote}${t("summary.geSuffix", { ge: fmt(res.total.ge) })}` : slNote;
    $("#sumCount").textContent = fmt(res.plan.length);
    const parts = [];
    if (pathCount) parts.push(t("summary.partPath", { n: fmt(pathCount), raw: pathCount }));
    if (gateCount) {
      const saved = savedAgainstBaseline(core, res, activeObjective());
      const covered = gatesCoveredByExtras(core, res.gates).reduce((sum, entry) => sum + entry.count, 0);
      parts.push(
        t("summary.partGates", {
          n: fmt(gateCount),
          raw: gateCount,
          extra: covered ? t("summary.extraSuffix", { n: fmt(covered) }) : "",
          saved: saved && saved.rp ? t("summary.savedSuffix", { rp: fmt(saved.rp) }) : "",
        })
      );
    }
    if (directCount) parts.push(t("summary.partDirect", { n: fmt(directCount), raw: directCount }));
    $("#sumCountNote").textContent = `${parts.join(" · ") || t("summary.noVehicle")}${
      ownedTargets
        ? ownedTargets === 1
          ? t("summary.targetsDoneOne")
          : t("summary.targetsDone", { n: fmt(ownedTargets) })
        : ""
    }${offPlanCount ? t("summary.offPlan", { n: fmt(offPlanCount) }) : ""}`;
    $("#sumGates").textContent = `${res.gatesMet}/${res.gatesRequired}`;
    $("#sumGatesNote").textContent =
      (res.gatesMet === res.gatesRequired ? t("summary.gatesMet") : t("summary.gatesOpen")) +
      (extraTargets
        ? t(extraTargets === 1 ? "summary.directTargetNoGateOne" : "summary.directTargetNoGate", {
            n: fmt(extraTargets),
          })
        : "");
  }

  function spentIdLists() {
    const owned = [];
    const researched = [];
    for (const [id, level] of Object.entries(ui.status)) {
      if (level === 2) owned.push(id);
      else if (level === 1) researched.push(id);
    }
    return { owned, researched };
  }

  /* The spending modal lists all 44 trees; the compact line above the tree
   * only shows the active tree, so it computes one tree instead of all 44. */
  function spentData() {
    const { owned, researched } = spentIdLists();
    return window.WTTreeCore.computeSpent(TREES, owned, researched);
  }

  function spentActiveData() {
    const data = activeData();
    if (!data) return { perTree: {}, total: { trees: 0 } };
    const { owned, researched } = spentIdLists();
    return window.WTTreeCore.computeSpent([data], owned, researched);
  }

  function renderSpentLine() {
    const label = $("#spentLabel");
    if (!label) return;
    const data = spentActiveData();
    const entry = data.perTree[activeKey()];
    label.innerHTML = t("spent.label", {
      rp: fmt(entry ? entry.rp : 0),
      sl: fmt(entry ? entry.sl : 0),
    });
    const note = $("#spentNote");
    if (note) {
      const extras = entry && entry.extras ? entry.extras : null;
      const extraText =
        extras && extras.owned
          ? t("spent.noteExtras", {
              count: fmt(extras.owned),
              ge: extras.ge ? t("spent.noteGe", { ge: fmt(extras.ge) }) : "",
              sl: extras.sl ? ` (${t("price.sl", { n: fmt(extras.sl) })})` : "",
              unknown: extras.unknownPrice ? t("spent.noteUnknown", { n: fmt(extras.unknownPrice) }) : "",
            })
          : "";
      note.textContent = entry
        ? t("spent.note", {
            owned: fmt(entry.owned),
            researched: fmt(entry.researched),
            extras: extraText,
          })
        : "";
    }
  }

  function extrasCell(extras) {
    return `${fmt(extras.owned)}${extras.ge ? ` · ${fmt(extras.ge)} GE` : ""}${
      extras.sl ? ` · ${fmt(extras.sl)} SL` : ""
    }${extras.unknownPrice ? ` · ${t("spent.unknownShort", { n: fmt(extras.unknownPrice) })}` : ""}`;
  }

  function renderSpentTable() {
    const body = $("#spentBody");
    const foot = $("#spentFoot");
    if (!body || !foot) return;
    const data = spentData();
    const active = activeKey();
    const rows = [];
    for (const [nation] of NATIONS) {
      for (const [type] of TYPES) {
        const key = treeKey(nation, type);
        const entry = data.perTree[key];
        /* Nations without a naval tree have no row for it.  A row with
           zeros would look like an existing, empty tree. */
        if (!dataFor(key) || !entry) continue;
        const isActive = key === active;
        const extras = entry && entry.extras ? entry.extras : { owned: 0, ge: 0, sl: 0, unknownPrice: 0 };
        rows.push(
          `<tr${isActive ? ' class="is-active" aria-current="true"' : ""}>
            <td>${esc(nationLabel(nation))}${
              isActive ? ` <span class="spent-active-tag">${t("spent.active")}</span>` : ""
            }</td>
            <td>${esc(typeLabel(type))}</td>
            <td class="num">${fmt(entry ? entry.owned : 0)}</td>
            <td class="num">${fmt(entry ? entry.researched : 0)}</td>
            <td class="num">${extrasCell(extras)}</td>
            <td class="num">${fmt(entry ? entry.rp : 0)}</td>
            <td class="num">${fmt(entry ? entry.sl : 0)}</td>
          </tr>`
        );
      }
    }
    body.innerHTML = rows.join("");
    const totalExtras = data.total.extras || { owned: 0, ge: 0, sl: 0, unknownPrice: 0 };
    foot.innerHTML = `<tr>
      <th scope="row" colspan="2">${t("spent.total", { n: fmt(data.total.trees) })}</th>
      <td class="num">${fmt(data.total.owned)}</td>
      <td class="num">${fmt(data.total.researched)}</td>
      <td class="num">${extrasCell(totalExtras)}</td>
      <td class="num">${fmt(data.total.rp)}</td>
      <td class="num">${fmt(data.total.sl)}</td>
    </tr>`;
    const meta = $("#spentMeta");
    if (meta) {
      meta.textContent = t("spent.meta", {
        trees: fmt(data.total.trees),
        owned: fmt(data.total.owned),
        researched: fmt(data.total.researched),
        extras: fmt(totalExtras.owned),
        ge: totalExtras.ge ? t("spent.metaGe", { ge: fmt(totalExtras.ge) }) : "",
        sl: totalExtras.sl ? ` · ${t("price.sl", { n: fmt(totalExtras.sl) })}` : "",
        unknown: totalExtras.unknownPrice
          ? t("spent.metaUnknown", { n: fmt(totalExtras.unknownPrice) })
          : "",
      });
    }
  }

  function openSpent() {
    renderSpentTable();
    const modal = $("#spentModal");
    if (!modal) return;
    if (typeof modal.showModal === "function") {
      if (!modal.open) modal.showModal();
    } else {
      modal.setAttribute("open", "");
    }
  }

  function closeSpent() {
    const modal = $("#spentModal");
    if (!modal) return;
    if (typeof modal.close === "function") {
      if (modal.open) modal.close();
    } else {
      modal.removeAttribute("open");
    }
  }

  function loadEstimate() {
    try {
      const raw = localStorage.getItem(ESTIMATE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (!saved || typeof saved !== "object") return;
      ui.avgRp = saved.rp == null ? "" : String(saved.rp);
      ui.avgSl = saved.sl == null ? "" : String(saved.sl);
    } catch (err) {
      /* corrupt or unavailable storage: keep the inputs empty */
    }
  }

  function saveEstimate() {
    try {
      localStorage.setItem(ESTIMATE_KEY, JSON.stringify({ rp: ui.avgRp, sl: ui.avgSl }));
    } catch (err) {
      /* The estimate is optional and separate from the progress store: a
         failed write must not claim the progress itself was not saved. */
    }
  }

  function applyEstimateInputs() {
    const rp = $("#avgRp");
    if (rp) rp.value = ui.avgRp;
    const sl = $("#avgSl");
    if (sl) sl.value = ui.avgSl;
  }

  function renderEstimate(res) {
    const gamesEl = $("#estimateGames");
    const noteEl = $("#estimateNote");
    const detailEl = $("#estimateDetail");
    const box = $("#estimateResult");
    if (!gamesEl || !noteEl || !detailEl || !box) return;
    const unitEl = $("#estimateGamesUnit");
    const setUnit = (raw) => {
      if (!unitEl) return;
      if (raw == null) {
        delete unitEl.dataset.raw;
        unitEl.textContent = t("estimate.gamesEmpty");
      } else {
        unitEl.dataset.raw = String(raw);
        unitEl.textContent = t("estimate.gamesUnit", { raw, n: raw });
      }
    };

    /* `unit` carries the match plural for the number in `games`; the page is
       English only, so this unit is written once per estimate update. */
    const show = (games, note, detail, muted) => {
      gamesEl.textContent = games;
      noteEl.textContent = note;
      detailEl.textContent = detail;
      box.classList.toggle("invalid", !!muted);
    };

    if (!activeTargetIds().length) {
      show(t("misc.dash"), t("estimate.noTargets"), t("estimate.noTargetsDetail"), true);
      return;
    }

    const coreForEstimate = activeCore();
    const targetNodes = activeTargetIds()
      .map((id) => coreForEstimate && coreForEstimate.byId.get(id))
      .filter(Boolean);
    if (res && !res.error && targetNodes.length && targetNodes.every((node) => node._extra)) {
      const pending = targetNodes.filter((node) => !(ui.status[node.id] || 0));
      setUnit(null);
      show(
        pending.length ? t("estimate.noRp") : "0",
        pending.length ? t("estimate.direct") : t("estimate.ownedOne"),
        pending.length
          ? t("estimate.directDetail", { prices: pending.map((node) => priceText(node)).join(", ") })
          : t("estimate.noRestCost")
      );
      return;
    }

    if (res && res.alreadyOwned) {
      setUnit(null);
      show(
        "0",
        activeTargetIds().length === 1 ? t("estimate.ownedOne") : t("estimate.ownedAll"),
        t("estimate.noRestCost")
      );
      return;
    }

    if (!res || res.error) {
      show(t("misc.dash"), t("estimate.noPlan"), t("estimate.noPlanDetail"), true);
      return;
    }

    const core = activeCore();
    const sl = res.total.sl + (ui.crew ? res.total.train : 0);
    const est = core.estimateGames(res.total.rp, sl, ui.avgRp, ui.avgSl);

    if (!est.hasAverages) {
      const entered = String(ui.avgRp).trim() !== "" || String(ui.avgSl).trim() !== "";
      show(
        t("misc.dash"),
        entered ? t("estimate.enterPositive") : t("estimate.needInput"),
        t("estimate.ignored"),
        true
      );
      return;
    }

    const parts = [];
    if (est.rpGames !== null) parts.push(t("estimate.partRp", { n: fmt(est.rpGames) }));
    if (est.slGames !== null) parts.push(t("estimate.partSl", { n: fmt(est.slGames) }));
    let note;
    if (est.limiting === "both") {
      note = t("estimate.noteBoth");
    } else if (est.rpGames !== null && est.slGames !== null) {
      note = est.limiting === "rp" ? t("estimate.noteRpLimited") : t("estimate.noteSlLimited");
    } else {
      note = est.limiting === "rp" ? t("estimate.noteOnlyRp") : t("estimate.noteOnlySl");
    }
    setUnit(est.games);
    show(fmt(est.games), note, parts.join(" · "));
  }

  function renderTargetBar(res) {
    const bar = $("#targetBar");
    const core = activeCore();
    if (!bar || !core) return;
    const targetIds = activeTargetIds();
    if (!targetIds.length) {
      bar.innerHTML = `<span class="tb-empty">${t("targets.empty")}</span>`;
      bar.setAttribute("aria-label", t("targets.noneAria"));
      return;
    }
    const chips = targetIds
      .map((id) => {
        const target = core.byId.get(id);
        if (!target) return "";
        const lvl = ui.status[id] || 0;
        const kindChip = target._extra
          ? `<span class="chip-kind kind-${esc(target.kind)}">${esc(kindLabel(target.kind))}</span>`
          : "";
        const price = target._extra ? priceText(target) : "";
        return `<span class="target-chip${target._extra ? " is-extra" : ""}" title="${esc(
          target.rank == null
            ? t("targets.chipTitleNoRank", {
                name: target.name,
                br: target.br,
                price: price ? ` · ${price}` : "",
                status: statusText(lvl),
              })
            : t("targets.chipTitle", {
                name: target.name,
                rank: roman(target.rank),
                br: target.br,
                price: price ? ` · ${price}` : "",
                status: statusText(lvl),
              })
        )}">
          ${kindChip}<span class="chip-name">${esc(target.name)}</span>
          <span class="chip-state ${lvl === 2 ? "is-owned" : lvl === 1 ? "is-researched" : ""}">${statusText(lvl)}</span>
          <button class="chip-remove" type="button" data-remove-target="${esc(id)}" aria-label="${esc(
            t("targets.removeAria", { name: target.name })
          )}" title="${t("targets.remove")}">×</button>
        </span>`;
      })
      .join("");
    let rest = "";
    let restText = "";
    const extrasOnly =
      targetIds.length && targetIds.every((id) => core.byId.get(id) && core.byId.get(id)._extra);
    if (extrasOnly) {
      const pending = targetIds
        .map((id) => core.byId.get(id))
        .filter((target) => target && !(ui.status[target.id] || 0));
      const ge = pending.reduce(
        (sum, target) => sum + (target.priceType === "ge" ? Number(target.price) || 0 : 0),
        0
      );
      rest = `<span class="tb-rest">${t("targets.direct", {
        count: fmt(pending.length),
        ge: ge ? t("targets.directGe", { ge: fmt(ge) }) : "",
      })}</span>`;
      restText = t(pending.length === 1 ? "targets.directAriaOne" : "targets.directAria", {
        count: fmt(pending.length),
        ge: ge ? t("targets.directAriaGe", { ge: fmt(ge) }) : "",
      });
    } else if (res && !res.error) {
      if (res.alreadyOwned || !res.plan.length) {
        rest = `<span class="tb-rest">${t("targets.restOwned")}</span>`;
        restText = t("targets.restOwnedAria");
      } else {
        const sl = res.total.sl + (ui.crew ? res.total.train : 0);
        rest = `<span class="tb-rest">${t("targets.rest", {
          rp: fmt(res.total.rp),
          sl: fmt(sl),
          ge: res.total.ge ? t("targets.directGe", { ge: fmt(res.total.ge) }) : "",
          count: fmt(res.plan.length),
        })}</span>`;
        restText = t("targets.restAria", {
          rp: fmt(res.total.rp),
          sl: fmt(sl),
          ge: res.total.ge ? t("targets.restAriaGe", { ge: fmt(res.total.ge) }) : "",
          count: fmt(res.plan.length),
        });
      }
    }
    const names = targetIds.map((id) => core.byId.get(id)?.name || id).join(", ");
    bar.setAttribute(
      "aria-label",
      t(targetIds.length === 1 ? "targets.ariaOne" : "targets.aria", {
        count: fmt(targetIds.length),
        names,
        rest: restText ? `, ${restText}` : "",
      })
    );
    bar.innerHTML = `<span class="tb-pin">${PIN_SVG}</span><span class="queue-label">${t("targets.label")}</span><span class="target-queue">${chips}</span>${rest}`;
  }

  function fallbackGates(now) {
    const core = activeCore();
    const targets = activeTargetIds()
      .map((id) => core.byId.get(id))
      .filter(Boolean);
    const openTargets = targets.filter((target) => (ui.status[target.id] || 0) < 2 && !target._extra);
    const maxOpenRank = openTargets.length
      ? Math.max(...openTargets.map((target) => target.rank))
      : 0;
    const req = core.rankRequirements.slice(0, core.gateRanks);
    if (maxOpenRank > 0) {
      for (let i = maxOpenRank - 1; i < core.gateRanks; i++) req[i] = 0;
    } else {
      req.fill(0);
    }
    return req.map((required, i) => ({
      rank: i + 1,
      required,
      current: now.gateCountByRank[i],
      bought: now.bought[i],
      extra: now.extraGateByRank[i],
      owned: now.ownedByRank[i],
      added: 0,
      after: now.gateCountByRank[i],
      needBuy: Math.max(0, required - now.gateCountByRank[i]),
      met: required === 0 || now.gateCountByRank[i] >= required,
    }));
  }

  function renderGates(res) {
    const core = activeCore();
    if (!core) return;
    const targetIds = activeTargetIds();
    if (!targetIds.length) {
      const grid = $("#gateGrid");
      if (grid) grid.innerHTML = "";
      const info = $("#gateInfo");
      if (info) info.textContent = t("gates.noTargets");
      return;
    }
    const now = core.stats(treeStatus(core));
    const emptyReq = Array.isArray(res && res.req) && res.req.every((value) => !value);
    const rawGates =
      res && Array.isArray(res.gates) && res.gates.length && !emptyReq ? res.gates : fallbackGates(now);
    /* Only gates of ranks that actually contain researchable vehicles: a tree
     * that starts at rank V (helicopters) has no I–IV rows and no I–IV gate
     * tiles. */
    const gates = rawGates.filter((gate) => core.ranks.includes(gate.rank));
    const targets = targetIds.map((id) => core.byId.get(id)).filter(Boolean);
    const targetOwned = !!(res && res.alreadyOwned) && targets.length > 0;
    const extrasOnly = targets.length > 0 && targets.every((target) => target._extra);
    const parts = gates.map((g) => {
      /* g.current counts bought researchable + owned extras (capped at the
       * requirement); g.bought is the researchable-only part. The tile shows
       * "Besitz x/y" including extras and the reduction. */
      const bought = Number.isFinite(g.bought) ? g.bought : g.current;
      const extra = Number.isFinite(g.extra) ? g.extra : 0;
      const extraOwnedAtRank = now.extrasByRank[g.rank - 1] || 0;
      const needed = g.required > 0 && !targetOwned && !extrasOnly;
      const met = !needed || g.after >= g.required;
      const boughtOnlyMet = needed && g.required > 0 && bought + Math.max(0, g.added) >= g.required;
      const cls = ["gate"];
      if (!needed) cls.push("not-needed");
      else if (met) cls.push("met");
      else if (boughtOnlyMet) cls.push("owned");
      else cls.push("pending");
      if (extra > 0 && needed) cls.push("has-extra");
      if (extraOwnedAtRank) cls.push("has-owned");
      const count = g.required > 0 ? `${g.current}/${g.required}` : `${g.current}/${t("misc.dash")}`;
      const extraText = extra
        ? t("gates.extraPart", {
            extra: fmt(extra),
            n: fmt(extra),
            kind: t(extra === 1 ? "gates.extraOne" : "gates.extraMany", { n: fmt(extra) }),
          })
        : "";
      const needBuy = Number.isFinite(g.needBuy) ? g.needBuy : Math.max(0, g.required - g.after);
      const addedText = extra
        ? t("gates.planAdded", { n: fmt(g.added), extra: t("gates.planAddedReduced", { extra: fmt(extra) }) })
        : t("gates.planAdded", { n: fmt(g.added), extra: "" });
      const plan = targetOwned || extrasOnly
        ? t("misc.dash")
        : !targets.length
          ? t("gates.noTargets")
          : needed
            ? g.added > 0
              ? addedText
              : g.current >= g.required
                ? t("gates.met")
                : t("gates.missing", { n: fmt(needBuy) })
            : t("gates.notNeeded");
      const title = t("gates.titleAttr", {
        rank: roman(g.rank),
        current: fmt(g.current),
        required: g.required ? fmt(g.required) : t("misc.dash"),
        bought: fmt(bought),
        owned: extraOwnedAtRank
          ? t("gates.titleOwned", { owned: fmt(g.current), extras: fmt(extraOwnedAtRank) })
          : "",
        added: fmt(g.added),
      });
      const ownedNote = extraOwnedAtRank
        ? `<span class="gate-owned">${t("gates.ownedNote", {
            owned: fmt(g.current),
            required: g.required ? fmt(g.required) : t("misc.dash"),
            extra: extra ? t("gates.ownedNoteReduced", { extra: fmt(extra), need: fmt(needBuy) }) : "",
          })}</span>`
        : "";
      return `<div class="${cls.join(" ")}" data-rank="${g.rank}" title="${esc(title)}" role="group" aria-label="${esc(
        t("gates.ariaOne", { rank: roman(g.rank), count, plan, extra: extraText })
      )}">
        <span class="gate-rank">${roman(g.rank)}</span>
        <span class="gate-count">${count}</span>
        <span class="gate-plan">${plan}</span>
        ${ownedNote}
      </div>`;
    });
    $("#gateGrid").innerHTML = parts.join("");
    const needed = gates.filter((g) => g.required > 0).length;
    const met = gates.filter((g) => g.required > 0 && g.after >= g.required).length;
    const openTargets = targets.filter((target) => (ui.status[target.id] || 0) < 2 && !target._extra);
    const maxOpenRank = openTargets.length
      ? Math.max(...openTargets.map((target) => target.rank))
      : 0;
    $("#gateInfo").textContent = !targets.length
      ? t("gates.noTargets")
      : targetOwned
        ? t("gates.infoOwned")
        : extrasOnly
          ? t("gates.infoDirect")
          : t("gates.info", {
              met: fmt(met),
              needed: fmt(needed),
              rank: roman(maxOpenRank),
              extra: gates.reduce((sum, g) => sum + (Number.isFinite(g.extra) ? g.extra : 0), 0)
                ? t("gates.infoExtra", { extra: fmt(gates.reduce((sum, g) => sum + g.extra, 0)) })
                : "",
            });
  }

  function planRow(e, core) {
    const tags = [];
    if (e.extra) tags.push(`<span class="tag2 kind">${esc(kindLabel(e.kind))}</span>`);
    if (e.isTarget) tags.push(`<span class="tag2 target">${t("plan.tagTarget")}</span>`);
    if (e.onPath && !e.isTarget && !e.extra) tags.push(`<span class="tag2 path">${t("plan.tagPath")}</span>`);
    if (e.isGate)
      tags.push(
        `<span class="tag2 plan-gate-flag">${GATE_LOCK_SVG}${t("plan.tagGate")}</span>`
      );
    if (e.extra) tags.push(`<span class="tag2 direct">${t("plan.tagDirect")}</span>`);
    if (e.was === 1) tags.push(`<span class="tag2 researched">${t("plan.tagResearched")}</span>`);
    if (!e.extra && e.node._kind === "optional")
      tags.push(`<span class="tag2 opt">${t("plan.tagOptional")}</span>`);
    const rp = e.extra ? "0 <small>RP</small>" : `${fmt(e.rp)} <small>RP</small>`;
    const sl = `${fmt(e.sl)} <small>SL</small>`;
    const price = e.extra ? `<span class="plan-price">${esc(priceText(e.node))}</span>` : "";
    const crew = ui.crew && !e.extra ? `<span class="plan-crew">${t("plan.crew", { n: fmt(e.train) })}</span>` : "";
    return `<div class="plan-row${e.extra ? " is-extra" : ""}">
      <div class="plan-name"><b>${esc(e.node.name)}</b><span>${esc(rankText(e.node))} · BR ${esc(e.node.br)}${
        !e.extra && e.node._kind === "optional" ? t("plan.subOptional") : ""
      }</span></div>
      <div class="plan-costs">${rp} · ${sl}${price}${crew}</div>
      <div class="plan-tags">${tags.join("")}</div>
    </div>`;
  }

  function renderPlan(res, planInfo) {
    const planEl = $("#plan");
    const info = $("#planInfo");
    const core = activeCore();
    if (!planEl || !info || !core) return;
    const targetIds = activeTargetIds();
    const targets = targetIds.map((id) => core.byId.get(id)).filter(Boolean);
    const offPlan = planInfo && planInfo.offPlan ? Object.values(planInfo.offPlan) : [];

    if (!targets.length) {
      info.textContent = t("summary.noTargets");
      planEl.innerHTML = `<p class="plan-empty">${t("plan.empty")}</p>`;
      return;
    }

    if (!res || res.error) {
      info.textContent = "";
      planEl.innerHTML = `<p class="plan-empty">${
        res && res.error === "no-plan" ? t("plan.noPlanTargets") : t("plan.noPlan")
      }</p>`;
      return;
    }

    if (res.alreadyOwned || !res.plan.length) {
      info.textContent = t("plan.zero");
      planEl.innerHTML = `<div class="plan-success"><b>${
        targets.length === 1 ? t("plan.ownedOne") : t("plan.ownedAll")
      }</b><span>${t("plan.ownedDetail")}</span></div>`;
      return;
    }

    const sl = res.total.sl + (ui.crew ? res.total.train : 0);
    const extras = res.plan.filter((e) => e.extra);
    const regular = res.plan.filter((e) => !e.extra);
    info.textContent = t("plan.info", {
      count: fmt(res.plan.length),
      rp: fmt(res.total.rp),
      sl: fmt(sl),
      ge: res.total.ge ? t("plan.ge", { ge: fmt(res.total.ge) }) : "",
      targets: targets.length === 1 ? t("plan.targetOne") : t("plan.targetMany", { n: fmt(targets.length) }),
      offPlan: offPlan.length
        ? t(offPlan.length === 1 ? "plan.offPlanOne" : "plan.offPlan", { n: fmt(offPlan.length) })
        : "",
    });

    const lines = [...new Set(core.segments.map((s) => s.line))].sort((a, b) => a - b);
    const extraCovers = gatesCoveredByExtras(core, res.gates);
    const groups = [];
    for (const line of lines) {
      const entries = regular.filter((e) => e.line === line);
      if (!entries.length) continue;
      const lineRp = entries.reduce((sum, e) => sum + e.rp, 0);
      const lineSl = entries.reduce((sum, e) => sum + e.sl, 0);
      const byRank = new Map();
      for (const e of entries) {
        if (!byRank.has(e.rank)) byRank.set(e.rank, []);
        byRank.get(e.rank).push(e);
      }
      const rankParts = [...byRank.keys()]
        .sort((a, b) => a - b)
        .map((rank) => {
          const list = byRank.get(rank);
          const cover = extraCovers.find((entry) => entry.rank === rank);
          return `<div class="plan-rank"><div class="plan-rank-label">${t("plan.rankLabel", {
            rank: roman(rank),
            n: fmt(list.length),
          })}${cover ? t("plan.rankExtraNote", { n: fmt(cover.count) }) : ""}</div>${list
            .map((e) => planRow(e, core))
            .join("")}</div>`;
        })
        .join("");
      groups.push(`<div class="plan-line">
        <div class="plan-line-head"><span>${t("plan.lineHead", {
          n: fmt(line + 1),
        })}</span><span>${t("plan.lineSum", {
          count: fmt(entries.length),
          rp: fmt(lineRp),
          sl: fmt(lineSl),
        })}</span></div>
        ${rankParts}
      </div>`);
    }
    if (extras.length) {
      const ge = extras.reduce(
        (sum, e) => sum + (e.priceType === "ge" ? Number(e.price) || 0 : 0),
        0
      );
      const slExtra = extras.reduce(
        (sum, e) => sum + (e.priceType === "sl" ? Number(e.price) || 0 : 0),
        0
      );
      const unknown = extras.filter((e) => e.priceType !== "ge" && e.priceType !== "sl").length;
      groups.push(`<div class="plan-line plan-line-extras">
        <div class="plan-line-head"><span>${t("plan.extrasHead")}</span><span>${t("plan.extrasSum", {
          count: fmt(extras.length),
          ge: ge ? t("plan.ge", { ge: fmt(ge) }) : "",
          sl: slExtra ? t("plan.extrasSl", { sl: fmt(slExtra) }) : "",
          unknown: unknown ? t("plan.extrasUnknown", { n: fmt(unknown) }) : "",
        })}</span></div>
        <div class="plan-rank">${extras.map((e) => planRow(e, core)).join("")}</div>
      </div>`);
    }
    const byRankId = (a, b) => (a.rank || 0) - (b.rank || 0) || String(a.id).localeCompare(String(b.id));
    const offPlanGate = offPlan.filter((entry) => entry.gateUseful).sort(byRankId);
    const offPlanExtras = offPlan.filter((entry) => entry.extra && !entry.gateUseful).sort(byRankId);
    const offPlanOther = offPlan
      .filter((entry) => !entry.gateUseful && !entry.extra)
      .sort(byRankId);
    const names = (list) =>
      list
        .slice(0, 8)
        .map((entry) => esc(core.byId.get(entry.id)?.name || entry.id))
        .join(", ") + (list.length > 8 ? t("plan.moreNames", { n: fmt(list.length - 8) }) : "");
    const notes = [];
    if (offPlanGate.length) {
      const extraGates = offPlanGate.filter((entry) => entry.extra);
      const researchGates = offPlanGate.filter((entry) => !entry.extra);
      if (extraGates.length) {
        /* Rank VII: 3 extras count — the plan needs them for the gate. */
        const cover = gatesCoveredByExtras(core, res.gates);
        const ranks = [...new Set(extraGates.map((entry) => entry.rank))].sort((a, b) => a - b);
        notes.push(
          t("plan.offPlanExtraGateNote", {
            names: names(extraGates),
            ranks: ranks
              .map((rank) => {
                const counted = cover.find((entry) => entry.rank === rank);
                return t("plan.gateExtraItem", { rank: roman(rank), n: fmt(counted ? counted.count : 0) });
              })
              .join(", "),
          })
        );
      }
      if (researchGates.length) {
        notes.push(t("plan.offPlanGateNote", { names: names(researchGates) }));
      }
    }
    if (offPlanExtras.length) {
      notes.push(t("plan.offPlanExtraNote", { names: names(offPlanExtras) }));
    }
    if (offPlanOther.length) {
      notes.push(t("plan.offPlanOtherNote", { names: names(offPlanOther) }));
    }
    /* Which extras already cover a gate, so the shorter plan is explained.
     * The per-rank labels in the plan show the same number, so only the
     * extras at a rank the remaining plan no longer touches are listed. */
    const plannedRanks = new Set(regular.map((entry) => entry.rank));
    const gateExtras = gatesCoveredByExtras(core, res.gates).filter(
      (entry) => !plannedRanks.has(entry.rank)
    );
    if (gateExtras.length) {
      notes.push(
        t("plan.gateExtraNote", {
          list: gateExtras
            .map((entry) => t("plan.gateExtraItem", { rank: roman(entry.rank), n: fmt(entry.count) }))
            .join(", "),
        })
      );
    }
    const footer = notes.length
      ? `<p class="plan-offplan-note">${notes.join("<br>")}</p>`
      : "";
    planEl.innerHTML = (groups.join("") || `<p class="plan-empty">${t("plan.emptyNoRest")}</p>`) + footer;
  }

  /* Rest cost of the same targets without any owned extras, for the summary
   * ("… RP saved"). Only scheduled when an extra is actually owned and the
   * main render does not wait for it: the baseline solve runs in a following
   * task and updates the summary note when ready. Cached per tree/status,
   * targets, objective and start rank; the full status is part of the key so
   * changing owned extras invalidates the saved value as well. */
  const baselineCache = new Map();
  const baselinePending = new Set();
  let baselineTimer = null;
  let baselineTimerKey = null;
  function savedAgainstBaseline(core, res, objective) {
    if (!res || res.error || res.alreadyOwned) return null;
    const startRank = activeStartRank();
    const status = treeStatus(core);
    const targetIds = activeTargetIds();
    const baseStatus = {};
    let extrasOwned = false;
    for (const [id, level] of Object.entries(status)) {
      if (core.isExtra(id)) extrasOwned = true;
      else baseStatus[id] = level;
    }
    const researchOpen = targetIds.some((id) => !core.isExtra(id) && (status[id] || 0) < 2);
    if (!extrasOwned || !researchOpen) return null;
    const key = `${activeKey()}|${objective}|${startRank}|${targetIds.join(",")}|${JSON.stringify(status)}`;
    if (baselineCache.has(key)) return baselineCache.get(key);
    if (!baselinePending.has(key)) {
      if (baselineTimer !== null) {
        window.clearTimeout(baselineTimer);
        if (baselineTimerKey) baselinePending.delete(baselineTimerKey);
        baselineTimer = null;
        baselineTimerKey = null;
      }
      baselinePending.add(key);
      baselineTimerKey = key;
      const contextKey = activeKey();
      const plannedRes = res;
      const plannedTargets = targetIds.slice();
      baselineTimer = window.setTimeout(() => {
        baselineTimer = null;
        baselineTimerKey = null;
        baselinePending.delete(key);
        const base = core.solveMany(baseStatus, plannedTargets, objective, { startRank });
        const out =
          base && !base.error
            ? {
                rp: Math.max(0, base.total.rp - plannedRes.total.rp),
                sl: Math.max(0, base.total.sl - plannedRes.total.sl),
              }
            : null;
        if (baselineCache.size > 80) baselineCache.clear();
        baselineCache.set(key, out);
        if (ui.lastResult === plannedRes && activeKey() === contextKey) {
          renderSummary(plannedRes, ui.lastPlanInfo);
        }
      }, 0);
    }
    return null;
  }

  /* Ranks where owned extras cover part of the gate. The number is the gate
   * reduction (extras that count because the bought researchable vehicles do
   * not already fill the gate). */
  function gatesCoveredByExtras(core, gates) {
    const now = core.stats(treeStatus(core));
    const out = [];
    for (let rank = 1; rank <= core.gateRanks; rank++) {
      const gate = Array.isArray(gates) ? gates.find((g) => g.rank === rank) : null;
      const counted = gate
        ? Math.min(Math.max(0, gate.required - (Number.isFinite(gate.bought) ? gate.bought : gate.current)), Math.max(0, gate.extra))
        : Math.min(now.extraGateByRank[rank - 1] || 0, core.rankRequirements[rank - 1] || 0);
      if (counted > 0) out.push({ rank, count: counted });
    }
    return out;
  }

  function renderAll() {
    const core = activeCore();
    if (!core) return;
    const targetIds = activeTargetIds();
    const status = treeStatus(core);
    const res = core.solveMany(status, targetIds, activeObjective(), { startRank: activeStartRank() });
    const planInfo = window.WTTreeCore.planCardInfo(res, targetIds, status, core.byId);
    ui.lastResult = res;
    ui.lastPlanInfo = planInfo;
    const focusAnchor = renderTree(res, planInfo);
    renderSummary(res, planInfo);
    renderEstimate(res);
    renderTargetBar(res);
    renderGates(res);
    renderPlan(res, planInfo);
    applySearch();
    updateObjectiveButtons();
    const crew = $("#crew");
    if (crew) crew.checked = ui.crew;
    buildStartSelect();
    const sel = $("#targetSelect");
    if (sel) sel.value = "";
    updateTreeChrome();
    renderSpentLine();
    const spentModal = $("#spentModal");
    if (spentModal && spentModal.open) renderSpentTable();
    restoreCardScrollAnchor(focusAnchor);
  }

  function targetSummaryText(core, targets) {
    if (!targets.length) return { count: 0, names: "" };
    return {
      count: targets.length,
      names: targets.map((target) => target.name).join(", "),
    };
  }

  function treeLoadedMessage() {
    const core = activeCore();
    const targets = activeTargetIds()
      .map((id) => core.byId.get(id))
      .filter(Boolean);
    const summary = targetSummaryText(core, targets);
    return callMessage("toast.treeLoaded", {
      nation: nationLabel(ui.nation),
      type: typeLabel(ui.type),
      count: summary.count,
      names: summary.names,
      noTargets: t("toast.noTargets"),
    });
  }

  function switchTree(nation, type) {
    const nextType = availableType(nation, type);
    if (!nextType) return;
    const nextKey = treeKey(nation, nextType);
    if (nextKey === activeKey()) return;
    roving.grid.id = null;
    roving.extras.id = null;
    ui.nation = nation;
    ui.type = nextType;
    ui.search = "";
    const search = $("#search");
    if (search) search.value = "";
    ensureTarget(nextKey);
    buildTreeSelectors();
    buildFilterButtons();
    buildTargetSelect();
    buildStartSelect();
    renderAll();
    toast(treeLoadedMessage(), "info");
    saveState();
  }

  /* Global-search reveal: show the result's tree without creating its default
     target, writing progress or rewriting the share hash. A normal tree
     switch (sidebar/navigation) keeps creating the per-tree default target;
     only the search jump is a read-only view until the visitor edits. */
  function revealTreeView(nation, type) {
    const nextType = availableType(nation, type);
    if (!nextType) return;
    const nextKey = treeKey(nation, nextType);
    if (nextKey === activeKey()) return;
    roving.grid.id = null;
    roving.extras.id = null;
    ui.nation = nation;
    ui.type = nextType;
    ui.search = "";
    const search = $("#search");
    if (search) search.value = "";
    buildTreeSelectors();
    buildFilterButtons();
    buildTargetSelect();
    buildStartSelect();
    renderAll();
  }

  function cycleNode(id) {
    const core = activeCore();
    const n = core && core.byId.get(id);
    if (!n) return;
    const cur = ui.status[id] || 0;
    const next = (cur + 1) % 3;
    pushUndo();
    const res = core.applyStatus(treeStatus(core), id, next);
    replaceTreeStatus(core, res.status);
    ensureTarget(activeKey());

    const dep = res.removed.filter((x) => x !== id);
    if (next === 0) {
      const targetIds = activeTargetIds();
      const targetAffected = dep.some((x) => targetIds.includes(x)) || targetIds.includes(id);
      const parts = [callMessage("toast.reopen", { name: n.name })];
      if (dep.length) {
        parts.push(callMessage(dep.length === 1 ? "toast.depRemovedOne" : "toast.depRemoved", { n: dep.length }));
      }
      if (targetAffected) parts.push(callMessage("toast.targetAffected"));
      toast({ parts }, dep.length ? "warn" : "info");
    } else if (n._extra) {
      toast(
        callMessage("toast.extra", {
          name: n.name,
          status: statusText(next),
          kind: kindLabel(n.kind),
          price: priceText(n),
        }),
        next === 2 ? "buy" : "research"
      );
    } else {
      const parts = [callMessage("toast.status", { name: n.name, status: statusText(next) })];
      if (res.raised.length) {
        const names = res.raised
          .slice(0, 3)
          .map((x) => core.byId.get(x)?.name)
          .filter(Boolean);
        parts.push(
          callMessage(res.raised.length === 1 ? "toast.raisedOne" : "toast.raised", {
            n: res.raised.length,
            names: names.length
              ? t("toast.raisedNames", {
                  names: `${names.join(", ")}${res.raised.length > 3 ? " …" : ""}`,
                })
              : "",
          })
        );
      }
      toast(parts.length > 1 ? { parts } : parts[0], next === 2 ? "buy" : "research");
    }

    saveState();
    renderAll();
    buildTargetSelect();
  }

  function toggleTarget(id) {
    const core = activeCore();
    if (!core || !core.byId.has(id)) return;
    const key = activeKey();
    ensureTarget(key);
    const entry = ui.targets[key];
    if (!entry) return;
    const index = entry.ids.indexOf(id);
    const name = core.byId.get(id).name;
    if (index >= 0) {
      pushUndo();
      entry.ids.splice(index, 1);
      toast(
        callMessage("toast.targetRemoved", {
          name,
          rest: entry.ids.length
            ? t("toast.targetRemovedRest", { n: fmt(entry.ids.length) })
            : t("toast.targetRemovedNone"),
        }),
        "info"
      );
    } else {
      if (entry.ids.length >= MAX_TARGETS_PER_TREE) {
        toast(callMessage("toast.targetMaxTree", { n: fmt(MAX_TARGETS_PER_TREE) }), "warn");
        return;
      }
      if (totalTargetCount() >= MAX_TOTAL_TARGETS) {
        toast(callMessage("toast.targetMaxTotal", { n: fmt(MAX_TOTAL_TARGETS) }), "warn");
        return;
      }
      pushUndo();
      entry.ids.push(id);
      toast(
        callMessage("toast.targetAdded", { name, count: fmt(entry.ids.length) }),
        "info"
      );
    }
    ensureTarget(key);
    saveState();
    renderAll();
    buildTargetSelect();
  }

  function setObjective(objective) {
    if (objective !== "rp" && objective !== "sl") return;
    const key = activeKey();
    ensureTarget(key);
    if (ui.targets[key].o === objective) return;
    pushUndo();
    ui.targets[key].o = objective;
    updateObjectiveButtons();
    saveState();
    renderAll();
  }

  /* Quick starts act on the active tree only (no tree switch): the tree's own
   * default target, objective and start rank, neutral for every nation. */
  function applyPreset(name) {
    if (!name) return;
    if (name === "off") {
      const key = activeKey();
      ensureTarget(key);
      const core = activeCore();
      const fallback = defaultTarget(activeData(), key);
      const firstRank = core && Array.isArray(core.ranks) && core.ranks.length ? core.ranks[0] : 1;
      pushUndo();
      if (ui.targets[key]) {
        ui.targets[key] = { ids: fallback ? [fallback] : [], o: "rp", r: firstRank };
      }
      ui.crew = false;
      const crew = $("#crew");
      if (crew) crew.checked = false;
      saveState();
      updateObjectiveButtons();
      buildStartSelect();
      buildTargetSelect();
      renderAll();
      closeSettings();
      toast(callMessage("toast.presetReset", { rank: roman(firstRank) }), "info");
      return;
    }
    if (name === "rank1" || name === "rank2" || name === "sl") {
      /* Neutral for every tree: the active tree's default target, from rank I,
       * from rank II or with minimum SL. */
      const key = activeKey();
      ensureTarget(key);
      const core = activeCore();
      const fallback = defaultTarget(activeData(), key);
      const targetId = fallback && core && core.byId.has(fallback) ? fallback : null;
      pushUndo();
      if (ui.targets[key]) {
        ui.targets[key].ids = targetId ? [targetId] : [];
        ui.targets[key].o = name === "sl" ? "sl" : "rp";
      }
      const firstRank = core && Array.isArray(core.ranks) && core.ranks.length ? core.ranks[0] : 1;
      const ranks = core && Array.isArray(core.ranks) && core.ranks.length ? core.ranks : [1];
      const rank = name === "rank2" ? ranks[1] || firstRank : firstRank;
      if (ui.targets[key]) {
        ui.targets[key].r = normalizeStartRank(rank, key, ui.targets[key].ids);
      }
      updateObjectiveButtons();
      buildStartSelect();
      saveState();
      renderAll();
      buildTargetSelect();
      closeSettings();
      toast(
        callMessage("toast.preset", {
          name: targetId && core ? core.byId.get(targetId).name : t("misc.dash"),
          start: roman(activeStartRank()),
          objective: t(activeObjective() === "sl" ? "tree.objective.sl" : "tree.objective.rp"),
        }),
        "info"
      );
    }
  }

  function resetActiveTree() {
    const core = activeCore();
    const key = activeKey();
    if (!core) return;
    pushUndo();
    for (const id of [...core.byId.keys()]) delete ui.status[id];
    ui.targets[key] = { ids: [], o: "rp", r: treeRanksFor(key)[0] || 1 };
    ui.crew = false;
    ui.search = "";
    const search = $("#search");
    if (search) search.value = "";
    const crew = $("#crew");
    if (crew) crew.checked = false;
    clearHash();
    saveState();
    buildTargetSelect();
    renderAll();
    closeSettings();
    toast(callMessage("toast.reset"), "info");
  }

  async function copyShareLink() {
    const enc = encodePayload();
    const base = location.pathname + location.search;
    const url = `${location.href.split("#")[0]}#s=${enc}`;
    let changedUrl = false;
    try {
      history.replaceState(null, "", `${base}#s=${enc}`);
      changedUrl = true;
    } catch (err) {
      /* The clipboard copy below still works without changing the URL. */
    }
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(url);
        ok = true;
      }
    } catch (err) {
      ok = false;
    }
    if (!ok) {
      const ta = document.createElement("textarea");
      ta.value = url;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-1000px";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        ok = document.execCommand("copy");
      } catch (err) {
        ok = false;
      }
      ta.remove();
    }
    /* Copying must not turn the current tab into a share view: restore the
       base URL so a reload stays on the active local profile. */
    if (changedUrl) {
      try {
        history.replaceState(null, "", base);
      } catch (err) {
        /* ignore */
      }
    }
    closeSettings();
    toast(callMessage(ok ? "toast.shareCopied" : "toast.shareManual"), ok ? "info" : "warn");
  }

  function profileMeta(id) {
    return (
      ui.profiles.find((profile) => profile.id === id) || {
        id,
        name: id === DEFAULT_PROFILE_ID ? "default" : id,
        isDefault: id === DEFAULT_PROFILE_ID,
        scratch: false,
      }
    );
  }

  function setProfileMessage(message, tone) {
    const el = $("#profileMessage");
    if (!el) return;
    el.textContent = message || "";
    el.className = `profile-message${tone ? ` ${tone}` : ""}`;
  }

  function buildProfileChrome() {
    const sel = $("#profileSelect");
    if (sel) {
      sel.innerHTML = ui.profiles
        .map((profile) => `<option value="${esc(profile.id)}">${esc(profile.name)}</option>`)
        .join("");
      if (ui.profiles.some((profile) => profile.id === ui.profileId)) {
        sel.value = ui.profileId;
      }
    }
    const manage = $("#profileManage");
    if (manage) {
      manage.title = t("tree.profile.manageTitleActive", { name: ui.profileName });
    }
    renderProfileList();
  }

  function renderProfileList() {
    const list = $("#profileList");
    if (!list) return;
    if (!ui.profiles.length) {
      list.innerHTML = `<p class="profile-message">${t("profile.none")}</p>`;
      return;
    }
    list.innerHTML = ui.profiles
      .map((profile) => {
        const active = profile.id === ui.profileId;
        const isDefault = profile.id === DEFAULT_PROFILE_ID;
        return `<div class="profile-row${active ? " is-active" : ""}">
          <button class="profile-switch" type="button" data-profile-switch="${esc(profile.id)}" title="${esc(
            t("profile.switchTitle", { name: profile.name })
          )}">
            ${esc(profile.name)}${isDefault ? `<small>${t("profile.notDeletable")}</small>` : ""}
          </button>
          ${active ? `<span class="profile-active-tag">${t("profile.active")}</span>` : ""}
          <button class="profile-delete" type="button" data-profile-delete="${esc(
            profile.id
          )}" ${isDefault ? "disabled" : ""} title="${
            isDefault ? t("profile.defaultStays") : t("profile.deleteTitle")
          }">${t("profile.delete")}</button>
        </div>`;
      })
      .join("");
  }

  function profileConflictTarget(name) {
    const wanted = String(name || "").trim().toLowerCase();
    if (!wanted) return null;
    const store = ProgressStore.readStore();
    for (const [id, entry] of Object.entries(store.profiles)) {
      if (!entry || ProgressStore.isScratchEntry(id, entry)) continue;
      const existingName = String(entry.name || (id === DEFAULT_PROFILE_ID ? "default" : id)).trim();
      if (existingName.toLowerCase() !== wanted) continue;
      return { id, name: existingName, isDefault: id === DEFAULT_PROFILE_ID, scratch: false };
    }
    return null;
  }

  /* Vehicle names for the diff are resolved lazily from WT_TREES the first
     time a conflict comparison is shown; only the bounded list is rendered. */
  function vehicleNameFor(id) {
    if (!vehicleNameMap) {
      vehicleNameMap = new Map();
      for (const data of treeData.values()) {
        for (const segment of data.segments || []) {
          for (const node of [...(segment.main || []), ...(segment.optional || [])]) {
            if (node && typeof node.id === "string" && typeof node.name === "string") {
              vehicleNameMap.set(node.id, node.name);
            }
          }
        }
        for (const extra of data.extras || []) {
          if (extra && typeof extra.id === "string" && typeof extra.name === "string") {
            vehicleNameMap.set(extra.id, extra.name);
          }
        }
      }
    }
    return vehicleNameMap.get(id) || id;
  }

  function diffProfileState(raw) {
    const state = { status: {}, targets: {}, crew: !!(raw && raw.c) };
    if (raw && raw.s && typeof raw.s === "object" && !Array.isArray(raw.s)) {
      for (const [id, value] of Object.entries(raw.s)) {
        if (!allNodeIds.has(id)) continue;
        const level = Math.max(0, Math.min(2, Number(value) | 0));
        if (level > 0) state.status[id] = level;
      }
    }
    const extracted = window.WTTreeCore.payloadTargets(raw || {});
    for (const [key, value] of Object.entries(extracted)) {
      if (!splitKey(key) || !dataFor(key)) continue;
      const ids = normalizeTargetIds(value.ids, key);
      state.targets[key] = {
        ids,
        o: value.objective === "sl" ? "sl" : "rp",
        r: normalizeStartRank(value.startRank, key, ids),
      };
    }
    return state;
  }

  function targetTotal(targets) {
    let total = 0;
    for (const target of Object.values(targets)) total += target.ids.length;
    return total;
  }

  function countsForState(state) {
    let owned = 0;
    let researched = 0;
    for (const level of Object.values(state.status)) {
      if (level === 2) owned += 1;
      else if (level === 1) researched += 1;
    }
    return { owned, researched, targets: targetTotal(state.targets) };
  }

  function treeDiffLabel(key) {
    const parts = splitKey(key);
    if (!parts) return key;
    return `${nationLabel(parts.nation)} · ${typeLabel(parts.type)}`;
  }

  function objectiveDiffLabel(value) {
    return value === "sl" ? t("tree.objective.sl") : t("tree.objective.rp");
  }

  function onOffLabel(value) {
    return value ? t("imp.diffOn") : t("imp.diffOff");
  }

  function normalizeEstimateValue(value) {
    if (value == null) return "";
    const text = String(value).trim();
    if (!text) return "";
    const number = Number(text);
    return Number.isFinite(number) && number >= 0 ? String(number) : text;
  }

  function estimateDiffDisplay(value) {
    const normalized = normalizeEstimateValue(value);
    if (!normalized) return t("imp.diffNotSet");
    const number = Number(normalized);
    return Number.isFinite(number) ? fmt(number) : normalized;
  }

  function computeImportDiff(existing, imported) {
    const before = diffProfileState(ProgressStore.readLocal(existing.id));
    const after = diffProfileState(imported.payload);
    const statusIds = new Set([...Object.keys(before.status), ...Object.keys(after.status)]);
    const addedOwned = [];
    const removedOwned = [];
    const addedResearched = [];
    const removedResearched = [];
    for (const id of statusIds) {
      const oldLevel = before.status[id] || 0;
      const newLevel = after.status[id] || 0;
      if (newLevel === 2 && oldLevel !== 2) addedOwned.push(id);
      if (oldLevel === 2 && newLevel !== 2) removedOwned.push(id);
      if (newLevel === 1 && oldLevel !== 1) addedResearched.push(id);
      if (oldLevel === 1 && newLevel !== 1) removedResearched.push(id);
    }
    addedOwned.sort();
    removedOwned.sort();
    addedResearched.sort();
    removedResearched.sort();
    const treeKeys = [...new Set([...Object.keys(before.targets), ...Object.keys(after.targets)])].sort();
    const addedTargets = [];
    const removedTargets = [];
    const targetSettings = [];
    for (const key of treeKeys) {
      const oldTree = before.targets[key] || { ids: [], o: "rp", r: 1 };
      const newTree = after.targets[key] || { ids: [], o: "rp", r: 1 };
      const label = treeDiffLabel(key);
      for (const id of newTree.ids) {
        if (!oldTree.ids.includes(id)) addedTargets.push({ id, tree: label });
      }
      for (const id of oldTree.ids) {
        if (!newTree.ids.includes(id)) removedTargets.push({ id, tree: label });
      }
      if (!oldTree.ids.length && !newTree.ids.length) continue;
      const changes = [];
      if (oldTree.o !== newTree.o) {
        changes.push(`${t("imp.diffObjective")}: ${objectiveDiffLabel(oldTree.o)} → ${objectiveDiffLabel(newTree.o)}`);
      }
      if (oldTree.r !== newTree.r) {
        changes.push(`${t("imp.diffStartRank")}: ${roman(oldTree.r)} → ${roman(newTree.r)}`);
      }
      if (changes.length) targetSettings.push({ label, text: changes.join(" · ") });
    }
    const estimateChanges = [];
    if (normalizeEstimateValue(ui.avgRp) !== normalizeEstimateValue(imported.avgRp)) {
      estimateChanges.push({
        label: t("imp.diffRp"),
        from: estimateDiffDisplay(ui.avgRp),
        to: estimateDiffDisplay(imported.avgRp),
      });
    }
    if (normalizeEstimateValue(ui.avgSl) !== normalizeEstimateValue(imported.avgSl)) {
      estimateChanges.push({
        label: t("imp.diffSl"),
        from: estimateDiffDisplay(ui.avgSl),
        to: estimateDiffDisplay(imported.avgSl),
      });
    }
    const counts = { before: countsForState(before), after: countsForState(after) };
    const crewChanged = before.crew !== !!imported.crew;
    const identical =
      counts.before.owned === counts.after.owned &&
      counts.before.researched === counts.after.researched &&
      counts.before.targets === counts.after.targets &&
      !addedOwned.length &&
      !removedOwned.length &&
      !addedResearched.length &&
      !removedResearched.length &&
      !addedTargets.length &&
      !removedTargets.length &&
      !targetSettings.length &&
      !crewChanged &&
      !estimateChanges.length;
    return {
      counts,
      addedOwned,
      removedOwned,
      addedResearched,
      removedResearched,
      addedTargets,
      removedTargets,
      targetSettings,
      crewBefore: before.crew,
      crewAfter: !!imported.crew,
      crewChanged,
      estimateChanges,
      identical,
    };
  }

  function importCountDeltaHtml(before, after) {
    const delta = after - before;
    const tone = delta > 0 ? "is-add" : delta < 0 ? "is-remove" : "is-same";
    const sign = delta > 0 ? `+${fmt(delta)}` : delta < 0 ? `-${fmt(Math.abs(delta))}` : "0";
    return `${fmt(before)} → ${fmt(after)} <b class="import-diff-delta ${tone}">(${sign})</b>`;
  }

  function buildImportDiffHtml(diff) {
    const parts = [];
    parts.push(`<h4 class="import-diff-heading">${esc(t("imp.diffHeading"))}</h4>`);
    parts.push(`<p class="import-diff-flow">${esc(t("imp.diffFlow"))}</p>`);
    parts.push(
      `<ul class="import-diff-counts">` +
        `<li><span class="import-diff-label">${esc(t("imp.diffPurchased"))}</span><span class="import-diff-values">${importCountDeltaHtml(diff.counts.before.owned, diff.counts.after.owned)}</span></li>` +
        `<li><span class="import-diff-label">${esc(t("imp.diffResearched"))}</span><span class="import-diff-values">${importCountDeltaHtml(diff.counts.before.researched, diff.counts.after.researched)}</span></li>` +
        `<li><span class="import-diff-label">${esc(t("imp.diffTargets"))}</span><span class="import-diff-values">${importCountDeltaHtml(diff.counts.before.targets, diff.counts.after.targets)}</span></li>` +
      `</ul>`
    );
    if (diff.identical) {
      parts.push(`<p class="import-diff-none">${esc(t("imp.diffNone"))}</p>`);
      return parts.join("");
    }
    const metaRows = [];
    if (diff.crewChanged) {
      metaRows.push(
        `<li><b>${esc(t("imp.diffCrew"))}:</b> <span>${esc(onOffLabel(diff.crewBefore))} → ${esc(onOffLabel(diff.crewAfter))}</span></li>`
      );
    }
    for (const item of diff.estimateChanges) {
      metaRows.push(
        `<li><b>${esc(t("imp.diffEstimate"))} · ${esc(item.label)}:</b> <span>${esc(item.from)} → ${esc(item.to)}</span></li>`
      );
    }
    if (metaRows.length) parts.push(`<ul class="import-diff-meta">${metaRows.join("")}</ul>`);

    const DIFF_ITEM_LIMIT = 60;
    let remaining = DIFF_ITEM_LIMIT;
    let omitted = 0;
    const take = (list) => {
      const shown = list.slice(0, Math.max(0, remaining));
      remaining -= shown.length;
      omitted += list.length - shown.length;
      return shown;
    };
    const groups = [
      {
        tone: "add",
        title: t("imp.diffAddedOwned"),
        total: diff.addedOwned.length,
        items: take(diff.addedOwned).map((id) => vehicleNameFor(id)),
      },
      {
        tone: "remove",
        title: t("imp.diffRemovedOwned"),
        total: diff.removedOwned.length,
        items: take(diff.removedOwned).map((id) => vehicleNameFor(id)),
      },
      {
        tone: "add",
        title: t("imp.diffAddedResearched"),
        total: diff.addedResearched.length,
        items: take(diff.addedResearched).map((id) => vehicleNameFor(id)),
      },
      {
        tone: "remove",
        title: t("imp.diffRemovedResearched"),
        total: diff.removedResearched.length,
        items: take(diff.removedResearched).map((id) => vehicleNameFor(id)),
      },
      {
        tone: "add",
        title: t("imp.diffAddedTargets"),
        total: diff.addedTargets.length,
        items: take(diff.addedTargets).map((entry) => `${vehicleNameFor(entry.id)} · ${entry.tree}`),
      },
      {
        tone: "remove",
        title: t("imp.diffRemovedTargets"),
        total: diff.removedTargets.length,
        items: take(diff.removedTargets).map((entry) => `${vehicleNameFor(entry.id)} · ${entry.tree}`),
      },
    ];
    for (const group of groups) {
      if (!group.total) continue;
      const sign = group.tone === "add" ? "+" : "-";
      const rows = group.items
        .map(
          (name) =>
            `<li><span class="import-diff-sign is-${group.tone}">${sign}</span><span>${esc(name)}</span></li>`
        )
        .join("");
      parts.push(
        `<div class="import-diff-group"><h5 class="import-diff-group-title is-${group.tone}">${sign} ${esc(group.title)} (${fmt(group.total)})</h5><ul class="import-diff-list">${rows}</ul></div>`
      );
    }
    if (diff.targetSettings.length) {
      const rows = diff.targetSettings
        .map((entry) => `<li><b>${esc(entry.label)}</b><span>${esc(entry.text)}</span></li>`)
        .join("");
      parts.push(
        `<div class="import-diff-group"><h5 class="import-diff-group-title">${esc(t("imp.diffTargetSettings"))}</h5><ul class="import-diff-list">${rows}</ul></div>`
      );
    }
    if (omitted > 0) {
      parts.push(`<p class="import-diff-more">${esc(t("imp.diffMore", { n: fmt(omitted) }))}</p>`);
    }
    return parts.join("");
  }

  function clearPendingImportConflict(resetInput) {
    pendingImportConflict = null;
    const panel = $("#importConflict");
    if (panel) panel.hidden = true;
    const title = $("#importConflictTitle");
    if (title) title.textContent = "";
    const intro = $("#importConflictIntro");
    if (intro) intro.textContent = "";
    const diffBox = $("#importConflictDiff");
    if (diffBox) diffBox.innerHTML = "";
    if (resetInput) {
      const input = $("#profileImport");
      if (input) input.value = "";
    }
  }

  function cancelPendingImportConflict() {
    if (!pendingImportConflict) return;
    clearPendingImportConflict(true);
    setProfileMessage("");
    const input = $("#profileImport");
    if (input && typeof input.focus === "function") input.focus({ preventScroll: true });
  }

  function renderImportConflictPanel() {
    const state = pendingImportConflict;
    if (!state) return;
    const existing = state.existing;
    const imported = state.imported;
    const title = $("#importConflictTitle");
    if (title) title.textContent = t("imp.conflictTitle", { name: imported.name, existing: existing.name });
    const intro = $("#importConflictIntro");
    if (intro) intro.textContent = t("imp.conflictIntro");
    const overrideBtn = $("#importConflictOverride");
    if (overrideBtn) overrideBtn.textContent = t("imp.conflictOverride", { name: existing.name });
    const newBtn = $("#importConflictNew");
    if (newBtn) newBtn.textContent = t("imp.conflictNew");
    const cancelBtn = $("#importConflictCancel");
    if (cancelBtn) cancelBtn.textContent = t("imp.conflictCancel");
    const diffBox = $("#importConflictDiff");
    if (diffBox) diffBox.innerHTML = buildImportDiffHtml(computeImportDiff(existing, imported));
    const panel = $("#importConflict");
    if (panel) panel.hidden = false;
  }

  function showProfileModal() {
    const modal = $("#profileModal");
    if (!modal) return;
    if (typeof modal.showModal === "function") {
      if (!modal.open) modal.showModal();
    } else {
      modal.setAttribute("open", "");
    }
  }

  function ensureProfileModalOpen() {
    const modal = $("#profileModal");
    if (!modal || modal.open) return;
    const input = $("#profileNameInput");
    if (input) input.placeholder = t("profile.namePlaceholderNamed", { name: ui.profileName });
    renderProfileList();
    showProfileModal();
  }

  function showImportConflict(existing, imported) {
    pendingImportConflict = { existing, imported };
    renderImportConflictPanel();
    ensureProfileModalOpen();
    const title = $("#importConflictTitle");
    if (title && typeof title.focus === "function") title.focus();
  }

  function openProfileModal() {
    const modal = $("#profileModal");
    if (!modal) return;
    clearPendingImportConflict(true);
    setProfileMessage("");
    const input = $("#profileNameInput");
    if (input) {
      input.value = "";
      input.placeholder = t("profile.namePlaceholderNamed", { name: ui.profileName });
    }
    renderProfileList();
    showProfileModal();
  }

  function closeProfileModal() {
    clearPendingImportConflict(true);
    const modal = $("#profileModal");
    if (!modal) return;
    if (typeof modal.close === "function") {
      if (modal.open) modal.close();
    } else {
      modal.removeAttribute("open");
    }
  }

  async function refreshProfiles() {
    const profiles = await ProgressStore.loadProfiles();
    ui.profiles = profiles;
    if (!ui.profiles.some((profile) => profile.id === ui.profileId)) {
      ui.profileId = DEFAULT_PROFILE_ID;
      ProgressStore.setActiveProfile(DEFAULT_PROFILE_ID);
    }
    const meta = profileMeta(ui.profileId);
    ui.profileName = meta.name;
    buildProfileChrome();
  }

  function applyProfileLoaded(loaded, announce, persist) {
    let applied = false;
    resetLocalViewState();
    if (loaded && loaded.payload) {
      applied = applyPayload(loaded.payload);
      if (applied && announce) {
        pushLog(callMessage("msg.stateLoaded"), "info");
      }
    }
    if (!applied) {
      clearUndo();
      ui.status = {};
      ui.targets = {};
      ui.crew = false;
      if (!dataFor(activeKey())) {
        const parts = splitKey(DEFAULT_TREE) || { nation: "sweden", type: "aviation" };
        ui.nation = parts.nation;
        ui.type = parts.type;
      }
      ensureTarget(activeKey());
    }
    buildTreeSelectors();
    buildFilterButtons();
    buildTargetSelect();
    buildStartSelect();
    const crew = $("#crew");
    if (crew) crew.checked = ui.crew;
    if (persist !== false) ProgressStore.writeLocal(ui.profileId, payload());
    renderAll();
    updateUndoButton();
    return applied;
  }

  async function switchProfile(id, force) {
    if (!id || id === ui.profileId || (ui.profileBusy && !force)) return;
    const wasBusy = ui.profileBusy;
    ui.profileBusy = true;
    try {
      await ProgressStore.flushNow();
      shareViewUnsaved = false;
      clearHash();
      ui.profileId = id;
      ProgressStore.setActiveProfile(id);
      const meta = profileMeta(id);
      ui.profileName = meta.name;
      const loaded = await ProgressStore.load();
      applyProfileLoaded(loaded, true);
      buildProfileChrome();
      renderProfileList();
      toast(callMessage("msg.profileSwitched", { name: ui.profileName }), "info");
    } finally {
      ui.profileBusy = wasBusy;
    }
  }

  async function createProfile(name) {
    return ProgressStore.createLocalProfile(name);
  }

  async function renameProfile(id, name) {
    return ProgressStore.renameLocalProfile(id, name);
  }

  async function deleteProfile(id) {
    ProgressStore.deleteLocalProfile(id);
    return { profiles: ProgressStore.listLocalProfiles() };
  }

  function profileNameFromInput() {
    const input = $("#profileNameInput");
    return validateProfileName(input ? input.value : "");
  }

  async function handleCreateProfile() {
    if (ui.profileBusy) return;
    let name;
    try {
      name = profileNameFromInput();
    } catch (err) {
      setProfileMessage(errorText(err, "err.createFailed"), "error");
      return;
    }
    ui.profileBusy = true;
    try {
      const profile = await createProfile(name);
      if (!profile) throw i18nError("msg.profileNotSaved");
      const input = $("#profileNameInput");
      if (input) input.value = "";
      await refreshProfiles();
      setProfileMessage(t("msg.profileCreated", { name: profile.name }), "ok");
      await switchProfile(profile.id, true);
      setProfileMessage(t("msg.profileCreatedActive", { name: profile.name }), "ok");
    } catch (err) {
      setProfileMessage(errorText(err, "err.createFailed"), "error");
    } finally {
      ui.profileBusy = false;
    }
  }

  async function handleRenameProfile() {
    if (ui.profileBusy) return;
    let name;
    try {
      name = profileNameFromInput();
    } catch (err) {
      setProfileMessage(errorText(err, "err.renameFailed"), "error");
      return;
    }
    ui.profileBusy = true;
    try {
      const profile = await renameProfile(ui.profileId, name);
      if (!profile) throw i18nError("msg.profileNotSaved");
      ui.profileName = profile.name;
      await refreshProfiles();
      const input = $("#profileNameInput");
      if (input) input.value = profile.name;
      setProfileMessage(t("msg.profileRenamed", { name: profile.name }), "ok");
      toast(callMessage("msg.profileRenamedToast", { name: profile.name }), "info");
    } catch (err) {
      setProfileMessage(errorText(err, "err.renameFailed"), "error");
    } finally {
      ui.profileBusy = false;
    }
  }

  async function handleDeleteProfile(id) {
    if (ui.profileBusy || id === DEFAULT_PROFILE_ID) return;
    const meta = profileMeta(id);
    if (!window.confirm(t("profile.confirmDelete", { name: meta.name }))) return;
    ui.profileBusy = true;
    try {
      const wasActive = id === ui.profileId;
      if (wasActive) {
        // Leave the profile before deleting it so no pending save can recreate it.
        await switchProfile(DEFAULT_PROFILE_ID, true);
      }
      await deleteProfile(id);
      await refreshProfiles();
      setProfileMessage(t("msg.profileDeleted", { name: meta.name }), "ok");
      toast(callMessage("msg.profileDeletedToast", { name: meta.name }), "warn");
    } catch (err) {
      setProfileMessage(errorText(err, "err.deleteFailed"), "error");
    } finally {
      ui.profileBusy = false;
    }
  }

  function downloadJSON(filename, data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function exportProgressFromPayload(p) {
    const owned = [];
    const researched = [];
    if (p && p.s && typeof p.s === "object") {
      for (const [id, level] of Object.entries(p.s)) {
        if (!allNodeIds.has(id)) continue;
        if (level === 2) owned.push(id);
        else if (level === 1) researched.push(id);
      }
    }
    owned.sort();
    researched.sort();
    const targets = {};
    const extracted = window.WTTreeCore.payloadTargets(p);
    for (const [key, value] of Object.entries(extracted)) {
      if (!splitKey(key) || !dataFor(key)) continue;
      targets[key] = {
        targetIds: normalizeTargetIds(value.ids, key),
        objective: value.objective === "sl" ? "sl" : "rp",
        startRank: normalizeStartRank(value.startRank, key, normalizeTargetIds(value.ids, key)),
      };
    }
    return { owned, researched, targets };
  }

  function buildProfileExport(name, p, options) {
    const progress = exportProgressFromPayload(p);
    const opts = options || {};
    return {
      format: "wt-tree-profile",
      version: 1,
      exportedAt: new Date().toISOString(),
      name: name || ui.profileName,
      owned: progress.owned,
      researched: progress.researched,
      targets: progress.targets,
      objective: opts.objective === "sl" ? "sl" : "rp",
      crew: !!opts.crew,
      avgRp: opts.avgRp == null || opts.avgRp === "" ? null : Number(opts.avgRp),
      avgSl: opts.avgSl == null || opts.avgSl === "" ? null : Number(opts.avgSl),
    };
  }

  async function progressForExport(id) {
    return ProgressStore.readLocal(id);
  }

  function exportActiveProfile() {
    const data = buildProfileExport(ui.profileName, payload(), {
      objective: activeObjective(),
      crew: ui.crew,
      avgRp: ui.avgRp,
      avgSl: ui.avgSl,
    });
    const slug = profileSlug(ui.profileName);
    downloadJSON(`wt-profile-${slug}-${new Date().toISOString().slice(0, 10)}.json`, data);
    setProfileMessage(t("msg.exported", { name: ui.profileName }), "ok");
  }

  async function exportAllProfiles() {
    if (ui.profileBusy) return;
    ui.profileBusy = true;
    try {
      const profiles = await ProgressStore.loadProfiles();
      ui.profiles = profiles;
      const items = [];
      for (const profile of profiles.filter((entry) => !entry.scratch)) {
        const p =
          profile.id === ui.profileId ? payload() : await progressForExport(profile.id);
        if (!p) {
          items.push({
            id: profile.id,
            name: profile.name,
            owned: [],
            researched: [],
            targets: {},
            objective: "rp",
            crew: false,
            avgRp: null,
            avgSl: null,
          });
          continue;
        }
        const item = buildProfileExport(profile.name, p, {
          objective: profile.id === ui.profileId ? activeObjective() : p.trees?.[DEFAULT_TREE]?.o,
          crew: profile.id === ui.profileId ? ui.crew : !!p.c,
          avgRp: profile.id === ui.profileId ? ui.avgRp : null,
          avgSl: profile.id === ui.profileId ? ui.avgSl : null,
        });
        items.push({ id: profile.id, ...item });
      }
      downloadJSON(`wt-profiles-${new Date().toISOString().slice(0, 10)}.json`, {
        format: "wt-tree-profiles",
        version: 1,
        exportedAt: new Date().toISOString(),
        profiles: items,
      });
      setProfileMessage(t("msg.exportedAll", { count: fmt(items.length) }), "ok");
    } catch (err) {
      setProfileMessage(errorText(err, "err.exportFailed"), "error");
    } finally {
      ui.profileBusy = false;
    }
  }

  function uniqueProfileName(base, taken) {
    const fallback = String(base || t("imp.importName")).trim().slice(0, 64) || t("imp.importName");
    const names = new Set(taken.map((name) => name.toLowerCase()));
    let candidate = fallback;
    let suffix = 2;
    while (names.has(candidate.toLowerCase())) {
      const marker = suffix === 2 ? t("imp.suffixImport") : t("imp.suffixImportN", { n: suffix });
      const room = Math.max(0, 64 - marker.length);
      candidate = `${fallback.slice(0, room).trimEnd()}${marker}`;
      suffix += 1;
    }
    return candidate;
  }

  function validateImportedProgress(raw, fallbackName) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw i18nError("imp.objectExpected");
    }
    const source = raw.profile && typeof raw.profile === "object" ? raw.profile : raw;
    const name = validateProfileName(
      (typeof raw.name === "string" && raw.name.trim()) ||
        (typeof source.name === "string" && source.name.trim()) ||
        fallbackName ||
        t("imp.importName")
    );

    /* Bound the collected ids by both the legacy 10000 cap and the known
       engine universe, and de-duplicate with a Set: giant duplicate arrays
       inside the 16 MiB import budget stay linear instead of quadratic. */
    const importIdLimit = Math.min(10000, allNodeIds.size);
    const cleanIds = (value) => {
      const out = [];
      if (!Array.isArray(value)) return out;
      const seen = new Set();
      for (const id of value) {
        if (out.length >= importIdLimit) break;
        if (typeof id !== "string" || !allNodeIds.has(id) || seen.has(id)) continue;
        seen.add(id);
        out.push(id);
      }
      return out;
    };
    if (source.owned != null && !Array.isArray(source.owned)) {
      throw i18nError("imp.ownedArray");
    }
    if (source.researched != null && !Array.isArray(source.researched)) {
      throw i18nError("imp.researchedArray");
    }
    if (
      (Array.isArray(source.owned) && source.owned.some((id) => typeof id !== "string")) ||
      (Array.isArray(source.researched) && source.researched.some((id) => typeof id !== "string"))
    ) {
      throw i18nError("imp.idStrings");
    }
    if (source.targets != null) {
      if (typeof source.targets !== "object" || Array.isArray(source.targets)) {
        throw i18nError("imp.targetsObject");
      }
      for (const [key, value] of Object.entries(source.targets)) {
        if (!value || (typeof value !== "object" && !Array.isArray(value))) {
          throw i18nError("imp.targetNotObject", { key });
        }
        if (Array.isArray(value)) {
          if (value.some((id) => typeof id !== "string")) {
            throw i18nError("imp.targetsNonString", { key });
          }
          continue;
        }
        for (const field of ["targetIds", "ids"]) {
          if (field in value && value[field] != null && !Array.isArray(value[field])) {
            throw i18nError("imp.fieldArray", { key, field });
          }
          if (Array.isArray(value[field]) && value[field].some((id) => typeof id !== "string")) {
            throw i18nError("imp.fieldNonString", { key, field });
          }
        }
        if (value.targetId != null && typeof value.targetId !== "string") {
          throw i18nError("imp.targetIdString", { key });
        }
      }
    }
    if (source.targetIds != null && !Array.isArray(source.targetIds)) {
      throw i18nError("imp.targetIdsArray");
    }
    const owned = cleanIds(source.owned);
    const ownedSet = new Set(owned);
    const researched = cleanIds(source.researched).filter((id) => !ownedSet.has(id));

    const targets = {};
    const extracted = window.WTTreeCore.payloadTargets(source);
    for (const [key, value] of Object.entries(extracted)) {
      if (!splitKey(key) || !dataFor(key)) continue;
      const ids = normalizeTargetIds(value.ids, key);
      targets[key] = {
        ids,
        o: value.objective === "sl" ? "sl" : "rp",
        r: normalizeStartRank(value.startRank, key, ids),
      };
    }
    const importedTargetTotal = Object.values(targets).reduce(
      (sum, target) => sum + target.ids.length,
      0
    );
    if (importedTargetTotal > MAX_TOTAL_TARGETS) {
      throw i18nError("imp.tooManyTargets", { n: MAX_TOTAL_TARGETS });
    }

    const status = {};
    for (const id of owned) status[id] = 2;
    for (const id of researched) if (!status[id]) status[id] = 1;
    const trees = {};
    for (const [key, value] of Object.entries(targets)) {
      trees[key] = { ids: value.ids, t: value.ids[0] || "", o: value.o, r: value.r };
    }
    let tree = DEFAULT_TREE;
    if (!trees[DEFAULT_TREE]) {
      const first = Object.keys(trees)[0];
      if (first) tree = first;
    }
    const active = trees[tree] || { ids: [], t: "", o: "rp", r: 1 };
    const crewValue = source.crew != null ? source.crew : raw.crew;
    const avgRp = source.avgRp != null ? source.avgRp : raw.avgRp;
    const avgSl = source.avgSl != null ? source.avgSl : raw.avgSl;
    const normalizeAverage = (value) => {
      if (value === null || value === undefined || value === "") return "";
      const number = Number(value);
      return Number.isFinite(number) && number >= 0 ? String(number) : "";
    };
    return {
      name,
      payload: {
        v: 3,
        tree,
        t: active.t,
        o: active.o,
        trees,
        c: crewValue ? 1 : 0,
        s: status,
      },
      crew: !!crewValue,
      avgRp: normalizeAverage(avgRp),
      avgSl: normalizeAverage(avgSl),
      counts: { owned: owned.length, researched: researched.length, targets: Object.keys(targets).length },
    };
  }

  async function finalizeImportedProfiles(outcome, prepared, restore) {
    if (!outcome || !outcome.ok) throw i18nError("imp.storageFailed");
    const result = outcome.result;
    const created = result.created || [];
    const last =
      created.find((profile) => profile.id === result.active) ||
      created[created.length - 1] ||
      null;
    const summaries = prepared.map((entry) =>
      t("imp.summaryOne", {
        name: entry.name,
        owned: fmt(entry.imported.counts.owned),
        researched: fmt(entry.imported.counts.researched),
        targets: fmt(entry.imported.counts.targets),
      })
    );
    try {
      localStorage.removeItem(PROFILE_KEY);
    } catch (err) {
      /* ignore unavailable storage */
    }
    ui.profileId = result.active;
    await refreshProfiles();
    const loaded = await ProgressStore.load();
    applyProfileLoaded(loaded, true, false);
    if (last) {
      const lastPrepared = prepared.find((entry) => entry.name === last.name);
      if (lastPrepared) {
        ui.avgRp = lastPrepared.imported.avgRp;
        ui.avgSl = lastPrepared.imported.avgSl;
        ui.crew = lastPrepared.imported.crew;
        const crew = $("#crew");
        if (crew) crew.checked = ui.crew;
        applyEstimateInputs();
        saveEstimate();
        renderAll();
      }
    }
    clearUndo();
    setProfileMessage(t("imp.done", { summary: summaries.join(" · ") }), "ok");
    if (restore) {
      toast(callMessage("imp.restoreToast", { count: fmt(prepared.length) }), "info");
    } else {
      toast(callMessage("imp.toast", { name: last ? last.name : t("misc.dash") }), "info");
    }
  }

  async function importProfileData(data) {
    clearPendingImportConflict(true);
    const restore = !!(data && data.format === "wt-tree-profiles" && Array.isArray(data.profiles));
    const items =
      data && Array.isArray(data.profiles)
        ? data.profiles
        : [data];
    if (!items.length) throw i18nError("imp.noProfiles");
    if (items.length > 50) throw i18nError("imp.tooManyProfiles");
    /* Validate every item first: a bad second profile must not leave anything
     * behind and a full backup must never partially replace the store. */
    const validated = [];
    for (const item of items) {
      const raw =
        item && item.progress && typeof item.progress === "object"
          ? { ...item, ...item.progress }
          : item;
      const fallbackName =
        (item && typeof item.name === "string" && item.name) ||
        (raw && typeof raw.name === "string" && raw.name) ||
        t("imp.importName");
      const imported = validateImportedProgress(raw, fallbackName);
      validated.push({ item, raw, imported });
    }
    /* A single-profile import whose name matches an existing local profile
       never mutates the store: show the comparison panel and wait for the
       visitor to choose override, create-new or cancel. Scratch profiles are
       excluded and full backup restores keep their own confirmation flow. */
    if (!restore && validated.length === 1) {
      const conflict = profileConflictTarget(validated[0].imported.name);
      if (conflict) {
        showImportConflict(conflict, validated[0].imported);
        return;
      }
    }
    const currentProfiles = ProgressStore.listLocalProfiles();
    const userProfiles = currentProfiles.filter((profile) => !profile.scratch);
    if (!restore && userProfiles.length + items.length > 50) {
      throw i18nError("imp.tooManyTotal");
    }
    let prepared = [];
    let defaultEntry = null;
    if (restore) {
      const explicitDefault = validated.find(
        (entry) => entry.item && entry.item.id === DEFAULT_PROFILE_ID
      );
      defaultEntry =
        explicitDefault ||
        validated.find((entry) => entry.imported.name.toLowerCase() === DEFAULT_PROFILE_ID) ||
        null;
      const rest = validated.filter((entry) => entry !== defaultEntry);
      const usedNames = new Set(["default"]);
      if (defaultEntry) {
        const defaultName = defaultEntry.imported.name;
        usedNames.add(defaultName.toLowerCase());
        prepared.push({
          name: defaultName,
          imported: defaultEntry.imported,
          isDefault: true,
          preferredId: DEFAULT_PROFILE_ID,
        });
      } else {
        const emptyDefault = validateImportedProgress({ name: "default" }, "default");
        prepared.push({
          name: "default",
          imported: emptyDefault,
          isDefault: true,
          preferredId: DEFAULT_PROFILE_ID,
        });
      }
      for (const entry of rest) {
        const name = uniqueProfileName(entry.imported.name, [...usedNames]);
        usedNames.add(name.toLowerCase());
        prepared.push({
          name,
          imported: entry.imported,
          isDefault: false,
          preferredId: entry.item && typeof entry.item.id === "string" ? entry.item.id : null,
        });
      }
      if (prepared.length > 50) throw i18nError("imp.tooManyProfiles");
    } else {
      const takenNames = currentProfiles.map((profile) => profile.name);
      takenNames.push("default");
      for (const entry of validated) {
        const name = uniqueProfileName(entry.imported.name, takenNames);
        takenNames.push(name);
        prepared.push({ name, imported: entry.imported, isDefault: false, preferredId: null });
      }
    }
    if (restore) {
      const prompt = t("imp.confirmRestore", { count: fmt(prepared.length) });
      if (typeof window.confirm === "function" && !window.confirm(prompt)) return;
    }
    const outcome = ProgressStore.importProfiles(prepared, { restore });
    await finalizeImportedProfiles(outcome, prepared, restore);
  }

  async function handleImportOverride() {
    const state = pendingImportConflict;
    if (!state || ui.profileBusy) return;
    ui.profileBusy = true;
    try {
      const outcome = ProgressStore.overrideLocalProfile(state.existing.id, state.imported.payload);
      if (!outcome || !outcome.ok) throw i18nError("imp.storageFailed");
      const result = outcome.result;
      const targetName = (result && result.name) || state.existing.name;
      clearPendingImportConflict(true);
      try {
        localStorage.removeItem(PROFILE_KEY);
      } catch (err) {
        /* ignore unavailable storage */
      }
      ui.profileId = result.id;
      ui.profileName = targetName;
      await refreshProfiles();
      const loaded = await ProgressStore.load();
      applyProfileLoaded(loaded, true, false);
      ui.avgRp = state.imported.avgRp;
      ui.avgSl = state.imported.avgSl;
      ui.crew = state.imported.crew;
      const crew = $("#crew");
      if (crew) crew.checked = ui.crew;
      applyEstimateInputs();
      saveEstimate();
      renderAll();
      clearUndo();
      setProfileMessage(t("imp.overrode", { name: ui.profileName }), "ok");
      toast(callMessage("imp.overrideToast", { name: ui.profileName }), "info");
    } catch (err) {
      setProfileMessage(errorText(err, "imp.failed"), "error");
    } finally {
      ui.profileBusy = false;
      const input = $("#profileImport");
      if (input) input.value = "";
    }
  }

  async function handleImportCreateNew() {
    const state = pendingImportConflict;
    if (!state || ui.profileBusy) return;
    ui.profileBusy = true;
    try {
      const current = ProgressStore.listLocalProfiles();
      const userCount = current.filter((profile) => !profile.scratch).length;
      if (userCount + 1 > 50) throw i18nError("imp.tooManyTotal");
      const takenNames = current.map((profile) => profile.name);
      takenNames.push("default");
      const name = uniqueProfileName(state.imported.name, takenNames);
      const prepared = [{ name, imported: state.imported, isDefault: false, preferredId: null }];
      const outcome = ProgressStore.importProfiles(prepared, { restore: false });
      if (!outcome || !outcome.ok) throw i18nError("imp.storageFailed");
      clearPendingImportConflict(true);
      await finalizeImportedProfiles(outcome, prepared, false);
    } catch (err) {
      setProfileMessage(errorText(err, "imp.failed"), "error");
    } finally {
      ui.profileBusy = false;
      const input = $("#profileImport");
      if (input) input.value = "";
    }
  }

  async function handleImportFile(file) {
    if (!file) return;
    if (ui.profileBusy) return;
    clearPendingImportConflict(true);
    if (file.size > MAX_IMPORT_BYTES) {
      setProfileMessage(t("imp.tooLarge"), "error");
      return;
    }
    ui.profileBusy = true;
    try {
      const text = await file.text();
      let data;
      try {
        data = JSON.parse(text.replace(/^\uFEFF/, ""));
      } catch (err) {
        throw i18nError("imp.badJson");
      }
      await importProfileData(data);
    } catch (err) {
      setProfileMessage(errorText(err, "imp.failed"), "error");
    } finally {
      ui.profileBusy = false;
      const input = $("#profileImport");
      if (input) input.value = "";
    }
  }

  function bindProfileUI() {
    const select = $("#profileSelect");
    if (select) {
      select.addEventListener("change", () => {
        switchProfile(select.value);
      });
    }
    const manage = $("#profileManage");
    if (manage) manage.addEventListener("click", openProfileModal);
    for (const id of ["#profileClose", "#profileClose2"]) {
      const btn = $(id);
      if (btn) btn.addEventListener("click", closeProfileModal);
    }
    const modal = $("#profileModal");
    if (modal) {
      modal.addEventListener("click", (e) => {
        if (e.target === modal) closeProfileModal();
      });
      modal.addEventListener("click", (e) => {
        const switchBtn = e.target.closest("[data-profile-switch]");
        if (switchBtn) {
          switchProfile(switchBtn.dataset.profileSwitch);
          return;
        }
        const deleteBtn = e.target.closest("[data-profile-delete]");
        if (deleteBtn && !deleteBtn.disabled) {
          handleDeleteProfile(deleteBtn.dataset.profileDelete);
        }
      });
      modal.addEventListener("cancel", (e) => {
        if (!pendingImportConflict) return;
        e.preventDefault();
        cancelPendingImportConflict();
      });
      modal.addEventListener("close", () => {
        clearPendingImportConflict(true);
      });
    }
    const overrideBtn = $("#importConflictOverride");
    if (overrideBtn) overrideBtn.addEventListener("click", handleImportOverride);
    const newProfileBtn = $("#importConflictNew");
    if (newProfileBtn) newProfileBtn.addEventListener("click", handleImportCreateNew);
    const cancelImportBtn = $("#importConflictCancel");
    if (cancelImportBtn) cancelImportBtn.addEventListener("click", cancelPendingImportConflict);
    const create = $("#profileCreate");
    if (create) create.addEventListener("click", handleCreateProfile);
    const rename = $("#profileRename");
    if (rename) rename.addEventListener("click", handleRenameProfile);
    const exportBtn = $("#profileExport");
    if (exportBtn) exportBtn.addEventListener("click", exportActiveProfile);
    const exportAll = $("#profileExportAll");
    if (exportAll) exportAll.addEventListener("click", exportAllProfiles);
    const importInput = $("#profileImport");
    if (importInput) {
      importInput.addEventListener("change", () => handleImportFile(importInput.files && importInput.files[0]));
    }
  }

  function bindCardContainer(host) {
    host.addEventListener("click", (e) => {
      const pin = e.target.closest("[data-pin]");
      if (pin) {
        e.preventDefault();
        e.stopPropagation();
        toggleTarget(pin.dataset.pin);
        return;
      }
      const card = e.target.closest(".node");
      if (card) cycleNode(card.dataset.id);
    });

    host.addEventListener("contextmenu", (e) => {
      const wrap = e.target.closest(".node-wrap");
      if (!wrap) return;
      e.preventDefault();
      toggleTarget(wrap.dataset.id);
    });

    host.addEventListener("keydown", (e) => {
      const card = e.target.closest(".node");
      if (!card || e.ctrlKey || e.metaKey || e.altKey) return;
      const group = cardGroupFor(card);
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        cycleNode(card.dataset.id);
      } else if (e.key === "p" || e.key === "P") {
        e.preventDefault();
        toggleTarget(card.dataset.id);
      } else if (
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight" ||
        e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "Home" ||
        e.key === "End"
      ) {
        e.preventDefault();
        moveCardFocus(group, card, e.key);
      } else if (e.key === "Escape") {
        e.preventDefault();
        leaveCardGroup();
      }
    });

    /* A card or its pin takes the roving tab stop, so Tab returns to the
       card the visitor used last. */
    host.addEventListener("focusin", (e) => {
      const card = e.target.closest(".node");
      if (!card) return;
      const group = cardGroupFor(card);
      roving[group].id = card.dataset.id;
      for (const entry of groupCards(group)) entry.tabIndex = entry === card ? 0 : -1;
    });
  }

  function bind() {
    const skip = $(".skip-link");
    if (skip) {
      const setSkipVisible = (visible) => skip.classList.toggle("is-focused", visible);
      skip.addEventListener("focus", () => setSkipVisible(true));
      skip.addEventListener("blur", () => setSkipVisible(false));
      skip.addEventListener("click", (e) => {
        const target = $("#boardTitle");
        if (!target) return;
        e.preventDefault();
        target.focus();
        target.scrollIntoView({ block: "start" });
      });
    }

    const nationTabs = $("#nationTabs");
    if (nationTabs) {
      const activateNationTab = (btn, focus) => {
        if (!btn || btn.disabled) return;
        if (focus) btn.focus({ preventScroll: true });
        if (btn.dataset.nation !== ui.nation) switchTree(btn.dataset.nation, ui.type);
        else keepNationTabVisible(nationTabs, btn);
      };
      nationTabs.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-nation]");
        if (!btn || !nationTabs.contains(btn)) return;
        activateNationTab(btn, true);
      });
      nationTabs.addEventListener("keydown", (e) => {
        const btn = e.target.closest("[data-nation]");
        if (!btn || !nationTabs.contains(btn)) return;
        const buttons = [...nationTabs.querySelectorAll("[data-nation]")];
        const index = buttons.indexOf(btn);
        if (index < 0) return;
        let next = null;
        if (e.key === "ArrowRight") next = buttons[(index + 1) % buttons.length];
        else if (e.key === "ArrowLeft") next = buttons[(index - 1 + buttons.length) % buttons.length];
        else if (e.key === "Home") next = buttons[0];
        else if (e.key === "End") next = buttons[buttons.length - 1];
        if (!next) return;
        e.preventDefault();
        activateNationTab(next, true);
      });
      window.addEventListener("resize", () => {
        const active = nationTabs.querySelector('[aria-pressed="true"]');
        if (active) keepNationTabVisible(nationTabs, active);
      });
    }

    const grid = $("#treeGrid");
    if (grid) bindCardContainer(grid);

    /* Card heights are measured per rank row; recalculate when the grid width
       changes (viewport resize, scrollbar or extras collapse). The observer
       only reacts to width changes, so setting the card heights cannot loop. */
    let rowHeightTimer = 0;
    const scheduleRowHeights = () => {
      clearTimeout(rowHeightTimer);
      rowHeightTimer = setTimeout(equalizeRowCardHeights, 80);
    };
    window.addEventListener("resize", scheduleRowHeights);
    if (grid && typeof ResizeObserver === "function") {
      let lastWidth = Math.round(grid.getBoundingClientRect().width);
      gridResizeObserver = new ResizeObserver((entries) => {
        const width = Math.round(entries[0].contentRect.width);
        if (width === lastWidth) return;
        lastWidth = width;
        scheduleRowHeights();
      });
      gridResizeObserver.observe(grid);
    }

    /* Researchable and premium cards share one grid but stay two roving
       groups: bindCardContainer derives the group from the card's cell
       (.tree-cell vs .tree-extras-cell), so arrows/Home/End/Enter/P/Escape and
       focus restoration keep working per group. */

    const extrasToggle = $("#extrasToggle");
    if (extrasToggle) {
      extrasToggle.addEventListener("click", () => setExtrasCollapsed(!extrasCollapsed));
    }

    const treeType = $("#treeType");
    if (treeType) {
      treeType.addEventListener("change", () => {
        if (treeType.value) switchTree(ui.nation, treeType.value);
      });
    }

    const kindFilter = $("#kindFilter");
    if (kindFilter) {
      kindFilter.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-filter]");
        if (!btn) return;
        setFilter(btn.dataset.filter);
      });
    }

    const targetBar = $("#targetBar");
    if (targetBar) {
      targetBar.addEventListener("click", (e) => {
        const remove = e.target.closest("[data-remove-target]");
        if (!remove) return;
        e.preventDefault();
        toggleTarget(remove.dataset.removeTarget);
      });
    }

    const search = $("#search");
    if (search) {
      search.addEventListener("input", () => {
        ui.search = search.value;
        applySearch();
      });
    }

    const sel = $("#targetSelect");
    if (sel) {
      sel.addEventListener("change", () => {
        const id = sel.value;
        sel.value = "";
        if (!id) return;
        if (activeTargetIds().includes(id)) {
          toast(callMessage("toast.alreadyTarget", { name: activeCore().byId.get(id)?.name || id }), "info");
          return;
        }
        toggleTarget(id);
      });
    }

    document.querySelectorAll("[data-obj]").forEach((btn) => {
      btn.addEventListener("click", () => setObjective(btn.dataset.obj));
    });

    const crew = $("#crew");
    if (crew) {
      crew.addEventListener("change", () => {
        pushUndo();
        ui.crew = crew.checked;
        saveState();
        renderAll();
      });
    }

    const startSelect = $("#startRank");
    if (startSelect) {
      startSelect.addEventListener("change", () => setStartRank(startSelect.value));
    }

    document.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => applyPreset(btn.dataset.preset));
    });

    for (const [sel, key] of [
      ["#avgRp", "avgRp"],
      ["#avgSl", "avgSl"],
    ]) {
      const input = $(sel);
      if (!input) continue;
      input.addEventListener("input", () => {
        ui[key] = input.value;
        saveEstimate();
        renderEstimate(ui.lastResult);
      });
    }

    const reset = $("#reset");
    if (reset) reset.addEventListener("click", resetActiveTree);

    const undoBtn = $("#undoBtn");
    if (undoBtn) undoBtn.addEventListener("click", undoLastChange);
    document.addEventListener("keydown", (e) => {
      const key = String(e.key || "").toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && key === "z") {
        if (isTypingTarget(e.target)) return;
        if (anyModalOpen()) return;
        e.preventDefault();
        undoLastChange();
      }
    });

    const share = $("#share");
    if (share) share.addEventListener("click", copyShareLink);

    const spentOpen = $("#spentOpen");
    if (spentOpen) spentOpen.addEventListener("click", openSpent);
    for (const id of ["#spentClose", "#spentClose2"]) {
      const btn = $(id);
      if (btn) btn.addEventListener("click", closeSpent);
    }
    const spentModal = $("#spentModal");
    if (spentModal) {
      spentModal.addEventListener("click", (e) => {
        if (e.target === spentModal) closeSpent();
      });
    }

    bindGlobalSearch();
    bindProfileUI();
    bindTreeDialogs();
    bindPlanDetails();
  }

  async function boot() {
    buildTreeSelectors();
    buildFilterButtons();
    buildGlobalSearchChrome();
    bind();
    loadEstimate();
    applyEstimateInputs();

    setStoreBadge();

    const profiles = await ProgressStore.loadProfiles();
    ui.profiles = profiles;
    ui.profileId = ProgressStore.initialProfileId();
    if (!ui.profiles.some((profile) => profile.id === ui.profileId)) {
      ui.profileId = DEFAULT_PROFILE_ID;
      ProgressStore.setActiveProfile(DEFAULT_PROFILE_ID);
    }
    /* A scratch share view is never the stored local profile: return to the
       local default when the page is opened normally. */
    if (profileMeta(ui.profileId).scratch) {
      ui.profileId = DEFAULT_PROFILE_ID;
      ProgressStore.setActiveProfile(DEFAULT_PROFILE_ID);
    }
    ui.profileName = profileMeta(ui.profileId).name;
    buildProfileChrome();
    applyEstimateInputs();
    const hashPayload = readHashPayload();
    const loaded = await ProgressStore.load();
    let applied = false;
    let sharedProfile = null;

    if (hashPayload) {
      applied = applyPayload(hashPayload);
      if (applied) {
        /* A share link is a separate view, never an overwrite of the active
         * local profile. Scratch profiles are identified by their reserved id
         * and metadata, not by the display name: a user profile named
         * "Shared link" stays untouched. */
        try {
          const sharedName = t("share.profile");
          sharedProfile =
            ui.profiles.find((profile) => profile.scratch) ||
            ProgressStore.ensureScratchProfile(sharedName);
          if (!sharedProfile) throw i18nError("msg.profileNotSaved");
          ui.profileId = sharedProfile.id;
          ui.profileName = sharedProfile.name;
          ui.profiles = ProgressStore.listLocalProfiles();
          ProgressStore.queueSave(payload());
        } catch (err) {
          /* Unavailable storage: keep the share in memory, but never write it
           * into the active local profile below. */
          sharedProfile = null;
          shareViewUnsaved = true;
        }
        bootNote = callMessage("msg.shareLoaded");
      }
    }
    /* An unusable or corrupt hash payload must never block the local profile:
     * when the share payload was not applied, continue with the local one
     * (the hash stays a non-destructive view in the URL). */
    if (!applied && loaded.payload) {
      applied = applyPayload(loaded.payload);
      if (applied) {
        pushLog(callMessage("msg.stateLoaded"), "info");
      }
    }

    if (!applied) {
      const local = loaded.payload;
      const initialKey =
        local && typeof local.tree === "string" && dataFor(local.tree) ? local.tree : DEFAULT_TREE;
      const parts = splitKey(initialKey) || { nation: "sweden", type: "aviation" };
      ui.nation = parts.nation;
      ui.type = parts.type;
      ensureTarget(activeKey());
    }

    buildTreeSelectors();
    buildFilterButtons();
    buildTargetSelect();
    buildStartSelect();
    buildProfileChrome();
    /* Without a shared profile the hash view stays in memory only; writing it
     * here would silently replace the local progress it was opened next to. */
    if (!hashPayload || sharedProfile) ProgressStore.writeLocal(ui.profileId, payload());
    const crew = $("#crew");
    if (crew) crew.checked = ui.crew;
    renderAll();
    loadUpdateStatus();
    if (!applied) {
      const core = activeCore();
      const targets = activeTargetIds()
        .map((id) => core.byId.get(id))
        .filter(Boolean);
      const summary = targetSummaryText(core, targets);
      pushLog(
        callMessage("toast.start", {
          targets: summary.count
            ? summary.count === 1
              ? t("toast.targetOne", { name: summary.names })
              : t("toast.targetMany", { count: summary.count, names: summary.names })
            : t("toast.noTargets"),
        }),
        "info"
      );
    }
    if (bootNote) toast(bootNote, "info");
    clearUndo();
    updateUndoButton();
    ui.booted = true;
    renderLog();
  }

  /* A second share link in the same tab (hash change) applies the new view
     with the same boot logic; invalid hashes are ignored and never wipe the
     local profile. When the hash disappears (browser Back) or turns invalid
     while a scratch/share view is active, return to the stored active local
     profile so further edits are saved there and survive a reload. */
  async function applyHashChange() {
    const param = hashPayloadParam();
    const next = param ? readHashPayload() : null;
    const applied = !!(param && next && applyPayload(next));
    const action = window.WTTreeCore.hashChangeAction({
      hasParam: !!param,
      hasPayload: !!next,
      applied,
      currentScratch: !!profileMeta(ui.profileId).scratch,
      unsaved: shareViewUnsaved,
    });
    if (action === "apply-share") {
      try {
        const sharedProfile =
          ui.profiles.find((profile) => profile.scratch) ||
          ProgressStore.ensureScratchProfile(t("share.profile"));
        if (!sharedProfile) throw new Error("scratch");
        ui.profileId = sharedProfile.id;
        ui.profileName = sharedProfile.name;
        ui.profiles = ProgressStore.listLocalProfiles();
        shareViewUnsaved = false;
        ProgressStore.queueSave(payload());
      } catch (err) {
        shareViewUnsaved = true;
      }
      buildTreeSelectors();
      buildFilterButtons();
      buildTargetSelect();
      buildStartSelect();
      buildProfileChrome();
      const crew = $("#crew");
      if (crew) crew.checked = ui.crew;
      renderAll();
      updateUndoButton();
      toast(callMessage("msg.shareLoaded"), "info");
      return;
    }
    if (action === "ignore") return;
    const localId = ProgressStore.activeLocalProfileId();
    shareViewUnsaved = false;
    clearUndo();
    if (action === "restore-local-clear-hash") clearHash();
    ui.profileId = localId;
    ProgressStore.setActiveProfile(localId);
    const meta = profileMeta(localId);
    ui.profileName = meta.name;
    const loaded = await ProgressStore.load();
    applyProfileLoaded(loaded, false, false);
    buildProfileChrome();
    renderProfileList();
    toast(callMessage("msg.profileSwitched", { name: ui.profileName }), "info");
  }

  window.addEventListener("hashchange", () => {
    if (!ui.booted) return;
    applyHashChange();
  });

  /* A small runtime handle for debugging and the browser proof; it exposes
     read-only helpers and the text module, never setters for progress. */
  window.WT_TREE_APP = {
    missingKeys: () => I18N.missingKeys(),
    targetIds: () => activeTargetIds(),
    status: () => ({ ...ui.status }),
    searchVehicles: (query) =>
      window.WTTreeCore.searchVehicles(ensureSearchIndex(), query, {
        limit: GLOBAL_SEARCH_LIMIT,
      }),
    searchIndexSize: () => (globalSearch.index ? globalSearch.index.length : 0),
    coreCount: () => cores.size,
    undoDepth: () => undoStack.length,
    payload,
    renderAll,
    ui,
  };

  boot();
})();
