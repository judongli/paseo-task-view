// Run with node tests/office-composer.browser.cjs after installing the existing office-preview dependencies.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const preview = path.resolve(__dirname, "../prototype/office-preview");
const load = require("node:module").createRequire(path.join(preview, "package.json"));
const { chromium } = load("playwright");
const { build } = load("esbuild");

const mock = `
const pic = { mimeType:"image/png", data:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" };
window.calls = [];
window.failNextStop = false;
const room = { revision:1, busy:true, pendingRound:"active", leader:null,
  entries:[
    { id:"u-old", clientId:"old", role:"user", name:"我", text:"取回" },
    { id:"s-old", role:"system", name:"办公室", text:"送达不确定" },
  ],
  queue:[],
  error:"送达不确定",
  failed:[{clientId:"old", target:"secretary", text:"取回", imageCount:1, error:"送达不确定"}] };
window.__room = room;
rpcHandlers["office.get"] = async () => structuredClone(room);
rpcHandlers["office.send"] = async input => {
  window.calls.push(input);
  if (window.calls.length === 1) await new Promise(resolve => window.acceptFirst = resolve);
  room.queue.push({ clientId:input.clientId, target:input.target, text:input.text, imageCount:input.images?.length ?? 0 });
  room.revision++;
  return structuredClone(room);
};
rpcHandlers["office.stop"] = async ({round}) => {
  if (window.failNextStop) {
    window.failNextStop = false;
    throw new Error("NetworkError: ECONNRESET");
  }
  window.stopped = round;
  room.busy = false;
  delete room.pendingRound;
  const stopMsg = "办公室已停止等待本轮回复。已投递的任务可能仍在运行。";
  room.entries.push({ id:"s-stop-" + room.revision, role:"system", name:"办公室", text:stopMsg });
  room.error = stopMsg;
  room.revision++;
  return structuredClone(room);
};
window.sendNowCalls = [];
window.failNextSendNow = false;
rpcHandlers["office.send-now"] = async ({clientId}) => {
  window.sendNowCalls.push(clientId);
  if (window.failNextSendNow) {
    window.failNextSendNow = false;
    throw new Error("host busy");
  }
  const at = room.queue.findIndex(row => row.clientId === clientId);
  if (at < 0) throw new Error("该待发消息已不存在");
  const [row] = room.queue.splice(at, 1);
  room.entries.push({ id:"u-now-" + clientId, clientId, role:"user", name:"我", text:row.text });
  room.revision++;
  return structuredClone(room);
};
rpcHandlers["office.recover"] = async ({clientId}) => ({clientId,target:"secretary",text:"取回",images:[pic]});
rpcHandlers["office.dismiss-failed"] = async () => {
  room.failed = [];
  room.revision++;
  return structuredClone(room);
};
`;

