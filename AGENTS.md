# Agent notes — ComfyUI module

## Shape

```text
module.toml          manifest, permissions, config fields
ui/index.html        page: launcher, status, recent outputs
ui/app.js            proxy setup, device routing, app.open, launch polling
ui/overview.html     dashboard card
ui/overview.js       card refresh and open
ui/settings.html     custom settings panel (connection, launcher, proxy)
ui/settings.js
backend/server.py    stdlib sidecar over the ComfyUI HTTP API and local launcher
```

`ui/app.css` is shared by the page, card, and settings panel. The host renders
the generated config fields in addition to `settings.html`; do not duplicate
them there.

## Contracts

- **Proxy mount id is `comfyui`.** It is baked into the permissions
  (`node.proxy:comfyui`, `node.proxy.manage:comfyui`), so renaming it requires a
  manifest change and a re-approval.
- **`rewrite_origin: true` is mandatory** on `proxy.configure`. ComfyUI's
  origin middleware compares `Host` and `Origin` on every request that carries
  one, and the Orqella proxy strips `Host`. Without the flag the UI loads and
  then returns 403 on `/queue`, `/prompt`, and the `/ws` upgrade.
- **The mobile path needs 0.17.1; the desktop client needs 0.17.2; saved workflows need 0.17.4.** Earlier proxies dropped the
  trailing slash, so `/mobile/` forwarded as `/mobile`, which CueForge
  redirects back to `/mobile/` — an infinite loop. The desktop client's app
  origins are separate loopback IPs (cross-site), so 0.17.2 also presents
  `Sec-Fetch-Site: same-origin`; without it ComfyUI returns 403 before its app
  loads and the surface is blank. Workflow loading also needs 0.17.4, which
  keeps `%2F` encoded in `/api/userdata/workflows%2F<file>`.
- **No direct ComfyUI fetch from UI code.** Module frames are sandboxed, the
  CSP allows `connect-src 'self' ws: wss:`, and ComfyUI has no CORS. All status
  goes through `backend.request`.
- **The base URL and mobile path are passed per request** (`/api/status?url=...&mobile_path=...`)
  so a settings change does not need a sidecar restart. Validate them with
  `normalize_base` and `normalize_mobile_path`.
- **CueForge is optional.** `/api/status` probes the mobile path and reports
  `mobile_available`; Automatic routing falls back to the desktop UI on phones
  when it is absent.
- **Sidecar auth:** every route except `/health` requires
  `X-Orqella-Module-Token`; the daemon injects it. Do not log it.
- **Launch command only comes from saved module settings or local
  auto-detection**, never from a request body. `POST /api/launch` accepts only
  the base URL. The helper requires the base URL to resolve to the local
  machine (loopback, hostname, or local interface address) before launching.
- **The sidecar is intentionally unsandboxed** (`backend.sandbox = false`) so
  the launcher can use the host graphical session, user home, and interpreter
  paths. It restores `HOME`/`USERPROFILE` from `ORQELLA_HOST_HOME` for the child
  process, strips module credentials from the child environment, discovers the
  Linux Wayland/X11 socket when the daemon service lacks display variables,
  spawns detached, and writes only `data/launch.log`. Granting `backend` needs
  `sandbox_acknowledged`.
- **No writes outside the module.** Interrupt and clear are the state-changing
  ComfyUI calls; launching only starts the configured local process and never
  kills it.
- **No hardcoded user paths or service names in UI code.** Launcher hints come
  from the sidecar status (`launch.command`, `launch.reason`), and the settings
  page shows the configured/detected command.
- **Desktop auto-detection starts the install's Python server**, not the
  Electron app. It reads Desktop `settings.json` to locate the install root and
  passes the install's input/output directories. Do not reintroduce
  `comfy-desktop` as the default command: it opens a home window without
  necessarily starting a server.
- **ComfyUI API prefix compatibility:** the helper tries `/api/...` routes
  first and falls back to legacy unprefixed routes on 404, so it supports both
  older and newer ComfyUI servers without deprecation warnings.

## Testing notes

- `python3 -m py_compile backend/server.py`
- Start the sidecar standalone with the env block in `README.md` and curl
  `/api/status` while ComfyUI runs. Exercise `/api/launch` with
  `launch_command` set to a harmless test command or the local ComfyUI launcher;
  confirm `data/launch.log`, exit status, and the local-URL check.
- `orqella module check .` validates the manifest and assets.
- End-to-end: approve permissions, load the page, confirm the mount appears in
  `config.toml` with `rewrite_origin = true`, and confirm the app surface loads
  the stock UI at `/` and CueForge at `/mobile` when installed.
- Offline: confirm **Start ComfyUI** appears only when a local launcher is
  available, launching starts the process, the page waits and then opens, and a
  failing command shows the log. Confirm a remote `base_url` disables launch.
- Verify the 403 regression explicitly: with `rewrite_origin = false`, a
  browser-origin `GET /queue` through the mount returns 403; with it true, 200.
- Tests live in `tests/`: `reconnect.mjs` covers permission/context handling
  and `sandbox.mjs` covers the unsandboxed backend acknowledgement. UI-only
  changes can be checked with node syntax checks and Playwright mocks.

## Scope

Generic module for local ComfyUI installations (Desktop, manual/venv, portable,
systemd user service). The ComfyUI URL and launcher are configurable, so it
works on peers and on other machines. Machine specifics (unit flags,
custom-node installs, exact paths) belong to module settings or the ComfyUI
install, not to this repository. Cloud ComfyUI is out of scope.
