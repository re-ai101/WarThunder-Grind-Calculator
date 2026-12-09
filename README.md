# War Thunder Wiki-Filter

Ein kleiner, komplett offline nutzbarer Filter für Fahrzeuge aus der
[War Thunder Wiki](https://wiki.warthunder.com). Statt nur nach Nation, Rang und
BR zu suchen, lassen sich Flugzeuge und Helikopter nach ihren Systemen filtern:
**MAWS**, **ESA-Radar (AESA/PESA)**, Radar, TWS, IFF, IRST/TV, RWR (inkl.
Launch/Track), HMD, LWS, IRCM, Thermal, Nachtsicht, Ballistic Computer,
Flares/Chaff, VTOL, Landehaken, Bremsschirm, Fuel Dumping, Schwenkflügel,
Sprachwarnung, Boosters sowie **SARH, ARH, IR, TV, Laser, GPS und ARM** bei
gelenkten Waffen.

## Öffnen

`index.html` doppelklicken. Es wird kein Webserver, kein Login und keine
Internetverbindung benötigt – die Daten liegen in `units.js`, die Oberfläche in
`app.js` und `style.css`.

Der Forschungsbaum (`tree.html`) läuft genauso per Doppelklick über `file://`
oder auf einem beliebigen statischen Host. Fortschritt, Profile und Ziele
bleiben ausschließlich im Browser (`localStorage`); es gibt keinen Server und
keine Datenbank. Backup und Umzug laufen über JSON-Export/Import im
Profil-Dialog. Details unter
[Fortschritt im Browser](#fortschritt-im-browser-forschungsbaum).

Für eine lokale Vorschau über HTTP genügt ein statischer Server:

```bash
python3 -m http.server 8765
```

und <http://127.0.0.1:8765> öffnen. Der Forschungsbaum deckt alle 10 Nationen
mit Aviation und Ground (Army) ab. Für ein fertiges nginx-Image siehe
[Docker / Podman](#docker--podman-container).

## Bedienung

- **Suche** filtert nach Name, Nation, Rolle, Radar- und RWR-Modell.
- **Nation**, **Typ**, **Rang**, **BR**, **Rolle** und **Status** lassen sich
  kombinieren.
- Die **Ausstattungs-Chips** sind in Sensoren, Schutz und Flugzeug gruppiert
  und werden mit UND verknüpft: „MAWS“ + „ESA-Radar“ zeigt nur Fahrzeuge mit
  beidem.
- **MAWS oder ESA** oben ist der Schnellfilter für die ursprüngliche Frage;
  daneben gibt es „MAWS“, „ESA-Radar“ und „MAWS + ESA“.
- **SARH (BR ↑)** filtert auf Flugzeuge mit SARH-Lenkwaffen und sortiert nach
  BR aufsteigend – ganz oben steht damit das aktuell niedrigste SARH-Flugzeug.
- Ein Klick auf eine Zeile öffnet die Details (Radarmodell, Frequenzband,
  TWS/IFF/IRST, RWR-Modell und -Reichweite, gelenkte Bewaffnung, alle
  erfassten Systeme, Link zur Wiki-Seite).
- **CSV exportieren** schreibt genau die aktuell gefilterten Fahrzeuge mit
  allen Merkmalen als Semikolon-CSV (Excel-freundlich).
- Spaltenköpfe sortieren die Tabelle.

## Grind-Rechner

`grind.html` ist ein eigener Rechner für den **schwedischen Luftwaffen-Baum**:
Ziel wählen (Standard: JAS39E), Start ab Rank I oder Rank II, Optimierung auf
minimale RP oder minimale SL. Er berücksichtigt die Rank-Gates
(`6/6/6/3/5/4/5/3` für Schweden, dynamisch aus `rank.blkx`) und zeigt die
günstigste Fahrzeugkombination pro Rang sowie den Forschungsplan nach Linien.
`grind-data.js` enthält inzwischen alle 20 Bäume als `window.WT_TREES`;
`window.WT_GRIND` bleibt als Alias auf Schweden Aviation erhalten, damit
`grind.html` unverändert funktioniert.

Die Gates zählen **gekaufte** Fahrzeuge, nicht nur erforschte. Deshalb enthält
die SL-Summe die Kaufpreise der Gate-Fahrzeuge. Premium-, Event- und
Staffelfahrzeuge sind ausgeschlossen (sie kosten GE bzw. Staffel-RP),
Modifikationen ebenfalls. Crew-Training lässt sich optional einrechnen.

Beispiel JAS39E (Datamine-Commit `cf2ddfb1`, Stand 09.12.2026):

| Szenario | RP | SL | Fahrzeuge |
| --- | ---: | ---: | ---: |
| ab Rank I (BR 1.0, inkl. Rank-I-Gate) | 3.641.000 | 10.836.200 | 39 |
| ab Rank II (Rank I erledigt) | 3.628.300 | 10.832.000 | 33 |
| ab Rank II, minimale SL | 3.637.300 | 10.803.000 | 33 |
| ganzer Baum (56 researchable) | 6.142.000 | 18.507.700 | 56 |

Neu gegenüber dem eingefrorenen 55-Knoten-Snapshot ist die researchable
**F-35A (Finnland)** auf Rang IX: 410.000 RP / 1.100.000 SL. Für sie fehlt in
`data/units.json` noch ein Wiki-Eintrag; der Updater übernimmt deshalb den
Namen aus der Datamine-Lokalisierung (`units.csv`, `f_35a_finland_shop` →
`F-35A`) und BR `—` und warnt. Die JAS39E-Zahlen ändern sich dadurch nicht,
weil die F-35A nicht auf dem Zielpfad oder in einem benötigten Gate liegt.

Datenquelle: War-Thunder-Datamine (`shop.blkx`, `wpcost.blkx`, `rank.blkx`),
Namen/BR aus den vorhandenen Wiki-Daten (`data/units.json`). Der Rechner wird
mit `python3 tools/update_grind_data.py --apply` aktualisiert; der alte Aufruf
`python3 tools/build_grind.py` ist ein Alias darauf.

## Forschungsbaum

`tree.html` zeigt alle **20 researchable Bäume**: 10 Nationen × Aviation und
Ground (Army). Jeder Baum hat Ränge als Zeilen und Linien als Spalten; die
Zahl der Linien, Ränge und Gates kommt aus den Daten. Unbekannte Liniennamen
fallen auf `Linie N` zurück. Es wird immer nur der aktive Baum gerendert;
die übrigen Bäume werden erst beim Wechsel als Kern erzeugt.

- **Nation/Typ:** Die zehn Nationen-Tabs und Aviation/Ground (Army) sind
  aktiv. Helikopter und Marine bleiben als Platzhalter deaktiviert.
- **Klick** auf eine Karte: offen → erforscht → gekauft → offen.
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
  daher alle Vorfahren.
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
  Ziel-Toggle, Zielwechsel, Min. RP/Min. SL, Crew-Toggle, Nation/Typ-Wechsel,
  Reset und Reload. Sind alle Ziele gekauft, sind die Restkosten 0; sind nur
  einige gekauft, enthält der Plan nur die übrigen Ziele.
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
  aller 20 Bäume mit Nation, Typ, Besitz, Erforscht sowie ausgegebenen RP und
  SL, Gesamtzeile und hervorgehobenem aktiven Baum. Die Tabelle ist auf
  schmalen Bildschirmen scrollbar. Formel: **RP = erforscht + gekauft; SL =
  gekauft**; Crew, Mods und Teil-Forschung zählen nicht, es gelten
  Listenpreise. Die Werte werden bei jedem Öffnen aus den aktuellen States
  berechnet (`WTTreeCore.computeSpent`), nicht gespeichert.
- **Reset:** leert nur den aktiven Baum (Status, **Zielliste**, Optimierung,
  Crew, Suche), nicht die anderen Nationen.
- **Share-Link:** Der Hash enthält den aktiven Baum, alle Ziellisten und den
  globalen Status. Neue Links speichern `trees[key].ids`; alte v1/v2-Links mit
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
- **Validierung:** `node tools/test-tree.js` prüft einen eingefrorenen
  55-Knoten-Snapshot mit den bekannten Szenarien leerer Baum + JAS39E
  (3.641.000 RP / 10.836.200 SL / 39 Fahrzeuge / 8/8 Gates), Rank I–II
  gekauft (3.577.000 RP / 10.754.000 SL / 27 Fahrzeuge), Ziel gekauft (0),
  ein erforschter Knoten (0 RP für den Knoten, SL bleibt, Gate zählt erst nach
  dem Kauf) sowie die Spiele-Schätzung inkl. Aufrundung, einseitiger Eingabe
  und ungültiger Werte. Zusätzlich laufen Live-Invarianten gegen die aktuelle
  `grind-data.js` (Schweden Aviation: 56 Knoten, Ziel JAS39E, exakte Summen)
  und 423 Baum-Checks für alle 20 Bäume (Counts, Kosten, Gates, Ziel-Default,
  Solver für RP und SL, präfix-geschlossene Pläne, globale ID-Eindeutigkeit,
  Reserve-/Ground-Stichproben). Die Ausgaben-Ableitung wird mit 37 Checks
  geprüft: leer, owned vs. researched, mehrere Bäume, Gesamtsumme,
  Doppelzählung, Schweden-Beispiel (JAS39E-Pfad) und alle owned = `fullTree`.
  Die Plan-Kartenlogik (`planCardInfo`) läuft mit 84 Checks: Ziel/Pfad/Gate,
  Planreihenfolge, offen/erforscht/gekauft, Min. RP vs. Min. SL, Ziel gekauft,
  kein Ziel, Schweden-Beispiel, Live-Änderung sowie Neuberechnung nach
  Zielpfad-Kauf, geplantem Gate, alternativem Gate, irrelevanter Forschung
  und Off-Plan-Markierung. Weitere 71 Checks decken Multi-Ziel-Union,
  Gate-Deduplizierung, alle/teils gekauft, Min. RP/Min. SL, per-Ziel-Status
  sowie alte und neue Share-Link-Payloads ab.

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

Stand: Datamine-Commit `cf2ddfb1`, 09.12.2026. Premium-, Event- und
Staffelfahrzeuge sind nicht enthalten.

## Fortschritt im Browser (Forschungsbaum)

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
- **Badge/Hinweis:** Oben steht **Lokal gespeichert**; der Hinweis unter dem
  Header erinnert daran, regelmäßig zu exportieren.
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
- **Tests:** Die Persistenz wird im Browser-Proof über HTTP und `file://`
  geprüft (Profilwechsel, Multi-Ziel, Reload, Import/Export, Share-Link). Die
  Node- und Updater-Tests laufen weiter; Backend-Server-Tests entfallen, das
  nginx-Image inklusive Auto-Updater prüft `tools/test_docker.sh`.

## Statisches Hosting

Die Seite besteht nur aus HTML/CSS/JS und den Datendateien. Es gibt keinen
Build-Schritt und keine Runtime-Abhängigkeiten. Den Projektordner (oder den
Inhalt, der veröffentlicht werden soll) hochladen; `index.html` ist der
Einstieg, `tree.html` und `grind.html` sind direkte Seiten.

- **GitHub Pages:** Repository veröffentlichen, in den Settings unter Pages
  den Branch/Ordner wählen (z. B. `main` / `/ (root)`). `index.html`,
  `tree.html`, `grind.html`, `units.js`, `grind-data.js` und die CSS/JS-Dateien
  müssen im veröffentlichten Ordner liegen. `data/proof/`, Caches und Backups
  nicht mitveröffentlichen.
- **Netlify:** Ordner per Drag-and-drop oder Git-Integration verbinden; kein
  Build-Kommando, Publish-Verzeichnis ist der Projektordner.
- **Cloudflare Pages:** Git-Integration oder Direct Upload; Framework
  „None“, Build-Kommando leer, Ausgabeverzeichnis der Projektordner.

Nach einem Datenupdate (`python3 tools/update_grind_data.py --apply`) die
aktualisierte `grind-data.js` committen und erneut deployen. Ein Browser-Reload
lädt die neue Datei; der lokale Fortschritt bleibt erhalten, solange Origin und
Browser gleich bleiben.

**Attribution/Disclaimer:** Fahrzeugdaten und Namen stammen aus dem
[War Thunder Wiki](https://wiki.warthunder.com) und dem
[War-Thunder-Datamine](https://github.com/gszabi99/War-Thunder-Datamine). War
Thunder und zugehörige Marken sind Eigentum von Gaijin Entertainment. Dieses
Projekt ist ein unabhängiges Fan-Werkzeug und **nicht mit Gaijin affiliiert,
von Gaijin gesponsert oder endorsed**. Maßgeblich sind immer die Angaben im
Spiel.

**Lizenz:** Die Lizenzwahl ist noch offen. Bis eine Lizenzdatei im Repository
liegt, gilt kein automatisch erteiltes Nutzungsrecht über das hinaus, was
gesetzlich erlaubt ist; Daten Dritter unterliegen den Bedingungen der oben
genannten Quellen.

## Docker / Podman (Container)

Für statisches Hosting gibt es ein schlankes nginx-Image mit eingebautem
Datenupdater. Es enthält die Runtime-Dateien (`index.html`, `tree.html`,
`grind.html`, CSS/JS, `units.js`, `grind-data.js`, `README.md`), die beiden
Updater-Module und die Eingabedaten `data/units.json` /
`data/ground_units.json`. Es gibt **kein Backend, keine Datenbank, kein
SQLite** und keine serverseitigen Nutzerdaten. Fortschritt, Profile und Ziele
bleiben wie bei `file://` im `localStorage` des Browsers.

Der Container aktualisiert `grind-data.js` beim Start und danach alle 24
Stunden aus dem War-Thunder-Datamine. nginx liefert währenddessen weiter die
zuletzt gültige Datei; ein fehlgeschlagener Lauf lässt den alten Stand online.
Dafür muss der Webroot schreibbar sein (kein `read_only`). Die Rohdaten
`data/units.json` und `data/ground_units.json` sind einkompiliert; Caches und
Backups liegen in `/opt/warthunder/data/` und können optional als Volumes
persistiert werden. `tools/`, Proofs und die übrigen Rohdaten bleiben außerhalb
des Build-Kontexts.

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
und persistentem Cache/Backup:

```bash
docker run --rm -d --name warthunder-wiki -p 8080:80 \
  -e UPDATE_INTERVAL=21600 \
  -v warthunder-datamine:/opt/warthunder/data/datamine \
  -v warthunder-backups:/opt/warthunder/data/backups \
  warthunder-wiki:latest
docker logs -f warthunder-wiki
```

Danach <http://127.0.0.1:8080> öffnen. Die drei Seiten sind direkt erreichbar:

- <http://127.0.0.1:8080/> bzw. `/index.html` — Filter
- <http://127.0.0.1:8080/tree.html> — Forschungsbaum
- <http://127.0.0.1:8080/grind.html> — Grind-Rechner

Stoppen: `docker stop warthunder-wiki` bzw. `podman stop warthunder-wiki`.

### Docker Compose

```bash
docker compose up -d --build
# oder mit Podman:
podman-compose up -d --build
```

Compose mappt **8080:80**, setzt `restart: unless-stopped`, übergibt
`UPDATE_INTERVAL` und `UPDATE_BACKUP_RETENTION`, persistiert Datamine-Cache und
Backups in benannten Volumes und prüft `/healthz`. Der Service läuft **nicht**
mit `read_only`, weil der Updater den Webroot schreiben muss. Stoppen/entfernen:

```bash
docker compose down
# oder: podman-compose down
```

### Automatisches Datenupdate

- **Erster Lauf und Intervall:** Der Updater startet beim Containerstart und
  danach alle `UPDATE_INTERVAL` Sekunden (Default `86400` = 24 h). `0` schaltet
  ihn vollständig aus; dann wird nur der einkompilierte Stand ausgeliefert.
- **Ablauf:** GitHub-Datamine (`shop.blkx`, `wpcost.blkx`, `rank.blkx`,
  optional `units.csv`) wird per HTTPS geladen, gegen Blob-/SHA-256-Hashes
  geprüft, mit `data/units.json` und `data/ground_units.json` gebaut und
  validiert. Danach wird die neue `grind-data.js` in eine Staging-Datei
  geschrieben und per `cp` + `rename` atomar in den Webroot veröffentlicht.
  Schlägt irgendein Schritt fehl, bleibt die alte Datei unverändert online.
- **Status:** `/update-status.json` enthält `status`, `lastAttempt`,
  `lastSuccess`, `lastError`, `interval`, `dataDate` und `sourceCommit`. Die
  Forschungsbaum-Seite zeigt oben **Stand … · Update …** und in den Hinweisen
  das letzte Update; bei einem Fehler erscheint ein roter Hinweis, während der
  alte Datenstand weiter bedient wird.
- **Logs:** `docker logs -f warthunder-wiki` bzw.
  `podman logs -f warthunder-wiki`. Der Entrypoint loggt `[entrypoint]`, jeder
  Lauf `[update] start`, das Updater-Ergebnis und `[update] ok: published`
  bzw. `[update] FAILED`. Die Logs landen ohne zusätzliche Datei in
  `docker logs`.
- **Netzwerk:** Nur HTTPS zu `api.github.com` und
  `raw.githubusercontent.com` (GitHub-API-Rate-Limit; optional
  `GITHUB_TOKEN`). Sonst gibt es keine Runtime-Abhängigkeiten außer nginx,
  `python3` und `ca-certificates`.
- **Backups und Cache:** `/opt/warthunder/data/backups/` behält standardmäßig
  die letzten **10** `grind-data-*.js` (`UPDATE_BACKUP_RETENTION`);
  `/opt/warthunder/data/datamine/` hält den Download-Cache und `state.json`.
  Beide Verzeichnisse können als Volumes persistiert werden. `units.json` und
  `ground_units.json` liegen fest im Image und werden von diesen Mounts nicht
  überdeckt.
- **Was aktualisiert wird:** ausschließlich `grind-data.js` (alle 20 Bäume).
  `units.js` und der Wiki-Feature-Filter (MAWS, ESA, SARH usw.) sind ein
  separater Scrape-/Enrich-/Build-Prozess und werden im Container **nicht**
  automatisch aktualisiert. Dafür ist ein Image-Rebuild nötig.
- **Deaktivieren / Image-Rebuild:** `-e UPDATE_INTERVAL=0` (oder Compose-Variable)
  deaktiviert den Scheduler. Für Code-, `units.js`- oder Filteränderungen das
  Image unter demselben Tag neu bauen und den Container neu erstellen:
  `docker build -t warthunder-wiki:latest .` und
  `docker compose up -d --build`. Es gibt **keine Registry-Publikation** und
  keinen Push-Schritt; das Image bleibt lokal.
- **Image-Größe:** Das getestete Podman-Image ist **ca. 111 MiB** groß
  (111,3 MiB im Test; nginx-Alpine-Basis, `python3`, `ca-certificates`,
  Updater-Module, `units.json`, `ground_units.json` und die statischen Seiten).
  Die exakte Größe steht im Abschluss des Container-Tests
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

Im Container aktualisiert der Scheduler `grind-data.js` selbstständig; dafür
ist **kein Rebuild** nötig. Der Browser lädt die neue Datei nach einem Reload
(no-cache/ETag), der lokale Fortschritt bleibt erhalten. Der alte Stand bleibt
online, wenn der Lauf fehlschlägt.

Ein Image-Rebuild ist nur nötig, wenn sich Code, `units.js`, die
Feature-Filter-Daten oder die einkompilierten Eingabedateien ändern. Dafür die
Dateien lokal neu bauen und das Image neu erstellen:

```bash
python3 tools/update_grind_data.py --apply
# optional: python3 tools/scrape_ground_units.py
# optional für den Wiki-Filter: scrape_units/sensors/weapons + enrich_units + build_site
docker build -t warthunder-wiki:latest .          # oder podman build --format docker ...
docker compose up -d --build                      # oder podman-compose up -d --build
```

`units.js` und der Wiki-Feature-Filter werden vom Container-Updater bewusst
nicht angefasst; sie brauchen den separaten Scrape-/Build-Prozess und ein neues
Image.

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
im Image liegen. Für den Update-Test wird ein lokales `grind-data.js`-Fixture
mit `UPDATE_FIXTURE_FILE` und `UPDATE_INTERVAL=2` eingebunden — **ohne
Netzwerk**. Geprüft werden der erste Lauf, der atomare Publish in den Webroot,
`/update-status.json`, ein zweiter geplanter Lauf, die Logs, der Fehlerpfad
(alter Stand bleibt online, Status `error`) und die Erholung danach.
`UPDATE_INTERVAL=0` wird in einem zweiten Container als deaktiviert geprüft.
Wenn `data/datamine/` vorhanden ist, läuft der echte Updater zusätzlich
offline mit `--source-dir` im Container und validiert sein Ergebnis.

Zusätzlich laufen die bestehenden Node-/Updater-Tests und — wenn Chromium
vorhanden ist — ein Headless-Browser-Smoke-Test mit Screenshots in
`data/proof/` (`docker-index.png`, `docker-tree.png`, `docker-grind.png`). Der
Browser-Test prüft auch das Update-Badge/Datenstand. Der Container wird immer
entfernt; das Image bleibt zur Inspektion liegen, außer `CLEAN_IMAGE=1` ist
gesetzt.

## Grind-Daten aktualisieren

`tools/update_grind_data.py` holt den neuesten Stand aus
[gszabi99/War-Thunder-Datamine](https://github.com/gszabi99/War-Thunder-Datamine)
und baut `grind-data.js` für **alle 20 researchable Bäume** neu. Das Tool nutzt
nur die Python-Standardbibliothek (`urllib`, `json`, `hashlib`, `argparse`,
`tempfile`, `shutil`, `csv`).

```bash
# Standard: nur prüfen, niemals schreiben
python3 tools/update_grind_data.py --check

# Bauen, Diff zeigen, aber nichts ersetzen
python3 tools/update_grind_data.py --dry-run

# Validieren, backupen, atomar ersetzen
python3 tools/update_grind_data.py --apply

# nur die neuesten 10 Backups behalten (0 = alle; Container nutzt 10)
python3 tools/update_grind_data.py --apply --backup-retention 10

# lokale Dateien statt GitHub (z. B. für Tests/Offline)
python3 tools/update_grind_data.py --source-dir /pfad/mit/den/dateien --apply

# Rebuild erzwingen, auch wenn Commit/Hashes unverändert sind
python3 tools/update_grind_data.py --apply --force

# Ground-Namen/BR-Quelle aktualisieren (separater Wiki-Scrape)
python3 tools/scrape_ground_units.py
```

Der alte Aufruf `python3 tools/build_grind.py` ist ein Alias für `--apply`
(mit `--check`/`--dry-run`/`--apply` wird das Argument unverändert
weitergegeben).

### Quelle und Ablauf

- Default-Branch, letzter Commit, Tree und die Pfade von `shop.blkx`,
  `wpcost.blkx`, `rank.blkx` und der optionalen Lokalisierung `units.csv`
  werden über die GitHub-API gefunden. Die Dateien werden per HTTPS von
  `raw.githubusercontent.com` **auf dem Commit-SHA** geladen, nicht vom
  beweglichen Branch.
- Der Recursive-Tree ist bei diesem großen Repo abgeschnitten; das Tool läuft
  dann den Tree Verzeichnis für Verzeichnis ab (config-Verzeichnisse zuerst)
  und ergänzt die bekannte `lang.vromfs.bin_u/lang/units.csv` über die
  Contents-API. Pfade mit `..`, absoluten Pfaden oder Backslashes werden
  verworfen.
- Jede Datei wird gegen den Git-Blob-SHA aus der Tree-Antwort und gegen ein
  Größenlimit (96 MiB pro Datei) geprüft. Es wird nichts ausgeführt:
  `shop.blkx`, `wpcost.blkx` und `rank.blkx` werden nur als JSON geparst,
  `units.csv` nur als CSV gelesen.
- Rank-Gates kommen dynamisch aus
  `needBuyToOpenNextInEraAircraft1..N` bzw.
  `needBuyToOpenNextInEraTank1..N`; eine Lücke in der Reihe oder ein Gate
  oberhalb der verfügbaren researchable Fahrzeuge bricht ab.
- Premium-, Event-, Marketplace- und Staffelfahrzeuge werden anhand der
  Shop-Flags und des `premium`-Felds aus `data/units.json` bzw.
  `data/ground_units.json` ausgeschlossen. Reine Premium-Linien werden
  übersprungen. Folder-/Gruppen-Objekte (auch ohne `image`) werden erkannt:
  erstes researchable Kind ist Hauptknoten, weitere Kinder werden optionale
  Knoten mit `parent`; ein `slaveUnit`-System (z. B. CLAWS/NASAMS) wird als
  FCS-Hauptknoten plus optionaler Launcher abgebildet. Metadaten wie `rank`
  oder `slaveUnit` werden nie zu Fahrzeug-IDs.
- Luftfahrt-Namen und RB-BR kommen aus `data/units.json`. Ground-Namen und
  RB-BR kommen aus `data/ground_units.json` (Wiki-Ground-Tree). Fehlt ein
  Wiki-Eintrag, wird zuerst die Datamine-Lokalisierung (`units.csv`,
  `*_shop`) verwendet; erst danach greift ein lesbarer Fallback-Name. BR `—`
  wird nur bei fehlender Quelle gesetzt und gewarnt (Reserven sind davon
  ausgenommen). Fehlende `wpcost`-Einträge werden als 0 übernommen und
  ebenfalls gewarnt.
- Vor dem Schreiben wird das komplette `window.WT_TREES`-Objekt validiert:
  10 Nationen × 2 Typen, keine global doppelten IDs, alle Knoten mit
  `id/name/rank/br/rp/sl/train`, gültige `parent`-Indizes, konsistente
  Hauptketten, plausible Gates, passende `fullTree`-Summen und ein gültiges
  `targetDefault` pro Baum. Schweden Aviation muss Ziel `saab_jas39e` behalten.
  Danach wird die exakt geschriebene Datei noch einmal geparst und validiert.
- Neue Ränge und Linien sind in `tree-core.js`, `tree.js` und `grind.js`
  datengetrieben; unbekannte Linienlabels fallen auf `Linie N` zurück. Eine
  inkompatible Struktur (z. B. fehlendes `range`, fehlende Gates, fehlendes
  Ziel, Duplikate) bricht ab, ohne die alte Datei zu ersetzen.

### Cache, Backup, Rollback

- Cache: `data/datamine/` (gitignored) mit den drei Datamine-Dateien, der
  optionalen `units.csv` und `state.json` (Commit, Commit-Datum, Pfade,
  Blob-SHAs, SHA-256, Größen, Formatversion, zuletzt geschriebene Ausgabe).
  Sind Commit, Formatversion und Cache-Hashes unverändert, bricht
  `--check`/`--apply` ohne Download und ohne Rebuild ab.
- Backup: Vor jedem echten Ersetzen wird
  `data/backups/grind-data-<timestamp>.js` angelegt (gitignored). Bei
  inhaltlich unveränderten Daten wird weder Backup noch Ausgabe geschrieben;
  `--force` erzwingt beides. `--backup-retention N` behält nur die neuesten
  `N` Backups (`0` = alle); der Container setzt `10`
  (`UPDATE_BACKUP_RETENTION`).
- Schreiben: temp-Datei im Zielverzeichnis, `fsync`, erneutes Parsen,
  `os.replace`. Schlägt irgendetwas fehl, bleibt die alte `grind-data.js`
  unverändert.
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
  Ground-Namen/BR kommen aus `data/ground_units.json`; dieses File wird vom
  separaten `tools/scrape_ground_units.py` erzeugt und vom Updater nur
  gelesen.
- Der Wiki-Feature-Filter (`MAWS`, ESA, SARH usw.) ist ein separater
  Scrape-/Enrich-Prozess (`tools/scrape_*.py`, `tools/enrich_units.py`,
  `tools/build_site.py`) und wird vom Grind-Updater nicht berührt.
- `data/units.json` wird nicht automatisch neu gescrapt. Neue Fahrzeuge
  bekommen bis zum nächsten Wiki-Lauf Fallback-Name/BR; das ist im Diff und
  in den Warnungen sichtbar.

### Tests

```bash
python3 tools/test_update_data.py   # 36 Tests: Parser, Filter, Gates, alle 20 Bäume, Serialisierung/Diff, Backup/Atomic/Retention, Netzwerk-Mocks
node tools/test-tree.js             # 131 Snapshot-Checks + 11 Live-Checks + 423 Baum-Checks + 37 Ausgaben-Checks + 84 Plan-Karten-Checks + 71 Multi-Ziel-/Share-Checks
tools/test_docker.sh                # Container: Build, HTTP, /api-404, Header, gzip, Healthcheck, Auto-Update/Scheduler/Fehlerpfad, Browser-Smoke
```

Backend-Server-Tests gibt es nicht, weil die öffentliche Seite ohne Server läuft.
`tools/test_docker.sh` prüft das statische nginx-Image (kein Backend, kein
SQLite), den Auto-Updater mit einem lokalen Fixture (kein Netzwerk) und führt
zusätzlich die Node-/Updater-Tests aus. Die Browser-Prüfung deckt die statische
Persistenz und das Update-Badge ab.

Die exakten Regressionszahlen (3.641.000 RP / 10.836.200 SL / 39 Fahrzeuge)
liegen im eingefrorenen Snapshot `tools/fixtures/grind-data-snapshot.js`.
`grind-data.js` selbst wird über Invarianten und Stichproben für alle 20 Bäume
geprüft, damit neue Datamine-Stände die Tests nicht still verändern. Die
Schweden-Aviation-Zahlen bleiben durch den Snapshot und die Live-Prüfung
fixiert.

### Browser-Proof

Mit Chromium/ChromeDriver wurde die Seite ohne Server über
`python3 -m http.server` sowie per `file://` geprüft: drei Seiten laden ohne
Konsolen-/Seitenfehler, keine `/api`-Requests, Profil anlegen/wechseln/
umbenennen/löschen, zwei Ziele in einem Baum, kombinierter Plan, Reload,
Export/Import-Roundtrip inkl. Namenskonflikt-Suffix, Gesamtbackup,
v2-/v3-Share-Link, Reset-Persistenz und Migration des alten
`wt-tree-v1`-Einzelstands nach `default`. Ergebnis: **75/75 Checks**,
0 Konsolen-/Seitenfehler, 0 `/api`-Requests. Screenshots liegen in
`data/proof/` (`static-multi-target.png`, `static-profiles.png`,
`static-import.png`, `static-reload.png`, `static-file.png`,
`static-http.png`, `static-index.png`, `static-grind.png`); der Ordner ist
gitignored und gehört nicht ins öffentliche Repo.

Zusätzlich prüft `tools/test_docker.sh` die drei Seiten gegen das gebaute
nginx-Image (Port 8080:80): Index mit 1467 Fahrzeugen, Forschungsbaum mit 56
Schweden-Karten und JAS39E 3.641.000 RP / 10.836.200 SL, Grind-Rechner mit 39
Fahrzeugen und 8/8 Gates, localStorage über Reload, 0 Konsolenfehler, 0
fehlgeschlagene Requests, 0 `/api`-Requests und 0 externe Requests. Für den
Update-Test läuft der Container mit einem lokalen `grind-data.js`-Fixture
(`dataDate 2099-01-02`, Commit `ffffffff…`) und `UPDATE_INTERVAL=2`; der
Browser prüft, dass das Badge **Stand 02.01.2099 · Update …** anzeigt. Die
Container-Screenshots heißen `data/proof/docker-index.png`,
`data/proof/docker-tree.png` und `data/proof/docker-grind.png`.

## Daten

- Quelle Luftfahrt: Fahrzeugseiten der englischen War Thunder Wiki
  (`https://wiki.warthunder.com/unit/<slug>`), Stand **24.11.2026**.
- Quelle Ground: `https://wiki.warthunder.com/ground`, eingebettete
  `window.WT_UnitList` (Slug, Name, Nation, Rang, Premium-Flag, AB/RB/SB-BR).
  `tools/scrape_ground_units.py` schreibt daraus `data/ground_units.json`.
  Das Wiki speichert BR als `(BR − 1.0) / 0.3`; `0` ist die 1.0-Reserve.
  Die Zuordnung zu den Datamine-IDs ist case-insensitiv (z. B.
  `sw_pvkv_III` ↔ `sw_pvkv_iii`).
- **MAWS** gilt als vorhanden, wenn die Wiki-Seite in der
  Flares/Chaff-Ausstattung ein „Missile Approach Warning system“ nennt oder
  eine MAW-Modifikation führt.
- **ESA-Radar** gilt als vorhanden, wenn der Radar-Popover den Modus
  **„TWS ESA“** zeigt. Das ist das ingame Merkmal für elektronisch scannende
  Radare. Die Unterscheidung **AESA/PESA** stammt aus dem Radarmodell
  (z. B. `CAPTOR ECRS`, `AN/APG-83`, `RBE2 AESA` = AESA; `N011M`, `N035E`,
  `V004` = PESA).
- **Radar, TWS, IFF** werden aus den Checkmarken der Radar-Popover gelesen.
  Die Wiki setzt „Radar“ teilweise auch bei reinen ESM-Systemen (z. B.
  Su-25SM3 mit L-150), daher ist der Radar-Filter eher „Radar/ESM“.
- **IRST/TV** kommt aus dem Feld „Optical Detection“.
- **RWR Launch/Track/IFF** kommt aus den Checkmarken des RWR-Popovers.
- **Landehaken, Bremsschirm, Fuel Dumping, Schwenkflügel, Nachtsicht,
  Sprachwarnung, Boosters** sind reine Ausstattungsmerkmale der Wiki.
- **SARH/ARH/IR/TV/Laser/GPS/ARM** kommen aus dem Feld „Guidance“ der
  Waffen-Popover. Der SARH-Filter zählt nur **Luft-Luft-SARH**; SARH-gelenkte
  Anti-Radiation-Raketen (Shrike, Martel, Kh-58) laufen unter **ARM**.
- BR-Werte sind die RB-BRs; AB/SB stehen im Tooltip bzw. in den Details.
- Die Wiki wird von Hand gepflegt. Neue Updates können daher leicht von den
  ingame Werten abweichen. Maßgeblich ist immer das Spiel.

## Neu bauen

Wiki-Filterdaten:

```bash
python3 tools/scrape_units.py   # lädt/aktualisiert die Wiki-Seiten (Cache: .cache/)
python3 tools/scrape_sensors.py # Radar-/RWR-Checkmarken für Fahrzeuge mit Sensoren
python3 tools/scrape_weapons.py # Waffen-Guidance (SARH, ARH, IR, ...) für alle Fahrzeuge
python3 tools/enrich_units.py   # leitet die Filter-Merkmale ab
python3 tools/build_site.py     # schreibt units.js für die Oberfläche
```

`tools/scrape_units.py`, `tools/scrape_sensors.py` und
`tools/scrape_weapons.py` nutzen nur die Python-Standardbibliothek. Die
HTML-Seiten werden unter `.cache/`, `.cache_sensors/` bzw. `.cache_weapons/`
zwischengespeichert; löschen der Ordner erzwingt einen vollständigen Neuabruf.

Grind-Daten (alle 20 Bäume):

```bash
python3 tools/scrape_ground_units.py   # Ground-Namen/BR (Wiki, Cache: .cache_ground/)
python3 tools/update_grind_data.py --apply
```

## Dateien

```
index.html        Filter-Oberfläche
grind.html        Schweden-Grind-Rechner
tree.html         Forschungsbaum aller Nationen (Besitz/Forschung/Zielplan)
style.css         Stil für alle Seiten
grind.css         Zusatzlayout für den Grind-Rechner
tree.css          Zusatzlayout für den Forschungsbaum
app.js            Filter-, Tabellen-, Detail- und CSV-Logik
grind.js          Rank-Gate-Optimierer und Plan-Anzeige
tree.js           Baum-UI, Status-Zyklus, Suche, Persistenz, Profile, Import/Export, Share-Link, Plan-Overlay
tree-core.js      Solver (Einzel- und Multi-Ziel-Union), Präfix-Normalisierung, Ausgaben-Ableitung, Plan-Kartenrollen, Share-Codec (auch in Node nutzbar)
units.js          kompakte Fahrzeugdaten für die Oberfläche (generiert)
grind-data.js     alle 20 Bäume als window.WT_TREES + WT_GRIND-Alias (generiert)
Dockerfile        nginx:1.30.8-alpine + python3/ca-certificates, Runtime-Dateien, Updater, EXPOSE 80, HEALTHCHECK
nginx.conf        gzip, no-cache für HTML/JS/JSON/CSS, Security-Header, /healthz, /update-status.json, /api -> 404
docker-compose.yml  Build, Port 8080:80, restart, UPDATE_INTERVAL, Cache-/Backup-Volumes, Healthcheck
.dockerignore     hält .git, die meisten tools, Caches, Rohdaten, Backups und Proofs aus dem Build-Kontext
docker/entrypoint.sh  startet nginx (PID 1) und den Update-Loop
docker/update_loop.sh  erster Lauf sofort, danach alle UPDATE_INTERVAL Sekunden
docker/update_once.sh  Updater/Fixture -> Staging -> atomarer Publish, Status/Logs
docker/update_status.py  schreibt update-status.json atomar
data/units.json   vollständige Luftfahrt-Rohdaten inkl. Feature-Texten, Sensoren und Waffen
data/ground_units.json  Ground-Namen/BR/Premium-Flags aus dem Wiki-Ground-Tree
data/proof/       Browser-Proof-Screenshots (gitignored, nicht veröffentlichen)
data/datamine/    Datamine-Cache + state.json (ignoriert)
data/backups/     Backups von grind-data.js (ignoriert, Container-Retention 10)
data/maws_esa.csv alle MAWS-/ESA-Fahrzeuge als Tabelle (Semikolon-getrennt)
data/sarh.csv     alle 121 SARH-Flugzeuge, nach BR aufsteigend
tools/update_grind_data.py  GitHub-Download, Diff pro Baum, Backup/Retention, atomisches Schreiben
tools/grind_build.py        Parser/Filter/Validierung für alle 20 Bäume (ohne Netzwerk)
tools/scrape_ground_units.py  Wiki-Ground-Tree -> data/ground_units.json
tools/fixtures/grind-data-snapshot.js  eingefrorene 55-Knoten-Regression
tools/test_docker.sh        Container-Build, HTTP-/Header-/Healthcheck-/Update-/Browser-Test
tools/browser_smoke.mjs     Headless-Chromium-Smoke ohne npm-Abhängigkeiten
tools/            Scraper, Parser, Ableitungs-, Build- und Test-Skripte
```

## Bekannte Grenzen

- Der Tree-Planer deckt **Aviation und Ground (Army)** für alle 10 Nationen ab.
  Helikopter, Marine und Cross-Links folgen später; die Tabs sind deaktiviert.
- Ground-Namen/BR kommen aus dem Wiki-Ground-Tree (`data/ground_units.json`).
  Neue Datamine-Fahrzeuge, die dort noch fehlen, erhalten einen Namen aus
  `units.csv` (Datamine-Lokalisierung) oder einen lesbaren Fallback und BR
  `—`; der Updater warnt. Aktuell betrifft das v. a. neue Top-Tier-Fahrzeuge
  (z. B. F-35-Varianten, Su-35S, einige SAM-TEL/FCS) und Reserve-/Sonderfälle.
- Die Wiki listet MAWS als Ausstattungsmerkmal, unterscheidet aber nicht
  zuverlässig zwischen serienmäßig und als Modul erforschbar.
- Manche Fahrzeuge haben mehrere Radare/Sensoren; das Modellfeld kann dann
  mehrere Systeme enthalten.
- `data/units.json` (Luftfahrt) und `data/ground_units.json` (Ground) werden
  nicht vom Grind-Updater neu gescrapt; dafür gibt es die separaten
  Scrape-Tools. Der Container-Updater aktualisiert nur `grind-data.js`;
  `units.js` und der Wiki-Feature-Filter brauchen einen Image-Rebuild.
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
