# syntax=docker/dockerfile:1
# Debian instead of Alpine: Chatty ships native libraries built for glibc
FROM jlesage/baseimage-gui:debian-12-v4

# Upstream Chatty release (e.g. 0.28, without the leading "v"). "latest" resolves it at build time.
ARG CHATTY_VERSION=latest
ARG BUILD_REVISION=dev

LABEL org.opencontainers.image.title="Chatty" \
      org.opencontainers.image.description="Chatty (Twitch chat client) in the browser, built for Unraid" \
      org.opencontainers.image.source="https://github.com/riseitG/docker-chatty" \
      org.opencontainers.image.licenses="GPL-3.0"

# Restart Chatty automatically if it is closed or crashes.
# CHATTY_JAVA_OPTS: extra JVM options, e.g. "-Xmx512m".
ENV KEEP_APP_RUNNING=1 \
    CHATTY_JAVA_OPTS=""

# Java (with GUI support), unzip, curl and fonts including emojis
RUN add-pkg openjdk-17-jre unzip curl ca-certificates fontconfig \
      fonts-dejavu fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji

# Download and extract Chatty
RUN set -eux; \
    if [ -z "$CHATTY_VERSION" ] || [ "$CHATTY_VERSION" = "latest" ]; then \
      CHATTY_VERSION="$(curl -fsSL https://api.github.com/repos/chatty/chatty/releases/latest \
        | sed -n 's/.*"tag_name": *"v\{0,1\}\([^"]*\)".*/\1/p' | head -n1)"; \
    fi; \
    test -n "$CHATTY_VERSION"; \
    curl -fsSL -o /tmp/chatty.zip \
      "https://github.com/chatty/chatty/releases/download/v${CHATTY_VERSION}/Chatty_${CHATTY_VERSION}.zip"; \
    mkdir -p /opt/chatty; \
    unzip -q /tmp/chatty.zip -d /opt/chatty; \
    rm /tmp/chatty.zip; \
    test -f /opt/chatty/Chatty.jar; \
    echo "$CHATTY_VERSION" > /opt/chatty/VERSION; \
    echo "$BUILD_REVISION" > /opt/chatty/BUILD_REVISION; \
    # Chatty icon for the browser tab
    install_app_icon.sh "https://raw.githubusercontent.com/chatty/chatty/v${CHATTY_VERSION}/src/chatty/gui/app_main_128.png"; \
    # Custom fonts: .ttf/.otf files in /config/fonts
    mkdir -p /usr/local/share/fonts; \
    ln -sfn /config/fonts /usr/local/share/fonts/custom

COPY startapp.sh /startapp.sh
# Strip Windows line endings and make executable
RUN sed -i 's/\r$//' /startapp.sh && chmod 755 /startapp.sh

RUN set-cont-env APP_NAME "Chatty" && \
    set-cont-env APP_VERSION "$(cat /opt/chatty/VERSION)"

EXPOSE 5800 5900
VOLUME ["/config"]
