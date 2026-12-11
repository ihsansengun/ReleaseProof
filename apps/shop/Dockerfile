# The public test shop, as deployed to Fly.io (see DEPLOY.md). Built from the repository root:
#
#   docker build --file apps/shop/Dockerfile --tag releaseproof-testshop .
#
# Production mode, never test mode: the test fixtures under /api/test answer 404. The database is a fresh SQLite file,
# made and seeded each time the server starts, on the machine's own disk, which is thrown away when it stops. Faults
# are switched on at run time with SHOP_PLANTED_FAULTS (FAULTS.md, which is not copied into the image).

# Node 22.23.5 on Debian bookworm, pinned by digest.
ARG NODE_IMAGE=node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

FROM ${NODE_IMAGE} AS build
WORKDIR /repo
ENV NEXT_TELEMETRY_DISABLED=1
# The lockfile is the repository's; only the shop's packages are installed, and no install script runs.
COPY package.json package-lock.json ./
COPY packages/agent/package.json packages/agent/package.json
COPY apps/shop/package.json apps/shop/package.json
RUN npm ci --workspace apps/shop --ignore-scripts --no-audit --no-fund
COPY apps/shop apps/shop
# The build opens the database once; it goes to a file that is not kept.
RUN DATABASE_FILE=/tmp/build.db npm run build --workspace apps/shop \
 && if find apps/shop/.next/static -name '*.map' | grep -q .; then echo "source maps in the build" >&2; exit 1; fi \
 && npm prune --omit=dev --workspace apps/shop --ignore-scripts --no-audit --no-fund

FROM ${NODE_IMAGE}
WORKDIR /repo
ARG GIT_SHA=unknown
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=8080 \
    DATABASE_FILE=/tmp/shop.db \
    SHOP_SECURE_COOKIES=1 \
    NODE_OPTIONS=--max-old-space-size=160 \
    GIT_SHA=${GIT_SHA}
# Owned by root and read-only to the server, which runs as the image's unprivileged "node" user. Only Next's cache
# directory is the server's to write.
COPY --from=build /repo/node_modules node_modules
COPY --from=build /repo/package.json package.json
COPY --from=build /repo/apps/shop/package.json /repo/apps/shop/next.config.mjs apps/shop/
COPY --from=build /repo/apps/shop/.next apps/shop/.next
RUN mkdir -p apps/shop/.next/cache && chown node:node apps/shop/.next/cache
USER node
EXPOSE 8080
CMD ["sh", "-c", "rm -f \"$DATABASE_FILE\" \"$DATABASE_FILE\"-* && exec node_modules/.bin/next start apps/shop"]
