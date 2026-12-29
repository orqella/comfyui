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

Opens a local ComfyUI server as an Orqella app surface, with the stock graph
editor on desktop and the optional touch-first
[CueForge](https://github.com/cosmicbuffalo/comfyui-mobile-frontend) interface on
phones. When ComfyUI is offline, the module can start a local installation
using a configured command or a detected desktop app or service.

## What it does

- Opens the same ComfyUI server on two paths: `/` for the desktop editor and
  `/mobile` for CueForge when it is installed.
- Creates and keeps its own Orqella app mount through `proxy.configure`, so
  there is no `config.toml` editing or daemon restart.
- Detects whether CueForge is available at the mobile path. Automatic routing
  falls back to the desktop UI on phones when it is not installed.
- Starts a local ComfyUI install when it is offline using a configurable launch
  command, an auto-detected ComfyUI Desktop server install, a Linux
  `comfyui.service` user unit, or a common `~/ComfyUI` virtualenv checkout.
  Optional auto-start on page load.
- Picks the interface from the client and screen: the mobile app and narrow
  touch screens get CueForge when available, everything else gets the graph
  editor.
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
- `backend` starts the status and launcher helper. The helper runs unsandboxed
  because launching a local ComfyUI process needs the desktop session and host
  paths; review and acknowledge the policy in the permission sheet.
- `node.proxy:comfyui` and `node.proxy.manage:comfyui` create and read the app
  mount.
- `storage` remembers the per-device interface choice.

You can leave `backend` off to use an existing proxy mount with `app.open` and
`node.proxy:comfyui`; the page then opens ComfyUI without queue readings or
launching.

Open **ComfyUI** from the sidebar. The mount is created the first time the page
loads, or from **Settings → Modules → ComfyUI → Set up proxy**.

## Requirements

- **Orqella 0.17.4 or newer.** The mount needs `rewrite_origin` (0.17.0),
  same-origin fetch metadata for the desktop client (0.17.2), and raw encoded
  paths for ComfyUI's workflow API (0.17.4). Orqella Desktop 0.4.5 or newer is
  recommended for the desktop app surface.
- **ComfyUI** reachable from the selected machine, either already running or
  startable from this machine. The default URL is `http://127.0.0.1:8188`.
- **CueForge** (`comfyui-mobile-frontend`) is optional; it provides `/mobile`.
  The desktop path works without it. To install it and restart ComfyUI:

  ```bash
  cd /path/to/ComfyUI/custom_nodes
  git clone --depth 1 --branch v3.5.1 \
    https://github.com/cosmicbuffalo/comfyui-mobile-frontend.git
  ```

  CueForge is a custom node, not a second process: it serves `/mobile` from the
  same server.

- For faster mobile loads, start ComfyUI with
  `--enable-compress-response-body`. With a normal custom-node set,
  `/object_info` is several megabytes and compresses well.

Launching is optional. If it is disabled or not configured, the page shows the
URL and a start hint; ComfyUI can still be running on another machine or started
manually.

## Starting ComfyUI

The module can start ComfyUI on the machine selected in Orqella when the
ComfyUI URL points at that machine. It never starts a remote server from a URL
on another host. The launcher fields are in **Settings → Modules → ComfyUI**:

| Field | Default | Meaning |
| --- | --- | --- |
| Starting ComfyUI | Automatic | `auto` uses the launch command or detects one; `disabled` hides the Start button |
| Launch command | blank | Shell command that starts local ComfyUI |
| Launch working directory | blank | Directory for the command (supports `~`); defaults to your home directory |
| Start ComfyUI when it is offline | off | Start on page load when the server is not running |

Set **Launch command** and **Launch working directory** for your install. The
command runs in your user session as your OS user, with your normal home
directory and graphical session environment. Output is written to the module
data directory (`data/launch.log`) and shown if the command exits with an error.

Common setups:

- **ComfyUI Desktop** (`comfyui-electron` / `comfy-desktop`): the module reads
  the Desktop settings (`settings.json`) to find its installed `ComfyUI`
  directory and starts that install's Python server directly with its `.venv`,
  input, and output directories. This is headless: it does not open the
  Desktop home window, and it works on a machine where Orqella was started by
  a systemd user service. If auto-detection does not find your install, set the
  working directory to the install root (the folder containing `ComfyUI`) and
  run the `.venv` Python directly, for example
  `ComfyUI/.venv/bin/python -s ComfyUI/main.py --listen 127.0.0.1 --port 8188 --disable-auto-launch`
  on Linux/macOS or
  `ComfyUI\.venv\Scripts\python.exe -s ComfyUI\main.py --port 8188 --disable-auto-launch`
  on Windows. Starting the Desktop Electron app alone is not used because it
  opens the home window without necessarily starting the local server.
- **Manual git + virtualenv**: set the working directory to your ComfyUI folder
  and the command to the interpreter and entrypoint, for example
  `.venv/bin/python main.py --listen 127.0.0.1 --port 8188`
  (`venv\Scripts\python.exe main.py --port 8188` on Windows). A standard
  `~/ComfyUI` or `~/comfyui` checkout with `.venv`/`venv` is auto-detected.
- **Windows portable**: set the working directory to
  `C:\path\ComfyUI_windows_portable` and the command to `run_nvidia_gpu.bat`,
  `run_amd_gpu.bat`, or `run_cpu.bat`. A standard
  `~/ComfyUI_windows_portable` folder is auto-detected.
- **Linux systemd user service**: if
  `~/.config/systemd/user/comfyui.service` exists, it is auto-detected as
  `systemctl --user start comfyui.service`. You can also enter
  `systemctl --user start comfyui` yourself.

If the ComfyUI URL has a custom port, include the same port in the command for
manual installs. For auto-detected Desktop installs the module passes the URL's
host and port to the server. On Linux, when Orqella runs as a systemd user
service without desktop environment variables, the launcher also discovers the
active Wayland/X11 socket and session bus for commands that open a window.

## How it works

The module is a launcher and status surface; it does not proxy ComfyUI itself.
It asks Orqella for one app mount and opens it on a path:

| Client | Path | Interface |
| --- | --- | --- |
| Desktop app or browser | `/` | Stock ComfyUI graph editor |
| Mobile app or narrow touch screen | `/mobile` | CueForge when detected |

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
| Start ComfyUI when it is offline | off | Start ComfyUI on page load when local and offline |
| Starting ComfyUI | Automatic | Use the command/detection, or disable launching |
| Launch command | blank | Command that starts local ComfyUI |
| Launch working directory | blank | Directory for the launch command |
| Phone interface | Automatic | `auto`, `always` (CueForge everywhere), or `never` (desktop everywhere) |
| Mobile path | `/mobile` | CueForge base path |
| Desktop path | `/` | Stock UI path |

The page's **Mobile UI** and **Desktop UI** buttons set a per-device override;
**Automatic** clears it. The setting is stored with the module's `storage`
permission, per machine.

## Status and actions

The sidecar exposes:

- `GET /health` for the daemon readiness probe.
- `GET /api/status?url=...&mobile_path=...` for queue counts, VRAM and RAM,
  server version and device, mobile frontend availability, up to three recent
  output thumbnails, and launcher state. Results are cached for three seconds;
  pass `fresh=1` to bypass the cache.
- `POST /api/interrupt` to interrupt the running prompt.
- `POST /api/clear` to clear the pending queue.
- `POST /api/launch` with `{ "url": "..." }` to start the configured local
  ComfyUI installation.
- `GET /api/launch/status?url=...` for the configured/detected launcher and
  current launch process state.

The page uses the status endpoint for its card, shows **Start ComfyUI** when the
server is offline and a local launcher is available, and adds an **Interrupt**
button while a prompt is running. The overview card refreshes every 20 seconds
and opens the app surface, falling back to the module page when the mount does
not exist yet.

## Security

The helper runs unsandboxed because starting a local ComfyUI process needs the
host desktop session, user environment, and interpreter paths outside a
filesystem sandbox. Granting `backend` therefore requires acknowledging the
unsandboxed policy. The helper is stdlib-only, binds `127.0.0.1`, requires the
daemon's `X-Orqella-Module-Token` on every route except `/health`, writes only
its launch log under the module data directory, and makes only the ComfyUI
requests needed for status and queue actions.

The launch command comes only from the module's saved settings or local
auto-detection; request bodies can supply the ComfyUI URL but never a command.
The launched process runs with the logged-in user's home directory restored
(the sidecar itself gets a private module home), without the module token in
its environment, and only when the ComfyUI URL resolves to the same machine.
Launching is skipped for remote URLs. The helper does not stop or kill
ComfyUI and does not install custom nodes.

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
curl -s -H 'X-Orqella-Module-Token: dev' \
  'http://127.0.0.1:8199/api/status?url=http%3A%2F%2F127.0.0.1%3A8188'
curl -s -X POST -H 'X-Orqella-Module-Token: dev' -H 'Content-Type: application/json' \
  -d '{"url":"http://127.0.0.1:8188"}' http://127.0.0.1:8199/api/launch
```

Layout:

```text
module.toml          manifest, permissions, config fields
ui/index.html        page: launcher, status, recent outputs
ui/app.js            proxy setup, device routing, app.open, launch polling
ui/overview.html     dashboard card
ui/settings.html     connection panel, launcher and proxy setup
backend/server.py    stdlib sidecar over the ComfyUI HTTP API and local launcher
```

## Limitations

- Launching requires `backend` access; a proxy-only setup with `backend` off
  still opens ComfyUI but cannot show queue counts or start it.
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
