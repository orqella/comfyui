(() => {
  "use strict";

  const MOUNT = "comfyui";
  const $ = (id) => document.getElementById(id);

  let context = { node: { id: "local", name: "local" }, config: {}, client: "browser" };
  let status = null;
  let proxy = null;
  let override = "";
  let busy = false;
  let autoOpened = false;

  const call = (method, params) => window.orqella.call(method, params);
  const nodeId = () => context.node?.id || "local";
  const baseUrl = () =>
    String(context.config?.base_url || "http://127.0.0.1:8188").trim().replace(/\/+$/, "");

  function pathValue(value, fallback) {
    const raw = String(value || fallback).trim();
    return raw.startsWith("/") ? raw : `/${raw}`;
  }
  const mobilePath = () => pathValue(context.config?.mobile_path, "/mobile");
  const desktopPath = () => pathValue(context.config?.desktop_path, "/");

  const gb = (bytes) => (Number(bytes) > 0 ? `${(Number(bytes) / 2 ** 30).toFixed(1)} GB` : "—");
  const errorText = (error) =>
    String(error?.message || error?.error || error || "Something went wrong.");

  function isPhone() {
    if (context.client === "mobile") return true;
    if (context.client === "desktop") return false;
    const coarse = window.matchMedia?.("(pointer: coarse)")?.matches;
    return Boolean(coarse) && window.innerWidth < 820;
  }

  function pickView() {
    if (override === "mobile" || override === "desktop") return override;
    const mode = context.config?.mobile_ui || "auto";
    if (mode === "always") return "mobile";
    if (mode === "never") return "desktop";
    return isPhone() ? "mobile" : "desktop";
  }

  function setDot(tone) {
    $("dot").className = `dot${tone ? ` ${tone}` : ""}`;
  }

  function setMessage(text, bad = false) {
    $("message").textContent = text || "";
    $("message").className = `message${bad ? " bad" : ""}`;
    $("message").hidden = !text;
  }

  function showSetup(snippet) {
    $("setup").textContent = snippet;
    $("setup").hidden = !snippet;
  }

  function manualMount() {
    return [
      "[[proxy]]",
      'id = "comfyui"',
      'title = "ComfyUI"',
      `base_url = "${baseUrl()}"`,
      'host = "comfyui.orqella.localhost"',
      "websocket = true",
      "rewrite_origin = true",
    ].join("\n");
  }

  function renderDevice() {
    const phone = isPhone();
    const view = pickView();
    const label = context.client === "mobile"
      ? "Mobile app"
      : context.client === "desktop"
        ? "Desktop app"
        : phone
          ? "Phone browser"
          : "Desktop browser";
    $("deviceChip").textContent = `${label} · ${view === "mobile" ? "CueForge" : "Desktop UI"}`;
    $("deviceChip").className = `chip ${view === "mobile" ? "ok" : ""}`;
    $("mobilePath").textContent = mobilePath();
    $("auto").hidden = !override;
    $("viewNote").hidden = !override;
    $("viewNote").textContent = override
      ? `This device always opens the ${override === "mobile" ? "CueForge mobile" : "desktop"} interface. Use Automatic to follow the screen again.`
      : "";
  }

  function render() {
    renderDevice();
    const live = status?.ok === true;
    const reachable = proxy?.ok === true;
    if (busy) {
      setDot("warn");
      $("state").textContent = "Working…";
      $("detail").textContent = "Preparing the ComfyUI app surface.";
    } else if (live) {
      setDot("ok");
      $("state").textContent = status.queue?.running ? "Generating" : "Ready";
      const parts = [];
      parts.push(`${status.device || "ComfyUI"} on ${context.node?.name || "this machine"}`);
      if (status.queue?.running) parts.push(`${status.queue.running} running`);
      parts.push(`${status.queue?.pending || 0} queued`);
      $("detail").textContent = parts.join(" · ");
    } else if (reachable) {
      setDot("ok");
      $("state").textContent = "Ready";
      $("detail").textContent = `ComfyUI is reachable on ${context.node?.name || "this machine"}.`;
    } else if (proxy) {
      setDot("bad");
      $("state").textContent = "ComfyUI is offline";
      $("detail").textContent = `Nothing is answering at ${baseUrl()} on ${context.node?.name || "this machine"}.`;
    } else {
      setDot("warn");
      $("state").textContent = "Not connected";
      $("detail").textContent = "The app proxy is not set up yet.";
    }

    $("version").textContent = live && status.version ? `v${status.version}` : "";
    $("metrics").hidden = !live;
    if (live) {
      $("mRunning").textContent = String(status.queue?.running || 0);
      $("mPending").textContent = `${status.queue?.pending || 0} queued`;
      $("mVram").textContent = gb(status.vram_free);
      $("mVramTotal").textContent = status.vram_total ? `${gb(status.vram_total)} total` : "—";
      $("mDevice").textContent = status.device || "—";
      $("mDevice").title = status.device || "";
      $("mOs").textContent = status.os || "—";
    }

    const latest = live && Array.isArray(status.latest) ? status.latest : [];
    $("recent").hidden = latest.length === 0;
    $("recentCount").textContent = latest.length ? `${latest.length} recent` : "";
    const row = $("recentRow");
    row.replaceChildren(
      ...latest.map((item) => {
        const img = document.createElement("img");
        img.src = item.data;
        img.alt = item.filename || "Recent ComfyUI output";
        img.title = item.filename || "";
        img.loading = "lazy";
        return img;
      }),
    );

    $("open").disabled = busy;
    $("openMobile").disabled = busy;
    $("openDesktop").disabled = busy;
    $("refresh").disabled = busy;
    $("interrupt").hidden = !(Number(status?.queue?.running) > 0);
    $("interrupt").disabled = busy;
    $("configure").hidden = Boolean(proxy) || busy;
  }

  async function loadStatus() {
    try {
      status = await call("backend.request", {
        path: `/api/status?url=${encodeURIComponent(baseUrl())}`,
      });
    } catch (error) {
      status = { ok: false, error: errorText(error), backend: false };
    }
    if (status && status.ok !== true) {
      $("detail").textContent = status.error || "ComfyUI is not reachable.";
    }
  }

  async function loadProxy() {
    try {
      proxy = await call("proxy.status", { mount: MOUNT, node: nodeId() });
    } catch {
      proxy = null;
    }
  }

  async function ensureProxy() {
    const base = baseUrl();
    let current = null;
    try {
      current = await call("proxy.status", { mount: MOUNT, node: nodeId() });
    } catch {
      current = null;
    }
    if (current && current.base_url === base) return current;

    const result = await call("proxy.configure", {
      mount: MOUNT,
      node: nodeId(),
      base_url: base,
      title: "ComfyUI",
      websocket: true,
      frame: false,
      rewrite_origin: true,
    });
    const mount = result?.mount || {};
    if (!Object.prototype.hasOwnProperty.call(mount, "rewrite_origin")) {
      throw new Error(
        "This Orqella build does not support rewrite_origin yet. Update Orqella to 0.17.1 or newer.",
      );
    }
    if (mount.rewrite_origin !== true) {
      throw new Error("The proxy mount did not accept rewrite_origin.");
    }
    proxy = await call("proxy.status", { mount: MOUNT, node: nodeId() });
    return proxy;
  }

  async function open(view) {
    if (busy) return;
    busy = true;
    setMessage("");
    render();
    try {
      const current = await ensureProxy();
      if (!current?.ok) {
        throw new Error(
          current?.error || `ComfyUI is not reachable at ${baseUrl()} on ${context.node?.name || "this machine"}.`,
        );
      }
      const path = view === "mobile" ? mobilePath() : desktopPath();
      const result = await call("app.open", { mount: MOUNT, node: nodeId(), path });
      if (result?.ok === false) {
        throw new Error(result.error || "The app surface did not open.");
      }
    } catch (error) {
      const text = errorText(error);
      const permissions = /permission|not granted|denied/i.test(text);
      setMessage(
        permissions
          ? `${text} Approve the ComfyUI module's app.open, backend, and proxy permissions in Settings → Modules.`
          : text,
        true,
      );
      if (!proxy || /proxy|rewrite_origin|0\.17/i.test(text)) {
        showSetup(manualMount());
      }
      await loadProxy();
    } finally {
      busy = false;
      render();
    }
  }

  async function loadOverride() {
    const value = await call("storage.get", { key: `view:${nodeId()}` }).catch(() => null);
    override = value === "mobile" || value === "desktop" ? value : "";
  }

  async function setOverride(next) {
    override = next;
    await call("storage.set", { key: `view:${nodeId()}`, value: next }).catch(() => {});
    render();
  }

  async function interrupt() {
    if (busy) return;
    busy = true;
    render();
    try {
      await call("backend.request", {
        method: "POST",
        path: "/api/interrupt",
        body: { url: baseUrl() },
      });
      setMessage("Interrupt requested.");
      await loadStatus();
    } catch (error) {
      setMessage(errorText(error), true);
    } finally {
      busy = false;
      render();
    }
  }

  async function refreshAll(configure = false) {
    setMessage("");
    if (configure) {
      busy = true;
      $("configure").hidden = true;
      render();
      try {
        await ensureProxy();
      } catch (error) {
        setMessage(errorText(error), true);
        showSetup(manualMount());
      } finally {
        busy = false;
      }
    }
    await Promise.all([loadStatus(), loadProxy()]);
    render();
    if (!status?.ok && !proxy?.ok) {
      setMessage(
        `Start ComfyUI on ${context.node?.name || "this machine"} (systemctl --user start comfyui) and refresh.`,
      );
    }
  }

  window.orqella.ready(async (ctx) => {
    context = ctx || context;
    await loadOverride();
    await Promise.all([loadStatus(), loadProxy()]);
    render();

    $("open").addEventListener("click", () => open(pickView()));
    $("openMobile").addEventListener("click", async () => {
      await setOverride("mobile");
      open("mobile");
    });
    $("openDesktop").addEventListener("click", async () => {
      await setOverride("desktop");
      open("desktop");
    });
    $("auto").addEventListener("click", async () => {
      await setOverride("");
      render();
      open(pickView());
    });
    $("refresh").addEventListener("click", () => refreshAll());
    $("interrupt").addEventListener("click", interrupt);
    $("configure").addEventListener("click", () => refreshAll(true));

    if (context.config?.auto_open !== false && status?.ok === true && !autoOpened) {
      autoOpened = true;
      open(pickView());
    }
  });
})();
