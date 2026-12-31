# syntax=docker/dockerfile:1

FROM node:24.24.0-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7 AS build
ENV PNPM_HOME=/pnpm \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    CI=true
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ git \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack enable && corepack install
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm fetch --frozen-lockfile
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm install --frozen-lockfile --offline
RUN pnpm -r build \
 && mkdir -p apps/web/dist
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm --filter @jarvis/server deploy --prod --legacy /out

FROM build AS check
RUN pnpm lint && pnpm typecheck && pnpm test

FROM node:24.24.0-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7 AS media-tools
ADD --checksum=sha256:cc4a3aa98fb438a1dac04a6fb006fe57acbeed00fc12db9ec84e3036dbbe6ccb \
  https://github.com/yt-dlp/yt-dlp/releases/download/2026.11.23/yt-dlp_linux.zip /tmp/yt-dlp.zip
RUN apt-get update \
 && apt-get install -y --no-install-recommends unzip \
 && unzip -q /tmp/yt-dlp.zip -d /opt/yt-dlp \
 && chmod -R a+rX /opt/yt-dlp \
 && chmod 755 /opt/yt-dlp/yt-dlp_linux
ADD --checksum=sha256:e88c1d090740373fc606c1bafd81d9a5eadc642cce5667616e20e9d7a444f51c \
  https://github.com/windtf/wireproxy/releases/download/v1.1.3/wireproxy_linux_amd64.tar.gz /tmp/wireproxy.tar.gz
RUN mkdir -p /opt/wireproxy && tar -xzf /tmp/wireproxy.tar.gz -C /opt/wireproxy wireproxy && chmod 755 /opt/wireproxy/wireproxy

FROM node:24.24.0-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7 AS typst
ADD --checksum=sha256:a6d077d0a95eed5a2eba715b2dae06be954f624ccbf85758a03f389ded33118c \
  https://github.com/typst/typst/releases/download/v0.15.1/typst-x86_64-unknown-linux-musl.tar.xz /tmp/typst.tar.xz
RUN apt-get update \
 && apt-get install -y --no-install-recommends xz-utils \
 && mkdir -p /opt/typst \
 && tar -xJf /tmp/typst.tar.xz --strip-components=1 -C /opt/typst typst-x86_64-unknown-linux-musl/typst \
 && chmod 755 /opt/typst/typst

FROM node:24.24.0-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7 AS antigravity-cli
ADD --checksum=sha256:65bbc9ed7e880eece4a7ff8a81c16fd7f469010384080708a531cf3f1fe1520e \
  https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24-5270640559783936/linux-x64/cli_linux_x64.tar.gz /tmp/agy.tar.gz
RUN mkdir -p /opt/agy \
 && tar -xzf /tmp/agy.tar.gz -C /opt/agy antigravity \
 && mv /opt/agy/antigravity /opt/agy/agy \
 && chmod 755 /opt/agy/agy

