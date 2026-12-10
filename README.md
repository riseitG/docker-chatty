# Chatty (Docker / Unraid)

**English** | [Deutsch](README.de.md)

Docker image for **[Chatty](https://github.com/chatty/chatty)**, the Twitch chat client, that you use in a web browser. The Chatty desktop app runs inside the container and is shown through a browser-based GUI ([jlesage/baseimage-gui](https://github.com/jlesage/docker-baseimage-gui)), which makes it a good fit for home servers such as Unraid.

`ghcr.io/riseitg/docker-chatty:latest` (amd64 and arm64)

## Installation on Unraid

### Option A: Install the template (recommended)

Current Unraid versions no longer have the "Template Repositories" field, so the template file is copied onto the flash drive once:

1. Open the Unraid **Terminal** (`>_` icon, top right) and run:

   ```bash
   wget -O /boot/config/plugins/dockerMan/templates-user/my-Chatty.xml \
     https://raw.githubusercontent.com/riseitG/docker-chatty/main/unraid/chatty.xml
   ```

2. **Docker** → **Add Container** → in the **Template** dropdown, under *User templates*, select **Chatty**.
3. Check the AppData path (`/config`) → **Apply**.
4. Open the WebUI via the container icon (default: `http://<unraid-ip>:5800`).

The template only needs to be installed once. Later image updates show up in Unraid as "Update ready" on their own.

### Option B: Manual
**Add Container** → repository `ghcr.io/riseitg/docker-chatty:latest`, port `5800`, path `/config`, variables `USER_ID=99` and `GROUP_ID=100`.

## Docker / Docker Compose

```sh
docker run -d \
  --name chatty \
  -p 5800:5800 \
  -e USER_ID=99 -e GROUP_ID=100 -e TZ=Europe/Berlin \
  -v /path/to/config:/config \
  ghcr.io/riseitg/docker-chatty:latest
```

Or with [docker-compose.yml](docker-compose.yml): `docker compose up -d`. Then open `http://<host>:5800`.

## Volumes, ports and variables

| Target | Purpose |
|---|---|
| `/config` | Persistent data. Chatty's settings, login and logs are in `/config/chatty`, custom fonts in `/config/fonts`. |

| Port | Purpose |
|---|---|
| `5800` | Web interface (browser access to the GUI) |
| `5900` | VNC (optional, for a VNC client) |

| Variable | Default | |
|---|---|---|
| `USER_ID` / `GROUP_ID` | `1000` / `1000` | User the app runs as. On Unraid use `99` / `100` (the template does). |
| `UMASK` | `0022` | Umask for created files |
| `TZ` | `Etc/UTC` | Time zone, e.g. `Europe/Berlin` |
| `DISPLAY_WIDTH` / `DISPLAY_HEIGHT` | `1920` / `1080` | Size of the virtual screen |
| `DARK_MODE` | `0` | `1` = dark theme for the web interface |
| `WEB_AUTHENTICATION` | `0` | `1` = login page for the web interface |
| `WEB_AUTHENTICATION_USERNAME` / `WEB_AUTHENTICATION_PASSWORD` | empty | Credentials for the login page |
| `KEEP_APP_RUNNING` | `1` | Restart Chatty automatically if it is closed or crashes |
| `CHATTY_JAVA_OPTS` | empty | Extra JVM options, e.g. `-Xmx512m` |

All other options of the base image are listed in the [baseimage-gui documentation](https://github.com/jlesage/docker-baseimage-gui#environment-variables).

Custom fonts: copy `.ttf`/`.otf` files to `/config/fonts` and restart the container. Fonts for emojis (Noto Color Emoji) and CJK characters are already included.

## Access from the internet

1. **Enable the web login** (`WEB_AUTHENTICATION=1` with username and password). Otherwise anyone who can reach the page can write in chat with your Twitch account.
2. **Only expose it via HTTPS**, through a reverse proxy (e.g. Nginx Proxy Manager or SWAG) or a Cloudflare Tunnel, never by forwarding port 5800 directly.
3. Even simpler and safer, if only you need access: a VPN such as Tailscale or WireGuard.

## Tags

| Tag | Description |
|---|---|
| `latest` | Most recent Chatty release |
| `<version>` | A specific Chatty version, e.g. `0.28` |

## Automatic updates

The GitHub Action [`.github/workflows/build.yml`](.github/workflows/build.yml)

1. checks the latest release of `chatty/chatty` **daily** (03:17 UTC),
2. when there is a new version, builds the image (amd64 + arm64), runs a quick test (web interface answers, Chatty runs as the unprivileged user) and publishes it as `:latest` and `:<version>`,
3. records the built version in [`UPSTREAM_VERSION`](UPSTREAM_VERSION).

Images are pushed in the Docker manifest format (not OCI) so that Unraid reliably detects a new digest for `:latest` and shows **"Update ready"** (or updates automatically with the *CA Auto Update Applications* plugin). Changes to this repo (`main`) also produce a new image.

Trigger manually: GitHub → **Actions** → *Build & Publish* → **Run workflow**.

### One-time setup
1. Under **Actions**, check that the first run is green.
2. GitHub → profile → **Packages** → `docker-chatty` → **Package settings** → *Change visibility* → **Public**. Otherwise Unraid cannot pull the image without logging in.
3. Note: GitHub pauses scheduled workflows after 60 days without activity in the repo. If that happens, re-enable it under *Actions*.

## Building locally

```bash
docker build -t docker-chatty .                                # latest upstream version
docker build --build-arg CHATTY_VERSION=0.28 -t docker-chatty .
```

`CHATTY_VERSION` must match a release tag of Chatty (without the leading `v`).

## Structure

```
Dockerfile               jlesage/baseimage-gui (Debian) + Java 17 + fonts + Chatty (from the official release)
startapp.sh              starts Chatty with its settings directory in /config/chatty
docker-compose.yml       local testing without the Unraid template
unraid/                  Unraid template + icon
UPSTREAM_VERSION         last Chatty version the workflow built
```

## Notes

- The image is based on Debian rather than Alpine because Chatty ships native libraries built for glibc.
- Fonts including color emojis (Noto) are installed so chat messages render correctly.

## License / Credits

Chatty © tduva and contributors ([GPL-3.0](https://github.com/chatty/chatty/blob/master/LICENSE)). This project only packages it as a Docker image and is not affiliated with the Chatty developers. Please report problems with Chatty itself (rather than with the image) [upstream](https://github.com/chatty/chatty/issues).
