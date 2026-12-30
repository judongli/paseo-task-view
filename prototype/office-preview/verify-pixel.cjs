// From repository root: node prototype/office-preview/verify-pixel.cjs
// Requires the preview dependencies and Chrome. All browser requests stay local.
const assert = require("node:assert/strict");
const path = require("node:path");
const { build } = require("esbuild");
const { chromium } = require("playwright");

async function bundle() {
  const dir = pkg => path.dirname(require.resolve(pkg + "/package.json"));
  const result = await build({
    entryPoints: [path.join(__dirname, "index.jsx")], bundle: true, write: false,
    define: { "process.env.NODE_ENV": '"production"', global: "globalThis" },
    alias: { react: dir("react"), "react-dom": dir("react-dom"), "react-native": dir("react-native-web") },
    plugins: [{
      name: "team-fixture",
      setup(b) {
        b.onResolve({ filter: /^@getpaseo\/plugin(\/|$)/ }, () => ({ path: "rpc", namespace: "fixture" }));
        b.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          resolveDir: __dirname,
          contents: `
            export { defineRpc, defineSubscription, Markdown } from "./host.jsx";
            import { useRpc as preview, agentFixture } from "./host.jsx";
            export const useAgents = agentFixture(${JSON.stringify([first, other, added])});
            export const useRpc = rpc => {
              if (rpc.name === "office.teams") return async () => (await fetch("/teams")).json();
              if (rpc.name === "office.team") return async ({workspaceId, leaderId, workerIds}) => {
                if (workspaceId !== "ws-" + leaderId || !Array.isArray(workerIds)) throw new Error("Invalid agent selection");
                return (await fetch("/team/" + encodeURIComponent(workspaceId))).json();
              };
              return preview(rpc);
            };
          `,
        }));
      },
    }],
  });
  return result.outputFiles[0].contents;
}

const first = {
  id: "a", name: "阿遥", active: true, title: "协作工作台",
  previous: "整理需求", current: "调整列表", acceptance: "排序一致", next: "回归测试",
  workers: [{ id: "dev", name: "小林", active: true, task: "调整列表" }],
};
const updated = {
  ...first, previous: "调整列表", current: "验证草稿", acceptance: "返回保留输入", next: "发布新版本",
  workers: [{ ...first.workers[0], active: false }, { id: "qa", name: "小雨", active: true, task: "核对草稿恢复" }],
};
const other = { ...first, id: "b", name: "小乔", active: false, title: "消息提醒",
  previous: "整理样本", current: "合并提醒", acceptance: "无重复通知", next: "收集反馈", workers: [] };
const added = { ...first, id: "c", name: "辰辰", title: "语音讲解",
  previous: "准备材料", current: "调整语速", acceptance: "音画同步", next: "邀请试听", workers: [] };

