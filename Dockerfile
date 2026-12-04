# Demo deployment image (DEMO_MODE=1): serves the app from source with bun —
# NODE_ENV=production makes Bun.serve pre-bundle the frontend, and the
# checked-in demo-data snapshot rides along as the (read-only) demo dataset.
# The working copies live under /tmp and reset on every page load, so the
# container needs no volume and holds no durable state.
#
# The server binds loopback unless told otherwise; the container must answer
# on its public interface, under whatever domain the platform assigns, so it
# opens both up (src/server/requestGuard.ts). The cross-origin and body-type
# checks still apply.
FROM oven/bun:1.4-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643

# tini runs as process 1 (see ENTRYPOINT).
RUN apt-get update \
  && apt-get install -y --no-install-recommends tini \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json bun.lock ./
# --production skips devDependencies (electron and friends stay out).
RUN bun install --frozen-lockfile --production

COPY src ./src
# The What's new page bundles CHANGELOG.md (src/frontend/WhatsNewPage.tsx imports ../../CHANGELOG.md).
COPY CHANGELOG.md ./
# src/index.html links the favicon as ../build/icon.svg; without it the
# frontend bundle fails and the page is served empty.
COPY build/icon.svg ./build/icon.svg
COPY demo-data ./demo-data

ENV NODE_ENV=production \
    DEMO_MODE=1 \
    SPECDRIVEN_ROOT=/tmp/specdriven-demo \
    SPECDRIVEN_LOG_FILE=0 \
    SPECDRIVEN_HOST=0.0.0.0 \
    SPECDRIVEN_ALLOWED_HOSTS=* \
    PORT=3000

USER bun
EXPOSE 3000

# tini as process 1 collects orphaned processes, which bun leaves as zombies
# (Dockerfile.hosted says more).
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["bun", "src/index.ts"]
