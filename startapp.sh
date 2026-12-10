#!/bin/sh
set -e

# Settings, login and logs are stored persistently under /config/chatty
mkdir -p /config/chatty /config/fonts

# Pick up custom fonts from /config/fonts
fc-cache -f >/dev/null 2>&1 || true

echo "Chatty $(cat /opt/chatty/VERSION 2>/dev/null || echo unknown) | image build $(cat /opt/chatty/BUILD_REVISION 2>/dev/null || echo dev)"

cd /config/chatty
# shellcheck disable=SC2086 # CHATTY_JAVA_OPTS is meant to be split into words
exec /usr/bin/java $CHATTY_JAVA_OPTS -jar /opt/chatty/Chatty.jar -d /config/chatty
