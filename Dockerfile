FROM jlesage/baseimage-gui:debian-12-v4

ARG CHATTY_VERSION=0.28

# Debian instead of Alpine: Chatty ships native libraries built for glibc
# Java (with GUI support), unzip and fonts including emojis
RUN add-pkg openjdk-17-jre unzip fontconfig fonts-dejavu fonts-noto-core fonts-noto-color-emoji

# Download and extract Chatty
ADD https://github.com/chatty/chatty/releases/download/v${CHATTY_VERSION}/Chatty_${CHATTY_VERSION}.zip /tmp/chatty.zip
RUN mkdir -p /opt/chatty && \
    unzip /tmp/chatty.zip -d /opt/chatty && \
    rm /tmp/chatty.zip && \
    test -f /opt/chatty/Chatty.jar

COPY startapp.sh /startapp.sh
# Strip Windows line endings and make executable
RUN sed -i 's/\r$//' /startapp.sh && chmod 755 /startapp.sh

RUN set-cont-env APP_NAME "Chatty"

# Chatty icon for the browser tab
RUN install_app_icon.sh "https://raw.githubusercontent.com/chatty/chatty/v0.28/src/chatty/gui/app_main_128.png"