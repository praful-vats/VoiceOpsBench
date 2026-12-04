FROM node:25.9.0-bookworm-slim
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY migrations ./migrations
COPY frontend ./frontend
COPY results/catalog-evidence ./results/catalog-evidence
COPY results/execution-controls ./results/execution-controls
RUN mkdir -p /var/lib/line-test && chown node:node /var/lib/line-test
USER node
ENV VOICEOPSBENCH_ARTIFACT_ROOT=/var/lib/line-test
CMD ["node", "src/cli.mjs", "serve"]
