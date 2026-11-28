#!/bin/sh
# Settings, login and logs are stored persistently under /config/chatty
mkdir -p /config/chatty
cd /config/chatty
exec /usr/bin/java -jar /opt/chatty/Chatty.jar -d /config/chatty
