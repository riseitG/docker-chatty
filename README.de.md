# Chatty (Docker / Unraid)

[English](README.md) | **Deutsch**

Twitch-Chat als Webseite für den Heimserver, nach dem Vorbild des Desktop-Clients [Chatty](https://github.com/chatty/chatty). Der Container bleibt mit deinen Kanälen verbunden und loggt sie auf Wunsch, auch wenn kein Browser offen ist.

`ghcr.io/riseitg/docker-chatty:latest` (amd64 und arm64)

- Chat lesen und schreiben, mehrere Kanäle, Twitch-Emotes
- Nutzerliste auf der rechten Seite, Joins und Parts im Chat
- Filter für die geladenen Nachrichten oben rechts im Chat, nach Text oder Name
- Klick auf einen Namen zeigt den Account (Alter, Follower, Abo) und die Nachrichten der Person, die sich filtern lassen
- Logs pro Kanal, im selben Format und am selben Ort wie die Desktop-App Chatty
- Tabs lassen sich durch Ziehen verschieben (Touch: gedrückt halten, Tastatur: Strg+Umschalt+Pfeil)
- Login-Seite mit mehreren Benutzern, jeder mit eigenen Kanälen und eigenem Twitch-Konto
- Funktioniert auf dem Handy, helles und dunkles Design

## Installation auf Unraid

### Variante A: Template installieren (empfohlen)

Aktuelle Unraid-Versionen haben das Feld „Template Repositories“ nicht mehr. Die Template-Datei wird deshalb einmalig auf den USB-Stick kopiert:

1. In Unraid oben rechts das **Terminal** öffnen (Symbol `>_`) und ausführen:

   ```bash
   wget -O /boot/config/plugins/dockerMan/templates-user/my-Chatty.xml \
     https://raw.githubusercontent.com/riseitG/docker-chatty/main/unraid/chatty.xml
   ```

2. **Docker** → **Add Container** → im Dropdown **Template** unter *User templates* **Chatty** auswählen.
3. **Admin username** und **Admin password** eintragen, AppData-Pfad prüfen → **Apply**.
4. WebUI über das Container-Symbol öffnen (Standard: `http://<unraid-ip>:5800`).

Das Template muss nur einmal installiert werden. Spätere Image-Updates zeigt Unraid von selbst als „Update ready“ an.

### Variante B: Manuell

**Add Container** → Repository `ghcr.io/riseitg/docker-chatty:latest`, Port `5800`, Pfad `/config`, Variablen `USER_ID=99`, `GROUP_ID=100`, `WEB_USERNAME` und `WEB_PASSWORD`.

## Docker / Docker Compose

```sh
docker run -d \
  --name chatty \
  -p 5800:5800 \
  -e USER_ID=99 -e GROUP_ID=100 -e TZ=Europe/Berlin \
  -e WEB_USERNAME=admin -e WEB_PASSWORD=<Passwort> \
  -e TWITCH_CLIENT_ID=<Client-ID> \
  -v /pfad/zu/config:/config \
  ghcr.io/riseitg/docker-chatty:latest
```

Oder mit [docker-compose.yml](docker-compose.yml): `docker compose up -d`. Danach `http://<host>:5800` im Browser öffnen.

## Im Chat schreiben

Lesen funktioniert sofort. Zum Schreiben braucht man eine (kostenlose) Twitch-App:

1. Unter [dev.twitch.tv/console/apps](https://dev.twitch.tv/console/apps) eine Anwendung registrieren: Name beliebig, OAuth-Redirect-URL `http://localhost`, Client-Typ **Öffentlich** (Public).
2. Die Client-ID als `TWITCH_CLIENT_ID` eintragen.
3. Auf der Seite **Connect Twitch** anklicken und den Code bei Twitch bestätigen.

Die Client-ID braucht man nur einmal pro Container. Jeder Benutzer verbindet sein eigenes Twitch-Konto.

## Variablen und Daten

| Variable | Standard | |
|---|---|---|
| `WEB_USERNAME` / `WEB_PASSWORD` | leer | Admin-Konto. Sind beide gesetzt, verlangt die Seite einen Login |
| `TWITCH_CLIENT_ID` | leer | Client-ID der Twitch-App, nötig zum Schreiben |
| `LOG_JOINS_PARTS` | `0` | `1` = Joins und Parts auch in die Logdateien schreiben |
| `LOG_SPLIT` | `never` | `daily`, `weekly` oder `monthly` = getrennte Logdateien |
| `TZ` | `Etc/UTC` | Zeitzone der Logs, z. B. `Europe/Berlin` |
| `USER_ID` / `GROUP_ID` | `1000` / `1000` | Benutzer, unter dem die App läuft. Auf Unraid `99` / `100` (setzt das Template) |
| `UMASK` | `0022` | Umask für erstellte Dateien |

| Pfad | Inhalt |
|---|---|
| `/config/chatty/logs` | Chat-Logs, eine Datei pro Kanal (`#kanal.log`) |
| `/config/chatty-web` | Benutzer, offene Kanäle und Twitch-Logins |

## Benutzer

Das Konto aus `WEB_USERNAME` / `WEB_PASSWORD` ist immer Admin und lässt sich nur dort ändern, so kann man sich nicht aussperren. Admins können über den Knopf oben rechts weitere Benutzer anlegen, deaktivieren und löschen.

Jeder Benutzer hat eigene Kanäle und einen eigenen Twitch-Login. Passwörter liegen als gesalzene Hashes in `/config/chatty-web/users.json`.

## Chat-Log

**Das Loggen ist standardmäßig aus** und wird pro Kanal mit dem Knopf **Log** oben eingeschaltet. Das können nur Admins, weil sich alle Benutzer die Logdateien teilen. Die Einstellung bleibt nach einem Neustart erhalten, auch wenn der Kanal geschlossen und wieder geöffnet wird. Beim Ausschalten bleibt die vorhandene Logdatei erhalten, beim Einschalten wird sie fortgeführt.

Solange ein Kanal nicht geloggt wird, bleiben die letzten 50 Nachrichten jeder Person bis zum Neustart des Servers im Arbeitsspeicher. Sie erscheinen beim Klick auf einen Namen.

Jeder Tab zeigt an, wie viel Arbeitsspeicher sein Kanal ungefähr belegt. Nachrichten und Personen sind auf rund 16 MB pro Kanal begrenzt, danach werden zuerst die vergessen, die am längsten nichts geschrieben haben. Den Speicher des ganzen Servers sieht man, wenn man mit der Maus auf einen Tab zeigt.

## Zugriff aus dem Internet

1. **Immer `WEB_USERNAME` und `WEB_PASSWORD` setzen**, mit einem langen, zufälligen Passwort. Sonst kann jeder, der die Seite erreicht, mit deinem Twitch-Konto im Chat schreiben.
2. **Nur über HTTPS freigeben**, per Reverse Proxy (z. B. Nginx Proxy Manager oder SWAG) oder Cloudflare Tunnel, niemals Port 5800 direkt weiterleiten.
3. Noch einfacher und sicherer, wenn nur du Zugriff brauchst: ein VPN wie Tailscale oder WireGuard.

Nach 5 Fehlversuchen wird eine Adresse für 15 Minuten gesperrt. Fehlversuche stehen im Container-Log.

## Gut zu wissen

- Twitch meldet Joins und Parts gebündelt alle ein bis zwei Minuten. Für Kanäle mit mehr als 1000 Zuschauern gibt es keine vollständige Nutzerliste.
- Account-Alter und Follower brauchen ein verbundenes Twitch-Konto. „Following since“ ist nur in Kanälen sichtbar, die man moderiert.
- Chatbefehle wie `/ban` werden nicht unterstützt.

## Umstieg von der Desktop-Version

Frühere Versionen dieses Images haben die Desktop-App Chatty gestartet und deren Fenster in den Browser übertragen. `:latest` ist jetzt die Web-Version:

- Das Loggen ist aus, bis man es für einen Kanal einschaltet. Vorhandene Logs in `/config/chatty/logs` werden dann fortgeführt. Chattys übrige Einstellungen werden nicht verwendet, Kanäle also neu hinzufügen und Twitch einmal verbinden.
- `WEB_AUTHENTICATION`, `WEB_AUTHENTICATION_USERNAME` und `WEB_AUTHENTICATION_PASSWORD` gelten weiterhin als Admin-Konto. VNC (Port 5900), `DISPLAY_*`, `DARK_MODE`, `KEEP_APP_RUNNING` und `CHATTY_JAVA_OPTS` haben keine Funktion mehr.
- Die Desktop-Version bleibt als `ghcr.io/riseitg/docker-chatty:0.28` verfügbar, wird aber nicht mehr aktualisiert.

## Entwicklung

```bash
cd app && npm test                  # Tests, braucht Node 22 oder neuer, keine Pakete nötig
docker build -t docker-chatty .     # Image bauen
```

```
Dockerfile               Node auf Alpine, keine weiteren Pakete
app/server.mjs           Webserver, Benutzer und Einstellungen
app/lib/                 Twitch-Verbindung, Logs, Konten
app/public/              die Webseite
app/test/                Tests
docker-compose.yml       Betrieb ohne das Unraid-Template
unraid/                  Unraid-Template + Icon
```

[`.github/workflows/build.yml`](.github/workflows/build.yml) testet jede Änderung an `main` und veröffentlicht sie als `:latest`. Zusätzlich läuft er einmal pro Woche, um Sicherheitsupdates des Basis-Images zu übernehmen.

## Lizenz / Credits

Idee, Logformat und Icon stammen von [Chatty](https://github.com/chatty/chatty) © tduva und Mitwirkende ([GPL-3.0](https://github.com/chatty/chatty/blob/master/LICENSE)). Dieses Projekt ist ein eigenständiger Web-Client und steht in keiner Verbindung zu den Chatty-Entwicklern oder Twitch. Probleme bitte [hier](https://github.com/riseitG/docker-chatty/issues) melden, nicht bei Chatty.
