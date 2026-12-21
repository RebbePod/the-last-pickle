FROM node:24-bookworm-slim

WORKDIR /app
COPY . .
RUN ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm ci --no-audit --no-fund \
    && npm run build \
    && npm run setup:vision \
    && npm prune --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force

EXPOSE 8099
CMD ["node", "--use-system-ca", "home-assistant/run.mjs"]
