# War Thunder Planner

A small, fully offline planner for research trees, targets and RP/SL costs in
War Thunder. The site shows all **44 researchable trees** (10 nations ×
Aviation, Ground/Army and Helicopters plus Bluewater and Coastal for the seven
naval nations), keeps ownership, research and targets in the
browser and calculates **everything** in the research tree: target,
optimisation (minimum RP or minimum SL), remaining RP/SL, rank gates, crew
training and start rank. One global search finds every researchable,
premium, event and squadron vehicle across all 44 trees by name, nation, type,
rank, BR or line number. There is no separate grind calculator any more;
`grind.html` only redirects old bookmarks to `tree.html`.

The earlier wiki feature-filter page (MAWS, ESA, SARH, …) and the wiki
scrapers are removed. Only the tree planner remains. The only data source is
the [War Thunder Datamine](https://github.com/gszabi99/War-Thunder-Datamine);
names, RB battle ratings and ranks are read from the datamine and refreshed
automatically on the first container start and on every new datamine commit.
The landing page loads only `i18n.js`, the generated `site-summary.js`,
`pwa.js` and `index.js`; the full payload (`grind-data.js`, `tree-core.js`,
`tree.js`) is loaded by `tree.html` only.

The interface is **English only** — one language, no language switch and no
language parameter (see [Language](#language)). On HTTPS or `localhost` the
planner is also an installable PWA: after the first online visit the app shell
and the last data stand are cached for offline use (see
[PWA and offline use](#pwa-and-offline-use)).

## Opening the site

Double-click `index.html`. No web server, login or internet connection is
needed. The landing page only links to:

- `tree.html` — the research trees of all nations, including the calculator

`grind.html` stays as a minimal redirect (meta refresh + link plus the external
`grind-redirect.js` fallback, no calculator and no inline script) so old
bookmarks do not hit a 404.

Progress, profiles and targets stay exclusively in the browser
(`localStorage`); there is no server and no database. Backup and moving to
another device use JSON export/import in the profile dialog. Details in
[Progress in the browser](#progress-in-the-browser).

For a local HTTP preview a static server is enough:

```bash
python3 -m http.server 8765
```

and open <http://127.0.0.1:8765>. For a ready-made nginx image see
[Docker / Podman](#docker--podman-container).

## PWA and offline use

The planner is an installable PWA on HTTPS or `localhost`. Both
`index.html` and `tree.html` carry the manifest link in an inert
`<template id="pwaManifest">`; `pwa.js` activates it on http(s). The manifest
uses the dark background (`#1d232a`), `start_url: "./tree.html"`,
`scope: "./"`, `display: "standalone"`, 192×192 and 512×512 icons (plus a
maskable 512×512 icon) and a 180×180 Apple touch icon. Installation uses the
browser's own install action; there is no separate install button.

After the first online visit `pwa.js` registers `sw.js` and the worker
precaches the app shell (HTML, CSS, `i18n.js`, `index.js`, `tree-core.js`,
`tree.js`, `pwa.js`, the manifest and the icons) together with the last
published data files (`grind-data.js`, `site-summary.js`). Navigation, the
tree, the local search and the global search then work offline. An offline
banner appears while `navigator.onLine` is false; progress stays in
`localStorage` and is never sent anywhere.

Cache strategy:

- **Navigation and data:** network first, cache only as the offline/error
  fallback. This applies to `grind-data.js`, `site-summary.js` and
  `update-status.json`, so an online visit always sees the current daily data
  stand and never freezes it permanently. If the network is offline, a
  navigation request gets HTTP 5xx (for example 502/503 from a proxy), or a
  data request gets HTTP 5xx or 404, the worker answers with the matching
  cached entry (navigation may fall back to the cached landing page on 5xx)
  instead of an error page; without a cached entry the network response (or
  the offline notice) passes through unchanged. Successful 200 responses still
  update the cache.
- **Code assets:** the HTML loads the CSS/JS/manifest files with a version
  query (`?v=2026-12-19.1`). JS/CSS/manifest requests are network-first with the
  cache only as an offline/5xx fallback (4xx passes through; the cache key
  drops the query, so the precached shell still matches offline or a proxy/
  server error). Bump the query, `CACHE_VERSION` (`2026-12-19.1` now) and the
  Dockerfile `APP_VERSION` when runtime files change.
- **Icons and other static assets:** stale-while-revalidate. The cached file
  is returned immediately and refreshed in the background, so a deployment is
  picked up on the next reload without blocking the page.
- **Cache-write guards:** only a complete same-origin, non-redirected
  `basic`/`default` response with status **200** (not 206), the expected path
  and a matching Content-Type for the asset kind (HTML for navigation, JS/JSON
  for data, JS/CSS/manifest for code, image/font for static assets) is stored.
  Opaque/error/CORS responses, redirected responses, partial 206 bodies and
  wrong-type error pages never enter the shell or data cache. `clone()` and
  `cache.put()` failures (quota/security) are isolated, so a successful
  network response is still returned even when the cache could not be updated.
- **Versioned cache:** `wt-pwa-<version>`; activation deletes older planner
  caches. `skipWaiting()`/`clients.claim()` are used without a forced page
  reload, so there is no reload loop.
- **Headers:** `sw.js` and `manifest.webmanifest` are served `no-cache`; icons
  use a 30-day cache. The CSP allows `worker-src 'self'` and
  `manifest-src 'self'` and uses `style-src 'self'` (no inline styles or
  `style=` attributes; dynamic sizing uses CSSOM property assignments only).

Service workers require a secure context: HTTPS or `localhost`/`127.0.0.1`.
`file://` keeps working exactly as before — `pwa.js` never activates the
manifest link and never registers a worker, so the browser starts no manifest
or service-worker request and logs no errors; PWA features are simply inactive
there. A browser without service worker support still runs the planner
normally.

## Interface (plain CSS)

The interface is plain HTML and CSS. There is **no CSS framework, no build
step and no Node/pnpm dependency**: a fresh clone and `file://` use the same
two stylesheets as the container.

- `style.css` owns the dark palette in `:root` (`--bg: #1d232a`, one blue
  accent `--accent: #7aa7ff`, green for owned/done, amber for target/gate, red
  for errors), the typography scale, the shared layout width and the shared
  components: buttons, text/select/check inputs, panels, tags, notices,
  dialogs, the toast, profile rows and the landing page.
- `tree.css` owns the research-tree interface: the compact tree-switcher
  topbar (`#treeNation`/`#treeType`, Plan settings), the three-number summary
  strip with inline objective toggle, the slim local-search filter bar above
  the full-width board, quiet cards, the default-collapsed **Extras (N)**
  column, the tabbed Plan & details card (desktop) / bottom sheet (mobile:
  Plan · Rank gates · Spending · Extras · Match estimate), the Plan settings
  drawer, the help dialog and the global search dialog.
- Markup and generated markup use semantic classes (`button`, `panel`, `tag`,
  `notice`, `tree-topbar`, `summary-strip`, `tree-board`, `plan-details`,
  `plan-tab`, `gate`, `plan-line`, …), not utility soup.
- There are no external assets or fonts; icons are inline SVG and the CSS uses
  local files and `data:` URIs only.

The Dockerfile copies `style.css` and `tree.css` straight into the nginx
runtime; there is no Node builder stage and no `node_modules`/package files in
the image.

## Language

The planner is **English only**. There is no second language and no way to
switch:

- **No language switch.** The header has no `DE | EN` control, there is no
  `?lang=`/`#lang=` parameter, no stored preference (`wt-lang-v1`) and
  `navigator.language` never changes the text.
- **Static text is plain English HTML.** `index.html`, `tree.html` and
  `grind.html` contain the final English text, titles, meta description,
  `aria-label`, `title` and `placeholder` values directly; there are no
  `data-i18n*` annotations and no `boot-i18n.js` any more. Every page declares
  `<html lang="en">`, and `<title>`/`meta description` are English for
  no-script/SEO readers. `tree.html` starts with a neutral title, meta
  description and subtitle (no single nation, no hard-coded `44`, no
  `Ground (Army)`); `tree.js` sets the active tree's title/subtitle at boot.
- **Dynamic text** (plan, summaries, gates, badges, modals, toasts, the
  activity log, profile messages) goes through `i18n.js` (`window.WT_I18N`),
  which holds the single English dictionary. Log/toast entries store keys +
  parameters and resolve them through `t()`.
- **Share links and profiles stay language-neutral:** a link contains only
  IDs, status and targets, an export only canonical IDs — no text, no
  language.
- **Numbers and timestamps** use `en-US`: `3,641,000`, `9,270 GE`,
  `12/09/2026, 03:49 PM`. The **data date** is different by design: it is the
  ISO date of the datamine stand (`2026-12-09` in the repository pin,
  `2026-12-11` in the current live container) and is shown as-is in the badge
  and footer. `dateTime()` is used for status timestamps such as the
  stale-data tooltip, not for the data date.
- **Proper names stay:** vehicle and nation names come from the data and are
  not translated (`JAS39E`, `B17B`, `AKT`, `ATTACK`); line labels are
  uniformly `Line N`. Every UI string is English.

### Implementation

- `i18n.js` is the central module (`window.WT_I18N`): the English `DICT`
  (474 keys), `t(key, params)` with `{placeholders}`, `n()` for numbers,
  `roman()` for ranks, `formatPrice()`, `dateTime()`, `timeOnly()`,
  `kindLabel()` and the diagnostics `missingKeys()`/`resetMissing()`. There is
  no `getLang`, `setLang`, `onChange` or `browserLang`. Plural phrases are
  functions (`1 target path`/`2 target paths`); `timeOnly(value)` parses Date,
  ISO/string timestamps and numeric timestamps, returns `–` for empty values
  and passes invalid input through unchanged instead of returning the current
  time.
- Page scripts (`tree.js`, `index.js`, `pwa.js`, `tree-core.js`) render every
  dynamic text through `t()`/`n()`; nothing re-renders for a language because
  nothing changes.
- **Fallback rule:** a missing key makes `t()` return the key and records it in
  `WT_I18N.missingKeys()`. The browser proof fails when anything is listed
  there.
- **The keys are tested:** `node tools/test-tree.js` runs 88 English-only i18n
  checks: the 474-key dictionary has no German values, its static HTML mirror
  copy matches the normalized page text and markup, no page carries
  `data-i18n*` attributes or a language switch, `boot-i18n.js` is gone, every
  `t()`/`callMessage()` key exists and none is orphaned (including dynamic/error
  keys and `tree-core.js`), the storage-failure badge and `<noscript>` text are
  covered, and the formatting (numbers, GE prices, plural target paths, `timeOnly`,
  timestamps) is en-US. All pages declare `<html lang="en">` with an English
  `<title>`/`description`.

Changing text: edit the English text in the HTML, or the key in `i18n.js`, or
call `t("…")` in a script, then run `node tools/test-tree.js`.

## Research trees

`tree.html` shows all **44 researchable trees**: 10 nations × Aviation,
Ground (Army) and Helicopters, plus Bluewater and Coastal for USA, Germany,
USSR, Great Britain, Japan, Italy and France. Every tree has ranks as rows and
lines as columns; the number of lines, ranks and gates comes from the data.
Every tree labels its lines uniformly `Line N`; the payload carries no line
names. Only the active tree is rendered; a core is created for the active tree
and for trees that actually contain stored status ids (grouped via an id→tree
map), not for all 44 trees. Unknown trees stay data-only until they are
selected. Every nation and type is treated the same way: no nation is singled
out in the UI, the titles or the documentation; the Sweden Aviation figures in
this README and in the tests are only a regression pin for the solver.

Every tree shows its **premium, event and squadron vehicles** (see
[Premium, event, squadron](#premium-event-squadron)) **inside the tree
panel**: the research grid ends in one **Premium · Event · Squadron** column
with a sticky header (kind dots and the full title; the `shown/total` counter
lives in the header tooltip/accessible name so the narrow column never clips
the title) and one cell per rank row. The rank label, the researchable cells
of all lines and that rank's premium cards therefore share one grid row; the
rows stay aligned without a second panel or a height sync. A vertical divider
separates the premium column; cards stay neutral with name, rank/BR, cost and
subtle state (pins work as before; kind and price stay in the cost/accessible
name, no always-on kind/opt/reserve tag clutter). Ranks without extras keep an
empty cell (with the gate hint) so the rank order stays complete; extras
without a rank in the datamine get one **No rank** row below the tiers and count
for no gate. An extra whose rank lies above the highest researchable rank would
get its own rank row (from the union of researchable and extra ranks) and never
changes the solver's `maxRank`, gates or spent RP/SL totals; the UI/core still
handle such synthetic payloads, while the builder validator rejects newly built
extras above `maxRank` (see
[Validation before publishing](#data-datamine-names-brs-and-ranks)). The
**Extras (N)** toggle in the board head starts collapsed by default (calm
board), opens the whole premium column (header + cells) and gives the
researchable columns the width back; its number is the tree total and stays
unchanged when a filter hides the cards. The secondary extras table lives in
the Extras tab of the Plan & details card. On narrow screens (< 820 px) the
grid is one column: rank label, researchable cells with their `Line N` label,
then that rank's premium cell. The researchable chains, gates and costs are
untouched by the layout.

**Layout:** the header is one slim row (brand, profile, data/storage status,
global search, Home); at <= 520 px it is compact (smaller padding, a 6.75rem
profile select and `#updateBadge` hidden — the data date stays in the footer).
There is no tall control sidebar any more. A compact top bar holds the tree
switcher selects (`#treeNation`/`#treeType`), the **Plan settings** button and
(on mobile) the fixed bottom **Plan / Settings** dock. The overview panel above
the board keeps the target chips/Add target/Undo row and one compact summary
strip with three headline numbers (RP left, SL left, Vehicles) plus the inline
**Min. RP / Min. SL** objective toggle; GE appears only when targets/extras
involve it. The detailed Owned/Targets/Rank gates breakdown sits in the Plan
tab. The local tree search is a slim filter bar directly above the grid with
the visible, live `#searchCount`/no-match status. The board head has the title,
`Extras (N)` toggle and a `?` help button; legend, card controls and the
activity disclosure live in the help dialog. The **Plan settings** drawer
(native dialog; right-side drawer on desktop, bottom sheet on mobile) contains
optimisation, start rank, quick starts, crew training, the kind filter,
**Copy link** and **Reset** with focus management, Escape/cancel close and
focus return. Below the board the **Plan & details** card is one tabbed panel
(`Plan · Rank gates · Spending · Extras · Match estimate`) with ARIA
tablist/tab/tabpanel wiring, roving tabindex, ArrowLeft/Right/Home/End and lazy
extras-table building; on mobile it becomes a native bottom-sheet dialog opened
by the dock's **Plan** button and **Settings** opens the settings bottom sheet.
The local-storage hint is in the footer notes.

At <= 820 px the header stays compact, the topbar becomes two full-width
selects, the summary strip hides long notes and stacks the objective row, the
filter bar stays slim above the grid, and the rank header becomes full-width
with stacked cells (researchable then premium per rank) so no horizontal page
or tree scroll is needed; the desktop line heads/corner and premium header are
hidden. The extras table stays inside a 390 px viewport when opened in the
Extras tab of the Plan sheet (the table scrolls in its wrapper; the profile
dialog stays 390 px wide). Measured on the 2026-12-09 pin at 1440x1000 the
first tree card starts at about **389 px** (smoke ceiling <= 420 px); at
390x844 the compact header is **83 px** (smoke ceiling <= 96 px) and the first
card starts at **438 px** (smoke ceiling <= 520 px), with the summary strip and
targets above it and the Plan/Settings dock at the bottom. Pin/chip-remove
buttons are 24 px (`1.5rem`) with visible keyboard focus on the file button
(`.file-btn:focus-within`). `tree.html` starts with a focusable skip link
(`Skip to tree` → `#boardTitle`) as the first DOM child. Without the sidebar
the five-line USA Aviation tree fits at 1440x1000, 1424x832, 1366x768 and
1280x800 with the premium column open or collapsed (226 px line columns at
1440, 224 px at 1424, 214 px at 1366; grid `width: 100%` with a 760 px lower
bound and a 58 px rank column + `minmax(160px, 1fr)` lines +
`clamp(200px, 15vw, 220px)` extras), with no page or tree horizontal scroll.
Every card in one rank row shares the height of the tallest card content in that
row (researchable cells and the premium cell together), so the row stays compact
without ragged card bottoms; long names clamp to two lines and keep the full
name in their tooltip/accessible name. The tree container (`.tree-scroll`)
grows to the full height of the `.tree-grid` instead of trapping the tree in a
capped inner scroll window (`max-height: none`, `overflow-x: auto`,
`overflow-y: visible`, no vertical internal overflow; `scrollHeight ==
clientHeight`). On the five-line USA Aviation tree collapsed at 1440x1000 and
1366x768 the box is **4451 px** high (4449 px grid content + 2 px borders;
previous capped window 776 px / 544 px) and **8946 px** with Extras open
(8944 px grid content; the earlier capped window showed only a few cards at a
time). All rank rows and cards render in the page flow, the sticky line/rank
heads simply sit at the top without an inner scroll, the page scrolls
naturally, and the Plan & details card sits below the full-height board without
overlap and is reached by page scroll. `.tree-grid` sets `overflow-anchor: none`
(not globally) because clicking or keyboard-toggling a card re-renders the
whole grid and restores focus: without it Chromium's scroll anchoring shifts
the page scroll by hundreds of pixels during the DOM replacement, pushing the
card out of view. At <= 820 px `.tree-scroll` keeps `max-height: none`; the
stacked USA tree is about 12.4k px high at 390x844.

- **Nation/type:** the top bar has a nation select and a type select
  (Aviation, Ground (Army), Helicopters, Bluewater, Coastal); both keep focus
  across switches. China, Sweden and Israel have no naval block, so their
  Bluewater/Coastal options are disabled with an explanatory title (`<type> is
  not available for <nation>.`) and switching to such a nation falls back to
  Aviation. Helicopter trees start at rank V and show only the ranks that exist
  (V–VII).
- **Local search:** the slim filter-bar search input directly above the grid
  dims non-matching cards of the active tree with the same field syntax as the
  global search (`rank N`/`rank VII`, `BR 4.7`, `line N`, nation/type/kind
  words and free terms; diacritics are normalized). `#searchCount` is visible
  in a `.tree-search-status` block beside/below the input above the grid
  (`role="status"`/`aria-live="polite"`): it
  shows the active tree's researchable/extras count while empty,
  `hits/total matches` while filtering and a warning-coloured no-match message
  (`No vehicles match "…" (N cards in this tree). Clear the search to show all
  cards.`) when nothing matches. Non-matching cards dim to opacity 0.4 and
  focused dimmed cards stay readable (`.node-wrap.dim:focus-within { opacity:
  1 }`). Loading another payload/profile/share link resets the search and kind
  filter state.
- **Global search:** **Search all trees** in the header (or `Ctrl`/`Cmd`+`K`,
  or `/` outside a text field) opens one search across all **44 trees** and
  all 3,384 vehicles, researchable and premium/event/squadron. The flat index
  is built lazily on the first open (button, shortcut or `/`) instead of at
  boot; the scope counter in the dialog comes from the loaded data, not the
  index. Input is debounced by 100 ms, the timer is cancelled on close/Escape
  or reopen and flushed before Arrow keys/Enter so a quick first keystroke is
  not lost. The fields are
  name, nation, type, rank, BR and line number; `rank 7`/`rank VII`, `BR 4.7` and
  `line 4` are filters, and nation/type/kind words such as `USA`, `Bluewater`
  or `premium` are filters too. The result row shows name, nation · type,
  rank, BR and kind, so equal names such as
  `F-16A` are distinguishable by nation and type.
- **Global search ranking:** exact name, name prefix, name word prefix, name
  substring, then nation/type/kind. Extras get no penalty. The list is
  capped at **24** results; the status line says `24 of 137 matches` and asks
  to refine when more exist. A plain word does not search internal ids; an id
  with an underscore (`saab_jas39e`) does.
- **Global search navigation:** `ArrowUp`/`ArrowDown`, `Enter` and `Escape`
  work in the list (the result options add no tab stops; the input is the one
  combobox). Enter switches to the result's tree, clears a local search or kind
  filter that would hide the card, scrolls to it, focuses it and shows a short
  highlight. This reveal is **view-only**: it does not create the tree's
  default target, mutate/save targets or status, or rewrite the share hash (a
  normal tree-switch/navigation keeps the per-tree default-target
  behaviour). If the revealed card is not a target (including a gate-only
  vehicle), an info toast says it was only shown and how to add it with P or
  the pin: “Showing <name> in <nation> · <type> – not set as target. Press P
  or pin it to add it.” Escape closes the dialog and returns focus to the
  opener. On 390 px the dialog is full width with a scrollable list and no
  horizontal overflow.
- **Click** on a card: open → researched → purchased → open. The same holds
  for premium/event/squadron cards in the right column; there only the
  ownership status changes. Right-click or the pin adds/removes a target
  (several per tree); the card has a remove button.
- **Target list per tree:** every nation/type combination remembers its own
  list of targets and its optimisation. Switching loses no targets. A fresh
  tree starts with its `targetDefault`; **Reset** empties the target list of
  the active tree completely. With no target the RP/SL/vehicle summary strip
  shows the payload's `fullTree` totals with the note “Full tree, list prices,
  no crew”; the plan and gate summary stay empty.
- **State is global:** ownership/research are shared across all trees; the
  prerequisite normalisation runs per tree. Researched/purchased marks all
  prerequisites automatically (toast + activity log). Undoing removes the
  node and all transitively dependent nodes so the state stays
  prefix-closed; prerequisites stay.
- **Undo:** every progress/target/preset mutation pushes a snapshot
  (`status`, per-tree targets incl. objective and start rank, crew; max 20
  entries). The **Undo** button in the overview head or `Ctrl`/`Cmd`+`Z`
  restores it; the shortcut is ignored while typing in an input, and the stack
  is cleared on profile/share loads.
- **Reserves:** rank-I reserves are free and marked **Reserve**.
- **Folders:** folder groups appear as optional children. The folder RP
  discounts in `wpcost.blkx` are already part of the node costs; no extra
  discount is applied.
- **Costs:** purchased = 0 RP / 0 SL and counts for rank gates. Researched =
  0 RP, the purchase SL stay open and count for gates only after the
  purchase. Open = RP + SL. A purchase requires all prerequisite purchases;
  the SL sum therefore contains all ancestors. Premium/event/squadron have
  **no RP costs and no prerequisite**; their price (when the datamine has one)
  is shown as GE on the card, otherwise as “Price unknown”. **Rank gate:**
  every owned extra counts as **exactly one vehicle of its own rank**. For
  rank R: `(purchased researchable vehicles of R) + (owned extras of R) >=
  needBuy(R)`. There is no weighting by kind or price, no bonus and no double
  count; extras beyond the requirement are capped at the gate (the
  requirement is the upper limit), and extras from ranks without a gate or
  without a rank count for nothing. Example: a premium in rank IV counts as
  1 vehicle of rank IV — with `needBuy = 6`, 5 are still missing. Gate tile,
  plan, remaining RP/SL and the off-plan marker (“counts for rank gate”) all
  use the same rule.
- **Optimiser:** remaining plan for all targets of the active tree including
  the dynamic rank gates, switchable to minimum RP or minimum SL. The gate
  numbers come from `needBuyToOpenNextInEraAircraft1..N`,
  `needBuyToOpenNextInEraTank1..N`, `needBuyToOpenNextInEraShip1..N` and
  `needBuyToOpenNextInEraBoat1..N`. The gate list is trimmed from the trailing
  end to `maxRank - 1`: the ship block carries seven gates although the highest
  ship is rank VII, so only the first six are valid; leading gate indices never
  shift. The solver uses a **sparse layered DP** that stores only reachable
  rank-count states (the former dense version reserved 2,074,464 states and
  about 126 MiB for USA Aviation); the largest tree (USA Aviation, 134
  researchable nodes) stays fast and exact. `stats().researchable` counts
  RP-tree nodes only, not extras (USA 134, Sweden 56, total 2,328). With
  several targets, one optimal single
  plan is solved per target and the plans are merged into the **union**: every
  vehicle node counts once, gates are met once, the combined plan is valid
  and prefix-closed. This union is not necessarily the global optimum of a
  multi-target solver; the single plans and the combined costs are still
  exact.
- **Start rank:** the **Start** choice (“From rank I (full tree)” up to the
  tree's highest rank) sets, per tree, the rank from which the remaining plan
  applies:
  the gates below count as done (see
  [Start rank in the solver](#start-rank-in-the-solver)). “From rank I” is
  the classic plan from the empty tree. The select only lists ranks that
  contain researchable vehicles, so the Israeli trees (rank IV–IX) offer IV–IX
  and the helicopter trees (rank V–VII) offer V–VII, not a meaningless
  rank I–III. Only ranks below the highest open researchable target (plus the
  tree's first rank) are offered; an imported/stored start rank at or above
  the target is reset to the first rank, and `#startRankNote` explains the
  limit (“Only ranks below the highest open target (rank IX) are selectable.”)
  or that the start rank is ignored when no researchable target is open.
- **Quick start:** the buttons **From rank I**, **From rank II**, **Min. SL**
  and **Default** act on the active tree (no tree switch): the first two
  buttons use the tree's first and second existing rank (helicopters:
  “From rank V” / “From rank VI”), set the tree's own default target and
  optimisation, Min. SL sets the default target with minimum SL, Default
  restores the tree's default target, min. RP and its first rank.
- **Plan in the tree:** cards stay quiet by default: name, rank/BR, base
  cost and a subtle state line; only **target**, **target path** and
  **rank-gate** cards carry badges/accent borders, plus the green owned-gate
  check where meaningful. Path cards keep the royal/indigo info tone, info
  surface and filled **PATH** pill (researched/purchased path cards keep their
  green status wash; the info border and pill stay). Remaining RP/SL, plan
  totals, per-line sums and off-plan notes live in the **Plan** tab of the
  Plan & details card (the plan list names owned/researched cards outside the
  remaining plan); there is no per-card remaining/total line anymore. Owned
  gate cards still show **Gate ✓**; other off-plan cards stay visually quiet
  (class/aria-label still mark them off-plan, so a correct no-op stays
  distinguishable from a stale plan). The help dialog names
  open/researched/purchased, target and **Target path**. The order follows the
  plan list only, and everything updates live on the click cycle, target
  toggle, target change, min. RP/min. SL, start rank, quick start, crew toggle,
  nation/type switch, reset and reload. If all targets are purchased the
  remaining costs are 0; if only some are purchased the plan contains only the
  remaining targets.
- **Controls:** the nation/type selects and objective/kind-filter
  `aria-pressed` groups keep keyboard focus across rebuilds; the Plan settings
  drawer is a native modal dialog with focus return, and the five Plan tabs
  form an ARIA tablist with roving tabindex and ArrowLeft/Right/Home/End
  navigation. Tree cards keep their own roving tabindex.
- **Direct target:** premium/event/squadron can be set as a **direct target**
  with pin/right-click/selector. The plan then contains only the purchase (no
  RP, no path, no gate); with mixed targets the extra appears as its own
  “direct purchase” section and the RP/SL sum stays that of the researchable
  plan. If the extra is owned it is “target already owned”. A pending direct
  extra target counts as one vehicle in the summary/plan info; an already
  owned target shows 0.
- **Match estimate:** the **Match estimate** tab of the Plan & details card
  lets you enter **average RP** and **average SL per match**. The planner
  divides the currently shown remaining costs (including the chosen
  optimisation and crew training) by the averages, rounds up and takes the
  maximum, because both resources are earned at the same time per match. Both
  values and the limiting resource are shown; empty, 0 or negative inputs are
  ignored. The values survive a reload and `file://` in `localStorage`
  (`wt-tree-estimate-v1`), are not part of the profile payload or the share
  link, and are not cleared by reset.
- **Spending:** the **Spending** tab shows the active tree's “Spent: X RP /
  Y SL” line compactly (computed for the active tree only) and its **Open
  spending table** button opens an overview of all 44 trees with nation, type,
  owned, researched, **extras (GE)** and spent RP and SL, a total row and the
  highlighted active tree. Nations without a naval tree have no naval row (no
  empty rows). The table scrolls on narrow screens. Formula: **RP = researched
  + purchased; SL = purchased**; crew, modules and partial research do not
  count, list prices apply. The values are computed from the current states
  every time the dialog opens (`WTTreeCore.computeSpent`), never stored.
- **Reset:** empties only the active tree (status, **target list**,
  optimisation, start rank, crew, search), not the other nations.
- **Share link:** the hash contains the active tree, all target lists (IDs,
  optimisation, start rank) and the global status. New links use compact wire
  format `4.` (`#s=4.…`, base64url of a binary payload against the loaded tree
  structure): researchable status is stored as the prefix-closed line counts
  (bought/researched), optional nodes and extras as 2-bit levels, tree keys
  by dataset index and target IDs stay complete canonical strings. 400 status
  IDs shrink from 9,140 to 341 characters, all 3,384 statuses plus 44 default
  targets take 3,252 characters, and 128 targets plus the full status stay at
  4,653 characters — all below 8 KiB. Old v1/v2/v3 links (base64url JSON) are
  still decoded (`decodeShare` accepts both; `{ trees }` is only needed for
  `4.` links) and are capped at **256 KiB** before base64 decoding/JSON.parse
  (the worst historical payload is ~92 KiB and still decodes; oversized legacy
  hashes are rejected immediately; compact `4.` links have their own bounded
  decoder and are unaffected); the compact encoder validates its varint/string
  limits (max `0x3fffffff` and 4096 UTF-8 bytes) and a payload that cannot use
  the compact form falls back to the old JSON codec, so it never emits a
  self-rejecting `4.` link. New links store `trees[key].ids`; old v1/v2 links with a
  `t`/`targetId` are still read and taken over as a single target. Loading
  enforces the 128-target global budget (active tree first, 16 per tree) and
  rejects null/non-object/empty unusable hashes so the local profile loads
  instead. Opening a link loads it into a separate
  **Shared link** scratch profile; the active local profile and its progress
  are **never overwritten** (a link without `s`, including old v1/v2 links,
  only shows the shared targets and leaves the local status alone), and the
  next ordinary visit returns to the local profile. The profile selector
  switches back at any time. Loading a payload, profile or hashchange resets
  the local search and kind filter (`resetLocalViewState`), so the new view is
  neither dimmed nor missing extras. **Browser Back** (hash removal) or an
  invalid hash while the scratch view is active returns to the stored active
  local profile, clears an invalid hash, loads that profile and resets view
  state so further edits survive a reload; switching profiles directly also
  resets local search/filter state. The scratch save uses the reserved
  `shared:link` id and a `scratch` flag, is excluded from the 50-profile limit
  and full backups, and never touches a user profile named “Shared link”.
  **Copy link** restores the base URL in the current tab after copying, so a
  reload stays on the local profile; a `hashchange` applies a new share link in
  place, resets local view state and ignores invalid hashes (or restores the
  local profile as above). Old `grind.html#s=…` bookmarks keep the hash
  through the redirect. Share links live in the URL fragment `#s=…`, which
  browsers never send to the server as request headers or request lines, so
  nginx keeps its default header buffers; legacy links are bounded client-side
  by the 256 KiB cap and compact links stay under 8 KiB.
- **Profiles:** the profile selector in the header and the **Profiles…**
  modal manage several saves. Creating, renaming, deleting and switching
  isolate ownership, research, target lists and optimisation. The active
  profile is stored in `localStorage`; switching reloads state, targets,
  summary, spending and plan and resets the local search/kind filter. Duplicate
  display names are disambiguated case-insensitively with a numeric suffix
  (` (2)`, ` (3)`, …) within the 64-character limit for create/rename; legacy
  duplicate names are also disambiguated on display without rewriting the
  store, and the selector/list no longer shows raw profile id slugs (the
  default row says only `cannot be deleted`). A profile is only reported as
  created or renamed after the storage write succeeded. **default** always
  survives and cannot be deleted; its name is reserved for the default profile
  (other names are slugged with a `profile` fallback). Profile stores are plain
  objects, so prototype-chain keys (`__proto__`, `constructor`, `prototype`,
  inherited built-ins) are never accepted as profile ids: the store is
  normalized by dropping them, all lookups/reads/writes use own properties
  (`Object.hasOwn`), generated ids skip reserved keys, and crafted restore
  `preferredId`s with such names are renamed to safe ids instead of being
  restored under them.
- **Import/export:** the active profile can be exported as JSON (name,
  `owned`/`researched`, targets per tree, optimisation, optional
  `avgRp`/`avgSl`/`crew`) and imported from a file. Import validates all
  entries first, executes no code, caps files at 16 MiB, creates new profiles
  with a conflict suffix (`(Import)`, `(Import 2)`) and rolls a failed batch
  back. Imported id arrays are de-duplicated with a `Set` (linear time) and
  bounded by `min(10000, size of the loaded vehicle id universe)`, so a large
  duplicate-flood file inside the 16 MiB cap cannot trigger quadratic work;
  researched ids are filtered against owned ids with a `Set` too. A full backup of all profiles (`wt-tree-profiles`, per-profile `id`
  included) can be restored: after confirmation it replaces the whole profile
  store in one atomic write (preferred ids and `default` are kept, `default`
  is recreated if missing, and a storage failure leaves the old store
  untouched).

### Page end (deliberately short)

The pages end with a short, visitor-facing footer; the earlier technical
explanation blocks are gone from the interface. What stood there stays
documented here for operations and development:

- **`index.html`:** hero line (44 trees, progress stays in the browser, no
  login/no server), the tree card (dynamic vehicle count and “10 nations, 44
  researchable trees”), an “every tree” card with three neutral bullets, then
  only the disclaimer. Removed: the “data date & source”
  card (datamine link, “names/BR from the name cache, new vehicles with ID and
  BR —”, container refreshes `grind-data.js` every 24 h), the grind-calculator
  sentence, the README link and the server note. The datamine source now lives
  in the tree footer.
- **`tree.html`:** `section.tree-notes` has three lines: data date + source
  link (`Data: <ISO date> · 44 researchable trees · War Thunder Datamine`; the
  repository pin shows `2026-12-09`, the live stand `2026-12-11`), the export
  hint and the disclaimer. Removed: the `notes-grid` with “Status”,
  “Costs & gates”, “Persistence & sharing” and “Scope & validation” (click
  cycles, prerequisite normalisation, undo, extra ranking, localStorage keys,
  `file://`, test commands, 55-node snapshot) together with the dynamic
  inserts `#notesTests`, `#notesScope`, `#notesCostGates` and `#sourceDate`;
  the behaviour rules are in [Research trees](#research-trees) and
  [Progress in the browser](#progress-in-the-browser).
- **Local-storage hint and the `Saved locally` badge:** the hint moved from a
  banner above the tree into the footer notes; it stays one sentence
  (“Progress stays in this browser only; export it via Profiles… regularly”),
  with no menu paths or JSON details. Only the compact badge remains in the
  header.
- **Update badge (`#updateBadge`):** shows only the data date (`Data
  2026-12-09` for the repository pin, `Data 2026-12-11` live; the ISO date
  comes from `WT_META.dataDate`/`update-status.json` and is shown as-is), no
  commit, no interval and no error text. Its normal tooltip starts
  `Data date YYYY-MM-DD` and explains that vehicle names, ranks, battle
  ratings and costs reflect the game data of that date. With `status: error`
  the `Data …` text stays and the tooltip switches to `Showing data from
  <last successful timestamp>` (`tree.update.stale`, formatted with
  `I18N.dateTime()`); the old stand keeps being served. On <= 520 px the badge
  is hidden in the compact header (the data date stays in the footer). All
  updater details (done/first start/error, commit, `UPDATE_INTERVAL`,
  `lastAttempt`) stay in `/update-status.json` and in the container logs
  (`docker logs …`, see
  [Automatic data update](#automatic-data-update)).
- **First start and the loading notice:** the container image ships a complete
  baked `grind-data.js`/`site-summary.js` stand, so a failed first update keeps
  that stand online and the page renders it with its data-date badge and
  `starting`/error status instead of showing half a tree or raw IDs. The
  defensive `boot.loadingData*` notice (“Data is still loading”, reload every
  30 s) only appears when `window.WT_TREES`/`tree-core.js`/`i18n.js` itself is
  missing or failed to load; it names neither datamine nor update run.
- **Tests:** `node tools/test-tree.js` pins the footer (no `update.*`/
  `notes.*` technical keys, no technical words such as `localStorage`,
  `Datamine`, `Container`, `Commit`, 24 h, `file://`, test commands; the
  source line `notes.dataSource` is allowed because it only links) and
  `tools/browser_smoke.mjs` checks live height (~80 px), three paragraphs,
  data date, source, export hint and disclaimer.
- **No boot script:** the text is already in the HTML, so nothing applies
  translations before the first render; `tree.js` fills `#dataDate` during
  boot.

### Researchable vehicles per nation/type

| Nation | Aviation | Ground (Army) | Helicopters | Bluewater | Coastal |
| --- | ---: | ---: | ---: | ---: | ---: |
| USA | 134 | 95 | 12 | 42 | 24 |
| Germany | 131 | 118 | 9 | 34 | 29 |
| USSR | 126 | 117 | 12 | 29 | 32 |
| Great Britain | 114 | 101 | 7 | 42 | 28 |
| Japan | 107 | 72 | 6 | 36 | 25 |
| China | 71 | 76 | 10 | — | — |
| Italy | 89 | 86 | 7 | 28 | 20 |
| France | 85 | 83 | 9 | 29 | 20 |
| Sweden | 56 | 76 | 5 | — | — |
| Israel | 39 | 50 | 7 | — | — |

Repository/test pin: the local `data/datamine` stand of **2026-12-09**. 44
trees with 2,328 researchable nodes; premium, event and squadron vehicles
additionally appear as extras in the data (see below). The commit, commit
date and file hashes of that stand are recorded in
`data/datamine/state.json` (and in `/update-status.json` when the container
serves it); a commit hash is not documentation truth and is not repeated
here.

> **Live volume caveat:** the repository and the tests are pinned to
> `data/datamine` (2026-12-09: 44 trees / 2,328 researchable / 1,056 extras /
> 3,384 catalogue entries). A running container rebuilds from its volume and
> is currently on the **2026-12-11** stand: 44 trees / 2,330 researchable /
> 1,057 extras / 3,387 catalogue entries. The two extra researchable vehicles
> are outside the helicopter trees; all 10 helicopter trees, the AH-6M/AH-64E
> examples, Sweden Aviation and the 44 tree pins are unchanged. Do not
> re-pin the live drift; the counts and source commit are in
> `/update-status.json` and the volume's `state.json`.

### Premium, event, squadron

Next to `segments` (researchable) every tree has a list `extras` with `kind`
(`premium` | `event` | `squadron`), `priceType` (`ge` | `sl` | `unknown`) and
a `price` only when it is known. Extras have no `rp`, no prerequisite
(`parent`) and no `train`; they have **no gate of their own**, but they count
as one vehicle for the gate of their rank (rule below). `extraCounts` counts them
per tree. The generated payload no longer carries `rankSource`; the rank is
resolved from shop rank, then `wpcost`, then the catalogue. The researchable
invariants (2,328 nodes; Sweden Aviation 56 / 3,641,000 RP / 10,836,200 SL as a
regression pin) hold unchanged.

| Nation | Aviation (P/E/S) | Ground (P/E/S) | Helicopters (P/E/S) | Bluewater (P/E/S) | Coastal (P/E/S) |
| --- | --- | --- | --- | --- | --- |
| USA | 59 / 23 / 2 | 44 / 20 / 2 | 5 / 3 / 2 | 14 / 5 / 0 | 12 / 1 / 0 |
| Germany | 48 / 12 / 2 | 47 / 19 / 1 | 3 / 0 / 0 | 13 / 4 / 0 | 9 / 1 / 1 |
| USSR | 61 / 21 / 3 | 63 / 17 / 3 | 2 / 3 / 1 | 13 / 4 / 0 | 13 / 3 / 1 |
| Great Britain | 43 / 12 / 3 | 38 / 8 / 2 | 2 / 0 / 1 | 13 / 4 / 1 | 10 / 1 / 0 |
| Japan | 34 / 5 / 1 | 15 / 1 / 1 | 2 / 0 / 0 | 14 / 5 / 1 | 7 / 1 / 0 |
| China | 20 / 3 / 1 | 19 / 7 / 3 | 2 / 0 / 1 | — | — |
| Italy | 23 / 2 / 0 | 22 / 1 / 2 | 3 / 0 / 0 | 10 / 0 / 0 | 6 / 1 / 0 |
| France | 26 / 6 / 1 | 23 / 2 / 1 | 3 / 0 / 0 | 8 / 1 / 0 | 8 / 0 / 0 |
| Sweden | 18 / 1 / 2 | 18 / 4 / 2 | 1 / 0 / 0 | — | — |
| Israel | 8 / 3 / 1 | 6 / 0 / 1 | 1 / 0 / 0 | — | — |

Total: **809 premium, 204 event, 43 squadron** = 1,056 extras (P/E/S =
premium/event/squadron). All 809 premiums have a GE price from
`wpcost.blkx`; the 204 event/marketplace/gift vehicles and the 43 squadron
vehicles show “Price unknown”, because the datamine has no purchase price for
them (the SL value in `wpcost.blkx` is the repair/economy value, not a
purchase price).

**Classification (first rule wins):**

1. **Squadron** (`squadron`): shop `isClanVehicle` or
   `reqFeature == "ClanVehicles"`. Always `priceType` `unknown` (never GE).
2. **Event** (`event`): shop `event`, `gift`, `marketplaceItemdefId` or
   `showOnlyWhenBought`/`showOnlyWhenAvailableForPurchase` **without** a GE
   price.
3. **Premium** (`premium`): `costGold > 0` in `wpcost.blkx` (direct GE
   purchase, `priceType: "ge"`, `price = costGold`).
4. **Researchable**: everything else.

**Ownership:** an extra is either “open” or “owned” (click cycle open →
researched → purchased → open; every status > 0 counts as owned). It sets no
prerequisites and removes no dependent nodes.

**Rank gates with extras (exact rule):** an owned extra counts as **exactly
one vehicle** for the rank gate of its own rank row. For rank R:

```
gate(R) = (purchased researchable vehicles of R) + (owned extras of R)
gate met when gate(R) >= needBuy(R)
```

- An extra is exactly **1** vehicle: no weighting by premium/event/squadron,
  by price or type, no bonus.
- No vehicle counts twice; “owning the same extra twice” is impossible (the
  status is per ID) and counts once.
- More extras than `needBuy` are capped; the requirement is the upper limit.
- Extras in ranks without a gate (requirement 0) change nothing; extras
  **without a rank** (`rank: null`) count for no gate and stand in the “No
  rank” block.
- Example: a premium in rank IV (`extraGateByRank` IV = 1, with
  `needBuy = 6` the tile shows `1/6`); three rank-VII extras give `3/5` and
  the solver plans only two more gate purchases for rank VII.

The solver works with exactly this number (`stats().gateCountByRank` =
`bought` + `extraGateByRank`); plan, remaining RP/SL, gate tiles and reasons
use the same source. `core.stats().bought` stays the pure researchable count;
`extraGateByRank`/`ownedByRank` report the extra share separately. The
spending overview separates extras (count + known GE/SL, the latter under
`extras.sl`) from the researchable RP/SL values; extras have no researchable
RP/SL themselves but lower the researchable remaining plan
through the gate (fewer gate purchases).

**Rank source:** the rank comes from the datamine: first from the vehicle's
shop entry, else from `wpcost` (`rank`), else from the name cache. The
resolved value is emitted as `rank`; the former per-node `rankSource` field is
gone (since FORMAT 13). If the rank is missing everywhere, `rank: null` stays (the
vehicle is not dropped) and it appears separately under “No rank”. Validation
rejects a non-null extra rank above the tree's highest researchable rank
(`maxRank`); `rank: null` remains allowed. `rankPos` (from `rankPosXY`, else the
position in the shop line) only orders the cards inside a rank cell.

## Naval trees (Bluewater and Coastal)

The seven naval nations (USA, Germany, USSR, Great Britain, Japan, Italy,
France) each get two trees from the datamine blocks `ships` (Bluewater) and
`boats` (Coastal). China, Sweden and Israel have no such block, so they keep
only Aviation and Ground; their naval type buttons are disabled with the
explanatory title `<type> is not available for <nation>.` and switching to them
from a naval tree falls back to Aviation.

- **Data:** `shop.blkx` `ships`/`boats` ranges are the tree lines; the array
  position is the node order. `wpcost.blkx` supplies `reqExp` (RP), `value`
  (SL) and `trainCost` (crew) exactly as for Aviation/Army; a missing `reqExp`
  is free research (`0`). No `rankPosXY` is needed.
- **Gates:** `rank.blkx` carries `needBuyToOpenNextInEraShip1..7` and
  `needBuyToOpenNextInEraBoat1..4`. Ships top out at rank VII, so only the
  first six ship gates are valid; the builder trims **from the trailing end**
  to `maxRank - 1` (never the leading gates, never a hard-coded 6). Boats top
  out at rank V and use four gates.
- **BR:** the same RB formula as Aviation,
  `economicRankHistorical / 3 + 1` (Fletcher 4.7, Iowa 8.7, PT-6 1.0).
  `economicRankShipHistorical` is **not** the ship BR; it is a naval pool for
  the 44 naval aircraft and is not used for ships.
- **Names:** every naval ID has a `units.csv` `_shop` row (603 of 603 in the
  2026-12-09 stand), so no naval node keeps a raw ID.
- **Submarines:** the U-boat entries (`us_sub_cachalot`, `us_sub_porpoise`,
  `us_sub_tang`, `germ_sub_type_7`, `germ_sub_type_7b`,
  `germ_sub_type_7c_41`, `germ_sub_type_21`) are inside the `ships` range
  arrays, so they are game-tree nodes: four researchable (Cachalot, Porpoise,
  U27, U292) and three extras (Tang, Type XXI, U45). Nothing is filtered out.
- **Counts:** Ships = 7 trees / 240 researchable / 110 extras; Boats = 7 trees
  / 178 researchable / 75 extras. Together with the 20 Aviation/Ground trees
  and the 10 helicopter trees:
  **44 trees, 2,328 researchable, 1,056 extras, 3,384 catalogue entries**.
- **No cross-links:** the seven non-empty marine `reqAir` entries point to an
  earlier node of the same line, so the normal in-line prerequisite chain is
  correct. Marine trees add no cross-line links to the solver.

## Helicopter trees

All ten nations have a `helicopters` block in `shop.blkx`, so the planner adds
**10 helicopter trees**. They start at **rank V**: only ranks V–VII contain
researchable vehicles. The UI (board rows, integrated premium column, gate
tiles, start rank select and board meta `ranks V–VII`) is driven by the ranks
that actually exist, not by a hard-coded I–IX.

- **Data:** 84 researchable helicopters + 35 extras (24 premium, 6 event,
  5 squadron) = 119. Every one has a `units.csv` `_shop` row, an RB BR and a
  rank. The ten rank-V starters cost 0 RP (`reqExp` missing/0), but keep their
  SL purchase price.
- **Gates:** `rank.blkx` carries `needBuyToOpenNextInEraHelicopter1..6` =
  `[0, 0, 0, 0, 1, 1]` for every nation. The leading four zeros belong to the
  non-existent ranks I–IV and **must not be trimmed**: they align the gate
  indices. The builder trims only from the trailing end to `maxRank - 1`
  (max rank VII → six gates), exactly like the naval trees.
- **BR:** the same RB formula, `economicRankHistorical / 3 + 1`
  (AH-1G 7.7, UH-1B 9.0, AH-64E 13.3).
- **Cross-line prerequisites:** 12 researchable nodes carry a shop `reqAir`
  that points into another line (`ah_6m ← uh_1b`, `ah_64a ← ah_1f`,
  `h145m ← bo_105pah1_a1`, …). The builder emits these as a real `prereq`
  list on the node; `tree-core.create()` merges it with the positional chain.
  `normalizeStatus()` raises all prerequisites, and the solver plans the
  foreign line as a forced prefix and pays for it. Example: AH-6M is
  469,000 RP / 1,750,000 SL / 3 vehicles (includes UH-1B); AH-64E is
  1,809,000 RP / 5,300,000 SL / 7 vehicles (includes UH-1B, UH-1C and AH-1F),
  not the 1,190,000 RP / 3,430,000 SL a positional-only plan would show.
- **Full-tree pins (2026-12-09):**

| Tree | Researchable | RP | SL | Gates | Default target |
| --- | ---: | ---: | ---: | --- | --- |
| USA | 12 | 3,739,000 | 10,330,000 | 0/0/0/0/1/1 | AH-64E |
| Germany | 9 | 2,570,000 | 7,360,000 | 0/0/0/0/1/1 | H145M |
| USSR | 12 | 3,760,000 | 10,430,000 | 0/0/0/0/1/1 | Mi-28NM |
| Great Britain | 7 | 2,094,000 | 5,930,000 | 0/0/0/0/1/1 | AH-64E |
| Japan | 6 | 1,910,000 | 5,410,000 | 0/0/0/0/1/1 | AH-64E (Indonesia) |
| China | 10 | 3,250,000 | 8,960,000 | 0/0/0/0/1/1 | AH-64E |
| Italy | 7 | 2,130,000 | 5,980,000 | 0/0/0/0/1/1 | AW249 |
| France | 9 | 2,450,000 | 7,470,000 | 0/0/0/0/1/1 | AH-64E (Netherlands) |
| Sweden | 5 | 1,280,000 | 3,870,000 | 0/0/0/0/1/1 | AHS |
| Israel | 7 | 2,080,000 | 5,910,000 | 0/0/0/0/1/1 | AH-64D-I Saraph |

Together with the 20 Aviation/Ground trees and the 14 naval trees:
**44 trees, 2,328 researchable, 1,056 extras, 3,384 catalogue entries**.

## Calculator in the tree (former grind calculator)

All calculations live in the research tree (`tree.html`). The former
separate calculator for the Swedish air tree is removed; its abilities are
fully taken over:

| Former calculator | Today in the tree |
| --- | --- |
| Choose a target (default JAS39E) | Pin, right-click or “Add target”; up to 16 targets per tree (128 per profile), default is the tree's `targetDefault` |
| Optimisation minimum RP / minimum SL | **Min. RP / Min. SL** toggle in the summary strip or Plan settings drawer (stored per tree) |
| Start from rank I or rank II | **Start** choice (“From rank I (full tree)” up to the tree's highest rank) and the quick starts |
| Quick start for one tree | Quick starts **From rank I**, **From rank II**, **Min. SL**, **Default** act on the active tree (no tree switch) |
| Optional crew training | **Crew training** checkbox (SL sum incl. crew) |
| RP/SL/vehicles/gates summary | Three-number summary strip (**RP left**, **SL left**, **Vehicles**) above the tree; owned/targets/rank gates in the Plan tab |
| “By rank” table | rank and gate tiles (dynamic from `rank.blkx`), plan grouped by lines and rank |
| Research plan by lines | plan panel with target/path/gate markers directly in the tree |
| Whole tree vs target path vs plan | plan footer and remaining costs per card; without a target the tree shows the full tree costs |
| “Not included” note | short footer in `tree.html` (data date/source, privacy); detail rules in this README ([Research trees](#research-trees), [Page end](#page-end-deliberately-short)) |

**Start rank (solver):** `core.solveMany(status, targets, objective, {
startRank })` and `core.solve(status, target, objective, { startRank })`.
Ranks below the start rank count as done: **every** gate below it is dropped
(`req[0 … startRank − 2] = 0`), not only the gate directly below the chosen
rank; the gates above stay unchanged. A start rank on or above the highest
open target is ignored (otherwise an empty plan would result);
`result.startRank` names the value actually applied. The start rank is part
of the target list (`r`) and therefore stored per tree, in the share link
(language-neutral as `r`) and in the export (`startRank`); reload, share and
export/import round-trips keep it, and a payload with several trees
normalizes each rank against its own tree (Israel's IV–IX must not lift a USA
rank I). A higher start rank never raises the remaining RP, SL or vehicle
count (monotonicity check over all start ranks).

The gates count **purchased researchable** vehicles, not merely researched
ones. The SL sum therefore contains the purchase prices of the gate vehicles.
Premium, event and squadron vehicles are not part of the researchable plan
(they cost GE or squadron RP) and as targets they are pure direct purchases;
modifications are not included. Crew training can optionally be added.

Regression example (solver pin, not UI content): Sweden Aviation, JAS39E,
repository data stand 2026-12-09 (commit/hashes in
`data/datamine/state.json`), no ownership:

| Scenario | RP | SL | Vehicles | Gates |
| --- | ---: | ---: | ---: | ---: |
| from rank I (BR 1.0, incl. rank-I gate) | 3,641,000 | 10,836,200 | 39 | 8/8 |
| from rank II (rank I done) | 3,628,300 | 10,832,000 | 33 | 7/7 |
| from rank II, minimum SL | 3,637,300 | 10,803,000 | 33 | 7/7 |
| from rank III | 3,628,300 | 10,832,000 | 33 | 6/6 |
| from rank III, minimum SL | 3,637,300 | 10,803,000 | 33 | 6/6 |
| from rank IV–VI | 3,576,200 | 10,654,000 | 29 | 5/5 · 4/4 · 3/3 |
| from rank VII | 3,280,100 | 9,826,000 | 23 | 2/2 |
| from rank VII, minimum SL | 3,410,100 | 9,746,000 | 23 | 2/2 |
| from rank VIII | 2,248,100 | 6,598,000 | 14 | 1/1 |
| from rank IX (ignored, plan from rank I) | 3,641,000 | 10,836,200 | 39 | 8/8 |
| whole tree (56 researchable) | 6,142,000 | 18,507,700 | 56 | — |

Rank III equals rank II because the rank-II vehicles needed for the dropped
II→III gate are already on the JAS39E path; from rank IV the plan really
shrinks. Starting at or above the target's rank is deliberately ignored so
the classic non-empty plan stays.

The researchable **F-35A** (`f_35a_finland`) in rank IX: 410,000 RP / 1,100,000
SL, BR 15.0 (`economicRankHistorical` 42 from `wpcost.blkx`). Its name and BR
come from the datamine. Every tree labels its lines uniformly `Line N`; the
payload carries no line names. The JAS39E figures do not depend on names/BRs
because RP/SL and gates come only from `shop.blkx`, `wpcost.blkx` and
`rank.blkx`.

### Solver and rendering performance

The Phase-1 solver rewrite replaced the dense state buffers with a sparse
layered DP. On the largest tree (USA Aviation, 134 researchable nodes, target
F-15EX) the 2026-12-11 review measured:

| Metric | Before (dense) | After (sparse) |
| --- | ---: | ---: |
| Solver buffer, USA Aviation | 126.6 MB | ~0 MB |
| Process maxRSS | 149.7 MB | 30.8 MB |
| `renderAll`, three samples | 361.8 / 1,157 / 1,765.8 ms | 223 / 611 / 990 ms |
| Heap after render | 271.3 MB | 18.3 MB |

The **396-case result hash** pins the 44 trees × 9 deterministic cases (default
empty rp/sl, second target, multi-target, max start rank rp/sl, partial status,
partial status + owned extra, pending direct extra), reducing each solve to
canonical objective/start-rank/totals/gates/selected/plan/byRank/targetResults/
targetPath/chosen fields and asserting SHA-256
`fc342442eb1191ed9eac75d07007a5cd122c1adfc638bfce5ebf01d4a666ef16`; deliberate
data or solver changes must update this hash, while accidental tie-break/
plan-order/gate changes fail. The test suite keeps the memory/timing guarantees
with an isolated child process: the solver buffer for USA Aviation must stay
below 50 MiB (it reports `0.0 MiB`), plus 22 solver/core checks for exact
costs, determinism, `stats().researchable`, the 105-node deep
`normalizeStatus` worklist, cross-line closure and result-cache invalidation/
clone safety, and 18 DOM-free UI helper checks (plus 1 result-hash check).

The 2026-12-12 UI pass additionally removes boot-time waste: status
normalization creates cores only for trees that actually contain stored ids
(all 44 first-create 29.9 ms vs one active core 6.4 ms; warm 0.5–0.9 ms), and
the extras table is built only when the Extras tab is opened (Sweden 8 rows /
2 body children before -> 0/0; opening builds 8). In local headless Chromium,
three runs of USA Aviation after the switch: first-card boot median 491.3 ->
334.0 ms and a five-click render median 308.6 -> 281.4 ms with the table
closed in both runs.

The second 2026-12-15 pass speeds up the sparse DP itself: segment options
are ordered by descending option count, `optionClosed()` is skipped for
segments without cross-line prerequisites, the next-state lookup uses a dense
`Int32Array` with touched reset, option arrays are hoisted and non-cross
non-target segment options are cached within `solveMany()`.

The 2026-12-15 performance & share pass adds a per-tree result cache in
`tree-core.js` keyed by normalized status signature, target, objective and
start rank (results are cloned, 192 entries max). `solveMany()` normalizes the
status and computes its stats once for all targets; adding/removing targets
reuses the cached single-target solutions, and changing status/objective/start
rank selects fresh cache entries. The owned-extras baseline solve for the
summary's “RP saved” note only runs when an extra is owned and gate vehicles
are shown, is scheduled in a following `setTimeout(0)` task instead of the
critical render, cancels pending timers on state changes, keys its cache with
the full status (so changing extras invalidates the saved value) and patches
the summary note when it finishes. The compact spending line computes only the
active tree in the Spending tab (`computeSpent([activeData()], …)`); the modal still computes all
44 trees. Reproducible benchmark (`node tools/bench_perf.js`; the table numbers
are the historical medians from the earlier 3-run script, before values from
the start of this round). The current benchmark defaults to **5 interleaved
measured rounds + 1 warm-up round** per case, alternates case order, validates
every solve/search/spent result, prints runtime/CPU/data metadata and supports
`--json`, `--samples N` (1–100), `--baseline FILE` (compare medians to a saved
`--json` report), `--tolerance PERCENT` (default 100; with `--min-delta-ms MS`
floor default 5, a metric regresses only above both), `--help`; exit codes are
0 ok, 1 validation/baseline regression and 2 usage.

| Case | Before | After |
| --- | ---: | ---: |
| USA Aviation add 16 targets one by one | 9,113.0 ms | 439.3 ms |
| USSR Army add 16 targets one by one | 5,961.0 ms | 259.6 ms |
| USA Aviation 16 targets, repeated render | 818.44 ms | 0.31 ms |
| USSR Army 16 targets, repeated render | 637.54 ms | 0.17 ms |
| USA Aviation cold 1 / 4 / 8 / 16 targets | 286.0 / 336.2 / 334.7 / 927.1 ms | 252.4 / 116.1 / 130.8 / 135.3 ms |
| USSR Army cold 16 targets | 722.4 ms | 51.0 ms |
| Search index build (`buildSearchIndex`) | 25.3 ms | 20.1 ms |
| `computeSpent` all 44 trees / 1 tree | 1.24 ms / — | 1.67 ms / 0.095 ms |

Cold single-pass DP solves are now also much faster (same exact results; the
1 result-hash check asserts the pinned SHA-256 over the 44 trees × 9 cases /
396-case matrix described above). For owned extras the main
solve and the baseline solve remain two different status states on their first
calculation (USA Aviation 16 targets: main 144.3 ms + baseline 174.5 ms), but
the baseline no longer blocks the render; subsequent renders reuse the result
cache. Global search builds its index only on first open and debounces typing
by 100 ms (a “f” query measured 13.2 ms in the benchmark; the timer avoids one
search per keypress). Sharing is covered by the compact codec above;
`applyPayload` validation and target capping were checked in the browser
smoke.

Data source: War Thunder Datamine (`shop.blkx`, `wpcost.blkx`, `rank.blkx`,
`units.csv`). The data is updated with
`python3 tools/update_grind_data.py --apply --summary-output site-summary.js`.
The container does that automatically (see
[Docker / Podman](#docker--podman-container)).

## Progress in the browser

The public version is a pure static site. `tree.html` needs no server, no
login and no database. Ownership, research, target lists, optimisation, crew
setting and the active profile live in `localStorage`; the page behaves the
same over `file://` and over static hosting.

- **Storage locations:** profiles and their data live under
  `wt-tree-profiles-v1` (`{active, profiles: {id: {name, payload}}}`), the
  active profile additionally under `wt-tree-profile-v1`. An old single state
  (`wt-tree-v1`) is migrated to `default` on the first load. The match
  estimate uses `wt-tree-estimate-v1`.
- **Badge/hint:** the header starts with **Checking storage…**, then shows
  **Saved locally** only after a successful write, plus the data date (`Data
  2026-12-09` for the repository pin, `2026-12-11` live). A quota or
  security/private-mode failure switches the badge to a storage error and
  shows a toast saying the progress is **not saved**; a later successful write
  restores **Saved locally** and a recovery toast. The hint in the footer
  notes reminds you in one sentence to export regularly via **Profiles…**.
- **Profiles:** the selector in the header and the **Profiles…** modal create,
  rename, delete and switch profiles. Every profile isolates ownership,
  research, target lists and optimisation; switching also resets the local
  search/kind filter. `default` always survives and cannot be deleted. At most
  50 profiles, names 1–64 characters after trimming and without control
  characters (the dialog and the import use the same rule). The name `default`
  is reserved (`err.nameReserved`); a profile is only reported as created or
  renamed after the storage write succeeded. Duplicate display names get a
  case-insensitive numeric suffix (` (2)`, ` (3)`, …) within 64 characters for
  new/renamed profiles, legacy duplicates are disambiguated on display without
  rewriting the store, and the selector/list no longer shows raw profile id
  slugs (the default row says only `cannot be deleted`). Prototype-chain keys
  (`__proto__`, `constructor`, `prototype`, inherited built-ins) are rejected
  or removed from the profile store, all profile reads/lookups use own
  properties (`Object.hasOwn`), and restore `preferredId`s with unsafe names
  are renamed to safe ids. Shared-link views use
  a `shared:link` scratch profile that is excluded from the 50-profile count
  and full backups; Back/hash removal or an invalid hash restores the stored
  active local profile.
- **Import/export:** the active profile is exported as JSON (`format:
  "wt-tree-profile"`, `exportedAt`, `name`, `owned`, `researched`, `targets`,
  `objective`, optional `crew`, `avgRp`, `avgSl`). **Export all profiles**
  writes a full backup (`format: "wt-tree-profiles"`, per-profile `id` and
  `exportedAt`, with the active profile's average values). The import reads
  the file with `JSON.parse` (no `eval`), caps files at **16 MiB**, validates
  **all** items before creating any profile (a bad second item leaves nothing
  behind), and uses one atomic store write (a storage failure rolls the whole
  batch back). Additive imports suffix name conflicts (`(Import)`,
  `(Import 2)`) and keep the existing profiles; a full backup
  (`wt-tree-profiles`) replaces the whole profile list after `window.confirm`,
  keeps preferred ids/`default` (recreating an empty `default` if absent) and
  never touches profiles on a failed write. `default` is reserved as a profile
  name. Unknown vehicle IDs are ignored, imported id arrays are de-duplicated
  with a Set (linear time) and capped at `min(10000, loaded node id count)`,
  and target lists are cut to 16 per tree.
- **Backup:** regularly **Profiles… → Export active profile** or **Export all
  profiles** and keep the JSON file outside the browser. Clearing browser
  data, a private window, another browser or another device means an empty
  stand. An import on the target device restores it.
- **No server:** there are no `/api` calls, no server detection, no database
  and no progress file. The page works fully offline; only the optional data
  updater needs the network.
- **Limits:** `localStorage` is separate per browser and per origin. Under
  another domain or another port the stand is not present automatically. Very
  large profiles stay below the browser limit; the full backup is the safe way
  to move.

## Data: datamine, names, BRs and ranks

- **Trees/costs:** `shop.blkx`, `wpcost.blkx` and `rank.blkx` from
  [gszabi99/War-Thunder-Datamine](https://github.com/gszabi99/War-Thunder-Datamine).
  Premium, event, marketplace and squadron vehicles are recognised by the
  shop flags and the GE price (`costGold > 0` in `wpcost.blkx`) and written as
  `extras` with their classification (`kind`, `priceType`, `price`); only
  `researchable` vehicles form `segments` and gates.
- **Names:** `units.csv` (`lang.vromfs.bin_u/lang/units.csv`). The entry
  `<id>_shop` is the short name the game shows in the research tree; it is
  only cleaned of HTML entities and repeated whitespace. If a folder/group key
  has no `_shop` entry, the name of its first vehicle applies.
- **BR (RB):** `wpcost.blkx` (`char.vromfs.bin_u/config/wpcost.blkx`), one
  block per vehicle ID:

  ```
  BR_RB = economicRankHistorical / 3 + 1     (e.g. 9 -> 4.0, 39 -> 14.0)
  ```

  `economicRankArcade` is AB, `economicRankSimulation` is SB; the key
  `economicRank` **is not a mode BR**. Aircraft that also fly in tank battles
  have an additional `economicRankTankHistorical`; the air RB value is used,
  the tank value only as a fallback. The same Historical field is the RB BR of
  ground vehicles and ships (e.g. Tiger H1 14 -> 5.7, Iowa 23 -> 8.7,
  PT-6 0 -> 1.0); the plain `economicRank` is never used.
- **Rank:** `wpcost.blkx` `rank` (the shop rank tier is checked as well; both
  usually agree).
- **Name/BR/rank catalogue:** `tools/name_cache.py` builds the complete
  catalogue per datamine stand (`name_cache.json`, format 3) with `name`,
  `br`, `rank` and `source` for all 3,384 vehicles (2,328 researchable + 1,056
  extras). It is never patched incrementally: every new stand is built
  completely from the datamine, existing values from the volume catalogue are
  carried over.
- **Validation before publishing:** BR only as `^[0-9]{1,2}\.[0-9]$` and
  between 1.0 and 18.0, researchable rank only I–IX, names not empty, without
  control or private-use characters and at most 48 characters. Vehicle IDs
  must be non-empty, at most 128 characters, and free of ASCII control
  characters, whitespace, `/` and `\`. Node-count bounds protect the payload:
  at most 512 researchable nodes and 1024 extras per tree and 8192 nodes
  overall. The same name/ID validation applies to legacy name-cache loading.
  The gate list must have exactly `maxRank - 1` entries after trailing trim
  (truncated gates are rejected); globally duplicate vehicle IDs are rejected
  across all trees, including duplicates between extras and another tree's
  researchable vehicles. Extra ranks are bounded by their tree: `1..maxRank`
  (highest researchable rank) and I–IX, or `null`; a non-null rank above
  `maxRank` is rejected. A name equal to the raw vehicle ID is **accepted as
  the documented last-resort fallback** when `units.csv` has no row for the
  vehicle (three pinned cases); other unusable names are rejected and logged.
  Generated outputs are capped before writing: `grind-data.js` at 16 MiB,
  `site-summary.js` at 64 KiB and the catalogue at 8 MiB; console/status
  messages escape ASCII control characters so untrusted data cannot forge log
  lines. Implausible datamine values are rejected; the old stand stays online
  when the tree validation fails.
- **Carry-over rules:** the datamine stand is the truth (new names/BRs win),
  and the readable **volume catalogue is always the truth over an optional
  `--seed-cache`**: volume entries and their known fields win, while the seed
  only fills vehicles/fields the volume does not know and never discards volume
  entries. A first-seed/repair run loads readable volume entries even without a
  seed. A value the datamine does not give for a vehicle (e.g. a missing
  `economicRankHistorical`, or a vehicle temporarily not in the datamine) is
  carried over from the existing catalogue instead of becoming `—`. Vehicles
  that just disappeared from the trees stay in the catalogue (event vehicles
  come back).
- **No catalogue in the repository:** there is exactly one source for names,
  BRs and ranks — the datamine. `units.csv` supplies the display name (the
  `*_shop` row, the first vehicle for folder keys), `wpcost.blkx`
  `economicRankHistorical` the RB BR and `rank` the rank. A fresh container
  volume is therefore built from the download alone; there is no shipped
  seed. On a first start from the datamine alone, a vehicle without any
  `units.csv` row keeps the ID (currently 3 of 3,384: `f_16bm_indonesia`,
  `us_m551_football`, `ussr_m551_football`); a volume catalogue can supply a
  name that was known before.
- **No network on the first start:** the image already ships a complete baked
  `grind-data.js`/`site-summary.js` stand, so the site is immediately usable;
  the first download is needed to build the name/BR/rank catalogue for the
  volume. If that first download or build fails, the baked stand and summary
  stay online and the page renders that complete stand with its data-date
  badge and the updater's `starting`/error status instead of raw IDs or half a
  tree; `update-status.json` reports `starting` or the error. The defensive
  “Data is still loading”/30 s reload notice only appears when the data payload
  itself (`window.WT_TREES`/`tree-core.js`/`i18n.js`) is missing or failed to
  load.

### Generated payload and landing-page summary (FORMAT 14)

`grind-data.js` is generated in **FORMAT_VERSION 14**: one comment line plus
three assignments:

1. `window.WT_META` once: `formatVersion`, neutral `source`/`sourceLabel`,
   `sourceCommit`, `sourceHashes` for `shop.blkx`, `wpcost.blkx`, `rank.blkx`
   and `units.csv`, `dataDate`, and the derived counts `trees`, `nations`,
   `researchable`, `extras`.
2. `window.WT_TREES`: the 44 tree payloads only. Per-tree `source`,
   `sourceCommit` and `sourceHashes` are no longer repeated; `dataDate` stays
   on each tree for the footer and status reader. `rankSource` is removed;
   extras omit `sl` and, when the price is unknown, the `price` key (`0` is
   not repeated).
3. `window.WT_GRIND = window.WT_TREES.sweden.aviation`: compatibility alias
   only; no page reads it.

The updater also writes `site-summary.js` (253 bytes for the repository
stand; the size follows the commit id), a single
`window.WT_SUMMARY` object with `formatVersion`, `source`, `sourceCommit`,
`dataDate`, `trees`, `nations`, `researchable` and `extras`. `index.html`
loads only `i18n.js`, `site-summary.js`, `pwa.js` and `index.js`; it does not load
`grind-data.js` or `tree-core.js`. `tree.html` loads the full payload plus
`tree-core.js` and `tree.js`.

The compact format reduced `grind-data.js` from 495,010 to **383,772 bytes
(-22.47 %)**. The landing page's initial JavaScript is the raw sum of
`i18n.js` + `site-summary.js` + `pwa.js` + `index.js`: **39,512 bytes**; the
tree page loads the full payload (`i18n.js` + `grind-data.js` +
`tree-core.js` + `pwa.js` + `tree.js`) at **735,900 bytes**, so the landing
page ships 94.63 % less JavaScript.

## Updating the grind data

`tools/update_grind_data.py` fetches the latest stand from the datamine and
rebuilds `grind-data.js` for **all 44 researchable trees**. The tool uses only
the Python standard library (`urllib`, `json`, `hashlib`, `argparse`,
`tempfile`, `shutil`, `csv`).

```bash
# default: only check, never write
python3 tools/update_grind_data.py --check

# build, show the diff, replace nothing
python3 tools/update_grind_data.py --dry-run

# validate, back up, replace atomically (grind-data.js, summary and catalogue)
python3 tools/update_grind_data.py --apply

# first start on an empty volume (container): complete stand, summary and
# complete catalogue, names/BR/rank only from the datamine
python3 tools/update_grind_data.py --first-seed --apply

# write the small landing-page summary next to the data file
# (the container uses this; it is derived from WT_META)
python3 tools/update_grind_data.py --apply \
  --summary-output site-summary.js

# keep only the newest 10 backups (0 = all; the container uses 10)
python3 tools/update_grind_data.py --apply --backup-retention 10

# local files instead of GitHub (e.g. for tests/offline)
python3 tools/update_grind_data.py --source-dir /path/with/the/files --apply

# force a rebuild even when commit/hashes are unchanged
python3 tools/update_grind_data.py --apply --force

# point at the volume catalogue (container path); --seed-cache is optional and
# only meant for a manual recovery from a volume copy
python3 tools/update_grind_data.py --check \
  --name-cache /opt/warthunder/data/cache/name_cache.json

# print the recorded state as JSON (writes nothing)
python3 tools/update_grind_data.py --status
```

To inspect a stand, `python3 tools/build_name_cache.py --source-dir
data/datamine --output /tmp/name_cache.json [--check]` builds a catalogue
outside the publication path; it is not part of the repository.

`--first-seed` cannot be combined with `--check`, `--dry-run` or `--status`:
the CLI rejects that combination as a usage error (exit 2) and writes nothing.

### Source and flow

- A run first asks only for the head commit of the default branch (two API
  requests). If it is unchanged and the data, summary and catalogue bytes
  match, the run ends without downloading or writing anything.
- On a new commit the paths of `shop.blkx`, `wpcost.blkx`, `rank.blkx` and the
  optional localisation `units.csv` are determined via the GitHub API: when the
  recorded file list describes the same commit it is reused without any
  compare; otherwise `compare/<previousCommit>...<commit>` (one request, same
  filters as the tree API) is completed with unchanged files from the recorded
  previous state (a changed path is never reused), and only with a common
  ancestor or a truncated/incomplete compare does the tool fall back to a
  normal directory walk. GitHub caps compare responses at 300 files and may
  omit its `truncated` flag, so 300 listed files are treated as truncated and
  also fall back to the full tree walk. The files are downloaded via HTTPS from
  `raw.githubusercontent.com` **on the commit SHA**, not from the moving
  branch. HTTP(S) URLs are restricted to HTTPS on the fixed GitHub hosts
  `api.github.com`/`raw.githubusercontent.com`, with no userinfo and only the
  default port. Redirects are handled by an explicit bounded loop (at most 3
  hops) instead of implicit following: each `Location` is resolved and
  validated, only fixed-host HTTPS targets are accepted, `Authorization` is
  recalculated per hop (the optional `GITHUB_TOKEN` is sent only to HTTPS
  `api.github.com`, never to raw downloads or redirect targets), and every
  error/redirect body is closed. Transient 5xx/429 are retried twice with 2 s/
  4 s backoff; 404 is not retried. These retry/backoff/auth/redirect paths are
  covered by mocked transport tests without network.
- The recursive tree of this large repo is partly truncated (or answers with
  500 under load); the tool then walks the tree directory by directory (config
  directories first) and adds the known
  `lang.vromfs.bin_u/lang/units.csv` through the contents API. Paths with
  `..`, absolute paths or backslashes are rejected.
- Every file is checked against the Git blob SHA from the tree answer and a
  size limit (96 MiB per file). Nothing is executed: `shop.blkx`,
  `wpcost.blkx` and `rank.blkx` are only parsed as JSON, `units.csv` only read
  as CSV.
- Rank gates come dynamically from `needBuyToOpenNextInEraAircraft1..N` and
  `needBuyToOpenNextInEraTank1..N`; a gap in the series or a gate above the
  available researchable vehicles aborts. The validator requires the gate list
  length to be exactly `maxRank - 1` after the trailing trim and rejects
  ranks above IX as well as globally duplicate IDs across researchable nodes
  and extras.
- Premium, event, marketplace and squadron vehicles are recognised by the
  shop flags and the GE price (`costGold > 0`): they go **not** into
  `segments` and into no own rank gate but into `extras` (with `kind`,
  `priceType`, and `price` only when known). Pure premium lines have no
  researchable segment; their vehicles end up in `extras` too. Folder/group
  objects (also without `image`) are recognised: the first researchable child
  is the main node, further children become optional nodes with `parent`; a
  `slaveUnit` system (e.g. CLAWS/NASAMS) becomes an FCS main node plus an
  optional launcher. Metadata such as `rank` or `slaveUnit` never becomes a
  vehicle ID.
- Names come from the datamine localisation (`units.csv`, `*_shop`), RB BRs
  and ranks from `wpcost.blkx` (see
  [Data: datamine, names, BRs and ranks](#data-datamine-names-brs-and-ranks)).
  What is missing there is only completed from the existing catalogue; a
  vehicle without any source keeps the ID and BR `—` and raises a warning.
  Missing `wpcost` entries are taken as 0 and warned about too.
- `WT_META` is built after the trees; `summary_from_meta()` derives
  `site-summary.js` from it, so the landing-page counts and the data file can
  never disagree. The summary is written in the same publication as the data
  file and the catalogue.
- Before writing, the complete `window.WT_TREES` object is validated: 10
  nations × 2 types, no globally duplicate IDs (including extras and
  extra-vs-other-tree researchable collisions), every node with
  `id/name/rank/br/rp/sl/train` and researchable `rank` I–IX, valid `parent`
  indexes, consistent main chains, plausible gates with exact `maxRank - 1`
  length after trim, matching `fullTree` sums and a valid `targetDefault` per
  tree. For `extras`: valid `kind`/`priceType`/`price` (no `rp`, no `parent`,
  no GE for squadron), `extraCounts` = actual count and a non-null `rank`
  between 1 and the tree's highest researchable rank (`maxRank`) and <= IX
  (`rank: null` stays allowed). Every tree keeps a target that exists in it.
  The written file is parsed and validated once more afterwards.
- New ranks and lines are data-driven in `tree-core.js` and `tree.js`; the
  start rank (`startRank`) works with any rank count; every line is labelled
  uniformly `Line N`. An incompatible structure (e.g. missing `range`, missing
  gates, missing target, duplicates) aborts without replacing the old file.

### Cache, backup, rollback

- Cache: `data/datamine/` (gitignored) with the three datamine files, the
  optional `units.csv` and `state.json` (commit, commit date, paths, blob
  SHAs, SHA-256, sizes, format version, catalogue hash and commit, last written
  output). If the commit is unchanged and the data, summary and catalogue bytes
  match, `--apply` ends without download and without writing.
- Backup: before every real replacement one backup per file type is created
  in `data/backups/` (gitignored): `grind-data-<timestamp>.js`,
  `site-summary-<timestamp>.js` and `name-cache-<timestamp>.json`. For
  unchanged data neither backup nor output is written; `--force` forces both.
  `--backup-retention N` keeps the newest `N` backups **per type** (`0` =
  all); the container sets `10` (`UPDATE_BACKUP_RETENTION`).
- Writing: the data file, the summary and the catalogue are first written as
  temp files, `fsync`ed and parsed/validated again; only then are they
  replaced with `os.replace`. The publication order is the same for direct
  `--apply` and the container: **catalogue first, then the served
  `grind-data.js`, then `state.json`, then `site-summary.js`** (see
  [Automatic data update](#automatic-data-update)). `docker/update_sync.py
  sync` validates the complete staged publication before anything replaces a
  served file: the staged data through `grind_build.validate_trees_text`
  (including metadata/counts and semantic hash), the optional staged summary
  against that data, the catalogue (valid entries, matching commit, every
  staged vehicle present) and the staged state commit; symlinks and
  non-regular files are refused. Only then does it rewrite the staged state
  metadata to the exact staged bytes — `output.size`, `output.sha256`,
  `output.sourceCommit` and `output.semanticHash` are always refreshed from the
  validated stand, together with catalogue metadata and `summary.sha256/size`
  when a summary is given — so the state never describes stale content or a
  served file before it was renamed into place, and an invalid/tampered
  staged file is rejected with the staged state left untouched. `update_sync.py
  validate` checks a staged data file and optional summary without writing.
  A failure before the served-file rename
  leaves the old `grind-data.js` online; a later state or summary failure
  leaves a pending marker in the durable `/opt/warthunder/work` volume so the
  next run (or container recreation) repeats only the publication without
  rebuilding (a failed summary keeps the previous summary and does not roll
  back the data file). The “written / unchanged” lines are decided from the
  prepared-file flags before the replacement, not by re-reading the target
  after it was replaced.
- Publication decision (structured, not log text): with `--publish-status`
  the updater writes JSON containing `action` (`noop` = nothing written, `align` = rebuilt
  with identical data bytes but catalogue or summary written, `publish` =
  new/changed data staged/written, `failed` = publication error) and the
  `written.{data,catalogue,summary}` flags. `docker/update_once.sh` routes the
  three success cases only from that JSON: (A) `noop` → validate the staged
  summary against the served stand (`update_sync.py validate`) and publish only
  a matching summary repair, (B) `align` → validate/sync the staged publication
  (sync failure is a hard failure, never ignored), then align the served file if
  its bytes differ and publish a validated summary, (C) `publish` →
  validate/sync the full staged publication (data, summary, catalogue, state)
  and publish including state and summary. It runs in a private mode-700
  `mktemp -d` run directory, uses random temp file names in the webroot/volumes,
  passes quoted argv via `set --` (no shell word-splitting) and passes
  `TEST_ROOT`/`BASE_DIR` to Python as arguments/environment rather than
  interpolating them into Python source. Updater log lines remain for humans
  only. A failed run writes `status: error` to `update-status.json`, exits
  non-zero and keeps the previous files online; `docker/update_loop.sh` logs
  `WARN: update_once.sh returned non-zero` and continues without stopping the
  container.
- Rollback: copy a backup from `data/backups/` to `grind-data.js`, e.g.
  `cp data/backups/grind-data-20261209T114340528848Z.js grind-data.js`. Then
  run `--check`; an older commit is recognised as a change but not written
  automatically.
- `--check` and `--dry-run` write neither output nor backup nor cache.
  `--check` exits with code 1 when changes are pending, otherwise 0.
- Exit codes: `0` success/no change, `1` `--check` found changes, `2` usage
  error, `3` network/source/cache, `4` data/schema/validation, `5`
  backup/write.

### Network and limits

- HTTPS is mandatory on the fixed GitHub hosts `api.github.com` and
  `raw.githubusercontent.com` (no userinfo, no non-default port); redirects
  are followed only by an explicit manual loop of at most 3 hops whose
  `Location` is resolved and re-validated as a fixed-host HTTPS URL, with
  bodies closed on every hop and `Authorization` recalculated per request
  (the optional `GITHUB_TOKEN` only ever goes to HTTPS `api.github.com`).
  Timeout defaults to 30 s (`--timeout`). GitHub API rate limits are reported
  with the reset time. HTTP retry/backoff paths (429/503 retried twice with 2 s/
  4 s pauses, 404 not retried, exhausted retries after three attempts,
  redirect chains bounded to three hops, cross-host/scheme redirects rejected
  and closed, auth dropped on trusted cross-host redirects, unsafe URLs and
  control characters in tokens rejected) are exercised by mocked transport
  tests without network.
- `tools/fetch_datamine.py` uses the same hardened download policy: HTTPS
  only on the fixed `raw.githubusercontent.com` host, an explicit bounded
  redirect loop (max 3, each `Location` validated), response body closure,
  `Content-Length` and excess-byte checks while streaming, and a local
  `stat`/regular-file/size check before a bounded read (never loading an
  unexpectedly huge local file into memory).
- The tool updates **all 44 researchable trees** (10 nations ×
  Aviation/Army/Helicopters plus Bluewater/Coastal for the seven naval
  nations). The helicopter branches carry their cross-line `reqAir`
  prerequisites as a real `prereq` field.
- There are no wiki inputs any more. `data/units.json`,
  `data/ground_units.json`, `data/units.csv`, `units.js` and the scrapers are
  removed. Sources are only `shop.blkx`, `wpcost.blkx`, `rank.blkx` and
  `units.csv` from the datamine.
- Names/BRs/ranks are resolved automatically from the datamine; an image
  rebuild is not needed for that. New vehicles appear immediately with name,
  RB BR and rank. Only a vehicle without a `_shop` entry in `units.csv` keeps
  the ID (with a warning). If an aircraft lacks `economicRankHistorical` and
  has no `economicRankTankHistorical`, the BR stays `—` (with a warning)
  instead of guessing a value.

### Tests

```bash
# fetch/verify the pinned 2026-12-09 datamine fixture (network only on fetch;
# --check verifies offline, --force replaces mismatched files)
python3 tools/fetch_datamine.py

# unified fast entry: default Node + Python unit suites with WT_REQUIRE_DATAMINE=1;
# --browser, --bench, --all; env WT_DATAMINE_DIR, CHROME, SKIP_*, VERBOSE
tools/run_tests.sh

python3 tools/test_update_data.py  # 115 tests: parser, classification + extras (rank <= maxRank or null), exact gate length, ranks I–IX, name/ID length + control-char + node-count caps, duplicate IDs incl. extras, all 44 trees, catalogue from datamine, FORMAT 14/WT_META/WT_SUMMARY, serialisation/diff, output-size caps + control-char escaping, backup prefixes/retention/order, publish-status actions (noop/align/publish), log-free update_once.sh contract, --first-seed read-only conflicts, mocked transport retries/backoff + auth scoping + fixed-host redirect policy (max 3, Location checks, body closure), fetch-datamine redirect policy + size-before-read checks, compare path/discovery fallbacks, volume-wins carry-over tests, fixture-helper env checks; no network
python3 tools/test_name_cache.py   # 46 tests: BR/rank/name/ID validation, economy-rank formula, carry/reject rules, volume-wins carry-over, fixture-helper checks, first start, unchanged commit (no download/write), new commit, empty/broken volume, seed/error paths, update_sync.py (full staged data/summary/catalogue/state validation, size/semanticHash/summary metadata refresh, invalid/symlink rejection), status file (no network)
node tools/test-tree.js            # 2111 checks: 131 snapshot, 13 live, 1257 tree, 61 spending, 84 plan-card, 102 multi-target/share, 41 extras, 121 rank-gate/extras-rank, 27 start-rank, 22 solver/core, 18 UI helpers, 1 result hash, 41 global-search, 88 English-only i18n, 58 PWA/manifest/service-worker and 46 UI checks; --filter/--only/--help; WT_STRICT_PERF / WT_PERF_* timing overrides
node tools/bench_perf.js           # structured benchmark (default 5 interleaved rounds + 1 warmup, result validation, --json/--samples/--baseline/--tolerance/--min-delta-ms/--help); no browser/network
tools/test_docker.sh               # manual container suite: static config (pinned base, no syntax directive, root-owned sticky webroot, .gitignore/.dockerignore parity), build, HTTP, /api 404, headers, gzip, healthcheck/entrypoint/symlink host probes, webroot ownership + code-tamper check, PWA manifest/icons/SW headers, first start (datamine fixture -> webroot + catalogue/work volumes), no-op/error/UPDATE_INTERVAL=0/recreate pending retry, summary/CSP/dotfile checks, browser smoke incl. offline/HTTP-error PWA; explicit skip flags/final summary
```

`.github/workflows/ci.yml` runs a unit job (Python 3.12 + Node 22, cached
pinned datamine fixture fetched/verified with `tools/fetch_datamine.py`,
`tools/run_tests.sh` with strict datamine), a browser job (headless Chromium
+ `SKIP_UNIT_TESTS=1 tools/run_tests.sh --browser`), and a `publish` job that
runs only after both pass (`needs: [unit, browser]`) on pushes to the default
branch, stable release tag pushes, or a manual `workflow_dispatch` run from the
default branch or a stable release tag. All third-party actions are pinned to
full 40-character commit SHAs (the version is in the trailing comment) and
every checkout sets `persist-credentials: false`. Before checkout/login/push,
a validation step rejects any `refs/tags/v*` tag that is not a stable
`^v[0-9]+\.[0-9]+\.[0-9]+$` release tag (for example `vtest` or `v0.4-rc1`);
protected tags/environments are repository settings, not YAML. The publish job
builds multi-arch `linux/amd64`/`linux/arm64` images and pushes them to
`ghcr.io/<owner>/warthunder-grind-calculator` with tags `latest` (explicit raw
tag, automatic latest disabled), the git tag, the tag without its leading `v`,
`X.Y` (`major.minor`) for three-part `vX.Y.Z` tags, and `sha-<short>`, plus
OCI source/revision labels; it is the only job with job-level
`packages: write` (top-level only `contents: read`), publishes only for
`push`/`workflow_dispatch` (never pull requests or feature branches), and
passes image owner/digest/tags to the summary step via environment variables
instead of interpolating expressions into shell source. The
container suite is manual because it builds the image and needs Docker/Podman,
Node, Chromium and the datamine fixture. `tools/fetch_datamine.py` fetches/verifies the pinned
2026-12-09 stand against pinned size, Git blob SHA-1 and SHA-256: default fetch
into `data/datamine` (or `--target DIR`/`WT_DATAMINE_DIR`), `--check` verifies
offline without network, `--force` replaces mismatched files (never silently
overwrites another stand), exit codes 0 ok, 1 verification/refusal, 2 usage,
3 network/source, 4 write; the tests never call it. `--filter <text>`/
`--only <text>` run a substring subset of `test-tree.js` (suite aliases + check
names), `--help` prints suite/timing options. Timing ceilings are safety bounds
that can be overridden:
`test-tree.js` defaults to cold < 10,000 ms / warm < 1,000 ms,
`WT_STRICT_PERF=1` restores 1,500/50 ms and `WT_PERF_COLD_MS`/
`WT_PERF_WARM_MS` override; the browser smoke defaults to cold < 10,000 ms /
max UI step < 5,000 ms, `WT_STRICT_PERF=1` restores 1,000/1,000 and
`WT_PERF_COLD_MS`/`WT_PERF_MAX_STEP_MS` override. `test_update_data.py` and
`test_name_cache.py` accept `--require-datamine`; `WT_REQUIRE_DATAMINE=1`
turns a missing fixture into a hard error, while without it a loud WARNING
explains how to fetch it / set `WT_DATAMINE_DIR` and the live tests
`skipTest`; `tools/run_tests.sh` defaults strict and fails on any skipped test.

The **2,111** checks in `test-tree.js` include the frozen snapshot, live
`grind-data.js` invariants, all 44 trees (14 naval and 10 helicopter pins,
cross-line prerequisites, minimum rank V), solver/plans, re-solve after
deviations, off-plan markers, spent overview, share links (old v1/v2/v3 plus
compact `4.`/legacy roundtrips, encoder varint/string limits + legacy fallback,
400-ID and full-status 8 KiB bounds, 256 KiB legacy pre-decode cap with the
~92 KiB historical link still decodable and oversized legacy rejected quickly,
`__proto__` tree keys kept as ordinary rejected entries without touching the
result prototype, malformed payload rejection, import hardening `Object.hasOwn`/
Set-dedupe/known-ID-limit/preferredId guard validation/fallback/cap wiring and
nginx default header buffers), extras/direct targets, 27
start-rank checks (rank II = 3,628,300 RP / 10,832,000 SL / 33 vehicles / 7/7,
rank III = the same plan with 6/6 gates, rank IV–VI = 3,576,200 / 10,654,000 /
29 vehicles, rank VII = 3,280,100 / 9,826,000 / 23, rank VIII = 2,248,100 /
6,598,000 / 14, monotonicity, ignored ranks, start rank in reload/share/export),
41 extras checks including the synthetic SL-priced extra staying out of the
researchable spent sums, 121 rank-gate/extras-rank checks including a synthetic
extra above the highest researchable rank (own rank column bucket, finite gate
arrays, no gate influence), 22 solver/core checks (including result-cache hits,
single-target reuse when adding/removing targets, clone safety and status/
objective/start-rank invalidation, cross-line closure and the 105-node deep
`normalizeStatus` worklist), 18 DOM-free UI helper checks (profile names/slugs/
duplicate display suffix/ids/scratch detection, prototype-chain profile keys
skipped and never inherited by `uniqueProfileId`/`activeLocalProfileId`, local
profile selection, hash-change actions, start-rank limits,
planSummaryMetrics incl. pending direct extra = 1/owned = 0, `index.js`
fallback) and the **1 result-hash
check** over the 44 trees × 9-case = 396-case matrix pinning SHA-256
`fc342442eb1191ed9eac75d07007a5cd122c1adfc638bfce5ebf01d4a666ef16`; 41
global-search checks (lazy boot index, 100 ms debounce/cancel/flush wiring),
the 474-key English dictionary (including plural target paths and `timeOnly`),
the short footer and the redirect. The **58 PWA checks** cover the manifest
fields, real PNG icon dimensions (192/512/maskable/Apple 180), the versioned
cache (`2026-12-19.1`) and precache list, network-first data/navigation and
JS/CSS code assets (with `?v=2026-12-19.1` queries), a functional sandbox
probe of `sw.js` for HTTP-error cache fallback (data 503/404 with cache,
network response pass-through without cache, navigation 503/502 cached page and
landing-page fallback, unknown 404 pass-through, JS/CSS 503 cached code/404
pass-through/503 no-cache pass-through, network-first cache refresh and offline
fallback), cache-write guards (status 200 only, 206/redirected/cross-origin/
opaque/wrong-Content-Type responses not cached, `cache.put` quota/security
failure still returns the network data/navigation/code/SWR response, valid SWR
cache refresh and redirected SWR not cached), stale-while-revalidate icons,
cache cleanup, `skipWaiting`/`clients.claim` without a reload loop, the
http(s) registration guard, the offline banner, the nginx MIME/cache/CSP rules
(`script-src 'self'` and `style-src 'self'` without `unsafe-inline`) and the
Dockerfile runtime files. The **46 UI checks** cover behavior/static structural invariants of the
plain-CSS system: removed Tailwind/DaisyUI/pnpm sources, no utility/DaisyUI
classes in HTML/JS, dark palette/semantic components, local-only assets, visible
focus, Dockerfile without Node stage, service-worker precache,
`site-summary.js`, CSP/no inline script or styles (`style-src 'self'`, no
`<style>`, `style=` attribute, `setAttribute("style")` or `cssText` assignment;
dynamic sizing uses CSSOM property assignments), nginx dotfile order, Compose hardening,
`su-exec nginx`, contrast/size (no font size below 0.75rem; quiet cards without
tag clutter; card/path/gate/plan-tab styles >= 12 px), `[hidden] { display: none
!important }`, `aria-pressed` objective/kind-filter groups plus one Plan
tablist, topbar selects + Plan settings drawer/help dialog markup and focus and
Escape wiring, three-number summary strip with objective inline and breakdown
in the Plan tab (no sidebar echo), tabbed Plan & details card ARIA/keyboard
wiring and old stacked panels removed, default-collapsed Extras column with
toggle count, mobile dock with Plan/Settings bottom sheets + compact header,
mobile extras-table containment, integrated premium column
(markup/collapse/title CSS, labels, hidden mobile header), responsive tree
widths (full-width workspace, 58 px rank, `minmax(160px, 1fr)` lines,
`width: 100%` grid with 760 px lower bound, equal card heights via
`equalizeRowCardHeights()`, names clamped to two lines) and the full-height
tree container (`max-height: none`, `overflow-x: auto`, `overflow-y: visible`,
no `max-height: clamp(...)`, mobile `max-height: none`) plus
`overflow-anchor: none` on `.tree-grid` only (never globally), skip-link CSS, compact
topbar selects + filter bar, 24 px touch targets, visible local-search
status/no-match warning/dim opacity 0.4, target-path styling/legend,
full-width scrollable global-search dialog; interactive behavior (keyboard,
modal guards, focus return, settings drawer and mobile sheets, tabs, share
Back/hashchange, duplicate profile display names, hidden zero-extras toggle,
etc.) is pinned by the browser smoke. The extras header keeps its full title at
0.75rem with a 0.2rem gap; the shown/total counter lives in the header
tooltip/accessible name, so it cannot clip the title.

For a local browser check without a container (static preview) there is a
standalone mode with a status stub for `update-status.json`:

```bash
python3 -m http.server 8767 &
SMOKE_STANDALONE_STATUS=1 node tools/browser_smoke.mjs http://127.0.0.1:8767 data/proof
```

For the running container, `SMOKE_LIVE=1 node tools/browser_smoke.mjs
http://127.0.0.1:8080 data/proof` compares the landing summary with the served
`grind-data.js` (the live stand can differ from the repository pin) and runs
the same global-search phase.

There are no backend server tests because the public site runs without a
server. `tools/test_docker.sh` checks the static nginx image (no backend, no
SQLite), the auto-updater with a local fixture (no network) and also runs the
Node/Python tests including `test_name_cache.py`. The browser check covers the
landing page (no grind link, no data-source card/README link, no Sweden-only
example), the tree as the only calculator (quick start, start rank, tiles
3,628,300 RP / 10,832,000 SL / 33 vehicles / 7/7), the `grind.html` redirect,
persistence, the data badge/tooltip and the short footer. Its accessibility
phases check the roving tabindex (USA Aviation: 218 cards = 134 researchable +
84 extras, 2 tab stops), Arrow/Home/End/Enter/P/Escape and focus restoration,
a simulated storage quota/security failure (**Not saved** toast, then recovery
to **Saved locally**), the modal shortcut guard (Profiles dialog blocks `/`,
Ctrl/Cmd+K and Ctrl/Cmd+Z; undo works again after closing), contrast/size
(>= 4.5:1 and >= 12 px for node meta/cost, rank labels, plan costs, plan
badges/tabs, summary notes and the extras header), the compact tree-switcher
topbar, the three-number summary strip with inline objective and target chips
above the full-width board, the Plan settings drawer focus/Escape/focus-return
and all actions inside it, the help dialog legend/controls/Activity, the
five-tab Plan & details card keyboard/ARIA switching and lazy Extras table, the
default-collapsed extras column (`Extras (21)`, header/cells hidden) with its
open/close alignment and width change, quiet cards (no tag clutter, neutral
open card) and desktop first card <= 420 px; 390x844 compact header 83 px
(ceiling <= 96 px), first card 438 px (ceiling <= 520 px), three-number
summary + objective + slim filter bar above the board, no sidebar/controls bar,
stacked rank cells, 0 duplicate ids, skip link and 24 px touch targets with
visible file-input focus, the fixed **Plan/Settings** dock, Plan & details
bottom sheet (focused modal, tabs within viewport, Extras table contained and
scrollable, close/Escape focus return) and Settings bottom sheet (anchored to
the viewport bottom, all controls reachable, cancel focus return), plus the
profile dialog staying within 390 px. The premium column sits inside the tree
grid with sticky header and rank-aligned cells; toggling it hides header and
cells and widens the researchable columns. A dedicated width phase switches to
the five-line USA Aviation tree and checks that 1440x1000, 1424x832, 1366x768
and 1280x800 fit without a page or tree scroll (line 5 and the premium column
fully visible, grid filling the board), that the tree container is full height
at every breakpoint and with Extras collapsed/open (`.tree-scroll` height
matches the grid content, no vertical inner overflow, all rank rows and cards
inside, 4451 px box at 1440x1000 and 1366x768 collapsed and 8946 px open),
that the Plan & details card stays below the full-height board and is reached
by page scroll (with a full-page 1440x1000 screenshot proving the whole tree),
that the Extras count stays 84 under the researchable filter, that collapsing
widens the lines, and that all cards in each rank row are equally high (the
tallest content of the row, not the full row height) with names clamped to two
lines; the same full-height checks run at 390x844 with Extras collapsed and
open. A dedicated scroll-stability phase then keeps USA Aviation at 1440x1000,
scrolls a mid-tree rank III card to ~350px from the viewport top and checks
that a real mouse press/release click and keyboard Enter (which re-render the
grid and restore card focus) keep `scrollY` within 1px, toggle the status and
restore focus, then Undo restores the prior statuses; the old scroll-anchoring
jump failed this check.
The global-search phase first checks that the index is not built at boot
(size 0) and that the scope counter still names all 3,384 vehicles, then opens
the dialog with Ctrl/Cmd+K, checks the lazily built index, the 100 ms debounce
(no options synchronously after the input event), timer cancellation when
closing with a pending input, the Fletcher → USA Bluewater and JAS39E → Sweden
Aviation navigation, focus/highlight and view-only reveal invariance (targets/
status/hash/target chips unchanged, `not set as target` toast hint), an extras
result with a reset kind filter after the premium column was collapsed first
(the toggle reopens the column, its `aria-expanded` returns to true, and the
card is visible and focused), no-match state, 0 result tab stops and the
full-width scrollable 390 px dialog. The share phase checks that null/non-
object/array/empty hashes fall back to the local profile, that loading a
160-target payload is capped at 128 targets (16 per tree, active tree kept),
that the share button emits a `4.` link, that a compact link with all 3,384
statuses under 8 KiB decodes and renders in the browser, that Browser Back
from a share hash restores the stored local profile and edits survive reload,
that an invalid hash clears the hash and restores the local profile, and that
hashchange/profile switches reset stale local search and kind filter state.

The exact solver regression figures (3,641,000 RP / 10,836,200 SL / 39
vehicles) live in the frozen snapshot
`tools/fixtures/grind-data-snapshot.js`. `grind-data.js` itself is checked
through invariants and samples for all 44 trees so new datamine stands do not
silently change the tests. The Sweden Aviation figures stay pinned through
the snapshot and the live check; they are a solver pin, not a product
feature.

### Browser proof

With Chromium/ChromeDriver the site was checked without a server over
`python3 -m http.server` and over `file://`: landing page, tree and redirect
load without console/page errors, no `/api` requests, create/switch/rename/
delete profiles, two targets in one tree, combined plan, reload,
export/import roundtrip incl. name-conflict suffix, full backup, v2/v3 share
link, reset persistence and migration of the old `wt-tree-v1` single state to
`default`. The smoke also checks that nation/type/filter switches keep
keyboard focus, that the extras table is built only when its Extras tab is opened, that a
multi-profile import with a bad item creates nothing, that a >16 MiB import is
rejected without changing the store, that a large duplicate-flood import
inside the 16 MiB cap (tens of thousands of repeated known ids) completes
linearly with a Set and lands deduplicated status levels, that a restore with
crafted prototype `preferredId`s (`__proto__`, `constructor`, `prototype`,
`toString`) renames the safe profiles without prototype pollution and keeps
plain own-property store keys, that duplicate profile names are suffixed
and no raw ids leak into the selector/list, that a blocked storage write
reports failure, that the start-rank baseline saving updates, that a share link
with its own status/rank leaves the local profile untouched, that Back from a
share hash restores the local profile and invalid hashes clear/return safely,
that a 160-target share is capped at 128, that compact full-status links stay
under 8 KiB, that global search builds lazily/debounces/cancels pending timers
and reveals without mutating targets/hash, that the modal shortcut guards hold,
that a synthetic zero-extras tree hides the Extras toggle, and that
`grind.html#s=…` keeps its payload. Screenshots are written to the output
folder (commonly `data/proof/`, gitignored) and do not belong in the public
repo.

In addition `tools/test_docker.sh` checks the pages against the built nginx
image (port 8080:80): landing page with only tree links (0 grind links),
research tree with 56 researchable Sweden cards plus 21 extras in the
premium column of the tree grid (one cell per rank, card a child of its rank
cell, aligned with the rank row, J35XS 9,270 GE, direct target, filter, live
gate reduction: one extra = 1/5, three extras = 3/5 and plan 36) and JAS39E
3,641,000 RP / 10,836,200 SL / 39 vehicles / 8/8 gates, `grind.html` as a
redirect to `tree.html`, quick start “From
rank II” (3,628,300 RP / 10,832,000 SL / 33 / 7/7), localStorage across a
reload, 0 console errors, 0 failed requests, 0 `/api` requests and 0 external
requests. The naval phase checks the active Bluewater/Coastal buttons against
the loaded tree data (2026-12-09 stand: 42 researchable / 19 extras, 6 gates;
24 / 13, 4 gates), the helicopter phase (USA 12 / 10, ranks V–VII only,
start V, AH-64E 1,809,000 RP / 5,300,000 SL / 7 vehicles, UH-1B/AH-1F in the
plan), the shortened start option `From rank V (lower done)`, the en-US target
costs, the disabled Chinese naval buttons with explanatory titles and the
Aviation fallback, and the spending table (44 rows, no empty rows, no Chinese
naval row). The English-only phases additionally check: `<html lang="en">`,
static English title/description, no `data-i18n` attributes, no language
switch, no `?lang=`, no stored language, no German text on the pages, en-US
numbers (`3,641,000`), a share link without a language, 0 missing keys
(`WT_I18N.missingKeys()`), the English start-rank/quick-start controls, the
start-rank round-trip (reload II, export II, import IV), a share link loaded
into its own **Shared link** profile (v3 with status, empty `s`, old v1/v2
without `s`) without touching the local progress, and a landing page that
names no single nation.
The PWA phase checks the served manifest (fields, content type, 192/512 and
maskable icon dimensions), `Page.getAppManifest`/installability, the active
service worker and its root scope, the versioned cache entries (shell + data),
the offline banner, an offline reload with tree, local search and global
search, a tampered cached data copy that is replaced by network-first data on
the next online reload, a tampered cached JS asset that network-first code
replaces, a local reverse-proxy test server answering `grind-data.js` with HTTP
503 for which the marked cached stand renders (and answering `tree.js` with 503
for which cached code falls back), and a `file://` reload without a worker or
console errors. Additional phases cover copy-share URL reset (reload stays on
the local profile), hashchange share loading with local search/filter reset,
Back/invalid-hash local profile restoration, full-backup restore (18 and 50
profiles, export-all > 4 MiB), undo/Ctrl/Cmd+Z with input guard and modal
slashes/search shortcut guard, duplicate profile names/no raw ids/profile switch
view-state reset, local-search syntax/no line names/diacritics/visible idle
`aria-live` count/no-match message/dim focus, start-rank limits/reset/note,
full-tree summary, synthetic `rank:null`/extra-only rank rows and zero-extras
hidden toggle, the 16-target budget (defaults cold < 10,000 ms / max UI step
< 5,000 ms; `WT_STRICT_PERF=1` restores 1,000/1,000; `WT_PERF_COLD_MS`/
`WT_PERF_MAX_STEP_MS` override) and an English-only/German scan. It
takes `data/proof/docker-pwa-offline.png`,
`data/proof/docker-pwa-offline-mobile.png` and
`data/proof/docker-pwa-online.png`.
For the update test the container runs with a local `grind-data.js` fixture
(`dataDate 2099-01-02`, commit `ffffffff…`) and `UPDATE_INTERVAL=2`; the
browser checks that the badge shows only the data date **Data 2099-01-02**
and the footer contains no updater details. The container screenshots are
named `data/proof/docker-index.png`, `data/proof/docker-tree.png`,
`data/proof/docker-tree-quick-start.png`,
`data/proof/docker-tree-naval-bluewater.png`,
`data/proof/docker-tree-naval-coastal.png`,
`data/proof/docker-tree-extras.png`,
`data/proof/docker-tree-extras-column.png`,
`data/proof/docker-tree-extras-collapsed.png`,
`data/proof/docker-tree-extras-collapsed-mobile.png`,
`data/proof/docker-tree-extras-filter.png`,
`data/proof/docker-tree-extras-gates.png`,
`data/proof/docker-tree-live-plan.png`,
`data/proof/docker-footer-index.png`, `data/proof/docker-footer-tree.png`,
`data/proof/english-tree.png` and `data/proof/english-index.png`; the live
stand in the running container (`warthunder-wiki`, port 8080) is stored as
`data/proof/live-english-index.png` and `data/proof/live-english-tree.png`.
The integrated-premium-column before/after proof is
`data/proof/{before,after}-premium-{tree-1440,collapsed-1440,mobile-390,collapsed-390,search-extra-1440,search-extra-390}.png`.

## Static hosting

The site consists only of HTML/CSS/JS and the data files. There is no build
step and no runtime dependency. Upload the project folder (or the content to
publish); `index.html` is the entry, `tree.html` is the only calculator page;
`grind.html` is only a redirect for old bookmarks.

- **GitHub Pages:** publish the repository, choose the branch/folder under
  Pages in the settings (e.g. `main` / `/ (root)`). `index.html`,
  `tree.html`, `grind.html`, `grind-redirect.js`, `grind-data.js`,
  `site-summary.js`, `tree-core.js`, `tree.js`, `i18n.js`, `index.js`,
  `pwa.js`, `sw.js`, `manifest.webmanifest`, the `icons/` folder and the CSS
  files must be in the published folder. Do not publish `data/proof/`,
  caches and backups. `README.md` is optional for the site itself (the
  container serves it as text/plain); `AGENTS.md` is not a runtime file and is
  not copied into the image. GitHub Pages serves HTTPS, so the PWA and service
  worker work there; `file://` has no PWA features by browser design.
- **Netlify:** connect the folder by drag-and-drop or Git integration; no
  build command, publish directory is the project folder.
- **Cloudflare Pages:** Git integration or direct upload; framework “None”,
  empty build command, output directory the project folder.

After a data update (`python3 tools/update_grind_data.py --apply
--summary-output site-summary.js`) commit the updated `grind-data.js` and
`site-summary.js` and deploy again. A browser reload loads the new files;
local progress stays as long as origin and browser stay the same.

**Static-host `update-status.json` caveat:** on a plain static host (HTTP/HTTPS)
`tree.js` still requests `update-status.json` once. The host's 404 is treated
as “no updater status”, so the badge keeps the `Data YYYY-MM-DD` date from
`WT_META` with its normal data-date tooltip; a network/abort error retries once
after 5 s, while a non-OK response does not retry. No existence probe or 404
suppression is implemented, so browser devtools may still log that 404. On
`file://` the request is skipped entirely.

**Attribution/disclaimer:** vehicle data, costs, rank gates, names and BRs
come from the
[War Thunder Datamine](https://github.com/gszabi99/War-Thunder-Datamine)
(including `units.csv` and `wpcost.blkx` for names and RB BRs). No War Thunder
wiki data is used any more. War Thunder and related trademarks are property
of Gaijin Entertainment. This project is an independent fan tool and is **not
affiliated with, sponsored or endorsed by Gaijin**. The figures in the game
are always authoritative.

**Licence:** the licence choice is still open. Until a licence file exists in
the repository no usage right beyond what the law allows is granted
automatically; third-party data is subject to the conditions of the source
named above.

## Docker / Podman (container)

For static hosting there is a lean nginx image with a built-in data updater.
Its base is digest-pinned `nginx:1.30.8-alpine` with `python3`,
`ca-certificates` and `su-exec`; OCI title is **War Thunder Planner** and
`APP_VERSION` is `2026-12-19.1`. It contains the runtime files (`index.html`,
`tree.html`, `grind.html` as a redirect with `grind-redirect.js`, `style.css`,
`tree.css`, the JS including `i18n.js`/`index.js`, `grind-data.js`,
`site-summary.js`, `pwa.js`, `sw.js`, `manifest.webmanifest`, `icons/`,
`README.md`) and the updater modules (`update_grind_data.py`, `grind_build.py`,
`name_cache.py`). `AGENTS.md` is not copied into the image. The image
deliberately contains no name/BR catalogue: on the first start it is built from
`units.csv` and `wpcost.blkx`. The CSS is served directly; there is no Node
builder and no `node_modules` or package file in the image.
There is **no backend, no database, no SQLite** and no server-side user data.
Progress, profiles and targets stay in the browser's `localStorage` exactly as
with `file://`. The Dockerfile has no unpinned `# syntax=` frontend directive.
Static site files (HTML/CSS/JS/service worker/manifest/icons/`README.md`) stay
root-owned and are not group/other-writable; the webroot directory itself is
`root:nginx` mode **1775** (sticky), so the nginx user can create temp files
and replace its own updater outputs but cannot rename or delete root-owned site
code. Only the updater outputs (`grind-data.js`, `site-summary.js`, plus the
per-start `update-status.json`) are nginx-owned; the work and data volumes are
recursively handed to nginx, never the webroot.

**Start once, then do nothing:**

1. **First start** (empty catalogue volume): nginx serves the complete baked
   `grind-data.js`/`site-summary.js` stand immediately; the entrypoint writes
   `update-status.json` with `starting` before serving and, unless
   `UPDATE_INTERVAL=0`, starts the updater as `nginx`. The first run downloads
   `shop.blkx`, `wpcost.blkx`, `rank.blkx` and `units.csv` and builds **once,
   completely** `grind-data.js`, `site-summary.js` **and** the name/BR/rank
   catalogue (3,384 vehicles for the repository pin, 3,387 live; name from
   `units.csv`, RB BR from `wpcost.blkx`, rank from `wpcost.blkx`). The data
   file and summary go to the webroot, the catalogue to its volume; each
   replacement is atomic.
2. **Every 24 hours:** only the datamine commit is checked (two GitHub API
   requests). Unchanged → nothing is downloaded or written. New commit →
   rebuild completely, carry over existing names/BRs (volume wins), publish
   with atomic per-file renames (order below), keep a backup.
3. **Validation** (2,328 researchable for the repo pin, 2,330 live; 44 trees;
   RB BR format; rank I–IX; exact gate length `maxRank - 1`; globally unique IDs
   including extras; extra rank ≤ researchable `maxRank` or `null`; usable
   names) runs before every publication. If a step fails before the
   served-file rename, the old `grind-data.js` stays online; a later summary
   failure keeps the previous summary. The updater and `update_once.sh` exit
   non-zero, `update-status.json` and the logs name the reason, and the update
   loop logs a `WARN` but keeps running. If the volume is empty or broken it
   is rebuilt on the next run; if the first download fails, the baked image data
   file and summary stay online and the page renders that complete stand with
   its data-date badge and `starting`/error status instead of showing half a
   tree or raw IDs. The defensive “Data is still loading” notice only triggers
   if `window.WT_TREES`/`tree-core.js`/`i18n.js` itself is missing or failed to
   load.

Meanwhile nginx keeps serving the last valid file. The webroot directory must
stay writable by the nginx user for atomic output replacement (no `read_only`);
the entrypoint sets it to root:nginx mode 1775, hands only updater outputs over
individually, refuses symlinks and non-regular files there or in the work
volume, and fails early with a clear error if it is not writable by nginx.
Root no longer runs write tests, copies or chmods in nginx-writable paths: the
write probe, staging seed and `update_status.py` all run as nginx via `su-exec`
with private `mktemp` names, and the webroot is never recursively chowned.
`tools/`, proofs and the remaining raw data stay outside
the build context; `.dockerignore` whitelists only `tools/update_grind_data.py`,
`tools/grind_build.py` and `tools/name_cache.py` from `tools/*`, excludes all
of `data/*`, and also excludes local `.env*` files, TLS keys/certificates
(`*.pem`, `*.key`, `*.crt`, `*.p12`, `*.pfx`, `*.p8`) and archives (`*.tar`,
`*.tar.gz`, `*.tgz`, `*.zip`). `.gitignore` mirrors those local secret/TLS
key-cert and archive patterns. The root runtime files, `style.css`/`tree.css`
and the PWA files (`manifest.webmanifest`, `sw.js`, `pwa.js`, `icons/`) are
deliberately not ignored.

### Build and run

Docker (hardened, loopback-only, four durable volumes):

```bash
docker build -t warthunder-wiki:latest .
docker run --rm -d --name warthunder-wiki -p 127.0.0.1:8080:80 \
  --cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER \
  --cap-add KILL --cap-add NET_BIND_SERVICE --cap-add SETGID --cap-add SETUID \
  --security-opt no-new-privileges:true \
  -v warthunder-update-work:/opt/warthunder/work \
  -v warthunder-update-cache:/opt/warthunder/data/datamine \
  -v warthunder-update-backups:/opt/warthunder/data/backups \
  -v warthunder-name-cache:/opt/warthunder/data/cache \
  warthunder-wiki:latest
```

Podman:

```bash
podman build --format docker -t warthunder-wiki:latest .
podman run --rm -d --name warthunder-wiki -p 127.0.0.1:8080:80 \
  --cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER \
  --cap-add KILL --cap-add NET_BIND_SERVICE --cap-add SETGID --cap-add SETUID \
  --security-opt no-new-privileges:true \
  -v warthunder-update-work:/opt/warthunder/work \
  -v warthunder-update-cache:/opt/warthunder/data/datamine \
  -v warthunder-update-backups:/opt/warthunder/data/backups \
  -v warthunder-name-cache:/opt/warthunder/data/cache \
  warthunder-wiki:latest
```

`--format docker` keeps the Docker `HEALTHCHECK`; otherwise Podman builds an
OCI image by default in which the field is ignored. The compose file also sets
the healthcheck at service level and works with both engines.

The first update run starts automatically with the container; nginx is
reachable immediately with the compiled-in stand. Interval in seconds via
`UPDATE_INTERVAL` (default `86400` = 24 h, `0` = off). Example with 6 hours
and the four durable volumes (staged work/pending marker, datamine cache,
backups, name/BR catalogue):

```bash
docker run --rm -d --name warthunder-wiki -p 127.0.0.1:8080:80 \
  --cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER \
  --cap-add KILL --cap-add NET_BIND_SERVICE --cap-add SETGID --cap-add SETUID \
  --security-opt no-new-privileges:true \
  -e UPDATE_INTERVAL=21600 \
  -v warthunder-update-work:/opt/warthunder/work \
  -v warthunder-update-cache:/opt/warthunder/data/datamine \
  -v warthunder-update-backups:/opt/warthunder/data/backups \
  -v warthunder-name-cache:/opt/warthunder/data/cache \
  warthunder-wiki:latest
docker logs -f warthunder-wiki
```

Then open <http://127.0.0.1:8080>. Reachable are:

- <http://127.0.0.1:8080/> or `/index.html` — landing page
- <http://127.0.0.1:8080/tree.html> — research trees (the only calculator)
- <http://127.0.0.1:8080/grind.html> — redirect to `tree.html`

Stop: `docker stop warthunder-wiki` or `podman stop warthunder-wiki`.

### Pull the published image (GitHub Container Registry)

```bash
docker pull ghcr.io/re-ai101/warthunder-grind-calculator:latest
# or a release tag, for example:
docker pull ghcr.io/re-ai101/warthunder-grind-calculator:v0.3.0
```

The `publish` job in `.github/workflows/ci.yml` runs only after the `unit`
and `browser` jobs pass. It builds multi-arch images (`linux/amd64`,
`linux/arm64`) and pushes them to
`ghcr.io/re-ai101/warthunder-grind-calculator` on pushes to the default branch,
stable release tag pushes, and manual `workflow_dispatch` runs from the default
branch or a stable release tag. A validation step rejects any other
`refs/tags/v*` tag (only `vMAJOR.MINOR.PATCH`, e.g. `v0.3.0`, is accepted)
before checkout/login/push. Pull requests and feature branches never publish,
so `latest` can never be overwritten from a feature branch. All actions are
pinned to full commit SHAs and checkouts set `persist-credentials: false`.

Published tags:

- `latest` — latest publish from `master` (or a manual publish; explicit raw tag with automatic latest disabled)
- `v0.3.0` — the git tag (`type=ref,event=tag`)
- `0.3.0` — the git tag without the leading `v` (`type=match,pattern=v(.*),group=1`)
- `0.3` — major.minor for three-part tags such as `v0.3.0` (`type=semver,pattern={{major}}.{{minor}}`)
- `sha-<short>` — short commit SHA (`type=sha,prefix=sha-,format=short`)

Use it with the same hardened `docker run` command as above, replacing the
image reference `warthunder-wiki:latest` with
`ghcr.io/re-ai101/warthunder-grind-calculator:latest` (or a chosen tag). With
Compose, override the image without rebuilding:

```bash
WARTHUNDER_IMAGE=ghcr.io/re-ai101/warthunder-grind-calculator:latest docker compose up -d --no-build
# or with Podman:
WARTHUNDER_IMAGE=ghcr.io/re-ai101/warthunder-grind-calculator:latest podman-compose up -d --no-build
```

First time, GHCR packages are private by default. Either make the package
public once — open
<https://github.com/users/re-ai101/packages/container/warthunder-grind-calculator/settings>,
choose **Change visibility** → **Public**, and anonymous `docker pull` works
without a login — or log in with a GitHub Personal Access Token that has
`read:packages`:

```bash
echo <token> | docker login ghcr.io -u re-ai101 --password-stdin
```

Never commit tokens. Public visibility is what allows `docker pull` without
`docker login`.

Release example: tag the commit with a stable `vMAJOR.MINOR.PATCH` tag and push
`master` and the tag (or create a tag / GitHub Release in the web UI; a tag
push also triggers publishing, while non-semver `v*` tags are rejected):

```bash
git tag v0.3.0 && git push origin master v0.3.0
```

Watch the Actions run: the `publish` job builds and pushes only after the unit
and browser tests succeed. `latest` also publishes automatically on pushes to
`master` once tests pass.

### Docker Compose

```bash
docker compose up -d --build
# or with Podman:
podman-compose up -d --build
```

Compose maps **127.0.0.1:8080:80** (loopback only by default), sets
`restart: unless-stopped`, passes `UPDATE_INTERVAL`,
`UPDATE_BACKUP_RETENTION` and optional `GITHUB_TOKEN`, and persists four named
volumes: `warthunder-update-work` → `/opt/warthunder/work`,
`warthunder-update-cache` → `/opt/warthunder/data/datamine`,
`warthunder-update-backups` → `/opt/warthunder/data/backups` and
`warthunder-name-cache` → `/opt/warthunder/data/cache`. It runs
`docker/healthcheck.py` (nginx `/healthz` plus updater liveness/freshness) as
the healthcheck. The service does **not** run with `read_only`, because the
updater must replace its webroot outputs. It drops all capabilities and adds
back only `CHOWN`, `DAC_OVERRIDE`, `FOWNER`, `KILL`, `NET_BIND_SERVICE`,
`SETGID` and `SETUID`, and sets `no-new-privileges:true`. The nginx **master**
stays root (port 80, worker setuid, directory/output ownership setup and
recursive handover of only the work/data volumes); the **workers** and the
**updater** run as the unprivileged `nginx` user (`uid 101`) through
`su-exec`, and static site code remains root-owned in the sticky 1775 webroot.
Stop/remove:

```bash
docker compose down
# or: podman-compose down
```

### Automatic data update

- **First start vs. 24-hour check:** the updater starts with the container. If
  the volume is empty (or the catalogue/stand inconsistent), the **first
  start** runs (`--first-seed`): download the datamine, complete stand, names/
  BRs only from the datamine; nginx serves the baked image stand while it runs.
  Afterwards every run checks **only the commit** every `UPDATE_INTERVAL`
  seconds (default `86400` = 24 h). `0` disables it, writes status `disabled`
  with the English message `Automatic updates are disabled
  (UPDATE_INTERVAL=0).`, and serves the compiled-in stand.
- **Flow on a new commit:** download the datamine via HTTPS (check blob/
  SHA-256 hashes), rebuild `grind-data.js`, `site-summary.js` and the
  catalogue completely, validate all of them, stage data/state/summary and
  publish in this order: **catalogue, then the served `grind-data.js`, then
  `state.json`, then `site-summary.js`**. On every publication path
  `update_sync.py sync` first fully validates the staged publication (staged
  data through `validate_trees_text`, staged summary against that data,
  catalogue commit/entries and staged state commit; symlinks/non-regular files
  refused), then refreshes the staged state metadata (`output.size`,
  `output.sha256/sourceCommit/semanticHash`, catalogue metadata and
  `summary.sha256/size`) to the exact staged bytes. A validation/sync failure
  is a hard failure for `noop`/`align`/`publish`/pending retry; `noop` also
  checks a staged summary against the served stand via `update_sync.py
  validate` before any summary repair. `update_once.sh` works in a private
  mode-700 `mktemp -d` run directory, uses random temp file names in the
  webroot/volumes, passes quoted argv through `set --`, and passes
  `TEST_ROOT`/`BASE_DIR` to Python as arguments/environment instead of
  interpolating them into Python source. The state is written only
  after the served data file was replaced, so it never names bytes that are
  not live yet; a failed publication exits non-zero and leaves a pending marker
  in the durable `warthunder-update-work` volume (`/opt/warthunder/work`) so
  the next run — even after container recreation — retries only the staged
  publication. Backups are taken before the replacements.
- **Unchanged:** with the same commit and matching data, summary and catalogue
  bytes nothing is downloaded and nothing is written (`[update] ok: datamine
  commit unchanged`).
- **Status:** `/update-status.json` contains `schema`, `status`
  (`starting`|`ok`|`error`|`disabled`), `mode` (`first-seed`|`check`|`disabled`),
  `reason` (`first-seed`|`new-commit`|`unchanged`), `unchanged`,
  `lastAttempt`, `lastSuccess`, `lastChanged`, `lastError`, `exitCode`,
  `interval`, `dataDate`, `sourceCommit`, `stateCommit`, `commitDate`,
  `dataSource`, `brSource`, `servedFile`, `nameCache.sha256/commit`, `message`,
  `generatedAt` as well as the counters `vehiclesBefore/After`,
  `withBrBefore/After` and the line `namesUpdated` (“names updated: X added, Y
  changed, Z vehicles, N with RB (before …)”). The tree page shows only the
  data date at the top and in the footer (hidden badge on <=520 px); with an
  error the badge tooltip names the last successful timestamp while the old
  stand keeps being served.
- **Logs:** `docker logs -f warthunder-wiki` or `podman logs -f
  warthunder-wiki`. Every run logs `[update] start`, whether it builds the
  first stand or checks the commit, the updater diff (incl. “Namen/RB/Rank: …
  mit RB X -> Y …”) and `[update] ok: first start` / `ok: new datamine commit
  published` / `ok: datamine commit unchanged` or `[update] FAILED`; after a
  failed run the loop logs `WARN: update_once.sh returned non-zero` and
  continues with the next interval.
- **Network:** only HTTPS to the fixed hosts `api.github.com` and
  `raw.githubusercontent.com` (no userinfo/non-default port; GitHub API rate
  limit; `GITHUB_TOKEN` optional and sent only to HTTPS `api.github.com`). A
  24-hour check without a new commit costs two API requests. Redirects use an
  explicit bounded loop (max 3 hops) with validated fixed-host HTTPS
  `Location`s, bodies closed and auth recalculated per hop. With transient
  5xx/429 the requests retry twice (2 s/4 s); 404 is not retried. Otherwise no
  runtime dependencies beyond nginx, `python3`, `ca-certificates` and
  `su-exec`.
- **Backups and cache:** `/opt/warthunder/work/` holds the staged
  `grind-data.js`/`site-summary.js`/`state.json`, the `publish-pending` marker
  and pending publish status (durable across container recreation; image seeds
  an initial copy of the baked data file, entrypoint never overwrites staged
  files while a pending marker exists). `/opt/warthunder/data/datamine/` holds
  the download cache and `state.json` (commit, hashes, catalogue hash).
  `/opt/warthunder/data/backups/` keeps the last **10** backups per file type
  by default (`UPDATE_BACKUP_RETENTION`). Data backups are
  `grind-data-<timestamp>.js`, summaries `site-summary-<timestamp>.js` and
  catalogue snapshots `name-cache-<timestamp>.json`; the retention limit is
  applied separately to each prefix. `/opt/warthunder/data/cache/
  name_cache.json` is the name/BR/rank catalogue and the truth for
  names/BRs/ranks.
- **What is updated:** `grind-data.js` (all 44 trees, RP/SL/gates),
  `site-summary.js` (the derived landing-page counts) and the catalogue
  (name, RB BR, rank). An image rebuild is not needed for new vehicles, names
  or BRs.
- **Disable / image rebuild:** `-e UPDATE_INTERVAL=0` (or the compose
  variable) disables the scheduler. For code changes rebuild the image under
  the same tag and recreate the container:
  `docker build -t warthunder-wiki:latest .` and
  `docker compose up -d --build`. A local `docker build` only builds the local
  image; publishing to GitHub Container Registry is done exclusively by the CI
  `publish` job after the unit and browser jobs pass (see
  [Pull the published image](#pull-the-published-image-github-container-registry)).
- **Image size:** a 2026-12-11 Podman build measured **106.8 MiB** (112,006,430
  bytes: nginx Alpine base, `python3`, `ca-certificates`, `su-exec`, updater
  modules and the static pages) as a historical reference. The exact current
  size is printed in the final output of the container test
  (`tools/test_docker.sh`).

### Healthcheck and limits

- `GET /healthz` returns `200 ok`. The image HEALTHCHECK and Compose test run
  `python3 /opt/warthunder/healthcheck.py` (stdlib only), which requires nginx
  `/healthz` to answer 200 `ok` and, unless `UPDATE_INTERVAL=0`, also checks
  that `update_loop.sh` is running in `/proc`, that `update-status.json` has a
  numeric interval matching `UPDATE_INTERVAL` (failing if status is `disabled`
  while the interval is non-zero), and that `generatedAt`/`lastAttempt` is
  fresh within `interval + grace`. Default grace is
  `max(60, min(300, interval * 0.5))`; `starting` gets a separate startup grace
  (`UPDATER_HEALTH_START_GRACE`, default 900 s) and fails if stuck. Environment
  overrides: `UPDATER_HEALTH_GRACE`, `UPDATER_HEALTH_START_GRACE`,
  `HEALTHCHECK_URL`; CLI flags `--url`, `--status-file`, `--webroot`,
  `--interval`, `--grace`, `--start-grace`, `--proc-root`, `--timeout`,
  `--now`. With `UPDATE_INTERVAL=0`, `/healthz` is still required but updater
  process/freshness checks are skipped. The image exposes port `80`.
- `GET /api`, `/api/` and `/api/...` deliberately return **404** — there is no
  API and no server state.
- `GET /update-status.json` returns the update status as JSON with
  `Cache-Control: no-cache`; the file is written atomically by the container
  updater.
- HTML, JS, JSON, CSS and Markdown are served with `Cache-Control: no-cache`
  (ETag/304 remains possible) so data updates arrive safely without a
  rebuild. Text assets are gzip-compressed.
- Security headers: `X-Content-Type-Options`, `X-Frame-Options`,
  `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`,
  `Cross-Origin-Resource-Policy` and a restrictive CSP
  (`default-src 'self'; script-src 'self'; style-src 'self';
  img-src 'self' data:; …`). There are no inline scripts, event handlers or
  inline style elements/attributes; `grind.html` uses the external
  `grind-redirect.js`, and dynamic sizing uses CSSOM property assignments
  (`element.style.height`, `grid.style.gridTemplateColumns`, …) only, never
  `<style>`, `style=` attributes, `setAttribute("style")` or `cssText`. nginx
  reveals no version.
- **Dotfiles are denied before the extension regex:** server-level
  `location ~ /\.` returns 403 for `/.env`, `/.git/config`, `/.secret.js` and
  similar paths, even though `.secret.js` would also match the `.js` extension
  rule. The cached `location ^~ /icons/` block carries its own nested
  `location ~ /\. { deny all; }`, so `/icons/.env` and `/icons/.secret.js` also
  return 403 (the `^~` prefix otherwise stops sibling regex evaluation). Normal
  assets and `/README.md` still return 200; `AGENTS.md` is not in the image
  and returns 404.
- **Share links and request headers:** share links live in the URL fragment
  (`#s=…`), which browsers never send to the server as headers or request
  lines, so nginx keeps its default header buffers (no custom 128k buffer).
  Legacy v1–v3 links are handled client-side within the 256 KiB
  pre-decode cap (worst historical payload ~92 KiB still decodes) and new
  compact `4.` links stay under 8 KiB.
- The nginx **master** runs as root (port 80, worker setuid, volume handover
  and sticky webroot directory/output permissions); workers and the updater
  run as `nginx` (uid 101) via `su-exec`. Static site code stays root-owned in
  the root:nginx 1775 webroot and cannot be modified, renamed or deleted by
  the nginx user; only `grind-data.js`, `site-summary.js` and
  `update-status.json` are nginx-owned. The container has
  `no-new-privileges`, drops all capabilities and adds back only the
  seven listed above.
- The image is meant for HTTP. TLS/HTTPS terminates in an upstream reverse
  proxy; HSTS belongs there, not in this container.
- Publishing to GitHub Container Registry is done only by the CI `publish` job
  after both test jobs pass (default-branch pushes/dispatches and validated
  stable `vX.Y.Z` release tags; the workflow comment notes that protected
  tags/environments are repository settings). Local `docker build` images stay
  local (`warthunder-wiki:latest`) unless deliberately pushed; see
  [Pull the published image](#pull-the-published-image-github-container-registry)
  for tags and the one-time GHCR package visibility/login steps.

### Progress, export and import

The container stores **nothing** server-side. Ownership, research, targets,
profiles and settings live exclusively in the browser's `localStorage`. A
restart or a new container does not change progress; another browser, domain
or port has a separate store.

Backup and moving: **Profiles… → Export active profile** or **Export all
profiles** writes JSON; the import on the target device validates the file
(up to 16 MiB) and creates new profile(s), while a full backup restores the
saved profile list after confirmation. Clearing browser data, a private window
or a device change without an export means an empty stand.

### Data update and rebuild

In the container the scheduler updates `grind-data.js`, `site-summary.js`
**and** the name/BR catalogue itself; **no rebuild** is needed for that. The
browser loads the new files after a reload (no-cache/ETag), local progress
stays. The service worker serves navigation and data network-first, so the
next online reload uses the new stand; the offline/error cache keeps the last
loaded stand when offline or when the server answers 5xx (or a data file
answers 404). The old stand stays online when the run fails before the
served-file rename; a summary-only failure keeps the previous summary.

An image rebuild is only needed when code or runtime files change. Names/BRs/
ranks are built from the datamine on the first start, no shipped seed is
needed:

```bash
docker build -t warthunder-wiki:latest .          # or podman build --format docker ...
docker compose up -d --build                      # or podman-compose up -d --build
```

When using the published GHCR image, pulling a new image release replaces the
local rebuild: pull
`ghcr.io/re-ai101/warthunder-grind-calculator:latest` (or a release tag) and
recreate the container with the same four volumes (e.g.
`WARTHUNDER_IMAGE=ghcr.io/re-ai101/warthunder-grind-calculator:latest docker compose pull && WARTHUNDER_IMAGE=ghcr.io/re-ai101/warthunder-grind-calculator:latest docker compose up -d --no-build`).
The data updater still handles datamine changes inside the container without a
new image.

### Container test

```bash
tools/test_docker.sh
CONTAINER_ENGINE=podman tools/test_docker.sh
CLEAN_IMAGE=1 tools/test_docker.sh
SKIP_UNIT_TESTS=1 SKIP_BROWSER=1 tools/test_docker.sh
ALLOW_SKIP=1 tools/test_docker.sh
```

The script detects Docker or Podman (Podman builds with `--format docker`),
checks static configuration (pinned nginx base digest, no `# syntax=` Dockerfile
directive, `healthcheck.py` in Dockerfile/Compose, image title
`War Thunder Planner`, loopback Compose port `127.0.0.1:8080:80`, work-volume
mount, `/icons/` location, root-owned sticky 1775 webroot in Dockerfile,
`.dockerignore`/`.gitignore` parity for secrets, TLS key/certs and archives),
runs `node tools/test-tree.js`, `python3
tools/test_update_data.py` and `python3 tools/test_name_cache.py`, builds the
image, starts it on a free loopback port and checks pages/assets, `/api` 404,
cache/security headers, gzip, healthcheck, `nginx -t`, webroot ownership
(static files root-owned, only updater outputs nginx-owned) and that the nginx
user cannot modify/delete root-owned code, and that only runtime
files plus updater/inputs are in the image. Missing Node, Chromium or
`data/datamine` stop the run by default unless the section is deliberately
opted out with `SKIP_UNIT_TESTS=1`, `SKIP_BROWSER=1` or `ALLOW_SKIP=1`; without
`data/datamine`, `ALLOW_SKIP=1` runs only static/unit checks and skips the
container suite, and every skipped section is listed in the final summary. If
`data/datamine/` exists the fixture **is** that datamine stand
(`UPDATE_FIXTURE_FILE` points at a datamine directory, `UPDATE_INTERVAL=2`) —
the real updater runs in the container, **without network**. Checked are:

- the **first start** with fresh `warthunder-name-cache-test-*` and
  `warthunder-update-work-test-*` volumes: status `mode: first-seed`,
  `stateCommit`, a catalogue with ≥ 3,384 vehicles
  and ≥ 3,200 BRs, `state.catalogue.sha256` = the catalogue file, and a
  `site-summary.js` whose counts match `WT_META`;
- the **second scheduled run** with the same commit is a no-op
  (`reason: unchanged`, `[update] … datamine commit unchanged`, identical
  hashes of `grind-data.js` and catalogue);
- the **error path**: datamine file removed → status `error`, exit ≠ 0, the
  update loop logs `WARN: update_once.sh returned non-zero` without stopping,
  the old `grind-data.js` and old `site-summary.js` keep being served; after
  restoring, `ok` again;
- **host-side probes:** `docker/healthcheck.py` logic (fresh/stale status, dead
  updater loop, first-start grace, interval mismatch, `UPDATE_INTERVAL=0`, HTTP
  failure), entrypoint pending-work preservation vs. seeding an empty work dir
  as nginx plus English disabled status, refusal of unsafe symlinks in the
  webroot/work dir without following them and 1775 webroot permissions,
  `update_once.sh` structured `noop` and `align`
  (rebuilt identical data bytes), a failed mid-publish run exiting non-zero and
  the next run retrying only the pending publication, and recreation after a
  mid-publish failure where the durable work volume finishes only the summary;
- the container summary check derives **FORMAT_VERSION from
  `tools/update_grind_data.py`** instead of hardcoding it;
- an additional updater run with `--source-dir` in the container and the
  validation of its result (10 nations, 2,328 researchable, 1,056 extras,
  14 naval trees, 56 Sweden nodes — a solver/count pin);
- in-container webroot ownership protection (HTML/CSS/JS/service worker/
  manifest/icons root-owned and not group/other-writable; `grind-data.js`/
  `site-summary.js`/`update-status.json` nginx-owned; nginx cannot modify,
  delete or rename static code or icons);
- CSP/no-inline scripts or styles (`script-src 'self'`, `style-src 'self'`),
  the `grind.html` external redirect, `site-summary.js` matching the served
  data, dotfiles
  (`/.env`, `/.git/config`, `/.secret.js`, `/icons/.env`, `/icons/.secret.js`)
  returning 403, Compose `cap_drop`/`no-new-privileges` and `su-exec nginx`.

`UPDATE_INTERVAL=0` is checked as disabled in a second container. The
browser test's screenshots show the real datamine stand in this variant, not
the old `2099` fixture.

The Node/Python unit tests (including `test_name_cache.py`) run as well and —
when Chromium is available — a headless browser smoke test with screenshots in
the output folder (commonly `data/proof/`). The browser test also checks the
update badge/data date and that `grind.html` redirects to the tree. The
container and both test volumes are always removed; the image stays for
inspection unless `CLEAN_IMAGE=1` is set.

## Files

```
index.html        landing page; loads only i18n.js, site-summary.js, pwa.js and index.js
grind.html        redirect (meta refresh + link + external grind-redirect.js); no calculator
tree.html         research trees of all nations (loads grind-data.js, tree-core.js, tree.js)
i18n.js           the English dictionary (474 keys), t()/n()/timeOnly(), en-US numbers/timestamps, plural target paths; no language switch
pwa.js            PWA bootstrap: http(s)-only service-worker registration, offline banner, file:// guard
sw.js             service worker: versioned cache 2026-12-19.1, shell/data precache, network-first data/navigation/code assets (5xx/offline cache fallback for code, query-stripped keys), SWR icons, cache-write guards (same-origin basic non-redirected 200 non-206 expected-path matching Content-Type) and isolated cache.put failures
manifest.webmanifest  installable PWA manifest (standalone, dark theme, 192/512 + maskable icons)
icons/             local PNG icons: 192, 512, maskable 512, Apple touch 180 (+ SVG sources)
site-summary.js   generated window.WT_SUMMARY for the landing page (~253 B)
grind-redirect.js external location.replace("tree.html") fallback for grind.html (CSP-safe)
index.js          landing-page counts from WT_SUMMARY (en-US formatting)
style.css         dark palette, typography, shared components and `[hidden]` rule (plain CSS)
tree.css          research-tree layout (tree-switcher topbar, summary strip, filter bar, full-width board, default-collapsed extras column, tabbed Plan & details / mobile sheets, settings/help dialogs, scroll-anchoring-off grid), quiet cards, plan, gates, extras, global search
tree.js           tree UI, status cycle, view-only global search reveal, local search status/dim, start rank/quick start, undo (modal guard), persistence, profiles (duplicate display names/no raw ids/own-property checks/prototype-key rejection), import/export/restore (Set-based linear dedupe + known-ID cap), share link (Back restore, view reset), plan overlay
tree-core.js      sparse-DP solver (single and multi-target union, start rank), worklist prefix normalisation, DOM-free UI policy helpers (prototype-safe profile keys/lookup), spending derivation, plan card roles, share codec with encoder limits/legacy fallback + 256 KiB legacy pre-decode cap and null-prototype payload targets (also usable in Node)
grind-data.js     generated FORMAT 14 payload: window.WT_META + window.WT_TREES + window.WT_GRIND alias (383,772 bytes)
data/datamine/    local datamine cache (gitignored): units.csv, shop/wpcost/rank.blkx, state.json. The only name/BR/rank source; no catalogue is versioned
Dockerfile        nginx:1.30.8-alpine digest-pinned + python3/ca-certificates/su-exec, title War Thunder Planner, ARG APP_VERSION=2026-12-19.1, no unpinned syntax directive, root-owned static code in sticky root:nginx 1775 webroot with only updater outputs nginx-owned, plain CSS/JS runtime files, updater, EXPOSE 80, python3 healthcheck.py
nginx.conf        gzip, default header buffers (share links stay in the URL fragment), no-cache for HTML/JS/JSON/CSS/manifest/sw.js, 30d icons, security headers/CSP (script-src/style-src 'self' without unsafe-inline, worker-src/manifest-src), dotfile deny (also nested under /icons/), /healthz, /update-status.json, /api -> 404
docker-compose.yml  build, loopback port 127.0.0.1:8080:80, restart, UPDATE_INTERVAL, cap_drop ALL + 7 caps, no-new-privileges, four named volumes (work/cache/backups/name-cache), healthcheck.py
.dockerignore     keeps .git, most tools, caches, raw data, backups/proofs, secrets/env, TLS key/certs and archives out of the build context
.gitignore        mirrors the local secret/env/TLS key-cert and archive patterns excluded by .dockerignore
docker/entrypoint.sh  starts nginx (PID 1) and the update loop as nginx via su-exec; status starting/disabled; sets 1775 webroot and hands only updater outputs to nginx; runs probe/seed/status as nginx with symlink/non-regular checks; preserves pending work
docker/update_loop.sh  first run immediately, then every UPDATE_INTERVAL seconds, logs WARN and continues on failures
docker/update_once.sh  updater/fixture -> private mode-700 run dir/random temps/quoted argv -> staging -> update_sync validation -> structured noop/align/publish -> catalogue -> data -> state -> summary, status/logs; durable pending retry
docker/update_status.py  writes update-status.json atomically (status/mode/reason, generatedAt, commit, name/BR counters, message)
docker/update_sync.py  validates staged publication data (validate_trees_text), summary, catalogue and state; keeps data file, catalogue and state.json consistent (probe/check/validate/sync; refreshes size + semanticHash/summary metadata)
docker/healthcheck.py  stdlib liveness/freshness probe: nginx /healthz + update_loop.sh process + status interval/freshness (startup grace; skipped when UPDATE_INTERVAL=0)
.github/workflows/ci.yml  unit job (pinned datamine fixture + tools/run_tests.sh), browser job (headless Chromium smoke) and GHCR publish job (needs both; stable semver tag validation; SHA-pinned actions; persist-credentials false); container suite manual
tools/run_tests.sh          unified fast test entry (unit suites by default; --browser/--bench/--all; strict datamine default, explicit skips, summary)
tools/fetch_datamine.py     fetch/verify pinned 2026-12-09 datamine fixture (--check offline, --force, --target/WT_DATAMINE_DIR, pinned size/SHA-1/SHA-256); HTTPS-only fixed-host bounded redirect policy, Content-Length/excess checks, stat-before-read bounded local verification
tools/update_grind_data.py  GitHub download (fixed-host HTTPS, bounded redirect loop, API-only auth), commit check with previous...commit compare, first start, validation, output caps + control-char sanitising, diff per tree, summary, backup/retention, atomic write
tools/grind_build.py        parser/filter/validation for all 44 trees (exact gates, ranks I–IX, global unique IDs, name/ID/control-char and node-count caps), WT_META/WT_SUMMARY (no network)
tools/name_cache.py         name/BR/rank catalogue from datamine files (validation incl. ID/control-char checks, carry-over, streaming SHA-256, writing)
tools/build_name_cache.py   optional catalogue build outside the publication path (inspection, --seed-cache)
tools/test_update_data.py   115 tests for parser/validation invariants, extras, caps/control chars, updater CLI modes, first-seed conflicts, retries/auth/redirects/compare/carry-over, fetch-datamine hardening, publish contract, network mocks
tools/test_name_cache.py    46 tests for the catalogue, carry-over volume wins, fixture helper, first start/commit check, sync validation/metadata, error paths
tools/test-tree.js          Node checks (2111: solver/tree/share/extras/start/helpers/result hash/search/i18n/PWA/UI; --filter/--only/--help; timing overrides)
tools/bench_perf.js         reproducible structured Node benchmark (5 interleaved samples + warmup, validation, --json/--baseline/tolerance/min-delta)
tools/fixtures/grind-data-snapshot.js  frozen 55-node regression
tools/test_docker.sh        container build, static config (pinned base, no syntax directive, sticky webroot, ignore parity), host probes (healthcheck/entrypoint/symlinks/recreate), webroot ownership/tamper check, HTTP/header/healthcheck/PWA/update/summary/CSP/dotfile/browser test
tools/browser_smoke.mjs     headless Chromium smoke without npm dependencies (Chrome profiles under os.tmpdir with cleanup; --output proof dir)
tools/                      parser, build, CI/fixture and test scripts
```

`README.md` is copied into the image and served as `text/plain`; `AGENTS.md`
is a development instruction and is not part of the image (the live container
returns 404 for `/AGENTS.md`).

## Known limits

- The tree planner covers **Aviation, Ground (Army) and Helicopters** for all
  ten nations, plus **Bluewater and Coastal** for the seven naval nations
  (China, Sweden and Israel have no naval block). Helicopter trees start at
  rank V; their cross-line `reqAir` branches are planned as real
  prerequisites.
- BRs (RB) come from `economicRankHistorical` in `wpcost.blkx` (for aircraft
  additionally `economicRankTankHistorical` as a fallback); the same formula
  covers ground vehicles and ships. A vehicle without a datamine economic rank
  shows `—`. A name falls back to the raw ID only when `units.csv` has no
  `_shop` row and the catalogue has no name either; that fallback is accepted
  with a warning (three pinned vehicles).
- The name/BR catalogue in the volume is always the result of a complete
  datamine stand. If an old value survives (e.g. the BR of a vehicle that
  currently has no datamine source), it is marked `source: carry`.
- The publication is not one single atomic operation across webroot and
  volumes: the catalogue is written first, then the served `grind-data.js`,
  then `state.json`, then `site-summary.js`. A crash between those renames
  leaves a pending marker in the durable `/opt/warthunder/work` volume
  (`warthunder-update-work`): the next run, including after container
  recreation, retries only the publication of the staged files
  (`catalogue -> data -> state -> summary`, no rebuild), and a summary failure
  keeps the previous summary online.
- Some vehicles have several sensors/weapons; that is irrelevant for the tree
  planner because only name, rank, BR and costs are used.
- The container updater depends on the network: GitHub API errors, rate
  limits or invalid datamine data set the status to `error` but leave the last
  valid `grind-data.js` and `site-summary.js` online (after a failed first
  start that is the baked image stand and summary, which stay fully
  rendered). The next run tries again; `UPDATE_INTERVAL=0` disables it.
- The solver works on the shop line/segment model and normalises
  prerequisites prefix-closed. Cross-line `prereq` entries are planned as a
  forced prefix in the foreign line, so their costs are always included. The
  plans are validated for the 44 trees; the exact Sweden Aviation regression
  figures stay pinned.
- With several targets per tree the combined plan is the **union of the
  optimal single plans** with de-duplicated gates, not a global multi-target
  optimum. The union is always valid (prefix-closed, gates met) and counts
  every vehicle node exactly once; it can, however, theoretically be more
  expensive than a single multi-target solve. The per-target costs in the
  queue are single-plan costs and can count shared gate vehicles twice; the
  summary shows the combined costs.
- Import/export is limited to the UI data model: unknown vehicle IDs are
  ignored on import, target lists are cut to 16 per tree, and import files
  over 16 MiB are rejected. A full backup restores the saved profile list
  only after confirmation; additive imports create new profiles. The average
  match values and crew are global in `localStorage` and are only written
  with the export of the active profile.
- Progress lives only in the browser (`localStorage`) and is bound to the
  browser and origin. Without a JSON backup the stand is lost when browser
  data is cleared, the device changes or the domain differs. That is
  deliberate because the public site works without login and server.
