// node verify-thirty.cjs — exercise the real pager, room and details on loopback.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const path = require("node:path");
const { chromium } = require("playwright");

async function verify(browser, url, mobile, scenario) {
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 960 };
  const { width } = viewport;
  const [count, people, title, task] = scenario === "two" ? [2, 6] : scenario === "many"
    ? [5, 13, "跨组联调", "对齐口径"]
    : [10, 30, "主题配色", "调整暗色对比度"];
  const page = await browser.newPage({ viewport, isMobile: mobile, hasTouch: mobile, reducedMotion: "reduce" });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const room = page.getByTestId("office-room");
  const detail = page.getByTestId("office-detail");
  const badges = room.getByLabel(/查看分工/);
  const actors = () => room.getByTestId(/^office-actor-\d+$/).evaluateAll(nodes =>
    nodes.map(el => Number(el.dataset.testid.split("-").pop())));
  const press = locator => mobile ? locator.tap() : locator.click();
  async function shot(stage) {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(Array.from(document.images, img => img.decode()));
    });
    const file = path.join(__dirname, "screenshots", "actors", scenario + "-" + width + "-" + stage + ".png");
    await page.screenshot({ path: file });
    console.log(file);
  }
  async function at(x) {
    await page.waitForFunction(target =>
      Math.abs(document.querySelector('[data-testid="office-room"]').getBoundingClientRect().x - target) < 0.1, x);
  }
  try {
    await page.goto(url + "?scenario=" + scenario);
    const boardClose = page.getByTestId("office-material-panel").getByLabel("关闭");
    if (await boardClose.isVisible().catch(() => false)) await press(boardClose);
    const chatClose = page.getByTestId("office-chat-close");
    if (await chatClose.isVisible().catch(() => false)) await press(chatClose);
    await press(page.getByTestId("office-room-open"));
    await room.getByText("办公室 · " + count + " 组", { exact: true }).waitFor();
    await at(0);
    assert.equal(await badges.count(), count);
    const ids = await actors();
    assert.equal(ids.length, people);
    assert.equal(new Set(ids).size, people);
    assert(ids.every(n => n >= 0 && n < 50));
    // Two teams per column, one cat per pair of columns including a final odd column.
    assert.equal(await room.getByTestId("office-cat").count(), Math.ceil(count / 4));
    await shot("first");

    const distance = (await room.boundingBox()).width - width;
    if (scenario === "two") {
      const cat = await room.getByTestId("office-cat").boundingBox();
      assert.equal(distance, 0);
      assert(cat.x >= 0 && cat.x + cat.width <= width && cat.y >= 0 && cat.y + cat.height <= viewport.height);
      assert.deepEqual(errors, []);
      console.log("PASS two", width, "cat fully visible", cat);
      return;
    }
    // The 1270-unit five-team scene fits a full desktop viewport at 75%.
    if (!mobile && scenario === "many") {
      assert.equal(distance, 0);
    } else {
      assert(distance > 0);
    }
    if (mobile) {
      const cdp = await page.context().newCDPSession(page);
      for (let moved = 0; moved < distance; moved += 300) {
        for (let i = 0; i <= 10; i++) {
          await cdp.send("Input.dispatchTouchEvent", {
            type: i ? "touchMove" : "touchStart", touchPoints: [{ x: 350 - i * 30, y: 400 }],
          });
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      }
    } else if (distance > 0) {
      await page.mouse.move(width / 2, 400);
      const middle = Math.round(distance / 2);
      await page.mouse.wheel(middle, 0);
      await at(-middle);
      await shot("middle");
      await page.mouse.wheel(Math.ceil(distance - middle), 0);
    }
    await at(-distance);
    await shot("last");
    const last = room.getByText(title, { exact: true });
    const badge = badges.last();
    const progress = room.getByLabel(/查看进度/).last();
    await last.waitFor();
    for (const [entry, text] of [[progress, "上一步"], [badge, task]]) {
      const before = await entry.boundingBox();
      assert(before.x >= 0 && before.x + before.width <= width);
      await press(entry);
      await detail.getByText(text, { exact: true }).waitFor();
      if (mobile) await detail.getByText("返回全景").tap();
      else await page.keyboard.press("Escape");
      await detail.waitFor({ state: "hidden" });
      assert.deepEqual(await entry.boundingBox(), before);
      assert.deepEqual(await actors(), ids);
    }
    await press(page.getByTestId("office-room-back"));
    await at(width);
    assert.deepEqual(errors, []);
    console.log("PASS", scenario, width, people, "unique actors");
  } finally {
    await page.close();
  }
}

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, "preview.cjs")], {
    env: { ...process.env, PORT: "0" }, stdio: ["ignore", "pipe", "inherit"],
  });
  let browser;
  try {
    const url = await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.once("exit", code => reject(Error("Preview exited: " + code)));
      server.stdout.once("data", data => resolve(data.toString().trim()));
    });
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
    for (const scenario of ["two", "many", "thirty"]) {
      await Promise.all([false, true].map(mobile => verify(browser, url, mobile, scenario)));
    }
  } finally {
    server.kill();
    await browser?.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
