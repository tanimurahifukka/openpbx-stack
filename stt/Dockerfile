FROM node:20.18.1-bookworm-slim
WORKDIR /app
COPY worker.mjs .
RUN chown node:node /app
USER node
CMD ["node", "worker.mjs"]
