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
  let epoch = 0;
  let checking = false;
  let starting = false;
  let launchOpenWhenReady = false;
  let launchDeadline = 0;
  let launchError = "";
  const allowed = name => !Array.isArray(context.module?.granted_permissions) ||
    context.module.granted_permissions.includes(name);
  const canOpen = () => allowed("node.proxy:comfyui") && allowed("app.open");
  const canLaunch = () =>
    allowed("backend") && status?.launch?.available === true && status?.launch?.local === true;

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
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function isPhone() {
    if (context.client === "mobile") return true;
    if (context.client === "desktop") return false;
    const coarse = window.matchMedia?.("(pointer: coarse)")?.matches;
    return Boolean(coarse) && window.innerWidth < 820;
  }

  function mobileMissing() {
    return status?.ok === true && status.mobile_available === false;
  }

  function pickView() {
    if (override === "mobile" || override === "desktop") return override;
    const mode = context.config?.mobile_ui || "auto";
    if (mode === "always") return "mobile";
    if (mode === "never") return "desktop";
    if (!isPhone()) return "desktop";
    return mobileMissing() ? "desktop" : "mobile";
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
    $("viewNote").hidden = false;
    if (override) {
      $("viewNote").textContent =
        `This device always opens the ${override === "mobile" ? "CueForge mobile" : "desktop"} interface. Use Automatic to follow the screen again.`;
    } else if (mobileMissing() && (context.config?.mobile_ui || "auto") !== "never") {
      $("viewNote").textContent =
        `CueForge was not detected at ${mobilePath()}. Automatic opens the stock ComfyUI interface; install comfyui-mobile-frontend to use the mobile UI.`;
    } else {
      $("viewNote").textContent =
        "Automatic uses CueForge for a touch-friendly phone view when it is available. Choose Desktop UI for the graph editor.";
    }
  }

  function render() {
    renderDevice();
    const live = status?.ok === true;
    const reachable = proxy?.ok === true;
    const launch = status?.launch;
    if (context.paused || checking) {
      setDot("warn");
      $("state").textContent = context.paused ? "Access paused" : "Checking server and queue…";
      $("detail").textContent = "Check existing jobs before sending another prompt.";
    } else if (!canOpen()) {
      setDot("warn");
      $("state").textContent = "App access needed";
      $("detail").textContent = "Review proxy and app.open access in Hub settings → Apps → ComfyUI. Queue readings require the optional helper.";
    } else if (starting) {
      setDot("warn");
      $("state").textContent = "Starting ComfyUI…";
      $("detail").textContent = `Waiting for ${baseUrl()} on ${context.node?.name || "this machine"} to answer.`;
    } else if (busy) {
      setDot("warn");
      $("state").textContent = "Working…";
      $("detail").textContent = "Opening the ComfyUI interface…";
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
      $("detail").textContent = `ComfyUI is reachable on ${context.node?.name || "this machine"}. Queue unavailable. Check the app for existing jobs before submitting.`;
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

    const blocked = busy || checking || !!context.paused || starting;
    for (const id of ["open", "openMobile", "openDesktop", "auto"]) $(id).disabled = blocked || !canOpen();
    $("refresh").disabled = blocked;
    $("interrupt").hidden = !(Number(status?.queue?.running) > 0);
    $("interrupt").disabled = blocked || !allowed("backend");
    $("configure").hidden = Boolean(proxy) || blocked || !allowed("node.proxy.manage:comfyui");
    const showStart = canLaunch() && !live && !reachable;
    $("start").hidden = !showStart;
    $("start").textContent = starting ? "Starting…" : "Start ComfyUI";
    $("start").disabled = blocked || !canLaunch();
    $("start").title = launch?.command ? `Runs: ${launch.command}` : "";
    $("launchLog").hidden = !launchError;
    $("launchLog").textContent = launchError;
  }

  async function loadStatus() {
    const request = epoch;
    if (!allowed("backend")) { status = null; return; }
    try {
      const fresh = starting ? "&fresh=1" : "";
      const result = await call("backend.request", {
        path: `/api/status?url=${encodeURIComponent(baseUrl())}&mobile_path=${encodeURIComponent(mobilePath())}${fresh}`,
      });
      if (request !== epoch) return;
      status = result;
    } catch (error) {
      if (request !== epoch) return;
      status = { ok: false, error: errorText(error), backend: false };
    }
    if (status && status.ok !== true) {
      $("detail").textContent = status.error || "ComfyUI is not reachable.";
    }
  }

  async function loadProxy() {
    const request = epoch;
    if (!allowed("node.proxy:comfyui")) { proxy = null; return; }
    try {
      const result = await call("proxy.status", { mount: MOUNT, node: nodeId() });
      if (request === epoch) proxy = result;
    } catch {
      if (request === epoch) proxy = null;
    }
  }

  async function ensureProxy() {
    const request = epoch;
    const base = baseUrl();
    let current = null;
    try {
      current = await call("proxy.status", { mount: MOUNT, node: nodeId() });
    } catch {
      current = null;
    }
    if (request !== epoch || context.paused) throw new Error("Connection changed. Check the proxy again.");
    if (current && current.base_url === base) return current;
    if (!allowed("node.proxy.manage:comfyui")) throw new Error("Review proxy setup access or configure the mount on this computer.");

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
    if (request !== epoch || context.paused) throw new Error("Check proxy setup after reconnecting.");
    await loadProxy();
    return proxy;
  }

  async function open(view) {
    if (busy || checking || starting || context.paused || !canOpen()) return;
    const request = epoch;
    busy = true;
    setMessage("");
    render();
    try {
      const current = await ensureProxy();
      if (request !== epoch || context.paused) return;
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
          ? `${text} Review app.open and proxy access in Hub settings → Apps.`
          : text,
        true,
      );
      if (!proxy || /proxy|rewrite_origin|0\.17/i.test(text)) {
        showSetup(manualMount());
      }
      if (!context.paused && request === epoch) await loadProxy();
    } finally {
      busy = false;
      render();
    }
  }

  async function pollLaunch(request) {
    while (starting && request === epoch && !context.paused) {
      await delay(2000);
      if (request !== epoch || context.paused || !starting) break;
      await loadStatus();
      if (request !== epoch) break;
      if (status?.ok === true) {
        starting = false;
        launchError = "";
        render();
        if (launchOpenWhenReady) {
          launchOpenWhenReady = false;
          open(pickView());
        }
        return;
      }
      const info = status?.launch;
      if (info && info.starting === false && info.exit_code !== null && info.exit_code !== undefined && info.exit_code !== 0) {
        starting = false;
        launchOpenWhenReady = false;
        launchError = [
          info.log_tail || "",
          `Launcher exited with status ${info.exit_code}.`,
        ].filter(Boolean).join("\n").trim();
        setMessage("ComfyUI did not start. Check the launch command and log.", true);
        render();
        return;
      }
      if (Date.now() > launchDeadline) {
        starting = false;
        launchOpenWhenReady = false;
        launchError = info?.log_tail || "";
        setMessage(
          `ComfyUI started but did not become reachable at ${baseUrl()}. Check that its port matches the ComfyUI URL and check the launch log.`,
          true,
        );
        render();
        return;
      }
      render();
    }
  }

  async function startComfy(openWhenReady) {
    if (busy || checking || starting || context.paused || !allowed("backend")) return;
    if (!canLaunch()) {
      const reason = status?.launch?.reason;
      const text = reason === "disabled"
        ? "Automatic launch is disabled in module settings."
        : reason === "not_local"
          ? "ComfyUI URL is not on this machine. Start ComfyUI on the machine that runs it."
          : "No ComfyUI launcher found on this machine. Set Launch command and Launch working directory in module settings.";
      setMessage(text, true);
      render();
      return;
    }
    const request = epoch;
    starting = true;
    launchOpenWhenReady = openWhenReady;
    launchDeadline = Date.now() + 180000;
    launchError = "";
    setMessage("");
    render();
    let result;
    try {
      result = await call("backend.request", {
        method: "POST",
        path: "/api/launch",
        body: { url: baseUrl() },
      });
    } catch (error) {
      if (request === epoch) {
        starting = false;
        launchOpenWhenReady = false;
        launchError = errorText(error);
        setMessage(launchError, true);
      }
      render();
      return;
    }
    if (request !== epoch || context.paused) {
      starting = false;
      return;
    }
    if (result?.ok === false) {
      starting = false;
      launchOpenWhenReady = false;
      launchError = result.error || "Could not start ComfyUI.";
      setMessage(launchError, true);
      render();
      return;
    }
    if (result?.already) {
      starting = false;
      await Promise.all([loadStatus(), loadProxy()]);
      render();
      if (launchOpenWhenReady && status?.ok) {
        launchOpenWhenReady = false;
        open(pickView());
      }
      return;
    }
    await pollLaunch(request);
  }

  async function loadOverride() {
    if (context.paused || !allowed("storage")) return;
    const value = await call("storage.get", { key: `view:${nodeId()}` }).catch(() => null);
    override = value === "mobile" || value === "desktop" ? value : "";
  }

  async function setOverride(next) {
    override = next;
    if (allowed("storage")) await call("storage.set", { key: `view:${nodeId()}`, value: next }).catch(() => {});
    render();
  }

  async function interrupt() {
    if (busy || checking || starting || context.paused || !allowed("backend")) return;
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
      setMessage("Interrupt unconfirmed. Refresh the queue before trying again.", true);
    } finally {
      busy = false;
      render();
    }
  }

  async function refreshAll(configure = false) {
    if (context.paused) return;
    const request = ++epoch;
    checking = true;
    render();
    setMessage("");
    launchError = "";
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
    if (request !== epoch) return;
    await Promise.all([loadStatus(), loadProxy()]);
    if (request !== epoch) return;
    checking = false;
    render();
    if (canOpen() && !status?.ok && !proxy?.ok && !$("message").textContent) {
      const info = status?.launch;
      if (info?.available && info?.local) {
        setMessage(
          `ComfyUI is offline on ${context.node?.name || "this machine"}. Use Start ComfyUI, or start it there and refresh.`,
        );
      } else if (info?.reason === "not_local") {
        setMessage(
          `ComfyUI is offline at ${baseUrl()}. It is not on this machine, so start it on the machine that runs it and refresh.`,
        );
      } else if (info?.reason === "disabled") {
        setMessage(
          `Requires a running ComfyUI server reachable from ${context.node?.name || "this machine"}. Start it there and refresh, or enable launching in module settings.`,
        );
      } else {
        setMessage(
          `Requires a running ComfyUI server reachable from ${context.node?.name || "this machine"}. Start it there, or set a Launch command in module settings, then refresh.`,
        );
      }
    }
  }

  window.orqella.ready(async (ctx) => {
    context = ctx || context;
    window.orqella.onContext?.(next => {
      const paused = context.paused;
      const changed = JSON.stringify(next.module?.granted_permissions) !== JSON.stringify(context.module?.granted_permissions);
      context = next;
      if (next.paused || changed) {
        epoch++;
        autoOpened = true;
        proxy = status = null;
        starting = false;
        launchOpenWhenReady = false;
        launchError = "";
        render();
      }
      if (!next.paused && (paused || changed)) void refreshAll();
    });
    await loadOverride();
    await refreshAll();

    $("open").addEventListener("click", () => open(pickView()));
    $("start").addEventListener("click", () => startComfy(context.config?.auto_open !== false));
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

    if (!autoOpened && (status?.ok === true || proxy?.ok === true)) {
      if (context.config?.auto_open !== false) {
        autoOpened = true;
        open(pickView());
      }
    } else if (!autoOpened && context.config?.auto_start === true && canLaunch()) {
      autoOpened = true;
      startComfy(context.config?.auto_open !== false);
    }
  });
})();
