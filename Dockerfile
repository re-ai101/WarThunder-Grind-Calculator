# syntax=docker/dockerfile:1
#
# Static War Thunder planner with an automatic datamine data update:
# nginx serves the landing page, research tree and grind calculator; python3
# refreshes grind-data.js on start and every UPDATE_INTERVAL seconds (default
# 86400, 0 disables it).  Progress stays in the browser; there is no
# application backend and no server-side user data.
#
# Build:  docker build -t warthunder-wiki:latest .
# Run:    docker run --rm -p 8080:80 warthunder-wiki:latest
#
# The nginx patch version is pinned for reproducible rebuilds. Only runtime
# assets, the two updater modules and the name cache are copied; raw datamine
# caches, backups, proofs and the other tools stay out.
FROM docker.io/nginx:1.30.8-alpine

LABEL org.opencontainers.image.title="War Thunder Planer" \
      org.opencontainers.image.description="Static War Thunder research-tree and grind planner with a 24h datamine auto-updater (localStorage only)" \
      org.opencontainers.image.version="2026-12-09-auto-update" \
      org.opencontainers.image.licenses="NOASSERTION"

# python3 runs the updater; ca-certificates is required for GitHub HTTPS.
# The base image's demo page is removed so the image contains only this site.
RUN apk add --no-cache python3 ca-certificates \
    && rm -rf /usr/share/nginx/html/*

COPY nginx.conf /etc/nginx/conf.d/default.conf

COPY index.html tree.html grind.html \
     style.css tree.css grind.css \
     tree.js tree-core.js grind.js \
     i18n.js boot-i18n.js index.js \
     grind-data.js README.md \
     /usr/share/nginx/html/

# Updater modules and their read-only name/BR cache.  The datamine cache,
# backups and the staged output live in writable /opt/warthunder directories.
COPY tools/update_grind_data.py tools/grind_build.py /opt/warthunder/tools/
COPY data/name_cache.json /opt/warthunder/data/
COPY docker/entrypoint.sh docker/update_loop.sh docker/update_once.sh docker/update_status.py \
     /opt/warthunder/

RUN chmod 755 /opt/warthunder/entrypoint.sh \
        /opt/warthunder/update_loop.sh \
        /opt/warthunder/update_once.sh \
        /opt/warthunder/update_status.py \
    && mkdir -p /opt/warthunder/work \
                /opt/warthunder/data/datamine \
                /opt/warthunder/data/backups \
    && cp /usr/share/nginx/html/grind-data.js /opt/warthunder/work/grind-data.js \
    && chmod 644 /opt/warthunder/work/grind-data.js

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
