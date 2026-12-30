// bun tests/memory-browser.browser.mjs (uses the existing office-preview dependencies)
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { openBackup } from "./memory-browse-backup.mjs";
import { memoryFixture } from "./memory-browse-fixture.mjs";

const preview = path.resolve("prototype/office-preview");
const load = createRequire(path.join(preview, "package.json"));
const { build } = load("esbuild");
const { chromium } = load("playwright");
const host = path.join(preview, "host.jsx");
const hostSource = (await readFile(host, "utf8")).replace('x: "×", close:', 'X: "×", ChevronRight: "›", x: "×", close:') + `
export const RichMessage = undefined, Portal = undefined;
const saveFixture = rpcHandlers["secretary.memory.save"];
rpcHandlers["secretary.memory.save"] = input => {
  if (window.rejectSave) throw new Error("夹具保存失败");
  return saveFixture(input);
};
rpcHandlers["secretary.memory.browse"] = input => window.fixtureBrowse(input);
`;
const bundle = await build({
  stdin: { loader: "jsx", resolveDir: process.cwd(), contents: `
    import React from "react";
    import {createRoot} from "react-dom/client";
    import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
    import {MemoryBrowser} from "./client/memory-browser";
    import {SecretaryScreen} from "./client/secretary-screen";
    import {OfficeWorkPanel} from "./client/office-work-panel";
    const colors = {surface0:"#fff", surface1:"#f7f9f9", surface2:"#e6f1ef", foreground:"#202929",
      foregroundMuted:"#536663", border:"#dce3e1", accent:"#006c64", accentForeground:"#fff",
      statusDanger:"#c43b30", statusSuccess:"#2d7a56", statusWarning:"#a76210"};
    if(location.search.includes("dark")) Object.assign(colors, {surface0:"#151b21",surface1:"#1e272f",
      surface2:"#293842", foreground:"#f3f6fc",foregroundMuted:"#b1bcc7",border:"#34414d",accent:"#81d9c4"});
    const theme = {colors};
    function Office() {
      const [section,select] = React.useState("pending");
      return <OfficeWorkPanel hostId="preview" compact={innerWidth<640} panelOpen chatOpen={false} tab="work"
        section={section} theme={theme} currentLeader={{id:"leader",name:"示例负责人"}} onSelectSection={select}
        materialContent={<input data-testid="material-draft" defaultValue="保留工作台" />} />;
    }
    createRoot(document.getElementById("root")).render(<QueryClientProvider client={new QueryClient()}>
      {location.search === "?backup" ? <MemoryBrowser theme={theme} hidden={false} onManage={()=>{}} onClose={()=>{}}/> :
        location.search.includes("office") ? <Office/> : <SecretaryScreen theme={theme} onOpenRoom={()=>{}}/>}
    </QueryClientProvider>);
  ` },
  bundle: true, write: false, jsx: "automatic", define: { "process.env.NODE_ENV": '"production"', global: "globalThis" },
  alias: Object.fromEntries(["react","react-dom","react-native-web"].map(name =>
    [name.replace("-web",""),path.dirname(load.resolve(name+"/package.json"))])),
  plugins: [{ name:"fixture-host", setup(b) {
    b.onResolve({ filter:/^@getpaseo\/plugin(\/|$)/ }, () => ({path:host}));
    b.onLoad({ filter:/host\.jsx$/ }, ({path}) => path === host ? {loader:"jsx",contents:hostSource} : undefined);
  }}],
});
const output = await mkdtemp("/tmp/paseo-memory-ui-");
console.log(output);
const generated = process.argv.includes("--generated");
const args = process.argv.slice(2);
const backup = args[0] === "--backup";
if (!backup && args.length && !(generated && args.length === 1)) throw Error("请使用 --backup 或 --generated");
const fixture = backup ? await openBackup(args.slice(1)) : await memoryFixture({ generated });
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
try {
  for (const [screen, width] of backup ? [["backup", 540]] : [["secretary", 1200], ["office", 360], ["secretary-dark", 320]]) {
    const office = screen === "office";
    const page = await browser.newPage({ viewport: {width,height:backup ? 1200 : 800} });
    const errors = [];
    page.on("pageerror", error => { console.error(error.message); errors.push(error.message); });
    page.setDefaultTimeout(backup ? 60000 : 5000);
    let fail = false;
    await page.exposeFunction("fixtureBrowse", input => {
      if (fail) { fail = false; throw Error("intentional fixture error"); }
      return fixture.browse(input);
    });
    await page.route("**/*", route => route.request().resourceType() === "document"
      ? route.fulfill({contentType:"text/html", body:'<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><style>body{margin:0}#root{display:flex;height:100dvh}</style><div id="root"></div></html>'})
      : route.abort());
    await page.goto("http://localhost/?" + screen);
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    const id = name => page.getByTestId(name);
    const shot = async name => {
      await page.waitForTimeout(270);
      await page.screenshot({ path: path.join(output,screen+"-"+name+".png") });
    };
    if (backup) {
      await fixture.capture(id, shot);
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    const trigger = id(office ? "office-memory-trigger" : "secretary-memory-trigger");
    await trigger.waitFor();
    if (!office) await id("secretary-composer-input").fill("未发送的草稿");
    else await id("material-draft").evaluate(el => { el.value = "工作台草稿"; });
    await shot("entry");
    await trigger.click();
    const project = id("memory-browser").getByText("Paseo", { exact:true });
    await project.waitFor();
    if (office) {
      assert.equal(await page.getByText("其他项目", { exact:true }).count(), 0);
      await id("memory-global").click();
      await page.getByText("其他项目", { exact:true }).waitFor();
      await id("memory-current").click();
    }
    await shot("index");
    await project.click();
    if (generated) {
      const index = await fixture.browse({ view: "index" });
      const current = index.items.find(i => i.name === "Paseo");
      const hash = current.projectKey.slice(0, 16);
      const profile = fixture.documents.find(f => f.name === "project-" + hash + ".md");
      const topics = fixture.documents.filter(f => f.name.startsWith("topic-" + hash + "-"));
      assert.ok(profile && topics.length);
      assert.equal(current.topics, topics.length);
      const cards = page.locator('[data-testid^="memory-row-"]');
      await cards.first().waitFor();
      for (const [i, file] of [profile, topics[0]].entries()) {
        const text = await cards.nth(i).innerText();
        assert.ok(file.description && text.includes(file.title) && text.includes(file.description.slice(0, 24)), text);
      }
      await shot("generated");
      await cards.nth(1).click();
      await id("memory-evidence").waitFor();
      const evidence = await id("memory-evidence").innerText();
      assert.ok(evidence.includes(topics[0].title));
      assert.doesNotMatch(evidence, /doNotExpose|private/);
      await shot("topic");
      await id("memory-back").click();
      await id("memory-search").fill("plan-335");
      await id("memory-find").click();
      await id("memory-browser").getByText("文档读取约定", { exact: true }).last().click();
      await id("memory-evidence").waitFor();
      assert.match(await id("memory-evidence").innerText(), /msg-335/);
      await id("memory-back").click();
      assert.equal(await id("memory-search").inputValue(), "plan-335");
      if (screen === "secretary-dark") {
        await id("memory-clear").click();
        await id("memory-history").waitFor();
        await id("memory-search").fill("保留未提交的搜索");
        await fixture.regenerate();
        await cards.nth(1).getByText(/文档默认按需展示/).waitFor({ timeout: 24000 });
        assert.equal(await id("memory-search").inputValue(), "保留未提交的搜索");
        await shot("refreshed");
        await cards.nth(1).click();
        await id("memory-evidence").waitFor();
        await writeFile(path.join(fixture.dir, ".reflow-references.json"),
          JSON.stringify([["a", { archive: { conflict: true } }]]));
        await id("memory-retry").waitFor({ timeout: 24000 });
        assert.equal(await id("memory-evidence").count(), 0);
        assert.doesNotMatch(await id("memory-browser").innerText(), /文档默认按需展示/);
      }
      assert.deepEqual(errors, []);
      console.log(screen, width, "GENERATED PASS");
      await page.close();
      continue;
    }
    await page.getByText("阅读规范", {exact:true}).waitFor();
    await shot("overview");
    assert.equal(await page.getByText("归档事项 1", {exact:true}).count(), 0);
    await id("memory-history").click();
    await page.getByText("归档事项 1", {exact:true}).waitFor();
    await id("memory-back").click();
    await id("memory-history").waitFor();
    if (office) {
      await id("memory-search").fill("跨段检索");
      await id("memory-search").press("Enter");
      await id("memory-browser").getByText(/跨段检索/).first().waitFor();
      await page.getByText("阅读规范", {exact:true}).click();
      await id("memory-start").waitFor();
      assert.match(await id("memory-evidence").innerText(), /跨段检索/);
      assert.doesNotMatch(await id("memory-evidence").innerText(), /private|私密凭据/);
      await id("memory-back").click();
      await id("memory-clear").click();
      await id("memory-history").waitFor();
    }
    await id("memory-search").fill("零预读");
    await id("memory-find").click();
    const hit = page.getByText("文档读取约定", { exact:true });
    await hit.waitFor();
    await shot("search");
    assert.doesNotMatch(await id("memory-browser").innerText(), /OTHER_ONLY|doNotExpose/);
    await hit.click();
    await id("memory-evidence").waitFor();
    assert.match(await id("memory-evidence").innerText(), /零预读/);
    assert.doesNotMatch(await id("memory-evidence").innerText(), /doNotExpose/);
    await shot("source");
    await id("memory-back").click();
    await hit.waitFor();
    await id("memory-clear").click();
    await id("memory-history").waitFor();
    assert.equal(await id("memory-search").inputValue(), "");
    await id("memory-back").click();
    await project.waitFor();
    await id("memory-manage").click();
    await page.getByLabel("返回记忆浏览").waitFor();
    await id("secretary-memory-drawer").getByLabel("MEMORY.md", {exact:true}).waitFor();
    const drawer = id("secretary-memory-drawer");
    await drawer.getByLabel("源码", { exact:true }).click();
    const editor = drawer.getByTestId("memo-markdown-source");
    await page.evaluate(() => { window.rejectSave = true; });
    await editor.fill("修改原文件的隔离草稿");
    await page.getByLabel("返回记忆浏览").click();
    await drawer.getByText("夹具保存失败", { exact:true }).waitFor();
    assert.equal(await editor.inputValue(), "修改原文件的隔离草稿");
    await page.evaluate(() => { window.rejectSave = false; });
    await page.getByLabel("返回记忆浏览").click();
    await project.waitFor();
    await id("memory-manage").click();
    await drawer.getByLabel("源码", { exact:true }).click();
    assert.equal(await editor.inputValue(), "修改原文件的隔离草稿");
    await page.getByLabel("返回记忆浏览").click();
    await project.waitFor();
    fail = true;
    await project.click();
    await id("memory-retry").click();
    await id("memory-history").waitFor();
    await id("memory-close").click();
    await id("memory-browser").waitFor({state:"hidden"});
    if (office) {
      assert.equal(await id("material-draft").inputValue(), "工作台草稿");
      assert.ok(await id("office-work-refresh").isVisible());
    } else assert.equal(await id("secretary-composer-input").inputValue(), "未发送的草稿");
    assert.deepEqual(errors, []);
    console.log(screen, width, "PASS");
    await page.close();
  }
} finally {
  await browser.close();
  await fixture.cleanup();
}
