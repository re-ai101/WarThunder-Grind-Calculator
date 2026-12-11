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
# Run:    docker run --rm -p 8080:80 warthunder-wiki:latest
#
# Tailwind CSS + DaisyUI are compiled in a Node builder stage.  The generated
# assets/app.css is also checked in so the repository works from file://
# without a local build; the container always rebuilds it from the lockfile.
FROM docker.io/library/node:22-alpine AS css

WORKDIR /build
RUN corepack enable && corepack prepare pnpm@12.23.0 --activate

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

COPY tailwind.config.js input.css ./
COPY index.html tree.html grind.html tree.js index.js ./
RUN pnpm build

FROM docker.io/nginx:1.30.8-alpine

LABEL org.opencontainers.image.title="War Thunder Planer" \
      org.opencontainers.image.description="Static War Thunder research-tree and target planner (Aviation, Ground, Naval) with offline PWA support and a 24h datamine auto-updater (localStorage only)" \
      org.opencontainers.image.version="2026-12-11-pwa" \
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

# Built by the Node stage above; no node_modules or package files reach the
# runtime image.
COPY --from=css /build/assets/app.css /usr/share/nginx/html/assets/app.css

# Updater modules.  No name/BR catalogue is baked in: units.csv supplies every
# display name and wpcost.blkx the RB BR and the rank, so the first start
# builds the catalogue from the download.  The live catalogue, the datamine
# cache, the backups and the staged output are writable state:
# /opt/warthunder/data/cache/name_cache.json is a volume (warthunder-name-cache)
# so names/BRs survive container recreation without a rebuild.
COPY tools/update_grind_data.py tools/grind_build.py tools/name_cache.py /opt/warthunder/tools/
COPY docker/entrypoint.sh docker/update_loop.sh docker/update_once.sh \
     docker/update_status.py docker/update_sync.py /opt/warthunder/

RUN chmod 755 /opt/warthunder/entrypoint.sh \
        /opt/warthunder/update_loop.sh \
        /opt/warthunder/update_once.sh \
        /opt/warthunder/update_status.py \
        /opt/warthunder/update_sync.py \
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

# nginx:alpine includes BusyBox wget. The endpoint is served by nginx itself.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD wget -q -O /dev/null http://127.0.0.1/healthz || exit 1

# The entrypoint starts nginx in the foreground (PID 1) and the update loop in
# the background.  The webroot must be writable; docker-compose.yml no longer
# sets read_only for that reason.
ENTRYPOINT ["/opt/warthunder/entrypoint.sh"]
