# ComfyUI

Open ComfyUI from Orqella, with the touch-first **CueForge** interface on
phones and the stock graph editor on desktop.

The module does not run a second server and does not proxy ComfyUI itself. It
creates one Orqella app mount for the machine's ComfyUI and opens it on one of
two paths:

| Device | Path | Interface |
| --- | --- | --- |
| Desktop app / browser | `/` | Stock ComfyUI graph editor |
| Mobile app / narrow touch screen | `/mobile` | [CueForge](https://github.com/cosmicbuffalo/comfyui-mobile-frontend) |

Both paths are the same ComfyUI server. CueForge is a ComfyUI custom node that
serves its own UI at `/mobile`; install it once and the path exists.

## Requirements

- **Orqella 0.17.4 or newer.** The mount needs the `rewrite_origin` proxy
  option: ComfyUI rejects a request whose browser `Origin` does not match the
  loopback `Host` it sees behind a proxy, and only an authenticated Orqella
  proxy can safely present ComfyUI's own origin and same-origin fetch metadata.
  Without it the UI loads and then every queue POST and WebSocket upgrade returns
  403. The desktop client needs 0.17.2: it serves each app on its own loopback
  IP, which browsers mark as cross-site, and earlier proxies let that header
  through. Loading a saved workflow needs 0.17.4, which forwards ComfyUI's
  encoded `workflows%2F<file>` path instead of decoding it into a 404.
- **ComfyUI** reachable from the selected machine. Default `http://127.0.0.1:8188`.
- **CueForge** (`comfyui-mobile-frontend`) installed in ComfyUI's `custom_nodes`
  for the mobile path:
  ```bash
  cd /path/to/ComfyUI/custom_nodes
  git clone --depth 1 --branch v3.5.1 \
    https://github.com/cosmicbuffalo/comfyui-mobile-frontend.git
  ```
  Restart ComfyUI afterwards. The desktop path works without it.

For the fastest mobile loads, start ComfyUI with
`--enable-compress-response-body`; the node catalogue (`/object_info`) is
several megabytes with a normal custom-node set.

## Install

```bash
orqella module dev .          # from this directory, into a running daemon
# or
orqella module install ./     # local folder install
```

Then approve the module's permissions in **Settings → Modules → ComfyUI**:

- `app.open` — open the full app surface
- `backend` — live queue/VRAM status and recent-output thumbnails
- `node.proxy:comfyui`, `node.proxy.manage:comfyui` — create and read its mount

The proxy is created the first time the page loads (or from **Settings →
Modules → ComfyUI → Set up proxy**). No `config.toml` edit or daemon restart is
needed.

## Settings

| Field | Default | Meaning |
| --- | --- | --- |
| ComfyUI URL | `http://127.0.0.1:8188` | Where ComfyUI listens on the selected machine |
| Open ComfyUI automatically | on | Open the app surface when the page loads |
| Phone interface | Automatic | `auto`, `always` (CueForge everywhere), `never` (desktop everywhere) |
| Mobile path | `/mobile` | CueForge base path |
| Desktop path | `/` | Stock UI path |

The page also has per-device **Mobile UI** / **Desktop UI** buttons that
remember the choice for that device; **Automatic** clears it.

## What the cards show

- **Page:** connection state, running/queued counts, VRAM, the server device,
  up to three recent output thumbnails, and an **Interrupt** button while a
  prompt is running.
- **Overview:** queue counts, free VRAM, two recent thumbnails, and an Open
  button that falls back to the module page when the mount does not exist yet.

Status comes from the sidecar, which talks to ComfyUI over loopback. This is
required because module frames cannot call ComfyUI directly (sandboxed origin,
no CORS on ComfyUI, and a phone's `127.0.0.1` is the phone).

## Limitations

- Recent-output thumbnails are images only; video outputs are not decoded.
- Queue progress comes from the WebSocket inside the app surface, not from the
  card. The card shows counts.
- Push notifications and camera capture in CueForge depend on the client. They
  are not available in an embedded browser iframe; test them in the Orqella
  mobile app.
- The daemon proxy caps request bodies at 64 MB, so very large video uploads
  fail through the app surface.

## Development

```bash
orqella module check .
orqella module dev .
```

The sidecar is stdlib-only. `backend/server.py` can be exercised directly:

```bash
ORQELLA_MODULE_PORT=8199 ORQELLA_MODULE_TOKEN=dev \
  ORQELLA_MODULE_CONFIG='{"base_url":"http://127.0.0.1:8188"}' \
  python3 backend/server.py &
curl -s -H 'X-Orqella-Module-Token: dev' http://127.0.0.1:8199/api/status
```
