/* tree.js — multi-nation research tree UI (Aviation + Ground/Army). */
(function () {
  "use strict";

  const TREES = window.WT_TREES || (window.WT_GRIND ? { sweden: { aviation: window.WT_GRIND } } : null);
  if (!TREES || !window.WTTreeCore) return;

  const NATIONS = [
    ["usa", "USA"],
    ["germany", "Deutschland"],
    ["ussr", "UdSSR"],
    ["britain", "Großbritannien"],
    ["japan", "Japan"],
    ["china", "China"],
    ["italy", "Italien"],
    ["france", "Frankreich"],
    ["sweden", "Schweden"],
    ["israel", "Israel"],
  ];
  const NATION_LABELS = Object.fromEntries(NATIONS);
  const TYPES = [
    ["aviation", "Aviation"],
    ["army", "Ground (Army)"],
  ];
  const TYPE_LABELS = Object.fromEntries(TYPES);
  const DEFAULT_TREE = "sweden:aviation";
  const STORAGE_KEY = "wt-tree-v1";
  const STORE_KEY = "wt-tree-profiles-v1";
  const PROFILE_KEY = "wt-tree-profile-v1";
  const ESTIMATE_KEY = "wt-tree-estimate-v1";
  const DEFAULT_PROFILE_ID = "default";
  const MAX_TARGETS_PER_TREE = 16;
  const MAX_TOTAL_TARGETS = 128;
  const MAX_IMPORT_BYTES = 1024 * 1024;
  const STATUS = ["offen", "erforscht", "gekauft"];
  const STATUS_CLASS = ["open", "researched", "bought"];
  const STATUS_LONG = ["offen", "erforscht (Kauf offen)", "im Besitz"];
  const PIN_SVG =
    '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M9 3h6l-1 6 4 3v2H6v-2l4-3-1-6Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M12 14v7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

  const $ = (sel) => document.querySelector(sel);
  const fmt = (n) => Math.round(n || 0).toLocaleString("de-DE");
  const brNum = (n) => parseFloat(n.br) || 0;
  const treeKey = (nation, type) => `${nation}:${type}`;
  const splitKey = (key) => {
    if (typeof key !== "string") return null;
    const index = key.indexOf(":");
    if (index <= 0) return null;
    const nation = key.slice(0, index);
    const type = key.slice(index + 1);
    if (!NATION_LABELS[nation] || !TYPE_LABELS[type]) return null;
    return { nation, type };
  };

  const treeData = new Map();
  const nodeIds = new Map();
  const allNodeIds = new Set();
  /* Premium/event/squadron vehicles are kept apart from the researchable
     nodes so chains, rank gates and the solver never see them. */
  const extraNodes = new Map();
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
      for (const segment of data.segments) {
        for (const node of [...(segment.main || []), ...(segment.optional || [])]) {
          if (node && typeof node.id === "string") {
            ids.add(node.id);
            allNodeIds.add(node.id);
          }
        }
      }
      nodeIds.set(key, ids);
      const extras = window.WTTreeCore.normalizeExtras(data);
      const extraSet = new Set();
      for (const node of extras) {
        extraSet.add(node.id);
        allNodeIds.add(node.id);
      }
      extraNodes.set(key, extras);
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
    objective: "rp",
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
  const FILTERS = [
    ["all", "Alle"],
    ["researchable", "Researchable"],
    ["premium", "Premium"],
    ["event", "Event"],
    ["squadron", "Staffel"],
  ];
  const KIND_LABELS = { premium: "Premium", event: "Event", squadron: "Staffel" };

  let toastTimer = null;
  let bootNote = "";
  let updateStatus = null;
  let standbyStatus = false;
  let updateRetryTimer = null;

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
      ui.targets[key] = { ids: fallback ? [fallback] : [], o: "rp" };
    }
    return ui.targets[key];
  }

  function ensureTarget(key) {
    const entry = targetEntry(key);
    if (!entry) return;
    entry.ids = normalizeTargetIds(entry.ids, key);
    if (entry.o !== "sl") entry.o = "rp";
  }

  function activeTargetIds() {
    const key = activeKey();
    ensureTarget(key);
    return ui.targets[key] ? ui.targets[key].ids.slice() : [];
  }

  function activeTargetId() {
    const ids = activeTargetIds();
    return ids.length ? ids[0] : "";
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
    ensureTarget(key);
    return ui.targets[key] ? ui.targets[key].o : "rp";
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
    for (const [nation] of NATIONS) {
      for (const [type] of TYPES) {
        const core = coreFor(nation, type);
        if (!core) continue;
        const subset = {};
        for (const [id, level] of Object.entries(status || {})) {
          if (core.byId.has(id)) subset[id] = level;
        }
        Object.assign(out, core.normalizeStatus(subset));
      }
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

  function targetStatusText(level) {
    return STATUS_LONG[level] || STATUS_LONG[0];
  }

  function payload() {
    const key = activeKey();
    ensureTarget(key);
    const trees = {};
    for (const [treeKeyValue, value] of Object.entries(ui.targets)) {
      if (!dataFor(treeKeyValue) || !value) continue;
      const ids = normalizeTargetIds(value.ids, treeKeyValue);
      trees[treeKeyValue] = {
        ids,
        t: ids[0] || "",
        o: value.o === "sl" ? "sl" : "rp",
      };
    }
    const active = trees[key] || { ids: [], t: "", o: "rp" };
    return {
      v: 3,
      tree: key,
      t: active.t,
      o: active.o,
      trees,
      c: ui.crew ? 1 : 0,
      s: ui.status,
    };
  }

  function encodePayload() {
    return window.WTTreeCore.encodeShare(payload());
  }

  function decodePayload(str) {
    return window.WTTreeCore.decodeShare(str);
  }

  function readHashPayload() {
    const hash = location.hash || "";
    const m = hash.match(/(?:^#|&)(?:s|state)=([^&]+)/);
    if (!m) return null;
    try {
      return decodePayload(m[1]);
    } catch (err) {
      return null;
    }
  }

  function applyPayload(loaded) {
    if (!loaded || typeof loaded !== "object") return false;

    ui.status = {};
    ui.targets = {};
    ui.objective = "rp";
    ui.crew = false;

    const source =
      loaded.trees && typeof loaded.trees === "object"
        ? loaded.trees
        : loaded.targets && typeof loaded.targets === "object"
          ? loaded.targets
          : {};
    const extracted = window.WTTreeCore.payloadTargets(loaded);
    for (const [key, value] of Object.entries(extracted)) {
      if (!splitKey(key) || !dataFor(key)) continue;
      const rawIds = window.WTTreeCore.targetIdsFromValue(source[key]);
      let ids = normalizeTargetIds(value.ids, key);
      if (!ids.length && rawIds.length) {
        // An old link with an invalid target falls back to the tree default;
        // an explicit empty list (reset) stays empty.
        const fallback = defaultTarget(dataFor(key), key);
        ids = fallback ? [fallback] : [];
      }
      ui.targets[key] = { ids, o: value.objective };
    }

    // v1 share/local payloads only knew the Swedish aviation tree.
    if (!ui.targets[DEFAULT_TREE] && typeof loaded.t === "string") {
      const ids = nodeIds.get(DEFAULT_TREE);
      if (ids && ids.has(loaded.t)) {
        ui.targets[DEFAULT_TREE] = {
          ids: [loaded.t],
          o: loaded.o === "sl" ? "sl" : "rp",
        };
      }
    }

    let initial = DEFAULT_TREE;
    if (typeof loaded.tree === "string" && splitKey(loaded.tree) && dataFor(loaded.tree)) {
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

    if (loaded.s && typeof loaded.s === "object") {
      const before = {};
      for (const [id, v] of Object.entries(loaded.s)) {
        if (!allNodeIds.has(id)) continue;
        const lvl = Math.max(0, Math.min(2, Number(v) | 0));
        if (lvl > 0) before[id] = lvl;
      }
      const after = normalizeGlobalStatus(before);
      const added = Object.keys(after).filter((id) => !before[id]);
      ui.status = after;
      if (added.length) {
        pushLog(`${added.length} Vorgänger beim Laden automatisch ergänzt.`, "info");
      }
    }

    ui.crew = !!loaded.c;
    ui.objective = activeObjective();
    return true;
  }

  function setStoreBadge() {
    const el = $("#storeBadge");
    const text = $("#storeBadgeText");
    if (!el || !text) return;
    el.dataset.mode = "local";
    text.textContent = "Lokal gespeichert";
    el.title = "Fortschritt bleibt in diesem Browser; regelmäßig exportieren.";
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
    return slug || "profil";
  }

  const ProgressStore = {
    memoryStore: null,

    normalizeStore(store) {
      if (!store.profiles || typeof store.profiles !== "object") store.profiles = {};
      if (!store.profiles[DEFAULT_PROFILE_ID]) {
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
      }
      if (typeof store.active !== "string" || !store.profiles[store.active]) {
        store.active = DEFAULT_PROFILE_ID;
      }
      return store;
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
        if (active && store.profiles[active]) store.active = active;
      } catch (err) {
        /* ignore unavailable storage */
      }
      this.writeStore(store);
      return store;
    },

    writeStore(store) {
      this.memoryStore = store;
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify(store));
      } catch (err) {
        /* localStorage may be unavailable on file://; the in-memory store works. */
      }
    },

    initialProfileId() {
      const store = this.readStore();
      try {
        const saved = localStorage.getItem(PROFILE_KEY);
        if (saved && store.profiles[saved]) return saved;
      } catch (err) {
        /* ignore */
      }
      return store.active || DEFAULT_PROFILE_ID;
    },

    setActiveProfile(id) {
      const store = this.readStore();
      if (!store.profiles[id]) store.profiles[id] = { name: id, payload: null };
      store.active = id;
      this.writeStore(store);
      try {
        localStorage.setItem(PROFILE_KEY, id);
      } catch (err) {
        /* ignore */
      }
    },

    listLocalProfiles() {
      const store = this.readStore();
      return Object.entries(store.profiles)
        .map(([id, entry]) => ({
          id,
          name: entry.name || id,
          createdAt: null,
          updatedAt: null,
          isDefault: id === DEFAULT_PROFILE_ID,
        }))
        .sort(
          (a, b) =>
            (a.id !== DEFAULT_PROFILE_ID) - (b.id !== DEFAULT_PROFILE_ID) ||
            a.name.localeCompare(b.name, "de")
        );
    },

    uniqueLocalId(name) {
      const store = this.readStore();
      const base = profileSlug(name);
      let candidate = base;
      let suffix = 2;
      while (
        candidate === DEFAULT_PROFILE_ID ||
        Object.prototype.hasOwnProperty.call(store.profiles, candidate)
      ) {
        candidate = `${base}-${suffix}`.slice(0, 64);
        suffix += 1;
      }
      return candidate;
    },

    createLocalProfile(name) {
      const store = this.readStore();
      if (Object.keys(store.profiles).length >= 50) {
        throw new Error("Maximal 50 Profile.");
      }
      const id = this.uniqueLocalId(name);
      store.profiles[id] = { name, payload: null };
      this.writeStore(store);
      return { id, name, createdAt: null, updatedAt: null, isDefault: false };
    },

    renameLocalProfile(id, name) {
      const store = this.readStore();
      if (!store.profiles[id]) throw new Error("Profil nicht gefunden.");
      store.profiles[id].name = name;
      this.writeStore(store);
      return { id, name, createdAt: null, updatedAt: null, isDefault: id === DEFAULT_PROFILE_ID };
    },

    deleteLocalProfile(id) {
      if (id === DEFAULT_PROFILE_ID) throw new Error("default kann nicht gelöscht werden.");
      const store = this.readStore();
      if (!store.profiles[id]) return;
      delete store.profiles[id];
      if (store.active === id) store.active = DEFAULT_PROFILE_ID;
      this.writeStore(store);
      try {
        if (localStorage.getItem(PROFILE_KEY) === id) {
          localStorage.setItem(PROFILE_KEY, DEFAULT_PROFILE_ID);
        }
      } catch (err) {
        /* ignore */
      }
    },

    readLocal(profileId) {
      const id = profileId || ui.profileId;
      const store = this.readStore();
      const entry = store.profiles[id];
      return entry && entry.payload ? entry.payload : null;
    },

    writeLocal(profileIdOrPayload, maybePayload) {
      let profileId = ui.profileId;
      let p = profileIdOrPayload;
      if (typeof profileIdOrPayload === "string") {
        profileId = profileIdOrPayload;
        p = maybePayload;
      }
      const store = this.readStore();
      if (!store.profiles[profileId]) {
        store.profiles[profileId] = {
          name: profileId === DEFAULT_PROFILE_ID ? "default" : profileId,
          payload: null,
        };
      }
      store.profiles[profileId].payload = p;
      if (!store.profiles[profileId].name) store.profiles[profileId].name = profileId;
      this.writeStore(store);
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
      this.writeLocal(ui.profileId, payload());
    },
  };

  function saveState() {
    ProgressStore.queueSave(payload());
  }

  function syncHash() {
    if (!/(?:^#|&)(?:s|state)=/.test(location.hash || "")) return;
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

  function pushLog(message, tone) {
    const time = new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
    ui.log.unshift({ time, message, tone: tone || "info" });
    if (ui.log.length > 8) ui.log.length = 8;
    renderLog();
  }

  function renderLog() {
    const el = $("#logList");
    if (!el) return;
    el.innerHTML = ui.log
      .map((item) => `<div class="log-item ${esc(item.tone)}"><span>${esc(item.time)}</span>${esc(item.message)}</div>`)
      .join("");
  }

  function toast(message, tone) {
    pushLog(message, tone);
    const el = $("#toast");
    if (!el) return;
    el.textContent = message;
    el.className = `toast show ${tone || "info"}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.className = "toast";
    }, 4600);
  }

  function buildNationTabs() {
    const wrap = $("#nationTabs");
    if (!wrap) return;
    wrap.innerHTML = "";
    for (const [key, label] of NATIONS) {
      const available = !!dataFor(treeKey(key, "aviation")) || !!dataFor(treeKey(key, "army"));
      const btn = document.createElement("button");
      btn.className = "nation";
      btn.type = "button";
      btn.dataset.nation = key;
      btn.textContent = label;
      btn.disabled = !available;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", key === ui.nation ? "true" : "false");
      if (key === ui.nation) btn.classList.add("active");
      wrap.appendChild(btn);
    }
  }

  function buildTypeButtons() {
    const wrap = $("#typeButtons");
    if (!wrap) return;
    wrap.innerHTML = "";
    for (const [key, label] of TYPES) {
      const available = !!dataFor(treeKey(ui.nation, key));
      const btn = document.createElement("button");
      btn.className = "type";
      btn.type = "button";
      btn.dataset.type = key;
      btn.textContent = label;
      btn.disabled = !available;
      btn.setAttribute("aria-pressed", key === ui.type ? "true" : "false");
      if (key === ui.type) btn.classList.add("active");
      wrap.appendChild(btn);
    }
  }

  function formatUpdateTime(value) {
    if (!value) return "–";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleString("de-DE", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function renderUpdateStatus() {
    const badge = $("#updateBadge");
    const dateTop = $("#dataDateTop");
    const badgeText = $("#updateBadgeText");
    const notes = $("#updateStatus");
    const data = activeData();
    const dataDate = (data && data.dataDate) || (updateStatus && updateStatus.dataDate) || "–";
    if (dateTop) dateTop.textContent = dataDate;
    if (!badge || !badgeText) return;

    if (!updateStatus) {
      badge.dataset.status = "unknown";
      badgeText.textContent = standbyStatus ? "Statischer Stand" : "Update –";
      badge.title = standbyStatus
        ? "Update-Status nicht erreichbar (statisches Hosting ohne Updater); Datenstand aus grind-data.js."
        : "Kein Update-Status verfügbar (z. B. statisches Hosting ohne Updater).";
      if (notes) notes.textContent = "Letztes Update: –";
      return;
    }

    const attempted = formatUpdateTime(updateStatus.lastAttempt);
    const succeeded = formatUpdateTime(updateStatus.lastSuccess);
    const interval = Number(updateStatus.interval);
    const intervalText =
      Number.isFinite(interval) && interval > 0
        ? `alle ${interval >= 3600 ? `${Math.round(interval / 3600)} h` : `${interval} s`}`
        : "deaktiviert";
    let tone = "unknown";
    let label = "Update –";
    let note = "Letztes Update: –";
    let title = "";

    switch (updateStatus.status) {
      case "ok":
        tone = "ok";
        label = `Update ${succeeded}`;
        note = `Letztes Update: ${succeeded}`;
        title = `Letztes erfolgreiches Update: ${succeeded}\nDatenstand: ${dataDate}\nCommit: ${updateStatus.sourceCommit || "–"}\nIntervall: ${intervalText}`;
        break;
      case "starting":
        tone = "starting";
        label = "Update läuft…";
        note = "Erster Update-Lauf läuft…";
        title = `Update gestartet: ${attempted}\nDatenstand: ${dataDate}\nIntervall: ${intervalText}`;
        break;
      case "error":
        tone = "error";
        label = "Update-Fehler";
        note = `Letztes Update fehlgeschlagen (${attempted}); alter Stand bleibt online.`;
        title = `Letzter Versuch: ${attempted}\nFehler: ${updateStatus.lastError || updateStatus.message || "unbekannt"}\nAlter Datenstand: ${dataDate}\nLetzter Erfolg: ${succeeded}`;
        break;
      case "disabled":
        tone = "disabled";
        label = "Auto-Update aus";
        note = "Automatische Updates deaktiviert (UPDATE_INTERVAL=0).";
        title = `Automatische Updates sind deaktiviert.\nDatenstand: ${dataDate}`;
        break;
      default:
        label = "Update –";
        note = "Letztes Update: –";
        title = `Unbekannter Update-Status: ${updateStatus.status || "–"}`;
    }

    badge.dataset.status = tone;
    badgeText.textContent = label;
    badge.title = title;
    if (notes) notes.textContent = note;
  }

  async function loadUpdateStatus() {
    // file:// cannot fetch a sibling file in every browser; skip it so the
    // offline page stays free of console errors.
    if (window.location.protocol === "file:") return;
    const result = await requestUpdateStatus();
    if (!result.ok) {
      standbyStatus = result.networkError;
      renderUpdateStatus();
      if (result.networkError) scheduleUpdateStatusRetry();
      return;
    }
    updateStatus = result.payload;
    standbyStatus = false;
    renderUpdateStatus();
  }

  /* The status file only exists next to a container/updater. A static host
   * (or the local preview) answers 404 without a status; that is not an
   * error, so the page simply keeps "Update –". */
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
   * the badge unknown forever. The page never polls a missing file. */
  function scheduleUpdateStatusRetry() {
    if (updateRetryTimer) return;
    updateRetryTimer = setTimeout(async () => {
      updateRetryTimer = null;
      if (updateStatus) return;
      const result = await requestUpdateStatus();
      if (!result.ok) {
        standbyStatus = result.networkError;
        renderUpdateStatus();
        return;
      }
      updateStatus = result.payload;
      standbyStatus = false;
      renderUpdateStatus();
    }, 5000);
  }

  function updateTreeChrome() {
    const key = activeKey();
    const data = activeData();
    const core = activeCore();
    if (!data || !core) return;
    const nationLabel = NATION_LABELS[ui.nation] || ui.nation;
    const typeLabel = TYPE_LABELS[ui.type] || ui.type;
    const subtitle = $("#pageSubtitle");
    if (subtitle) subtitle.textContent = `${nationLabel} · ${typeLabel} · Besitz, Forschung & Zielplan`;
    const title = $("#boardTitle");
    if (title) title.textContent = `Forschungsbaum · ${nationLabel} · ${typeLabel}`;
    const board = $(".tree-board");
    if (board) board.setAttribute("aria-label", `Forschungsbaum ${nationLabel} ${typeLabel}`);
    const boardMeta = $("#treeBoardMeta");
    if (boardMeta) {
      const lines = [...new Set(core.segments.map((s) => s.line))].sort((a, b) => a - b);
      const extras = core.extras.length
        ? ` · ${core.extras.length} Premium/Event/Staffel (ohne RP)`
        : "";
      boardMeta.textContent = `${core.nodes.filter((n) => !n._extra).length} researchable Fahrzeuge · Ränge I–${core.roman(
        core.maxRank
      )} · ${lines.length} Linien${extras} · ${key}`;
    }
    const dataDate = $("#dataDate");
    if (dataDate) dataDate.textContent = data.dataDate || "–";
    const sourceDate = $("#sourceDate");
    if (sourceDate) sourceDate.textContent = data.dataDate || "–";
    renderUpdateStatus();
    const gateNoteValues = $("#gateNoteValues");
    if (gateNoteValues) {
      gateNoteValues.textContent = core.rankRequirements.length
        ? core.rankRequirements.join("/")
        : "keine";
    }
    document.title = `Forschungsbaum — ${nationLabel} ${typeLabel} | War Thunder`;
  }

  function buildTargetSelect() {
    const sel = $("#targetSelect");
    const core = activeCore();
    if (!sel || !core) return;
    const researchable = core.nodes
      .filter((n) => !n._extra)
      .sort((a, b) => a.rank - b.rank || brNum(a) - brNum(b) || a.name.localeCompare(b.name, "de"));
    const extras = core.extras
      .slice()
      .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name, "de"));
    const selected = new Set(activeTargetIds());
    sel.innerHTML = '<option value="">+ Ziel hinzufügen …</option>';
    const group = document.createElement("optgroup");
    group.label = "Researchable";
    for (const n of researchable) {
      const opt = document.createElement("option");
      opt.value = n.id;
      opt.textContent = `${n.name} · Rang ${core.roman(n.rank)} · BR ${n.br}${
        selected.has(n.id) ? " · Ziel" : ""
      }`;
      group.appendChild(opt);
    }
    sel.appendChild(group);
    if (extras.length) {
      const extraGroup = document.createElement("optgroup");
      extraGroup.label = "Premium · Event · Staffel";
      for (const n of extras) {
        const opt = document.createElement("option");
        opt.value = n.id;
        opt.textContent = `${n.name} · ${KIND_LABELS[n.kind] || n.kind} · Rang ${core.roman(n.rank)} · BR ${
          n.br
        } · ${window.WTTreeCore.priceText(n)}${selected.has(n.id) ? " · Ziel" : ""}`;
        extraGroup.appendChild(opt);
      }
      sel.appendChild(extraGroup);
    }
    sel.value = "";
  }

  function buildFilterButtons() {
    const wrap = $("#kindFilter");
    if (!wrap) return;
    wrap.innerHTML = "";
    for (const [key, label] of FILTERS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "filter-btn";
      btn.dataset.filter = key;
      btn.textContent = label;
      btn.setAttribute("aria-pressed", key === ui.filter ? "true" : "false");
      if (key === ui.filter) btn.classList.add("active");
      wrap.appendChild(btn);
    }
  }

  function setFilter(filter) {
    ui.filter = FILTERS.some(([key]) => key === filter) ? filter : "all";
    buildFilterButtons();
    renderAll();
  }

  function lineName(line) {
    const data = activeData();
    const names = data && data.lineNames;
    if (Array.isArray(names) && names[line]) return names[line];
    return "";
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
    const price = isExtra ? window.WTTreeCore.priceText(n) : "";
    const planTitle = role
      ? ` · ${
          role === "target"
            ? "Plan-Ziel"
            : role === "path"
              ? "Zielpfad"
              : role === "ready"
                ? "Ziel · Kauf direkt"
                : "Rank-Gate"
        }${plan.done ? ", bereits erledigt" : ""}`
      : offPlan
        ? ` · ${
            offPlan.gateUseful
              ? `zählt für Rank-Gate ${core.roman(offPlan.rank)} (Besitz)`
              : "nicht im Plan"
          }`
        : "";
    const kindText = isExtra ? ` · ${KIND_LABELS[n.kind] || n.kind}${price ? ` · ${price}` : ""}` : "";
    const title = `${n.name} · Rang ${core.roman(n.rank)} · BR ${n.br}${kindText} · ${STATUS[lvl]}${
      reserve ? " · Reserve" : ""
    }${isTarget ? " · Ziel" : ""}${planTitle}`;
    const cost =
      lvl > 0
        ? "im Besitz"
        : isExtra
          ? `${KIND_LABELS[n.kind] || n.kind} · ${price}`
          : reserve
            ? "Reserve · 0 RP / 0 SL"
            : lvl === 1
              ? `0 RP · ${fmt(n.sl)} SL`
              : `${fmt(n.rp)} RP · ${fmt(n.sl)} SL`;

    const roleLabel =
      role === "target" ? "Ziel" : role === "path" ? "Pfad" : role === "ready" ? "Kauf" : role === "gate" ? "Gate" : "";
    const badge = role
      ? `<span class="plan-badge ${role}${plan.done ? " done" : ""}" title="${
          plan.done
            ? "Bereits erledigter Zielpfad"
            : role === "gate"
              ? "Rank-Gate"
              : role === "ready"
                ? "Direktes Ziel ohne Vorstufe"
                : "Zielpfad"
        }">${roleLabel}${plan.done ? " ✓" : ""}</span>`
      : offPlan
        ? `<span class="plan-badge ${offPlan.gateUseful ? "gate-owned" : "offplan"}" title="${
            offPlan.gateUseful
              ? `Bereits im Besitz · zählt für Rank-Gate ${core.roman(offPlan.rank)}`
              : offPlan.state === 1
                ? "Erforscht · Kauf nicht im aktuellen Restplan"
                : isExtra
                  ? "Im Besitz · für den aktuellen Restplan nicht nötig"
                  : "Im Besitz · für den aktuellen Restplan nicht nötig"
          }">${offPlan.gateUseful ? "Gate ✓" : "nicht im Plan"}</span>`
        : "";

    let planLine = "";
    if (plan) {
      if (isExtra) {
        planLine =
          plan.state === 2 || plan.done
            ? `<div class="node-plan-rest is-owned"><span class="plan-rest-label">Kauf</span><b>Besitz</b><span class="plan-rest-zero">0 RP · 0 SL</span></div>`
            : `<div class="node-plan-rest is-direct"><span class="plan-rest-label">Kauf</span><b>${esc(
                price
              )}</b><span class="plan-rest-zero">direkt · kein RP</span></div>`;
      } else if (plan.done || plan.state === 2) {
        planLine = `<div class="node-plan-rest is-owned"><span class="plan-rest-label">Rest</span><b>Besitz</b><span class="plan-rest-zero">0 RP · 0 SL</span></div>`;
      } else {
        planLine = `<div class="node-plan-rest"><span class="plan-rest-label">${
          plan.state === 1 ? "Kauf" : "Rest"
        }</span><span class="plan-rest-rp"><b>${fmt(plan.restRp)}</b> RP</span><span class="plan-rest-sl"><b>${fmt(
          plan.restSl
        )}</b> SL</span></div>`;
      }
      if (role === "target" && planInfo.total && targetIds.length === 1 && !isExtra) {
        const totalSl = planInfo.total.sl + (ui.crew ? planInfo.total.train : 0);
        planLine += `<div class="node-plan-total">Plan gesamt: <b>${fmt(
          planInfo.total.rp
        )}</b> RP · <b>${fmt(totalSl)}</b> SL${ui.crew ? " · inkl. Crew" : ""}</div>`;
      }
    } else if (offPlan) {
      planLine = offPlan.gateUseful
        ? `<div class="node-plan-rest is-owned"><span class="plan-rest-label">Gate</span><b>zählt</b><span class="plan-rest-zero">Besitz</span></div>`
        : `<div class="node-plan-rest is-offplan"><span class="plan-rest-label">Plan</span><b>nicht im Plan</b><span class="plan-rest-zero">${
            offPlan.state === 1 ? "Kauf nicht geplant" : "Besitz, nicht nötig"
          }</span></div>`;
    }

    return `<div class="node-wrap${isExtra ? " is-extra" : ""}${isTarget ? " is-target" : ""}${
      role ? ` plan-${role}` : ""
    }${offClass ? ` ${offClass}` : ""}" data-id="${esc(n.id)}">
      <article class="${cls.join(" ")}" data-id="${esc(n.id)}" tabindex="0" role="button" aria-label="${esc(title)}">
        <div class="node-head">
          <span class="node-name">${esc(n.name)}</span>
          ${reserve ? '<span class="reserve-tag">Reserve</span>' : ""}
          ${
            isExtra
              ? `<span class="kind-tag ${esc(n.kind)}">${esc(KIND_LABELS[n.kind] || n.kind)}</span>`
              : ""
          }
          ${!isExtra && n._kind === "optional" ? '<span class="opt-tag">optional</span>' : ""}
          ${isTarget && !role ? '<span class="target-flag">Ziel</span>' : ""}
          ${badge}
        </div>
        <div class="node-meta">Rang ${core.roman(n.rank)} · BR ${esc(n.br)}${
          isExtra && price ? ` · ${esc(price)}` : ""
        }</div>
        <div class="node-foot"><span class="node-status">${STATUS[lvl]}</span><span class="node-cost">${cost}</span></div>
        ${planLine}
      </article>
      <button class="pinbtn${isTarget ? " active" : ""}" type="button" data-pin="${esc(n.id)}" title="${
        isTarget ? "Ziel entfernen" : "Als Ziel hinzufügen"
      }" aria-label="${esc(n.name)} ${isTarget ? "als Ziel entfernen" : "als Ziel hinzufügen"}">${PIN_SVG}</button>
    </div>`;
  }

  function extraVisible(node) {
    if (ui.filter === "all") return true;
    return node.kind === ui.filter;
  }

  function renderTree(res, planInfo) {
    const grid = $("#treeGrid");
    const core = activeCore();
    if (!grid || !core) return;
    const focusId = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.id;
    const lines = [...new Set(core.segments.map((s) => s.line))].sort((a, b) => a - b);
    const cellMap = new Map();
    const extraCellMap = new Map();
    for (const n of core.nodes) {
      if (n._extra) continue;
      const key = `${n._line}:${n.rank}`;
      if (!cellMap.has(key)) cellMap.set(key, []);
      cellMap.get(key).push(n);
    }
    /* Premium/event/squadron vehicles with a shop line and rank position are
     * shown inside their rank row, below the researchable chain of that line. */
    for (const n of core.extras) {
      if (!extraVisible(n)) continue;
      if (n._line == null || !lines.includes(n._line)) continue;
      const key = `${n._line}:${n.rank}`;
      if (!extraCellMap.has(key)) extraCellMap.set(key, []);
      extraCellMap.get(key).push(n);
    }
    for (const list of cellMap.values()) {
      list.sort((a, b) => nodeOrder(a) - nodeOrder(b));
    }
    for (const list of extraCellMap.values()) {
      list.sort((a, b) => a._rankPos - b._rankPos || a.name.localeCompare(b.name, "de"));
    }
    grid.style.gridTemplateColumns = `58px repeat(${lines.length}, minmax(210px, 1fr))`;

    const parts = ['<div class="tree-corner">Rang</div>'];
    for (const line of lines) {
      const name = lineName(line);
      parts.push(
        `<div class="tree-line-head" data-line="${line}"><span class="line-dot l${line % 6}"></span><b>Linie ${line + 1}</b>${
          name ? `<small>${esc(name)}</small>` : ""
        }</div>`
      );
    }

    for (let rank = 1; rank <= core.maxRank; rank++) {
      const req = rank <= core.gateRanks ? core.rankRequirements[rank - 1] : 0;
      parts.push(
        `<div class="tree-rank" data-rank="${rank}"><b>${core.roman(rank)}</b>${
          req ? `<small>${req} nötig</small>` : '<small class="rank-no-gate">kein Gate</small>'
        }</div>`
      );
      for (const line of lines) {
        const list = cellMap.get(`${line}:${rank}`) || [];
        const extras = extraCellMap.get(`${line}:${rank}`) || [];
        const html = [
          ...list.map((n) => cardHTML(n, core, planInfo)),
          ...extras.map((n) => cardHTML(n, core, planInfo)),
        ].join("");
        parts.push(
          `<div class="tree-cell${extras.length ? " has-extras" : ""}" data-line="${line}" data-rank="${rank}">${
            html || '<span class="cell-empty" aria-hidden="true">·</span>'
          }</div>`
        );
      }
    }

    grid.innerHTML = parts.join("");
    if (focusId) {
      const el = [...grid.querySelectorAll(".node")].find((node) => node.dataset.id === focusId);
      if (el) el.focus({ preventScroll: true });
    }
    renderExtrasPanel(core, planInfo);
  }

  function extraChip(node) {
    const lvl = ui.status[node.id] || 0;
    const isTarget = activeTargetIds().includes(node.id);
    const price = window.WTTreeCore.priceText(node);
    return `<span class="extra-chip ${esc(node.kind)} ${STATUS_CLASS[lvl]}" data-id="${esc(node.id)}" title="${esc(
      `${node.name} · Rang ${activeCore().roman(node.rank)} · ${KIND_LABELS[node.kind] || node.kind} · ${price}`
    )}"><b>${esc(node.name)}</b><small>${esc(price)}</small></span>`;
  }

  function renderExtrasPanel(core, planInfo) {
    const panel = $("#extrasPanel");
    if (!panel) return;
    const visible = core.extras
      .filter((n) => extraVisible(n))
      .filter((n) => n._line == null || !core.segments.some((s) => s.line === n._line))
      .sort((a, b) => a.rank - b.rank || a._rankPos - b._rankPos || a.name.localeCompare(b.name, "de"));
    const counts = window.WTTreeCore.extraCounts(activeData());
    const meta = $("#extrasMeta");
    if (meta) {
      meta.textContent = `${counts.premium} Premium · ${counts.event} Event · ${counts.squadron} Staffel · 0 RP, ohne Gates`;
    }
    if (!visible.length) {
      panel.hidden = ui.filter === "researchable";
      panel.innerHTML = "";
      return;
    }
    const groups = ["premium", "event", "squadron"]
      .map((kind) => {
        const list = visible.filter((n) => n.kind === kind);
        if (!list.length) return "";
        return `<div class="extra-group"><span class="extra-group-title">${KIND_LABELS[kind]} <small>${list.length}</small></span><div class="extra-chips">${list
          .map((n) => extraChip(n))
          .join("")}</div></div>`;
      })
      .join("");
    panel.hidden = false;
    panel.innerHTML = `<div class="extras-head"><b>Premium · Event · Staffel</b><span class="muted">ohne RP-Baum und ohne Rank-Gate · Klick auf die Karte im Baum oder hier kauft/entfernt</span></div>${groups}`;
  }

  function updateObjectiveButtons() {
    document.querySelectorAll("[data-obj]").forEach((btn) => {
      const active = btn.dataset.obj === activeObjective();
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

  function applySearch() {
    const q = ui.search.trim().toLowerCase();
    const core = activeCore();
    if (!core) return;
    let hits = 0;
    const wraps = document.querySelectorAll("#treeGrid .node-wrap");
    for (const wrap of wraps) {
      const n = core.byId.get(wrap.dataset.id);
      if (!n) continue;
      const lvl = ui.status[n.id] || 0;
      const kindText = n._extra
        ? `${KIND_LABELS[n.kind] || n.kind} ${n.kind} ${window.WTTreeCore.priceText(n)} extra`
        : "researchable";
      const hay = `${n.name} ${n.id} ${core.roman(n.rank)} ${n.rank} ${n.br} ${STATUS[lvl]} linie ${
        n._line + 1
      } ${kindText}`.toLowerCase();
      const hit = !q || hay.includes(q);
      wrap.classList.toggle("dim", !!q && !hit);
      wrap.classList.toggle("hit", !!q && hit);
      if (hit) hits += 1;
    }
    const total = core.nodes.length;
    const count = $("#searchCount");
    if (count) count.textContent = q ? `${hits}/${total} Treffer` : "";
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

    $("#sumOwned").textContent = now.owned + now.extraOwned;
    $("#sumOwnedNote").textContent = `von ${core.nodes.filter((n) => !n._extra).length} researchable${
      core.extras.length ? ` + ${now.extraOwned}/${core.extras.length} Extras` : ""
    }`;

    if (!targets.length) {
      $("#sumTarget").textContent = "–";
      $("#sumTarget").title = "";
      $("#sumTargetNote").textContent = "keine Ziele";
    } else if (targets.length === 1) {
      const target = targets[0];
      const lvl = levels[0];
      $("#sumTarget").textContent = target.name;
      $("#sumTarget").title = `${target.name} · Rang ${core.roman(target.rank)} · BR ${target.br}`;
      $("#sumTargetNote").textContent = `Rang ${core.roman(target.rank)} · ${targetStatusText(lvl)}`;
    } else {
      $("#sumTarget").textContent = `${targets.length} Ziele`;
      $("#sumTarget").title = targets
        .map((target) => `${target.name} · Rang ${core.roman(target.rank)} · ${targetStatusText(ui.status[target.id] || 0)}`)
        .join("\n");
      const parts = [];
      if (openTargets) parts.push(`${openTargets} offen`);
      if (researchedTargets) parts.push(`${researchedTargets} erforscht`);
      if (ownedTargets) parts.push(`${ownedTargets} gekauft`);
      $("#sumTargetNote").textContent = parts.join(" · ");
    }

    if (!targets.length) {
      $("#sumRp").textContent = "–";
      $("#sumRpNote").textContent = "keine Ziele";
      $("#sumSl").textContent = "–";
      $("#sumSlNote").textContent = "";
      $("#sumCount").textContent = "–";
      $("#sumCountNote").textContent = "";
      $("#sumGates").textContent = "–";
      $("#sumGatesNote").textContent = "";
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
      $("#sumRpNote").textContent = "Direktkauf ohne RP";
      $("#sumSl").textContent = fmt(sl);
      $("#sumSlNote").textContent = ge > 0 ? `+ ${fmt(ge)} GE · kein RP` : "kein RP, Preis unbekannt";
      $("#sumCount").textContent = pending.length;
      $("#sumCountNote").textContent = pending.length
        ? `${pending.length} Direktkauf${pending.length === 1 ? "" : "e"}`
        : "alle Ziele im Besitz";
      $("#sumGates").textContent = "0/0";
      $("#sumGatesNote").textContent = "Direktziele ohne Rank-Gate";
      return;
    }

    if (!res || res.error) {
      $("#sumRp").textContent = "–";
      $("#sumRpNote").textContent = res && res.error === "no-plan" ? "kein gültiger Plan" : "Fehler";
      $("#sumSl").textContent = "–";
      $("#sumSlNote").textContent = "";
      $("#sumCount").textContent = "–";
      $("#sumCountNote").textContent = "";
      $("#sumGates").textContent = "–";
      $("#sumGatesNote").textContent = "";
      return;
    }

    if (res.alreadyOwned || (targets.length && !res.plan.length)) {
      $("#sumRp").textContent = "0";
      $("#sumRpNote").textContent = targets.length === 1 ? "Ziel bereits im Besitz" : "alle Ziele im Besitz";
      $("#sumSl").textContent = "0";
      $("#sumSlNote").textContent = "keine Restkosten";
      $("#sumCount").textContent = "0";
      $("#sumCountNote").textContent = "kein Restplan";
      $("#sumGates").textContent = `${res.gatesMet}/${res.gatesRequired}`;
      $("#sumGatesNote").textContent = "Ziele im Besitz · Gates nicht nötig";
      return;
    }

    const sl = res.total.sl + (ui.crew ? res.total.train : 0);
    const pathCount = res.plan.filter((p) => p.onPath && !p.extra).length;
    const gateCount = res.plan.filter((p) => !p.onPath && !p.extra).length;
    const directCount = res.plan.filter((p) => p.extra).length;
    $("#sumRp").textContent = fmt(res.total.rp);
    $("#sumRpNote").textContent =
      (res.objective === "sl" ? "SL-optimiert" : "minimale RP") +
      (targets.length > 1 ? " · kombiniert" : "");
    $("#sumSl").textContent = fmt(sl);
    const slNote = ui.crew ? `inkl. Crew ${fmt(res.total.train)}` : "Kauf-SL ohne Crew";
    $("#sumSlNote").textContent =
      res.total.ge > 0 ? `${slNote} · + ${fmt(res.total.ge)} GE` : slNote;
    $("#sumCount").textContent = res.plan.length;
    const parts = [];
    if (pathCount) parts.push(`${pathCount} Zielpfad`);
    if (gateCount) parts.push(`${gateCount} Gates`);
    if (directCount) parts.push(`${directCount} Direktkauf`);
    $("#sumCountNote").textContent = `${parts.join(" · ") || "kein Fahrzeug"}${
      ownedTargets ? ` · ${ownedTargets} Ziel${ownedTargets === 1 ? "" : "e"} erledigt` : ""
    }${offPlanCount ? ` · ${offPlanCount} außerhalb des Plans` : ""}`;
    $("#sumGates").textContent = `${res.gatesMet}/${res.gatesRequired}`;
    $("#sumGatesNote").textContent =
      (res.gatesMet === res.gatesRequired ? "nach Plan erfüllt" : "Plan unvollständig") +
      (extraTargets ? ` · ${extraTargets} Direktziel ohne Gate` : "");
  }

  function spentData() {
    const owned = [];
    const researched = [];
    for (const [id, level] of Object.entries(ui.status)) {
      if (level === 2) owned.push(id);
      else if (level === 1) researched.push(id);
    }
    return window.WTTreeCore.computeSpent(TREES, owned, researched);
  }

  function renderSpentLine() {
    const rpEl = $("#spentRp");
    const slEl = $("#spentSl");
    if (!rpEl || !slEl) return;
    const data = spentData();
    const entry = data.perTree[activeKey()];
    rpEl.textContent = fmt(entry ? entry.rp : 0);
    slEl.textContent = fmt(entry ? entry.sl : 0);
    const note = $("#spentNote");
    if (note) {
      const extras = entry && entry.extras ? entry.extras : null;
      const extraText =
        extras && extras.owned
          ? ` · ${fmt(extras.owned)} Extras${
              extras.ge ? ` (${fmt(extras.ge)} GE)` : ""
            }${extras.unknownPrice ? ` (${fmt(extras.unknownPrice)} ohne Preisangabe)` : ""}`
          : "";
      note.textContent = entry
        ? `${fmt(entry.owned)} gekauft · ${fmt(entry.researched)} erforscht${extraText}`
        : "";
    }
  }

  function renderSpentTable() {
    const body = $("#spentBody");
    const foot = $("#spentFoot");
    if (!body || !foot) return;
    const data = spentData();
    const active = activeKey();
    const rows = [];
    for (const [nation, nationLabel] of NATIONS) {
      for (const [type, typeLabel] of TYPES) {
        const key = treeKey(nation, type);
        const entry = data.perTree[key];
        const isActive = key === active;
        const extras = entry && entry.extras ? entry.extras : { owned: 0, ge: 0, unknownPrice: 0 };
        rows.push(
          `<tr${isActive ? ' class="is-active" aria-current="true"' : ""}>
            <td>${esc(nationLabel)}${isActive ? ' <span class="spent-active-tag">aktiv</span>' : ""}</td>
            <td>${esc(typeLabel)}</td>
            <td class="num">${fmt(entry ? entry.owned : 0)}</td>
            <td class="num">${fmt(entry ? entry.researched : 0)}</td>
            <td class="num">${fmt(extras.owned)}${extras.ge ? ` · ${fmt(extras.ge)} GE` : ""}${
              extras.unknownPrice ? ` · ${fmt(extras.unknownPrice)} ?` : ""
            }</td>
            <td class="num">${fmt(entry ? entry.rp : 0)}</td>
            <td class="num">${fmt(entry ? entry.sl : 0)}</td>
          </tr>`
        );
      }
    }
    body.innerHTML = rows.join("");
    const totalExtras = data.total.extras || { owned: 0, ge: 0, unknownPrice: 0 };
    foot.innerHTML = `<tr>
      <th scope="row" colspan="2">Gesamt (${fmt(data.total.trees)} Bäume)</th>
      <td class="num">${fmt(data.total.owned)}</td>
      <td class="num">${fmt(data.total.researched)}</td>
      <td class="num">${fmt(totalExtras.owned)}${
        totalExtras.ge ? ` · ${fmt(totalExtras.ge)} GE` : ""
      }${totalExtras.unknownPrice ? ` · ${fmt(totalExtras.unknownPrice)} ?` : ""}</td>
      <td class="num">${fmt(data.total.rp)}</td>
      <td class="num">${fmt(data.total.sl)}</td>
    </tr>`;
    const meta = $("#spentMeta");
    if (meta) {
      meta.textContent = `${data.total.trees} Bäume · ${fmt(data.total.owned)} gekauft · ${fmt(
        data.total.researched
      )} erforscht · ${fmt(totalExtras.owned)} Extras ohne RP/SL${
        totalExtras.ge ? ` · ${fmt(totalExtras.ge)} GE` : ""
      }${totalExtras.unknownPrice ? ` · ${fmt(totalExtras.unknownPrice)} Extras ohne Preisangabe` : ""} · Listenpreise, ohne Crew/Mods`;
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
      /* localStorage may be unavailable on file://; the inputs still work. */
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

    const show = (games, note, detail, muted) => {
      gamesEl.textContent = games;
      noteEl.textContent = note;
      detailEl.textContent = detail;
      box.classList.toggle("invalid", !!muted);
    };

    if (!activeTargetIds().length) {
      show("–", "Keine Ziele", "Pin, Rechtsklick oder Auswahl fügt Ziele hinzu.", true);
      return;
    }

    const coreForEstimate = activeCore();
    const targetNodes = activeTargetIds()
      .map((id) => coreForEstimate && coreForEstimate.byId.get(id))
      .filter(Boolean);
    if (res && !res.error && targetNodes.length && targetNodes.every((node) => node._extra)) {
      const pending = targetNodes.filter((node) => !(ui.status[node.id] || 0));
      show(
        pending.length ? "keine RP" : "0 Spiele",
        pending.length ? "(Direktkauf ohne RP)" : "(Ziel bereits im Besitz)",
        pending.length
          ? `Premium/Event/Staffel kosten kein RP – Kauf mit ${pending
              .map((node) => window.WTTreeCore.priceText(node))
              .join(", ")}.`
          : "Keine Restkosten – keine Spiele nötig."
      );
      return;
    }

    if (res && res.alreadyOwned) {
      show(
        "0 Spiele",
        activeTargetIds().length === 1 ? "(Ziel bereits im Besitz)" : "(alle Ziele im Besitz)",
        "Keine Restkosten – keine Spiele nötig."
      );
      return;
    }

    if (!res || res.error) {
      show("–", "Kein gültiger Plan", "Ziel oder Plan prüfen.", true);
      return;
    }

    const core = activeCore();
    const sl = res.total.sl + (ui.crew ? res.total.train : 0);
    const est = core.estimateGames(res.total.rp, sl, ui.avgRp, ui.avgSl);

    if (!est.hasAverages) {
      const entered = String(ui.avgRp).trim() !== "" || String(ui.avgSl).trim() !== "";
      show(
        "–",
        entered ? "Bitte Ø-Werte größer als 0 eingeben" : "Ø RP/SL pro Spiel eingeben",
        "Leer oder 0 wird ignoriert.",
        true
      );
      return;
    }

    const parts = [];
    if (est.rpGames !== null) parts.push(`RP ${fmt(est.rpGames)}`);
    if (est.slGames !== null) parts.push(`SL ${fmt(est.slGames)}`);
    let note;
    if (est.limiting === "both") {
      note = "(RP & SL gleichauf)";
    } else if (est.rpGames !== null && est.slGames !== null) {
      note = est.limiting === "rp" ? "(RP-limitierend)" : "(SL-limitierend)";
    } else {
      note = est.limiting === "rp" ? "(nur RP)" : "(nur SL)";
    }
    show(`${fmt(est.games)} Spiele`, note, parts.join(" · "));
  }

  function renderTargetBar(res) {
    const bar = $("#targetBar");
    const core = activeCore();
    if (!bar || !core) return;
    const targetIds = activeTargetIds();
    if (!targetIds.length) {
      bar.innerHTML =
        '<span class="tb-empty">Keine Ziele – Pin, Rechtsklick oder Auswahl fügt ein Ziel hinzu.</span>';
      bar.setAttribute("aria-label", "Keine Ziele ausgewählt");
      return;
    }
    const chips = targetIds
      .map((id) => {
        const target = core.byId.get(id);
        if (!target) return "";
        const lvl = ui.status[id] || 0;
        const kindChip = target._extra
          ? `<span class="chip-kind ${esc(target.kind)}">${esc(KIND_LABELS[target.kind] || target.kind)}</span>`
          : "";
        const price = target._extra ? window.WTTreeCore.priceText(target) : "";
        return `<span class="target-chip${target._extra ? " is-extra" : ""}" title="${esc(target.name)} · Rang ${core.roman(
          target.rank
        )} · BR ${esc(target.br)}${price ? ` · ${esc(price)}` : ""} · ${esc(targetStatusText(lvl))}">
          ${kindChip}<span class="chip-name">${esc(target.name)}</span>
          <span class="chip-state ${STATUS_CLASS[lvl]}">${STATUS[lvl]}</span>
          <button class="chip-remove" type="button" data-remove-target="${esc(id)}" aria-label="${esc(
            target.name
          )} als Ziel entfernen" title="Ziel entfernen">×</button>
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
      rest = `<span class="tb-rest">Direktkauf: <b>${pending.length}</b> Fahrzeug${
        pending.length === 1 ? "" : "e"
      }${ge ? ` · <b>${fmt(ge)} GE</b>` : ""} · kein RP</span>`;
      restText = `${pending.length} Direktkäufe${ge ? `, ${fmt(ge)} GE` : ""}`;
    } else if (res && !res.error) {
      if (res.alreadyOwned || !res.plan.length) {
        rest = '<span class="tb-rest">Rest gesamt: <b>0 RP</b> · <b>0 SL</b> · im Besitz</span>';
        restText = "alle Ziele im Besitz, 0 RP, 0 SL";
      } else {
        const sl = res.total.sl + (ui.crew ? res.total.train : 0);
        const ge = res.total.ge ? ` · <b>${fmt(res.total.ge)} GE</b>` : "";
        rest = `<span class="tb-rest">Rest gesamt: <b>${fmt(res.total.rp)} RP</b> · <b>${fmt(sl)} SL</b>${ge} · ${
          res.plan.length
        } Fahrzeuge</span>`;
        restText = `Rest gesamt ${fmt(res.total.rp)} RP, ${fmt(sl)} SL${
          res.total.ge ? `, ${fmt(res.total.ge)} GE` : ""
        }, ${res.plan.length} Fahrzeuge`;
      }
    }
    bar.setAttribute(
      "aria-label",
      `${targetIds.length} Ziel${targetIds.length === 1 ? "" : "e"}: ${targetIds
        .map((id) => core.byId.get(id)?.name || id)
        .join(", ")}${restText ? `, ${restText}` : ""}`
    );
    bar.innerHTML = `<span class="tb-pin">${PIN_SVG}</span><span class="queue-label">Ziele</span><span class="target-queue">${chips}</span>${rest}`;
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
      current: now.bought[i],
      owned: now.ownedByRank[i],
      added: 0,
      after: now.bought[i],
      met: required === 0 || now.bought[i] >= required,
    }));
  }

  function renderGates(res) {
    const core = activeCore();
    if (!core) return;
    const now = core.stats(treeStatus(core));
    const emptyReq = Array.isArray(res && res.req) && res.req.every((value) => !value);
    const gates =
      res && Array.isArray(res.gates) && res.gates.length && !emptyReq ? res.gates : fallbackGates(now);
    const targetIds = activeTargetIds();
    const targets = targetIds.map((id) => core.byId.get(id)).filter(Boolean);
    const targetOwned = !!(res && res.alreadyOwned) && targets.length > 0;
    const extrasOnly = targets.length > 0 && targets.every((target) => target._extra);
    const parts = gates.map((g) => {
      const needed = g.required > 0 && !targetOwned && !extrasOnly;
      const met = !needed || g.after >= g.required;
      const owned = now.ownedByRank[g.rank - 1] || 0;
      const ownedMet = needed && g.required > 0 && owned + Math.max(0, g.added) >= g.required;
      const cls = ["gate"];
      if (!needed) cls.push("not-needed");
      else if (met) cls.push("met");
      else if (ownedMet) cls.push("owned");
      else cls.push("pending");
      const extraOwnedAtRank = now.extrasByRank[g.rank - 1] || 0;
      const count = g.required > 0 ? `${g.current}/${g.required}` : `${g.current}/–`;
      const plan = targetOwned || extrasOnly
        ? "—"
        : !targets.length
          ? "keine Ziele"
          : needed
            ? g.added > 0
              ? `→ Plan +${g.added}`
              : g.current >= g.required
                ? "erfüllt"
                : ownedMet
                  ? "Besitz deckt"
                  : "fehlt"
            : "nicht nötig";
      const title = `Rank ${core.roman(g.rank)}: ${g.current} researchable gekauft${
        extraOwnedAtRank ? `, ${owned} Fahrzeuge im Besitz (inkl. ${extraOwnedAtRank} Extras)` : ""
      }, Plan +${g.added}`;
      const ownedNote =
        extraOwnedAtRank > 0
          ? `<span class="gate-owned">Besitz ${owned}/${g.required || "–"}</span>`
          : "";
      return `<div class="${cls.join(" ")}" data-rank="${g.rank}" title="${esc(title)}" role="group" aria-label="Rang ${core.roman(g.rank)}: ${count} gekauft, ${plan}">
        <span class="gate-rank">${core.roman(g.rank)}</span>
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
      ? "keine Ziele"
      : targetOwned
        ? "Ziele im Besitz · Gates nicht nötig"
        : extrasOnly
          ? "Direktziele · keine Gates nötig"
          : `${met}/${needed} Gates nach Plan · höchstes offenes Ziel Rang ${core.roman(maxOpenRank)}`;
  }

  function planRow(e, core) {
    const tags = [];
    if (e.extra) tags.push(`<span class="tag2 kind">${esc(KIND_LABELS[e.kind] || e.kind || "Extra")}</span>`);
    if (e.isTarget) tags.push('<span class="tag2 target">Ziel</span>');
    if (e.onPath && !e.isTarget && !e.extra) tags.push('<span class="tag2 path">Zielpfad</span>');
    if (e.isGate) tags.push('<span class="tag2 gate">Rank-Gate</span>');
    if (e.extra) tags.push('<span class="tag2 direct">Direktkauf</span>');
    if (e.was === 1) tags.push('<span class="tag2 researched">bereits erforscht</span>');
    if (!e.extra && e.node._kind === "optional") tags.push('<span class="tag2 opt">optional</span>');
    const rp = e.extra ? "0 <small>RP</small>" : `${fmt(e.rp)} <small>RP</small>`;
    const sl = `${fmt(e.sl)} <small>SL</small>`;
    const price = e.extra ? `<span class="plan-price">${esc(window.WTTreeCore.priceText(e.node))}</span>` : "";
    const crew = ui.crew && !e.extra ? `<span class="plan-crew">+${fmt(e.train)} Crew</span>` : "";
    return `<div class="plan-row${e.extra ? " is-extra" : ""}">
      <div class="plan-name"><b>${esc(e.node.name)}</b><span>Rang ${core.roman(e.rank)} · BR ${esc(e.node.br)}${
        !e.extra && e.node._kind === "optional" ? " · optional" : ""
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
      info.textContent = "keine Ziele";
      planEl.innerHTML =
        '<p class="plan-empty">Keine Ziele ausgewählt – Pin, Rechtsklick oder die Auswahl oben fügt Ziele hinzu.</p>';
      return;
    }

    if (!res || res.error) {
      info.textContent = "";
      planEl.innerHTML = `<p class="plan-empty">${
        res && res.error === "no-plan" ? "Für diese Ziele wurde kein gültiger Plan gefunden." : "Kein Plan verfügbar."
      }</p>`;
      return;
    }

    if (res.alreadyOwned || !res.plan.length) {
      info.textContent = "0 RP · 0 SL";
      planEl.innerHTML = `<div class="plan-success"><b>${
        targets.length === 1 ? "Ziel bereits im Besitz." : "Alle Ziele bereits im Besitz."
      }</b><span>Kein Restplan nötig – 0 RP / 0 SL.</span></div>`;
      return;
    }

    const sl = res.total.sl + (ui.crew ? res.total.train : 0);
    const extras = res.plan.filter((e) => e.extra);
    const regular = res.plan.filter((e) => !e.extra);
    info.textContent = `${res.plan.length} Fahrzeug${res.plan.length === 1 ? "" : "e"} · ${fmt(
      res.total.rp
    )} RP · ${fmt(sl)} SL${res.total.ge ? ` · ${fmt(res.total.ge)} GE` : ""} · ${
      targets.length
    } Ziel${targets.length === 1 ? "" : "e"}${
      offPlan.length ? ` · ${offPlan.length} außerhalb des Plans` : ""
    }`;

    const lines = [...new Set(core.segments.map((s) => s.line))].sort((a, b) => a - b);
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
          return `<div class="plan-rank"><div class="plan-rank-label">Rang ${core.roman(rank)} <span>${list.length}</span></div>${list
            .map((e) => planRow(e, core))
            .join("")}</div>`;
        })
        .join("");
      const name = lineName(line);
      groups.push(`<div class="plan-line">
        <div class="plan-line-head"><span><b>Linie ${line + 1}</b>${name ? ` · ${esc(name)}` : ""}</span><span>${entries.length} Fahrzeuge · ${fmt(lineRp)} RP · ${fmt(lineSl)} SL</span></div>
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
        <div class="plan-line-head"><span><b>Premium · Event · Staffel</b> · Direktkauf ohne RP und ohne Gate</span><span>${extras.length} Fahrzeuge${
          ge ? ` · ${fmt(ge)} GE` : ""
        }${slExtra ? ` · ${fmt(slExtra)} SL` : ""}${unknown ? ` · ${unknown} ohne Preisangabe` : ""}</span></div>
        <div class="plan-rank">${extras.map((e) => planRow(e, core)).join("")}</div>
      </div>`);
    }
    const offPlanGate = offPlan
      .filter((entry) => entry.gateUseful)
      .sort((a, b) => a.rank - b.rank || String(a.id).localeCompare(String(b.id)));
    const offPlanOther = offPlan
      .filter((entry) => !entry.gateUseful)
      .sort((a, b) => a.rank - b.rank || String(a.id).localeCompare(String(b.id)));
    const names = (list) =>
      list
        .slice(0, 8)
        .map((entry) => esc(core.byId.get(entry.id)?.name || entry.id))
        .join(", ") + (list.length > 8 ? ` … +${list.length - 8}` : "");
    const notes = [];
    if (offPlanGate.length) {
      notes.push(`Zählt für Gates (Besitz): ${names(offPlanGate)}`);
    }
    if (offPlanOther.length) {
      notes.push(`Nicht im Restplan (Besitz/Forschung): ${names(offPlanOther)}`);
    }
    const footer = notes.length
      ? `<p class="plan-offplan-note">${notes.join("<br>")}</p>`
      : "";
    planEl.innerHTML = (groups.join("") || '<p class="plan-empty">Kein Restplan.</p>') + footer;
  }

  function renderAll() {
    const core = activeCore();
    if (!core) return;
    const targetIds = activeTargetIds();
    const status = treeStatus(core);
    const res = core.solveMany(status, targetIds, activeObjective());
    const planInfo = window.WTTreeCore.planCardInfo(res, targetIds, status, core.byId);
    ui.lastResult = res;
    renderTree(res, planInfo);
    const searchCount = $("#searchCount");
    if (searchCount && !ui.search.trim()) {
      searchCount.textContent = `${core.nodes.filter((n) => !n._extra).length} researchable · ${core.extras.length} Extras`;
    }
    renderSummary(res, planInfo);
    renderEstimate(res);
    renderTargetBar(res);
    renderGates(res);
    renderPlan(res, planInfo);
    applySearch();
    updateObjectiveButtons();
    const crew = $("#crew");
    if (crew) crew.checked = ui.crew;
    const sel = $("#targetSelect");
    if (sel) sel.value = "";
    updateTreeChrome();
    renderSpentLine();
    const spentModal = $("#spentModal");
    if (spentModal && spentModal.open) renderSpentTable();
  }

  function switchTree(nation, type) {
    if (!dataFor(treeKey(nation, type))) return;
    const nextKey = treeKey(nation, type);
    if (nextKey === activeKey()) return;
    ui.nation = nation;
    ui.type = type;
    ui.search = "";
    const search = $("#search");
    if (search) search.value = "";
    ensureTarget(nextKey);
    ui.objective = activeObjective();
    buildNationTabs();
    buildTypeButtons();
    buildFilterButtons();
    buildTargetSelect();
    renderAll();
    const core = activeCore();
    const targets = activeTargetIds()
      .map((id) => core.byId.get(id))
      .filter(Boolean);
    const targetText = !targets.length
      ? "keine Ziele"
      : targets.length === 1
        ? `Ziel ${targets[0].name}`
        : `${targets.length} Ziele: ${targets.map((target) => target.name).join(", ")}`;
    toast(`${NATION_LABELS[nation]} · ${TYPE_LABELS[type]} geladen · ${targetText}.`, "info");
    saveState();
  }

  function cycleNode(id) {
    const core = activeCore();
    const n = core && core.byId.get(id);
    if (!n) return;
    const cur = ui.status[id] || 0;
    const next = (cur + 1) % 3;
    const res = core.applyStatus(treeStatus(core), id, next);
    replaceTreeStatus(core, res.status);

    const dep = res.removed.filter((x) => x !== id);
    if (next === 0) {
      const targetIds = activeTargetIds();
      const targetAffected = dep.some((x) => targetIds.includes(x)) || targetIds.includes(id);
      let msg = `${n.name} → offen.`;
      if (dep.length) msg += ` ${dep.length} abhängige${dep.length === 1 ? "r" : ""} Knoten entfernt.`;
      if (targetAffected) msg += " Mindestens ein Ziel ist jetzt offen.";
      toast(msg, dep.length ? "warn" : "info");
    } else if (n._extra) {
      const price = window.WTTreeCore.priceText(n);
      toast(
        `${n.name} → ${STATUS[next]}. ${KIND_LABELS[n.kind] || n.kind} · ${price} · ohne RP / Vorstufe / Rank-Gate.`,
        next === 2 ? "buy" : "research"
      );
    } else {
      let msg = `${n.name} → ${STATUS[next]}.`;
      if (res.raised.length) {
        const names = res.raised
          .slice(0, 3)
          .map((x) => core.byId.get(x)?.name)
          .filter(Boolean);
        msg += ` ${res.raised.length} Vorgänger automatisch markiert${
          names.length ? ` (${names.join(", ")}${res.raised.length > 3 ? " …" : ""})` : ""
        }.`;
      }
      toast(msg, next === 2 ? "buy" : "research");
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
      entry.ids.splice(index, 1);
      toast(`Ziel entfernt: ${name}${entry.ids.length ? ` · ${entry.ids.length} verbleibend` : " · keine Ziele"}.`, "info");
    } else {
      if (entry.ids.length >= MAX_TARGETS_PER_TREE) {
        toast(`Maximal ${MAX_TARGETS_PER_TREE} Ziele pro Baum.`, "warn");
        return;
      }
      if (totalTargetCount() >= MAX_TOTAL_TARGETS) {
        toast(`Maximal ${MAX_TOTAL_TARGETS} Ziele pro Profil.`, "warn");
        return;
      }
      entry.ids.push(id);
      toast(`Ziel hinzugefügt: ${name} · ${entry.ids.length} Ziel${entry.ids.length === 1 ? "" : "e"}.`, "info");
    }
    saveState();
    renderAll();
    buildTargetSelect();
  }

  function setObjective(objective) {
    if (objective !== "rp" && objective !== "sl") return;
    const key = activeKey();
    ensureTarget(key);
    if (ui.targets[key].o === objective) return;
    ui.targets[key].o = objective;
    ui.objective = objective;
    updateObjectiveButtons();
    saveState();
    renderAll();
  }

  function resetActiveTree() {
    const core = activeCore();
    const key = activeKey();
    if (!core) return;
    for (const id of [...core.byId.keys()]) delete ui.status[id];
    ui.targets[key] = { ids: [], o: "rp" };
    ui.objective = "rp";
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
    toast("Aktiver Baum zurückgesetzt: nichts im Besitz, keine Ziele, Min. RP.", "info");
  }

  async function copyShareLink() {
    const enc = encodePayload();
    const url = `${location.href.split("#")[0]}#s=${enc}`;
    try {
      history.replaceState(null, "", `#s=${enc}`);
    } catch (err) {
      try {
        location.hash = `s=${enc}`;
      } catch (err2) {
        /* ignore */
      }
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
    toast(
      ok ? "Share-Link kopiert." : "Share-Link steht in der Adresszeile – bitte manuell kopieren.",
      ok ? "info" : "warn"
    );
  }

  function profileMeta(id) {
    return (
      ui.profiles.find((profile) => profile.id === id) || {
        id,
        name: id === DEFAULT_PROFILE_ID ? "default" : id,
        isDefault: id === DEFAULT_PROFILE_ID,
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
      manage.title = `Aktives Profil: ${ui.profileName} · Profile verwalten`;
    }
    renderProfileList();
  }

  function renderProfileList() {
    const list = $("#profileList");
    if (!list) return;
    if (!ui.profiles.length) {
      list.innerHTML = '<p class="profile-message">Keine Profile geladen.</p>';
      return;
    }
    list.innerHTML = ui.profiles
      .map((profile) => {
        const active = profile.id === ui.profileId;
        const isDefault = profile.id === DEFAULT_PROFILE_ID;
        return `<div class="profile-row${active ? " is-active" : ""}">
          <button class="profile-switch" type="button" data-profile-switch="${esc(profile.id)}" title="Zu ${esc(
            profile.name
          )} wechseln">
            ${esc(profile.name)}<small>${esc(profile.id)}${isDefault ? " · nicht löschbar" : ""}</small>
          </button>
          ${active ? '<span class="profile-active-tag">aktiv</span>' : ""}
          <button class="btn ghost profile-delete" type="button" data-profile-delete="${esc(
            profile.id
          )}" ${isDefault ? "disabled" : ""} title="${
            isDefault ? "default bleibt erhalten" : "Profil löschen"
          }">Löschen</button>
        </div>`;
      })
      .join("");
  }

  function openProfileModal() {
    const modal = $("#profileModal");
    if (!modal) return;
    setProfileMessage("");
    const input = $("#profileNameInput");
    if (input) {
      input.value = "";
      input.placeholder = `z. B. ${ui.profileName}`;
    }
    renderProfileList();
    if (typeof modal.showModal === "function") {
      if (!modal.open) modal.showModal();
    } else {
      modal.setAttribute("open", "");
    }
  }

  function closeProfileModal() {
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

  function applyProfileLoaded(loaded, announce) {
    let applied = false;
    if (loaded && loaded.payload) {
      applied = applyPayload(loaded.payload);
      if (applied && announce) {
        pushLog("Zustand aus lokalem Speicher geladen.", "info");
      }
    }
    if (!applied) {
      ui.status = {};
      ui.targets = {};
      ui.objective = "rp";
      ui.crew = false;
      if (!dataFor(activeKey())) {
        const parts = splitKey(DEFAULT_TREE) || { nation: "sweden", type: "aviation" };
        ui.nation = parts.nation;
        ui.type = parts.type;
      }
      ensureTarget(activeKey());
      ui.objective = activeObjective();
    }
    buildNationTabs();
    buildTypeButtons();
    buildFilterButtons();
    buildTargetSelect();
    const crew = $("#crew");
    if (crew) crew.checked = ui.crew;
    ProgressStore.writeLocal(ui.profileId, payload());
    renderAll();
    return applied;
  }

  async function switchProfile(id, force) {
    if (!id || id === ui.profileId || (ui.profileBusy && !force)) return;
    const wasBusy = ui.profileBusy;
    ui.profileBusy = true;
    try {
      await ProgressStore.flushNow();
      clearHash();
      ui.profileId = id;
      ProgressStore.setActiveProfile(id);
      const meta = profileMeta(id);
      ui.profileName = meta.name;
      const loaded = await ProgressStore.load();
      applyProfileLoaded(loaded, true);
      buildProfileChrome();
      renderProfileList();
      toast(`Profil gewechselt: ${ui.profileName}.`, "info");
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
    const name = input ? input.value.trim() : "";
    if (!name) throw new Error("Bitte einen Profilnamen eingeben.");
    if (name.length > 64) throw new Error("Profilname darf höchstens 64 Zeichen haben.");
    return name;
  }

  async function handleCreateProfile() {
    if (ui.profileBusy) return;
    let name;
    try {
      name = profileNameFromInput();
    } catch (err) {
      setProfileMessage(err.message, "error");
      return;
    }
    ui.profileBusy = true;
    try {
      const profile = await createProfile(name);
      const input = $("#profileNameInput");
      if (input) input.value = "";
      await refreshProfiles();
      setProfileMessage(`Profil „${profile.name}“ angelegt.`, "ok");
      await switchProfile(profile.id, true);
      setProfileMessage(`Profil „${profile.name}“ angelegt und aktiv.`, "ok");
    } catch (err) {
      setProfileMessage(err.message || "Profil konnte nicht angelegt werden.", "error");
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
      setProfileMessage(err.message, "error");
      return;
    }
    ui.profileBusy = true;
    try {
      const profile = await renameProfile(ui.profileId, name);
      ui.profileName = profile.name;
      await refreshProfiles();
      const input = $("#profileNameInput");
      if (input) input.value = profile.name;
      setProfileMessage(`Profil umbenannt: „${profile.name}“.`, "ok");
      toast(`Profil umbenannt: ${profile.name}.`, "info");
    } catch (err) {
      setProfileMessage(err.message || "Profil konnte nicht umbenannt werden.", "error");
    } finally {
      ui.profileBusy = false;
    }
  }

  async function handleDeleteProfile(id) {
    if (ui.profileBusy || id === DEFAULT_PROFILE_ID) return;
    const meta = profileMeta(id);
    if (!window.confirm(`Profil „${meta.name}“ mit allen Fortschritten löschen?`)) return;
    ui.profileBusy = true;
    try {
      const wasActive = id === ui.profileId;
      if (wasActive) {
        // Leave the profile before deleting it so no pending save can recreate it.
        await switchProfile(DEFAULT_PROFILE_ID, true);
      }
      await deleteProfile(id);
      await refreshProfiles();
      setProfileMessage(`Profil „${meta.name}“ gelöscht.`, "ok");
      toast(`Profil gelöscht: ${meta.name}.`, "warn");
    } catch (err) {
      setProfileMessage(err.message || "Profil konnte nicht gelöscht werden.", "error");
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
    setProfileMessage(`Aktives Profil „${ui.profileName}“ exportiert.`, "ok");
  }

  async function exportAllProfiles() {
    if (ui.profileBusy) return;
    ui.profileBusy = true;
    try {
      const profiles = await ProgressStore.loadProfiles();
      ui.profiles = profiles;
      const items = [];
      for (const profile of profiles) {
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
      setProfileMessage(`Alle ${items.length} Profile exportiert.`, "ok");
    } catch (err) {
      setProfileMessage(err.message || "Profile konnten nicht exportiert werden.", "error");
    } finally {
      ui.profileBusy = false;
    }
  }

  function uniqueProfileName(base, taken) {
    const fallback = String(base || "Import").trim().slice(0, 64) || "Import";
    const names = new Set(taken.map((name) => name.toLowerCase()));
    let candidate = fallback;
    let suffix = 2;
    while (names.has(candidate.toLowerCase())) {
      const marker = suffix === 2 ? " (Import)" : ` (Import ${suffix})`;
      const room = Math.max(0, 64 - marker.length);
      candidate = `${fallback.slice(0, room).trimEnd()}${marker}`;
      suffix += 1;
    }
    return candidate;
  }

  function validateImportedProgress(raw, fallbackName) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("Profil import: Objekt erwartet.");
    }
    const source = raw.profile && typeof raw.profile === "object" ? raw.profile : raw;
    const name =
      (typeof raw.name === "string" && raw.name.trim()) ||
      (typeof source.name === "string" && source.name.trim()) ||
      fallbackName ||
      "Import";
    if (name.length > 64) throw new Error("Profil import: Name zu lang (max. 64).");

    const cleanIds = (value) => {
      const out = [];
      if (!Array.isArray(value)) return out;
      for (const id of value) {
        if (typeof id !== "string" || !allNodeIds.has(id) || out.includes(id)) continue;
        out.push(id);
        if (out.length >= 10000) break;
      }
      return out;
    };
    if (source.owned != null && !Array.isArray(source.owned)) {
      throw new Error("Profil import: owned muss ein Array sein.");
    }
    if (source.researched != null && !Array.isArray(source.researched)) {
      throw new Error("Profil import: researched muss ein Array sein.");
    }
    if (
      (Array.isArray(source.owned) && source.owned.some((id) => typeof id !== "string")) ||
      (Array.isArray(source.researched) && source.researched.some((id) => typeof id !== "string"))
    ) {
      throw new Error("Profil import: owned/researched dürfen nur Strings enthalten.");
    }
    if (source.targets != null) {
      if (typeof source.targets !== "object" || Array.isArray(source.targets)) {
        throw new Error("Profil import: targets muss ein Objekt sein.");
      }
      for (const [key, value] of Object.entries(source.targets)) {
        if (!value || (typeof value !== "object" && !Array.isArray(value))) {
          throw new Error(`Profil import: Ziel für ${key} ist kein Objekt.`);
        }
        if (Array.isArray(value)) {
          if (value.some((id) => typeof id !== "string")) {
            throw new Error(`Profil import: Zielliste für ${key} enthält Nicht-Strings.`);
          }
          continue;
        }
        for (const field of ["targetIds", "ids"]) {
          if (field in value && value[field] != null && !Array.isArray(value[field])) {
            throw new Error(`Profil import: ${key}.${field} muss ein Array sein.`);
          }
          if (Array.isArray(value[field]) && value[field].some((id) => typeof id !== "string")) {
            throw new Error(`Profil import: ${key}.${field} enthält Nicht-Strings.`);
          }
        }
        if (value.targetId != null && typeof value.targetId !== "string") {
          throw new Error(`Profil import: ${key}.targetId muss ein String sein.`);
        }
      }
    }
    if (source.targetIds != null && !Array.isArray(source.targetIds)) {
      throw new Error("Profil import: targetIds muss ein Array sein.");
    }
    const owned = cleanIds(source.owned);
    const researched = cleanIds(source.researched).filter((id) => !owned.includes(id));

    const targets = {};
    const extracted = window.WTTreeCore.payloadTargets(source);
    for (const [key, value] of Object.entries(extracted)) {
      if (!splitKey(key) || !dataFor(key)) continue;
      targets[key] = {
        ids: normalizeTargetIds(value.ids, key),
        o: value.objective === "sl" ? "sl" : "rp",
      };
    }
    const importedTargetTotal = Object.values(targets).reduce(
      (sum, target) => sum + target.ids.length,
      0
    );
    if (importedTargetTotal > MAX_TOTAL_TARGETS) {
      throw new Error(`Profil import: zu viele Ziele (max. ${MAX_TOTAL_TARGETS}).`);
    }

    const status = {};
    for (const id of owned) status[id] = 2;
    for (const id of researched) if (!status[id]) status[id] = 1;
    const trees = {};
    for (const [key, value] of Object.entries(targets)) {
      trees[key] = { ids: value.ids, t: value.ids[0] || "", o: value.o };
    }
    let tree = DEFAULT_TREE;
    if (!trees[DEFAULT_TREE]) {
      const first = Object.keys(trees)[0];
      if (first) tree = first;
    }
    const active = trees[tree] || { ids: [], t: "", o: "rp" };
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

  async function importProfileData(data) {
    const items =
      data && data.format === "wt-tree-profiles" && Array.isArray(data.profiles)
        ? data.profiles
        : Array.isArray(data && data.profiles)
          ? data.profiles
          : [data];
    if (!items.length) throw new Error("Profil import: keine Profile in der Datei.");
    if (items.length > 50) throw new Error("Profil import: zu viele Profile (max. 50).");
    if (ui.profiles.length + items.length > 50) {
      throw new Error("Profil import: maximal 50 Profile insgesamt.");
    }
    const takenNames = ui.profiles.map((profile) => profile.name);
    let last = null;
    const summaries = [];
    for (const item of items) {
      const raw =
        item && item.progress && typeof item.progress === "object"
          ? { ...item, ...item.progress }
          : item;
      const fallbackName =
        (item && typeof item.name === "string" && item.name) ||
        (raw && typeof raw.name === "string" && raw.name) ||
        "Import";
      const imported = validateImportedProgress(raw, fallbackName);
      const name = uniqueProfileName(imported.name, takenNames);
      takenNames.push(name);
      const profile = await createProfile(name);
      ProgressStore.writeLocal(profile.id, imported.payload);
      last = { profile, imported };
      summaries.push(
        `${name}: ${imported.counts.owned} gekauft, ${imported.counts.researched} erforscht, ${imported.counts.targets} Ziele`
      );
    }
    await refreshProfiles();
    if (last) {
      await switchProfile(last.profile.id, true);
      ui.avgRp = last.imported.avgRp;
      ui.avgSl = last.imported.avgSl;
      ui.crew = last.imported.crew;
      applyEstimateInputs();
      saveEstimate();
      renderAll();
    }
    setProfileMessage(`Importiert: ${summaries.join(" · ")}`, "ok");
    toast(`Profil importiert: ${last ? last.profile.name : "–"}.`, "info");
  }

  async function handleImportFile(file) {
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      setProfileMessage("Profil import: Datei ist größer als 1 MiB.", "error");
      return;
    }
    if (ui.profileBusy) return;
    ui.profileBusy = true;
    try {
      const text = await file.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch (err) {
        throw new Error("Profil import: ungültiges JSON.");
      }
      await importProfileData(data);
    } catch (err) {
      setProfileMessage(err.message || "Profil import fehlgeschlagen.", "error");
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
    }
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

  function bind() {
    const nationTabs = $("#nationTabs");
    if (nationTabs) {
      nationTabs.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-nation]");
        if (!btn || btn.disabled) return;
        switchTree(btn.dataset.nation, ui.type);
      });
    }

    const typeButtons = $("#typeButtons");
    if (typeButtons) {
      typeButtons.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-type]");
        if (!btn || btn.disabled) return;
        switchTree(ui.nation, btn.dataset.type);
      });
    }

    const grid = $("#treeGrid");
    if (grid) {
      grid.addEventListener("click", (e) => {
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

      grid.addEventListener("contextmenu", (e) => {
        const wrap = e.target.closest(".node-wrap");
        if (!wrap) return;
        e.preventDefault();
        toggleTarget(wrap.dataset.id);
      });

      grid.addEventListener("keydown", (e) => {
        const card = e.target.closest(".node");
        if (!card) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          cycleNode(card.dataset.id);
        } else if (e.key === "p" || e.key === "P") {
          e.preventDefault();
          toggleTarget(card.dataset.id);
        }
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

    const extrasPanel = $("#extrasPanel");
    if (extrasPanel) {
      extrasPanel.addEventListener("click", (e) => {
        const chip = e.target.closest(".extra-chip");
        if (!chip) return;
        cycleNode(chip.dataset.id);
      });
      extrasPanel.addEventListener("contextmenu", (e) => {
        const chip = e.target.closest(".extra-chip");
        if (!chip) return;
        e.preventDefault();
        toggleTarget(chip.dataset.id);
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
          toast(`${activeCore().byId.get(id)?.name || id} ist bereits Ziel.`, "info");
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
        ui.crew = crew.checked;
        saveState();
        renderAll();
      });
    }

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

    bindProfileUI();
  }

  async function boot() {
    buildNationTabs();
    buildTypeButtons();
    buildFilterButtons();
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
    ui.profileName = profileMeta(ui.profileId).name;
    buildProfileChrome();

    const hashPayload = readHashPayload();
    const loaded = await ProgressStore.load();
    let applied = false;

    if (hashPayload) {
      applied = applyPayload(hashPayload);
      if (applied) {
        bootNote = "Zustand aus Share-Link geladen.";
        ProgressStore.queueSave(payload());
      }
    } else if (loaded.payload) {
      applied = applyPayload(loaded.payload);
      if (applied) {
        pushLog("Zustand aus lokalem Speicher geladen.", "info");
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
      ui.objective = activeObjective();
    }

    buildNationTabs();
    buildTypeButtons();
    buildFilterButtons();
    buildTargetSelect();
    buildProfileChrome();
    ProgressStore.writeLocal(ui.profileId, payload());
    const crew = $("#crew");
    if (crew) crew.checked = ui.crew;
    renderAll();
    loadUpdateStatus();
    if (!applied) {
      const targets = activeTargetIds()
        .map((id) => activeCore().byId.get(id))
        .filter(Boolean);
      const targetText = targets.length
        ? `Ziel ${targets.map((target) => target.name).join(", ")}`
        : "keine Ziele";
      pushLog(`Start: nichts im Besitz, ${targetText}, Min. RP.`, "info");
    }
    if (bootNote) toast(bootNote, "info");
    ui.booted = true;
  }

  boot();
})();
