import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("unsandboxed helper requires acknowledgement before backend access",
  { skip: process.platform !== "linux" || !process.env.ORQELLA_SHELL_KIT }, async t => {
    const { machine } = await import(join(process.env.ORQELLA_SHELL_KIT, "conformance/fleet.mjs"));
    const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
    const hub = await machine(t, {fresh:true});
    const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
    t.after(() => browser.close());
    const page = await browser.newPage();
    await hub.unlock(page, "/__orqella/recovery");
    await page.locator("#install").waitFor();
    const api = hub.origin + "/api/v1";
    const headers = {"X-Orqella":"1"};
    const installed = await page.request.post(api + "/modules/install", {
      headers, data:{path:fileURLToPath(new URL("../", import.meta.url))},
    });
    assert.equal(installed.status(), 200);
    const inventory = async () => (await (await page.request.get(api + "/nodes/local/modules")).json())
      .find(item => item.id === "comfyui");
    const item = await inventory();
    assert.equal(item.backend_sandbox_effective, false);
    assert.ok(!item.granted_permissions.includes("backend"));
    const denied = await page.request.post(api + "/nodes/local/modules/comfyui/permissions/reviewed", {
      headers, data:{permission_revision:item.permission_revision,permissions:["backend"],sandbox_acknowledged:false},
    });
    assert.equal(denied.status(), 400);
    const grant = await page.request.post(api + "/nodes/local/modules/comfyui/permissions/reviewed", {
      headers, data:{permission_revision:item.permission_revision,permissions:["backend"],sandbox_acknowledged:true},
    });
    assert.equal(grant.status(), 200);
    const result = await grant.json();
    if (result.sidecar_error) {
      const log = await page.request.get(api + "/nodes/local/modules/comfyui/log");
      t.diagnostic(await log.text());
    }
    assert.ok(!result.sidecar_error, result.sidecar_error);
    assert.deepEqual((await inventory()).granted_permissions, ["backend"]);
    const restart = await page.request.post(api + "/nodes/local/modules/comfyui/sidecar/restart", {headers});
    assert.equal(restart.status(), 200);
    assert.equal((await restart.json()).sidecar.state, "running");
  });
