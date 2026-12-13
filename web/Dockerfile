# syntax=docker/dockerfile:1
FROM node:24-alpine

ARG BUILD_REVISION=dev

LABEL org.opencontainers.image.title="Chatty Web" \
      org.opencontainers.image.description="Twitch chat in the browser with user list, joins/parts and Chatty compatible logs" \
      org.opencontainers.image.source="https://github.com/riseitG/docker-chatty" \
      org.opencontainers.image.licenses="GPL-3.0"

ENV NODE_ENV=production \
    BUILD_REVISION=$BUILD_REVISION

WORKDIR /app
COPY package.json server.mjs ./
COPY lib ./lib
COPY public ./public

EXPOSE 5800
VOLUME ["/config"]

HEALTHCHECK --interval=60s --timeout=5s --start-period=10s \
  CMD wget -qO /dev/null "http://127.0.0.1:${PORT:-5800}/healthz" || exit 1

# Starts as root to prepare /config, then continues as USER_ID/GROUP_ID
CMD ["node", "server.mjs"]