async function run() {
  const host = path.join(preview, "host.jsx");
  const bundle = await build({
    entryPoints: [path.join(preview, "index.jsx")], bundle:true, write:false,
    define: { "process.env.NODE_ENV": '"production"', global:"globalThis" },
    alias: Object.fromEntries(["react","react-dom","react-native-web"].map(name =>
      [name.replace("-web",""),path.dirname(load.resolve(name+"/package.json"))])),
    plugins: [{ name:"office-test", setup(b) {
      b.onResolve({ filter:/^@getpaseo\/plugin(\/|$)/ }, () => ({path:host}));
      b.onLoad({ filter:/host\.jsx$/ }, ({path}) => path === host
        ? {loader:"jsx",contents:fs.readFileSync(host,"utf8")+mock} : undefined);
    }}],
  });
  const browser = await chromium.launch({ channel:process.env.BROWSER_CHANNEL || "chrome" });
  try {
    for (const width of [1440,390]) {
      const page = await browser.newPage({viewport:{width,height:844}});
      page.setDefaultTimeout(5000);
      const errors = [];
      page.on("pageerror", e => { errors.push(e.message); console.error(e.message); });
      await page.route("http://localhost/", route => route.fulfill({ contentType:"text/html",
        body:'<!doctype html><style>body{margin:0}#root{display:flex;height:100dvh}</style><div id="root"></div>' }));
      await page.goto("http://localhost/");
      await page.addScriptTag({content:bundle.outputFiles[0].text});
      const id = name => page.getByTestId("office-"+name);
      const input = id("composer-input");
      await id("stage-secretary").click();
      await id("stop").waitFor();
      // Stop button uses "■ 停止等待", no error-like persistent banner, and has accessible on-demand help.
      assert.equal((await id("stop").innerText()).trim(), "■ 停止等待");
      assert.equal(await page.getByText("仅停止本轮接收，后台可能继续").count(), 0);
      assert.equal(await id("stop-hint").count(), 0);
      assert.match(await id("stop").getAttribute("aria-label") || "", /此条回复不再显示.*后台任务可能继续/);
      await id("stop-help").click();
      await id("stop-hint").waitFor();
      assert.match(await id("stop-hint").innerText(), /此条回复不再显示.*后台任务可能继续运行/);
      await page.getByText("知道了").click();
      await id("stop-hint").waitFor({ state: "hidden" });
      // Same clientId failure in history + failed[] must not duplicate in composer errorBar.
      assert.equal(await page.getByText("送达不确定").count(), 1);
      // Stop failure must not leak raw English and must clear when pendingRound changes.
      await page.evaluate(() => { window.failNextStop = true; });
      await id("stop").click();
      await page.getByText(/未能确认停止等待/).waitFor();
      assert.equal(await page.getByText(/NetworkError|ECONNRESET/).count(), 0);
      await input.fill("第一条");
      await id("send").click();
      assert.equal(await input.inputValue(),"");
      await input.evaluate(el => {
        const data = new DataTransfer();
        const canvas = document.createElement("canvas");
        const bytes = Uint8Array.from(atob(canvas.toDataURL().split(",")[1]), c => c.charCodeAt(0));
        data.items.add(new File([bytes],"test.png",{type:"image/png"}));
        el.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
      });
      await id("image-thumb-0").waitFor();
      await input.fill("第二条");
      await input.press("Enter");
      await id("stop").waitFor();
      assert.equal(await page.evaluate(() => calls.length),1);
      const picker = page.waitForEvent("filechooser");
      await id("image-pick").click();
      await (await picker).setFiles({
        name:"picked.png", mimeType:"image/png",
        buffer:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64"),
      });
      await id("image-thumb-0").waitFor();
      await id("send").click();
      await id("stop").waitFor();
      assert.equal(await page.evaluate(() => calls.length),1);
      await input.fill("新草稿");
      await page.evaluate(() => window.acceptFirst());
      await page.waitForFunction(() => calls.length === 3);
      assert.equal(await page.evaluate(() => calls[1].images.length),1);
      assert.equal(await page.evaluate(() => calls[2].images.length),1);
      assert.equal(await page.evaluate(() => calls[2].text),"");
      assert.equal(await input.inputValue(),"新草稿");
      await input.fill("");
      await id("stop").click();
      await id("stop").waitFor({state:"hidden"});
      assert.equal(await page.evaluate(() => window.stopped),"active");
      // stopError cleared on round change, and stop system message + room.error is shown only once (not duplicated).
      assert.equal(await page.getByText(/未能确认停止等待/).count(), 0);
      assert.equal(await page.getByText("办公室已停止等待本轮回复。已投递的任务可能仍在运行。").count(), 1);
      assert((await id("queue").innerText()).includes("第二条"));
      // 立即发送: server-queued rows only, original recipient, no extra confirm step, draft kept.
      const rows = await page.evaluate(() => structuredClone(window.__room.queue));
      assert(rows.length >= 2);
      assert.match(await id("queue-note").innerText(), /立即发送会结束本轮等待，并可能中断收件人当前回复。/);
      assert.equal(await page.getByText("立即发送",{exact:true}).count(), rows.length);
      await input.fill("保留草稿");
      await page.screenshot({ path: path.join(preview, "screenshots", `office-send-now-before-${width}.png`) });
      await page.evaluate(() => { window.failNextSendNow = true; });
      await id("send-now-" + rows[0].clientId).click();
      await page.getByText(/立即发送失败：host busy/).waitFor();
      assert.equal(await page.evaluate(() => window.__room.queue.length), rows.length);
      assert.equal(await input.inputValue(), "保留草稿");
      await page.screenshot({ path: path.join(preview, "screenshots", `office-send-now-error-${width}.png`) });
      await id("send-now-" + rows[0].clientId).click();
      await page.waitForFunction(first => !window.__room.queue.some(row => row.clientId === first), rows[0].clientId);
      assert.deepEqual(await page.evaluate(() => window.sendNowCalls), [rows[0].clientId, rows[0].clientId]);
      assert.deepEqual(await page.evaluate(() => window.__room.queue.map(row => row.clientId)), rows.slice(1).map(row => row.clientId));
      assert.equal(await page.evaluate(() => calls.length), 3);
      assert.equal(await input.inputValue(), "保留草稿");
      await page.screenshot({ path: path.join(preview, "screenshots", `office-send-now-${width}.png`) });
      await input.fill("");
      await page.getByText(/查看并取回/).click();
      await id("failed").getByText("送达不确定").waitFor();
      await page.getByText("取回编辑",{exact:true}).click();
      await id("failed").waitFor({state:"hidden"});
      assert.equal(await input.inputValue(),"取回");
      await id("image-thumb-0").waitFor();
      await id("send").click();
      await page.waitForFunction(() => calls.length === 4);
      assert.notEqual(await page.evaluate(() => calls[3].clientId),"old");
      assert.equal(await page.evaluate(() => calls[3].images.length),1);
      // Standalone non-duplicate room.error still renders composer errorBar with "继续编辑" action.
      await page.evaluate(() => {
        window.__room.error = "备讲未完成，可手动请负责人继续讲解。";
        window.__room.revision++;
      });
      await page.getByText("备讲未完成，可手动请负责人继续讲解。").waitFor();
      await page.getByText("继续编辑").click();
      assert.equal(await input.evaluate(el => document.activeElement === el), true);
      assert.deepEqual(errors,[]);
      await page.close();
      console.log("PASS office composer",width);
    }
  } finally { await browser.close(); }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
