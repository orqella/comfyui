# Agent notes — ComfyUI module

## Shape

```text
module.toml          manifest, permissions, config fields
ui/index.html        page: launcher, status, recent outputs
ui/app.js            proxy setup, device routing, app.open
ui/overview.html     dashboard card
ui/overview.js       card refresh and open
ui/settings.html     custom settings panel (connection + proxy)
ui/settings.js
backend/server.py    stdlib sidecar over the ComfyUI HTTP API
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
- **The base URL is passed per request** (`/api/status?url=...`) so a settings
  change does not need a sidecar restart. Validate it with `normalize_base`.
- **Sidecar auth:** every route except `/health` requires
  `X-Orqella-Module-Token`; the daemon injects it. Do not log it.
- **No writes outside the module.** The sidecar is read-mostly; interrupt and
  clear are the only state-changing calls.

## Testing notes

- `python3 -m py_compile backend/server.py`
- Start the sidecar standalone with the env block in `README.md` and curl
  `/api/status` while ComfyUI runs.
- `orqella module check .` validates the manifest and assets.
- End-to-end: approve permissions, load the page, confirm the mount appears in
  `config.toml` with `rewrite_origin = true`, and confirm the app surface loads
  the stock UI at `/` and CueForge at `/mobile`.
- Verify the 403 regression explicitly: with `rewrite_origin = false`, a
  browser-origin `GET /queue` through the mount returns 403; with it true, 200.

## Scope

Generic module. The ComfyUI URL is configurable, so it works on peers. Machine
specifics (unit flags, custom-node installs) belong to the ComfyUI install, not
to this repository.
