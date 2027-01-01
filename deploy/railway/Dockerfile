ARG BASE_IMAGE=localhost/oss-hub-backend:verified
FROM ${BASE_IMAGE} AS backend
WORKDIR /app
COPY runtime.cjs /app/runtime.cjs
USER node
CMD ["node", "--require", "./runtime.cjs", "dist/src/main.js"]

FROM backend AS worker
USER root
COPY --chmod=755 worker.sh /usr/local/bin/railway-worker
ENTRYPOINT ["/usr/local/bin/railway-worker"]