async function verify(browser, js, width, height) {
  const touch = width < 900;
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: touch });
  const errors = [], polls = [];
  const slowGroup = Promise.withResolvers();
  const returning = Promise.withResolvers();
  let holdRefresh = false;
  let changed = false;
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
  page.setDefaultTimeout(10000);
  const server = require("node:http").createServer(async (req, res) => {
    if (req.url === "/app.js") {
      res.setHeader("Content-Type", "text/javascript");
      return res.end(js);
    }
    if (req.url === "/teams" || req.url.startsWith("/team/")) {
      polls.push([Date.now(), changed, req.url]);
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", "application/json");
      const teams = changed ? [updated, other, added] : [first, other];
      if (req.url === "/teams") {
        const roots = teams.map(({ id, name }) => ({ workspaceId: "ws-" + id, name, familyIds: ["ws-" + id] }));
        return res.end(JSON.stringify({ roots }));
      }
      const team = teams.find(t => req.url === "/team/ws-" + t.id);
      if (team === first) await slowGroup.promise;
      if (holdRefresh) await returning.promise;
      return res.end(JSON.stringify({ team: team ?? null, incomplete: false }));
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<!doctype html>
      <html lang="zh-CN"><meta name="viewport" content="width=device-width,initial-scale=1">
      <style>body{margin:0}#root{display:flex;height:100dvh}</style>
      <div id="root"></div><script src="/app.js"></script></html>`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const id = key => page.getByTestId("office-" + key);
  const room = id("room");
  const input = id("composer-input");
  const draft = "稍后继续核对横滑后的草稿 " + width;
  const shot = async name => {
    const file = path.join(__dirname, "screenshots", "pixel", width + "-" + name + ".png");
    await page.screenshot({ path: file });
    console.log(file);
  };
  const settled = async key => {
    await page.waitForFunction(key => {
      const el = document.querySelector('[data-testid="office-' + key + '"]');
      if (!el || el.closest("[inert]")) return false;
      const box = el.getBoundingClientRect();
      return box.width && box.x >= -0.5 && box.right <= innerWidth + 0.5 &&
        !document.getAnimations().some(a => a.transitionProperty === "transform" && a.playState === "running");
    }, key);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert.deepEqual(errors, []);
  };
  const session = await page.context().newCDPSession(page);
  async function slide(forward, y) {
    const start = width * (forward ? .8 : .2);
    if (!touch) {
      await page.mouse.move(start, y);
      await page.mouse.wheel(forward ? 180 : -180, 1);
    } else {
      for (let i = 0; i <= 12; i++) {
        await session.send("Input.dispatchTouchEvent", {
          type: i ? "touchMove" : "touchStart",
          touchPoints: [{ x: start + width * (forward ? -.25 : .25) * i / 12, y: y + i / 3 }],
        });
        await page.waitForTimeout(16);
      }
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
    await page.waitForTimeout(400);
    const partial = touch ? width / 4 : 180;
    const expected = forward ? width - partial : partial;
    assert(Math.abs((await room.boundingBox()).x - expected) <= 2, "partial slide must stay in place");
  }
  async function bubble(data) {
    const card = room.getByRole("button").filter({ hasText: data.title });
    await card.getByText(data.current, { exact: true }).waitFor();
    await card.scrollIntoViewIfNeeded();
    for (const label of ["上一步", "当前", "验收", "下一步"]) {
      assert.equal(await card.getByText(label, { exact: true }).count(), 1, label);
    }
    const values = [data.title, data.previous, data.current, data.acceptance, data.next];
    for (const value of values) {
      const el = card.getByText(value, { exact: true });
      assert(await el.evaluate(node => {
        const r = node.getBoundingClientRect();
        return r.width > 0 && r.x >= 0 && r.right <= innerWidth && r.y >= 0 && r.bottom <= innerHeight &&
          node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1;
      }), value + " clipped");
    }
    console.log(width, values.join(" / "));
  }
  try {
    await page.goto("http://127.0.0.1:" + server.address().port);
    await settled("chat");
    await input.fill(draft);
    await shot("draft");
    await room.getByText(other.current, { exact: true }).waitFor({ state: "attached" });
    assert.deepEqual(polls.map(p => p[2]).sort(), ["/team/ws-a", "/team/ws-b", "/teams"]);
    const chat = await id("chat").boundingBox();
    await slide(true, chat.y + chat.height / 2);
    assert(polls.filter(p => p[2] === "/teams").length > 1, "partial visibility should refresh the directory");
    await slide(true, chat.y + chat.height / 2);
    await page.waitForFunction(() => Math.abs(document.querySelector('[data-testid="office-room"]').getBoundingClientRect().x) < 0.5);
    await settled("room-back");
    await bubble(other);
    assert.equal(polls.filter(p => p[2] === "/team/ws-a").length, 1, "prefetch should share the pending request");
    assert.equal(await room.getByText(first.current, { exact: true }).count(), 0);
    assert.equal(await room.getByText("正在同步分工…").count(), 0);
    slowGroup.resolve();
    await room.getByText(/办公室.*2 组/).waitFor();
    await bubble(first);
    await bubble(other);
    await shot("room");
    changed = true;
    await bubble(updated);
    await room.getByText(/办公室.*3 组/).waitFor();
    assert.equal(await room.getByText(first.acceptance, { exact: true }).count(), 0);
    await shot("updated");
    if (touch) {
      await page.mouse.move(200, 320);
      await page.mouse.wheel(width, 0);
      await page.waitForTimeout(300);
    }
    await bubble(added);
    await shot("added");
    assert(polls.some(([, after]) => after));
    if (touch) {
      await page.mouse.wheel(-width, 0);
      await page.waitForTimeout(300);
    }
    await room.getByRole("button", { name: /阿遥.*分工/ }).click();
    await id("detail").getByText("核对草稿恢复", { exact: true }).waitFor();
    await shot("workers");
    await id("detail").getByText("返回全景").click();
    await slide(false, height * .5);
    await id("room-back").click();
    await page.waitForFunction(() => Math.abs(document.querySelector('[data-testid="office-room"]').getBoundingClientRect().x - innerWidth) < 0.5);
    await settled("chat");
    assert.equal(await input.inputValue(), draft);
    await shot("return");
    const count = polls.length;
    await page.waitForTimeout(5500);
    assert.equal(polls.length, count, "team polling continued while hidden");
    holdRefresh = true;
    await Promise.all([
      page.waitForRequest(req => req.url().endsWith("/team/ws-a"), { timeout: 4000 }),
      (async () => {
        await id("chat-close").click();
        await id("room-open").click();
      })(),
    ]);
    await settled("room-back");
    await bubble(updated);
    assert.equal(await room.getByText("正在同步分工…").count(), 0);
    returning.resolve();
    assert.deepEqual(errors, []);
    console.log({ width, gesture: touch ? "touch" : "wheel", polls: polls.map(([t, v, url]) => [t - polls[0][0], v, url]), draft, errors });
  } catch (err) {
    console.error(width, errors, (await room.innerText({ timeout: 1000 }).catch(() => "")).slice(0, 500));
    await shot("failure").catch(console.error);
    throw err;
  } finally {
    slowGroup.resolve();
    returning.resolve();
    server.close();
    await page.close();
  }
}

(async () => {
  const js = await bundle();
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  try {
    console.log("Chrome", browser.version());
    const results = await Promise.allSettled([[1440, 900], [390, 844]].map(size => verify(browser, js, ...size)));
    for (const result of results) if (result.status === "rejected") {
      console.error(result.reason);
      process.exitCode = 1;
    }
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
