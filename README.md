<p align="center">
  <a href="https://orqella.io">
    <img src="logo.png" alt="Orqella" width="96">
  </a>
</p>

<h1 align="center">ComfyUI</h1>

<p align="center">
  <a href="https://orqella.io">Website</a> ·
  <a href="https://github.com/orqella/orqella#install">Quick start</a> ·
  <a href="https://github.com/orqella/orqella#modules">Modules</a> ·
  <a href="https://github.com/orqella/orqella#desktop-client">Desktop client</a> ·
  <a href="https://orqella.io/docs/">Documentation</a>
</p>

![The ComfyUI module page showing server status, queue, VRAM, recent output, and launch controls](docs/screenshot.png)

Opens ComfyUI as an Orqella app surface, with the stock graph editor on desktop
and the touch-first [CueForge](https://github.com/cosmicbuffalo/comfyui-mobile-frontend)
interface on phones.

## What it does

- Opens the same ComfyUI server on two paths: `/` for the desktop editor and
  `/mobile` for CueForge.
- Creates and keeps its own Orqella app mount through `proxy.configure`, so
  there is no `config.toml` editing or daemon restart.
- Picks the interface from the client and screen: the mobile app and narrow
  touch screens get CueForge, everything else gets the graph editor.
- Remembers a per-device **Mobile UI** / **Desktop UI** choice, with
  **Automatic** to go back to screen-based routing.
- Shows live queue counts, VRAM, the server device, and recent output
  thumbnails, and can interrupt a running prompt.
- Uses the selected Orqella theme for its page, card, and settings surfaces.

## Install

From the module index, use **Settings → General → Install module**, or install
the repository directly:

```bash
orqella module install https://github.com/orqella/comfyui
```

Then approve the module in **Settings → Modules → ComfyUI**:

- `app.open` opens the full app surface.
- `backend` starts the status sidecar.
- `node.proxy:comfyui` and `node.proxy.manage:comfyui` create and read the app
  mount.
- `storage` remembers the per-device interface choice.

Open **ComfyUI** from the sidebar. The mount is created the first time the page
loads, or from **Settings → Modules → ComfyUI → Set up proxy**.

## Requirements

- **Orqella 0.17.4 or newer.** The mount needs `rewrite_origin` (0.17.0),
  same-origin fetch metadata for the desktop client (0.17.2), and raw encoded
  paths for ComfyUI's workflow API (0.17.4). Orqella Desktop 0.4.5 or newer is
  recommended for the desktop app surface.
- **ComfyUI** running and reachable from the selected machine. The default is
  `http://127.0.0.1:8188`.
- **CueForge** (`comfyui-mobile-frontend`) installed in ComfyUI for the mobile
  path. The desktop path works without it:

  ```bash
  cd /path/to/ComfyUI/custom_nodes
  git clone --depth 1 --branch v3.5.1 \
    https://github.com/cosmicbuffalo/comfyui-mobile-frontend.git
  ```

  Restart ComfyUI afterwards. CueForge is a custom node, not a second process:
  it serves `/mobile` from the same server.

- For faster mobile loads, start ComfyUI with
  `--enable-compress-response-body`. With a normal custom-node set,
  `/object_info` is several megabytes and compresses well.

The module does not start, stop, or install ComfyUI. If it is offline, the page
shows the URL and a start hint for the selected machine.

## How it works

The module is a launcher and status surface; it does not proxy ComfyUI itself.
It asks Orqella for one app mount and opens it on a path:

| Client | Path | Interface |
| --- | --- | --- |
| Desktop app or browser | `/` | Stock ComfyUI graph editor |
| Mobile app or narrow touch screen | `/mobile` | CueForge |

The mount is configured with `websocket: true`, `frame: false`, and
`rewrite_origin: true`. ComfyUI rejects a request whose browser `Origin` does
not match the loopback `Host` it sees behind a proxy, and rejects
`Sec-Fetch-Site: cross-site` before its app loads. The proxy is the
authenticated boundary, so `rewrite_origin` presents ComfyUI's own origin and
same-origin fetch metadata instead. Without it the UI loads and then returns
403 on queue, upload, and the WebSocket upgrade.

The sidecar talks to ComfyUI over loopback because module frames cannot call it
directly: the frame is sandboxed, ComfyUI sends no CORS headers, and on a phone
`127.0.0.1` is the phone.

## Settings

| Field | Default | Meaning |
| --- | --- | --- |
| ComfyUI URL | `http://127.0.0.1:8188` | Where ComfyUI listens on the selected machine |
| Open ComfyUI automatically | on | Open the app surface as soon as the page loads |
| Phone interface | Automatic | `auto`, `always` (CueForge everywhere), or `never` (desktop everywhere) |
| Mobile path | `/mobile` | CueForge base path |
| Desktop path | `/` | Stock UI path |

The page's **Mobile UI** and **Desktop UI** buttons set a per-device override;
**Automatic** clears it. The setting is stored with the module's `storage`
permission, per machine.

## Status and actions

The sidecar exposes:

- `GET /health` for the daemon readiness probe.
- `GET /api/status?url=...` for queue counts, VRAM and RAM, server version and
  device, and up to three recent output thumbnails. Results are cached for
  three seconds.
- `POST /api/interrupt` to interrupt the running prompt.
- `POST /api/clear` to clear the pending queue.

The page uses the status endpoint for its card and adds an **Interrupt** button
while a prompt is running. The overview card refreshes every 20 seconds and
opens the app surface, falling back to the module page when the mount does not
exist yet.

## Security

The optional helper requests filesystem sandboxing. Check the effective policy
before granting `backend`; Windows and hosts with sandboxing disabled may
still run it as your OS user. The helper communicates over the host network.
It uses the Python standard library, binds `127.0.0.1` and requires the
daemon's `X-Orqella-Module-Token` except on `/health`. Queue actions affect
the configured ComfyUI server.

On Linux the helper needs bubblewrap and a system Python visible inside the
sandbox. A Python installed only under your home directory may be invisible.
If startup fails, check the helper log. Leave the helper off to use an
existing proxy with `app.open` and `node.proxy:comfyui`.

`rewrite_origin` is a sensitive mount option. It presents the upstream origin
and same-origin fetch metadata, and should stay off for apps that rely on the
browser origin for their own CSRF policy. Requests still reach ComfyUI only
through the authenticated Orqella proxy.

The page never receives the sidecar token, the daemon's admin token, or the
session cookie. All status goes through `backend.request`.

## Development

```bash
orqella module check .
orqella module dev .
```

The sidecar can be exercised without the daemon:

```bash
ORQELLA_MODULE_PORT=8199 ORQELLA_MODULE_TOKEN=dev \
  ORQELLA_MODULE_CONFIG='{"base_url":"http://127.0.0.1:8188"}' \
  python3 backend/server.py &
curl -s -H 'X-Orqella-Module-Token: dev' http://127.0.0.1:8199/api/status
```

Layout:

```text
module.toml          manifest, permissions, config fields
ui/index.html        page: launcher, status, recent outputs
ui/app.js            proxy setup, device routing, app.open
ui/overview.html     dashboard card
ui/settings.html     connection panel and proxy setup
backend/server.py    stdlib sidecar over the ComfyUI HTTP API
```

## Limitations

- Recent-output thumbnails are images only; video outputs are not decoded.
- The daemon proxy caps request bodies at 64 MB, so very large video inputs
  fail through the app surface.
- Queue progress comes from the WebSocket inside the app surface; the card only
  shows counts.
- Push notifications and camera capture depend on the client. They are not
  available in an embedded browser frame; test them in the Orqella mobile app.
- ComfyUI cloud sign-in is not required for local use. The desktop client
  blocks the hidden Firebase auth iframe that the stock frontend loads.

## License

MIT. CueForge is a separate MIT-licensed ComfyUI custom node and is not
vendored here.
