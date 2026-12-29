#!/usr/bin/env python3
"""ComfyUI module sidecar.

The sidecar is a thin, read-mostly adapter over a local ComfyUI server. The
module page and overview card cannot call ComfyUI directly: the shell frame is
sandboxed, ComfyUI sends no CORS headers, and on a phone ``127.0.0.1`` is the
phone. It exposes:

    GET  /health             daemon health probe
    GET  /api/status         queue, VRAM, mobile frontend, and launch state
    POST /api/interrupt      interrupt the running prompt
    POST /api/clear          clear the pending queue
    POST /api/launch         start the configured local ComfyUI installation
    GET  /api/launch/status  configured or detected launcher and process state

The ComfyUI base URL comes from the module settings and is passed by the page
on each request, so changing settings does not need a sidecar restart. The
launch command comes only from module settings or local auto-detection, never
from the request body.
"""
from __future__ import annotations

import base64
import hmac
import json
import os
import re
import shlex
import shutil
import socket
import stat
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlparse
from urllib.request import Request, urlopen

TOKEN = os.environ.get("ORQELLA_MODULE_TOKEN", "")
try:
    CONFIG = json.loads(os.environ.get("ORQELLA_MODULE_CONFIG") or "{}")
except json.JSONDecodeError:
    CONFIG = {}

MODULE_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = MODULE_ROOT / "data"
LAUNCH_LOG = DATA_DIR / "launch.log"
HOST_HOME = Path(os.environ.get("ORQELLA_HOST_HOME") or Path.home()).expanduser()

DEFAULT_BASE = str(CONFIG.get("base_url") or "http://127.0.0.1:8188").strip()
DEFAULT_MOBILE_PATH = str(CONFIG.get("mobile_path") or "/mobile").strip()
CACHE_TTL = 3.0
MAX_THUMB = 180 * 1024
THUMBS = 3
HTTP_TIMEOUT = 4.0
PROBE_TIMEOUT = 1.5
IMAGE_SUFFIXES = (".png", ".jpg", ".jpeg", ".webp", ".bmp")

CACHE: dict[tuple[str, str], dict[str, object]] = {}
CACHE_LOCK = threading.Lock()
LAUNCH_LOCK = threading.RLock()
LAUNCH_STATE: dict[str, object] = {}


def normalize_base(value: str) -> str:
    raw = str(value or "").strip().rstrip("/")
    parsed = urlparse(raw)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("ComfyUI URL must be an http(s) URL")
    if parsed.username or parsed.password:
        raise ValueError("ComfyUI URL may not embed credentials")
    return raw


def normalize_mobile_path(value: str) -> str:
    raw = str(value or "").strip()
    if not raw:
        return "/mobile"
    if "://" in raw or raw.startswith("//"):
        raise ValueError("Mobile path must be a root-relative path")
    if not raw.startswith("/"):
        raw = "/" + raw
    return raw


def base_from_query(query: dict[str, list[str]]) -> str:
    if query.get("url"):
        return normalize_base(query["url"][0])
    return normalize_base(DEFAULT_BASE)


def mobile_from_query(query: dict[str, list[str]]) -> str:
    if query.get("mobile_path"):
        return normalize_mobile_path(query["mobile_path"][0])
    return normalize_mobile_path(DEFAULT_MOBILE_PATH)


def _api_candidates(path: str) -> tuple[str, ...]:
    if path.startswith("/api/"):
        return (path,)
    return (f"/api{path}", path)


def fetch_json(base: str, path: str, timeout: float = HTTP_TIMEOUT) -> object:
    candidates = _api_candidates(path)
    for index, candidate in enumerate(candidates):
        request = Request(base + candidate, headers={"Accept": "application/json"})
        try:
            with urlopen(request, timeout=timeout) as response:
                return json.load(response)
        except HTTPError as error:
            if error.code == 404 and index + 1 < len(candidates):
                continue
            raise
    raise URLError("no compatible API path")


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
    candidates = _api_candidates(path)
    for index, candidate in enumerate(candidates):
        request = Request(
            base + candidate,
            data=body,
            headers={"Content-Type": "application/json", "Accept": "application/json"},
            method="POST",
        )
        try:
            with urlopen(request, timeout=HTTP_TIMEOUT) as response:
                raw = response.read()
                return json.loads(raw) if raw else {}
        except HTTPError as error:
            if error.code == 404 and index + 1 < len(candidates):
                continue
            raise
    raise URLError("no compatible API path")


