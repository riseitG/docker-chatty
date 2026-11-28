#!/bin/sh
# Einstellungen, Login und Logs liegen dauerhaft unter /config/chatty
mkdir -p /config/chatty
cd /config/chatty
exec /usr/bin/java -jar /opt/chatty/Chatty.jar -d /config/chatty