FROM node:24.24.0-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7 AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends tini ca-certificates ffmpeg poppler-utils git \
 && rm -rf /var/lib/apt/lists/* \
 && npm install --global --no-fund --no-audit @openai/codex@0.173.0 \
 && groupadd --gid 10001 jarvis \
 && useradd --uid 10001 --gid jarvis --create-home --home-dir /home/jarvis --shell /usr/sbin/nologin jarvis \
 && mkdir -p /data/codex-chat /work /codex-home /codex-bridge /antigravity-home \
 && chown jarvis:jarvis /data /data/codex-chat /work /codex-home /codex-bridge /antigravity-home
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    DATA_DIR=/data \
    CLAUDE_CONFIG_DIR=/data/claude \
    CLAUDE_USAGE_CONFIG_DIR=/data/claude-usage \
    CODEX_HOME=/codex-home \
    CODEX_BINARY=/usr/local/bin/codex \
    ANTIGRAVITY_HOME=/antigravity-home \
    ANTIGRAVITY_BINARY=/usr/local/bin/agy \
    ASSISTANT_DIR=/app/assistant \
    WEB_DIST_DIR=/app/web \
    EXTENSION_DIR=/app/extensions \
    YTDLP_BIN=/opt/yt-dlp/yt-dlp_linux \
    HOME=/home/jarvis
WORKDIR /app
COPY --from=media-tools /opt/yt-dlp /opt/yt-dlp
COPY --from=antigravity-cli /opt/agy/agy /usr/local/bin/agy
COPY --from=typst /opt/typst/typst /usr/local/bin/typst
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /src/apps/server/dist ./dist
COPY --from=build /src/apps/server/design-assets ./design-assets
COPY --from=build /src/apps/web/dist ./web
COPY --from=build /src/apps/extension-jarvis ./extensions/jarvis
COPY --from=build /src/apps/extension-reuniones ./extensions/reuniones
COPY assistant/CLAUDE.md assistant/loren.example.md ./assistant/
COPY infra/scripts/verify-claude-sdk.mjs ./scripts/
USER jarvis
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/healthz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js"]

FROM runtime AS video
USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends libnss3 libdbus-1-3 libatk1.0-0t64 libatk-bridge2.0-0t64 libgbm1 libasound2t64 libxrandr2 libxkbcommon0 libxfixes3 libxcomposite1 libxdamage1 libpango-1.0-0 libcairo2 libcups2t64 fonts-noto-color-emoji fonts-dejavu-core fonts-inter python3 python3-venv \
 && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/editor \
 && /opt/editor/bin/pip install --no-cache-dir opencv-python-headless==4.14.0.94 numpy==2.4.6
ADD --checksum=sha256:8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4 \
    https://github.com/opencv/opencv_zoo/raw/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet/face_detection_yunet_2023mar.onnx \
    /app/editor/face_detection_yunet_2023mar.onnx
COPY infra/editor/faces.py infra/editor/motion.py /app/editor/
RUN chmod 644 /app/editor/face_detection_yunet_2023mar.onnx /app/editor/faces.py /app/editor/motion.py
RUN node -e "import('@remotion/renderer').then((renderer) => renderer.ensureBrowser())"
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
RUN node node_modules/playwright-core/cli.js install --with-deps webkit \
 && rm -rf /var/lib/apt/lists/* \
 && chmod -R a+rX /opt/playwright
COPY --from=build /src/packages/video/dist/bundle ./video-bundle
COPY infra/scripts/verify-video-render.mjs ./scripts/
ENV VIDEO_BUNDLE_DIR=/app/video-bundle \
    VIDEO_HEARTBEAT_FILE=/tmp/video-heartbeat \
    PATH=/opt/editor/bin:$PATH
USER jarvis
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "const t=Number(require('fs').readFileSync(process.env.VIDEO_HEARTBEAT_FILE,'utf8'));process.exit(Date.now()-t<120000?0:1)"]
CMD ["node", "dist/video-worker.js"]

FROM runtime AS agent-runner
USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends git bubblewrap socat chromium fonts-liberation \
 && rm -rf /var/lib/apt/lists/* \
 && npm install --global --no-fund --no-audit pnpm@10.34.5 \
 && printf '#!/bin/sh\nexec node /app/dist/browser/browse-cli.js "$@"\n' > /usr/local/bin/jbrowse \
 && chmod 755 /usr/local/bin/jbrowse
ENV BROWSER_EXECUTABLE=/usr/bin/chromium \
    WORK_DIR=/work \
    AGENT_HEARTBEAT_FILE=/tmp/agent-runner-heartbeat
USER jarvis
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "const t=Number(require('fs').readFileSync(process.env.AGENT_HEARTBEAT_FILE,'utf8'));process.exit(Date.now()-t<60000?0:1)"]
CMD ["node", "dist/agent-runner.js"]

FROM node:24.24.0-trixie-slim@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7 AS warp
COPY --from=media-tools /opt/wireproxy/wireproxy /wireproxy
COPY --from=runtime /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
ADD --checksum=sha256:4fb7a136aa470ece11d17949c7db07b040ec9c604742dc8680bcf1889f85d0c8 --chmod=755 \
  https://github.com/ViRb3/wgcf/releases/download/v2.3.1/wgcf_2.3.1_linux_amd64 /wgcf
COPY --from=build /src/apps/server/dist/warp-main.js /warp/warp-main.mjs
USER 65532:65532
EXPOSE 40000 40001
ENTRYPOINT ["node", "/warp/warp-main.mjs"]