def path_available(base: str, path: str, timeout: float = PROBE_TIMEOUT) -> bool:
    """Return whether a root-relative UI path answers on this server."""
    if not path or path == "/":
        return True
    try:
        request = Request(
            base + path,
            headers={"Accept": "text/html,application/xhtml+xml"},
        )
        with urlopen(request, timeout=timeout) as response:
            if getattr(response, "status", 200) != 200:
                return False
            final_path = urlparse(response.geturl()).path.rstrip("/")
            if final_path != path.rstrip("/"):
                return False
            content_type = (response.headers.get("Content-Type") or "").lower()
            return "html" in content_type or not content_type
    except (HTTPError, URLError, OSError, ValueError):
        return False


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
    data = None
    for path in ("/api/view", "/view"):
        try:
            data = fetch_bytes(f"{base}{path}?{params}")
            if data:
                break
        except HTTPError as error:
            if error.code == 404:
                continue
            return ""
        except (URLError, OSError, ValueError):
            return ""
    if not data:
        return ""
    return "data:image/webp;base64," + base64.b64encode(data).decode("ascii")


def _quote(value: str) -> str:
    from urllib.parse import quote

    return quote(value, safe="")


def collect_status(base: str, mobile_path: str = "/mobile") -> dict:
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
        "mobile_available": path_available(base, mobile_path),
    }


def status_for(base: str, mobile_path: str = "/mobile", fresh: bool = False) -> dict:
    now = time.monotonic()
    key = (base, mobile_path)
    if fresh:
        with CACHE_LOCK:
            CACHE.pop(key, None)
    with CACHE_LOCK:
        cached = CACHE.get(key)
        if cached and now - float(cached["at"]) < CACHE_TTL:
            value = dict(cached["value"])  # type: ignore[arg-type]
            value["launch"] = launch_info(base)
            return value
    try:
        value = collect_status(base, mobile_path)
    except (HTTPError, URLError, OSError, ValueError, json.JSONDecodeError) as error:
        value = {
            "ok": False,
            "url": base,
            "base_url": base,
            "error": _error_text(error),
        }
    with CACHE_LOCK:
        CACHE[key] = {"at": now, "value": value}
    result = dict(value)
    result["launch"] = launch_info(base)
    return result


def invalidate(base: str) -> None:
    with CACHE_LOCK:
        for key in [key for key in CACHE if key[0] == base]:
            CACHE.pop(key, None)


def _error_text(error: Exception) -> str:
    if isinstance(error, HTTPError):
        return f"ComfyUI returned HTTP {error.code}"
    if isinstance(error, URLError):
        return "ComfyUI is not reachable"
    return str(error) or "ComfyUI is not reachable"


def _local_hosts() -> set[str]:
    names = {
        "localhost",
        "::1",
        "0.0.0.0",
        "::",
        socket.gethostname().lower(),
        socket.getfqdn().lower(),
    }
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None):
            names.add(str(info[4][0]).lower().strip("[]"))
    except OSError:
        pass
    for family, target in ((socket.AF_INET, ("192.0.2.1", 80)), (socket.AF_INET6, ("2001:db8::1", 80))):
        try:
            probe = socket.socket(family, socket.SOCK_DGRAM)
            try:
                probe.connect(target)
                names.add(str(probe.getsockname()[0]).lower().strip("[]"))
            finally:
                probe.close()
        except OSError:
            pass
    return names


def local_base(base: str) -> bool:
    host = (urlparse(base).hostname or "").lower().strip("[]")
    if not host:
        return False
    if host.startswith("127.") or host in _local_hosts():
        return True
    try:
        for info in socket.getaddrinfo(host, None):
            address = str(info[4][0]).lower().strip("[]")
            if address.startswith("127.") or address in _local_hosts():
                return True
    except OSError:
        pass
    return False


def _host_env_aliases() -> dict[str, str]:
    appdata = HOST_HOME / "AppData" / "Roaming"
    localappdata = HOST_HOME / "AppData" / "Local"
    return {
        "HOME": str(HOST_HOME),
        "USERPROFILE": str(HOST_HOME),
        "APPDATA": str(appdata),
        "LOCALAPPDATA": str(localappdata),
        "USERNAME": HOST_HOME.name,
    }


