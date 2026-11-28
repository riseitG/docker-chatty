# docker-chatty

A Docker image for [Chatty](https://github.com/chatty/chatty), the Twitch chat client, that you open in a web browser. It runs the Chatty desktop app inside the container and shows it through a browser-based GUI ([jlesage/baseimage-gui](https://github.com/jlesage/docker-baseimage-gui)), which makes it a good fit for home servers such as Unraid.

The image rebuilds itself automatically: a GitHub Actions workflow checks every day for a new Chatty release and publishes an updated image to the GitHub Container Registry.

## Usage

```sh
docker run -d \
  --name chatty \
  -p 5800:5800 \
  -v /path/to/config:/config \
  ghcr.io/riseitg/docker-chatty:latest
```

Then open `http://<host>:5800` in your browser.

### Docker Compose

```yaml
services:
  chatty:
    image: ghcr.io/riseitg/docker-chatty:latest
    container_name: chatty
    ports:
      - "5800:5800"
    volumes:
      - ./config:/config
    restart: unless-stopped
```

## Configuration

### Volumes

| Path | Description |
| --- | --- |
| `/config` | Persistent data. Chatty's settings, login and logs are stored in `/config/chatty`. |

### Ports

| Port | Description |
| --- | --- |
| `5800` | Web interface (browser access to the GUI) |
| `5900` | VNC (optional, for a VNC client) |

### Environment variables

The base image provides a number of options, for example:

| Variable | Description | Default |
| --- | --- | --- |
| `USER_ID` | User ID the app runs as | `1000` |
| `GROUP_ID` | Group ID the app runs as | `1000` |
| `TZ` | Time zone, e.g. `Europe/Berlin` | `Etc/UTC` |
| `DISPLAY_WIDTH` | Width of the app window | `1920` |
| `DISPLAY_HEIGHT` | Height of the app window | `1080` |
| `WEB_AUTHENTICATION` | Set to `1` to require a password for the web interface | `0` |

See the [baseimage-gui documentation](https://github.com/jlesage/docker-baseimage-gui#environment-variables) for the full list.

## Tags

| Tag | Description |
| --- | --- |
| `latest` | Most recent Chatty release |
| `<version>` | A specific Chatty version, e.g. `0.28` |

## Automatic updates

The workflow in [.github/workflows/build.yml](.github/workflows/build.yml):

- runs daily at 03:17 UTC, on every push to `main`, and on demand
- looks up the latest Chatty release on GitHub
- on the daily run, skips the build if an image for that version already exists
- builds the image and pushes it as both `<version>` and `latest`

Images are pushed in the Docker manifest format (not OCI) so that Unraid detects updates reliably.

## Building locally

```sh
docker build --build-arg CHATTY_VERSION=0.28 -t docker-chatty .
```

`CHATTY_VERSION` must match a release tag of Chatty (without the leading `v`).

## Notes

- The image is based on Debian rather than Alpine because Chatty ships native libraries built for glibc.
- Fonts including color emojis (Noto) are installed so chat messages render correctly.

## Credits

Chatty itself is developed in the original repository: [chatty/chatty](https://github.com/chatty/chatty). This project only packages it as a Docker image and is not affiliated with the Chatty developers. Please report problems with Chatty itself (rather than with the image) upstream.
