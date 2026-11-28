FROM jlesage/baseimage-gui:debian-12-v4

ARG CHATTY_VERSION=0.28

# Debian statt Alpine: Chatty bringt native Bibliotheken mit, die für glibc gebaut sind
# Java (mit GUI-Unterstützung), unzip und Schriften inkl. Emojis
RUN add-pkg openjdk-17-jre unzip fontconfig fonts-dejavu fonts-noto-core fonts-noto-color-emoji

# Chatty herunterladen und entpacken
ADD https://github.com/chatty/chatty/releases/download/v${CHATTY_VERSION}/Chatty_${CHATTY_VERSION}.zip /tmp/chatty.zip
RUN mkdir -p /opt/chatty && \
    unzip /tmp/chatty.zip -d /opt/chatty && \
    rm /tmp/chatty.zip && \
    test -f /opt/chatty/Chatty.jar

COPY startapp.sh /startapp.sh
# Windows-Zeilenenden entfernen und ausführbar machen
RUN sed -i 's/\r$//' /startapp.sh && chmod 755 /startapp.sh

RUN set-cont-env APP_NAME "Chatty"
