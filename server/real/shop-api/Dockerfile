# One code base, four releases. The release behaviour and the version shown to players are baked in at build time
# (the image tag is the display version); nothing about them appears in the pod spec.
ARG NODE_IMAGE
FROM ${NODE_IMAGE}
ARG RELEASE
ARG VERSION
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY src ./src
RUN printf '{"release":"%s","version":"%s"}' "$RELEASE" "$VERSION" > /app/build.json
USER node
ENV OTEL_METRICS_EXEMPLAR_FILTER=trace_based
# Node's old-space limit follows the container's memory limit (minus headroom), as a deployment would configure it.
CMD ["sh", "-c", "LIMIT=$(cat /sys/fs/cgroup/memory.max); if [ \"$LIMIT\" = max ]; then LIMIT=1073741824; fi; exec node --max-old-space-size=$(( LIMIT / 1048576 - 40 )) src/main.mjs"]
