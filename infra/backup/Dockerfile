# syntax=docker/dockerfile:1

FROM restic/restic:0.20.0@sha256:93999df80d4ac6cb148e82d2ef1fe6a81996f17ff535e772723538211b31555a AS restic

FROM alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
RUN apk add --no-cache sqlite tini tzdata ca-certificates \
 && addgroup -g 10001 jarvis \
 && adduser -D -u 10001 -G jarvis -h /home/jarvis -s /sbin/nologin jarvis \
 && mkdir -p /data /work /cache \
 && chown jarvis:jarvis /data /work /cache
COPY --from=restic /usr/bin/restic /usr/local/bin/restic
COPY common.sh /usr/local/bin/
COPY --chmod=755 backup.sh restore.sh schedule.sh table-counts.sh healthcheck.sh /usr/local/bin/
ENV TZ=America/Argentina/Buenos_Aires \
    DATA_DIR=/data \
    CACHE_DIR=/cache \
    RESTIC_CACHE_DIR=/cache/restic
USER jarvis
HEALTHCHECK --interval=5m --timeout=10s --start-period=10m --retries=1 CMD ["healthcheck.sh"]
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["schedule.sh"]
