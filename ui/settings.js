(() => {
  "use strict";

  const MOUNT = "comfyui";
  const $ = (id) => document.getElementById(id);
  let context = { node: { id: "local", name: "local" }, config: {} };

  const call = (method, params) => window.orqella.call(method, params);
  const nodeId = () => context.node?.id || "local";
  const baseUrl = () =>
    String(context.config?.base_url || "http://127.0.0.1:8188").trim().replace(/\/+$/, "");
  const errorText = (error) =>
    String(error?.message || error?.error || error || "Something went wrong.");

  function message(text, bad = true) {
    $("message").textContent = text || "";
    $("message").className = `message${bad ? " bad" : ""}`;
    $("message").hidden = !text;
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

  async function loadStatus() {
    try {
      const status = await call("backend.request", {
        path: `/api/status?url=${encodeURIComponent(baseUrl())}`,
      });
      if (status?.ok) {
        $("serverState").textContent = "Online";
        $("serverDetail").textContent = [
          status.version ? `ComfyUI ${status.version}` : "ComfyUI",
          status.device || "",
        ].filter(Boolean).join(" · ");
        $("mobileState").textContent = "Available";
        $("mobileDetail").textContent = `${baseUrl()}/mobile · CueForge`;
        $("summary").textContent = `ComfyUI is reachable at ${baseUrl()} on ${context.node?.name || "this machine"}.`;
      } else {
        $("serverState").textContent = "Offline";
        $("serverDetail").textContent = status?.error || baseUrl();
        $("mobileState").textContent = "Unknown";
        $("mobileDetail").textContent = "Needs a running ComfyUI";
        $("summary").textContent = `ComfyUI is not answering at ${baseUrl()}.`;
      }
    } catch (error) {
      $("serverState").textContent = "Unavailable";
      $("serverDetail").textContent = errorText(error);
      $("summary").textContent = "The module backend is not running yet.";
    }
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
      message("Proxy saved. Open the module page to launch ComfyUI.", false);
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
    $("snippet").textContent = snippet();
    $("configure").addEventListener("click", configure);
    $("refresh").addEventListener("click", async () => {
      message("");
      await Promise.all([loadStatus(), loadProxy()]);
    });
    $("openPage").addEventListener("click", () => call("module.open", { path: "/" }));
    await Promise.all([loadStatus(), loadProxy()]);
  });
})();