def expand_host_path(value: object) -> Path | None:
    raw = str(value or "").strip()
    if not raw:
        return None
    if raw in ("~", "~/", "~\\"):
        return HOST_HOME
    if raw.startswith(("~/", "~\\")):
        return HOST_HOME / raw[2:]
    aliases = _host_env_aliases()

    def replace(match: re.Match[str]) -> str:
        name = next(group for group in match.groups() if group is not None).upper()
        return aliases.get(name, match.group(0))

    expanded = re.sub(r"\$\{(\w+)\}|\$(\w+)|%(\w+)%", replace, raw)
    path = Path(expanded)
    if not path.is_absolute():
        path = HOST_HOME / path
    return path


def _shell_quote(value: str) -> str:
    if os.name == "nt":
        return subprocess.list2cmdline([value])
    return shlex.quote(value)


def _wayland_socket(runtime: Path) -> str | None:
    try:
        for entry in sorted(runtime.iterdir()):
            if not entry.name.startswith("wayland-") or entry.name.endswith(".lock"):
                continue
            try:
                if stat.S_ISSOCK(entry.stat().st_mode):
                    return entry.name
            except OSError:
                continue
    except OSError:
        pass
    return None


def _x11_display() -> str | None:
    try:
        for entry in sorted(Path("/tmp/.X11-unix").iterdir()):
            name = entry.name
            if not name.startswith("X"):
                continue
            number = name[1:].rstrip("_")
            if number.isdigit():
                return f":{number}"
    except OSError:
        pass
    return None


def launch_environment() -> dict[str, str]:
    env = dict(os.environ)
    for key in (
        "ORQELLA_MODULE_TOKEN",
        "ORQELLA_MODULE_CONFIG",
        "ORQELLA_MODULE_PORT",
        "ORQELLA_MODULE_ID",
    ):
        env.pop(key, None)
    home = str(HOST_HOME)
    env["HOME"] = home
    env["USERPROFILE"] = home
    if os.name == "nt":
        localappdata = HOST_HOME / "AppData" / "Local"
        env.setdefault("APPDATA", str(HOST_HOME / "AppData" / "Roaming"))
        env.setdefault("LOCALAPPDATA", str(localappdata))
        env.setdefault("USERNAME", HOST_HOME.name)
        env.setdefault("TEMP", str(localappdata / "Temp"))
        env.setdefault("TMP", str(localappdata / "Temp"))
    elif sys.platform.startswith("linux"):
        runtime = Path(env.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}")
        if runtime.is_dir():
            env.setdefault("XDG_RUNTIME_DIR", str(runtime))
            if not env.get("WAYLAND_DISPLAY"):
                wayland = _wayland_socket(runtime)
                if wayland:
                    env["WAYLAND_DISPLAY"] = wayland
                    env.setdefault("XDG_SESSION_TYPE", "wayland")
            if not env.get("DISPLAY"):
                display = _x11_display()
                if display:
                    env["DISPLAY"] = display
                    env.setdefault("XDG_SESSION_TYPE", "x11")
    return env


def _base_target(base: str) -> tuple[str, int]:
    parsed = urlparse(base)
    port = parsed.port or 8188
    host = parsed.hostname or "127.0.0.1"
    listen = "127.0.0.1" if host == "localhost" else (host or "127.0.0.1")
    return listen, port


def _platform_python_candidates(directory: Path) -> tuple[Path, ...]:
    if os.name == "nt":
        return (
            directory / ".venv" / "Scripts" / "python.exe",
            directory / "venv" / "Scripts" / "python.exe",
            directory / "python.exe",
        )
    return (
        directory / ".venv" / "bin" / "python3",
        directory / ".venv" / "bin" / "python",
        directory / "venv" / "bin" / "python3",
        directory / "venv" / "bin" / "python",
        directory / "bin" / "python3",
        directory / "bin" / "python",
    )


def _desktop_config_dirs() -> tuple[Path, ...]:
    if sys.platform == "darwin":
        support = HOST_HOME / "Library" / "Application Support"
        return (support / "comfyui-desktop-2", support / "ComfyUI")
    if os.name == "nt":
        appdata = HOST_HOME / "AppData" / "Roaming"
        return (appdata / "comfyui-desktop-2", appdata / "ComfyUI")
    xdg = Path(os.environ.get("XDG_CONFIG_HOME") or HOST_HOME / ".config")
    return (xdg / "comfyui-desktop-2", xdg / "ComfyUI")


