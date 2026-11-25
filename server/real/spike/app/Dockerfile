ARG NODE_IMAGE
FROM ${NODE_IMAGE}
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.js ./
USER node
COPY otel.mjs ./
CMD ["node", "--max-old-space-size=384", "--import", "./otel.mjs", "server.js"]
