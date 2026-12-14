# Chatty (Docker / Unraid)

**English** | [Deutsch](README.de.md)

Twitch chat as a web page for your home server, modelled on the desktop client [Chatty](https://github.com/chatty/chatty). The container stays connected to your channels and, if you want, logs them while no browser is open.

`ghcr.io/riseitg/docker-chatty:latest` (amd64 and arm64)

- Read and write in chat, several channels, Twitch emotes
- User list on the right, joins and parts in the chat
- Filter for the loaded messages at the top right of the chat, by text or name
- Click a name to see the account (age, followers, subscription) and the person's messages, which can be filtered
- Logs per channel, in the same format and location as the Chatty desktop app
- Tabs can be moved by dragging (touch: press and hold, keyboard: Ctrl+Shift+arrow)
- Login page with several users, each with their own channels and Twitch account
- Works on phones, light and dark theme

## Installation on Unraid

### Option A: Install the template (recommended)

Current Unraid versions no longer have the "Template Repositories" field, so the template file is copied onto the flash drive once:

1. Open the Unraid **Terminal** (`>_` icon, top right) and run:

   ```bash
   wget -O /boot/config/plugins/dockerMan/templates-user/my-Chatty.xml \
     https://raw.githubusercontent.com/riseitG/docker-chatty/main/unraid/chatty.xml
   ```

2. **Docker** → **Add Container** → in the **Template** dropdown, under *User templates*, select **Chatty**.
3. Set **Admin username** and **Admin password**, check the AppData path → **Apply**.
4. Open the WebUI via the container icon (default: `http://<unraid-ip>:5800`).

The template only needs to be installed once. Later image updates show up in Unraid as "Update ready" on their own.

### Option B: Manual

**Add Container** → repository `ghcr.io/riseitg/docker-chatty:latest`, port `5800`, path `/config`, variables `USER_ID=99`, `GROUP_ID=100`, `WEB_USERNAME` and `WEB_PASSWORD`.

## Docker / Docker Compose

```sh
docker run -d \
  --name chatty \
  -p 5800:5800 \
  -e USER_ID=99 -e GROUP_ID=100 -e TZ=Europe/Berlin \
  -e WEB_USERNAME=admin -e WEB_PASSWORD=<password> \
  -e TWITCH_CLIENT_ID=<client id> \
  -v /path/to/config:/config \
  ghcr.io/riseitg/docker-chatty:latest
```

Or with [docker-compose.yml](docker-compose.yml): `docker compose up -d`. Then open `http://<host>:5800`.

## Writing in chat

Reading works right away. Writing needs a (free) Twitch app:

1. At [dev.twitch.tv/console/apps](https://dev.twitch.tv/console/apps), register an application: any name, OAuth redirect URL `http://localhost`, client type **Public**.
2. Set its client ID as `TWITCH_CLIENT_ID`.
3. On the page, click **Connect Twitch** and confirm the code on Twitch.

The client ID is only needed once per container. Every user connects their own Twitch account.

## Variables and data

| Variable | Default | |
|---|---|---|
| `WEB_USERNAME` / `WEB_PASSWORD` | empty | Admin account. If both are set, the page requires a login |
| `TWITCH_CLIENT_ID` | empty | Client ID of the Twitch app, needed to write |
| `LOG_JOINS_PARTS` | `0` | `1` = also write joins and parts to the log files |
| `LOG_SPLIT` | `never` | `daily`, `weekly` or `monthly` = separate log files |
| `TZ` | `Etc/UTC` | Time zone of the logs, e.g. `Europe/Berlin` |
| `USER_ID` / `GROUP_ID` | `1000` / `1000` | User the app runs as. On Unraid `99` / `100` (the template does this) |
| `UMASK` | `0022` | Umask for created files |

| Path | Content |
|---|---|
| `/config/chatty/logs` | Chat logs, one file per channel (`#channel.log`) |
| `/config/chatty-web` | Users, open channels and Twitch logins |

## Users

The account from `WEB_USERNAME` / `WEB_PASSWORD` is always an admin and can only be changed there, so you cannot lock yourself out. Admins create, disable and delete further users with the button at the top right.

Every user has their own channels and their own Twitch login. Passwords are stored as salted hashes in `/config/chatty-web/users.json`.

## Chat log

**Logging is off by default** and is switched on per channel with the **Log** button at the top. Only admins can do that, because all users share the log files. The setting is kept after a restart and when the channel is closed and opened again. Switching off keeps the existing log file, switching on continues it.

While a channel is not logged, the last 50 messages of each person are kept in memory until the server restarts. They are shown when you click a name.

Each tab shows about how much memory its channel takes. Messages and people are limited to roughly 16 MB per channel, after that those who were quiet the longest are forgotten. Point at a tab to see the memory of the whole server.

## Access from the internet

1. **Always set `WEB_USERNAME` and `WEB_PASSWORD`**, with a long random password. Otherwise anyone who can reach the page can write in chat with your Twitch account.
2. **Only expose it via HTTPS**, through a reverse proxy (e.g. Nginx Proxy Manager or SWAG) or a Cloudflare Tunnel, never by forwarding port 5800 directly.
3. Even simpler and safer, if only you need access: a VPN such as Tailscale or WireGuard.

After 5 failed attempts, an address is locked for 15 minutes. Failed attempts are shown in the container log.

## Good to know

- Twitch reports joins and parts in batches every one to two minutes. Channels with more than 1000 viewers get no full user list.
- The account age and followers need a connected Twitch account. "Following since" is only visible in channels you moderate.
- Chat commands such as `/ban` are not supported.

## Switching from the desktop version

Earlier versions of this image ran the Chatty desktop app and streamed its window to the browser. `:latest` is now the web version:

- Logging is off until you switch it on for a channel. Existing logs in `/config/chatty/logs` are then continued. Chatty's other settings are not used, so add your channels again and connect Twitch once.
- `WEB_AUTHENTICATION`, `WEB_AUTHENTICATION_USERNAME` and `WEB_AUTHENTICATION_PASSWORD` still work as the admin account. VNC (port 5900), `DISPLAY_*`, `DARK_MODE`, `KEEP_APP_RUNNING` and `CHATTY_JAVA_OPTS` no longer have a function.
- The desktop version remains available as `ghcr.io/riseitg/docker-chatty:0.28`, but is no longer updated.

## Development

```bash
cd app && npm test                  # tests, needs Node 22 or newer, no packages to install
docker build -t docker-chatty .     # build the image
```

```
Dockerfile               Node on Alpine, no further packages
app/server.mjs           web server, users and settings
app/lib/                 Twitch connection, logs, accounts
app/public/              the web page
app/test/                tests
docker-compose.yml       running without the Unraid template
unraid/                  Unraid template + icon
```

[`.github/workflows/build.yml`](.github/workflows/build.yml) tests every change to `main` and publishes it as `:latest`. It also runs once a week to pick up security updates of the base image.

## License / Credits

The idea, the log format and the icon come from [Chatty](https://github.com/chatty/chatty) © tduva and contributors ([GPL-3.0](https://github.com/chatty/chatty/blob/master/LICENSE)). This project is an independent web client and is not affiliated with the Chatty developers or Twitch. Please report problems [here](https://github.com/riseitG/docker-chatty/issues), not to Chatty.