def _desktop_install_root(path: Path) -> Path | None:
    """Find a ComfyUI Desktop install root from a nearby path."""
    try:
        candidates = [path, *list(path.parents)[:5]]
    except OSError:
        return None
    for candidate in candidates:
        if not candidate.is_dir():
            continue
        if (candidate / ".comfyui-desktop-2").is_file() and (
            (candidate / "ComfyUI" / "main.py").is_file()
            or (candidate / "main.py").is_file()
        ):
            return candidate
    return None


def _desktop_launchers(base: str) -> list[dict[str, str]]:
    """Build server launch commands for detected ComfyUI Desktop installs.

    The Desktop app itself opens a home window and does not necessarily start
    its local server. Launching the install's Python entrypoint starts the same
    server headlessly and keeps the Orqella app surface usable.
    """
    listen, port = _base_target(base)
    seen: set[Path] = set()
    found: list[dict[str, str]] = []

    def add_root(root: Path | None, settings: dict[str, object] | None = None) -> None:
        if root is None:
            return
        try:
            resolved = root.resolve()
        except OSError:
            resolved = root
        if resolved in seen:
            return
        if (resolved / "ComfyUI" / "main.py").is_file():
            comfy_dir = resolved / "ComfyUI"
            cwd = resolved
            main_rel = Path("ComfyUI") / "main.py"
        elif (resolved / "main.py").is_file():
            comfy_dir = resolved
            cwd = resolved
            main_rel = Path("main.py")
        else:
            return
        python = None
        for candidate in (
            *_platform_python_candidates(comfy_dir),
            *_platform_python_candidates(resolved),
            *_platform_python_candidates(resolved / "standalone-env"),
        ):
            if candidate.is_file():
                python = candidate
                break
        if python is None:
            return
        args = [
            _shell_quote(str(python)),
            "-s",
            _shell_quote(str(main_rel)),
            "--listen",
            _shell_quote(listen),
            "--port",
            str(port),
            "--disable-auto-launch",
            "--enable-compress-response-body",
        ]
        if settings:
            for key, flag in (
                ("inputDir", "--input-directory"),
                ("outputDir", "--output-directory"),
            ):
                value = expand_host_path(settings.get(key))
                if value is not None:
                    args.extend([flag, _shell_quote(str(value))])
        seen.add(resolved)
        found.append(
            {
                "command": " ".join(args),
                "cwd": str(cwd),
                "source": "detected",
            }
        )

    roots: list[tuple[Path | None, dict[str, object] | None]] = []
    for config_dir in _desktop_config_dirs():
        if not config_dir.is_dir():
            continue
        settings: dict[str, object] | None = None
        settings_path = config_dir / "settings.json"
        try:
            parsed = json.loads(settings_path.read_text(encoding="utf-8"))
            if isinstance(parsed, dict):
                settings = parsed
        except (OSError, ValueError):
            settings = None
        if settings:
            for key in ("inputDir", "outputDir", "cacheDir"):
                value = expand_host_path(settings.get(key))
                if value is not None:
                    roots.append((_desktop_install_root(value), settings))
            models = settings.get("modelsDirs")
            if isinstance(models, list):
                for item in models:
                    value = expand_host_path(item)
                    if value is not None:
                        roots.append((_desktop_install_root(value), settings))
            install_dir = expand_host_path(settings.get("installDir"))
            if install_dir is not None and install_dir.is_dir():
                try:
                    children = sorted(install_dir.iterdir())
                except OSError:
                    children = []
                for child in children[:40]:
                    if child.is_dir():
                        roots.append((_desktop_install_root(child), settings))
    for root, settings in roots:
        add_root(root, settings)
    return found


