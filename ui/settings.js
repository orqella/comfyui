(() => {
  "use strict";

  const MOUNT = "comfyui";
  const $ = (id) => document.getElementById(id);
  let context = { node: { id: "local", name: "local" }, config: {} };
  let status = null;
  let pollId = 0;

  const call = (method, params) => window.orqella.call(method, params);
  const nodeId = () => context.node?.id || "local";
  const baseUrl = () =>
    String(context.config?.base_url || "http://127.0.0.1:8188").trim().replace(/\/+$/, "");
  const mobilePath = () => {
    const raw = String(context.config?.mobile_path || "/mobile").trim();
    return raw.startsWith("/") ? raw : `/${raw}`;
  };
  const errorText = (error) =>
    String(error?.message || error?.error || error || "Something went wrong.");
  const allowed = (name) => !Array.isArray(context.module?.granted_permissions) ||
    context.module.granted_permissions.includes(name);
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function message(text, bad = true) {
    $("message").textContent = text || "";
    $("message").className = `message${bad ? " bad" : ""}`;
    $("message").hidden = !text;
  }

  function launchMessage(text, bad = true) {
    $("launchMessage").textContent = text || "";
    $("launchMessage").className = `message${bad ? " bad" : ""}`;
    $("launchMessage").hidden = !text;
  }

  function snippet() {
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

  function renderLauncher() {
    const info = status?.launch;
    const live = status?.ok === true;
    const button = $("startServer");
    $("launcherDetail").textContent = info?.command || "no launch command";
    $("launchCommand").textContent = info?.command ? `Command: ${info.command}` : "";
    $("launchLog").hidden = true;
    if (live) {
      $("launcherState").textContent = "Running";
      button.textContent = "ComfyUI is running";
      button.disabled = true;
      return;
    }
    if (info?.starting) {
      $("launcherState").textContent = "Starting";
      button.textContent = "Starting…";
      button.disabled = true;
    } else if (info?.available && info?.local) {
      $("launcherState").textContent = info.source === "configured" ? "Configured" : "Detected";
      button.textContent = "Start ComfyUI";
      button.disabled = !allowed("backend");
    } else if (info?.reason === "disabled") {
      $("launcherState").textContent = "Disabled";
      button.textContent = "Start ComfyUI";
      button.disabled = true;
    } else if (info?.reason === "not_local") {
      $("launcherState").textContent = "Remote URL";
      $("launcherDetail").textContent = "ComfyUI URL is not on this machine";
      button.textContent = "Start ComfyUI";
      button.disabled = true;
    } else {
      $("launcherState").textContent = "Not configured";
      $("launcherDetail").textContent = info?.command || "Set a Launch command in settings";
      button.textContent = "Start ComfyUI";
      button.disabled = true;
    }
    if (info?.log_tail && info?.exit_code !== null && info?.exit_code !== undefined && info.exit_code !== 0) {
      $("launchLog").textContent = info.log_tail;
      $("launchLog").hidden = false;
    }
  }

  async function loadStatus() {
    try {
      const result = await call("backend.request", {
        path: `/api/status?url=${encodeURIComponent(baseUrl())}&mobile_path=${encodeURIComponent(mobilePath())}`,
      });
      status = result;
      if (result?.ok) {
        $("serverState").textContent = "Online";
        $("serverDetail").textContent = [
          result.version ? `ComfyUI ${result.version}` : "ComfyUI",
          result.device || "",
        ].filter(Boolean).join(" · ");
        if (result.mobile_available === false) {
          $("mobileState").textContent = "Not detected";
          $("mobileDetail").textContent = `${mobilePath()} is optional; install comfyui-mobile-frontend`;
        } else {
          $("mobileState").textContent = "Detected";
          $("mobileDetail").textContent = `${baseUrl()}${mobilePath()} · CueForge`;
        }
        $("summary").textContent = `ComfyUI is reachable at ${baseUrl()} on ${context.node?.name || "this machine"}.`;
      } else {
        $("serverState").textContent = "Offline";
        $("serverDetail").textContent = result?.error || baseUrl();
        $("mobileState").textContent = "Unknown";
        $("mobileDetail").textContent = "Needs a running ComfyUI";
        $("summary").textContent = `ComfyUI is not answering at ${baseUrl()}.`;
      }
    } catch (error) {
      status = null;
      $("serverState").textContent = "Unavailable";
      $("serverDetail").textContent = errorText(error);
      $("mobileState").textContent = "Unknown";
      $("mobileDetail").textContent = "Needs the optional helper";
      $("summary").textContent = "The module backend is not running yet.";
    }
    renderLauncher();
  }

  async function loadProxy() {
    try {
      const proxy = await call("proxy.status", { mount: MOUNT, node: nodeId() });
      $("proxyState").textContent = proxy?.ok ? "Ready" : "Configured";
      $("proxyDetail").textContent = proxy?.ok
        ? proxy.url || proxy.base_url || ""
        : proxy?.error || proxy?.base_url || "upstream unreachable";
      $("proxyUrl").textContent = proxy?.url || "";
    } catch {
      $("proxyState").textContent = "Not set up";
      $("proxyDetail").textContent = "Use Set up proxy";
    }
  }

  async function startServer() {
    const current = ++pollId;
    $("startServer").disabled = true;
    launchMessage("");
    $("launchLog").hidden = true;
    try {
      const result = await call("backend.request", {
        method: "POST",
        path: "/api/launch",
        body: { url: baseUrl() },
      });
      if (result?.ok === false) throw new Error(result.error || "Could not start ComfyUI.");
      if (result?.already) {
        launchMessage("ComfyUI is already running.", false);
        await loadStatus();
        return;
      }
      $("startServer").textContent = "Starting…";
      launchMessage("Launch requested. Waiting for ComfyUI…", false);
      const deadline = Date.now() + 180000;
      while (current === pollId && Date.now() < deadline) {
        await delay(2000);
        if (current !== pollId) return;
        await loadStatus();
        if (current !== pollId) return;
        if (status?.ok) {
          launchMessage("ComfyUI is ready.", false);
          return;
        }
        const info = status?.launch;
        if (info && info.starting === false && info.exit_code !== null && info.exit_code !== undefined && info.exit_code !== 0) {
          if (info.log_tail) {
            $("launchLog").textContent = info.log_tail;
            $("launchLog").hidden = false;
          }
          launchMessage("Launcher exited before ComfyUI became reachable.");
          return;
        }
      }
      if (current === pollId) {
        const info = status?.launch;
        if (info?.log_tail) {
          $("launchLog").textContent = info.log_tail;
          $("launchLog").hidden = false;
        }
        launchMessage("ComfyUI did not become reachable. Check the port and launch log.");
      }
    } catch (error) {
      launchMessage(errorText(error));
    } finally {
      if (current === pollId) renderLauncher();
    }
  }

  async function configure() {
    $("configure").disabled = true;
    message("");
    try {
      const result = await call("proxy.configure", {
        mount: MOUNT,
        node: nodeId(),
        base_url: baseUrl(),
        title: "ComfyUI",
        websocket: true,
        frame: false,
        rewrite_origin: true,
      });
      const mount = result?.mount || {};
      if (!Object.prototype.hasOwnProperty.call(mount, "rewrite_origin")) {
        throw new Error("This Orqella build is older than 0.17.1 and does not support rewrite_origin.");
      }
      if (mount.rewrite_origin !== true) {
        throw new Error("The proxy mount did not accept rewrite_origin.");
      }
      message("Proxy saved. Open the module page to open ComfyUI.", false);
      await loadProxy();
    } catch (error) {
      message(errorText(error));
      $("snippet").textContent = snippet();
    } finally {
      $("configure").disabled = false;
    }
  }

  window.orqella.ready(async (ctx) => {
    context = ctx || context;
    window.orqella.onContext?.((next) => {
      context = next;
      void loadStatus();
    });
    $("snippet").textContent = snippet();
    $("configure").addEventListener("click", configure);
    $("startServer").addEventListener("click", startServer);
    $("refresh").addEventListener("click", async () => {
      message("");
      launchMessage("");
      await Promise.all([loadStatus(), loadProxy()]);
    });
    $("openPage").addEventListener("click", () => call("module.open", { path: "/" }));
    await Promise.all([loadStatus(), loadProxy()]);
  });
})();
