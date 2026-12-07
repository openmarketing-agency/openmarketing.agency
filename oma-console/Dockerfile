# Build the self-hosted Next.js application and run it as a non-root user.
ARG NODE_IMAGE=node:24-slim
FROM ${NODE_IMAGE} AS oma-tooling

# Native password hashing can fall back to a local build.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci \
    && chown node:node /app \
    && install -d -m 0700 -o node -g node /app/data
COPY --chown=node:node . ./
USER node
# The host-only process shares the identity code, but is not a Next route or
# part of standalone output tracing. Compile it for plain Node in both images.
RUN ./node_modules/.bin/tsc --project tsconfig.owner-bootstrap.json --outDir /app/.owner-bootstrap

FROM oma-tooling AS oma-dev
USER root
ARG OMA_DEV_UID=1000
ARG OMA_DEV_GID=1000
RUN chown "$OMA_DEV_UID:$OMA_DEV_GID" /app \
    && find /app -mindepth 1 -maxdepth 1 ! -name node_modules -exec chown -R "$OMA_DEV_UID:$OMA_DEV_GID" {} +
USER ${OMA_DEV_UID}:${OMA_DEV_GID}

FROM oma-tooling AS oma-build
ARG CONSOLE_VERSION
RUN if [ -n "$CONSOLE_VERSION" ]; then test "$(node -p 'require("./package.json").version')" = "$CONSOLE_VERSION" || exit 1; fi \
    && npm run build

FROM ${NODE_IMAGE} AS oma-runtime

WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    OMA_DATA_DIR=/app/data \
    PORT=3000 \
    HOSTNAME=0.0.0.0

RUN install -d -m 0700 -o node -g node /app/data
COPY --from=oma-build --chown=node:node /app/public ./public
COPY --from=oma-build --chown=node:node /app/.next/standalone ./
COPY --from=oma-build --chown=node:node /app/.next/static ./.next/static
COPY --from=oma-build --chown=node:node /app/scripts/compose-startup.cjs ./compose-startup.cjs
COPY --from=oma-tooling --chown=node:node /app/.owner-bootstrap ./.owner-bootstrap
# Next bundles bcryptjs and zod but the host-only process also needs them as modules.
COPY --from=oma-tooling --chown=node:node /app/node_modules/bcryptjs ./node_modules/bcryptjs
COPY --from=oma-tooling --chown=node:node /app/node_modules/zod ./node_modules/zod

USER node
RUN node -e 'require("argon2"); require("bcryptjs"); require("zod");'
EXPOSE 3000

CMD ["node", "--require", "./compose-startup.cjs", "server.js"]