def _manual_launcher(base: str) -> dict[str, str] | None:
    listen, port = _base_target(base)

    if os.name == "nt":
        portable = HOST_HOME / "ComfyUI_windows_portable"
        if (portable / "ComfyUI" / "main.py").is_file():
            for name in ("run_nvidia_gpu.bat", "run_amd_gpu.bat", "run_cpu.bat"):
                candidate = portable / name
                if candidate.is_file():
                    return {
                        "command": _shell_quote(str(candidate)),
                        "cwd": str(portable),
                        "source": "detected",
                    }

    for root in (HOST_HOME / "ComfyUI", HOST_HOME / "comfyui"):
        subdir = root / "ComfyUI" if (root / "ComfyUI" / "main.py").is_file() else root
        if not (subdir / "main.py").is_file():
            continue
        venv_python = None
        if os.name == "nt":
            candidates = (
                subdir / ".venv" / "Scripts" / "python.exe",
                subdir / "venv" / "Scripts" / "python.exe",
            )
        else:
            candidates = (
                subdir / ".venv" / "bin" / "python",
                subdir / "venv" / "bin" / "python",
            )
        for candidate in candidates:
            if candidate.is_file():
                venv_python = candidate
                break
        if venv_python is not None:
            return {
                "command": (
                    f"{_shell_quote(str(venv_python))} main.py "
                    f"--listen {_shell_quote(listen)} --port {port}"
                ),
                "cwd": str(subdir),
                "source": "detected",
            }
    return None


def detect_launcher(base: str) -> dict[str, str] | None:
    for desktop in _desktop_launchers(base):
        return desktop

    if sys.platform == "darwin":
        for app in (Path("/Applications/ComfyUI.app"), HOST_HOME / "Applications" / "ComfyUI.app"):
            if app.is_dir():
                return {"command": f"open {shlex.quote(str(app))}", "cwd": str(HOST_HOME), "source": "detected"}

    if sys.platform.startswith("linux"):
        units = (
            HOST_HOME / ".config" / "systemd" / "user" / "comfyui.service",
            Path("/etc/systemd/user/comfyui.service"),
            Path("/usr/lib/systemd/user/comfyui.service"),
        )
        if shutil.which("systemctl") and any(unit.is_file() for unit in units):
            return {
                "command": "systemctl --user start comfyui.service",
                "cwd": str(HOST_HOME),
                "source": "detected",
            }

    return _manual_launcher(base)


def resolve_launcher(base: str) -> dict[str, object]:
    mode = str(CONFIG.get("launcher") or "auto").strip().lower()
    local = local_base(base)
    if mode == "disabled":
        return {"available": False, "local": local, "mode": "disabled", "reason": "disabled"}

    command = str(CONFIG.get("launch_command") or "").strip()
    cwd_setting = expand_host_path(CONFIG.get("launch_dir"))
    if command:
        spec: dict[str, str] | None = {
            "command": command,
            "cwd": str(cwd_setting or HOST_HOME),
            "source": "configured",
        }
    else:
        spec = detect_launcher(base)
        if spec and cwd_setting:
            spec = {**spec, "cwd": str(cwd_setting)}

    if not spec:
        return {
            "available": False,
            "local": local,
            "mode": "auto",
            "reason": "none",
            "command": None,
            "source": None,
            "cwd": None,
        }
    if not local:
        return {
            "available": False,
            "local": False,
            "mode": "auto",
            "reason": "not_local",
            "command": spec["command"],
            "source": spec["source"],
            "cwd": spec["cwd"],
        }
    return {
        "available": True,
        "local": True,
        "mode": "auto",
        "reason": None,
        "command": spec["command"],
        "source": spec["source"],
        "cwd": spec["cwd"],
    }


def _log_tail(limit: int = 2000) -> str:
    try:
        with open(LAUNCH_LOG, "rb") as handle:
            handle.seek(0, os.SEEK_END)
            size = handle.tell()
            handle.seek(max(0, size - limit))
            return handle.read(limit).decode("utf-8", "replace").strip()
    except OSError:
        return ""


def launch_info(base: str) -> dict[str, object]:
    info = resolve_launcher(base)
    with LAUNCH_LOCK:
        proc = LAUNCH_STATE.get("proc")
        alive = bool(proc is not None and proc.poll() is None)
        exit_code = None
        if proc is not None and not alive:
            exit_code = proc.returncode
        started = LAUNCH_STATE.get("started_at")
        info.update(
            {
                "starting": alive,
                "pid": LAUNCH_STATE.get("pid") if alive else None,
                "exit_code": exit_code,
                "started_at": started,
                "log_tail": _log_tail() if started else "",
            }
        )
    return info


def probe_comfy(base: str) -> bool:
    for path in ("/api/system_stats", "/system_stats"):
        try:
            request = Request(base + path, headers={"Accept": "application/json"})
            with urlopen(request, timeout=PROBE_TIMEOUT):
                return True
        except HTTPError as error:
            if error.code == 404:
                continue
            return True
        except (URLError, OSError, ValueError):
            return False
    return False


