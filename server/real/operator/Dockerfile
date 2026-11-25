# Build context: server/real/.build/operator (assembled by real.mjs so the image can import the shared contract).
ARG NODE_IMAGE
FROM ${NODE_IMAGE}
WORKDIR /app
RUN npm init -y >/dev/null && npm pkg set type=module && npm install --no-audit --no-fund pg@8.23.1
COPY src ./src
COPY server ./server
USER node
CMD ["node", "server/real/operator/main.ts"]
