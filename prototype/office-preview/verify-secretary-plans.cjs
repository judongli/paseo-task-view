// node prototype/office-preview/verify-secretary-plans.cjs
// Independent browser acceptance & screenshot capture for SecretaryPlansPanel:
// - Follow-ups above, "等你处理" pending reports below (1440/390, warm/dark, pending-only, follow-ups-only)
// - Legacy response compatibility and plain-text XSS scenario (?mode=xss)
// - Real OfficeScreen bubble entry smoke check
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { mkdirSync } = require("node:fs");
const path = require("node:path");
const { build } = require("esbuild");
const { chromium } = require("playwright");
const { startServer: startOfficeServer } = require("./verify-stage.cjs");

async function startPlansServer() {
  const hostShim = `
    import { useCallback } from "react";
    export function defineRpc(spec) { return spec; }
    export function useRpc(contract) {
      return useCallback(async () => {
        if (contract && contract.name === "secretary.plans") {
          return window.__plansAcceptanceSnapshot;
        }
        throw new Error("unexpected rpc: " + (contract && contract.name));
      }, [contract]);
    }
  `;
  const bundle = await build({
    entryPoints: [path.join(__dirname, "plans-acceptance.jsx")],
    bundle: true,
    write: false,
    define: { "process.env.NODE_ENV": '"production"', global: "globalThis" },
    alias: {
      react: path.dirname(require.resolve("react/package.json")),
      "react-dom": path.dirname(require.resolve("react-dom/package.json")),
      "react-native": path.dirname(require.resolve("react-native-web/package.json")),
    },
    plugins: [
      {
        name: "plans-acceptance-host",
        setup(b) {
          b.onResolve({ filter: /^@getpaseo\/plugin(\/|$)/ }, () => ({
            path: "plans-acceptance-host",
            namespace: "plans-shim",
          }));
          b.onLoad({ filter: /.*/, namespace: "plans-shim" }, () => ({
            contents: hostShim,
            loader: "js",
          }));
        },
      },
    ],
  });

  const server = createServer((req, res) => {
    if (req.url === "/app.js") {
      res.setHeader("Content-Type", "text/javascript");
      res.end(bundle.outputFiles[0].contents);
    } else {
      res.setHeader("Content-Type", "text/html;charset=utf-8");
      res.end(`<!doctype html><html lang="zh-CN"><meta name="viewport" content="width=device-width, initial-scale=1">
        <title>SecretaryPlansPanel · 独立验收样例</title>
        <style>body{margin:0;background:#fff8e6;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}#root{display:flex;height:100dvh}</style>
        <div id="root"></div><script src="/app.js"></script></html>`);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: "http://127.0.0.1:" + server.address().port };
}

async function assertNoHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert(overflow <= 1, `${label}: unexpected horizontal overflow ${overflow}px`);
}

async function main() {
  const outDir = path.join(__dirname, "screenshots", "secretary-plans");
  mkdirSync(outDir, { recursive: true });
  const { server: plansServer, url: plansUrl } = await startPlansServer();
  const { server: officeServer, url: officeUrl } = await startOfficeServer();
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });

  try {
    // 1. Desktop 1440x900
    const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const desktopErrors = [];
    desktop.on("pageerror", (e) => desktopErrors.push(e.message));
    desktop.setDefaultTimeout(7000);
    const shot = async (page, name) => {
      const file = path.join(outDir, name + ".png");
      await page.screenshot({ path: file });
      console.log(file);
    };

    await desktop.goto(plansUrl + "?mode=full");
    await desktop.getByTestId("secretary-plan-timeline").waitFor({ state: "visible" });
    const followups = await desktop.getByTestId("secretary-followups").innerText();
    assert(followups.includes("定时跟进") && followups.includes("13:10") && followups.includes("核对 E2E 首轮巡检结果"));
    assert(followups.includes("20:00") && followups.includes("发版后核对官网下载和更新"));
    const pendingText = await desktop.getByTestId("secretary-pending").innerText();
    assert(pendingText.includes("等你处理 · 2"), pendingText);
    assert(pendingText.includes("待决策") && pendingText.includes("待验收"));
    assert(pendingText.includes("Win7 是否纳入本次发版") && pendingText.includes("体积增加约 18MB"));
    assert(pendingText.includes("汇报于 今天 12:28"));
    const order = await desktop.evaluate(() => {
      const f = document.querySelector('[data-testid="secretary-followups"]').getBoundingClientRect().top;
      const p = document.querySelector('[data-testid="secretary-pending"]').getBoundingClientRect().top;
      return p > f;
    });
    assert(order, "follow-ups render above pending");
    for (const gone of ["secretary-handbook-section", "secretary-next-work-card"]) {
      assert.equal(await desktop.getByTestId(gone).count(), 0);
    }
    await assertNoHorizontalOverflow(desktop, "desktop-full");
    await shot(desktop, "full-1440");

    await desktop.goto(plansUrl + "?mode=full&theme=dark");
    await desktop.getByTestId("secretary-pending").waitFor({ state: "visible" });
    await assertNoHorizontalOverflow(desktop, "desktop-dark");
    await shot(desktop, "full-dark-1440");

    await desktop.goto(plansUrl + "?mode=pending-only");
    await desktop.getByTestId("secretary-pending").waitFor({ state: "visible" });
    assert((await desktop.getByTestId("secretary-followups").innerText()).includes("暂无定时跟进"));
    await shot(desktop, "pending-only-1440");

    await desktop.goto(plansUrl + "?mode=followups-only");
    await desktop.getByTestId("secretary-followups").waitFor({ state: "visible" });
    assert.equal(await desktop.getByTestId("secretary-pending").count(), 0);
    await shot(desktop, "followups-only-1440");

    // Old-shape response still renders; old handbook/autonomous card are gone, row is kept
    await desktop.goto(plansUrl + "?mode=legacy");
    await desktop.getByTestId("secretary-followups").waitFor({ state: "visible" });
    const legacyText = await desktop.getByTestId("secretary-plan-timeline").innerText();
    assert(legacyText.includes("旧自主巡检") && !legacyText.includes("旧工作手册"));
    assert.equal(await desktop.getByTestId("secretary-pending").count(), 0);

    // Plain-text security: markup in title/summary is literal and never executes
    await desktop.goto(plansUrl + "?mode=xss");
    await desktop.getByTestId("secretary-pending").waitFor({ state: "visible" });
    const xssText = await desktop.getByTestId("secretary-pending").innerText();
    assert(xssText.includes("<script>window.__planXss = true;</script>"));
    assert(xssText.includes('<img src=x onerror="window.__planXss = true" />'));
    assert.equal(await desktop.evaluate(() => Boolean(window.__planXss)), false);

    // Office bubble entry smoke check (real OfficeScreen)
    await desktop.goto(officeUrl + "?scenario=panels");
    await desktop.getByTestId("office-plan-bubble").waitFor({ state: "visible" });
    const bubbleBox = await desktop.getByTestId("office-plan-bubble").boundingBox();
    assert(bubbleBox && bubbleBox.width > 0 && bubbleBox.height > 0);
    await desktop.mouse.click(bubbleBox.x + bubbleBox.width / 2, bubbleBox.y + bubbleBox.height / 2);
    await desktop.getByTestId("secretary-plan-timeline").waitFor({ state: "visible" });
    await desktop.getByTestId("secretary-plan-timeline").getByText("定时跟进").waitFor();

    assert.deepEqual(desktopErrors, [], `desktop page errors: ${desktopErrors.join("; ")}`);
    await desktop.close();

    // 2. Mobile 390x844
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const phoneErrors = [];
    phone.on("pageerror", (e) => phoneErrors.push(e.message));
    phone.setDefaultTimeout(7000);
    for (const [mode, theme, name] of [["full", "", "full-390"], ["full", "&theme=dark", "full-dark-390"], ["pending-only", "", "pending-only-390"]]) {
      await phone.goto(plansUrl + "?mode=" + mode + theme);
      await phone.getByTestId("secretary-plan-timeline").waitFor({ state: "visible" });
      await assertNoHorizontalOverflow(phone, "phone-" + name);
      const file = path.join(outDir, name + ".png");
      await phone.screenshot({ path: file });
      console.log(file);
    }

    assert.deepEqual(phoneErrors, [], `phone page errors: ${phoneErrors.join("; ")}`);
    await phone.close();
  } finally {
    await browser.close();
    plansServer.close();
    officeServer.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