def start_comfyui(base: str) -> tuple[int, dict[str, object]]:
    spec = resolve_launcher(base)
    if spec.get("mode") == "disabled":
        return 409, {"ok": False, "error": "Automatic launch is disabled in module settings."}
    if spec.get("reason") == "not_local":
        return 400, {
            "ok": False,
            "error": "ComfyUI URL is not on this machine. Start ComfyUI on the machine that runs it.",
        }
    if not spec.get("available"):
        return 409, {
            "ok": False,
            "error": (
                "No ComfyUI launcher found on this machine. Set Launch command and "
                "Launch working directory in module settings."
            ),
        }
    if probe_comfy(base):
        return 200, {"ok": True, "already": True}

    with LAUNCH_LOCK:
        proc = LAUNCH_STATE.get("proc")
        if proc is not None and proc.poll() is None:
            return 200, {"ok": True, "starting": True, **launch_info(base)}

        cwd = Path(str(spec.get("cwd") or HOST_HOME)).expanduser()
        if not cwd.is_dir():
            return 400, {
                "ok": False,
                "error": f"Launch working directory does not exist: {cwd}",
            }
        command = str(spec["command"])
        env = launch_environment()
        try:
            DATA_DIR.mkdir(parents=True, exist_ok=True)
            flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC
            if hasattr(os, "O_NOFOLLOW"):
                flags |= os.O_NOFOLLOW
            fd = os.open(LAUNCH_LOG, flags, 0o600)
            log = os.fdopen(fd, "wb")
        except OSError as error:
            return 500, {"ok": False, "error": f"Could not open the launch log: {error}"}

        header = (
            f"# {time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}\n"
            f"# cwd: {cwd}\n"
            f"# command: {command}\n\n"
        ).encode("utf-8")
        log.write(header)
        log.flush()
        kwargs: dict[str, object] = {}
        if os.name == "nt":
            kwargs["creationflags"] = 0x00000008 | 0x00000200  # detached, new group
        else:
            kwargs["start_new_session"] = True
        try:
            proc = subprocess.Popen(  # noqa: S602 - user-configured local launcher
                command,
                shell=True,
                cwd=str(cwd),
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=subprocess.STDOUT,
                close_fds=True,
                **kwargs,
            )
        except OSError as error:
            log.close()
            return 502, {"ok": False, "error": f"Could not start ComfyUI: {error}"}
        finally:
            try:
                log.close()
            except OSError:
                pass

        LAUNCH_STATE.clear()
        LAUNCH_STATE.update(
            {
                "proc": proc,
                "pid": proc.pid,
                "command": command,
                "source": spec.get("source"),
                "started_at": time.time(),
            }
        )
        invalidate(base)

    time.sleep(0.4)
    with LAUNCH_LOCK:
        returncode = proc.poll()
    if returncode is not None and returncode != 0:
        tail = _log_tail()
        message = f"Launcher exited with status {returncode}."
        if tail:
            message = f"{message} {tail.splitlines()[-1]}"
        return 502, {
            "ok": False,
            "error": message,
            "exit_code": returncode,
            "log_tail": tail,
        }
    return 200, {"ok": True, "starting": True, **launch_info(base)}


class Handler(BaseHTTPRequestHandler):
    server_version = "OrqellaComfyUI/0.2"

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
        parsed = urlparse(self.path)
        if parsed.path == "/health":
            return self.send_json(200, {"ok": True})
        if not self.authorized():
            return
        try:
            query = parse_qs(parsed.query)
            if parsed.path == "/api/status":
                fresh = str(query.get("fresh", [""])[0]).lower() in ("1", "true", "yes")
                return self.send_json(
                    200,
                    status_for(base_from_query(query), mobile_from_query(query), fresh),
                )
            if parsed.path == "/api/launch/status":
                base = base_from_query(query)
                return self.send_json(200, {"ok": True, **launch_info(base)})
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
            base = normalize_base(str(payload.get("url") or DEFAULT_BASE))
            if parsed.path == "/api/interrupt":
                post_json(base, "/interrupt", {})
                invalidate(base)
                return self.send_json(200, {"ok": True})
            if parsed.path == "/api/clear":
                post_json(base, "/queue", {"clear": True})
                invalidate(base)
                return self.send_json(200, {"ok": True})
            if parsed.path == "/api/launch":
                status, result = start_comfyui(base)
                return self.send_json(status, result)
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
