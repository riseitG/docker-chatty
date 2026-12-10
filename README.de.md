# Chatty (Docker / Unraid)

[English](README.md) | **Deutsch**

Docker-Image für **[Chatty](https://github.com/chatty/chatty)**, den Twitch-Chat-Client, den man im Webbrowser benutzt. Die Chatty-Desktop-App läuft im Container und wird über eine browserbasierte Oberfläche ([jlesage/baseimage-gui](https://github.com/jlesage/docker-baseimage-gui)) angezeigt. Damit passt es gut auf Heimserver wie Unraid.

`ghcr.io/riseitg/docker-chatty:latest` (amd64 und arm64)

## Installation auf Unraid

### Variante A: Template installieren (empfohlen)

Aktuelle Unraid-Versionen haben das Feld „Template Repositories“ nicht mehr. Die Template-Datei wird deshalb einmalig auf den USB-Stick kopiert:

1. In Unraid oben rechts das **Terminal** öffnen (Symbol `>_`) und ausführen:

   ```bash
   wget -O /boot/config/plugins/dockerMan/templates-user/my-Chatty.xml \
     https://raw.githubusercontent.com/riseitG/docker-chatty/main/unraid/chatty.xml
   ```

2. **Docker** → **Add Container** → im Dropdown **Template** unter *User templates* **Chatty** auswählen.
3. AppData-Pfad (`/config`) prüfen → **Apply**.
4. WebUI über das Container-Symbol öffnen (Standard: `http://<unraid-ip>:5800`).

Das Template muss nur einmal installiert werden. Spätere Image-Updates zeigt Unraid von selbst als „Update ready“ an.

### Variante B: Manuell
**Add Container** → Repository `ghcr.io/riseitg/docker-chatty:latest`, Port `5800`, Pfad `/config`, Variablen `USER_ID=99` und `GROUP_ID=100`.

## Docker / Docker Compose

```sh
docker run -d \
  --name chatty \
  -p 5800:5800 \
  -e USER_ID=99 -e GROUP_ID=100 -e TZ=Europe/Berlin \
  -v /pfad/zu/config:/config \
  ghcr.io/riseitg/docker-chatty:latest
```

Oder mit [docker-compose.yml](docker-compose.yml): `docker compose up -d`. Danach `http://<host>:5800` im Browser öffnen.

## Volumes, Ports und Variablen

| Ziel | Zweck |
|---|---|
| `/config` | Dauerhafte Daten. Chattys Einstellungen, Login und Logs liegen in `/config/chatty`, eigene Schriften in `/config/fonts`. |

| Port | Zweck |
|---|---|
| `5800` | Weboberfläche (Zugriff auf die GUI per Browser) |
| `5900` | VNC (optional, für einen VNC-Client) |

| Variable | Standard | |
|---|---|---|
| `USER_ID` / `GROUP_ID` | `1000` / `1000` | Benutzer, unter dem die App läuft. Auf Unraid `99` / `100` (setzt das Template). |
| `UMASK` | `0022` | Umask für erstellte Dateien |
| `TZ` | `Etc/UTC` | Zeitzone, z. B. `Europe/Berlin` |
| `DISPLAY_WIDTH` / `DISPLAY_HEIGHT` | `1920` / `1080` | Größe des virtuellen Bildschirms |
| `DARK_MODE` | `0` | `1` = dunkles Design der Weboberfläche |
| `WEB_AUTHENTICATION` | `0` | `1` = Login-Seite für die Weboberfläche |
| `WEB_AUTHENTICATION_USERNAME` / `WEB_AUTHENTICATION_PASSWORD` | leer | Zugangsdaten für die Login-Seite |
| `KEEP_APP_RUNNING` | `1` | Chatty automatisch neu starten, wenn es geschlossen wird oder abstürzt |
| `CHATTY_JAVA_OPTS` | leer | Zusätzliche JVM-Optionen, z. B. `-Xmx512m` |

Alle weiteren Optionen des Basis-Images stehen in der [baseimage-gui-Dokumentation](https://github.com/jlesage/docker-baseimage-gui#environment-variables).

Eigene Schriften: `.ttf`/`.otf`-Dateien nach `/config/fonts` kopieren und den Container neu starten. Schriften für Emojis (Noto Color Emoji) und CJK-Zeichen sind bereits enthalten.

## Zugriff aus dem Internet

1. **Web-Login einschalten** (`WEB_AUTHENTICATION=1` mit Benutzername und Passwort). Sonst kann jeder, der die Seite erreicht, mit deinem Twitch-Konto im Chat schreiben.
2. **Nur über HTTPS freigeben**, per Reverse Proxy (z. B. Nginx Proxy Manager oder SWAG) oder Cloudflare Tunnel, niemals Port 5800 direkt weiterleiten.
3. Noch einfacher und sicherer, wenn nur du Zugriff brauchst: ein VPN wie Tailscale oder WireGuard.

## Tags

| Tag | Beschreibung |
|---|---|
| `latest` | Neueste Chatty-Version |
| `<version>` | Eine bestimmte Chatty-Version, z. B. `0.28` |

## Automatische Updates

Die GitHub Action [`.github/workflows/build.yml`](.github/workflows/build.yml)

1. prüft **täglich** (03:17 UTC) das neueste Release von `chatty/chatty`,
2. baut bei einer neuen Version das Image (amd64 + arm64), führt einen kurzen Test aus (Weboberfläche antwortet, Chatty läuft als unprivilegierter Benutzer) und veröffentlicht es als `:latest` und `:<version>`,
3. vermerkt die gebaute Version in [`UPSTREAM_VERSION`](UPSTREAM_VERSION).

Die Images werden im Docker-Manifest-Format (nicht OCI) hochgeladen, damit Unraid einen neuen Digest für `:latest` zuverlässig erkennt und **„Update ready“** anzeigt (oder mit dem Plugin *CA Auto Update Applications* automatisch aktualisiert). Änderungen an diesem Repo (`main`) erzeugen ebenfalls ein neues Image.

Manuell starten: GitHub → **Actions** → *Build & Publish* → **Run workflow**.

### Einmalige Einrichtung
1. Unter **Actions** prüfen, ob der erste Lauf grün ist.
2. GitHub → Profil → **Packages** → `docker-chatty` → **Package settings** → *Change visibility* → **Public**. Sonst kann Unraid das Image nicht ohne Anmeldung laden.
3. Hinweis: GitHub pausiert zeitgesteuerte Workflows nach 60 Tagen ohne Aktivität im Repo. Falls das passiert, unter *Actions* wieder aktivieren.

## Lokal bauen

```bash
docker build -t docker-chatty .                                # neueste Upstream-Version
docker build --build-arg CHATTY_VERSION=0.28 -t docker-chatty .
```

`CHATTY_VERSION` muss einem Release-Tag von Chatty entsprechen (ohne führendes `v`).

## Aufbau

```
Dockerfile               jlesage/baseimage-gui (Debian) + Java 17 + Schriften + Chatty (aus dem offiziellen Release)
startapp.sh              startet Chatty mit dem Einstellungsordner /config/chatty
docker-compose.yml       lokales Testen ohne Unraid-Template
unraid/                  Unraid-Template + Icon
UPSTREAM_VERSION         zuletzt vom Workflow gebaute Chatty-Version
```

## Hinweise

- Das Image basiert auf Debian statt Alpine, weil Chatty native Bibliotheken für glibc mitbringt.
- Schriften inklusive farbiger Emojis (Noto) sind installiert, damit Chatnachrichten richtig dargestellt werden.

## Lizenz / Credits

Chatty © tduva und Mitwirkende ([GPL-3.0](https://github.com/chatty/chatty/blob/master/LICENSE)). Dieses Projekt verpackt es nur als Docker-Image und steht in keiner Verbindung zu den Chatty-Entwicklern. Probleme mit Chatty selbst (nicht mit dem Image) bitte [upstream](https://github.com/chatty/chatty/issues) melden.
