ARG NODE_IMAGE
FROM ${NODE_IMAGE}
WORKDIR /app
COPY server.mjs ./
USER node
CMD ["node", "server.mjs"]
