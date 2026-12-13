#!/usr/bin/env python3
"""ComfyUI module sidecar.

The sidecar is a thin, read-mostly adapter over the ComfyUI HTTP API. The
module page and overview card cannot call ComfyUI directly: the shell frame is
sandboxed, ComfyUI sends no CORS headers, and on a phone ``127.0.0.1`` is the
phone. It exposes:

    GET  /health          daemon health probe
    GET  /api/status      queue, VRAM, and recent output thumbnails
    POST /api/interrupt   interrupt the running prompt
    POST /api/clear       clear the pending queue

The ComfyUI base URL comes from the module settings and is passed by the page
on each request, so changing settings does not need a sidecar restart.
"""
from __future__ import annotations

import base64
import hmac
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlparse
from urllib.request import Request, urlopen

TOKEN = os.environ.get("ORQELLA_MODULE_TOKEN", "")
try:
    CONFIG = json.loads(os.environ.get("ORQELLA_MODULE_CONFIG") or "{}")
except json.JSONDecodeError:
    CONFIG = {}

DEFAULT_BASE = str(CONFIG.get("base_url") or "http://127.0.0.1:8188").strip()
CACHE_TTL = 3.0
MAX_THUMB = 180 * 1024
THUMBS = 3
HTTP_TIMEOUT = 4.0
IMAGE_SUFFIXES = (".png", ".jpg", ".jpeg", ".webp", ".bmp")

CACHE: dict[str, dict[str, object]] = {}
CACHE_LOCK = threading.Lock()


def normalize_base(value: str) -> str:
    raw = str(value or "").strip().rstrip("/")
    parsed = urlparse(raw)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("ComfyUI URL must be an http(s) URL")
    if parsed.username or parsed.password:
        raise ValueError("ComfyUI URL may not embed credentials")
    return raw


def base_from_query(query: dict[str, list[str]]) -> str:
    if query.get("url"):
        return normalize_base(query["url"][0])
    return normalize_base(DEFAULT_BASE)


def fetch_json(base: str, path: str, timeout: float = HTTP_TIMEOUT) -> object:
    request = Request(base + path, headers={"Accept": "application/json"})
    with urlopen(request, timeout=timeout) as response:
        return json.load(response)


def fetch_bytes(url: str, timeout: float = HTTP_TIMEOUT) -> bytes | None:
    request = Request(url, headers={"Accept": "image/webp,image/jpeg,image/png"})
    with urlopen(request, timeout=timeout) as response:
        length = response.headers.get("Content-Length")
        if length and int(length) > MAX_THUMB:
            return None
        data = response.read(MAX_THUMB + 1)
        return data if len(data) <= MAX_THUMB else None


def post_json(base: str, path: str, payload: dict) -> object:
    body = json.dumps(payload).encode("utf-8")
    request = Request(
        base + path,
        data=body,
        headers={"Content-Type": "application/json", "Accept": "application/json"},
        method="POST",
    )
    with urlopen(request, timeout=HTTP_TIMEOUT) as response:
        raw = response.read()
        return json.loads(raw) if raw else {}


def recent_outputs(history: object) -> list[dict[str, str]]:
    if not isinstance(history, dict):
        return []
    found: list[dict[str, str]] = []
    seen: set[tuple[str, str, str]] = set()
    for entry in reversed(list(history.values())):
        if not isinstance(entry, dict):
            continue
        outputs = entry.get("outputs")
        if not isinstance(outputs, dict):
            continue
        for node in outputs.values():
            if not isinstance(node, dict):
                continue
            for items in node.values():
                if not isinstance(items, list):
                    continue
                for item in items:
                    if not isinstance(item, dict):
                        continue
                    filename = str(item.get("filename") or "")
                    if not filename.lower().endswith(IMAGE_SUFFIXES):
                        continue
                    subfolder = str(item.get("subfolder") or "")
                    kind = str(item.get("type") or "output")
                    key = (filename, subfolder, kind)
                    if key in seen:
                        continue
                    seen.add(key)
                    found.append({"filename": filename, "subfolder": subfolder, "type": kind})
    return found


def thumbnail(base: str, item: dict[str, str]) -> str:
    params = "filename={}&subfolder={}&type={}&preview=webp;65".format(
        _quote(item["filename"]), _quote(item["subfolder"]), _quote(item["type"])
    )
    try:
        data = fetch_bytes(f"{base}/view?{params}")
    except (HTTPError, URLError, OSError, ValueError):
        return ""
    if not data:
        return ""
    return "data:image/webp;base64," + base64.b64encode(data).decode("ascii")


def _quote(value: str) -> str:
    from urllib.parse import quote

    return quote(value, safe="")


