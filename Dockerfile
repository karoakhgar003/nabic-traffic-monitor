# syntax=docker/dockerfile:1
# Nabic traffic monitor: a background worker. Every CHECK_INTERVAL_MINUTES it
# logs in to monitoring.nabic.net and sends SMS/email if a server's remaining
# traffic is below THRESHOLD_GB. All settings come from environment variables.
#
# It serves no website. Port 8080 only answers a health check (any path → 200).
#
# NODE_IMAGE lets you point at a Docker Hub mirror if docker.io is unreachable.
ARG NODE_IMAGE=node:22-alpine
FROM ${NODE_IMAGE}

WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY src ./src
RUN mkdir -p /app/data && chown node:node /app/data

USER node
EXPOSE 8080
CMD ["node", "src/monitor.js"]
