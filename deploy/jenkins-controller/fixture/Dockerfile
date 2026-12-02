FROM node:22-bookworm
WORKDIR /app
COPY --chmod=644 backend.cjs .
USER 1000:1000
CMD ["node", "backend.cjs"]