def collect_status(base: str) -> dict:
    stats = fetch_json(base, "/system_stats")
    queue = fetch_json(base, "/queue")
    history = fetch_json(base, "/history?max_items=8")

    system = stats.get("system", {}) if isinstance(stats, dict) else {}
    devices = stats.get("devices", []) if isinstance(stats, dict) else []
    device = devices[0] if devices and isinstance(devices[0], dict) else {}
    running = queue.get("queue_running", []) if isinstance(queue, dict) else []
    pending = queue.get("queue_pending", []) if isinstance(queue, dict) else []

    latest = []
    for item in recent_outputs(history)[:THUMBS]:
        data = thumbnail(base, item)
        if data:
            latest.append(
                {
                    "filename": item["filename"],
                    "type": item["type"],
                    "data": data,
                }
            )
        if len(latest) >= THUMBS:
            break

    return {
        "ok": True,
        "url": base,
        "base_url": base,
        "version": str(system.get("comfyui_version") or ""),
        "os": str(system.get("os") or ""),
        "device": str(device.get("name") or device.get("type") or ""),
        "vram_total": int(device.get("vram_total") or 0),
        "vram_free": int(device.get("vram_free") or 0),
        "ram_total": int(system.get("ram_total") or 0),
        "ram_free": int(system.get("ram_free") or 0),
        "queue": {"running": len(running), "pending": len(pending)},
        "latest": latest,
    }


def status_for(base: str) -> dict:
    now = time.monotonic()
    with CACHE_LOCK:
        cached = CACHE.get(base)
        if cached and now - float(cached["at"]) < CACHE_TTL:
            return dict(cached["value"])  # type: ignore[arg-type]
    try:
        value = collect_status(base)
    except (HTTPError, URLError, OSError, ValueError, json.JSONDecodeError) as error:
        value = {"ok": False, "url": base, "base_url": base, "error": _error_text(error)}
    with CACHE_LOCK:
        CACHE[base] = {"at": now, "value": value}
    return dict(value)


def invalidate(base: str) -> None:
    with CACHE_LOCK:
        CACHE.pop(base, None)


def _error_text(error: Exception) -> str:
    if isinstance(error, HTTPError):
        return f"ComfyUI returned HTTP {error.code}"
    if isinstance(error, URLError):
        return "ComfyUI is not reachable"
    return str(error) or "ComfyUI is not reachable"


class Handler(BaseHTTPRequestHandler):
    server_version = "OrqellaComfyUI/0.1"

    def log_message(self, fmt: str, *args: object) -> None:  # noqa: A003
        return

    def send_json(self, status: int, payload: object) -> None:
        data = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def authorized(self) -> bool:
        supplied = self.headers.get("X-Orqella-Module-Token") or ""
        if TOKEN and hmac.compare_digest(supplied, TOKEN):
            return True
        self.send_json(401, {"error": "unauthorized"})
        return False

    def read_json(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0:
            return {}
        if length > 64 * 1024:
            raise ValueError("request is too large")
        value = json.loads(self.rfile.read(length) or b"{}")
        if not isinstance(value, dict):
            raise ValueError("JSON object required")
        return value

    def do_GET(self) -> None:  # noqa: N802
        if not self.authorized():
            return
        parsed = urlparse(self.path)
        try:
            if parsed.path == "/health":
                return self.send_json(200, {"ok": True})
            if parsed.path == "/api/status":
                return self.send_json(200, status_for(base_from_query(parse_qs(parsed.query))))
            return self.send_json(404, {"error": "not found"})
        except ValueError as error:
            return self.send_json(400, {"error": str(error)})
        except Exception as error:  # noqa: BLE001 - API boundary
            return self.send_json(500, {"error": str(error)})

    def do_POST(self) -> None:  # noqa: N802
        if not self.authorized():
            return
        parsed = urlparse(self.path)
        try:
            payload = self.read_json()
            base = normalize_base(
                str(payload.get("url") or DEFAULT_BASE)
            )
            if parsed.path == "/api/interrupt":
                post_json(base, "/interrupt", {})
                invalidate(base)
                return self.send_json(200, {"ok": True})
            if parsed.path == "/api/clear":
                post_json(base, "/queue", {"clear": True})
                invalidate(base)
                return self.send_json(200, {"ok": True})
            return self.send_json(404, {"error": "not found"})
        except ValueError as error:
            return self.send_json(400, {"error": str(error)})
        except (HTTPError, URLError, OSError) as error:
            return self.send_json(502, {"error": _error_text(error)})
        except Exception as error:  # noqa: BLE001 - API boundary
            return self.send_json(500, {"error": str(error)})


def main() -> None:
    port = int(os.environ["ORQELLA_MODULE_PORT"])
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    server.serve_forever()


if __name__ == "__main__":
    main()
