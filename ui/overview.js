(() => {
  "use strict";

  const MOUNT = "comfyui";
  const $ = (id) => document.getElementById(id);
  let context = { node: { id: "local", name: "local" }, config: {}, client: "browser" };
  let override = "";
  let busy = false;
  let timer = null;

  const call = (method, params) => window.orqella.call(method, params);
  const nodeId = () => context.node?.id || "local";
  const baseUrl = () =>
    String(context.config?.base_url || "http://127.0.0.1:8188").trim().replace(/\/+$/, "");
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
    return isPhone() ? "mobile" : "desktop";
  }

  function pathValue(value, fallback) {
    const raw = String(value || fallback).trim();
    return raw.startsWith("/") ? raw : `/${raw}`;
  }

  function render(status) {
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
      const latest = Array.isArray(status.latest) ? status.latest.slice(0, 2) : [];
      $("thumbs").hidden = latest.length === 0;
      $("thumbs").replaceChildren(
        ...latest.map((item) => {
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
      chip.textContent = "Offline";
      $("line").textContent = status?.error || `Nothing is answering at ${baseUrl()}.`;
      $("queue").textContent = "—";
      $("vram").textContent = "—";
      $("thumbs").hidden = true;
      $("thumbs").replaceChildren();
    }
  }

  async function load() {
    try {
      const status = await call("backend.request", {
        path: `/api/status?url=${encodeURIComponent(baseUrl())}`,
      });
      render(status);
    } catch (error) {
      render({ ok: false, error: errorText(error) });
    }
  }

  async function open(view) {
    if (busy) return;
    busy = true;
    try {
      let proxy = null;
      try {
        proxy = await call("proxy.status", { mount: MOUNT, node: nodeId() });
      } catch {
        proxy = null;
      }
      if (!proxy) {
        await call("module.open", { path: "/" });
        return;
      }
      const path = view === "mobile"
        ? pathValue(context.config?.mobile_path, "/mobile")
        : pathValue(context.config?.desktop_path, "/");
      const result = await call("app.open", { mount: MOUNT, node: nodeId(), path });
      if (result?.ok === false) throw new Error(result.error || "The app surface did not open.");
    } catch {
      await call("module.open", { path: "/" }).catch(() => {});
    } finally {
      busy = false;
    }
  }

  window.orqella.ready(async (ctx) => {
    context = ctx || context;
    const saved = await call("storage.get", { key: `view:${nodeId()}` }).catch(() => null);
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
