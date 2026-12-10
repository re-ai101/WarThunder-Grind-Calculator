# War Thunder Planer

Ein kleiner, komplett offline nutzbarer Planer für Forschungsbäume, Ziele und
RP-/SL-Kosten in War Thunder. Die Seite zeigt alle **20 researchable Bäume**
(10 Nationen × Aviation und Ground/Army), verwaltet Besitz, Forschung und
Ziele im Browser und rechnet **alle** Kalkulationen im Forschungsbaum: Ziel,
Optimierung (minimale RP bzw. minimale SL), Rest-RP/SL, Rank-Gates,
Crew-Training und Startrang. Einen separaten Grind-Rechner gibt es nicht mehr;
`grind.html` leitet nur noch alte Lesezeichen auf `tree.html` um.

Die frühere Wiki-Feature-Filter-Seite (MAWS, ESA, SARH usw.) und die
Wiki-Scraper sind entfernt. Es gibt nur noch den Tree-Planer. Datenquelle
ist ausschließlich das [War-Thunder-Datamine](https://github.com/gszabi99/War-Thunder-Datamine);
Namen, BRs (RB) und Ränge werden direkt aus dem Datamine gelesen und beim
ersten Containerstart bzw. bei jedem neuen Datamine-Commit automatisch
aktualisiert.

Die Oberfläche ist primär **englisch** („War Thunder Planner“); **Deutsch**
bleibt vollständig über den `DE | EN`-Schalter erreichbar (siehe
[Sprache](#sprache-english--deutsch)).

## Öffnen

`index.html` doppelklicken. Es wird kein Webserver, kein Login und keine
Internetverbindung benötigt. Die Landingpage verlinkt nur noch:

- `tree.html` — Forschungsbaum aller Nationen inkl. Rechner

`grind.html` bleibt als minimale Weiterleitung (Meta-Refresh + Link, ohne
Rechner) erhalten, damit alte Lesezeichen nicht ins 404 laufen.

Fortschritt, Profile und Ziele bleiben ausschließlich im Browser
(`localStorage`); es gibt keinen Server und keine Datenbank. Backup und Umzug
laufen über JSON-Export/Import im Profil-Dialog. Details unter
[Fortschritt im Browser](#fortschritt-im-browser).

Für eine lokale Vorschau über HTTP genügt ein statischer Server:

```bash
python3 -m http.server 8765
```

und <http://127.0.0.1:8765> öffnen. Für ein fertiges nginx-Image siehe
[Docker / Podman](#docker--podman-container).

## Oberfläche (Tailwind CSS + DaisyUI)

Die Seiten nutzen **Tailwind CSS 3.4** und **DaisyUI 4.12** mit dem
normalen DaisyUI-Dark-Theme (`<html lang="en" data-theme="dark">`). Es gibt
kein eigenes Theme, keine eigene Farbpalette, kein CDN und keine externen
Fonts. Die Komponenten (`btn`, `card`, `badge`, `input`, `select`, `table`,
`modal`, `alert`, `tabs`, `tooltip`, `progress` usw.) und Utilities stehen im
gebauten Stylesheet; die früheren eigenen CSS-Dateien enthalten nur noch
dynamische Zustände und die Tree-Grid-/Verbindungsgeometrie.

Build (einmalig bzw. nach UI-Änderungen):

```bash
pnpm install
pnpm build
```

`pnpm-lock.yaml` pinnt die Toolchain. `node_modules/` ist Build-only und
gitignored. Das Ergebnis `assets/app.css` wird **eingecheckt**, damit ein
frischer Clone und `file://` ohne Node/npm funktionieren. Quellen:
`input.css` (Tailwind-Direktiven), `tailwind.config.js` (DaisyUI-Plugin, nur
`dark`), `style.css` (Zustände/Status) und `tree.css` (Grid-/Layout-Geometrie).
Das Dockerfile baut das CSS in einer Node-Stage neu
(`pnpm install --frozen-lockfile && pnpm build`) und kopiert nur
`assets/app.css` in die nginx-Runtime; `node_modules` und die package-Dateien
landen nicht im Image.

## Sprache (English / Deutsch)

Der Planer ist zweisprachig: **Englisch ist die primäre Sprache**, **Deutsch**
bleibt vollständig als zweite Sprache erhalten. Jede Seite hat oben einen
Schalter `DE | EN`; ein Klick wechselt sofort alle sichtbaren Texte, ohne den
Fortschritt, die Ziele oder ein offenes Formular zu verlieren.

- **Standard: Englisch.** Ein Erststart ohne gespeicherte Wahl öffnet die Seite
  auf Englisch – unabhängig von der Browsersprache (`navigator.language`). Auch
  ein deutscher Browser startet auf Englisch.
- **Deutsch aktivieren:** über den `DE`-Schalter, einmalig per `?lang=de` bzw.
  `#lang=de` oder weil früher `Deutsch` gewählt wurde.
- **Auswahl:** wird unter `wt-lang-v1` in `localStorage` gespeichert und
  überlebt Reloads und Share-Links. Ein gespeichertes `de` bleibt `de`, bis
  der Nutzer zurück auf `EN` wechselt.
- **Sprachreihenfolge:** URL `?lang=`/`#lang=` (nur `de`/`en`) gewinnt und
  wird gespeichert → gespeicherte Wahl → **`en`**. Ungültige oder fehlende
  Werte fallen auf die nächste Regel zurück, am Ende immer `en`.
- **Statisches HTML und SEO:** die Seiten tragen `<html lang="en">` und
  englischen Fallback-Text (`<title>`, `meta description`, Texte). `boot-i18n.js`
  ersetzt Titel/Beschreibung beim Sprachwechsel (DE: „War Thunder Planer —
  Forschungsbaum & Zielplan“); das `data-i18n`-Attribut auf `<title>`
  bleibt als Seiten-Default erhalten, auch wenn `tree.js` den Titel später
  durch den aktiven Baum ersetzt.
- **Share-Links und Profile bleiben sprachunabhängig:** Der Link enthält nur
  IDs, Status und Ziele; Empfänger sehen ihn in ihrer eigenen Sprache
  (ohne gespeicherte Wahl: Englisch). Dasselbe gilt für JSON-Exporte (keine
  Texte, nur kanonische IDs).
- **Zahlen und Datum** folgen der Sprache: Deutsch `de-DE` (`3.641.000`,
  `9.270 GE`, `09.12.2026, 06:49`), Englisch `en-US` (`3,641,000`,
  `9,270 GE`, `12/09/2026, 06:49 AM`). Die Daten selbst ändern sich nicht.
- **Eigennamen bleiben:** Fahrzeug‑, Nations‑ und Liniennamen kommen aus dem
  Datamine und werden nicht übersetzt (`JAS39E`, `B17B`, `AKT`, `ATTACK`);
  übersetzt sind alle UI-Texte, Status (offen/erforscht/gekauft ↔
  open/researched/purchased), Plan‑Badges (ZIEL/PFAD/GATE/„nicht im Plan“/
  „Gate ✓“ ↔ TARGET/PATH/GATE/„not in plan“/„Gate ✓“), Kind‑Tags (Staffel ↔
  Squadron), „Preis unbekannt“ ↔ „Price unknown“ usw.

### Technik

- `i18n.js` ist das zentrale Modul (`window.WT_I18N`): Wörterbücher `de`/`en`,
  `t(key, params)` mit `{platzhalter}`, `n()` für Zahlen, `roman()` für Ränge,
  `formatPrice()`, `dateTime()`, Sprachwahl und der Header‑Schalter.
- `boot-i18n.js` lädt die Sprache (URL → gespeichert → `en`) und wendet die
  HTML‑Annotationen
  (`data-i18n`, `data-i18n-html`, `data-i18n-title`, `data-i18n-aria-label`,
  `data-i18n-placeholder`) an, bevor die Seite sichtbar wird.
- Seiten‑Skripte (`tree.js`, `index.js`) rendern alle dynamischen
  Texte über `t()`/`n()` und registrieren sich mit `WT_I18N.onChange(...)`:
  beim Sprachwechsel werden Plan, Summary, Gates, Badges, Modals, Toasts und
  das Aktivitätslog aus dem unveränderten Zustand neu gerendert. Log‑ und
  Toast‑Einträge speichern Keys + Parameter, nicht fertige Texte.
- **Fallback‑Regeln:** fehlt ein Key in der gewählten Sprache, wird der
  englische Text genutzt (Fallback `en`); fehlt er auch dort, liefert `t()`
  den Key zurück und vermerkt ihn in `WT_I18N.missingKeys()`. Der Browser‑Proof
  schlägt fehl, wenn dort etwas steht.
- **Key‑Parität ist getestet:** `node tools/test-tree.js` prüft, dass `de` und
  `en` dieselben 513 Keys mit denselben Platzhaltern haben, dass alle
  `data-i18n*`‑Attribute und alle `t()`/`callMessage()`‑Keys existieren, dass
  Deutsch ohne Annotation im HTML‑Körper oder in `aria-label`/`title`/
  `placeholder` vorkommt und dass die Formatierung (Zahlen, GE‑Preise,
  Plural, Datum) pro Sprache stimmt. Zusätzlich: Erststart ohne Wahl ist `en`
  (auch bei `navigator.language=de-DE`), gespeichertes `de` bleibt erhalten,
  `?lang=de`/`#lang=de` gewinnt und wird gespeichert, unbekannte Werte fallen
  auf `en`, und alle Seiten deklarieren `<html lang="en">` mit englischem
  `<title>`/`description`. Dadurch gibt es keine Lücke: ein neuer Text
  braucht einen Eintrag in **beiden** Wörterbüchern.

Eigene Texte ändern: den Key in `i18n.js` (`DICT.de` **und** `DICT.en`),
im HTML mit `data-i18n="…"` markieren oder im Skript `t("…")` verwenden,
dann `node tools/test-tree.js` laufen lassen.

## Forschungsbaum

`tree.html` zeigt alle **20 researchable Bäume**: 10 Nationen × Aviation und
Ground (Army). Jeder Baum hat Ränge als Zeilen und Linien als Spalten; die
Zahl der Linien, Ränge und Gates kommt aus den Daten. Unbekannte Liniennamen
fallen auf `Linie N` zurück. Es wird immer nur der aktive Baum gerendert; die
übrigen Bäume werden erst beim Wechsel als Kern erzeugt.

Neben den researchable Knoten zeigt jeder Baum seine **Premium-, Event- und
Staffel-Fahrzeuge** (siehe [Premium, Event, Staffel](#premium-event-staffel)) in
einer eigenen Spalte **Premium · Event · Staffel** rechts neben dem
gescrollten Baum. Die Spalte ist eine **geordnete Liste mit einem festen,
abgeschlossenen Block pro Rang**: jeder Block trägt seinen eigenen Kopf
(`I · 6 nötig · 2 Extras`), darunter genau die Karten dieses Rangs und den
Besitzhinweis fürs Gate. Die Karten liegen also immer unter ihrem
Rang-Etikett, und ein Block wächst nie in den Nachbarrang hinein (kein
Ausrichten über Zeilenhöhen, kein Überlappen). Ränge ohne Extras bleiben als
leerer Block stehen, damit die Rangfolge vollständig bleibt; Extras ohne Rank
im Datamine landen in einem eigenen Block „Ohne Rank“ und in keinem Rang.
Auf schmalen Bildschirmen (< 820 px) wandert die Spalte unter den Baum. Die
researchable Ketten, Gates und Kosten bleiben von der Darstellung unberührt.

- **Nation/Typ:** Die zehn Nationen-Tabs und Aviation/Ground (Army) sind
  aktiv. Helikopter und Marine bleiben als Platzhalter deaktiviert.
- **Klick** auf eine Karte: offen → erforscht → gekauft → offen. Das gilt auch
  für Premium-/Event-/Staffelkarten in der rechten Spalte; dort ändert sich nur
  der eigene Status (keine Vorgänger). Besitz zählt aber als Fahrzeug für das
  Rank-Gate seines Rangs (siehe unten).
- **Anzeige-Filter:** „Alle“, „Researchable“, „Premium“, „Event“ und
  „Staffel“ filtern, welche Extras in der rechten Spalte erscheinen (die
  Rang-Blöcke bleiben stehen, nur ihre Karten fehlen); die researchable Bäume
  selbst werden nie ausgeblendet.
- **Pin-Button, Rechtsklick oder Auswahl** fügt ein Ziel hinzu bzw. entfernt
  es wieder (Toggle). Mehrere Ziele pro Baum sind erlaubt; die Zielkarten sind
  alle gold markiert, die Queue-Chips über dem Baum zeigen Name, Status und
  einen Entfernen-Button.
- **Zielliste pro Baum:** Jede Nation/Typ-Kombination merkt sich eine Liste
  von Zielen und eine Optimierung getrennt. Ein Wechsel verliert keine Ziele.
  Ein frischer Baum startet mit seinem `targetDefault`; **Reset** leert die
  Zielliste des aktiven Baums vollständig.
- **Zustände global:** Besitz/Forschung sind über alle Bäume gemeinsam; die
  Vorgänger-Normalisierung läuft pro Baum. Erforschen/Kaufen markiert alle
  Vorgänger automatisch mit (Toast + Aktivitätslog). Zurücknehmen entfernt den
  Knoten und alle transitiv abhängigen Knoten, damit der Zustand
  präfix-geschlossen bleibt; Vorgänger bleiben erhalten.
- **Reserven:** Rank-I-Reserven sind kostenlos und als **Reserve** markiert.
- **Folder:** Folder-Gruppen erscheinen als optionale Kinder. Die in
  `wpcost.blkx` hinterlegten Folder-RP-Rabatte sind bereits in den
  Knotenkosten enthalten; es wird kein zusätzlicher Rabatt angewendet.
- **Kosten:** Gekauft = 0 RP / 0 SL und zählt für Rank-Gates. Erforscht =
  0 RP, Kauf-SL bleibt offen und zählt erst nach dem Kauf für Gates. Offen =
  RP + SL. Ein Kauf setzt alle Vorgänger-Käufe voraus; die SL-Summe enthält
  daher alle Vorfahren. Premium/Event/Staffel haben **keine RP-Kosten und
  keine Vorstufe**; ihr Preis steht (falls im Datamine vorhanden) als GE an der
  Karte, sonst als „Preis unbekannt“. **Rank-Gate:** Jedes besessene Extra
  zählt als **genau ein Fahrzeug seines eigenen Rangs**. Für Rang R gilt
  `(gekaufte researchable Fahrzeuge von R) + (besessene Extras von R) >=
  needBuy(R)`. Es gibt keine Gewichtung nach Art oder Preis, kein Bonus und
  keine Doppelzählung; mehr Extras als nötig werden am Gate gekappt (Bedarf
  bleibt die Obergrenze), und Extras aus Rängen ohne Gate oder ohne Rank
  zählen nirgends. Beispiel: ein Premium in Rang IV zählt als 1 Fahrzeug von
  Rang IV — bei `needBuy = 6` fehlen dann noch 5. Gate-Kachel, Plan,
  Rest-RP/SL und die Off-Plan-Markierung („zählt fürs Rank-Gate“) rechnen alle
  mit derselben Regel.
- **Optimierer:** Restplan zu allen Zielen des aktiven Baums inkl. der
  dynamischen Rank-Gates, umschaltbar auf minimale RP oder minimale SL. Die
  Gate-Zahlen kommen aus `needBuyToOpenNextInEraAircraft1..N` bzw.
  `needBuyToOpenNextInEraTank1..N`. Der Solver ist für die großen Bäume
  optimiert (dichte Zustandsarrays statt String-Maps); der größte Baum
  (USA Aviation, 134 Knoten) bleibt bedienbar. Bei mehreren Zielen wird pro
  Ziel ein optimaler Einzelplan gelöst und die Pläne werden zur **Union**
  vereinigt: jeder Fahrzeugknoten zählt einmal, Gates werden nur einmal
  erfüllt, der kombinierte Plan ist gültig und präfix-geschlossen. Diese Union
  ist nicht zwingend das globale Optimum eines Mehrziel-Solvers; die
  Einzelpläne und die kombinierten Kosten sind trotzdem exakt ausgewiesen.
- **Startrang:** Die Auswahl **Start** („ab Rank I (ganzer Baum)“ bis „ab Rank
  IX“) setzt pro Baum den Rang, ab dem der Restplan gilt: Die Gates darunter
  gelten als erledigt (siehe [Startrang im Rechner](#rechner-im-tree-früherer-grind-rechner)).
  „ab Rank I“ ist der klassische Plan aus dem leeren Baum.
- **Schnellstart:** Die Buttons **JAS39E ab Rank I**, **JAS39E ab Rank II**,
  **JAS39E · min. SL** und **Standard** setzen (bei Bedarf nach Wechsel auf
  Schweden Aviation) Ziel JAS39E, Optimierung und Startrang; „Standard“
  stellt das Ziel des aktiven Baums, Min. RP und Rank I wieder her. Die
  Voreinstellungen sind die des früheren Grind-Rechners.
- **Plan im Baum:** Der kombinierte Restplan wird direkt auf den Karten
  sichtbar. **Ziel** ist gold (auch mehrere), **Zielpfad** blau und
  **Rank-Gate** orange markiert. Jede Plan-Karte zeigt ihre Restkosten
  (offen = RP + SL, erforscht = 0 RP + Kauf-SL, gekauft = „Besitz“ 0/0); bei
  genau einem Ziel zeigt die Zielkarte zusätzlich den Gesamtrest. Bereits
  erledigte Vorgänger bleiben dezent als Pfad markiert. Gekaufte oder
  erforschte Fahrzeuge außerhalb des Restplans werden als **Gate ✓** (zählt
  für ein Rank-Gate) oder **nicht im Plan** markiert; die Planliste nennt sie
  zusätzlich in einer Fußnote. So bleibt ein korrektes No-op von einem
  veralteten Plan unterscheidbar. Die Reihenfolge zeigt ausschließlich die
  Planliste. Die Zusammenfassung nennt für alle Ziele den kombinierten
  Rest-RP/SL, die Fahrzeugzahl, Gates und den Status je Ziel
  (offen/erforscht/gekauft). Alles aktualisiert sich live bei Klick-Zyklus,
  Ziel-Toggle, Zielwechsel, Min. RP/Min. SL, Startrang, Schnellstart,
  Crew-Toggle, Nation/Typ-Wechsel,
  Reset und Reload. Sind alle Ziele gekauft, sind die Restkosten 0; sind nur
  einige gekauft, enthält der Plan nur die übrigen Ziele.
- **Direktziel:** Premium/Event/Staffel lassen sich per Pin/Rechtsklick/Auswahl
  als **direktes Ziel** setzen. Der Plan enthält dann nur den Kauf (kein RP,
  kein Pfad, kein Gate); bei gemischten Zielen steht das Extra als eigener
  „Direktkauf“-Abschnitt im Plan und die RP/SL-Summe bleibt die des
  researchable Plans. Ist das Extra im Besitz, ist es „Ziel bereits im
  Besitz“.
- **Spiele-Schätzung:** Unter der Zusammenfassung lassen sich **Ø RP** und
  **Ø SL pro Spiel** eintragen. Der Planer teilt die aktuell angezeigten
  Restkosten (inkl. gewählter Optimierung und Crew-Training) durch die
  Durchschnitte, rundet auf und nimmt das Maximum, weil beide Ressourcen pro
  Spiel gleichzeitig verdient werden. Beide Teilwerte und die limitierende
  Ressource werden angezeigt; leere, 0- oder negative Eingaben werden
  ignoriert. Die Werte bleiben in `localStorage` (`wt-tree-estimate-v1`) über
  Reload und `file://` erhalten, gehören nicht zum Profil-Payload oder
  Share-Link und werden vom Reset nicht gelöscht.
- **Ausgaben:** Die Zusammenfassung zeigt für den aktiven Baum kompakt
  „Ausgegeben: X RP / Y SL“. Der Button **Ausgaben** öffnet eine Übersicht
  aller 20 Bäume mit Nation, Typ, Besitz, Erforscht, **Extras (GE)** sowie
  ausgegebenen RP und SL, Gesamtzeile und hervorgehobenem aktiven Baum. Die Tabelle ist auf
  schmalen Bildschirmen scrollbar. Formel: **RP = erforscht + gekauft; SL =
  gekauft**; Crew, Mods und Teil-Forschung zählen nicht, es gelten
  Listenpreise. Die Werte werden bei jedem Öffnen aus den aktuellen States
  berechnet (`WTTreeCore.computeSpent`), nicht gespeichert.
- **Reset:** leert nur den aktiven Baum (Status, **Zielliste**, Optimierung,
  Startrang, Crew, Suche), nicht die anderen Nationen.
- **Share-Link:** Der Hash enthält den aktiven Baum, alle Ziellisten (IDs,
  Optimierung, Startrang) und den globalen Status. Neue Links speichern `trees[key].ids`; alte v1/v2-Links mit
  einem `t`/`targetId` werden weiter gelesen und als Einzelziel übernommen.
  Beim Öffnen wird der richtige Baum ausgewählt.
- **Profile:** Der Profil-Selector im Header und das Modal **Profile…**
  verwalten mehrere Spielstände. Anlegen, Umbenennen, Löschen und Wechseln
  isolieren Besitz, Forschung, Ziellisten und Optimierung. Das aktive Profil
  steht in `localStorage`; ein Wechsel lädt Zustand, Ziele, Summary, Ausgaben
  und Plan neu. **default** bleibt immer erhalten und ist nicht löschbar.
- **Import/Export:** Das aktive Profil lässt sich als JSON exportieren
  (Name, `owned`/`researched`, Ziele pro Baum, Optimierung, optional
  `avgRp`/`avgSl`/`crew`) und über eine Datei wieder importieren. Import legt
  ein neues Profil an, validiert IDs und Längen, führt keinen Code aus und
  ergänzt bei Namenskonflikten ein Suffix (`(Import)`, `(Import 2)`).
  Zusätzlich gibt es ein Gesamtbackup aller Profile.

### Fußzeile (bewusst kurz)

Die Seiten enden absichtlich mit einer kurzen, nutzernahen Fußzeile; die
früheren technischen Erklärtblöcke sind aus der Oberfläche entfernt. Was
dort stand, bleibt hier für Betrieb und Entwicklung dokumentiert:

- **`index.html`:** Hero-Satz (20 Bäume, Fortschritt bleibt im Browser, kein
  Login/kein Server), Tree-Karte, JAS39E-Beispiel, dann nur noch der
  Disclaimer (`index.foot.legal`). Entfernt: Karte „Datenstand & Quelle“
  (Datamine-Link, „Namen/BR aus dem Name-Cache, neue Fahrzeuge mit ID und
  BR „—““, Container aktualisiert `grind-data.js` alle 24 h), der Satz zum
  früheren Grind-Rechner (`index.cost.note`), der README-Link
  (`index.hero.readme`) und der Server-Hinweis `index.foot.static`. Die
  Datamine-Quelle steht jetzt in der Baum-Fußzeile (`notes.data`).
- **`tree.html`:** `section.tree-notes` enthält drei Zeilen: Datenstand +
  Quellenlink (`notes.data`: „Data: 09.12.2026 · 20 researchable trees ·
  War Thunder Datamine“), den Export-Hinweis (`notes.privacy`) und den
  Disclaimer (`notes.legal`). Entfernt: `notes-grid` mit „Status“, „Costs &
  gates“, „Persistence & sharing“ und „Scope & validation“ (Klickzyklen,
  Vorgänger-Normalisierung, Undo, Extras-Ranking, localStorage-Schlüssel,
  `file://`, Testbefehle, 55-Knoten-Snapshot) samt der dynamischen Einlagen
  `#notesTests`, `#notesScope`, `#notesCostGates` und `#sourceDate`; die
  Verhaltensregeln stehen in [Forschungsbaum](#forschungsbaum) und
  [Fortschritt im Browser](#fortschritt-im-browser).
- **Hinweis über dem Baum (`tree.hint`) und Badge `Saved locally`:** nur noch
  ein Satz („Fortschritt bleibt in diesem Browser; über Profile…
  regelmäßig exportieren“), keine Menüpfade oder JSON-Details.
- **Update-Badge (`#updateBadge`):** zeigt nur den Datenstand
  (`Data 09.12.2026` / `Stand 09.12.2026`, mobiles Datum via
  `I18N.dateTime()`), keinen Commit, kein Intervall und keinen Fehlertext.
  Bei `status: error` bleibt `Data …` stehen und der Tooltip nennt den letzten
  erfolgreichen Stand (`tree.update.stale`); der alte Stand wird weiter
  ausgeliefert. Alle Updater-Details (fertig/erster Start/Fehler, Commit,
  `UPDATE_INTERVAL`, `lastAttempt`) stehen weiter in `/update-status.json`
  und in den Container-Logs (`docker logs …`, siehe
  [Automatisches Datenupdate](#automatisches-datenupdate)).
- **Erster Start ohne Datenstand:** `boot.loadingData*` bleibt („Daten werden
  noch geladen“, Reload alle 30 s), nennt aber weder Datamine noch
  Update-Lauf.
- **Tests:** `node tools/test-tree.js` hält die Fußzeile fest (keine
  `update.*`-/`notes.*`-Technik-Keys, keine Technikwörter wie `localStorage`,
  `Datamine`, `Container`, `Commit`, 24 h, `file://`, Testbefehle; die
  Quellenzeile `notes.dataSource` ist erlaubt, weil sie nur verlinkt) und
  `tools/browser_smoke.mjs` prüft live Höhe (~80 px), drei Absätze,
  Datenstand, Quelle, Export-Hinweis und Disclaimer in EN und DE.
- **`boot-i18n.js`:** wendet die Übersetzungen sofort und nach
  `DOMContentLoaded` an; die Fußzeile (und jeder andere annotierte Block
  unterhalb des `<head>`) ist dadurch schon beim ersten Render in der
  gewählten Sprache. `tree.js` füllt `#dataDate` nach jedem Sprachwechsel neu.

### Researchable Fahrzeuge pro Nation/Typ

| Nation | Aviation | Ground (Army) |
| --- | ---: | ---: |
| USA | 134 | 95 |
| Deutschland | 131 | 118 |
| UdSSR | 126 | 117 |
| Großbritannien | 114 | 101 |
| Japan | 107 | 72 |
| China | 71 | 76 |
| Italien | 89 | 86 |
| Frankreich | 85 | 83 |
| Schweden | 56 | 76 |
| Israel | 39 | 50 |

Stand: Datamine-Commit `cf2ddfb1`, 09.12.2026. Die researchable Zahlen sind
gegenüber früher unverändert; Premium-, Event- und Staffelfahrzeuge stehen
zusätzlich als Extras in den Daten (siehe unten).

### Premium, Event, Staffel

Jeder Baum enthält neben `segments` (researchable) eine Liste `extras` mit
`kind` (`premium` | `event` | `squadron`), `priceType` (`ge` | `sl` |
`unknown`) und `price`. Extras haben kein `rp`, keine Vorstufe (`parent`), kein
`train` und kein Gate; `extraCounts` zählt sie pro Baum. Die researchable
Invarianten (1.826 Knoten, Schweden 56 / 3.641.000 RP / 10.836.200 SL) gelten
unverändert.

| Nation | Aviation (P/E/S) | Ground (P/E/S) |
| --- | --- | --- |
| USA | 59 / 23 / 2 | 44 / 20 / 2 |
| Deutschland | 48 / 12 / 2 | 47 / 19 / 1 |
| UdSSR | 61 / 21 / 3 | 63 / 17 / 3 |
| Großbritannien | 43 / 12 / 3 | 38 / 8 / 2 |
| Japan | 34 / 5 / 1 | 15 / 1 / 1 |
| China | 20 / 3 / 1 | 19 / 7 / 3 |
| Italien | 23 / 2 / 0 | 22 / 1 / 2 |
| Frankreich | 26 / 6 / 1 | 23 / 2 / 1 |
| Schweden | 18 / 1 / 2 | 18 / 4 / 2 |
| Israel | 8 / 3 / 1 | 6 / 0 / 1 |

Summe: **635 Premium, 167 Event, 34 Staffel** = 836 Extras (P/E/S =
Premium/Event/Staffel). Alle 635 Premiums haben einen GE-Preis aus
`wpcost.blkx`; die 167 Event-/Marktplatz-/Geschenkfahrzeuge und die 34
Staffelfahrzeuge zeigen „Preis unbekannt“, weil das Datamine dafür keinen
Kaufpreis liefert (der SL-Wert in `wpcost.blkx` ist der Reparatur-/Ökonomiewert,
kein Kaufpreis).

**Klassifizierung (erste Regel gewinnt):**

1. **Staffel** (`squadron`): Shop `isClanVehicle` oder
   `reqFeature == "ClanVehicles"`. Immer `priceType` `unknown` (nie GE).
2. **Event** (`event`): Shop `event`, `gift`, `marketplaceItemdefId` oder
   `showOnlyWhenBought`/`showOnlyWhenAvailableForPurchase` **ohne** GE-Preis.
3. **Premium** (`premium`): `costGold > 0` in `wpcost.blkx` (direkter GE-Kauf,
   `priceType: "ge"`, `price = costGold`).
4. **Researchable**: alles andere.

**Besitz:** Ein Extra ist „offen“ oder „im Besitz“ (Klick-Zyklus
offen → erforscht → gekauft → offen; jeder Status > 0 zählt als Besitz). Es
setzt keine Vorgänger und entfernt keine abhängigen Knoten.

**Rank-Gates mit Extras (exakte Regel):** Ein besessenes Extra zählt als
**genau ein Fahrzeug** für das Rank-Gate seiner eigenen Rang-Zeile. Für Rang R:

```
gate(R) = (gekaufte researchable Fahrzeuge von R) + (besessene Extras von R)
Gate erfüllt, wenn gate(R) >= needBuy(R)
```

- Ein Extra ist genau **1** Fahrzeug: keine Gewichtung nach Premium/Event/
  Staffel, nach Preis oder Typ, kein Bonus.
- Kein Fahrzeug zählt zweimal; dasselbe Extra „doppelt besitzen“ ist
  unmöglich (Status ist pro ID) und zählt einmal.
- Mehr Extras als `needBuy` werden gekappt; der Bedarf bleibt die Obergrenze.
- Extras in Rängen ohne Gate (Bedarf 0) ändern nichts; Extras **ohne Rank**
  (`rank: null`) zählen für kein Gate und stehen im Block „Ohne Rank“.
- Beispiel: ein Premium in Rang IV (`extraGateByRank` IV = 1, bei
  `needBuy = 6` zeigt die Kachel `1/6`), drei Rank-VII-Extras ergeben `3/5`
  und der Solver plant für Rang VII nur noch zwei Gate-Käufe.

Der Solver arbeitet mit genau dieser Zahl (`stats().gateCountByRank` =
`bought` + `extraGateByRank`); Plan, Rest-RP/SL, Gate-Kacheln und Begründungen
nutzen dieselbe Quelle. `core.stats().bought` bleibt die reine
researchable-Zahl, `extraGateByRank`/`ownedByRank` weisen den Extra-Anteil
getrennt aus. Die Ausgaben-Übersicht trennt Extras (Anzahl + bekannte GE) von
den RP/SL-Werten; Extras haben selbst keine RP/SL, senken aber über das Gate
den researchable Restplan (weniger Gate-Käufe).

**Rang-Zuordnung:** Der Rang kommt aus dem Datamine: zuerst aus dem
Shop-Eintrag des Fahrzeugs, sonst aus `wpcost` (`rank`), sonst aus dem
Name-Cache — festgehalten als `rankSource` (`datamine` | `cache` |
`unknown`). Fehlt der Rang überall, bleibt `rank: null` mit `rankSource:
"unknown"` erhalten (das Fahrzeug wird nicht verworfen) und erscheint separat
unter „Ohne Rank“. `rankPos` (aus `rankPosXY`, sonst Position in der
Shop-Linie) ordnet nur die Karten innerhalb eines Rang-Blocks.

## Rechner im Tree (früherer Grind-Rechner)

Alle Kalkulationen stecken im Forschungsbaum (`tree.html`). Der frühere
separate Rechner für den schwedischen Luftwaffen-Baum ist entfernt; seine
Fähigkeiten sind vollständig übernommen:

| Früherer Rechner | Heute im Tree |
| --- | --- |
| Ziel wählen (Standard JAS39E) | Pin, Rechtsklick oder „Ziel hinzufügen“; beliebig viele Ziele pro Baum, Standard ist `targetDefault` (Schweden: JAS39E) |
| Optimierung minimale RP / minimale SL | Umschalter **Min. RP / Min. SL** in der Toolbar (pro Baum gespeichert) |
| Start ab Rank I oder Rank II | Auswahl **Start** („ab Rank I (ganzer Baum)“ bis „ab Rank IX“) und Schnellstarts |
| Voreinstellung JAS39E / Schweden Aviation | Schnellstart-Buttons **JAS39E ab Rank I**, **ab Rank II**, **· min. SL**, **Standard** wechseln bei Bedarf auf Schweden Aviation |
| Crew-Training optional | Checkbox **Crew-Training** (SL-Summe inkl. Crew) |
| RP/SL/Fahrzeuge/Gates-Summary | Summary-Kacheln **Rest-RP**, **Rest-SL**, **Fahrzeuge**, **Rank-Gates** (plus Ziele/Besitz) |
| Tabelle „Nach Rang“ | Rang- und Gate-Kacheln (`6/6/6/3/5/4/5/3` Schweden, dynamisch aus `rank.blkx`), Plan nach Linien und Rang gruppiert |
| Forschungsplan nach Linien | Plan-Panel mit Ziel/Pfad/Gate-Markern direkt im Baum |
| Vergleich ganzer Baum / Zielpfad / Plan | Plan-Fußzeile und Restkosten je Karte; ohne Ziel zeigt der Baum die vollen Baumkosten |
| „Nicht enthalten“-Hinweis | Kurze Fußzeile in `tree.html` (`notes.data`/`notes.privacy`); Detailregeln im README ([Forschungsbaum](#forschungsbaum), [Fußzeile](#fußzeile-bewusst-kurz)) |

**Startrang (Solver):** `core.solveMany(status, targets, objective, { startRank })`
und `core.solve(status, target, objective, { startRank })`. Ränge unterhalb des
Startrangs gelten als erledigt, das heißt genau, wie wenn der Spieler dort die
günstigsten Fahrzeuge besäße: Das Gate **zwischen** Rank `startRank − 1` und
`startRank` entfällt, die Gates darüber bleiben unverändert. Ein Startrang auf
oder über dem höchsten offenen Ziel wird ignoriert (sonst entstünde ein leerer
Plan); `result.startRank` nennt den tatsächlich angewandten Wert. Der
Startrang ist Teil der Zielliste (`r`) und damit pro Baum gespeichert, im
Share-Link (sprachneutral als `r`) und im Export (`startRank`).

Die Gates zählen **gekaufte researchable** Fahrzeuge, nicht nur erforschte.
Deshalb enthält die SL-Summe die Kaufpreise der Gate-Fahrzeuge.
Premium-, Event- und Staffelfahrzeuge sind kein Teil des researchable Plans
(sie kosten GE bzw. Staffel-RP) und als Ziel reine Direktkäufe; Modifikationen
sind nicht enthalten. Crew-Training lässt sich optional einrechnen.

Beispiel JAS39E (Datamine-Commit `cf2ddfb1`, Stand 09.12.2026, ohne Besitz):

| Szenario | RP | SL | Fahrzeuge | Gates |
| --- | ---: | ---: | ---: | ---: |
| ab Rank I (BR 1.0, inkl. Rank-I-Gate) | 3.641.000 | 10.836.200 | 39 | 8/8 |
| ab Rank II (Rank I erledigt) | 3.628.300 | 10.832.000 | 33 | 7/7 |
| ab Rank II, minimale SL | 3.637.300 | 10.803.000 | 33 | 7/7 |
| ganzer Baum (56 researchable) | 6.142.000 | 18.507.700 | 56 | — |

Die researchable **F-35A (Finnland)** auf Rang IX: 410.000 RP / 1.100.000 SL,
BR 15.0 (`economicRankHistorical` 42 aus `wpcost.blkx`). Ihr Name und BR kommen
aus dem Datamine. Die JAS39E-Zahlen hängen nicht von Namen/BRs ab, weil RP/SL
und Gates nur aus `shop.blkx`, `wpcost.blkx` und `rank.blkx` stammen.

Datenquelle: War-Thunder-Datamine (`shop.blkx`, `wpcost.blkx`, `rank.blkx`,
`units.csv`). Die Daten werden mit `python3 tools/update_grind_data.py --apply`
aktualisiert. Der Container erledigt das automatisch (siehe
[Docker / Podman](#docker--podman-container)).

## Fortschritt im Browser

Die öffentliche Version ist eine reine statische Website. `tree.html` braucht
keinen Server, kein Login und keine Datenbank. Besitz, Forschung, Ziellisten,
Optimierung, Crew-Einstellung und das aktive Profil liegen in
`localStorage`; der Seitenaufruf über `file://` und über statisches Hosting
verhält sich gleich.

- **Speicherorte:** Profile und ihre Daten liegen unter
  `wt-tree-profiles-v1` (`{active, profiles: {id: {name, payload}}}`), das
  aktive Profil zusätzlich unter `wt-tree-profile-v1`. Ein alter Einzelstand
  (`wt-tree-v1`) wird beim ersten Laden als `default` migriert. Die
  Spiele-Schätzung nutzt `wt-tree-estimate-v1`.
- **Badge/Hinweis:** Oben stehen **Lokal gespeichert** und der Datenstand
  (`Data 09.12.2026`); der Hinweis unter dem Header erinnert in einem Satz
  daran, über **Profile…** regelmäßig zu exportieren.
- **Profile:** Der Selector im Header und das Modal **Profile…** legen Profile
  an, benennen sie um, löschen sie und wechseln zwischen ihnen. Jedes Profil
  isoliert Besitz, Forschung, Ziellisten und Optimierung. `default` bleibt
  immer erhalten und ist nicht löschbar. Maximal 50 Profile, Namen 1–64
  Zeichen ohne Steuerzeichen.
- **Import/Export:** Das aktive Profil wird als JSON exportiert
  (`format: "wt-tree-profile"`, `name`, `owned`, `researched`, `targets`,
  `objective`, optional `crew`, `avgRp`, `avgSl`). **Alle Profile
  exportieren** schreibt ein Gesamtbackup (`format: "wt-tree-profiles"`). Der
  Import liest die Datei mit `JSON.parse` (kein `eval`), validiert IDs und
  Längen, legt ein **neues** Profil an und ergänzt bei Namenskonflikten
  `(Import)`, `(Import 2)` usw. Unbekannte Fahrzeug-IDs werden ignoriert,
  Ziellisten auf 16 pro Baum gekürzt; Dateien über 1 MiB werden abgewiesen.
- **Backup:** Regelmäßig **Profile… → Aktives Profil exportieren** oder
  **Alle Profile exportieren** und die JSON-Datei außerhalb des Browsers
  aufbewahren. Browserdaten löschen, privates Fenster, ein anderer Browser
  oder ein anderes Gerät bedeuten einen leeren Stand. Ein Import auf dem
  Zielgerät stellt den Stand wieder her.
- **Kein Server:** Es gibt keine `/api`-Aufrufe, keine Server-Erkennung, keine
  Datenbank und keine Fortschrittsdatei. Die Seite funktioniert vollständig
  offline; nur der optionale Datenupdater braucht Netzwerk.
- **Grenzen:** `localStorage` ist pro Browser und pro Origin getrennt. Beim
  Hosting unter einer anderen Domain oder einem anderen Port ist der Stand
  nicht automatisch vorhanden. Sehr große Profile bleiben unter dem
  Browserlimit; das Gesamtbackup ist der sichere Weg für Umzüge.

## Daten: Datamine, Namen, BRs und Ränge

- **Bäume/Kosten:** `shop.blkx`, `wpcost.blkx` und `rank.blkx` aus
  [gszabi99/War-Thunder-Datamine](https://github.com/gszabi99/War-Thunder-Datamine).
  Premium-, Event-, Marketplace- und Staffelfahrzeuge werden anhand der
  Shop-Flags und des GE-Preises (`costGold > 0` in `wpcost.blkx`) erkannt und
  als `extras` samt Klassifizierung (`kind`, `priceType`, `price`) mit
  ausgegeben; nur `researchable` Fahrzeuge bilden `segments` und Gates.
- **Namen:** `units.csv` (`lang.vromfs.bin_u/lang/units.csv`). Der Eintrag
  `<id>_shop` ist der Kurzname, den das Spiel im Forschungsbaum zeigt; er wird
  nur von HTML-Entities und Mehrfach-Leerzeichen bereinigt. Hat ein
  Folder-/Gruppenschlüssel keinen `_shop`-Eintrag, gilt der Name seines ersten
  Fahrzeugs.
- **BR (RB):** `wpcost.blkx` (`char.vromfs.bin_u/config/wpcost.blkx`), ein
  Block pro Fahrzeug-ID:

  ```
  BR_RB = economicRankHistorical / 3 + 1     (z. B. 9 -> 4.0, 39 -> 14.0)
  ```

  `economicRankArcade` ist AB, `economicRankSimulation` ist SB; der Schlüssel
  `economicRank` **ist kein Modus-BR**. Flugzeuge, die auch in Panzergefechten
  fliegen, haben zusätzlich `economicRankTankHistorical`; genutzt wird der
  Luft-RB-Wert, der Panzer-Gefechtswert nur als Rückfall. Bei Bodentruppen wird
  **nicht** umgerechnet: deren `economicRank` liegt auf einer anderen Skala
  (z. B. `sw_strv_122` = 33 wäre 12.0, tatsächlich 11.3), deshalb bleibt dort
  der BR `—`, statt einen falschen Wert zu raten.
- **Rank:** `wpcost.blkx` `rank` (die Shop-Rangstufe wird zusätzlich geprüft,
  beide stimmen normalerweise überein).
- **Namens-/BR-/Rang-Katalog:** `tools/name_cache.py` erzeugt pro Datamine-
  Stand den vollständigen Katalog (`name_cache.json`, Format 3) mit `name`,
  `br`, `rank` und `source` für alle 2.662 Fahrzeuge (1.826 researchable +
  836 Extras). Er wird nie inkrementell gepatcht: jeder neue Stand wird
  komplett aus dem Datamine aufgebaut, vorhandene Werte aus dem
  Volume-Katalog werden übernommen.
- **Validierung vor dem Veröffentlichen:** BR nur als `^[0-9]{1,2}\.[0-9]$`
  und zwischen 1.0 und 18.0, Rank nur I–IX, Namen nicht leer, ohne
  Steuerzeichen/Private-Use-Zeichen, höchstens 48 Zeichen und nie die rohe
  Fahrzeug-ID. Unplausible Datamine-Werte werden verworfen und geloggt; der
  alte Stand bleibt online, wenn die Validierung des Baums scheitert.
- **Übernahme-Regeln:** Der Datamine-Stand ist die Wahrheit (neue Namen/BRs
  gewinnen), aber ein Wert, den der Datamine für ein Fahrzeug nicht hergibt
  (z. B. fehlender `economicRankHistorical`, ein Fahrzeug vorübergehend nicht
  im Datamine), wird aus dem vorhandenen Katalog weitergeführt statt zu `—` zu
  werden. Fahrzeuge, die gerade aus den Bäumen verschwunden sind, bleiben im
  Katalog (Event-Fahrzeuge kommen wieder).
- **Kein Katalog im Repository:** Es gibt genau eine Quelle für Namen, BRs und
  Ränge — das Datamine. `units.csv` liefert den Anzeigenamen (die
  `*_shop`-Zeile, bei Ordner-Keys das erste Fahrzeug), `wpcost.blkx`
  `economicRankHistorical` den RB-BR und `rank` den Rang. Ein frisches
  Container-Volume wird deshalb allein aus dem Download gebaut; einen
  mitgelieferten Seed gibt es nicht. Für einen ganz ohne `units.csv`-Zeile
  stehenden Fahrzeug-Neuheiten bleibt der Name die ID (aktuell 3 von 2.662:
  `f_16bm_indonesia`, `us_m551_football`, `ussr_m551_football`).
- **Fehlendes Netz beim ersten Start:** Ohne Download kann der Katalog nicht
  gebaut werden. Die Seite zeigt dann „Daten werden noch geladen“ und lädt
  sich alle 30 s neu, statt rohe IDs oder einen halben Baum zu zeigen;
  `update-status.json` meldet `starting` bzw. den Fehler.

## Grind-Daten aktualisieren

`tools/update_grind_data.py` holt den neuesten Stand aus dem Datamine und
baut `grind-data.js` für **alle 20 researchable Bäume** neu. Das Tool nutzt nur
die Python-Standardbibliothek (`urllib`, `json`, `hashlib`, `argparse`,
`tempfile`, `shutil`, `csv`).

```bash
# Standard: nur prüfen, niemals schreiben
python3 tools/update_grind_data.py --check

# Bauen, Diff zeigen, aber nichts ersetzen
python3 tools/update_grind_data.py --dry-run

# Validieren, backupen, atomar ersetzen (grind-data.js und Name/BR-Katalog)
python3 tools/update_grind_data.py --apply

# erster Start auf einem leeren Volume (Container): kompletter Stand und
# kompletter Katalog, Namen/BR/Rank nur aus dem Datamine
python3 tools/update_grind_data.py --first-seed --apply

# nur die neuesten 10 Backups behalten (0 = alle; Container nutzt 10)
python3 tools/update_grind_data.py --apply --backup-retention 10

# lokale Dateien statt GitHub (z. B. für Tests/Offline)
python3 tools/update_grind_data.py --source-dir /pfad/mit/den/dateien --apply

# Rebuild erzwingen, auch wenn Commit/Hashes unverändert sind
python3 tools/update_grind_data.py --apply --force

# Volume-Katalog angeben (Container-Pfad); --seed-cache ist optional und nur
# für eine manuelle Wiederherstellung aus einer Volume-Kopie gedacht
python3 tools/update_grind_data.py --check \
  --name-cache /opt/warthunder/data/cache/name_cache.json

# gespeicherten Stand als JSON ausgeben (schreibt nichts)
python3 tools/update_grind_data.py --status
```

Für die Inspektion eines Standes kann `python3 tools/build_name_cache.py
--source-dir data/datamine --output /tmp/name_cache.json [--check]` einen
Katalog außerhalb der Auslieferung bauen; er ist nicht Teil des Repositories.

### Quelle und Ablauf

- Ein Lauf fragt zuerst nur den Head-Commit des Default-Branch ab
  (zwei API-Abfragen). Ist er unverändert und passen Ausgabe- und
  Katalog-Hash, ist der Lauf beendet, ohne etwas zu laden oder zu schreiben.
- Bei neuem Commit werden die Pfade von `shop.blkx`, `wpcost.blkx`,
  `rank.blkx` und der optionalen Lokalisierung `units.csv` über die GitHub-API
  bestimmt: zuerst über einen Compare des neuen mit dem vorherigen Commit
  (ein Request, gleiche Filter wie die Tree-API) und nur bei gemeinsamem
  Vorfahren über einen normalen Verzeichnis-Walk. Die Dateien werden per
  HTTPS von `raw.githubusercontent.com` **auf dem Commit-SHA** geladen, nicht
  vom beweglichen Branch. Transiente 5xx/429 werden zweimal wiederholt.
- Der Recursive-Tree ist bei diesem großen Repo teils abgeschnitten (oder
  antwortet unter Last mit 500); das Tool läuft dann den Tree Verzeichnis für
  Verzeichnis ab (config-Verzeichnisse zuerst) und ergänzt die bekannte
  `lang.vromfs.bin_u/lang/units.csv` über die Contents-API. Pfade mit `..`,
  absoluten Pfaden oder Backslashes werden verworfen.
- Jede Datei wird gegen den Git-Blob-SHA aus der Tree-Antwort und gegen ein
  Größenlimit (96 MiB pro Datei) geprüft. Es wird nichts ausgeführt:
  `shop.blkx`, `wpcost.blkx` und `rank.blkx` werden nur als JSON geparst,
  `units.csv` nur als CSV gelesen.
- Rank-Gates kommen dynamisch aus
  `needBuyToOpenNextInEraAircraft1..N` bzw.
  `needBuyToOpenNextInEraTank1..N`; eine Lücke in der Reihe oder ein Gate
  oberhalb der verfügbaren researchable Fahrzeuge bricht ab.
- Premium-, Event-, Marketplace- und Staffelfahrzeuge werden anhand der
  Shop-Flags und des GE-Preises (`costGold > 0`) erkannt: sie kommen **nicht**
  in `segments` und in kein Rank-Gate, sondern in `extras` (mit `kind`,
  `priceType`, `price`). Reine Premium-Linien haben kein researchable Segment,
  ihre Fahrzeuge landen ebenfalls unter `extras`. Folder-/Gruppen-Objekte (auch
  ohne `image`) werden erkannt: erstes researchable Kind ist Hauptknoten,
  weitere Kinder werden optionale Knoten mit `parent`; ein `slaveUnit`-System
  (z. B. CLAWS/NASAMS) wird als FCS-Hauptknoten plus optionaler Launcher
  abgebildet. Metadaten wie `rank` oder `slaveUnit` werden nie zu
  Fahrzeug-IDs.
- Namen kommen aus der Datamine-Lokalisierung (`units.csv`, `*_shop`), RB-BRs
  und Ränge aus `wpcost.blkx` (siehe
  [Daten: Datamine, Namen, BRs und Ränge](#daten-datamine-namen-brs-und-ränge)).
  Was dort fehlt, wird nur aus dem vorhandenen Katalog ergänzt; ein Fahrzeug
  ohne jede Quelle behält die ID und BR `—` und erzeugt eine Warnung.
  Fehlende `wpcost`-Einträge werden als 0 übernommen und ebenfalls gewarnt.
- Vor dem Schreiben wird das komplette `window.WT_TREES`-Objekt validiert:
  10 Nationen × 2 Typen, keine global doppelten IDs, alle Knoten mit
  `id/name/rank/br/rp/sl/train`, gültige `parent`-Indizes, konsistente
  Hauptketten, plausible Gates, passende `fullTree`-Summen und ein gültiges
  `targetDefault` pro Baum. Für `extras`: gültige `kind`/`priceType`/`price`
  (kein `rp`, kein `parent`, kein GE bei Staffel), keine ID-Kollision mit
  researchable Knoten und `extraCounts` = tatsächliche Anzahl. Schweden Aviation muss Ziel `saab_jas39e` behalten.
  Danach wird die exakt geschriebene Datei noch einmal geparst und validiert.
- Neue Ränge und Linien sind in `tree-core.js` und `tree.js` datengetrieben;
  der Startrang (`startRank`) rechnet mit jeder Rangzahl; unbekannte Linienlabels fallen auf `Linie N` zurück. Eine
  inkompatible Struktur (z. B. fehlendes `range`, fehlende Gates, fehlendes
  Ziel, Duplikate) bricht ab, ohne die alte Datei zu ersetzen.

### Cache, Backup, Rollback

- Cache: `data/datamine/` (gitignored) mit den drei Datamine-Dateien, der
  optionalen `units.csv` und `state.json` (Commit, Commit-Datum, Pfade,
  Blob-SHAs, SHA-256, Größen, Formatversion, Katalog-Hash und -Commit, zuletzt
  geschriebene Ausgabe). Ist der Commit unverändert und stimmen Ausgabe- und
  Katalog-Hash, bricht `--apply` ohne Download und ohne Schreiben ab.
- Backup: Vor jedem echten Ersetzen wird
  `data/backups/grind-data-<timestamp>.js` angelegt (gitignored). Bei
  inhaltlich unveränderten Daten wird weder Backup noch Ausgabe geschrieben;
  `--force` erzwingt beides. `--backup-retention N` behält nur die neuesten
  `N` Backups (`0` = alle); der Container setzt `10`
  (`UPDATE_BACKUP_RETENTION`).
- Schreiben: beide Dateien werden zuerst als temp-Datei im Zielverzeichnis
  geschrieben, `fsync`ed und erneut geparst/validiert; erst dann per
  `os.replace` ersetzt (Datei zuerst, Katalog danach). Schlägt irgendetwas
  fehl, bleiben alte `grind-data.js` **und** alter Katalog unverändert. Vor
  jedem Ersetzen wird eine Kopie nach `data/backups/` gelegt
  (`grind-data-<zeitstempel>.js`, `name-cache-<zeitstempel>.json`, gleiche
  Aufbewahrung).
- Rollback: Backup aus `data/backups/` nach `grind-data.js` kopieren, z. B.
  `cp data/backups/grind-data-20261209T114340528848Z.js grind-data.js`.
  Danach `--check` laufen lassen; ein älterer Commit wird als Änderung
  erkannt, aber nicht automatisch geschrieben.
- `--check` und `--dry-run` schreiben weder Ausgabe noch Backup noch Cache.
  `--check` endet mit Code 1, wenn Änderungen anstehen, sonst 0.
- Exit-Codes: `0` Erfolg/keine Änderung, `1` `--check` findet Änderungen,
  `2` Aufruffehler, `3` Netzwerk/Quelle/Cache, `4` Daten/Schema/Validierung,
  `5` Backup/Schreiben.

### Netzwerk und Grenzen

- HTTPS ist Pflicht; Weiterleitungen auf nicht-HTTPS werden abgelehnt.
  Timeout standardmäßig 30 s (`--timeout`). GitHub-API-Rate-Limits werden mit
  Reset-Zeit gemeldet; optional kann `GITHUB_TOKEN` gesetzt werden.
- Das Tool aktualisiert **alle 20 researchable Bäume** (10 Nationen ×
  Aviation/Army). Helikopter, Marine und Cross-Links bleiben unangetastet.
- Es gibt keine Wiki-Inputs mehr. `data/units.json`,
  `data/ground_units.json`, `data/units.csv`, `units.js` und die Scraper sind
  entfernt. Quellen sind nur `shop.blkx`, `wpcost.blkx`, `rank.blkx` und
  `units.csv` aus dem Datamine.
- Namen/BRs/Ränge werden automatisch aus dem Datamine aufgelöst; ein
  Image-Rebuild ist dafür nicht nötig. Neue Fahrzeuge erscheinen sofort mit
  Name, RB-BR und Rang. Nur ein Fahrzeug, das in `units.csv` keinen
  `_shop`-Eintrag hat, behält die ID (mit Warnung). Fehlt bei einem Flugzeug
  `economicRankHistorical` und gibt es kein `economicRankTankHistorical`,
  bleibt der BR `—` (mit Warnung), statt einen Wert zu raten.

### Tests

```bash
python3 tools/test_update_data.py   # 59 Tests: Parser, Premium/Event/Staffel-Klassifizierung + Extras, Gates, alle 20 Bäume, Katalog aus dem Datamine, Serialisierung/Diff, Backup/Atomic/Retention, Netzwerk-Mocks
python3 tools/test_name_cache.py    # 34 Tests: BR/Rank/Name-Validierung, Wirtschaftsrang-Formel, Übernahme-/Verwerfungsregeln, erster Start, unveränderter Commit (kein Download/Schreiben), neuer Commit, leeres/kaputtes Volume, optionaler Seed/Fehlerpfade, update_sync.py, Statusdatei (ohne Netz)
node tools/test-tree.js             # 1052 Checks: Snapshot, Live-Invarianten, alle 20 Bäume, Solver/Pläne, Ausgaben, Plan-Karten, Multi-Ziel/Share, Extras/Direktziel, Startrang (ab Rank I/II/VII, Ignore-Fälle, JAS39E-Voreinstellungen), 96 i18n (Key-Parität de/en, 479 Keys, keine verwaisten Grind-Keys, kurze Fußzeile ohne Technik-Keys/-Texte, Redirect, Erststart en, ?lang=de, Formatierung, State-Erhalt), Tailwind/DaisyUI-Build
tools/test_docker.sh                # Container: Build, HTTP, /api-404, Header, gzip, Healthcheck, erster Start (Datamine-Fixture -> Volume), No-op-Lauf, Fehlerpfad, Browser-Smoke
```

Für eine lokale Browser-Prüfung ohne Container (statische Vorschau) gibt es
den Standalone-Modus mit einer Status-Stub für `update-status.json`:

```bash
python3 -m http.server 8767 &
SMOKE_STANDALONE_STATUS=1 node tools/browser_smoke.mjs http://127.0.0.1:8767 data/proof
```

Backend-Server-Tests gibt es nicht, weil die öffentliche Seite ohne Server
läuft. `tools/test_docker.sh` prüft das statische nginx-Image (kein Backend,
kein SQLite), den Auto-Updater mit einem lokalen Fixture (kein Netzwerk) und
führt zusätzlich die Node-/Updater-Tests aus. Die Browser-Prüfung deckt die
Landingpage (ohne Grind-Link, ohne Datenquellen-Karte/README-Link), den Baum
als einzigen Rechner (Schnellstart, Startrang, Kacheln 3.628.300 RP /
10.832.000 SL / 33 Fahrzeuge / 7/7), die `grind.html`-Weiterleitung, die
Persistenz, das Datenstand-Badge und die kurze Fußzeile ab.

Die exakten Regressionszahlen (3.641.000 RP / 10.836.200 SL / 39 Fahrzeuge)
liegen im eingefrorenen Snapshot `tools/fixtures/grind-data-snapshot.js`.
`grind-data.js` selbst wird über Invarianten und Stichproben für alle 20 Bäume
geprüft, damit neue Datamine-Stände die Tests nicht still verändern. Die
Schweden-Aviation-Zahlen bleiben durch den Snapshot und die Live-Prüfung
fixiert.

### Browser-Proof

Mit Chromium/ChromeDriver wurde die Seite ohne Server über
`python3 -m http.server` sowie per `file://` geprüft: Landingpage, Baum und
Weiterleitung laden ohne Konsolen-/Seitenfehler, keine `/api`-Requests,
Profil anlegen/wechseln/umbenennen/löschen, zwei Ziele in einem Baum,
kombinierter Plan, Reload, Export/Import-Roundtrip inkl.
Namenskonflikt-Suffix, Gesamtbackup, v2-/v3-Share-Link, Reset-Persistenz und
Migration des alten `wt-tree-v1`-Einzelstands nach `default`. Screenshots
liegen in `data/proof/`; der Ordner ist gitignored und gehört nicht ins
öffentliche Repo.

Zusätzlich prüft `tools/test_docker.sh` die Seiten gegen das gebaute
nginx-Image (Port 8080:80): Landingpage nur mit Tree-Links (0 Grind-Links),
Forschungsbaum mit 56 researchable Schweden-Karten plus 21 Extras in der
rechten Rang-Spalte (ein Block pro Rang, Karte als Kind ihres Rang-Blocks,
J35XS 9.270 GE, Direktziel, Filter, Gate-Reduktion live: ein Extra = 1/5,
drei Extras = 3/5 und Plan 36) und JAS39E 3.641.000 RP / 10.836.200 SL /
39 Fahrzeuge / 8/8 Gates, `grind.html` als Weiterleitung auf `tree.html`,
Schnellstart „JAS39E ab Rank II“ (3.628.300 RP / 10.832.000 SL / 33 / 7/7),
localStorage über Reload, 0 Konsolenfehler, 0 fehlgeschlagene Requests,
0 `/api`-Requests und 0 externe Requests. Die i18n-Phasen prüfen zusätzlich beide Sprachen: Erststart ohne
gespeicherte Wahl ist **Englisch**, auch wenn Chromium `de-DE` meldet
(Titel, Untertitel, Legende, Status, Zahlen `3,641,000`); Umschalten auf DE
über den Header-Schalter (`3.641.000`, „Forschungsbaum · Schweden · Aviation“)
ohne State-Verlust, Reload behält `de` aus `localStorage`, `?lang=de` gewinnt
gegen eine gespeicherte Wahl und setzt Titel/Beschreibung, sprachneutraler
Share-Link (öffnet in der gespeicherten Sprache bzw. ohne Wahl in Englisch),
0 fehlende Keys (`WT_I18N.missingKeys()`), die englische Startrang-/Preset-
Auswahl und die englische Landingpage.
Für den Update-Test läuft der Container mit einem lokalen
`grind-data.js`-Fixture (`dataDate 2099-01-02`, Commit `ffffffff…`) und
`UPDATE_INTERVAL=2`; der Browser prüft, dass das Badge nur den Datenstand
**Data 2099-01-02** (DE: **Stand 2099-01-02**) zeigt und die Fußzeile keine
Updater-Details enthält. Die Container-Screenshots heißen
`data/proof/docker-index.png`, `data/proof/docker-tree.png`,
`data/proof/docker-tree-quick-start.png`, `data/proof/docker-tree-extras.png`,
`data/proof/docker-tree-extras-column.png`, `data/proof/docker-tree-extras-filter.png`,
`data/proof/docker-tree-extras-gates.png`, `data/proof/docker-tree-live-plan.png`,
`data/proof/docker-i18n-tree-de.png`, `data/proof/docker-i18n-tree-en.png`,
`data/proof/docker-i18n-index-en.png` und `data/proof/docker-i18n-index-de.png`;
der Live-Stand im laufenden Container (`warthunder-wiki`, Port 8080) liegt als
`data/proof/live-no-grind-index.png` (nur Tree-Links) und
`data/proof/live-no-grind-tree.png` (Startrang + Schnellstart) vor.

## Statisches Hosting

Die Seite besteht nur aus HTML/CSS/JS und den Datendateien. Es gibt keinen
Build-Schritt und keine Runtime-Abhängigkeiten. Den Projektordner (oder den
Inhalt, der veröffentlicht werden soll) hochladen; `index.html` ist der
Einstieg, `tree.html` ist die einzige Rechner-Seite; `grind.html` ist nur
eine Weiterleitung für alte Lesezeichen.

- **GitHub Pages:** Repository veröffentlichen, in den Settings unter Pages
  den Branch/Ordner wählen (z. B. `main` / `/ (root)`). `index.html`,
  `tree.html`, `grind.html`, `grind-data.js`, `tree-core.js`, `tree.js`,
  `i18n.js`, `boot-i18n.js`, `index.js` und die CSS-Dateien müssen
  im veröffentlichten Ordner liegen.
  `data/proof/`, Caches und Backups nicht mitveröffentlichen.
- **Netlify:** Ordner per Drag-and-drop oder Git-Integration verbinden; kein
  Build-Kommando, Publish-Verzeichnis ist der Projektordner.
- **Cloudflare Pages:** Git-Integration oder Direct Upload; Framework
  „None“, Build-Kommando leer, Ausgabeverzeichnis der Projektordner.

Nach einem Datenupdate (`python3 tools/update_grind_data.py --apply`) die
aktualisierte `grind-data.js` committen und erneut deployen. Ein Browser-Reload
lädt die neue Datei; der lokale Fortschritt bleibt erhalten, solange Origin und
Browser gleich bleiben.

**Attribution/Disclaimer:** Fahrzeugdaten, Kosten, Rank-Gates, Namen und BRs
stammen aus dem
[War-Thunder-Datamine](https://github.com/gszabi99/War-Thunder-Datamine)
(inklusive `units.csv` und `wpcost.blkx` für Namen und RB-BRs). Es werden keine
War-Thunder-Wiki-Daten mehr verwendet. War Thunder und zugehörige Marken sind Eigentum von Gaijin
Entertainment. Dieses Projekt ist ein unabhängiges Fan-Werkzeug und **nicht
mit Gaijin affiliiert, von Gaijin gesponsert oder endorsed**. Maßgeblich sind
immer die Angaben im Spiel.

**Lizenz:** Die Lizenzwahl ist noch offen. Bis eine Lizenzdatei im Repository
liegt, gilt kein automatisch erteiltes Nutzungsrecht über das hinaus, was
gesetzlich erlaubt ist; Daten Dritter unterliegen den Bedingungen der oben
genannten Quelle.

## Docker / Podman (Container)

Für statisches Hosting gibt es ein schlankes nginx-Image mit eingebautem
Datenupdater. Es enthält die Runtime-Dateien (`index.html`, `tree.html`,
`grind.html` als Weiterleitung, das gebaute `assets/app.css`, das
Layout-CSS, JS inklusive `i18n.js`/`boot-i18n.js`/`index.js`, `grind-data.js`,
`README.md`) und die Updater-Module (`update_grind_data.py`, `grind_build.py`,
`name_cache.py`). Einen Namens-/BR-Katalog enthält das Image bewusst nicht:
beim ersten Start wird er aus `units.csv` und `wpcost.blkx` gebaut. Das CSS
wird im Node-Builder neu gebaut;
`node_modules` und die package-Dateien bleiben außerhalb des finalen Images.
Es gibt **kein Backend, keine Datenbank, kein SQLite** und keine serverseitigen
Nutzerdaten. Fortschritt, Profile und Ziele bleiben wie bei `file://` im
`localStorage` des Browsers.

**Einmal starten, danach nichts tun:**

1. **Erster Start** (Volume leer): Der Container lädt `shop.blkx`,
   `wpcost.blkx`, `rank.blkx` und `units.csv` und erzeugt **einmal komplett**
   `grind-data.js` **und** den Name/BR-/Rang-Katalog (2.662 Fahrzeuge, Name aus
   `units.csv`, RB-BR aus `wpcost.blkx`, Rank aus `wpcost.blkx`). Beide landen
   im Volume, je nach Ersetzen atomar.
2. **Alle 24 Stunden:** Nur der Datamine-Commit wird geprüft (zwei
   GitHub-API-Abfragen). Unverändert → nichts wird geladen oder geschrieben.
   Neuer Commit → komplett neu erzeugen, vorhandene Namen/BRs übernehmen,
   atomar veröffentlichen, Backup behalten.
3. **Validierung** (1.826 researchable, 20 Bäume, RB-BR-Format, Rank I–IX,
   keine leeren Namen) läuft vor jeder Veröffentlichung. Scheitert irgendetwas,
   bleibt der alte Stand online (alte `grind-data.js` **und** alter Katalog),
   der Exit-Code ist ungleich 0, und Log/`update-status.json` nennen den Grund.
   Ist das Volume leer oder kaputt, wird es beim nächsten Lauf neu aufgebaut;
   im Notfall (erster Download scheitert) bleibt die Image-Datei online, und
   die Seite meldet „Daten werden noch geladen“, statt einen halben Baum oder
   rohe IDs zu zeigen.

nginx liefert währenddessen weiter die zuletzt gültige Datei. Dafür muss der
Webroot schreibbar sein (kein `read_only`). `tools/`, Proofs und die übrigen
Rohdaten bleiben außerhalb des Build-Kontexts.

### Bauen und starten

Docker:

```bash
docker build -t warthunder-wiki:latest .
docker run --rm -d --name warthunder-wiki -p 8080:80 warthunder-wiki:latest
```

Podman:

```bash
podman build --format docker -t warthunder-wiki:latest .
podman run --rm -d --name warthunder-wiki -p 8080:80 warthunder-wiki:latest
```

`--format docker` erhält den Docker-`HEALTHCHECK`; Podman baut sonst
standardmäßig ein OCI-Image, in dem das Feld ignoriert wird. Die Compose-Datei
setzt den Healthcheck zusätzlich auf Service-Ebene und funktioniert mit beiden
Engines.

Der erste Update-Lauf startet automatisch mit dem Container; nginx ist sofort
mit dem einkompilierten Stand erreichbar. Intervall in Sekunden über
`UPDATE_INTERVAL` (Default `86400` = 24 h, `0` = aus). Beispiel mit 6 Stunden
und den drei Volumes (Datamine-Cache, Backups, Name/BR-Katalog):

```bash
docker run --rm -d --name warthunder-wiki -p 8080:80 \
  -e UPDATE_INTERVAL=21600 \
  -v warthunder-update-cache:/opt/warthunder/data/datamine \
  -v warthunder-update-backups:/opt/warthunder/data/backups \
  -v warthunder-name-cache:/opt/warthunder/data/cache \
  warthunder-wiki:latest
docker logs -f warthunder-wiki
```

Danach <http://127.0.0.1:8080> öffnen. Erreichbar sind:

- <http://127.0.0.1:8080/> bzw. `/index.html` — Landingpage
- <http://127.0.0.1:8080/tree.html> — Forschungsbaum (einziger Rechner)
- <http://127.0.0.1:8080/grind.html> — Weiterleitung auf `tree.html`

Stoppen: `docker stop warthunder-wiki` bzw. `podman stop warthunder-wiki`.

### Docker Compose

```bash
docker compose up -d --build
# oder mit Podman:
podman-compose up -d --build
```

Compose mappt **8080:80**, setzt `restart: unless-stopped`, übergibt
`UPDATE_INTERVAL` und `UPDATE_BACKUP_RETENTION`, persistiert Datamine-Cache,
Backups und den Name/BR-Katalog (`warthunder-name-cache` →
`/opt/warthunder/data/cache`) in benannten Volumes und prüft `/healthz`. Der Service läuft **nicht**
mit `read_only`, weil der Updater den Webroot schreiben muss. Stoppen/entfernen:

```bash
docker compose down
# oder: podman-compose down
```

### Automatisches Datenupdate

- **Erster Start vs. 24-Stunden-Check:** Der Updater startet beim
  Containerstart. Ist das Volume leer (oder der Katalog/Stand inkonsistent),
  läuft der **erste Start** (`--first-seed`): Datamine laden, kompletter
  Stand, Namen/BR nur aus dem Datamine. Danach prüft jeder Lauf alle
  `UPDATE_INTERVAL` Sekunden (Default `86400` = 24 h) **nur den Commit**.
  `0` schaltet alles ab; dann wird nur der einkompilierte Stand ausgeliefert.
- **Ablauf bei neuem Commit:** Datamine über HTTPS laden (Blob-/SHA-256-Hashes
  prüfen), `grind-data.js` und den Katalog komplett neu bauen, beides
  validieren, Staging-Datei + `state.json`/Katalog schreiben und per
  `rename` atomar veröffentlichen (Datei zuerst, Katalog danach, davor
  Backups). Schlägt ein Schritt fehl, bleiben beide alten Dateien online.
- **Unverändert:** Bei gleichem Commit und passenden Hashes wird nichts
  geladen und nichts geschrieben (`[update] ok: datamine commit unchanged`).
- **Status:** `/update-status.json` enthält `status`, `mode`
  (`first-seed`|`check`), `reason` (`first-seed`|`new-commit`|`unchanged`),
  `unchanged`, `lastAttempt`, `lastSuccess`, `lastChanged`, `lastError`,
  `exitCode`, `interval`, `dataDate`, `sourceCommit`, `stateCommit`,
  `brSource`, `nameCache.sha256/commit` sowie die Zähler
  `vehiclesBefore/After`, `withBrBefore/After` und die Zeile
  `namesUpdated` („names updated: X added, Y changed, Z vehicles, N with RB
  (before …)“). Die Forschungsbaum-Seite zeigt oben **Stand … · Update …** und
  in den Hinweisen das letzte Update; bei einem Fehler erscheint ein roter
  Hinweis, während der alte Datenstand weiter bedient wird.
- **Logs:** `docker logs -f warthunder-wiki` bzw.
  `podman logs -f warthunder-wiki`. Jeder Lauf loggt `[update] start`, ob er
  den ersten Stand aufbaut oder den Commit prüft, den Updater-Diff (inkl.
  „Namen/RB/Rank: … mit RB X -> Y …“) und `[update] ok: first start`
  / `ok: new datamine commit published` / `ok: datamine commit unchanged`
  bzw. `[update] FAILED`.
- **Netzwerk:** Nur HTTPS zu `api.github.com` und
  `raw.githubusercontent.com` (GitHub-API-Rate-Limit; optional
  `GITHUB_TOKEN`). Ein 24-Stunden-Check ohne neuen Commit kostet zwei
  API-Abfragen. Bei transienten 5xx/429 antworten die Requests mit zwei
  Wiederholungen. Sonst keine Runtime-Abhängigkeiten außer nginx, `python3`
  und `ca-certificates`.
- **Backups und Cache:** `/opt/warthunder/data/datamine/` hält den
  Download-Cache und `state.json` (Commit, Hashes, Katalog-Hash).
  `/opt/warthunder/data/backups/` behält standardmäßig die letzten **10**
  `grind-data-*.js` **und** `name-cache-*.json` (`UPDATE_BACKUP_RETENTION`).
  `/opt/warthunder/data/cache/name_cache.json` ist der Name/BR-/Rang-Katalog
  und die Wahrheit für Namen/BRs/Ränge.
- **Was aktualisiert wird:** `grind-data.js` (alle 20 Bäume, RP/SL/Gates) und
  der Katalog (Name, RB-BR, Rank). Ein Image-Rebuild ist für neue Fahrzeuge,
  Namen oder BRs nicht nötig.
- **Deaktivieren / Image-Rebuild:** `-e UPDATE_INTERVAL=0` (oder
  Compose-Variable) deaktiviert den Scheduler. Für Code-Änderungen das Image
  unter demselben Tag neu bauen und den Container neu erstellen:
  `docker build -t warthunder-wiki:latest .` und
  `docker compose up -d --build`. Es gibt **keine Registry-Publikation** und
  keinen Push-Schritt; das Image bleibt lokal.
- **Image-Größe:** Der getestete Podman-Stand liegt bei rund 106 MiB
  (nginx-Alpine-Basis, `python3`, `ca-certificates`, Updater-Module und die
  statischen Seiten). Die exakte Größe steht im Abschluss des Container-Tests
  (`tools/test_docker.sh`).

### Healthcheck und Grenzen

- `GET /healthz` liefert `200 ok`; Docker/Podman markieren den Container als
  `healthy`. Das Image exponiert Port `80`.
- `GET /api`, `/api/` und `/api/...` liefern bewusst **404** — es gibt keine
  API und keinen Server-State.
- `GET /update-status.json` liefert den Update-Status als JSON mit
  `Cache-Control: no-cache`; die Datei wird vom Container-Updater atomar
  geschrieben.
- HTML, JS, JSON, CSS und Markdown werden mit `Cache-Control: no-cache`
  ausgeliefert (ETag/304 bleibt möglich), damit Datenupdates ohne Rebuild
  sicher ankommen. Textassets werden gzip-komprimiert.
- Security-Header: `X-Content-Type-Options`, `X-Frame-Options`,
  `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`,
  `Cross-Origin-Resource-Policy` und eine restriktive CSP. nginx gibt keine
  Versionsnummer preis.
- Das Image ist für HTTP gedacht. TLS/HTTPS terminiert ein vorgeschalteter
  Reverse Proxy; HSTS gehört dorthin, nicht in diesen Container.
- Es gibt **keine Registry-Publikation** und keinen Push-Schritt. Das Image
  bleibt lokal (`warthunder-wiki:latest`); ein eigenes Retagging/Pushing ist
  nicht Teil dieses Projekts. Wegen der Daten Dritter (siehe Lizenz/Attribution
  oben) sollte ein öffentliches Image erst nach Klärung der Lizenz erfolgen.

### Fortschritt, Export und Import

Der Container speichert **nichts** serverseitig. Besitz, Forschung, Ziele,
Profile und Einstellungen liegen ausschließlich im `localStorage` des
Browsers. Ein Neustart oder ein neuer Container ändert den Fortschritt nicht;
ein anderer Browser, eine andere Domain oder ein anderer Port haben dagegen
einen getrennten Speicher.

Backup und Umzug: **Profile… → Aktives Profil exportieren** oder **Alle
Profile exportieren** schreibt JSON; der Import auf dem Zielgerät legt ein
neues Profil an und validiert die Datei. Browserdaten löschen, privates Fenster
oder Gerätewechsel ohne Export bedeuten einen leeren Stand.

### Datenupdate und Rebuild

Im Container aktualisiert der Scheduler `grind-data.js` **und** den
Name/BR-Katalog selbstständig; dafür ist **kein Rebuild** nötig. Der Browser
lädt die neue Datei nach einem Reload (no-cache/ETag), der lokale Fortschritt
bleibt erhalten. Der alte Stand bleibt online, wenn der Lauf fehlschlägt.

Ein Image-Rebuild ist nur nötig, wenn sich Code oder Runtime-Dateien ändern.
Namen/BRs/Ränge werden beim ersten Start aus dem Datamine gebaut, ein
mitgelieferter Seed ist dafür nicht nötig:

```bash
docker build -t warthunder-wiki:latest .          # oder podman build --format docker ...
docker compose up -d --build                      # oder podman-compose up -d --build
```

### Container-Test

```bash
tools/test_docker.sh
CONTAINER_ENGINE=podman tools/test_docker.sh
CLEAN_IMAGE=1 tools/test_docker.sh
SKIP_UNIT_TESTS=1 SKIP_BROWSER=1 tools/test_docker.sh
```

Das Skript erkennt Docker oder Podman, baut das Image, startet es auf einem
freien lokalen Port und prüft Seiten/Assets, `/api`-404, Cache-/Security-Header,
gzip, Healthcheck, `nginx -t` und dass nur Runtime-Dateien sowie Updater/Inputs
im Image liegen. Liegt `data/datamine/` vor, ist das Fixture **dieser
Datamine-Stand** (`UPDATE_FIXTURE_FILE` zeigt auf ein Datamine-Verzeichnis,
`UPDATE_INTERVAL=2`) — der echte Updater läuft im Container, **ohne
Netzwerk**. Geprüft wird:

- der **erste Start** in einem frischen Volume
  (`warthunder-name-cache-test-*`): Status `mode: first-seed`, `stateCommit`,
  Katalog mit ≥ 2.662 Fahrzeugen und ≥ 2.600 BRs, `state.catalogue.sha256` =
  Katalog-Datei;
- der **zweite geplante Lauf** mit gleichem Commit ist ein No-op
  (`reason: unchanged`, `[update] … datamine commit unchanged`, identische
  Hashes von `grind-data.js` und Katalog);
- der **Fehlerpfad**: Datamine-Datei entfernt → Status `error`, Exit ≠ 0,
  alte `grind-data.js` wird weiter ausgeliefert; nach Wiederherstellung wieder
  `ok`;
- ein zusätzlicher Lauf des Updaters mit `--source-dir` im Container und die
  Validierung seines Ergebnisses (10 Nationen, 1.826 researchable, 836 Extras,
  56 Schweden-Knoten).

`UPDATE_INTERVAL=0` wird in einem zweiten Container als deaktiviert geprüft.
Die Screenshots des Browser-Tests zeigen in dieser Variante den echten
Datamine-Stand (Commit `local-…`), nicht die alte `2099`-Fixture.

Zusätzlich laufen die bestehenden Node-/Updater-Tests und — wenn Chromium
vorhanden ist — ein Headless-Browser-Smoke-Test mit Screenshots in
`data/proof/` (`docker-index.png`, `docker-tree.png`,
`docker-tree-quick-start.png`). Der Browser-Test prüft auch das
Update-Badge/Datenstand und dass `grind.html` auf den Baum weiterleitet.
Der Container wird immer
entfernt; das Image bleibt zur Inspektion liegen, außer `CLEAN_IMAGE=1` ist
gesetzt.

## Dateien

```
index.html        Landingpage, verlinkt nur den Forschungsbaum
grind.html        Weiterleitung (Meta-Refresh + Link) auf tree.html; kein Rechner
tree.html         Forschungsbaum aller Nationen (Besitz/Forschung/Zielplan/Schnellstart)
i18n.js           zentrale Übersetzungen (de/en), t()/n(), Sprachwahl, Header-Schalter
boot-i18n.js      lädt die Sprache und wendet data-i18n-Annotationen vor dem Rendern an
index.js          Landingpage-Zahlen (locale-Format, JAS39E-Plan aus dem Solver)
package.json      Tailwind/DaisyUI-Build (pnpm), Build-Skripte
pnpm-lock.yaml    gepinnte Build-Toolchain
tailwind.config.js  Tailwind-Content + DaisyUI-Plugin, nur dark theme
input.css         Tailwind-Einstieg (@tailwind base/components/utilities)
assets/app.css    gebautes Tailwind+DaisyUI-Stylesheet (eingecheckt)
style.css         dynamische Zustände/Status auf Basis der DaisyUI-Tokens
tree.css          Zusatzlayout für den Forschungsbaum
tree.js           Baum-UI, Status-Zyklus, Suche, Startrang/Schnellstart, Persistenz, Profile, Import/Export, Share-Link, Plan-Overlay
tree-core.js      Solver (Einzel- und Multi-Ziel-Union, Startrang), Präfix-Normalisierung, Ausgaben-Ableitung, Plan-Kartenrollen, Share-Codec (auch in Node nutzbar)
grind-data.js     alle 20 Bäume als window.WT_TREES (generiert, unverändert)
data/datamine/    lokaler Datamine-Cache (gitignored): units.csv, shop/wpcost/rank.blkx, state.json. Einzige Namens-/BR-/Rang-Quelle; kein Katalog wird versioniert
Dockerfile        Node-Builder (Tailwind/DaisyUI) + nginx:1.30.8-alpine mit python3/ca-certificates, Runtime-Dateien, Updater, EXPOSE 80, HEALTHCHECK
nginx.conf        gzip, no-cache für HTML/JS/JSON/CSS, Security-Header, /healthz, /update-status.json, /api -> 404
docker-compose.yml  Build, Port 8080:80, restart, UPDATE_INTERVAL, Datamine-/Backup-/Name-Cache-Volumes, Healthcheck
.dockerignore     hält .git, node_modules, den Build-Output, die meisten tools, Caches, Rohdaten, Backups und Proofs aus dem Build-Kontext
docker/entrypoint.sh  startet nginx (PID 1) und den Update-Loop
docker/update_loop.sh  erster Lauf sofort, danach alle UPDATE_INTERVAL Sekunden
docker/update_once.sh  Updater/Fixture -> Staging -> atomarer Publish, Status/Logs
docker/update_status.py  schreibt update-status.json atomar (Modus, Commit, Name/BR-Zähler)
docker/update_sync.py  hält data file, Katalog und state.json konsistent (Erststart/Reparatur/Publish)
tools/update_grind_data.py  GitHub-Download, Commit-Check, Erster Start, Diff pro Baum, Backup/Retention, atomisches Schreiben
tools/grind_build.py        Parser/Filter/Validierung für alle 20 Bäume (ohne Netzwerk)
tools/name_cache.py         Name/BR/Rang-Katalog aus Datamine-Dateien (Validierung, Übernahme, Schreiben)
tools/build_name_cache.py   optionaler Katalog-Bau außerhalb der Auslieferung (Inspektion, --seed-cache)
tools/test_name_cache.py    Tests für Katalog, Erster Start/Commit-Check, Fehlerpfade, update_sync.py
tools/fixtures/grind-data-snapshot.js  eingefrorene 55-Knoten-Regression
tools/test_docker.sh        Container-Build, HTTP-/Header-/Healthcheck-/Update-/Browser-Test
tools/browser_smoke.mjs     Headless-Chromium-Smoke ohne npm-Abhängigkeiten
tools/                      Parser-, Build- und Test-Skripte
```

## Bekannte Grenzen

- Der Tree-Planer deckt **Aviation und Ground (Army)** für alle 10 Nationen ab.
  Helikopter, Marine und Cross-Links folgen später; die Tabs sind deaktiviert.
- BRs (RB) werden nur dort gesetzt, wo das Datamine sie trägt:
  `economicRankHistorical` in `wpcost.blkx` (bei Flugzeugen zusätzlich
  `economicRankTankHistorical` als Rückfall). Für Bodentruppen ist dieser Wert
  auf einer anderen Skala und wird deshalb nicht in eine BR umgerechnet; ein
  Bodenfahrzeug ohne Datamine-BR zeigt `—`. Namen fehlen nur, wenn
  `units.csv` keinen `_shop`-Eintrag hat (dann steht die ID mit Warnung).
- Der Name/BR-Katalog im Volume ist immer das Ergebnis eines vollständigen
  Datamine-Stands. Ragt ein alter Wert (z. B. BR eines Fahrzeugs, das gerade
  keine Datamine-Quelle hat) weiter, ist er als `source: carry` markiert.
- `grind-data.js` und der Katalog werden gemeinsam veröffentlicht; ein
  Ausfall zwischen beiden `rename`-Schritten ist ein sehr kleines Fenster
  (Datei zuerst, Katalog danach). Der nächste Lauf erkennt einen
  inkonsistenten Stand an den Hashes in `state.json` und baut ihn neu auf.
- Manche Fahrzeuge haben mehrere Sensoren/Waffen; das ist für den Tree-Planer
  ohne Belang, weil nur Name, Rang, BR und Kosten verwendet werden.
- Der Container-Updater ist netzwerkabhängig: GitHub-API-Fehler, Rate-Limits
  oder ungültige Datamine-Daten setzen den Status auf `error`, lassen aber die
  zuletzt gültige `grind-data.js` online. Der nächste Lauf versucht es erneut;
  `UPDATE_INTERVAL=0` deaktiviert ihn.
- Der Solver arbeitet auf dem Shop-Linien-/Segmentmodell und normalisiert
  Vorgänger präfix-geschlossen. Die Pläne sind für die 20 Bäume validiert;
  die exakten Schweden-Aviation-Regressionszahlen bleiben fixiert.
- Bei mehreren Zielen pro Baum ist der kombinierte Plan die **Union der
  optimalen Einzelpläne** mit deduplizierten Gates, kein globales
  Mehrziel-Optimum. Die Union ist immer gültig (präfix-geschlossen, Gates
  erfüllt) und zählt jeden Fahrzeugknoten genau einmal; sie kann aber
  theoretisch teurer sein als ein einzelner Mehrziel-Solve. Die per-Ziel-
  Kosten in der Queue sind Einzelplan-Kosten und können gemeinsame
  Gate-Fahrzeuge doppelt ausweisen; die Summary zeigt die kombinierten Kosten.
- Import/Export ist auf das UI-Datenmodell beschränkt: unbekannte Fahrzeug-IDs
  werden beim Import ignoriert, Ziellisten auf 16 pro Baum gekürzt. Die
  Ø-Spielewerte und Crew sind global in `localStorage` und werden nur beim
  Export des aktiven Profils mitgeschrieben.
- Fortschritt liegt nur im Browser (`localStorage`) und ist an Browser und
  Origin gebunden. Ohne JSON-Backup geht der Stand beim Löschen der
  Browserdaten, beim Wechsel des Geräts oder bei einer anderen Domain
  verloren. Das ist bewusst so, weil die öffentliche Seite ohne Login und
  Server auskommt.
