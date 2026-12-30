// node tests/office-acceptance-ui.browser.cjs — only the local preview host, no daemon or persistent profile.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const preview = path.resolve(__dirname, "../prototype/office-preview");
const load = require("node:module").createRequire(path.join(preview, "package.json"));
const { chromium } = load("playwright");
const { build } = load("esbuild");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "office-review-"));
const mock = `
window.calls=[];
window.sent=[];
const room={revision:1,leader:innerWidth<500?{id:"agent1",name:"库存同步"}:null,busy:false,entries:[],queue:[]};
rpcHandlers["office.get"]=async()=>structuredClone(room);
rpcHandlers["office.send"]=async input=>{window.sent.push(input);return structuredClone(room)};
rpcHandlers["overview.get"]=async()=>({leaders:[]});
const now="2026-12-30T09:30:00Z";
const canvas=document.createElement("canvas");
canvas.width=720;canvas.height=180;
const ctx=canvas.getContext("2d");
ctx.fillStyle="#e4f0e8";ctx.fillRect(0,0,720,180);
ctx.fillStyle="#265a47";ctx.font="bold 28px sans-serif";ctx.fillText("核对完成     128 / 128",38,70);
ctx.fillRect(38,106,635,12);
rpcHandlers["plan.read_image"]=async()=>({dataUrl:canvas.toDataURL(),fileName:"proof.png"});
const rows=["支付对账","库存同步","订单导出","历史归档","移动端适配"].map((workspaceName,i)=>{
 const ref={workspaceId:"ws-"+i,thingId:"t1",reviewId:"r"+i,version:String(i).repeat(64)};
 const manual=i===0;
 const check={id:"c1",text:"核对汇总数量",kind:manual?"manual":"auto",passed:!manual,verifiedBy:manual?null:"agent",evidence:"共 128 条，差异为 0",howToVerify:["逐行比对原始清单"]};
 const report={summary:"完成全部核对，导出记录与原始流水一致。",screenshots:[{caption:"核对结果",path:"fixture.png",criterionIds:["c1"]}],leftovers:["离线导出仍需联网重试"]};
 return {ref,workspaceName,leaderId:"agent"+i,leaderName:"小周",blockers:[],replacements:i===3?[{title:"统一归档",ref:{...ref,thingId:"v2"}}]:[],
 thing:{id:"t1",title:workspaceName+" · 核对交付",goal:"确保每笔变更都能追溯到原始记录。",createdAt:now,updatedAt:now,
 reviewStatus:"pending",reviewId:ref.reviewId,report,acceptanceCriteria:[{...check,kind:"auto",passed:true,verifiedBy:"agent"}],
 steps:[{id:"step",title:"复核明细",status:"done",acceptanceCriteria:[check],verification:{...report,leftovers:i===2?["请抽查跨日数据"]:report.leftovers,evidence:"逐条核对通过。"}}],
 method:"完整方案说明。".repeat(800)+"报告末尾"}};
});
rpcHandlers["office.acceptance.list"]=async()=>structuredClone({items:rows,warnings:[]});
let last;
rpcHandlers["office.acceptance.preview"]=async input=>{
 calls.push(input);last={...input,previewId:"p"+calls.length,expiresAt:new Date(Date.now()+60000).toISOString()};
 const copy=structuredClone(last);
 if(window.mode==="expired") copy.expiresAt=new Date(0).toISOString();
 if(window.mode==="changed") copy.actions[0].ref.version="different";
 return copy
};
rpcHandlers["office.acceptance.commit"]=async input=>{
 if(input.previewId!==last.previewId||input.confirmed!==true) throw Error("bad preview");
 calls.push(input);
 if(window.mode==="lost") throw Error("模拟回执中断");
 return {receipts:last.actions.map((a,i)=>{
 const item=rows.find(r=>r.ref.workspaceId===a.ref.workspaceId);
 if(a.action==="manual"){
 const c=item.thing.steps[0].acceptanceCriteria[0];
 c.passed=a.passed;c.verifiedBy=a.passed?"user":null;item.ref.version+="x";
 }
 return {ref:a.ref,status:["applied","skipped","skipped","error"][i]||"applied",
 message:["已写入本版","版本已变化","重复请求","写入失败"][i]||"已处理",thing:null};
 })};
};
`;
async function run() {
  const host = path.join(preview, "host.jsx");
  const bundle = await build({
    entryPoints: [path.join(preview, "index.jsx")],
    bundle: true,
    write: false,
    define: { "process.env.NODE_ENV": '"production"', global: "globalThis" },
    alias: Object.fromEntries(
      ["react", "react-dom", "react-native-web"].map((name) => [
        name.replace("-web", ""),
        path.dirname(load.resolve(name + "/package.json")),
      ]),
    ),
    plugins: [
      {
        name: "fixture",
        setup(b) {
          b.onResolve({ filter: /^@getpaseo\/plugin(\/|$)/ }, () => ({ path: host }));
          b.onLoad({ filter: /host\.jsx$/ }, ({ path: p }) =>
            p === host
              ? {
                  loader: "jsx",
                  contents:
                    fs
                      .readFileSync(host, "utf8")
                      .replace(
                        "if (handler) return handler(input ?? {});",
                        'if(name.startsWith("office.acceptance.")) return rpc.output.parse(await handler(rpc.input.parse(input))); if (handler) return handler(input ?? {});',
                      ) + mock,
                }
              : undefined,
          );
          b.onLoad({ filter: /office-preview\/index\.jsx$/ }, ({ path: p }) => ({
            loader: "jsx",
            contents: fs.readFileSync(p, "utf8").replace(
              "createRoot(document",
              `if(innerWidth<500)Object.assign(colors,{surface0:"#181d20",surface1:"#222a2d",surface2:"#313b3e",foreground:"#fff7eb",foregroundMuted:"#c0ccca",border:"#455754",accent:"#a0dab3",accentForeground:"#183127",statusDanger:"#ffa896",statusSuccess:"#9adeb1"});
createRoot(document`,
            ),
          }));
        },
      },
    ],
  });
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  console.log(dir);
  try {
    for (const width of [1440, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 880 } });
      const errors = [];
      page.on("pageerror", (e) => {
        console.error(e);
        errors.push(e.message);
      });
      page.setDefaultTimeout(4000);
      await page.route("**/*", (r) =>
        r.request().url() === "http://fixture.invalid/"
          ? r.fulfill({
              contentType: "text/html",
              body: '<!doctype html><meta charset="utf-8"><style>body{margin:0}#root{display:flex;height:100dvh}</style><div id="root"></div>',
            })
          : r.abort(),
      );
      await page.goto("http://fixture.invalid/");
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      const id = (n) => page.getByTestId("office-" + n);
      const click = (name) => page.getByRole("button", { name, exact: true }).click();
      const snap = async (name) => {
        await page.screenshot({ path: path.join(dir, width + "-" + name + ".png") });
      };
      const count = () => page.evaluate(() => calls.length);
      const finalList = id("final-list");
      const verifyList = async (approvals) => {
        const body = await finalList.innerText();
        assert.equal(body.match(/完成全部核对，导出记录与原始流水一致。/g)?.length, approvals);
        assert.equal(body.match(/遗留 · 离线导出仍需联网重试/g)?.length, approvals);
        assert.equal(body.match(/自动通过 2 项 · 人工核实 0 项 · 截图 1 张/g)?.length, approvals);
        assert.match(body, /共 128 条，差异为 0/);
        assert.match(body, /当前版本 1111111111…/);
        assert.doesNotMatch(body, /[0-9]{64}|ws-1|提审 ID/);
        if (approvals > 1) {
          assert.match(body, /复核明细 · 请抽查跨日数据/);
          assert.match(body, /替代为「统一归档」/);
          assert.match(body, /依据 · 新版已覆盖全量历史记录/);
        }
        const version = finalList.getByRole("button", { name: /当前版本 1111111111/ });
        const before = await count();
        await version.click();
        const details = await finalList.innerText();
        for (const text of ["1".repeat(64), "工作区 ID ws-1", "事项 ID t1", "提审 ID r1"])
          assert.ok(details.includes(text));
        assert.ok(await finalList.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
        if (approvals === 1) await snap("expanded");
        await version.click();
        assert.ok(!(await finalList.innerText()).includes("1".repeat(64)));
        assert.equal(await count(), before);
        const actions = await page.evaluate(() => calls.at(-1).actions);
        assert.deepEqual(actions.find((a) => a.ref.workspaceId === "ws-1").ref, {
          workspaceId: "ws-1",
          thingId: "t1",
          reviewId: "r1",
          version: "1".repeat(64),
        });
        if (approvals > 1)
          assert.equal(actions.find((a) => a.action === "supersede").replacement.version, "3".repeat(64));
      };
      try {
        await id("stage-folder").click();
        await id("work-tab-pending").click();
        await id("acceptance-batch").waitFor();
        await page.getByText("进入验收会", { exact: true }).first().click();
        await page.getByTestId("report-shot-image").first().waitFor();
        await snap("report");
        await page.getByLabel("放大截图：核对结果").first().click();
        await page.keyboard.press("Escape");
        assert.equal(await page.getByRole("button", { name: "预览通过" }).isDisabled(), true);
        await click("我已核实");
        assert.equal(await count(), 1);
        await click("确认已核实");
        await page.getByText("撤销确认", { exact: true }).waitFor();
        assert.equal(await page.getByRole("button", { name: "预览通过" }).isDisabled(), false);
        await click("撤销确认");
        await click("确认撤销核实");
        await page.getByText("我已核实", { exact: true }).waitFor();
        assert.equal(await count(), 4);
        await click("收起回执");
        await click("打回修改");
        const comment = page.getByPlaceholder("请写明问题和修改要求");
        await comment.fill("请补充异常用例");
        const pick = page.waitForEvent("filechooser");
        await id("acceptance").getByTestId("office-image-pick").click();
        await (
          await pick
        ).setFiles({
          name: "test.png",
          mimeType: "image/png",
          buffer: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            "base64",
          ),
        });
        await page.getByLabel("附件 1").waitFor();
        await click("预览打回");
        await snap("reject");
        await click("返回改选");
        assert.equal(await comment.inputValue(), "请补充异常用例");
        await click("暂留");
        assert.equal(await page.getByRole("button", { name: "预览清单" }).isDisabled(), true);
        await click("指定替代");
        await page.getByRole("checkbox", { name: /统一归档/ }).click();
        assert.equal(await page.getByRole("button", { name: "加入收起清单" }).isDisabled(), true);
        await page.getByPlaceholder("替代依据").fill("新版已覆盖全量历史记录");
        await click("加入收起清单");
        await click("选中全部可验项");
        await snap("batch");
        await click("预览清单");
        await page.getByText("确认通过 3 项 / 按替代收起 1 项").waitFor();
        await verifyList(3);
        await page.getByText("确认通过 3 项 / 按替代收起 1 项").scrollIntoViewIfNeeded();
        await snap("preview");
        await click("返回改选");
        await page.getByRole("checkbox", { name: "排除" }).first().click();
        await click("预览清单");
        await page.getByText("确认通过 2 项 / 按替代收起 1 项").waitFor();
        await click("返回改选");
        await click("选中全部可验项");
        await click("预览清单");
        await click("确认通过 3 项 / 按替代收起 1 项");
        await id("receipts")
          .getByText(/写入失败/)
          .waitFor();
        await snap("receipts");
        const callsLog = await page.evaluate(() => calls);
        assert.deepEqual(callsLog.at(-1), { previewId: "p8", confirmed: true });
        assert.ok(callsLog.at(-2).actions.every((a) => a.ref.workspaceId !== "ws-0"));
        await click("收起回执");
        await click("返回待处理");
        await id("acceptance-batch").click();
        await page.getByRole("button", { name: "查看报告" }).first().click();
        await click("预览通过");
        await finalList.waitFor();
        await snap("single");
        await verifyList(1);
        await click("确认通过 1 项 / 按替代收起 0 项");
        assert.deepEqual(await page.evaluate(() => calls.at(-1)), { previewId: "p10", confirmed: true });
        await id("receipts").waitFor();
        await click("收起回执");
        await page.getByRole("button", { name: "查看报告" }).first().click();
        await page.evaluate(() => (window.mode = "expired"));
        await click("预览通过");
        await page.getByText(/清单已过期/).waitFor();
        await page.evaluate(() => (window.mode = "changed"));
        await click("预览通过");
        await page.getByText(/预览与选择不一致/).waitFor();
        assert.equal(await count(), 13);
        await page.evaluate(() => (window.mode = "lost"));
        await click("预览通过");
        await click("确认通过 1 项 / 按替代收起 0 项");
        await id("receipts")
          .getByText(/结果未知/)
          .waitFor();
        await click("收起回执");
        await page.evaluate(() => (window.mode = "normal"));
        await click(width < 500 ? "带报告追问" : "请负责人入场讲解");
        assert.match(
          await id("composer-input").inputValue(),
          width < 500 ? /按这份报告逐项讲解/ : /库存同步.*讲解/,
        );
        assert.deepEqual(await page.evaluate(() => sent), []);
        assert.equal(await count(), 15);
        await id("chat-close").click();
        await id("acceptance").getByText("库存同步 · 核对交付", { exact: true }).last().waitFor();
        await snap("return");
        await click("打回修改");
        await comment.fill("请复核");
        await click("预览打回");
        await click("确认打回修改");
        await id("receipts").waitFor();
        assert.equal(await count(), 17);
        assert.deepEqual(errors, []);
        console.log(width, "ok");
      } catch (e) {
        await snap("failure");
        throw e;
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
