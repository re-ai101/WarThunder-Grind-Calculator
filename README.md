# War Thunder Planner

A static, offline-first research-tree planner for **War Thunder**. It shows all
research trees, tracks vehicle ownership and targets, and calculates the RP
and SL remaining to reach each target. Everything runs in the browser: there
is no account, backend, database or API.

The data stand currently included in the repository is dated **2026-12-09**
and contains **44 research trees**, **10 nations**, **2,328 researchable
vehicles** and **1,056 premium, event or squadron vehicles**. Containers can
refresh this stand automatically from the War Thunder Datamine.

## What the planner does

- **All 44 trees** — Aviation, Ground (Army) and Helicopters for all 10
  nations, plus Bluewater and Coastal fleets for USA, Germany, USSR, Great
  Britain, Japan, Italy and France.
- **Targets and plans** — pin up to 16 targets per tree (128 per profile).
  Cards are marked as targets, target path or rank gates, and the plan lists
  the remaining vehicles and costs.
- **Optimisation** — minimise RP or SL, optionally include crew training, and
  choose a start rank to treat lower ranks as already completed.
- **Extras** — premium, event and squadron vehicles appear in a collapsible
  column inside the tree grid and in the Extras tab. They have no RP cost or
  prerequisites, can be marked as owned, count toward rank gates and can be
  chosen as direct targets.
- **Search** — filter the active tree locally, or use **Search all trees**
  (`Ctrl`/`Cmd`+`K`, or `/` outside a text field) to search by vehicle name,
  nation, type, rank, BR or line across all trees.
- **Profiles and backups** — manage several local profiles and export/import
  them as JSON; importing a name that already exists shows the differences
  first and lets you override that profile or create a new one.
- **Share links** — copy a link containing status, targets, objectives and
  start ranks without uploading anything.
- **Spending and match estimate** — view spent RP/SL across trees and estimate
  how many matches remain from entered average RP/SL earnings.
- **PWA and offline use** — on HTTPS or a loopback origin, the app shell and
  latest data are cached for offline use.
- **English only** — one language, with no language switch or language
  parameter.

## Run locally

Open `index.html` directly, or serve the project directory:

```bash
python3 -m http.server 8765
# open http://127.0.0.1:8765
```

No build step, package installation or server process is required.

### Pages

| Page | Purpose |
| --- | --- |
| `index.html` | Landing page with live counts from `site-summary.js` |
| `tree.html` | Research trees and the planner |
| `grind.html` | Redirect to `tree.html` for old bookmarks |

`index.html` loads only `i18n.js`, `site-summary.js`, `pwa.js` and `index.js`.
`tree.html` loads the full `grind-data.js` payload plus `tree-core.js`,
`tree.js` and the shared scripts.

### Using the planner

- Switch nations with the horizontal tab strip above the tree (the active nation
  has a blue underline). Click a tab or use `Left`/`Right`/`Home`/`End` on the
  focused tabs; choose the tree type with the **Type** select next to them. On
  narrow screens the tab strip scrolls horizontally.
- Click a researchable card to cycle **open → researched → purchased → open**.
  Right-click a card, press `P`, or use **Add target** to add or remove it from
  the target list. Click the pin on a card to do the same. The clicked card
  stays anchored at the same viewport position while tree rows re-equalize,
  including when the Extras column is open.
- Keyboard navigation on cards: arrow keys move, `Home`/`End` jump, `Enter`
  or `Space` changes ownership, `P` toggles the target and `Escape` leaves the
  grid.
- **Plan settings** contains optimisation (Min. RP / Min. SL), start rank,
  quick starts, the extras filter, crew training, **Copy link** and **Reset**.
- Below the tree, the **Plan** tabs show the detailed plan, rank gates,
  spending, extras and match estimate. Under 820 px these open as bottom
  sheets from the fixed **Plan / Settings** dock.
- **Undo** in the overview, or `Ctrl`/`Cmd`+`Z` outside a text field, restores
  the previous state (up to 20 steps).
- **Reset** clears ownership, targets, start rank and the local search for the
  active tree and turns crew training off.

Planning rules:

