/* i18n.js — bilingual UI copy (Deutsch/English) for the War Thunder planner.
 *
 * One module for all three pages. It owns
 *   - the de/en dictionaries (key parity is enforced by tools/test-tree.js),
 *   - t(key, params) with {name} placeholders,
 *   - localized numbers/dates (de-DE vs en-US) and rank numerals,
 *   - the language preference (URL ?lang=/#lang=, localStorage, default
 *     English) and the header switch,
 *   - the HTML annotations: data-i18n, data-i18n-title, data-i18n-aria-label,
 *     data-i18n-placeholder and data-i18n-doc.
 *
 * Vehicle/nation names come from the data and stay untranslated. The choice
 * is stored under wt-lang-v1 and never touches the progress/share payload, so
 * canonical IDs, states, profile export and share links stay language-neutral.
 */
(function (global) {
  "use strict";

  /* Chrome: the page (window). Node tests: the vm context's own window, which
     holds navigator/localStorage/document — never the outer Node globals. */
  const env = (typeof window !== "undefined" && window) || global;

  const LANG_KEY = "wt-lang-v1";
  const LANGS = ["de", "en"];
  const FALLBACK_LANG = "en";

  const DICT = {
    de: {
      /* ---- shared header / switch ---- */
      "meta.index.title": "War Thunder Planer — Forschungsbaum & Grind-Rechner",
      "meta.index.desc":
        "Alle 20 Forschungsbäume und der Grind-Rechner für War Thunder – offline, ohne Login, Fortschritt bleibt im Browser.",
      "meta.tree.title": "Forschungsbaum — {nation} {type} | War Thunder",
      "meta.tree.titleFallback": "Forschungsbaum — Alle Nationen | War Thunder",
      "meta.grind.title": "Grind-Rechner — Schweden Luftwaffe | War Thunder",
      "meta.header.title": "Forschungsbaum",
      "meta.header.grind": "Grind-Rechner",
      "type.aviation": "Aviation",
      "type.army": "Ground (Army)",
      "status.open": "offen",
      "status.researched": "erforscht",
      "status.bought": "gekauft",
      "nation.usa": "USA",
      "nation.germany": "Deutschland",
      "nation.ussr": "UdSSR",
      "nation.britain": "Großbritannien",
      "nation.japan": "Japan",
      "nation.china": "China",
      "nation.italy": "Italien",
      "nation.france": "Frankreich",
      "nation.sweden": "Schweden",
      "nation.israel": "Israel",
      "brand.tagline": "Forschungsbäume, Ziele und Grind-Kosten",
      "brand.planer": "War Thunder Planer",
      "brand.groundTagline": "Ground (Army) · Besitz, Forschung & Zielplan",
      "brand.grindTagline": "Schweden · Luftwaffe · RP & SL bis zum Zielfahrzeug",
      "nav.home": "Startseite",
      "nav.tree": "Forschungsbaum",
      "nav.grind": "Grind-Rechner",
      "lang.switch": "Sprache wechseln",
      "lang.switched": "Sprache: {lang}.",
      "lang.de": "Deutsch",
      "lang.en": "English",

      /* ---- landing page ---- */
      "index.eyebrow": "Offline-Planer · kein Login · kein Server",
      "index.hero.title": "Vom Forschungsbaum bis zum Zielfahrzeug",
      "index.hero.lead":
        "Der Planer zeigt alle <b>20 forschbaren Bäume</b> aus dem War-Thunder-Datamine. Fortschritt, Ziele und Profile bleiben ausschließlich in deinem Browser (<code>localStorage</code>). Es gibt kein Backend und keine Datenbank.",
      "index.hero.openTree": "Forschungsbaum öffnen",
      "index.hero.openGrind": "Grind-Rechner öffnen",
      "index.hero.readme": "Hinweise & Datenquelle",
      "index.tree.kicker": "Alle Nationen",
      "index.tree.title": "Forschungsbaum",
      "index.tree.copy":
        "10 Nationen × Aviation und Ground (Army). Klick auf eine Karte wechselt offen → erforscht → gekauft. Ziele per Pin, Rechtsklick oder Auswahl hinzufügen; der Plan markiert Ziel, Zielpfad und Rank-Gates.",
      "index.tree.li1": "{count} forschbare Fahrzeuge",
      "index.tree.li2": "Optimierung nach minimalen RP oder minimalen SL",
      "index.tree.li3": "Profile, JSON-Export/Import und Share-Links",
      "index.tree.li4": "Spiele-Schätzung und Ausgabenübersicht",
      "index.tree.link": "Baum öffnen →",
      "index.grind.kicker": "Schweden · Aviation",
      "index.grind.title": "Grind-Rechner",
      "index.grind.copy":
        "Berechnet RP, SL, Fahrzeuge und Rank-Gates bis zum Zielfahrzeug. Standard ist die <b>JAS39E</b> ab Rank I; Start ab Rank II und die Optimierung auf minimale SL sind ebenfalls möglich.",
      "index.grind.li1": "JAS39E ab Rank I: {rp} RP / {sl} SL",
      "index.grind.li2": "{count} Fahrzeuge und {gates} Gates im Plan",
      "index.grind.li3": "Gates zählen gekaufte Fahrzeuge",
      "index.grind.li4": "Crew-Training optional einrechenbar",
      "index.grind.link": "Rechner öffnen →",
      "index.note.title": "Datenstand & Quelle",
      "index.note.body":
        "Die Bäume, Kosten und Rank-Gates kommen aus dem <a href=\"https://github.com/gszabi99/War-Thunder-Datamine\" target=\"_blank\" rel=\"noopener\">War-Thunder-Datamine</a>. Fahrzeugnamen und BRs stammen aus dem mitgelieferten Name-Cache; neue Fahrzeuge ohne Cache-Eintrag erscheinen mit ihrer ID und BR „—“.",
      "index.note.muted":
        "Der Container aktualisiert <code>grind-data.js</code> beim Start und danach alle 24 Stunden. Der lokale Fortschritt bleibt davon unberührt.",
      "index.foot.static": "War Thunder Planer · statische Seite ohne Server",
      "index.foot.legal":
        "War Thunder und zugehörige Marken sind Eigentum von Gaijin Entertainment. Kein offizielles Angebot.",

      /* ---- tree: header chrome ---- */
      "tree.subtitle": "{nation} · {type} · Besitz, Forschung & Zielplan",
      "tree.profile.label": "Profil",
      "tree.profile.select": "Aktives Profil",
      "tree.profile.manage": "Profile…",
      "tree.profile.manageTitle": "Profile anlegen, umbenennen, löschen, importieren und exportieren",
      "tree.profile.manageTitleActive": "Aktives Profil: {name} · Profile verwalten",
      "tree.update.badgeTitle": "Datenstand und letztes automatisches Update",
      "tree.update.badge":
        "Stand <b id=\"dataDateTop\">–</b> · <span id=\"updateBadgeText\">{update}</span>",
      "tree.store.title": "Fortschritt bleibt in diesem Browser; regelmäßig exportieren.",
      "tree.store.text": "Lokal gespeichert",
      "tree.hint":
        "Fortschritt bleibt in diesem Browser; regelmäßig exportieren. Backup über <b>Profile… → Aktives Profil exportieren</b> oder <b>Alle Profile exportieren</b>.",

      /* ---- tree: toolbar ---- */
      "tree.toolbar.aria": "Baum-Steuerung",
      "tree.nation.aria": "Nation",
      "tree.search.placeholder": "Suchen: Name, BR, Rang …",
      "tree.search.aria": "Suche im Baum",
      "tree.targetAdd": "Ziel hinzufügen",
      "tree.targetAdd.placeholder": "+ Ziel hinzufügen …",
      "tree.objective": "Optimierung",
      "tree.objective.rp": "Min. RP",
      "tree.objective.sl": "Min. SL",
      "tree.kindFilter": "Anzeige",
      "tree.kindFilter.aria": "Premium, Event und Staffel anzeigen",
      "tree.crew": "Crew-Training",
      "tree.share": "Link kopieren",
      "tree.reset": "Reset",

      /* ---- tree: sidebar ---- */
      "tree.sidebar.aria": "Typen und Legende",
      "tree.sidebar.type": "Typ",
      "tree.sidebar.heli": "Helikopter",
      "tree.sidebar.naval": "Marine",
      "tree.sidebar.scopeTitle": "Noch nicht im Scope",
      "tree.sidebar.legend": "Legende",
      "tree.sidebar.plan": "Plan",
      "tree.sidebar.activity": "Aktivität",
      "legend.open": "offen",
      "legend.researched": "erforscht",
      "legend.bought": "gekauft",
      "legend.target": "Ziel",
      "legend.premium": "Premium",
      "legend.event": "Event",
      "legend.squadron": "Staffel",
      "legend.planTarget": "Ziel",
      "legend.planPath": "Zielpfad",
      "legend.planGate": "Rank-Gate",

      /* ---- tree: board ---- */
      "tree.board.aria": "Forschungsbaum {nation} {type}",
      "tree.board.title": "Forschungsbaum · {nation} · {type}",
      "tree.board.meta": "{count} forschbare Fahrzeuge · Ränge I–{last} · {lines} Linien{extras} · {key}",
      "tree.board.metaExtras": " · {count} Premium/Event/Staffel (ohne RP)",
      "tree.extras.aria": "Premium-, Event- und Staffelfahrzeuge",
      "tree.board.foot":
        "Klick: offen → erforscht → gekauft · Rechtsklick oder Pin: Ziel hinzufügen/entfernen · Plan: Gold Ziel, Blau Pfad, Orange Gate · Premium/Event/Staffel: ohne RP, Vorstufe und Gate",
      "tree.meta.researchableSpecials": "{researchable} forschbar · {count} Extras",
      "tree.meta.researchable": "{count} forschbar",
      "tree.line": "Linie {n}",
      "tree.rankCorner": "Rang",
      "tree.rankNeeded": "{n} nötig",
      "tree.rankNoGate": "kein Gate",
      "tree.searchCount": "{hits}/{total} Treffer",

      /* ---- tree: cards ---- */
      "node.rank": "Rang {rank}",
      "node.aria": "{name} · Rang {rank} · BR {br}{kind} · Status {status}{reserve}{target}{plan}",
      "node.titleKind": " · {kind}{price}",
      "node.titlePrice": " · {price}",
      "node.titleReserve": " · Reserve",
      "node.titleTarget": " · Ziel",
      "node.planTarget": "Plan-Ziel",
      "node.planPath": "Zielpfad",
      "node.planReady": "Ziel · Kauf direkt",
      "node.planGate": "Rank-Gate",
      "node.planDone": ", bereits erledigt",
      "node.gateOwnedCount": "zählt für Rank-Gate {rank} (Besitz)",
      "node.offPlan": "nicht im Plan",
      "node.reserveTag": "Reserve",
      "node.optionalTag": "optional",
      "node.owned": "im Besitz",
      "node.reserveCost": "Reserve · 0 RP / 0 SL",
      "node.costResearched": "0 RP · {sl} SL",
      "node.costOpen": "{rp} RP · {sl} SL",
      "node.badgeTarget": "Ziel",
      "node.badgePath": "Pfad",
      "node.badgeReady": "Kauf",
      "node.badgeGate": "Gate",
      "node.badgeGateLong": "Rank-Gate",
      "node.badgeDoneTitle": "Bereits erledigter Zielpfad",
      "node.badgeGateTitle": "Rank-Gate",
      "node.badgeReadyTitle": "Direktes Ziel ohne Vorstufe",
      "node.badgePathTitle": "Zielpfad",
      "node.badgeGateOwnedTitle": "Bereits im Besitz · zählt für Rank-Gate {rank}",
      "node.badgeOffTitleResearched": "Erforscht · Kauf nicht im aktuellen Restplan",
      "node.badgeOffTitleOwned": "Im Besitz · für den aktuellen Restplan nicht nötig",
      "node.badgeOff": "nicht im Plan",
      "node.badgeGateOwned": "Gate ✓",
      "node.restBuy": "Kauf",
      "node.restRest": "Rest",
      "node.planOwned": "<span class=\"plan-rest-label\">Kauf</span><b>Besitz</b><span class=\"plan-rest-zero\">0 RP · 0 SL</span>",
      "node.planDirect": "<span class=\"plan-rest-label\">Kauf</span><b>{price}</b><span class=\"plan-rest-zero\">direkt · kein RP</span>",
      "node.planRestOwned": "<span class=\"plan-rest-label\">Rest</span><b>Besitz</b><span class=\"plan-rest-zero\">0 RP · 0 SL</span>",
      "node.planRest": "<span class=\"plan-rest-rp\"><b>{rp}</b> RP</span><span class=\"plan-rest-sl\"><b>{sl}</b> SL</span>",
      "node.planTotal": "Plan gesamt: <b>{rp}</b> RP · <b>{sl}</b> SL{crew}",
      "node.planTotalCrew": " · inkl. Crew",
      "node.planGateCounts": "<span class=\"plan-rest-label\">Gate</span><b>zählt</b><span class=\"plan-rest-zero\">Besitz</span>",
      "node.planOff": "<span class=\"plan-rest-label\">Plan</span><b>nicht im Plan</b><span class=\"plan-rest-zero\">{state}</span>",
      "node.offBuyNotPlanned": "Kauf nicht geplant",
      "node.offOwnedNotNeeded": "Besitz, nicht nötig",
      "node.pinRemove": "Ziel entfernen",
      "node.pinAdd": "Als Ziel hinzufügen",
      "node.pinRemoveAria": "{name} als Ziel entfernen",
      "node.pinAddAria": "{name} als Ziel hinzufügen",

      /* ---- tree: extras ---- */
      "extras.group": "{kind} <small>{count}</small>",
      "extras.meta": "{premium} Premium · {event} Event · {squadron} Staffel · 0 RP, ohne Gates",
      "extras.panelHead":
        "<b>Premium · Event · Staffel</b><span class=\"muted\">ohne RP-Baum und ohne Rank-Gate · Klick auf die Karte im Baum oder hier kauft/entfernt</span>",
      "extras.chipTitle": "{name} · Rang {rank} · {kind} · {price}",
      "extras.label": "Extras",
      "extras.targetAddGroup": "Premium · Event · Staffel",
      "extras.researchable": "Forschbar",
      "extras.filterAll": "Alle",

      /* ---- tree: summary ---- */
      "summary.aria": "Zusammenfassung",
      "summary.rp": "Rest-RP",
      "summary.sl": "Rest-SL",
      "summary.count": "Fahrzeuge",
      "summary.owned": "Besitz",
      "summary.targets": "Ziele",
      "summary.gates": "Rank-Gates",
      "summary.ownedNote": "von {researchable} forschbar{extras}",
      "summary.ownedNoteExtras": " + {owned}/{count} Extras",
      "summary.noTargets": "keine Ziele",
      "summary.targetLabel": "{count} Ziele",
      "summary.targetTitle": "{name} · Rang {rank} · BR {br}",
      "summary.targetTitleMulti": "{name} · Rang {rank} · {status}",
      "summary.targetNote": "Rang {rank} · {status}",
      "summary.targetOpen": "{n} offen",
      "summary.targetResearched": "{n} erforscht",
      "summary.targetOwned": "{n} gekauft",
      "summary.directNoRp": "Direktkauf ohne RP",
      "summary.directGe": "+ {ge} GE · kein RP",
      "summary.directUnknown": "kein RP, Preis unbekannt",
      "summary.directAllOwned": "alle Ziele im Besitz",
      "summary.directGates": "Direktziele ohne Rank-Gate",
      "summary.noPlan": "kein gültiger Plan",
      "summary.error": "Fehler",
      "summary.targetOwnedOne": "Ziel bereits im Besitz",
      "summary.allOwned": "alle Ziele im Besitz",
      "summary.noRest": "keine Restkosten",
      "summary.noRestPlan": "kein Restplan",
      "summary.ownedGatesNotNeeded": "Ziele im Besitz · Gates nicht nötig",
      "summary.slOptimized": "SL-optimiert",
      "summary.minRp": "minimale RP",
      "summary.combined": " · kombiniert",
      "summary.crewIncluded": "inkl. Crew {crew}",
      "summary.slNoCrew": "Kauf-SL ohne Crew",
      "summary.geSuffix": " · + {ge} GE",
      "summary.partPath": (p) => (p.n === 1 ? "1 Zielpfad" : `${p.n} Zielpfade`),
      "summary.partGates": (p) => (Number(p.raw) === 1 ? "1 Gate" : `${p.n} Gates`),
      "summary.partDirect": (p) => (p.n === 1 ? "1 Direktkauf" : `${p.n} Direktkäufe`),
      "summary.partDirectOne": "1 Direktkauf",
      "summary.noVehicle": "kein Fahrzeug",
      "summary.targetsDone": (p) => ` · ${p.n} Ziele erledigt`,
      "summary.targetsDoneOne": " · 1 Ziel erledigt",
      "summary.offPlan": (p) => ` · ${p.n} außerhalb des Plans`,
      "summary.gatesMet": "nach Plan erfüllt",
      "summary.gatesOpen": "Plan unvollständig",
      "summary.directTargetNoGate": (p) => ` · ${p.n} Direktziel ohne Gate`,
      "summary.directTargetNoGateOne": " · 1 Direktziel ohne Gate",

      /* ---- tree: spent ---- */
      "spent.open": "Ausgaben",
      "spent.label": "Ausgegeben: <b>{rp}</b> RP / <b>{sl}</b> SL",
      "spent.note": "{owned} gekauft · {researched} erforscht{extras}",
      "spent.noteExtras": (p) => ` · ${p.count} Extras${p.ge}${p.unknown}`,
      "spent.noteGe": " ({ge} GE)",
      "spent.noteUnknown": " ({n} ohne Preisangabe)",
      "spent.title": "Ausgaben",
      "spent.intro":
        "RP = erforscht + gekauft; SL = gekauft; ohne Crew/Mods; keine Teil-Forschung; Listenpreise. Extras (Premium/Event/Staffel) haben kein RP/SL – Spalte <b>Extras</b> zählt sie und die bekannten GE-Preise.",
      "spent.close": "Ausgaben schließen",
      "spent.closeBtn": "Schließen",
      "spent.colNation": "Nation",
      "spent.colType": "Typ",
      "spent.colOwned": "Besitz",
      "spent.colResearched": "Erforscht",
      "spent.colExtras": "Extras (GE)",
      "spent.colRp": "RP ausgegeben",
      "spent.colSl": "SL ausgegeben",
      "spent.active": "aktiv",
      "spent.total": "Gesamt ({n} Bäume)",
      "spent.meta": (p) => `${p.trees} Bäume · ${p.owned} gekauft · ${p.researched} erforscht · ${p.extras} Extras ohne RP/SL${p.ge}${p.unknown} · Listenpreise, ohne Crew/Mods`,
      "spent.metaGe": " · {ge} GE",
      "spent.metaUnknown": (p) => (p.n === 1 ? " · 1 Extra ohne Preisangabe" : ` · ${p.n} Extras ohne Preisangabe`),
      "spent.unknownShort": "{n} ?",

      /* ---- tree: estimate ---- */
      "estimate.aria": "Spiele-Schätzung",
      "estimate.title": "Spiele-Schätzung",
      "estimate.hint": "Ø pro Spiel – leer oder 0 lassen, wenn unbekannt.",
      "estimate.avgRp": "Ø RP pro Spiel",
      "estimate.avgSl": "Ø SL pro Spiel",
      "estimate.placeholderRp": "z. B. 12000",
      "estimate.placeholderSl": "z. B. 40000",
      "estimate.needInput": "Ø RP/SL pro Spiel eingeben",
      "estimate.detailIdle": "Beide Ressourcen werden pro Spiel gleichzeitig verdient.",
      "estimate.noTargets": "Keine Ziele",
      "estimate.noTargetsDetail": "Pin, Rechtsklick oder Auswahl fügt Ziele hinzu.",
      "estimate.noRp": "keine RP",
      "estimate.zeroGames": "0 Spiele",
      "estimate.direct": "(Direktkauf ohne RP)",
      "estimate.ownedOne": "(Ziel bereits im Besitz)",
      "estimate.ownedAll": "(alle Ziele im Besitz)",
      "estimate.directDetail": "Premium/Event/Staffel kosten kein RP – Kauf mit {prices}.",
      "estimate.noRestCost": "Keine Restkosten – keine Spiele nötig.",
      "estimate.noPlan": "Kein gültiger Plan",
      "estimate.noPlanDetail": "Ziel oder Plan prüfen.",
      "estimate.enterPositive": "Bitte Ø-Werte größer als 0 eingeben",
      "estimate.ignored": "Leer oder 0 wird ignoriert.",
      "estimate.games": (p) => `${p.n} ${Number(p.raw) === 1 ? "Spiel" : "Spiele"}`,
      "estimate.gamesUnit": (p) => (Number(p.raw) === 1 ? "Spiel" : "Spiele"),
      "estimate.gamesEmpty": "Spiele",
      "estimate.noteBoth": "(RP & SL gleichauf)",
      "estimate.noteRpLimited": "(RP-limitierend)",
      "estimate.noteSlLimited": "(SL-limitierend)",
      "estimate.noteOnlyRp": "(nur RP)",
      "estimate.noteOnlySl": "(nur SL)",
      "estimate.partRp": "RP {n}",
      "estimate.partSl": "SL {n}",

      /* ---- tree: target bar ---- */
      "targets.empty": "Keine Ziele – Pin, Rechtsklick oder Auswahl fügt ein Ziel hinzu.",
      "targets.noneAria": "Keine Ziele ausgewählt",
      "targets.aria": "{count} Ziele: {names}{rest}",
      "targets.ariaOne": "1 Ziel: {names}{rest}",
      "targets.chipTitle": "{name} · Rang {rank} · BR {br}{price} · {status}",
      "targets.removeAria": "{name} als Ziel entfernen",
      "targets.remove": "Ziel entfernen",
      "targets.label": "Ziele",
      "targets.direct": (p) => `Direktkauf: <b>${p.count}</b> ${p.count === 1 ? "Fahrzeug" : "Fahrzeuge"}${p.ge} · kein RP`,
      "targets.directAria": (p) => `${p.count} ${p.count === 1 ? "Direktkauf" : "Direktkäufe"}${p.ge}`,
      "targets.directAriaOne": (p) => `1 Direktkauf${p.ge}`,
      "targets.directGe": " · <b>{ge} GE</b>",
      "targets.directAriaGe": ", {ge} GE",
      "targets.restOwned": "Rest gesamt: <b>0 RP</b> · <b>0 SL</b> · im Besitz",
      "targets.restOwnedAria": "alle Ziele im Besitz, 0 RP, 0 SL",
      "targets.rest": "Rest gesamt: <b>{rp} RP</b> · <b>{sl} SL</b>{ge} · {count} Fahrzeuge",
      "targets.restAria": "Rest gesamt {rp} RP, {sl} SL{ge}, {count} Fahrzeuge",
      "targets.restAriaGe": ", {ge} GE",

      /* ---- tree: gates ---- */
      "gates.aria": "Rank-Gates",
      "gates.title": "Rank-Gates",
      "gates.note":
        "Gates zählen nur <b>gekaufte forschbare</b> Fahrzeuge. Erforschte Fahrzeuge kosten 0 RP, aber der Kauf-SL bleibt und sie zählen erst nach dem Kauf. Premium-, Event- und Staffelfahrzeuge haben keine RP-Kosten und erfüllen kein Rank-Gate; die Gate-Kacheln nennen den Besitz zusätzlich, wenn er das Gate schon deckt.",
      "gates.ownedNote": "Besitz {owned}/{required}",
      "gates.titleAttr": "Rang {rank}: {current} forschbar gekauft{owned}, Plan +{added}",
      "gates.titleOwned": ", {owned} Fahrzeuge im Besitz (inkl. {extras} Extras)",
      "gates.ariaOne": "Rang {rank}: {count} gekauft, {plan}",
      "gates.noTargets": "keine Ziele",
      "gates.planAdded": "→ Plan +{n}",
      "gates.met": "erfüllt",
      "gates.ownedCovers": "Besitz deckt",
      "gates.missing": "fehlt",
      "gates.notNeeded": "nicht nötig",
      "gates.infoOwned": "Ziele im Besitz · Gates nicht nötig",
      "gates.infoDirect": "Direktziele · keine Gates nötig",
      "gates.info": "{met}/{needed} Gates nach Plan · höchster offener Ziel-Rang {rank}",

      /* ---- tree: plan ---- */
      "plan.aria": "Forschungsplan",
      "plan.title": "Forschungsplan",
      "plan.empty": "Keine Ziele ausgewählt – Pin, Rechtsklick oder die Auswahl oben fügt Ziele hinzu.",
      "plan.noPlanTargets": "Für diese Ziele wurde kein gültiger Plan gefunden.",
      "plan.noPlan": "Kein Plan verfügbar.",
      "plan.zero": "0 RP · 0 SL",
      "plan.ownedOne": "Ziel bereits im Besitz.",
      "plan.ownedAll": "Alle Ziele bereits im Besitz.",
      "plan.ownedDetail": "Kein Restplan nötig – 0 RP / 0 SL.",
      "plan.info": (p) => `${p.count === 1 ? `${p.count} Fahrzeug` : `${p.count} Fahrzeuge`} · ${p.rp} RP · ${p.sl} SL${p.ge} · ${p.targets}${p.offPlan}`,
      "plan.ge": " · {ge} GE",
      "plan.targetOne": "1 Ziel",
      "plan.targetMany": (p) => (p.n === 1 ? "1 Ziel" : `${p.n} Ziele`),
      "plan.offPlan": (p) => (p.n === 1 ? " · 1 außerhalb des Plans" : ` · ${p.n} außerhalb des Plans`),
      "plan.lineHead": "<b>Linie {n}</b>{name}",
      "plan.lineSum": "{count} Fahrzeuge · {rp} RP · {sl} SL",
      "plan.rankLabel": "Rang {rank} <span>{n}</span>",
      "plan.tagTarget": "Ziel",
      "plan.tagPath": "Zielpfad",
      "plan.tagGate": "Rank-Gate",
      "plan.tagDirect": "Direktkauf",
      "plan.tagResearched": "bereits erforscht",
      "plan.tagOptional": "optional",
      "plan.subOptional": " · optional",
      "plan.crew": "+{n} Crew",
      "plan.extrasHead": "<b>Premium · Event · Staffel</b> · Direktkauf ohne RP und ohne Gate",
      "plan.extrasSum": "{count} Fahrzeuge{ge}{sl}{unknown}",
      "plan.extrasSl": " · {sl} SL",
      "plan.extrasUnknown": " · {n} ohne Preisangabe",
      "plan.offPlanGateNote": "Zählt für Gates (Besitz): {names}",
      "plan.offPlanOtherNote": "Nicht im Restplan (Besitz/Forschung): {names}",
      "plan.moreNames": " … +{n}",
      "plan.emptyNoRest": "Kein Restplan.",

      /* ---- tree: notes ---- */
      "notes.title": "Verhalten & Hinweise",
      "notes.meta":
        "Alle Nationen · Datenstand <span id=\"dataDate\">–</span> · <span id=\"updateStatus\">Letztes Update: –</span>",
      "notes.status.title": "Status",
      "notes.status.p1":
        "Klick auf eine Karte wechselt <b>offen → erforscht → gekauft → offen</b>. Ein Ziel fügst du per Pin-Button, Rechtsklick oder Auswahl hinzu; erneutes Auslösen entfernt es. Mehrere Ziele pro Baum sind erlaubt und erscheinen als goldene Karten und Queue-Chips mit Entfernen-Button.",
      "notes.status.p2":
        "<b>Premium, Event, Staffel:</b> Dieselben Klicks gelten auch für die gestrichelten Karten; es gibt aber keine Vorgänger, die automatisch markiert werden. Der Abschnitt „Anzeige“ filtert, welche Extras im Baum und im Panel erscheinen („Alle“ zeigt alles).",
      "notes.status.p3":
        "<b>Vorgänger-Normalisierung:</b> Wird ein Knoten erforscht oder gekauft, markiert der Rechner automatisch alle Vorgänger (Hauptkette und optionaler Elternknoten) mindestens im selben Status. Ein Toast und das Aktivitätslog nennen die ergänzten Knoten.",
      "notes.status.p4":
        "<b>Zurücknehmen:</b> Wird ein Knoten auf offen gesetzt, entfernt der Rechner ihn und alle transitiv abhängigen Knoten (spätere Hauptknoten und deren optionale Kinder), damit kein ungültiger Zustand bleibt. Toast/Log melden die Anzahl; der Zielpfad wird danach neu berechnet. Vorgänger bleiben dabei erhalten.",
      "notes.status.p5":
        "Ein Segmentanfang hat keine Voraussetzung. Folder-Gruppen erscheinen als optionale Kinder; Reserve-Fahrzeuge sind kostenlos und als <b>Reserve</b> markiert. Premium-, Event- und Staffelfahrzeuge stehen als gestrichelte <b>Extras</b> daneben: ohne Vorstufe, ohne RP, ohne Gate.",
      "notes.cost.title": "Kosten & Gates",
      "notes.cost.p1":
        "<b>Gekauft</b> = 0 RP / 0 SL und zählt für Rank-Gates. <b>Erforscht</b> = 0 RP, Kauf-SL bleibt offen, zählt noch nicht für Gates. <b>Offen</b> = RP + SL.",
      "notes.cost.p2":
        "<b>Plan im Baum:</b> Ziele gold (auch mehrere), Zielpfad blau, Rank-Gate orange. Die Restzeile nennt RP/SL bzw. „Besitz“; bei genau einem Ziel zeigt die Zielkarte zusätzlich den Gesamtrest des Plans. Die Summary nennt den kombinierten Rest aller Ziele, Fahrzeugzahl, Gates und den Status je Ziel. Die Reihenfolge zeigt ausschließlich die Planliste.",
      "notes.cost.p3":
        "Ein gekauftes Fahrzeug setzt den Kauf aller Vorgänger voraus; die SL-Summe enthält daher alle Vorfahren. Der Optimierer füllt die Gates (<span>{gates}</span>) mit den günstigsten Fahrzeugen und plant die Zielpfade. Bei mehreren Zielen werden die optimalen Einzelpläne vereinigt, jeder Knoten zählt einmal. Min. RP und Min. SL sind umschaltbar; Crew-Training ist optional.",
      "notes.cost.p4":
        "<b>Premium, Event, Staffel:</b> Diese Fahrzeuge stehen pro Baum als gestrichelte Karten (in ihrer Rang-Zeile, sofern das Datamine Linie/Position kennt) und im Abschnitt <b>Premium · Event · Staffel</b> unter dem Baum. Sie haben <b>keine RP-Kosten, keine Vorstufe und kein Rank-Gate</b>; ein Klick schaltet offen → gekauft → erforscht → offen (nur der eigene Status, keine Vorgänger). Der Abschnitt „Anzeige“ filtert die Anzeige, im Baum bleiben alle forschbaren Fahrzeuge sichtbar. Als Ziel sind sie <b>direkte Ziele</b>: Der Plan nennt nur den Kauf, der Rest-RP ist 0. Ist der Preis im Datamine vorhanden, steht er als <b>GE</b> an der Karte; Event-, Marktplatz-, Geschenk- und Staffelfahrzeuge zeigen „Preis unbekannt“, weil das Datamine dafür keinen Kaufpreis liefert. Modifikationen sind nicht enthalten. Folder-RP-Rabatte sind in den wpcost-Werten bereits enthalten. Quelle: Datamine <span>{source}</span>.",
      "notes.cost.gatesNone": "keine",
      "notes.persist.title": "Persistenz & Teilen",
      "notes.persist.p1":
        "Fortschritt, Ziele, Profile und Einstellungen werden ausschließlich im Browser (<b>localStorage</b>) gespeichert. Es gibt keinen Server, kein Login und keine Datenbank; das funktioniert identisch per <code>file://</code> und auf statischem Hosting. Das Badge oben zeigt <b>Lokal gespeichert</b>. Browserdaten löschen, ein anderer Browser oder ein anderes Gerät bedeuten einen leeren Stand – deshalb regelmäßig über <b>Profile…</b> als JSON exportieren.",
      "notes.persist.p2":
        "<b>Ziele pro Baum:</b> Jede Nation und jeder Typ speichert eine eigene Zielliste und Optimierung. Ein Wechsel verliert keine Ziele. <b>Reset</b> leert Status und Zielliste des aktiven Baums. <b>Link kopieren</b> schreibt den aktuellen Zustand inklusive aller Ziellisten in die Adresszeile; alte Links mit einem Ziel bleiben gültig.",
      "notes.persist.p3":
        "<b>Profile:</b> Der Selector oben und <b>Profile…</b> verwalten mehrere lokale Spielstände. Anlegen, Umbenennen, Löschen und Wechseln isolieren Besitz, Forschung, Ziele und Optimierung; das aktive Profil bleibt in localStorage. <b>default</b> bleibt erhalten. Export/Import schreibt bzw. liest JSON des aktiven Profils oder aller Profile; Import legt ein neues Profil an und validiert die Datei, ohne Code auszuführen.",
      "notes.scope.title": "Umfang & Validierung",
      "notes.scope.p1":
        "20 forschbare Bäume: 10 Nationen × Aviation und Ground (Army) mit {nodes} forschbaren Knoten. Zusätzlich zeigt jeder Baum seine Premium-, Event- und Staffelfahrzeuge (aus denselben Datamine-Shop-Flags); sie zählen nicht zu den forschbaren Invarianten. Helikopter, Marine und Cross-Links folgen später.",
      "notes.scope.p2":
        "Tests: <code>node tools/test-tree.js</code> prüft den eingefrorenen 55-Knoten-Snapshot (JAS39E = {rp} RP / {sl} SL / 39 Fahrzeuge / 8/8 Gates), die Live-Invarianten der aktuellen <code>grind-data.js</code> ({nodes} forschbar, Extras separat), Stichproben für alle 20 Bäume, die Plan-Kartenrollen und Restkosten, die Neuberechnung nach Abweichungen, Off-Plan- und Direktziel-Markierungen, Multi-Ziel-Union, alte/neue Share-Links und die Übersetzungs-Key-Parität (de/en). <code>python3 tools/test_update_data.py</code> deckt Updater und Premium-/Event-/Staffel-Klassifizierung ab. Server-Tests entfallen, weil die öffentliche Seite ohne Server läuft.",

      /* ---- tree: update status ---- */
      "update.standby": "Statischer Stand",
      "update.none": "Update –",
      "update.standbyTitle":
        "Update-Status nicht erreichbar (statisches Hosting ohne Updater); Datenstand aus grind-data.js.",
      "update.noneTitle": "Kein Update-Status verfügbar (z. B. statisches Hosting ohne Updater).",
      "update.lastNone": "Letztes Update: –",
      "update.interval": "alle {n}",
      "update.intervalHours": "{n} h",
      "update.intervalSeconds": "{n} s",
      "update.disabled": "deaktiviert",
      "update.okLabel": "Update {date}",
      "update.okNote": "Letztes Update: {date}",
      "update.okTitle":
        "Letztes erfolgreiches Update: {date}\nDatenstand: {dataDate}\nCommit: {commit}\nIntervall: {interval}",
      "update.starting": "Update läuft…",
      "update.startingNote": "Erster Update-Lauf läuft…",
      "update.startingTitle": "Update gestartet: {date}\nDatenstand: {dataDate}\nIntervall: {interval}",
      "update.errorLabel": "Update-Fehler",
      "update.errorNote": "Letztes Update fehlgeschlagen ({date}); alter Stand bleibt online.",
      "update.errorTitle":
        "Letzter Versuch: {date}\nFehler: {error}\nAlter Datenstand: {dataDate}\nLetzter Erfolg: {success}",
      "update.unknownError": "unbekannt",
      "update.disabledLabel": "Auto-Update aus",
      "update.disabledNote": "Automatische Updates deaktiviert (UPDATE_INTERVAL=0).",
      "update.disabledTitle": "Automatische Updates sind deaktiviert.\nDatenstand: {dataDate}",
      "update.unknownTitle": "Unbekannter Update-Status: {status}",

      /* ---- tree: profiles ---- */
      "profile.title": "Profile",
      "profile.intro":
        "Jedes Profil speichert Besitz, Forschung, Ziele und Optimierung getrennt. <b>default</b> bleibt erhalten; Import legt ein neues Profil an.",
      "profile.close": "Profile schließen",
      "profile.nameLabel": "Profilname",
      "profile.namePlaceholder": "z. B. Hauptaccount",
      "profile.namePlaceholderNamed": "z. B. {name}",
      "profile.create": "Profil anlegen",
      "profile.rename": "Aktives umbenennen",
      "profile.export": "Aktives Profil exportieren",
      "profile.exportAll": "Alle Profile exportieren",
      "profile.import": "Profil importieren",
      "profile.foot": "JSON-Import wird validiert; es wird kein Code ausgeführt. Bei Namenskonflikten wird ein Suffix ergänzt.",
      "profile.closeBtn": "Schließen",
      "profile.none": "Keine Profile geladen.",
      "profile.switchTitle": "Zu {name} wechseln",
      "profile.notDeletable": " · nicht löschbar",
      "profile.active": "aktiv",
      "profile.delete": "Löschen",
      "profile.defaultStays": "default bleibt erhalten",
      "profile.deleteTitle": "Profil löschen",
      "profile.confirmDelete": "Profil „{name}“ mit allen Fortschritten löschen?",

      /* profile errors/messages */
      "err.maxProfiles": "Maximal 50 Profile.",
      "err.profileNotFound": "Profil nicht gefunden.",
      "err.defaultDelete": "default kann nicht gelöscht werden.",
      "err.nameRequired": "Bitte einen Profilnamen eingeben.",
      "err.nameTooLong": "Profilname darf höchstens 64 Zeichen haben.",
      "err.createFailed": "Profil konnte nicht angelegt werden.",
      "err.renameFailed": "Profil konnte nicht umbenannt werden.",
      "err.deleteFailed": "Profil konnte nicht gelöscht werden.",
      "err.exportFailed": "Profile konnten nicht exportiert werden.",
      "msg.profileCreated": "Profil „{name}“ angelegt.",
      "msg.profileCreatedActive": "Profil „{name}“ angelegt und aktiv.",
      "msg.profileRenamed": "Profil umbenannt: „{name}“.",
      "msg.profileRenamedToast": "Profil umbenannt: {name}.",
      "msg.profileDeleted": "Profil „{name}“ gelöscht.",
      "msg.profileDeletedToast": "Profil gelöscht: {name}.",
      "msg.profileSwitched": "Profil gewechselt: {name}.",
      "msg.exported": "Aktives Profil „{name}“ exportiert.",
      "msg.exportedAll": "Alle {count} Profile exportiert.",
      "msg.stateLoaded": "Zustand aus lokalem Speicher geladen.",
      "msg.shareLoaded": "Zustand aus Share-Link geladen.",
      "msg.prefixLoad": "{n} Vorgänger beim Laden automatisch ergänzt.",

      /* import validation */
      "imp.objectExpected": "Profil import: Objekt erwartet.",
      "imp.nameTooLong": "Profil import: Name zu lang (max. 64).",
      "imp.ownedArray": "Profil import: owned muss ein Array sein.",
      "imp.researchedArray": "Profil import: researched muss ein Array sein.",
      "imp.idStrings": "Profil import: owned/researched dürfen nur Strings enthalten.",
      "imp.targetsObject": "Profil import: targets muss ein Objekt sein.",
      "imp.targetNotObject": "Profil import: Ziel für {key} ist kein Objekt.",
      "imp.targetsNonString": "Profil import: Zielliste für {key} enthält Nicht-Strings.",
      "imp.fieldArray": "Profil import: {key}.{field} muss ein Array sein.",
      "imp.fieldNonString": "Profil import: {key}.{field} enthält Nicht-Strings.",
      "imp.targetIdString": "Profil import: {key}.targetId muss ein String sein.",
      "imp.targetIdsArray": "Profil import: targetIds muss ein Array sein.",
      "imp.tooManyTargets": "Profil import: zu viele Ziele (max. {n}).",
      "imp.noProfiles": "Profil import: keine Profile in der Datei.",
      "imp.tooManyProfiles": "Profil import: zu viele Profile (max. 50).",
      "imp.tooManyTotal": "Profil import: maximal 50 Profile insgesamt.",
      "imp.tooLarge": "Profil import: Datei ist größer als 1 MiB.",
      "imp.badJson": "Profil import: ungültiges JSON.",
      "imp.failed": "Profil import fehlgeschlagen.",
      "imp.summaryOne": "{name}: {owned} gekauft, {researched} erforscht, {targets} Ziele",
      "imp.done": "Importiert: {summary}",
      "imp.toast": "Profil importiert: {name}.",
      "imp.importName": "Import",
      "imp.suffixImport": " (Import)",
      "imp.suffixImportN": " (Import {n})",

      /* ---- tree: toasts / log ---- */
      "toast.treeLoaded": (p) => {
        const targets = !p.count
          ? p.noTargets
          : p.count === 1
            ? `Ziel ${p.names}`
            : `${p.count} Ziele: ${p.names}`;
        return `${p.nation} · ${p.type} geladen · ${targets}.`;
      },
      "toast.noTargets": "keine Ziele",
      "toast.targetOne": "Ziel {name}",
      "toast.targetMany": (p) => `${p.count} Ziele: ${p.names}`,
      "toast.reopen": "{name} → offen.",
      "toast.depRemoved": " {n} abhängige Knoten entfernt.",
      "toast.depRemovedOne": " 1 abhängiger Knoten entfernt.",
      "toast.targetAffected": " Mindestens ein Ziel ist jetzt offen.",
      "toast.extra": "{name} → {status}. {kind} · {price} · ohne RP / Vorstufe / Rank-Gate.",
      "toast.status": "{name} → {status}.",
      "toast.raised": " {n} Vorgänger automatisch markiert{names}.",
      "toast.raisedOne": " 1 Vorgänger automatisch markiert{names}.",
      "toast.raisedNames": " ({names})",
      "toast.targetRemoved": "Ziel entfernt: {name}{rest}.",
      "toast.targetRemovedRest": " · {n} verbleibend",
      "toast.targetRemovedNone": " · keine Ziele",
      "toast.targetMaxTree": "Maximal {n} Ziele pro Baum.",
      "toast.targetMaxTotal": "Maximal {n} Ziele pro Profil.",
      "toast.targetAdded": "Ziel hinzugefügt: {name} · {count} Ziele.",
      "toast.reset": "Aktiver Baum zurückgesetzt: nichts im Besitz, keine Ziele, Min. RP.",
      "toast.shareCopied": "Share-Link kopiert.",
      "toast.shareManual": "Share-Link steht in der Adresszeile – bitte manuell kopieren.",
      "toast.alreadyTarget": "{name} ist bereits Ziel.",
      "toast.start": "Start: nichts im Besitz, {targets}, Min. RP.",

      /* ---- grind ---- */
      "grind.controls.target": "Ziel-Fahrzeug",
      "grind.controls.start": "Start",
      "grind.start.rank1": "Rank I (ab BR 1.0, inkl. Rank-I-Gate)",
      "grind.start.rank2": "Rank II (Rank I bereits erledigt)",
      "grind.controls.objective": "Optimierung",
      "grind.objective.rp": "Minimale RP",
      "grind.objective.sl": "Minimale SL",
      "grind.controls.crew": "Crew-Training zusätzlich anzeigen",
      "grind.preset.rank1": "JAS39E ab Rank I",
      "grind.preset.rank2": "JAS39E ab Rank II",
      "grind.preset.sl": "JAS39E · min. SL",
      "grind.preset.reset": "Standard",
      "grind.option": "{name} · Rang {rank} · BR {br}",
      "grind.sum.rp": "Research Points",
      "grind.sum.sl": "Silver Lions",
      "grind.sum.count": "Fahrzeuge",
      "grind.sum.gates": "Rank-Gates",
      "grind.note.minRp": "minimale RP",
      "grind.note.sl": "SL-optimiert",
      "grind.note.crew": "Kauf-SL + Crew ({crew})",
      "grind.note.noCrew": "Kauf-SL (Crew nicht enthalten)",
      "grind.note.count": "{path} Zielpfad · {gates} Gate-Fahrzeuge",
      "grind.note.allMet": "alle erfüllt",
      "grind.note.notMet": "nicht erfüllt",
      "grind.targetInfo": "Ziel: {name} · Rang {rank} · BR {br}",
      "grind.byRank.title": "Nach Rang",
      "grind.col.rank": "Rang",
      "grind.col.required": "Benötigt",
      "grind.col.selected": "Ausgewählt",
      "grind.col.rp": "RP",
      "grind.col.sl": "SL",
      "grind.col.vehicles": "Fahrzeuge",
      "grind.total": "Gesamt",
      "grind.noPlan": "Für dieses Ziel wurde kein gültiger Plan gefunden.",
      "grind.plan.title": "Forschungsplan",
      "grind.plan.sub": "Zielpfad + günstigste Fahrzeuge für die Rank-Gates",
      "grind.plan.none": "Kein Plan.",
      "grind.line": "Linie {n}",
      "grind.lineSum": "{count} Fahrzeuge · {rp} RP · {sl} SL",
      "grind.tagTarget": "Ziel",
      "grind.tagPath": "Zielpfad",
      "grind.tagGate": "Rank-Gate",
      "grind.tagOptional": "Optional",
      "grind.notes.title": "Hinweise & Vergleich",
      "grind.gates.title": "Rank-Gates",
      "grind.gates.text":
        "Die Gates zählen <b>gekaufte</b> Fahrzeuge, nicht nur erforschte. Deshalb sind die SL-Kaufkosten Teil der Rechnung.",
      "grind.gates.none": "Keine Rank-Gates für dieses Ziel.",
      "grind.compare.title": "Vergleich",
      "grind.compare.full": "Ganzer Baum: <b>{rp} RP</b> / <b>{sl} SL</b> ({count} Fahrzeuge).<br>",
      "grind.compare.path":
        "Nur Zielpfad: <b>{rp} RP</b> / <b>{sl} SL</b> ({count} Fahrzeuge) – reicht nicht für die Gates.<br>",
      "grind.compare.plan": "Dieser Plan: <b>{rp} RP</b> / <b>{sl} SL</b> ({count} Fahrzeuge).",
      "grind.compare.text": "Der reine Zielpfad reicht nicht: Erst die zusätzlichen Gate-Fahrzeuge schalten die nächsten Ränge frei.",
      "grind.excluded.title": "Nicht enthalten",
      "grind.excluded.text":
        "Premium-, Event- und Staffelfahrzeuge (kosten GE bzw. Staffel-RP), Modifikationen und optionale Crew-Training-SL. Crew-Training lässt sich oben einrechnen.",
      "grind.source.title": "Quelle",
      "grind.source.text":
        "Datamine {date} (shop/wpcost/rank) · Fahrzeugnamen/BR: Name-Cache. Rank-Gates zählen gekaufte Fahrzeuge; Premium/Event/Staffel und Modifikationen sind nicht enthalten.",

      /* ---- data labels (kind tags, price) ---- */
      "kind.premium": "Premium",
      "kind.event": "Event",
      "kind.squadron": "Staffel",
      "kind.researchable": "Forschbar",
      "price.ge": "{n} GE",
      "price.sl": "{n} SL",
      "price.unknown": "Preis unbekannt",

      /* ---- units / misc ---- */
      "misc.dash": "–",
    },

    en: {
      /* ---- shared header / switch ---- */
      "meta.index.title": "War Thunder Planner — Research Trees & Grind Calculator",
      "meta.index.desc":
        "All 20 research trees and the grind calculator for War Thunder: offline, without login, progress stays in your browser.",
      "meta.tree.title": "Research Tree — {nation} {type} | War Thunder",
      "meta.tree.titleFallback": "Research Tree — All Nations | War Thunder",
      "meta.grind.title": "Grind Calculator — Sweden Air Force | War Thunder",
      "meta.header.title": "Research Tree",
      "meta.header.grind": "Grind Calculator",
      "type.aviation": "Aviation",
      "type.army": "Ground (Army)",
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
      "brand.planer": "War Thunder Planner",
      "brand.tagline": "Research trees, targets and grind costs",
      "brand.groundTagline": "Ground (Army) · ownership, research & target plan",
      "brand.grindTagline": "Sweden · Air Force · RP & SL to the target vehicle",
      "nav.home": "Home",
      "nav.tree": "Research Tree",
      "nav.grind": "Grind Calculator",
      "lang.switch": "Switch language",
      "lang.switched": "Language: {lang}.",
      "lang.de": "Deutsch",
      "lang.en": "English",

      /* ---- landing page ---- */
      "index.eyebrow": "Offline planner · no login · no server",
      "index.hero.title": "From the research tree to your target vehicle",
      "index.hero.lead":
        "The planner covers all <b>20 researchable trees</b> from the War Thunder Datamine. Progress, targets and profiles stay in your browser only (<code>localStorage</code>). There is no backend and no database.",
      "index.hero.openTree": "Open research tree",
      "index.hero.openGrind": "Open grind calculator",
      "index.hero.readme": "Notes & data source",
      "index.tree.kicker": "All nations",
      "index.tree.title": "Research Tree",
      "index.tree.copy":
        "10 nations × Aviation and Ground (Army). Clicking a card cycles open → researched → purchased. Add targets with the pin, right-click or the selector; the plan marks target, target path and rank gates.",
      "index.tree.li1": "{count} researchable vehicles",
      "index.tree.li2": "Optimise for minimum RP or minimum SL",
      "index.tree.li3": "Profiles, JSON export/import and share links",
      "index.tree.li4": "Match estimate and spending overview",
      "index.tree.link": "Open tree →",
      "index.grind.kicker": "Sweden · Aviation",
      "index.grind.title": "Grind Calculator",
      "index.grind.copy":
        "Calculates RP, SL, vehicles and rank gates up to the target vehicle. The default is the <b>JAS39E</b> from rank I; starting from rank II and optimising for minimum SL are also possible.",
      "index.grind.li1": "JAS39E from rank I: {rp} RP / {sl} SL",
      "index.grind.li2": "{count} vehicles and {gates} gates in the plan",
      "index.grind.li3": "Gates count purchased vehicles",
      "index.grind.li4": "Crew training can optionally be included",
      "index.grind.link": "Open calculator →",
      "index.note.title": "Data date & source",
      "index.note.body":
        "Trees, costs and rank gates come from the <a href=\"https://github.com/gszabi99/War-Thunder-Datamine\" target=\"_blank\" rel=\"noopener\">War Thunder Datamine</a>. Vehicle names and BRs come from the bundled name cache; new vehicles without a cache entry appear with their ID and BR “—”.",
      "index.note.muted":
        "The container updates <code>grind-data.js</code> on start and then every 24 hours. Your local progress is not affected.",
      "index.foot.static": "War Thunder Planner · static page without a server",
      "index.foot.legal":
        "War Thunder and related trademarks are property of Gaijin Entertainment. Not an official offering.",

      /* ---- tree: header chrome ---- */
      "tree.subtitle": "{nation} · {type} · Ownership, research & target plan",
      "tree.profile.label": "Profile",
      "tree.profile.select": "Active profile",
      "tree.profile.manage": "Profiles…",
      "tree.profile.manageTitle": "Create, rename, delete, import and export profiles",
      "tree.profile.manageTitleActive": "Active profile: {name} · manage profiles",
      "tree.update.badgeTitle": "Data date and last automatic update",
      "tree.update.badge":
        "Data <b id=\"dataDateTop\">–</b> · <span id=\"updateBadgeText\">{update}</span>",
      "tree.store.title": "Progress stays in this browser; export regularly.",
      "tree.store.text": "Saved locally",
      "tree.hint":
        "Progress stays in this browser; export regularly. Back up via <b>Profiles… → Export active profile</b> or <b>Export all profiles</b>.",

      /* ---- tree: toolbar ---- */
      "tree.toolbar.aria": "Tree controls",
      "tree.nation.aria": "Nation",
      "tree.search.placeholder": "Search: name, BR, rank …",
      "tree.search.aria": "Search the tree",
      "tree.targetAdd": "Add target",
      "tree.targetAdd.placeholder": "+ Add target …",
      "tree.objective": "Optimise",
      "tree.objective.rp": "Min. RP",
      "tree.objective.sl": "Min. SL",
      "tree.kindFilter": "Show",
      "tree.kindFilter.aria": "Show premium, event and squadron vehicles",
      "tree.crew": "Crew training",
      "tree.share": "Copy link",
      "tree.reset": "Reset",

      /* ---- tree: sidebar ---- */
      "tree.sidebar.aria": "Types and legend",
      "tree.sidebar.type": "Type",
      "tree.sidebar.heli": "Helicopters",
      "tree.sidebar.naval": "Naval",
      "tree.sidebar.scopeTitle": "Not in scope yet",
      "tree.sidebar.legend": "Legend",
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
      "tree.board.meta": "{count} researchable vehicles · ranks I–{last} · {lines} lines{extras} · {key}",
      "tree.board.metaExtras": " · {count} premium/event/squadron (no RP)",
      "tree.extras.aria": "Premium, event and squadron vehicles",
      "tree.board.foot":
        "Click: open → researched → purchased · right-click or pin: add/remove target · plan: gold target, blue path, orange gate · premium/event/squadron: no RP, prerequisite or gate",
      "tree.meta.researchableSpecials": "{researchable} researchable · {count} extras",
      "tree.meta.researchable": "{count} researchable",
      "tree.line": "Line {n}",
      "tree.rankCorner": "Rank",
      "tree.rankNeeded": "{n} needed",
      "tree.rankNoGate": "no gate",
      "tree.searchCount": "{hits}/{total} matches",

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
      "node.reserveTag": "Reserve",
      "node.optionalTag": "optional",
      "node.owned": "owned",
      "node.reserveCost": "Reserve · 0 RP / 0 SL",
      "node.costResearched": "0 RP · {sl} SL",
      "node.costOpen": "{rp} RP · {sl} SL",
      "node.badgeTarget": "TARGET",
      "node.badgePath": "PATH",
      "node.badgeReady": "BUY",
      "node.badgeGate": "GATE",
      "node.badgeGateLong": "RANK GATE",
      "node.badgeDoneTitle": "Target path already done",
      "node.badgeGateTitle": "Rank gate",
      "node.badgeReadyTitle": "Direct target without prerequisite",
      "node.badgePathTitle": "Target path",
      "node.badgeGateOwnedTitle": "Already owned · counts toward rank gate {rank}",
      "node.badgeOffTitleResearched": "Researched · purchase not part of the current remaining plan",
      "node.badgeOffTitleOwned": "Owned · not needed for the current remaining plan",
      "node.badgeOff": "not in plan",
      "node.badgeGateOwned": "Gate ✓",
      "node.restBuy": "Buy",
      "node.restRest": "Left",
      "node.planOwned": "<span class=\"plan-rest-label\">Buy</span><b>Owned</b><span class=\"plan-rest-zero\">0 RP · 0 SL</span>",
      "node.planDirect": "<span class=\"plan-rest-label\">Buy</span><b>{price}</b><span class=\"plan-rest-zero\">direct · no RP</span>",
      "node.planRestOwned": "<span class=\"plan-rest-label\">Left</span><b>Owned</b><span class=\"plan-rest-zero\">0 RP · 0 SL</span>",
      "node.planRest": "<span class=\"plan-rest-rp\"><b>{rp}</b> RP</span><span class=\"plan-rest-sl\"><b>{sl}</b> SL</span>",
      "node.planTotal": "Plan total: <b>{rp}</b> RP · <b>{sl}</b> SL{crew}",
      "node.planTotalCrew": " · incl. crew",
      "node.planGateCounts": "<span class=\"plan-rest-label\">Gate</span><b>counts</b><span class=\"plan-rest-zero\">owned</span>",
      "node.planOff": "<span class=\"plan-rest-label\">Plan</span><b>not in plan</b><span class=\"plan-rest-zero\">{state}</span>",
      "node.offBuyNotPlanned": "purchase not planned",
      "node.offOwnedNotNeeded": "owned, not needed",
      "node.pinRemove": "Remove target",
      "node.pinAdd": "Add as target",
      "node.pinRemoveAria": "Remove {name} as target",
      "node.pinAddAria": "Add {name} as target",

      /* ---- tree: extras ---- */
      "extras.group": "{kind} <small>{count}</small>",
      "extras.meta": "{premium} premium · {event} event · {squadron} squadron · 0 RP, no gates",
      "extras.panelHead":
        "<b>Premium · Event · Squadron</b><span class=\"muted\">no RP tree and no rank gate · click the card in the tree or here to purchase/remove</span>",
      "extras.chipTitle": "{name} · rank {rank} · {kind} · {price}",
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
      "summary.ownedNoteExtras": " + {owned}/{count} extras",
      "summary.noTargets": "no targets",
      "summary.targetLabel": "{count} targets",
      "summary.targetTitle": "{name} · rank {rank} · BR {br}",
      "summary.targetTitleMulti": "{name} · rank {rank} · {status}",
      "summary.targetNote": "Rank {rank} · {status}",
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
      "summary.crewIncluded": "incl. crew {crew}",
      "summary.slNoCrew": "purchase SL without crew",
      "summary.geSuffix": " · + {ge} GE",
      "summary.partPath": (p) => (p.n === 1 ? "1 target path" : `${p.n} target path`),
      "summary.partGates": (p) => (Number(p.raw) === 1 ? "1 gate" : `${p.n} gates`),
      "summary.partDirect": (p) => (p.n === 1 ? "1 direct" : `${p.n} direct`),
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
      "spent.noteExtras": (p) => ` · ${p.count} ${p.count === 1 ? "extra" : "extras"}${p.ge}${p.unknown}`,
      "spent.noteGe": " ({ge} GE)",
      "spent.noteUnknown": " ({n} without price)",
      "spent.title": "Spending",
      "spent.intro":
        "RP = researched + purchased; SL = purchased; without crew/mods; no partial research; list prices. Extras (premium/event/squadron) have no RP/SL – the <b>Extras</b> column counts them and their known GE prices.",
      "spent.close": "Close spending",
      "spent.closeBtn": "Close",
      "spent.colNation": "Nation",
      "spent.colType": "Type",
      "spent.colOwned": "Owned",
      "spent.colResearched": "Researched",
      "spent.colExtras": "Extras (GE)",
      "spent.colRp": "RP spent",
      "spent.colSl": "SL spent",
      "spent.active": "active",
      "spent.total": "Total ({n} trees)",
      "spent.meta": (p) => `${p.trees} trees · ${p.owned} purchased · ${p.researched} researched · ${p.extras} extras without RP/SL${p.ge}${p.unknown} · list prices, without crew/mods`,
      "spent.metaGe": " · {ge} GE",
      "spent.metaUnknown": (p) => ` · ${p.n} ${p.n === 1 ? "extra" : "extras"} without price`,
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
      "estimate.zeroGames": "0 matches",
      "estimate.direct": "(direct purchase without RP)",
      "estimate.ownedOne": "(target already owned)",
      "estimate.ownedAll": "(all targets owned)",
      "estimate.directDetail": "Premium/event/squadron cost no RP – purchase with {prices}.",
      "estimate.noRestCost": "No remaining cost – no matches needed.",
      "estimate.noPlan": "No valid plan",
      "estimate.noPlanDetail": "Check the target or the plan.",
      "estimate.enterPositive": "Please enter averages greater than 0",
      "estimate.ignored": "Empty or 0 is ignored.",
      "estimate.games": (p) => `${p.n} ${Number(p.raw) === 1 ? "match" : "matches"}`,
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
      "targets.removeAria": "Remove {name} as target",
      "targets.remove": "Remove target",
      "targets.label": "Targets",
      "targets.direct": (p) => `Direct purchase: <b>${p.count}</b> ${p.count === 1 ? "vehicle" : "vehicles"}${p.ge} · no RP`,
      "targets.directAria": (p) => `${p.count} direct ${p.count === 1 ? "purchase" : "purchases"}${p.ge}`,
      "targets.directAriaOne": (p) => `1 direct purchase${p.ge}`,
      "targets.directGe": " · <b>{ge} GE</b>",
      "targets.directAriaGe": ", {ge} GE",
      "targets.restOwned": "Total left: <b>0 RP</b> · <b>0 SL</b> · owned",
      "targets.restOwnedAria": "all targets owned, 0 RP, 0 SL",
      "targets.rest": "Total left: <b>{rp} RP</b> · <b>{sl} SL</b>{ge} · {count} vehicles",
      "targets.restAria": "Total left {rp} RP, {sl} SL{ge}, {count} vehicles",
      "targets.restAriaGe": ", {ge} GE",

      /* ---- tree: gates ---- */
      "gates.aria": "Rank gates",
      "gates.title": "Rank gates",
      "gates.note":
        "Gates count only <b>purchased researchable</b> vehicles. Researched vehicles cost 0 RP, but the purchase SL remain and they only count after purchase. Premium, event and squadron vehicles have no RP cost and meet no rank gate; the gate tiles also mention ownership when it already covers the gate.",
      "gates.ownedNote": "Owned {owned}/{required}",
      "gates.titleAttr": "Rank {rank}: {current} researchable purchased{owned}, plan +{added}",
      "gates.titleOwned": ", {owned} vehicles owned (incl. {extras} extras)",
      "gates.ariaOne": "Rank {rank}: {count} purchased, {plan}",
      "gates.noTargets": "no targets",
      "gates.planAdded": "→ plan +{n}",
      "gates.met": "met",
      "gates.ownedCovers": "covered by ownership",
      "gates.missing": "missing",
      "gates.notNeeded": "not needed",
      "gates.infoOwned": "targets owned · gates not needed",
      "gates.infoDirect": "direct targets · no gates needed",
      "gates.info": "{met}/{needed} gates per plan · highest open target rank {rank}",

      /* ---- tree: plan ---- */
      "plan.aria": "Research plan",
      "plan.title": "Research plan",
      "plan.empty": "No targets selected – pin, right-click or the selector above adds targets.",
      "plan.noPlanTargets": "No valid plan was found for these targets.",
      "plan.noPlan": "No plan available.",
      "plan.zero": "0 RP · 0 SL",
      "plan.ownedOne": "Target already owned.",
      "plan.ownedAll": "All targets already owned.",
      "plan.ownedDetail": "No remaining plan needed – 0 RP / 0 SL.",
      "plan.info": (p) => `${p.count === 1 ? `${p.count} vehicle` : `${p.count} vehicles`} · ${p.rp} RP · ${p.sl} SL${p.ge} · ${p.targets}${p.offPlan}`,
      "plan.ge": " · {ge} GE",
      "plan.targetOne": "1 target",
      "plan.targetMany": (p) => (p.n === 1 ? "1 target" : `${p.n} targets`),
      "plan.offPlan": (p) => (p.n === 1 ? " · 1 outside the plan" : ` · ${p.n} outside the plan`),
      "plan.lineHead": "<b>Line {n}</b>{name}",
      "plan.lineSum": "{count} vehicles · {rp} RP · {sl} SL",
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
      "plan.extrasSum": "{count} vehicles{ge}{sl}{unknown}",
      "plan.extrasSl": " · {sl} SL",
      "plan.extrasUnknown": " · {n} without price",
      "plan.offPlanGateNote": "Counts toward gates (owned): {names}",
      "plan.offPlanOtherNote": "Not in the remaining plan (owned/researched): {names}",
      "plan.moreNames": " … +{n}",
      "plan.emptyNoRest": "No remaining plan.",

      /* ---- tree: notes ---- */
      "notes.title": "Behaviour & notes",
      "notes.meta": "All nations · data date <span id=\"dataDate\">–</span> · <span id=\"updateStatus\">Last update: –</span>",
      "notes.status.title": "Status",
      "notes.status.p1":
        "Clicking a card cycles <b>open → researched → purchased → open</b>. Add a target with the pin button, right-click or the selector; trigger it again to remove it. Several targets per tree are allowed and appear as gold cards and queue chips with a remove button.",
      "notes.status.p2":
        "<b>Premium, event, squadron:</b> The same clicks apply to the dashed cards; they have no prerequisites that are marked automatically. The “Show” section filters which extras appear in the tree and in the panel (“All” shows everything).",
      "notes.status.p3":
        "<b>Prerequisite normalisation:</b> When a node is researched or purchased, the planner automatically marks all prerequisites (main chain and optional parent node) at least in the same status. A toast and the activity log report the added nodes.",
      "notes.status.p4":
        "<b>Undo:</b> When a node is set back to open, the planner removes it and all transitively dependent nodes (later main nodes and their optional children) so no invalid state remains. Toast/log report the count; the target path is then recomputed. Prerequisites are kept.",
      "notes.status.p5":
        "A segment start has no prerequisite. Folder groups appear as optional children; reserve vehicles are free and marked <b>Reserve</b>. Premium, event and squadron vehicles sit next to the tree as dashed <b>extras</b>: no prerequisite, no RP, no gate.",
      "notes.cost.title": "Costs & gates",
      "notes.cost.p1":
        "<b>Purchased</b> = 0 RP / 0 SL and counts toward rank gates. <b>Researched</b> = 0 RP, the purchase SL remain open and they do not count toward gates yet. <b>Open</b> = RP + SL.",
      "notes.cost.p2":
        "<b>Plan in the tree:</b> targets gold (several as well), target path blue, rank gate orange. The remaining line states RP/SL or “owned”; with exactly one target the target card also shows the total plan remainder. The summary states the combined remainder of all targets, vehicle count, gates and the status per target. The order follows the plan list only.",
      "notes.cost.p3":
        "A purchased vehicle requires all its prerequisites to be purchased; the SL sum therefore includes all ancestors. The optimiser fills the gates (<span>{gates}</span>) with the cheapest vehicles and plans the target paths. With several targets the optimal single plans are merged and every node counts once. Min. RP and Min. SL can be toggled; crew training is optional.",
      "notes.cost.p4":
        "<b>Premium, event, squadron:</b> These vehicles appear per tree as dashed cards (in their rank row if the datamine knows line/position) and in the <b>Premium · Event · Squadron</b> section below the tree. They have <b>no RP cost, no prerequisite and no rank gate</b>; a click cycles open → purchased → researched → open (own status only, no prerequisites). The “Show” section filters the display; all researchable vehicles stay visible in the tree. As targets they are <b>direct targets</b>: the plan states only the purchase, remaining RP is 0. If the datamine has a price it is shown as <b>GE</b> on the card; event, marketplace, gift and squadron vehicles show “Price unknown”, because the datamine has no purchase price for them. Modifications are not included. Folder RP discounts are already included in the wpcost values. Source: datamine <span>{source}</span>.",
      "notes.cost.gatesNone": "none",
      "notes.persist.title": "Persistence & sharing",
      "notes.persist.p1":
        "Progress, targets, profiles and settings are stored only in the browser (<b>localStorage</b>). There is no server, no login and no database; this works identically via <code>file://</code> and on static hosting. The badge above shows <b>Saved locally</b>. Clearing browser data, another browser or another device means an empty state – so export regularly as JSON via <b>Profiles…</b>.",
      "notes.persist.p2":
        "<b>Targets per tree:</b> Each nation and type stores its own target list and optimisation. Switching loses no targets. <b>Reset</b> clears the status and target list of the active tree. <b>Copy link</b> writes the current state including all target lists into the address bar; old links with a single target stay valid.",
      "notes.persist.p3":
        "<b>Profiles:</b> The selector above and <b>Profiles…</b> manage several local savegames. Create, rename, delete and switch keep ownership, research, targets and optimisation apart; the active profile stays in localStorage. <b>default</b> is kept. Export/import writes or reads JSON of the active profile or all profiles; import creates a new profile and validates the file without executing code.",

      "notes.scope.title": "Scope & validation",
      "notes.scope.p1":
        "20 researchable trees: 10 nations × Aviation and Ground (Army) with {nodes} researchable nodes. Each tree additionally shows its premium, event and squadron vehicles (from the same datamine shop flags); they are not part of the researchable invariants. Helicopters, naval and cross-links follow later.",
      "notes.scope.p2":
        "Tests: <code>node tools/test-tree.js</code> checks the frozen 55-node snapshot (JAS39E = {rp} RP / {sl} SL / 39 vehicles / 8/8 gates), the live invariants of the current <code>grind-data.js</code> ({nodes} researchable, extras separate), samples for all 20 trees, the plan card roles and remaining costs, re-solving after deviations, off-plan and direct-target markers, the multi-target union, old/new share links and the translation key parity (de/en). <code>python3 tools/test_update_data.py</code> covers the updater and the premium/event/squadron classification. Server tests are not needed because the public page runs without a server.",

      /* ---- tree: update status ---- */
      "update.standby": "Static data",
      "update.none": "Update –",
      "update.standbyTitle":
        "Update status unreachable (static hosting without updater); data date from grind-data.js.",
      "update.noneTitle": "No update status available (e.g. static hosting without updater).",
      "update.lastNone": "Last update: –",
      "update.interval": "every {n}",
      "update.intervalHours": "{n} h",
      "update.intervalSeconds": "{n} s",
      "update.disabled": "disabled",
      "update.okLabel": "Update {date}",
      "update.okNote": "Last update: {date}",
      "update.okTitle":
        "Last successful update: {date}\nData date: {dataDate}\nCommit: {commit}\nInterval: {interval}",
      "update.starting": "Update running…",
      "update.startingNote": "First update run in progress…",
      "update.startingTitle": "Update started: {date}\nData date: {dataDate}\nInterval: {interval}",
      "update.errorLabel": "Update error",
      "update.errorNote": "Last update failed ({date}); the previous data stays online.",
      "update.errorTitle":
        "Last attempt: {date}\nError: {error}\nPrevious data date: {dataDate}\nLast success: {success}",
      "update.unknownError": "unknown",
      "update.disabledLabel": "Auto-update off",
      "update.disabledNote": "Automatic updates disabled (UPDATE_INTERVAL=0).",
      "update.disabledTitle": "Automatic updates are disabled.\nData date: {dataDate}",
      "update.unknownTitle": "Unknown update status: {status}",

      /* ---- tree: profiles ---- */
      "profile.title": "Profiles",
      "profile.intro":
        "Each profile stores ownership, research, targets and optimisation separately. <b>default</b> is kept; import creates a new profile.",
      "profile.close": "Close profiles",
      "profile.nameLabel": "Profile name",
      "profile.namePlaceholder": "e.g. main account",
      "profile.namePlaceholderNamed": "e.g. {name}",
      "profile.create": "Create profile",
      "profile.rename": "Rename active",
      "profile.export": "Export active profile",
      "profile.exportAll": "Export all profiles",
      "profile.import": "Import profile",
      "profile.foot": "The JSON import is validated; no code is executed. Name conflicts get a suffix.",
      "profile.closeBtn": "Close",
      "profile.none": "No profiles loaded.",
      "profile.switchTitle": "Switch to {name}",
      "profile.notDeletable": " · cannot be deleted",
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
      "msg.exported": "Active profile “{name}” exported.",
      "msg.exportedAll": "All {count} profiles exported.",
      "msg.stateLoaded": "State loaded from local storage.",
      "msg.shareLoaded": "State loaded from share link.",
      "msg.prefixLoad": "{n} prerequisites added automatically while loading.",

      /* import validation */
      "imp.objectExpected": "Profile import: object expected.",
      "imp.nameTooLong": "Profile import: name too long (max. 64).",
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
      "imp.tooLarge": "Profile import: file is larger than 1 MiB.",
      "imp.badJson": "Profile import: invalid JSON.",
      "imp.failed": "Profile import failed.",
      "imp.summaryOne": "{name}: {owned} purchased, {researched} researched, {targets} targets",
      "imp.done": "Imported: {summary}",
      "imp.toast": "Profile imported: {name}.",
      "imp.importName": "Import",
      "imp.suffixImport": " (Import)",
      "imp.suffixImportN": " (Import {n})",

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
      "toast.targetAdded": "Target added: {name} · {count} targets.",
      "toast.reset": "Active tree reset: nothing owned, no targets, min. RP.",
      "toast.shareCopied": "Share link copied.",
      "toast.shareManual": "The share link is in the address bar – please copy it manually.",
      "toast.alreadyTarget": "{name} is already a target.",
      "toast.start": "Start: nothing owned, {targets}, min. RP.",

      /* ---- grind ---- */
      "grind.controls.target": "Target vehicle",
      "grind.controls.start": "Start",
      "grind.start.rank1": "Rank I (from BR 1.0, incl. rank I gate)",
      "grind.start.rank2": "Rank II (rank I already done)",
      "grind.controls.objective": "Optimise",
      "grind.objective.rp": "Minimum RP",
      "grind.objective.sl": "Minimum SL",
      "grind.controls.crew": "Also show crew training",
      "grind.preset.rank1": "JAS39E from rank I",
      "grind.preset.rank2": "JAS39E from rank II",
      "grind.preset.sl": "JAS39E · min. SL",
      "grind.preset.reset": "Default",
      "grind.option": "{name} · rank {rank} · BR {br}",
      "grind.sum.rp": "Research Points",
      "grind.sum.sl": "Silver Lions",
      "grind.sum.count": "Vehicles",
      "grind.sum.gates": "Rank gates",
      "grind.note.minRp": "minimum RP",
      "grind.note.sl": "SL-optimised",
      "grind.note.crew": "purchase SL + crew ({crew})",
      "grind.note.noCrew": "purchase SL (crew not included)",
      "grind.note.count": "{path} target path · {gates} gate vehicles",
      "grind.note.allMet": "all met",
      "grind.note.notMet": "not met",
      "grind.targetInfo": "Target: {name} · rank {rank} · BR {br}",
      "grind.byRank.title": "By rank",
      "grind.col.rank": "Rank",
      "grind.col.required": "Required",
      "grind.col.selected": "Selected",
      "grind.col.rp": "RP",
      "grind.col.sl": "SL",
      "grind.col.vehicles": "Vehicles",
      "grind.total": "Total",
      "grind.noPlan": "No valid plan was found for this target.",
      "grind.plan.title": "Research plan",
      "grind.plan.sub": "Target path + cheapest vehicles for the rank gates",
      "grind.plan.none": "No plan.",
      "grind.line": "Line {n}",
      "grind.lineSum": "{count} vehicles · {rp} RP · {sl} SL",
      "grind.tagTarget": "Target",
      "grind.tagPath": "Target path",
      "grind.tagGate": "Rank gate",
      "grind.tagOptional": "Optional",
      "grind.notes.title": "Notes & comparison",
      "grind.gates.title": "Rank gates",
      "grind.gates.text":
        "The gates count <b>purchased</b> vehicles, not only researched ones. That is why the SL purchase costs are part of the calculation.",
      "grind.gates.none": "No rank gates for this target.",
      "grind.compare.title": "Comparison",
      "grind.compare.full": "Whole tree: <b>{rp} RP</b> / <b>{sl} SL</b> ({count} vehicles).<br>",
      "grind.compare.path":
        "Target path only: <b>{rp} RP</b> / <b>{sl} SL</b> ({count} vehicles) – not enough for the gates.<br>",
      "grind.compare.plan": "This plan: <b>{rp} RP</b> / <b>{sl} SL</b> ({count} vehicles).",
      "grind.compare.text": "The target path alone is not enough: only the additional gate vehicles unlock the next ranks.",
      "grind.excluded.title": "Not included",
      "grind.excluded.text":
        "Premium, event and squadron vehicles (cost GE or squadron RP), modifications and optional crew training SL. Crew training can be included above.",
      "grind.source.title": "Source",
      "grind.source.text":
        "Datamine {date} (shop/wpcost/rank) · vehicle names/BR: name cache. Rank gates count purchased vehicles; premium/event/squadron and modifications are not included.",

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
    },
  };
  /* Plural phrases keep a single t() call. In the dictionaries a plural key
     (e.g. "summary.partGates") is a function for that language:
         "summary.partGates": (p) => (p.n === 1 ? "1 Gate" : `${p.n} Gates`)
     t() calls it with the interpolated params; the "…Unit" keys are the same
     phrase without the count (used when the count is part of the phrase).
     Keys are collected with the object's own keys, so functions count as
     entries for the parity check in tools/test-tree.js. */

  const listeners = new Set();
  const missing = [];
  let lang = FALLBACK_LANG;
  let formats = null;
  let dom = env.document || null;

  function normalize(value) {
    const v = String(value || "").toLowerCase();
    if (!v) return "";
    if (v.startsWith("de")) return "de";
    if (v.startsWith("en")) return "en";
    return "";
  }

  /* Reported for diagnostics only. It deliberately does NOT pick the UI
     language: English is the primary language, and a German browser starts in
     English until the visitor chooses Deutsch (switch, ?lang=de or a stored
     choice). */
  function browserLang() {
    let list = [];
    try {
      if (env.navigator) {
        if (Array.isArray(env.navigator.languages) && env.navigator.languages.length) {
          list = env.navigator.languages.slice();
        }
        if (env.navigator.language) list.push(env.navigator.language);
      }
    } catch (err) {
      list = [];
    }
    for (const entry of list) {
      const n = normalize(entry);
      if (n) return n;
    }
    return "";
  }

  function readStored() {
    try {
      const stored = env.localStorage.getItem(LANG_KEY);
      return normalize(stored);
    } catch (err) {
      return "";
    }
  }

  function writeStored(value) {
    try {
      env.localStorage.setItem(LANG_KEY, value);
    } catch (err) {
      /* file:// or private mode: the in-memory choice still works */
    }
  }

  /* ?lang= in the query string (including a query behind the hash) or
     #lang= in the hash. Only "de"/"en" are accepted; anything else is
     ignored and the next rule applies. */
  function readUrlLang() {
    try {
      const location = env.location || {};
      const hash = String(location.hash || "");
      const hashMatch = hash.match(/(?:^#|&)lang=([^&]*)/);
      if (hashMatch) {
        const value = normalize(decodeURIComponent(hashMatch[1]));
        if (value) return value;
      }
      const search = String(location.search || "");
      const params = new URLSearchParams(search);
      const value = normalize(params.get("lang"));
      if (value) return value;
    } catch (err) {
      return "";
    }
    return "";
  }

  /* Language rules (English is primary):
       1. URL ?lang= / #lang= (de or en) wins and is stored,
       2. the stored choice (wt-lang-v1),
       3. English — never navigator.language.                    */
  function initialLang() {
    const url = readUrlLang();
    if (url) {
      writeStored(url);
      return url;
    }
    const stored = readStored();
    if (stored) return stored;
    return FALLBACK_LANG;
  }

  function interpolate(template, params) {
    if (!template) return "";
    if (!params) return template;
    return template.replace(/\{(\w+)\}/g, (match, key) => {
      if (!Object.prototype.hasOwnProperty.call(params, key)) return match;
      const value = params[key];
      return value == null ? "" : String(value);
    });
  }

  function formatNumber(n, options) {
    const value = Number(n) || 0;
    if (!formats) return String(Math.round(value));
    try {
      return formats.number.format(options ? Number(value.toFixed(options)) : Math.round(value));
    } catch (err) {
      return String(Math.round(value));
    }
  }

  function n(value) {
    return formatNumber(value);
  }

  /* One lookup that understands plural stubs: if a key resolves to a string
     containing plural{ … }, expand it with the count from params. */
  function t(key, params) {
    const dict = DICT[lang] || DICT[FALLBACK_LANG];
    let template = dict[key];
    if (template === undefined) {
      if (missing.indexOf(key) === -1) missing.push(key);
      template = DICT[FALLBACK_LANG][key];
      if (template === undefined) return key;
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
    return Object.prototype.hasOwnProperty.call(DICT[lang], key);
  }

  function roman(r) {
    const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV", "XV", "XVI", "XVII", "XVIII", "XIX", "XX"];
    const value = Number(r);
    return ROMAN[value] || String(r);
  }

  /* Intl locale for the active (or given) UI language, used for number/date
     formatting and Intl.Collator. German uses de-DE (the project's existing
     formatting), English en-US, so a switch only swaps separators. */
  function indexLocale(l) {
    const value = l == null ? lang : l;
    return value === "de" ? "de-DE" : "en-US";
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
    const date = value instanceof Date ? value : new Date();
    try {
      return formats.time.format(date);
    } catch (err) {
      return "";
    }
  }

  function formatPrice(node, options) {
    const core = (options && options.core) || env.WTTreeCore;
    if (core && typeof core.priceText === "function") {
      return core.priceText(node, { lang, t, n });
    }
    return "";
  }

  function kindLabel(kind) {
    return t(`kind.${kind}` === "kind." ? "kind.researchable" : `kind.${kind}`);
  }

  function buildFormats() {
    const locale = lang === "de" ? "de-DE" : "en-US";
    formats = {
      locale,
      number: new Intl.NumberFormat(locale),
      decimal00: new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      dateTime: new Intl.DateTimeFormat(locale, {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }),
      time: new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }),
    };
  }

  /* CSS selectors by annotation name. */
  const ATTRS = {
    "data-i18n": ["text"],
    "data-i18n-html": ["html"],
    "data-i18n-title": ["title"],
    "data-i18n-aria-label": ["aria-label"],
    "data-i18n-placeholder": ["placeholder"],
    "data-i18n-doc": ["doc"],
  };

  function setDocTitle(key) {
    if (!key) return;
    const value = t(key);
    if (value && value.indexOf("[missing:") === 0) return;
    dom.title = value;
  }

  function apply(root) {
    const doc = dom;
    if (!doc) return;
    const scope = root || doc;
    doc.documentElement.lang = lang;
    /* <title> keeps its data-i18n key as the "page default" marker: tree.js
       overwrites document.title with the active tree after the first boot pass
       (and re-renders it on a language switch). Whenever the current title is
       just a static page default of either language (the markup fallback or an
       earlier apply), the annotation still wins, so the boot pass applies the
       stored/URL language; a page-owned title is left alone. */
    const titleEl = doc.querySelector ? doc.querySelector("title") : null;
    const before = doc.title;
    const pageOwnsTitle = () =>
      !!before &&
      ["de", "en"].every((l) => ["meta.tree.titleFallback", "meta.index.title", "meta.grind.title"].every((key) => DICT[l][key] !== before));
    const ownsTitle = !!titleEl && titleEl.hasAttribute("data-i18n") && pageOwnsTitle();
    for (const [attr, kinds] of Object.entries(ATTRS)) {
      const nodes = scope.querySelectorAll ? scope.querySelectorAll(`[${attr}]`) : [];
      for (const node of nodes) {
        const key = node.getAttribute(attr);
        if (!key) continue;
        if (node === titleEl && ownsTitle) continue;
        const value = t(key);
        for (const kind of kinds) {
          switch (kind) {
            case "text":
              node.textContent = value;
              break;
            case "html":
              node.innerHTML = value;
              break;
            case "doc":
              setDocTitle(key);
              break;
            default:
              node.setAttribute(kind, value);
          }
        }
      }
    }
    const metaKeys = scope.querySelectorAll ? scope.querySelectorAll("[data-i18n-meta]") : [];
    for (const node of metaKeys) {
      const key = node.getAttribute("data-i18n-meta");
      if (key) setDocTitle(key);
    }
    /* A meta description with a key of its own keeps its text for SEO and
       no-script readers; the language switch still translates it. */
    const descEl = doc.querySelector ? doc.querySelector('meta[name="description"][data-i18n-title]') : null;
    if (descEl) {
      const key = descEl.getAttribute("data-i18n-title");
      const value = t(key);
      if (value && value !== key) descEl.setAttribute("content", value);
    }
    const selects = scope.querySelectorAll ? scope.querySelectorAll("[data-i18n-option]") : [];
    for (const node of selects) {
      const key = node.getAttribute("data-i18n-option");
      if (key) node.textContent = t(key);
    }
    syncSwitches();
    doc.documentElement.setAttribute("data-lang", lang);
  }

  /* Mark an element for translation with a dynamically built key (e.g. a
     nation or status label). An optional attribute name (title,
     aria-label, placeholder) is translated instead of the text content. */
  function mark(el, key, attribute) {
    if (!el) return;
    const attr = attribute || "i18n";
    el.setAttribute(`data-${attr}`, key);
    return el;
  }

  function syncSwitches() {
    const doc = dom;
    if (!doc) return;
    for (const btn of doc.querySelectorAll("[data-lang-set]")) {
      const active = btn.getAttribute("data-lang-set") === lang;
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.classList.toggle("active", active);
      const label = btn.getAttribute("data-lang-label");
      if (label) btn.title = t(label);
    }
    const current = doc.querySelector("[data-lang-current]");
    if (current) current.textContent = lang.toUpperCase();
  }

  function setLang(next) {
    const value = normalize(next) || FALLBACK_LANG;
    lang = value;
    buildFormats();
    if (dom) apply();
    for (const listener of [...listeners]) {
      try {
        listener(lang);
      } catch (err) {
        /* one broken re-render must not stop the others */
      }
    }
    return lang;
  }

  function choose(next, options) {
    const value = normalize(next);
    if (!value) return lang;
    writeStored(value);
    if (value === lang) {
      if (!(options && options.quiet)) syncSwitches();
      return lang;
    }
    return setLang(value);
  }

  function onChange(listener) {
    if (typeof listener !== "function") return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function bindSwitch() {
    const doc = dom;
    if (!doc) return;
    const handler = (event) => {
      const btn = event.target && event.target.closest ? event.target.closest("[data-lang-set]") : null;
      if (!btn) return;
      event.preventDefault();
      const value = normalize(btn.getAttribute("data-lang-set"));
      if (!value || value === lang) return;
      choose(value);
      try {
        dom.body.dispatchEvent(new CustomEvent("wt-lang-changed", { detail: { lang: value } }));
      } catch (err) {
        /* optional hook for page scripts */
      }
    };
    doc.addEventListener("click", handler);
  }

  function init() {
    lang = initialLang();
    buildFormats();
    if (dom) bindSwitch();
    return lang;
  }

  /* Diagnostics for the tests and the smoke run. */
  function missingKeys() {
    return missing.slice();
  }

  function resetMissing() {
    missing.length = 0;
  }

  function lookup(l, key) {
    return DICT[l] && DICT[l][key];
  }

  function keys(l) {
    return Object.keys(DICT[l] || {}).sort();
  }

  global.WT_I18N = {
    LANG_KEY,
    LANGS,
    FALLBACK_LANG,
    DICT,
    init,
    apply,
    setLang,
    choose,
    t,
    has,
    n,
    roman,
    kindLabel,
    formatPrice,
    dateTime,
    timeOnly,
    indexLocale,
    syncSwitches,
    mark,
    onChange,
    getLang: () => lang,
    getFormats: () => formats,
    browserLang,
    normalize,
    missingKeys,
    resetMissing,
    lookup,
    keys,
    interpolate,
  };
})(typeof window !== "undefined" ? window : globalThis);
