(() => {
  "use strict";

  const MOUNT = "comfyui";
  const $ = (id) => document.getElementById(id);
  let context = { node: { id: "local", name: "local" }, config: {}, client: "browser" };
  let override = "";
  let busy = false;
  let timer = null;
  let epoch = 0;
  let checking = false;
  let latest = null;
  const allowed = name => !Array.isArray(context.module?.granted_permissions) ||
    context.module.granted_permissions.includes(name);
  function controls() {
    $("open").disabled = $("mobile").disabled = busy || checking || !!context.paused ||
      !allowed("app.open") || !allowed("node.proxy:comfyui");
  }

  const call = (method, params) => window.orqella.call(method, params);
  const nodeId = () => context.node?.id || "local";
  const baseUrl = () =>
    String(context.config?.base_url || "http://127.0.0.1:8188").trim().replace(/\/+$/, "");
  const mobilePath = () => pathValue(context.config?.mobile_path, "/mobile");
  const gb = (bytes) => (Number(bytes) > 0 ? `${(Number(bytes) / 2 ** 30).toFixed(1)} GB` : "—");
  const errorText = (error) => String(error?.message || error?.error || error || "");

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
    if (!isPhone()) return "desktop";
    return latest?.ok === true && latest.mobile_available === false ? "desktop" : "mobile";
  }

  function pathValue(value, fallback) {
    const raw = String(value || fallback).trim();
    return raw.startsWith("/") ? raw : `/${raw}`;
  }

  function render(status) {
    latest = status;
    const live = status?.ok === true;
    const chip = $("chip");
    const dot = $("dot");
    if (live) {
      dot.className = "dot ok";
      chip.className = "chip ok";
      chip.textContent = status.queue?.running ? "Generating" : "Ready";
      $("line").textContent = [
        `${status.queue?.running || 0} running`,
        `${status.queue?.pending || 0} queued`,
        status.version ? `v${status.version}` : "",
      ].filter(Boolean).join(" · ");
      $("queue").textContent = `${status.queue?.running || 0} / ${status.queue?.pending || 0}`;
      $("vram").textContent = gb(status.vram_free);
      const thumbs = Array.isArray(status.latest) ? status.latest.slice(0, 2) : [];
      $("thumbs").hidden = thumbs.length === 0;
      $("thumbs").replaceChildren(
        ...thumbs.map((item) => {
          const img = document.createElement("img");
          img.src = item.data;
          img.alt = item.filename || "Recent output";
          img.title = item.filename || "";
          return img;
        }),
      );
    } else {
      dot.className = "dot bad";
      chip.className = "chip bad";
      chip.textContent = status?.label || "Offline";
      $("line").textContent = status?.error || `Nothing is answering at ${baseUrl()}.`;
      $("queue").textContent = "—";
      $("vram").textContent = "—";
      $("thumbs").hidden = true;
      $("thumbs").replaceChildren();
    }
    $("mobile").hidden = live && status.mobile_available === false;
  }

  async function load() {
    const request = ++epoch;
    checking = true;
    controls();
    try {
      if (context.paused) return render({label:"Access paused",error:"Check the queue after reconnecting."});
      if (!allowed("app.open") || !allowed("node.proxy:comfyui"))
        return render({label:"Access needed",error:"Review proxy and app access in Apps."});
      if (!allowed("backend"))
        return render({label:"Helper off",error:"Check the queue inside ComfyUI before submitting."});
      const status = await call("backend.request", {
        path: `/api/status?url=${encodeURIComponent(baseUrl())}&mobile_path=${encodeURIComponent(mobilePath())}`,
      });
      if (request === epoch) render(status);
    } catch (error) {
      if (request === epoch) render({ ok: false, error: errorText(error) });
    } finally {
      if (request === epoch) { checking = false; controls(); }
    }
  }

  async function open(view) {
    if ($("open").disabled && $("mobile").disabled) return;
    const request = epoch;
    busy = true;
    controls();
    try {
      let proxy = null;
      try {
        proxy = await call("proxy.status", { mount: MOUNT, node: nodeId() });
      } catch {
        proxy = null;
      }
      if (request !== epoch || context.paused) return;
      if (!proxy?.ok) {
        await call("module.open", { path: "/" });
        return;
      }
      const path = view === "mobile" ? mobilePath() : pathValue(context.config?.desktop_path, "/");
      const result = await call("app.open", { mount: MOUNT, node: nodeId(), path });
      if (result?.ok === false) throw new Error(result.error || "The app surface did not open.");
    } catch {
      if (request === epoch) $("line").textContent = "Open unconfirmed. Check the app before trying again.";
    } finally {
      busy = false;
      controls();
    }
  }

  window.orqella.ready(async (ctx) => {
    context = ctx || context;
    window.orqella.onContext?.(next => { context = next; void load(); });
    const saved = allowed("storage") && !context.paused && await call("storage.get", { key: `view:${nodeId()}` }).catch(() => null);
    override = saved === "mobile" || saved === "desktop" ? saved : "";

    $("open").addEventListener("click", () => open(pickView()));
    $("mobile").addEventListener("click", () => open("mobile"));

    await load();
    timer = setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, 20000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") load();
    });
    window.addEventListener("pagehide", () => clearInterval(timer), { once: true });
  });
})();
