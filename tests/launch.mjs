import test from "node:test";
import assert from "node:assert/strict";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");

test("starts ComfyUI offline and falls back to desktop when CueForge is absent", async t => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:360,height:740}});
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(() => {
    const ctx = {
      node: {id:"local", name:"Studio"},
      client: "mobile",
      config: {base_url:"http://127.0.0.1:8188", mobile_path:"/mobile", auto_open:true, auto_start:false},
      module: {granted_permissions:["app.open","backend","node.proxy:comfyui","storage"]},
    };
    window.calls = [];
    let launching = false;
    let polls = 0;
    window.orqella = {
      ready(fn) { fn(ctx); },
      onContext() {},
      async call(method, args) {
        calls.push([method, args?.path, args?.method]);
        if (method === "storage.get") return null;
        if (method === "proxy.status") return {
          ok: launching && polls >= 2,
          base_url: "http://127.0.0.1:8188",
          error: launching && polls >= 2 ? undefined : "ComfyUI is offline",
        };
        if (method === "backend.request") {
          if (args.method === "POST" && args.path === "/api/launch") {
            launching = true;
            return {ok:true, starting:true};
          }
          if (args.path.startsWith("/api/status")) {
            if (!launching) {
              return {ok:false, error:"ComfyUI is not reachable", launch:{available:true, local:true, command:"test-command", source:"configured", starting:false}};
            }
            polls += 1;
            if (polls < 2) {
              return {ok:false, error:"ComfyUI is not reachable", launch:{available:true, local:true, command:"test-command", source:"configured", starting:true}};
            }
            return {ok:true, queue:{running:0,pending:0}, mobile_available:false, launch:{available:true, local:true, command:"test-command", source:"configured", starting:true}};
          }
        }
        if (method === "app.open") return {ok:true};
        throw new Error(`unexpected call ${method} ${args?.path || ""}`);
      },
    };
  });
  await page.goto(new URL("../ui/index.html", import.meta.url).href);
  await page.locator("#start").waitFor({state:"visible"});
  assert.equal(await page.locator("#start").textContent(), "Start ComfyUI");
  await page.click("#start");
  await page.getByText("Starting ComfyUI…").waitFor();
  await page.waitForFunction(() => window.calls.some(([m]) => m === "app.open"));
  assert.deepEqual(await page.evaluate(() => calls.filter(([m]) => m === "app.open")), [["app.open", "/", undefined]]);
  await page.locator("#start").waitFor({state:"hidden"});
  assert.ok(await page.evaluate(() => calls.some(([m, p, verb]) => m === "backend.request" && p === "/api/launch" && verb === "POST")));
  assert.deepEqual(errors, []);
});