- A purchased vehicle costs 0 RP/SL; a researched vehicle has its RP paid but
  still needs the purchase SL; an open vehicle needs both.
- Rank gates count **purchased researchable vehicles plus owned extras of that
  rank**. Each owned extra contributes exactly one vehicle of its own rank.
  Extras without a rank, or in ranks without a gate, contribute nothing.
- Extra costs are shown as GE when known, otherwise as “Price unknown”.
  Extras serve as direct targets when selected; they never add RP path nodes.
- With several targets, the plan is the union of the optimal single-target
  plans, with shared vehicles and gates counted once. It is valid but is not
  necessarily a global multi-target optimum.
- Start rank marks every gate below it as completed. Only ranks below the
  highest open researchable target are selectable.

## Data and updates

### Data sources

Data is generated from the
[War Thunder Datamine](https://github.com/gszabi99/War-Thunder-Datamine):

| File | Used for |
| --- | --- |
| `shop.blkx` | Tree layout, costs, prerequisites and vehicle classification |
| `wpcost.blkx` | RB battle rating, rank and GE price data |
| `rank.blkx` | Rank-gate requirements (`needBuyToOpenNextInEra…`) |
| `units.csv` | Display names (`<vehicle-id>_shop`) |

RB battle rating uses `economicRankHistorical / 3 + 1` from `wpcost.blkx`.
`economicRankTankHistorical` is used only as an aircraft fallback when the air
value is missing. `economicRank` and `economicRankArcade`/`Simulation` are not
used as the RB BR.

Researchable vehicles are emitted in per-line `segments`. Vehicles outside the
researchable trees are classified as `premium`, `event` or `squadron` and
stored in `extras` with their `kind`, `priceType` and, when known, `price`.

No name/BR/rank catalogue is committed or packaged in the image.
`tools/name_cache.py` builds the complete catalogue from each datamine stand;
in a container it lives in the persistent catalogue volume.

Generated files:

- `grind-data.js` — payload format **14**, containing `window.WT_META`,
  `window.WT_TREES` and the compatibility alias `window.WT_GRIND`. Each tree
  carries its segments, extras, rank requirements and `targetDefault`. Lines
  are labelled uniformly `Line N`.
- `site-summary.js` — small `window.WT_SUMMARY` object with the landing-page
  counts, derived from the same metadata.

### Manual update and inspection

`tools/update_grind_data.py` uses only the Python standard library.

```bash
# Check whether a newer datamine commit changes anything (writes nothing)
python3 tools/update_grind_data.py --check

# Build and print the diff without writing
python3 tools/update_grind_data.py --dry-run

# Validate, back up and atomically publish data, summary and catalogue
python3 tools/update_grind_data.py --apply --summary-output site-summary.js

# Build from local datamine files instead of GitHub
python3 tools/update_grind_data.py --source-dir data/datamine --apply \
  --summary-output site-summary.js

# Rebuild even when the commit is unchanged
python3 tools/update_grind_data.py --apply --force

# Print the recorded updater state
python3 tools/update_grind_data.py --status
```

`--first-seed` is the container first-start mode and cannot be combined with
`--check`, `--dry-run` or `--status`. `--seed-cache` is an optional manual
starting point for catalogue recovery; the volume catalogue takes precedence.
`data/datamine/`, `data/cache/`, `data/backups/` and `data/proof/` are
gitignored.

Exit codes: `0` success/no changes, `1` pending changes from `--check` (or an
unexpected error), `2` usage error, `3` network/source/cache error, `4`
data/validation error, `5` backup/write error.

### Automatic updates in the container

The container runs an updater loop as the unprivileged `nginx` user:

- On a fresh volume, nginx immediately serves the baked `grind-data.js` stand
  while the updater builds a complete stand, summary and catalogue from the
  datamine.
- Every `UPDATE_INTERVAL` seconds, it checks the datamine commit. If the data,
  summary and catalogue already match, it downloads and writes nothing.
- On a new commit, it downloads the changed files, rebuilds and validates the
  data, summary and catalogue, creates backups and replaces files atomically
  in this order: **catalogue → `grind-data.js` → `state.json` →
  `site-summary.js`**.
- If an unchanged commit still needs a missing or stale summary repaired, the
  updater republishes only that summary after validating it against the
  served data.
- A failure before replacing `grind-data.js` leaves the previous stand online.
  Publication failures record `status: error` in `update-status.json` and keep
  the update loop running. A failed multi-file publication leaves a pending
  marker so a later run can retry the staged publication without rebuilding;
  summary-only repair is retried on the next check.
- The built-in healthcheck verifies nginx and updater freshness; when
  `UPDATE_INTERVAL=0`, automatic updates are disabled and only nginx is
  checked.

Configuration:

| Variable | Default | Purpose |
| --- | --- | --- |
| `UPDATE_INTERVAL` | `86400` | Seconds between datamine checks; `0` disables updates |
| `UPDATE_BACKUP_RETENTION` | `10` | Backups kept per file type; `0` keeps all |
| `GITHUB_TOKEN` | empty | Optional token to raise GitHub API limits; sent only to HTTPS `api.github.com` |

Persistent volumes:

| Volume | Container path | Contents |
| --- | --- | --- |
| `warthunder-update-work` | `/opt/warthunder/work` | Staged publication and pending-retry marker |
| `warthunder-update-cache` | `/opt/warthunder/data/datamine` | Datamine download cache and `state.json` |
| `warthunder-update-backups` | `/opt/warthunder/data/backups` | Timestamped data, summary and catalogue backups |
| `warthunder-name-cache` | `/opt/warthunder/data/cache` | Name, BR and rank catalogue |

Names, BRs, ranks and costs update without rebuilding the image. Changes to
application code, CSS or other runtime assets require a rebuild.

The updater only makes HTTPS requests to `api.github.com` and
`raw.githubusercontent.com`, validates URLs and redirects explicitly, closes
response bodies and limits downloaded file sizes. In the container,
`update-status.json` records the current updater state and data date.

## Progress, profiles and sharing

Progress is stored only in the browser's `localStorage`:

- `wt-tree-profiles-v1` stores profiles and their payloads.
- `wt-tree-profile-v1` stores the active profile id.
- `wt-tree-estimate-v1` stores the match-estimate inputs.
- A legacy `wt-tree-v1` state is migrated into the `default` profile.

Clearing site data, using a private window, changing origin/port or switching
devices starts with an empty store unless a backup is imported. The app never
uploads progress, targets or profiles.

### Profiles and import/export

- The `default` profile always exists and cannot be deleted. Up to 50
  non-scratch profiles are supported.
- Profile names are trimmed, 1–64 characters, and cannot contain control
  characters. Duplicate display names receive numeric suffixes; prototype-chain
  keys are rejected or removed.
- **Export active profile** downloads a `wt-tree-profile` JSON file. **Export
  all profiles** downloads a full `wt-tree-profiles` backup, excluding scratch
  share views.
- Imports are validated as JSON without code execution, limited to 16 MiB,
  and written atomically. A single-profile import whose name matches an
  existing local profile (case-insensitive, including `default`, excluding
  scratch share views) opens a comparison panel first: counts, changed
  vehicles by name and target/objective/start-rank/crew/estimate differences.
  Choose **Override** (replaces only that profile's payload, keeps its
  id/name/`default` status, works at the 50-profile limit), **Create new
  profile** (suffixes the name, original untouched) or **Cancel**. Other
  additive imports create new profiles with conflict suffixes; a full backup
  replaces the profile store only after confirmation.
- Unknown vehicle IDs are ignored, IDs are de-duplicated and capped, and
  target lists are limited to 16 per tree and 128 overall.

### Share links

- Copying a link encodes status, per-tree target lists, objectives and start
  ranks in the URL fragment (`#s=…`), which is never sent to the server.
- New links use compact format `4.`; older v1–v3 links remain readable.
- Opening a share link displays it in a separate **Shared link** scratch
  profile so the active local profile is not overwritten. Copying a link
  restores the base URL so a reload stays on the local profile.
- Removing the share hash, using browser Back or loading an invalid hash while
  viewing a share restores the stored local profile. Loading another
  profile/share resets local search and extras filter state.

### Storage status

The header badge starts as **Checking storage…** and shows **Saved locally**
after successful writes. If a write fails because storage is unavailable,
blocked or full, it switches to a storage error with a **Not saved** toast;
a later successful write restores **Saved locally**. The badge never claims
success for a failed write.

## PWA and offline use

`pwa.js` activates `manifest.webmanifest` and attempts to register `sw.js` on
HTTP(S) origins; browsers enable the service worker on HTTPS or loopback
origins. The manifest uses `start_url: "./tree.html"`, `scope: "./"`,
`display: "standalone"`, background/theme colour `#1d232a`, and local icons
(192×192, 512×512, 512×512 maskable and 180×180 Apple touch icon).

On `file://`, neither the manifest nor the service worker is activated.

Service worker behavior (`sw.js`, cache `wt-pwa-2026-12-28.1`):

- Precaches the app shell, icons and current `grind-data.js`/`site-summary.js`.
- **Navigation, data and JS/CSS/manifest assets:** network-first. Cached
  navigation/data is used offline or for server/5xx errors (and data 404s);
  cached code is used offline or for 5xx errors while 4xx passes through.
  Code-asset cache keys strip query strings so versioned requests match the
  precached shell.
- **Icons and other static assets:** stale-while-revalidate.
- Caches only complete, same-origin, non-redirected status-200 responses with
  matching Content-Type and path. Cache-write failures never break the network
  response.
- Deletes old `wt-pwa-*` caches and activates with `skipWaiting()` and
  `clients.claim()` without forcing a reload.

The current runtime asset version is `2026-12-28.1`. When changing runtime
assets, update the `?v=…` queries in the HTML files together with
`CACHE_VERSION` in `sw.js` and `APP_VERSION` in `Dockerfile`.

## Docker / Podman

The image is based on digest-pinned `nginx:1.30.8-alpine` and adds `python3`,
`ca-certificates` and `su-exec`; `APP_VERSION` is `2026-12-28.1`. It contains
the static site, PWA files, icons, `README.md` and the updater modules.
`AGENTS.md` is not included.

The nginx master starts as root for port 80, worker privilege drop and volume
handover. Workers and the updater run as `nginx` via `su-exec`. Static code
files stay root-owned in a sticky (`1775`) webroot; only updater outputs
(`grind-data.js`, `site-summary.js`, `update-status.json`) are owned by nginx.

### Compose

```bash
docker compose up -d --build
# or with Podman:
podman-compose up -d --build
```

Open <http://127.0.0.1:8080>. Stop with:

```bash
docker compose down
# or: podman-compose down
```

The Compose service binds only `127.0.0.1:8080:80`, sets
`restart: unless-stopped`, drops all capabilities and adds back only `CHOWN`,
`DAC_OVERRIDE`, `FOWNER`, `KILL`, `NET_BIND_SERVICE`, `SETGID` and `SETUID`,
enables `no-new-privileges`, configures the healthcheck, passes
`UPDATE_INTERVAL`, `UPDATE_BACKUP_RETENTION` and `GITHUB_TOKEN`, and mounts all
four named volumes from the table above.

Do not add `read_only` to the service; the updater must be able to replace
files in the webroot atomically.

### Build and run

Docker:

```bash
docker build -t warthunder-wiki:latest .

docker run --rm -d --name warthunder-wiki -p 127.0.0.1:8080:80 \
  --cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER \
  --cap-add KILL --cap-add NET_BIND_SERVICE --cap-add SETGID --cap-add SETUID \
  --security-opt no-new-privileges:true \
  -e UPDATE_INTERVAL=86400 \
  -v warthunder-update-work:/opt/warthunder/work \
  -v warthunder-update-cache:/opt/warthunder/data/datamine \
  -v warthunder-update-backups:/opt/warthunder/data/backups \
  -v warthunder-name-cache:/opt/warthunder/data/cache \
  warthunder-wiki:latest
```

With Podman, use `podman build --format docker -t warthunder-wiki:latest .`
to keep the image `HEALTHCHECK`, then replace `docker` with `podman` in the
`run` command above.

Logs:

```bash
docker logs -f warthunder-wiki
# or: podman logs -f warthunder-wiki
```

### Served endpoints and headers

- `/` — landing page
- `/tree.html` — planner
- `/grind.html` — redirect to `tree.html`
- `/healthz` — `200 ok`
- `/update-status.json` — updater status and data date
- `/api` and `/api/*` — `404`; there is no API
- `/README.md` — served as `text/plain`
- Dotfiles, including under `/icons/`, are denied with `403`

Nginx enables gzip for text assets, applies security headers and a strict CSP
(`script-src 'self'`, `style-src 'self'`, and so on), sends `no-cache` for
HTML/JS/CSS/JSON/README/status/manifest/service-worker files, and caches icons
for 30 days. Put TLS termination in a reverse proxy in front of the container.

The image healthcheck (`docker/healthcheck.py`) calls `/healthz` and, unless
`UPDATE_INTERVAL=0`, verifies that `update_loop.sh` is running and that
`update-status.json` matches the configured interval and is fresh.

### Published image

GitHub Actions runs unit tests and a headless Chromium smoke test in separate
jobs. After both pass, the `publish` job builds `linux/amd64` and `linux/arm64`
images and pushes them to
`ghcr.io/re-ai101/warthunder-grind-calculator` for default-branch pushes,
stable `vMAJOR.MINOR.PATCH` release tags and manual workflow runs from either.
Other `v*` tags and pull requests do not publish.

Published tags include `latest`, the release tag (`v0.3.0`), the tag without
`v` (`0.3.0`), `major.minor` (`0.3`) and `sha-<short>`:

```bash
docker pull ghcr.io/re-ai101/warthunder-grind-calculator:latest
docker pull ghcr.io/re-ai101/warthunder-grind-calculator:v0.3.0
```

Use a pulled image with Compose:

```bash
WARTHUNDER_IMAGE=ghcr.io/re-ai101/warthunder-grind-calculator:latest \
  docker compose up -d --no-build
```

GHCR packages are private by default. Make the package public once in GitHub
package settings, or log in with a token carrying `read:packages`:

```bash
echo "$GHCR_TOKEN" | docker login ghcr.io -u re-ai101 --password-stdin
```

To publish a release from `master`:

```bash
git tag v0.3.0
git push origin master v0.3.0
```

## Static hosting

Upload the runtime files to any static host (GitHub Pages, Netlify, Cloudflare
Pages or your own web server):

`index.html`, `tree.html`, `grind.html`, `style.css`, `tree.css`, `i18n.js`,
`index.js`, `tree.js`, `tree-core.js`, `grind-redirect.js`, `grind-data.js`,
`site-summary.js`, `pwa.js`, `sw.js`, `manifest.webmanifest` and `icons/`.

No build command is needed. Do not publish `data/`, `tools/`, tests or
container files. To refresh data before deploying, run
`python3 tools/update_grind_data.py --apply --summary-output site-summary.js`
and publish the regenerated `grind-data.js` and `site-summary.js`.

On a static host, `tree.js` requests `update-status.json` once. A 404 is
treated as “no updater status”, so the page keeps showing the data date from
the data payload. The request may still appear as a 404 in browser devtools.

## Project layout

| Path | Purpose |
| --- | --- |
| `index.html`, `index.js` | Landing page and counts from `WT_SUMMARY` |
| `tree.html`, `tree.js` | Planner UI, profiles, sharing, search and rendering |
| `tree-core.js` | DOM-free solver, status normalisation, spending, search and share codec |
| `grind.html`, `grind-redirect.js` | Redirect for old `grind.html` bookmarks |
| `style.css`, `tree.css` | Shared dark theme/components and tree-specific responsive layout |
| `i18n.js` | English dictionary, `t()`, en-US number/price/date helpers |
| `grind-data.js`, `site-summary.js` | Generated data payload and landing-page summary |
| `pwa.js`, `sw.js`, `manifest.webmanifest`, `icons/` | PWA bootstrap, service worker, manifest and local icons |
| `tools/update_grind_data.py` | Datamine download, comparison, validation and publication CLI |
| `tools/grind_build.py` | Parsing, tree construction and validation |
| `tools/name_cache.py` | Name/BR/rank catalogue building and validation |
| `tools/fetch_datamine.py` | Fetch/verify the pinned 2026-12-09 datamine test fixture |
| `tools/build_name_cache.py` | Standalone catalogue inspection/build helper |
| `docker/` | Entrypoint, updater loop/once/sync/status and healthcheck |
| `Dockerfile`, `nginx.conf`, `docker-compose.yml` | Container build, nginx config and Compose service |
| `tools/test-tree.js`, `tools/test_update_data.py`, `tools/test_name_cache.py` | Unit suites |
| `tools/browser_smoke.mjs` | Headless Chromium smoke test |
| `tools/bench_perf.js` | Reproducible solver/search benchmark |
| `tools/run_tests.sh` | Unified unit/browser/benchmark runner |
| `tools/test_docker.sh` | Manual container build and integration test |

The solver in `tree-core.js` uses a sparse layered dynamic program over
reachable rank-count states, with a result cache keyed by normalised status,
target, objective and start rank.

## Testing

Fetch the pinned 2026-12-09 datamine fixture once before data-backed tests:

```bash
python3 tools/fetch_datamine.py
```

The fixture is stored in `data/datamine/` (gitignored). The fetch script
verifies pinned sizes, Git blob SHA-1 and SHA-256, and does not overwrite a
mismatched fixture without `--force`. It makes no network request when the
files already match.

Run all unit suites, or add browser checks and benchmarks:

```bash
tools/run_tests.sh              # Node + Python unit suites
tools/run_tests.sh --browser    # also run Chromium smoke test
tools/run_tests.sh --bench      # also run performance benchmark
tools/run_tests.sh --all        # unit suites + browser + benchmark
```

Individual commands:

```bash
node tools/test-tree.js
node tools/test-tree.js --filter pwa     # run matching checks only
python3 tools/test_update_data.py
python3 tools/test_name_cache.py
node tools/bench_perf.js
```

`tools/run_tests.sh` requires the datamine fixture by default
(`WT_REQUIRE_DATAMINE=1`), stops on any failure and prints a summary. Relevant
environment variables include `WT_DATAMINE_DIR`, `WT_REQUIRE_DATAMINE=0`,
`CHROME`, `BROWSER_OUT`, `SKIP_UNIT_TESTS=1`, `SKIP_BROWSER=1`,
`SKIP_BENCH=1` and `VERBOSE=1`. Browser tests need Chromium or Chrome.

Browser smoke includes tree scroll-stability and row-reflow anchoring checks
(real mouse clicks and keyboard Enter keep the focused card at its viewport
position, with the Extras column open or collapsed).

The container suite is manual and requires Docker or Podman, Node, Chromium
and the datamine fixture:

```bash
tools/test_docker.sh
CONTAINER_ENGINE=podman tools/test_docker.sh
CLEAN_IMAGE=1 tools/test_docker.sh
SKIP_UNIT_TESTS=1 SKIP_BROWSER=1 tools/test_docker.sh
```

It builds the image, runs HTTP/header/healthcheck/ownership checks, tests
first start, a no-op run and failure recovery offline using the fixture, and
runs the unit and browser suites.

CI runs the unit suites and browser smoke in separate jobs; the GHCR publish
job waits for both.

## Notes and limitations

- Progress is local to one browser and origin. Export a JSON backup before
  clearing browser data or moving to another device.
- A vehicle with no matching `units.csv` name falls back to its raw ID; one
  without usable BR data shows `—`.
- Multi-target plans are unions of optimal single-target plans, not a global
  multi-target optimum.
- Publication updates several files atomically one by one, not as one
  filesystem transaction. Pending markers allow incomplete publications to be
  retried.
- A static deployment has no background updater; data files must be refreshed
  manually.

## Attribution and licence

Vehicle data and costs come from
[gszabi99/War-Thunder-Datamine](https://github.com/gszabi99/War-Thunder-Datamine).
War Thunder and related trademarks are property of Gaijin Entertainment. This
is an independent fan project and is not affiliated with, sponsored by or
endorsed by Gaijin Entertainment. In-game figures are authoritative.

No licence file is currently included in this repository. Third-party data
remains subject to its upstream source conditions.
