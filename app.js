/* War Thunder Wiki-Filter — offline UI */
(() => {
  "use strict";

  const UNITS = window.WT_UNITS || [];
  const DATA_DATE = "2026-11-24";

  const NATION_CODE = {
    USA: "US", Germany: "DE", USSR: "SU", "Great Britain": "UK",
    Japan: "JP", China: "CN", Italy: "IT", France: "FR",
    Sweden: "SE", Israel: "IL",
  };
  const NATIONS = ["USA", "Germany", "USSR", "Great Britain", "Japan", "China", "Italy", "France", "Sweden", "Israel"];
  const RANKS = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX"];
  const STATUS = { 0: "Forschungsbaum", 1: "Premium", 2: "Staffel" };
  const CATEGORY = { aviation: "Flugzeug", helicopter: "Helikopter" };
  const FEATURE_LABEL = {
    maws: "MAWS", esa: "ESA-Radar", aesa: "AESA", pesa: "PESA",
    radar: "Radar", tws: "TWS", iff: "IFF", irst: "IRST", tv: "TV",
    rwr: "RWR", rwrLaunch: "RWR Launch", rwrTrack: "RWR Track", rwrIff: "RWR IFF",
    hmd: "HMD", lws: "LWS", ircm: "IRCM", thermal: "Thermal",
    nvd: "Nachtsicht", ballistic: "Ballistic Computer", vtol: "VTOL",
    flares: "Flares/Chaff", chaffOnly: "nur Chaff",
    arrestor: "Landehaken", drogue: "Bremsschirm", fuel: "Fuel Dumping",
    swing: "Schwenkflügel", voice: "Sprachwarnung", boosters: "Boosters",
    sarh: "SARH", arh: "ARH", ir: "IR", tvGuided: "TV", laser: "Laser",
    gps: "GPS", arm: "ARM",
  };

  const state = {
    q: "",
    nations: new Set(),
    category: "all",
    rankMin: 1,
    rankMax: 9,
    brMin: 0,
    brMax: 15,
    role: "all",
    status: "all",
    feats: new Set(),
    either: false,
    sortKey: "br",
    sortDir: "desc",
  };

  const $ = (sel) => document.querySelector(sel);
  const norm = (s) => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const brNum = (v) => {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : 0;
  };
  const roman = (n) => RANKS[n - 1] || String(n);
  const fmtBR = (v) => (!v || v === "—" ? "–" : v);

  /* ---------------- init controls ---------------- */

  function buildNations() {
    const box = $("#nations");
    const counts = {};
    for (const u of UNITS) counts[u.nation] = (counts[u.nation] || 0) + 1;
    box.innerHTML = "";
    for (const nation of NATIONS) {
      const b = document.createElement("button");
      b.className = "chip";
      b.dataset.nation = nation;
      b.setAttribute("aria-pressed", "false");
      b.innerHTML = `${NATION_CODE[nation]} ${nation}<span class="n">${counts[nation] || 0}</span>`;
      box.appendChild(b);
    }
  }

  function buildFeatureCounts() {
    const countFor = (f) => {
      if (f === "maws") return UNITS.filter((u) => u.maws).length;
      if (f === "esa") return UNITS.filter((u) => u.esa).length;
      if (f === "aesa") return UNITS.filter((u) => u.esa === "AESA").length;
      if (f === "pesa") return UNITS.filter((u) => u.esa === "PESA").length;
      if (f === "rwr") return UNITS.filter((u) => u.rwr).length;
      return UNITS.filter((u) => u[f]).length;
    };
    document.querySelectorAll("#features .chip").forEach((b) => {
      const n = countFor(b.dataset.feat);
      if (n) b.insertAdjacentHTML("beforeend", `<span class="n">${n}</span>`);
    });
    const cats = {
      all: UNITS.length,
      aviation: UNITS.filter((u) => u.category === "aviation").length,
      helicopter: UNITS.filter((u) => u.category === "helicopter").length,
    };
    document.querySelectorAll("#category .chip").forEach((b) => {
      b.insertAdjacentHTML("beforeend", `<span class="n">${cats[b.dataset.cat]}</span>`);
    });
  }

  function buildRanks() {
    const min = $("#rankMin");
    const max = $("#rankMax");
    min.innerHTML = "";
    max.innerHTML = "";
    RANKS.forEach((r, i) => {
      const n = i + 1;
      min.insertAdjacentHTML("beforeend", `<option value="${n}">${r}</option>`);
      max.insertAdjacentHTML("beforeend", `<option value="${n}">${r}</option>`);
    });
    min.value = "1";
    max.value = "9";
  }

  function buildRoles() {
    const roles = [...new Set(UNITS.map((u) => u.role).filter(Boolean))].sort((a, b) => a.localeCompare(b, "de"));
    const sel = $("#role");
    sel.innerHTML = `<option value="all">Alle Rollen</option>`;
    for (const r of roles) sel.insertAdjacentHTML("beforeend", `<option value="${r}">${r}</option>`);
  }

  /* ---------------- filtering ---------------- */

  function matches(u) {
    if (state.nations.size && !state.nations.has(u.nation)) return false;
    if (state.category !== "all" && u.category !== state.category) return false;
    if (u.rank < state.rankMin || u.rank > state.rankMax) return false;

    const br = brNum(u.br[1]);
    if (br < state.brMin || br > state.brMax) return false;

    if (state.role !== "all" && u.role !== state.role) return false;
    if (state.status !== "all" && String(u.premium) !== state.status) return false;
    if (state.either && !(u.maws || u.esa)) return false;

    for (const f of state.feats) {
      if (f === "esa" && !u.esa) return false;
      else if (f === "aesa" && u.esa !== "AESA") return false;
      else if (f === "pesa" && u.esa !== "PESA") return false;
      else if (f === "maws" && !u.maws) return false;
      else if (f === "rwr" && !u.rwr) return false;
      else if (!["esa", "aesa", "pesa", "maws", "rwr"].includes(f) && !u[f]) return false;
    }

    if (state.q) {
      const hay = norm([u.name, u.nation, u.role, u.radarModel, u.rwr].join(" "));
      if (!hay.includes(state.q)) return false;
    }
    return true;
  }

  function sortUnits(list) {
    const dir = state.sortDir === "asc" ? 1 : -1;
    const key = state.sortKey;
    return list.sort((a, b) => {
      let cmp = 0;
      if (key === "name") cmp = a.name.localeCompare(b.name, "de");
      else if (key === "nation") cmp = a.nation.localeCompare(b.nation, "de") || a.name.localeCompare(b.name, "de");
      else if (key === "rank") cmp = a.rank - b.rank || a.name.localeCompare(b.name, "de");
      else if (key === "br") cmp = brNum(a.br[1]) - brNum(b.br[1]) || a.name.localeCompare(b.name, "de");
      return cmp * dir;
    });
  }

  /* ---------------- rendering ---------------- */

  function mawsCell(u) {
    if (!u.maws) return `<span class="b-none">–</span>`;
    const title = u.mawMod ? ' title="MAW ist (auch) als Modul verfügbar"' : "";
    return `<span class="badge b-maws"${title}>MAWS</span>`;
  }

  function esaCell(u) {
    if (!u.esa) return `<span class="b-none">–</span>`;
    const cls = u.esa === "AESA" ? "b-aesa" : u.esa === "PESA" ? "b-pesa" : "b-aesa";
    return `<span class="badge ${cls}">${u.esa}</span>`;
  }

  function rwrCell(u) {
    if (!u.rwr) return `<span class="b-none">–</span>`;
    return `<span class="badge b-rwr" title="${escapeAttr(u.rwr)}">RWR</span>`;
  }

  function systemCell(u) {
    const list = [];
    if (u.sarh) list.push(["SARH", "b-maws"]);
    if (u.arh) list.push(["ARH", "b-aesa"]);
    if (u.arm) list.push(["ARM", "b-pesa"]);
    if (u.irst) list.push(["IRST", "b-sensor"]);
    if (u.tv) list.push(["TV", "b-sensor"]);
    if (u.tws) list.push(["TWS", "b-sensor"]);
    if (u.iff) list.push(["IFF", "b-sensor"]);
    if (u.nvd) list.push(["NV", "b-air"]);
    if (u.arrestor) list.push(["Hook", "b-air"]);
    if (u.drogue) list.push(["Chute", "b-air"]);
    if (u.swing) list.push(["Swing", "b-air"]);
    if (u.vtol) list.push(["VTOL", "b-air"]);
    if (u.fuel) list.push(["Fuel", "b-air"]);
    if (u.voice) list.push(["Voice", "b-air"]);
    if (u.boosters) list.push(["RATO", "b-air"]);
    if (u.chaffOnly) list.push(["Chaff", "b-air"]);
    if (!list.length) return `<span class="b-none">–</span>`;
    const shown = list.slice(0, 3).map(([t, c]) => `<span class="badge ${c}">${t}</span>`).join("");
    const rest = list.slice(3).map(([t]) => t);
    const more = rest.length
      ? `<span class="sysmore" title="${escapeAttr(rest.join(", "))}">+${rest.length}</span>`
      : "";
    return shown + more;
  }

  function rowHTML(u) {
    const radar = u.radarModel
      ? `${escapeHTML(u.radarModel)}`
      : `<span class="b-none">–</span>`;
    return `<tr tabindex="0" data-slug="${escapeAttr(u.slug)}">
      <td><span class="unitname">${escapeHTML(u.name)}</span><span class="unitsub">${CATEGORY[u.category] || ""}${u.premium ? ` · ${STATUS[u.premium]}` : ""}</span></td>
      <td class="nationcell"><span class="code">${NATION_CODE[u.nation] || "?"}</span>${escapeHTML(u.nation)}</td>
      <td class="num">${roman(u.rank)}</td>
      <td class="num" title="AB ${fmtBR(u.br[0])} · RB ${fmtBR(u.br[1])} · SB ${fmtBR(u.br[2])}">${fmtBR(u.br[1])}</td>
      <td class="rolecell">${escapeHTML(u.role || "–")}</td>
      <td class="radarcell" title="${escapeAttr(u.radarModel)}">${radar}</td>
      <td class="flagcol">${mawsCell(u)}</td>
      <td class="flagcol">${esaCell(u)}</td>
      <td class="flagcol">${rwrCell(u)}</td>
      <td class="syscell">${systemCell(u)}</td>
    </tr>`;
  }

  function render() {
    const filtered = sortUnits(UNITS.filter(matches));
    const body = $("#rows");
    const html = filtered.map(rowHTML).join("");
    body.innerHTML = html;
    $("#empty").hidden = filtered.length > 0;

    $("#count").textContent = filtered.length.toLocaleString("de-DE");
    $("#countLabel").textContent = filtered.length === 1 ? "Fahrzeug" : "Fahrzeuge";
    renderActive();
  }

  function renderActive() {
    const tags = [];
    const add = (label, kind, value) => tags.push({ label, kind, value });

    if (state.q) add(`Suche: ${$("#search").value.trim()}`, "q", "");
    for (const n of state.nations) add(n, "nation", n);
    if (state.category !== "all") add(state.category === "aviation" ? "Flugzeuge" : "Helikopter", "category", "");
    if (state.rankMin !== 1 || state.rankMax !== 9) add(`Rang ${roman(state.rankMin)}–${roman(state.rankMax)}`, "rank", "");
    if (state.brMin !== 0 || state.brMax !== 15) add(`BR ${state.brMin}–${state.brMax}`, "br", "");
    if (state.role !== "all") add(state.role, "role", "");
    if (state.status !== "all") add(STATUS[state.status], "status", "");
    if (state.either) add("MAWS oder ESA", "either", "");
    for (const f of state.feats) add(FEATURE_LABEL[f], "feat", f);

    $("#active").innerHTML = tags.length
      ? tags.map((t) => `<span class="tag">${escapeHTML(t.label)}<button data-remove="${t.kind}" data-value="${escapeAttr(t.value)}" aria-label="Filter entfernen">✕</button></span>`).join("")
      : `<span class="tag" style="color:var(--faint);border-color:transparent;background:none">Keine Filter aktiv</span>`;
  }

  /* ---------------- drawer ---------------- */

  let currentUnit = null;

  function openDrawer(u) {
    currentUnit = u;
    $("#dEyebrow").textContent = `${u.nation} · ${CATEGORY[u.category] || ""} · Rang ${roman(u.rank)}`;
    $("#dName").textContent = u.name;

    const defense = [];
    if (u.maws) defense.push(`<span class="badge b-maws">MAWS</span>`);
    if (u.esa) defense.push(`<span class="badge ${u.esa === "PESA" ? "b-pesa" : "b-aesa"}">${u.esa}</span>`);
    if (u.rwr) defense.push(`<span class="badge b-rwr">RWR</span>`);
    if (u.hmd) defense.push(`<span class="badge b-rwr">HMD</span>`);
    if (u.lws) defense.push(`<span class="badge b-rwr">LWS</span>`);
    if (u.ircm) defense.push(`<span class="badge b-rwr">IRCM</span>`);
    if (u.thermal) defense.push(`<span class="badge b-rwr">Thermal</span>`);
    if (u.ballistic) defense.push(`<span class="badge b-rwr">Ballistic Computer</span>`);
    if (u.flares) defense.push(`<span class="badge b-rwr">Flares/Chaff</span>`);
    if (u.chaffOnly) defense.push(`<span class="badge b-rwr">nur Chaff</span>`);
    if (!defense.length) defense.push(`<span class="b-none">Keine besonderen Schutzsysteme erfasst</span>`);

    const airframe = [];
    if (u.nvd) airframe.push(`<span class="badge b-air">Nachtsicht</span>`);
    if (u.arrestor) airframe.push(`<span class="badge b-air">Landehaken</span>`);
    if (u.drogue) airframe.push(`<span class="badge b-air">Bremsschirm</span>`);
    if (u.fuel) airframe.push(`<span class="badge b-air">Fuel Dumping</span>`);
    if (u.swing) airframe.push(`<span class="badge b-air">Schwenkflügel</span>`);
    if (u.vtol) airframe.push(`<span class="badge b-air">VTOL</span>`);
    if (u.voice) airframe.push(`<span class="badge b-air">Sprachwarnung</span>`);
    if (u.boosters) airframe.push(`<span class="badge b-air">Boosters</span>`);
    if (!airframe.length) airframe.push(`<span class="b-none">Keine weiteren Merkmale erfasst</span>`);

    const weaponGroups = {};
    for (const [name, guidance] of (u.weapons || [])) {
      const key = guidance || "—";
      (weaponGroups[key] ||= []).push(name);
    }
    const weaponRows = Object.entries(weaponGroups)
      .map(([guidance, names]) => `<div class="kv"><span class="k">${escapeHTML(guidance)}</span><span class="v">${names.map(escapeHTML).join("<br>")}</span></div>`)
      .join("") || `<div class="kv"><span class="k">Gelenkte Waffen</span><span class="v">keine erfasst</span></div>`;

    const radarRows = u.radar
      ? `<div class="kv"><span class="k">Radar</span><span class="v">${escapeHTML(u.radarModel)}</span></div>
         ${u.radarBand ? `<div class="kv"><span class="k">Frequenzband</span><span class="v">${escapeHTML(u.radarBand)}</span></div>` : ""}
         ${u.esa ? `<div class="kv"><span class="k">Radartyp</span><span class="v">${u.esa}</span></div>` : ""}`
      : `<div class="kv"><span class="k">Radar</span><span class="v">nicht vorhanden</span></div>`;
    const sensorRows = `
      ${u.tws ? `<div class="kv"><span class="k">TWS</span><span class="v">ja</span></div>` : ""}
      ${u.iff ? `<div class="kv"><span class="k">IFF</span><span class="v">ja</span></div>` : ""}
      ${u.irst || u.tv ? `<div class="kv"><span class="k">Optische Erfassung</span><span class="v">${[u.irst ? "IRST" : "", u.tv ? "TV" : ""].filter(Boolean).join(" / ")}</span></div>` : ""}
    `;

    const rwrRows = u.rwr
      ? `<div class="kv"><span class="k">RWR</span><span class="v">${escapeHTML(u.rwr)}</span></div>
         ${u.rwrBand ? `<div class="kv"><span class="k">Bänder</span><span class="v">${escapeHTML(u.rwrBand)}</span></div>` : ""}
         ${u.rwrRange ? `<div class="kv"><span class="k">Reichweite</span><span class="v">${escapeHTML(u.rwrRange)}</span></div>` : ""}
         ${u.rwrLaunch ? `<div class="kv"><span class="k">Startwarnung</span><span class="v">ja</span></div>` : ""}
         ${u.rwrTrack ? `<div class="kv"><span class="k">Ziellverfolgung</span><span class="v">ja</span></div>` : ""}
         ${u.rwrIff ? `<div class="kv"><span class="k">IFF</span><span class="v">ja</span></div>` : ""}`
      : `<div class="kv"><span class="k">RWR</span><span class="v">nicht vorhanden</span></div>`;

    $("#dBody").innerHTML = `
      <div class="dgrid">
        <div class="ditem"><span class="k">Rang</span><span class="v">${roman(u.rank)}</span></div>
        <div class="ditem"><span class="k">BR (RB)</span><span class="v">${fmtBR(u.br[1])}</span></div>
        <div class="ditem"><span class="k">BR (AB / SB)</span><span class="v">${fmtBR(u.br[0])} / ${fmtBR(u.br[2])}</span></div>
        <div class="ditem"><span class="k">Rolle</span><span class="v">${escapeHTML(u.role || "–")}</span></div>
        <div class="ditem"><span class="k">Status</span><span class="v">${STATUS[u.premium] || "–"}</span></div>
        <div class="ditem"><span class="k">Typ</span><span class="v">${CATEGORY[u.category] || "–"}</span></div>
      </div>

      <div class="dsec"><h3>Schutz &amp; Ausstattung</h3><div class="dbadges">${defense.join("")}</div></div>
      <div class="dsec"><h3>Radar &amp; Sensoren</h3>${radarRows}${sensorRows}</div>
      <div class="dsec"><h3>Radarwarnempfänger</h3>${rwrRows}</div>
      <div class="dsec"><h3>Gelenkte Bewaffnung</h3>${weaponRows}</div>
      <div class="dsec"><h3>Flugzeug &amp; Sonstiges</h3><div class="dbadges">${airframe.join("")}</div></div>

      <a class="wiki" href="https://wiki.warthunder.com/unit/${encodeURIComponent(u.slug)}" target="_blank" rel="noopener">
        Auf der War Thunder Wiki öffnen ↗
      </a>
      <p class="note">Angaben aus den Fahrzeugseiten der Wiki. MAWS = Missile Approach Warning System. ESA umfasst AESA und PESA; „TWS ESA“ ist das ingame Merkmal.</p>
    `;

    $("#drawer").inert = false;
    $("#drawer").classList.add("open");
    $("#drawer").setAttribute("aria-hidden", "false");
    $("#backdrop").hidden = false;
    document.body.style.overflow = "hidden";
    $("#dClose").focus({ preventScroll: true });
  }

  function closeDrawer() {
    currentUnit = null;
    $("#drawer").classList.remove("open");
    $("#drawer").setAttribute("aria-hidden", "true");
    $("#drawer").inert = true;
    $("#backdrop").hidden = true;
    document.body.style.overflow = "";
  }

  /* ---------------- CSV export ---------------- */

  function csvCell(value) {
    const text = String(value ?? "");
    return /[;"\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function yes(value) { return value ? "ja" : "nein"; }

  function exportCSV() {
    const rows = sortUnits(UNITS.filter(matches));
    const head = [
      "Name", "Nation", "Typ", "Rang", "BR AB", "BR RB", "BR SB", "Rolle", "Status",
      "Radar", "Radar-Band", "TWS", "IFF", "IRST", "TV", "ESA", "MAWS",
      "SARH", "ARH", "IR-Lenkwaffe", "TV-Lenkwaffe", "Laser", "GPS", "ARM", "SARH-Waffen",
      "RWR", "RWR-Band", "RWR-Reichweite", "RWR Launch", "RWR Track", "RWR IFF",
      "HMD", "LWS", "IRCM", "Thermal", "Nachtsicht", "Flares/Chaff", "nur Chaff",
      "Ballistic Computer", "VTOL", "Landehaken", "Bremsschirm", "Fuel Dumping",
      "Schwenkflügel", "Sprachwarnung", "Boosters", "Wiki",
    ];
    const lines = [head.join(";")];
    for (const u of rows) {
      lines.push([
        u.name, u.nation, CATEGORY[u.category] || "", roman(u.rank),
        fmtBR(u.br[0]), fmtBR(u.br[1]), fmtBR(u.br[2]), u.role || "", STATUS[u.premium] || "",
        u.radarModel || "", u.radarBand || "", yes(u.tws), yes(u.iff), yes(u.irst), yes(u.tv),
        u.esa || "", yes(u.maws),
        yes(u.sarh), yes(u.arh), yes(u.ir), yes(u.tvGuided), yes(u.laser), yes(u.gps), yes(u.arm),
        (u.sarhWeapons || []).join(", "),
        u.rwr || "", u.rwrBand || "", u.rwrRange || "",
        yes(u.rwrLaunch), yes(u.rwrTrack), yes(u.rwrIff),
        yes(u.hmd), yes(u.lws), yes(u.ircm), yes(u.thermal), yes(u.nvd),
        yes(u.flares), yes(u.chaffOnly), yes(u.ballistic), yes(u.vtol),
        yes(u.arrestor), yes(u.drogue), yes(u.fuel), yes(u.swing), yes(u.voice), yes(u.boosters),
        `https://wiki.warthunder.com/unit/${u.slug}`,
      ].map(csvCell).join(";"));
    }
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `warthunder-filter-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  /* ---------------- helpers ---------------- */

  function escapeHTML(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function escapeAttr(s) { return escapeHTML(s); }

  /* ---------------- events ---------------- */

  function syncControls() {
    document.querySelectorAll("#nations .chip").forEach((b) => {
      b.setAttribute("aria-pressed", String(state.nations.has(b.dataset.nation)));
    });
    document.querySelectorAll("#category .chip").forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset.cat === state.category));
    });
    document.querySelectorAll("#features .chip").forEach((b) => {
      b.setAttribute("aria-pressed", String(state.feats.has(b.dataset.feat)));
    });
    $("#rankMin").value = String(state.rankMin);
    $("#rankMax").value = String(state.rankMax);
    $("#brMin").value = String(state.brMin);
    $("#brMax").value = String(state.brMax);
    $("#role").value = state.role;
    $("#status").value = state.status;
    document.querySelectorAll("th.sortable").forEach((th) => {
      th.dataset.dir = th.dataset.sort === state.sortKey ? state.sortDir : "";
    });
  }

  function resetFilters() {
    state.q = "";
    $("#search").value = "";
    state.nations.clear();
    state.category = "all";
    state.rankMin = 1;
    state.rankMax = 9;
    state.brMin = 0;
    state.brMax = 15;
    state.role = "all";
    state.status = "all";
    state.feats.clear();
    state.either = false;
    syncControls();
  }

  function applyPreset(name) {
    resetFilters();
    if (name === "maws") state.feats.add("maws");
    else if (name === "esa") state.feats.add("esa");
    else if (name === "maws-or-esa") state.either = true;
    else if (name === "sarh") { state.feats.add("sarh"); state.sortKey = "br"; state.sortDir = "asc"; }
    else if (name === "aesa") state.feats.add("aesa");
    else if (name === "pesa") state.feats.add("pesa");
    else if (name === "maws-esa") { state.feats.add("maws"); state.feats.add("esa"); }
    else if (name === "heli") { state.category = "helicopter"; }
    else if (name === "top") { state.brMin = 12; }
    syncControls();
    render();
  }

  function bind() {
    let timer;
    $("#search").addEventListener("input", (e) => {
      clearTimeout(timer);
      timer = setTimeout(() => { state.q = norm(e.target.value.trim()); render(); }, 90);
    });

    $("#nations").addEventListener("click", (e) => {
      const b = e.target.closest("[data-nation]");
      if (!b) return;
      const n = b.dataset.nation;
      if (state.nations.has(n)) state.nations.delete(n); else state.nations.add(n);
      syncControls(); render();
    });

    $("#category").addEventListener("click", (e) => {
      const b = e.target.closest("[data-cat]");
      if (!b) return;
      state.category = b.dataset.cat;
      syncControls(); render();
    });

    $("#features").addEventListener("click", (e) => {
      const b = e.target.closest("[data-feat]");
      if (!b) return;
      const f = b.dataset.feat;
      if (state.feats.has(f)) state.feats.delete(f); else state.feats.add(f);
      syncControls(); render();
    });

    $("#rankMin").addEventListener("change", (e) => {
      state.rankMin = +e.target.value;
      if (state.rankMin > state.rankMax) { state.rankMax = state.rankMin; }
      syncControls(); render();
    });
    $("#rankMax").addEventListener("change", (e) => {
      state.rankMax = +e.target.value;
      if (state.rankMax < state.rankMin) { state.rankMin = state.rankMax; }
      syncControls(); render();
    });

    const brChange = () => {
      state.brMin = Math.max(0, Math.min(15, parseFloat($("#brMin").value) || 0));
      state.brMax = Math.max(0, Math.min(15, parseFloat($("#brMax").value) || 0));
      if (state.brMin > state.brMax) [state.brMin, state.brMax] = [state.brMax, state.brMin];
      syncControls(); render();
    };
    $("#brMin").addEventListener("change", brChange);
    $("#brMax").addEventListener("change", brChange);

    $("#role").addEventListener("change", (e) => { state.role = e.target.value; render(); });
    $("#status").addEventListener("change", (e) => { state.status = e.target.value; render(); });

    document.querySelectorAll(".presets [data-preset], .stat[data-preset]").forEach((b) => {
      b.addEventListener("click", () => applyPreset(b.dataset.preset));
    });

    $("#reset").addEventListener("click", () => { resetFilters(); render(); });
    $("#emptyReset").addEventListener("click", () => { resetFilters(); render(); });
    $("#export").addEventListener("click", exportCSV);

    document.querySelectorAll("th.sortable").forEach((th) => {
      th.addEventListener("click", () => {
        const key = th.dataset.sort;
        if (state.sortKey === key) state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
        else { state.sortKey = key; state.sortDir = key === "name" || key === "nation" ? "asc" : "desc"; }
        syncControls(); render();
      });
    });

    $("#active").addEventListener("click", (e) => {
      const b = e.target.closest("[data-remove]");
      if (!b) return;
      const kind = b.dataset.remove;
      const value = b.dataset.value;
      if (kind === "q") { state.q = ""; $("#search").value = ""; }
      else if (kind === "nation") state.nations.delete(value);
      else if (kind === "category") state.category = "all";
      else if (kind === "rank") { state.rankMin = 1; state.rankMax = 9; }
      else if (kind === "br") { state.brMin = 0; state.brMax = 15; }
      else if (kind === "role") state.role = "all";
      else if (kind === "status") state.status = "all";
      else if (kind === "either") state.either = false;
      else if (kind === "feat") state.feats.delete(value);
      syncControls(); render();
    });

    $("#rows").addEventListener("click", (e) => {
      const tr = e.target.closest("tr[data-slug]");
      if (!tr) return;
      const u = UNITS.find((x) => x.slug === tr.dataset.slug);
      if (u) openDrawer(u);
    });
    $("#rows").addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const tr = e.target.closest("tr[data-slug]");
      if (!tr) return;
      e.preventDefault();
      const u = UNITS.find((x) => x.slug === tr.dataset.slug);
      if (u) openDrawer(u);
    });

    $("#dClose").addEventListener("click", closeDrawer);
    $("#backdrop").addEventListener("click", closeDrawer);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && currentUnit) closeDrawer();
    });
  }

  /* ---------------- boot ---------------- */

  function boot() {
    buildNations();
    buildFeatureCounts();
    buildRanks();
    buildRoles();
    bind();
    syncControls();

    const maws = UNITS.filter((u) => u.maws).length;
    const esa = UNITS.filter((u) => u.esa).length;
    const airMaws = UNITS.filter((u) => u.maws && u.category === "aviation").length;
    const heliMaws = maws - airMaws;
    $("#statMaws").textContent = maws;
    $("#statMaws").parentElement.title = `${airMaws} Flugzeuge, ${heliMaws} Helikopter`;
    $("#statEsa").textContent = esa;
    $("#statEsa").parentElement.title = `${esa} Flugzeuge`;
    const sarh = UNITS.filter((u) => u.sarh).length;
    $("#statSarh").textContent = sarh;
    $("#statSarh").parentElement.title = `${UNITS.filter((u) => u.sarh && u.category === "aviation").length} Flugzeuge`;
    const either = UNITS.filter((u) => u.maws || u.esa).length;
    $("#statEither").textContent = either;
    $("#statEither").parentElement.title = `${UNITS.filter((u) => (u.maws || u.esa) && u.category === "aviation").length} Flugzeuge, ${UNITS.filter((u) => (u.maws || u.esa) && u.category === "helicopter").length} Helikopter`;
    $("#statAll").textContent = UNITS.length.toLocaleString("de-DE");
    $("#dataDate").textContent = new Date(DATA_DATE + "T12:00:00").toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });

    render();
  }

  boot();
})();
