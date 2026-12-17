# syntax=docker/dockerfile:1
#
# Static War Thunder planner with an automatic datamine data update:
# nginx serves the landing page and the research tree (the only calculator;
# grind.html is a small redirect to it); python3 rebuilds grind-data.js and
# the name/BR/rank catalogue on start and checks the datamine commit every
# UPDATE_INTERVAL seconds (default 86400, 0 disables it). Progress stays in
# the browser; there is no application backend and no server-side user data.
#
# Build:  docker build -t warthunder-wiki:latest .
# Run:    docker run --rm -p 127.0.0.1:8080:80 warthunder-wiki:latest
#         (see README.md / docker-compose.yml for the hardened run flags and
#         the persistent volumes)
#
# The interface is plain HTML/CSS: style.css (palette, shared components) and
# tree.css (research grid, cards, plan, extras, global search) are served
# directly. There is no CSS build step and no Node/pnpm in the image.
#
# The base image is pinned to the multi-arch nginx 1.30.8-alpine index digest
# so a rebuild cannot silently pick up a different runtime. APK package patch
# versions follow the Alpine repositories (pinning them would break builds as
# soon as old package revisions leave the mirror).
FROM docker.io/nginx:1.30.8-alpine@sha256:8eb04fe3b385090e9aa02961f77398ad09b6bf33ab07f6669a5bb7acce22c0d3

ARG APP_VERSION=2026-12-17.1

LABEL org.opencontainers.image.title="War Thunder Planner" \
      org.opencontainers.image.description="Static War Thunder research-tree and target planner (Aviation, Ground, Naval, Helicopters) with offline PWA support and a 24h datamine auto-updater (localStorage only)" \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.licenses="NOASSERTION"

# python3 runs the updater; ca-certificates is required for GitHub HTTPS.
# su-exec drops the updater to the unprivileged nginx user while the nginx
# master keeps the privileges it needs for port 80 and worker setuid.
# The base image's demo page is removed so the image contains only this site.
RUN apk add --no-cache python3 ca-certificates su-exec \
    && rm -rf /usr/share/nginx/html/*

COPY nginx.conf /etc/nginx/conf.d/default.conf

COPY index.html tree.html grind.html \
     style.css tree.css \
     tree.js tree-core.js \
     i18n.js index.js grind-redirect.js pwa.js \
     grind-data.js site-summary.js README.md \
     manifest.webmanifest sw.js \
     /usr/share/nginx/html/
COPY icons/ /usr/share/nginx/html/icons/

# Updater modules.  No name/BR catalogue is baked in: units.csv supplies every
# display name and wpcost.blkx the RB BR and the rank, so the first start
# builds the catalogue from the download.  The live catalogue, the datamine
# cache, the backups and the staged output (work, including the pending
# publication marker) are writable volumes; /opt/warthunder/work is mounted as
# warthunder-update-work so a failed publication can finish after recreation,
# and /opt/warthunder/data/cache/name_cache.json (warthunder-name-cache)
# keeps names/BRs across recreation without a rebuild.
COPY tools/update_grind_data.py tools/grind_build.py tools/name_cache.py /opt/warthunder/tools/
COPY docker/entrypoint.sh docker/update_loop.sh docker/update_once.sh \
     docker/update_status.py docker/update_sync.py docker/healthcheck.py \
     /opt/warthunder/

RUN chmod 755 /opt/warthunder/entrypoint.sh \
        /opt/warthunder/update_loop.sh \
        /opt/warthunder/update_once.sh \
        /opt/warthunder/update_status.py \
        /opt/warthunder/update_sync.py \
        /opt/warthunder/healthcheck.py \
    && mkdir -p /opt/warthunder/work \
                /opt/warthunder/data/datamine \
                /opt/warthunder/data/backups \
                /opt/warthunder/data/cache \
    && cp /usr/share/nginx/html/grind-data.js /opt/warthunder/work/grind-data.js \
    && chmod 644 /opt/warthunder/work/grind-data.js \
    && chown -R nginx:nginx /usr/share/nginx/html /opt/warthunder/work /opt/warthunder/data

ENV UPDATE_INTERVAL=86400 \
    UPDATE_BACKUP_RETENTION=10 \
    PYTHONDONTWRITEBYTECODE=1

WORKDIR /opt/warthunder

EXPOSE 80

# Probes nginx /healthz and verifies that the background update loop is alive
# and has reported a fresh status within UPDATE_INTERVAL (no freshness check
# when UPDATE_INTERVAL=0).  Python3 is already in the image.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python3 /opt/warthunder/healthcheck.py || exit 1

# The entrypoint starts nginx in the foreground (PID 1) and the update loop in
# the background.  The webroot must be writable; docker-compose.yml no longer
# sets read_only for that reason.
ENTRYPOINT ["/opt/warthunder/entrypoint.sh"]
