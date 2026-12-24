import test from "node:test";
import assert from "node:assert/strict";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");

test("missing proxy access, optional helper and interrupted queue refresh", async t => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:360,height:740}});
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(() => {
    const ctx = {node:{name:"Studio"},client:"mobile",config:{},module:{granted_permissions:[]}};
    window.calls = [];
    window.orqella = {
      ready(fn) { fn(ctx); },
      onContext(fn) {
        window.update = (paused, helper) => fn({...ctx,paused,
          module:{granted_permissions:["app.open","node.proxy:comfyui",...(helper ? ["backend"] : [])]}});
      },
      async call(method,args) {
        calls.push([method,args.path]);
        if (method === "proxy.status") return {ok:true,base_url:"http://127.0.0.1:8188"};
        if (method === "backend.request") {
          await new Promise(r => {window.finish = r;});
          return {ok:true,queue:{running:1,pending:3}};
        }
      },
    };
  });
  await page.goto(new URL("../ui/index.html", import.meta.url).href);
  await page.getByText("App access needed").waitFor();
  assert.ok(await page.isDisabled("#open"));
  await page.evaluate(() => update(false,false));
  await page.getByText(/Queue unavailable/).waitFor();
  await page.click("#open");
  await page.evaluate(() => { update(true,true); update(false,true); });
  await page.getByText(/Checking server and queue/).waitFor();
  assert.ok(await page.isDisabled("#open"));
  await page.evaluate(() => finish());
  await page.locator("#detail").getByText(/3 queued/).waitFor();
  assert.deepEqual(await page.evaluate(() => calls.filter(([m]) => m === "app.open")), [["app.open","/mobile"]]);
  assert.deepEqual(errors, []);
});
