// node prototype/office-preview/verify-extension.cjs
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { mkdirSync } = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

async function verify(browser, url, width, height, touch) {
  const device = touch ? "touch" : "desktop";
  const page = await browser.newPage({ viewport: { width, height }, isMobile: touch, hasTouch: touch });
  page.setDefaultTimeout(4000);
  const log = (...args) => console.log(device, ...args);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const cdp = touch && await page.context().newCDPSession(page);
  const room = page.getByTestId("office-room");
  const exact = text => room.getByText(text, { exact: true });
  const fifth = exact("跨组联调").first();
  const roster = room.getByLabel("小林 · 查看分工", { exact: true }).last();
  const detail = page.getByTestId("office-detail");
  const wait = ms => page.waitForTimeout(ms);
  async function shot(stage) {
    const file = path.join(__dirname, "screenshots", "extension-" + device + "-" + stage + ".png");
    await page.screenshot({ path: file });
    log(file);
  }

  async function drag(x, y, dx, dy) {
    if (touch) {
      for (let i = 0; i <= 16; i++) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: i ? "touchMove" : "touchStart",
          touchPoints: [{ x: x - dx * i / 16, y: y - dy * i / 16 }],
        });
        await wait(16);
      }
      await wait(180);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - dx, y - dy, { steps: 16 });
      await page.mouse.up();
    }
    await wait(300);
  }
  async function scroll(x, y, dx, dy = 0) {
    if (touch) return drag(x, y, dx, dy);
    await page.mouse.move(x, y);
    await page.mouse.wheel(dx, dy);
    await wait(300);
  }
  async function click([x, y]) {
    assert(x > 0 && x < width && y > 0 && y < height, "outside viewport " + [x, y]);
    if (touch) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
    await wait(250);
  }
  // Range bounds distinguish actual text from the empty part of a stretched label.
  async function glyph(locator) {
    return locator.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const r = range.getClientRects()[0];
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      if (!hit || !(hit.contains(el) || el.contains(hit))) throw Error("Covered: " + el.textContent);
      return [x, y];
    });
  }
  async function blank() {
    return detail.evaluate(el => {
      const x = innerWidth / 2, y = innerHeight - 35;
      const hit = document.elementFromPoint(x, y);
      if (!el.contains(hit)) throw Error("Blank point outside room");
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode());) {
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const r of range.getClientRects()) {
          if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) throw Error("Hit text");
        }
      }
      return [x, y];
    });
  }
  function near(actual, expected, label) {
    assert(Math.abs(actual - expected) <= 2, label + ": " + actual + " expected " + expected);
  }
  // many has short copy. Reduce height only, so native scrolling is measurable.
  async function checkOverflow(body, tab, shortHeight) {
    await page.setViewportSize({ width, height: shortHeight });
    await wait(350);
    const position = () => body.evaluate(el => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight)
          return p.scrollTop;
      }
      throw Error("No scrollable detail for " + el.textContent);
    });
    const top = await position();
    await scroll(width / 2, shortHeight === 260 ? 130 : 85, 0, shortHeight === 260 ? 80 : 60);
    assert(await detail.isVisible(), tab + " scroll closed");
    const moved = await position() - top;
    log(tab, shortHeight, "scrollTop change", moved);
    if (moved <= 10) errors.push(tab + " did not scroll at " + shortHeight);
    await shot(tab + "-scroll" + (shortHeight === 260 ? "" : "-188"));
    await page.setViewportSize({ width, height });
    await wait(350);
  }
  async function hold(locator, expected, label) {
    const start = await locator.boundingBox();
    await wait(700);
    const end = await locator.boundingBox();
    log(label, start.x, end.x);
    near(start.x, expected, label);
    near(end.x, expected, label + " drift");
  }
  try {
    await page.goto(url + "?scenario=many");
    const chat = await page.getByTestId("office-chat").boundingBox();
    const y = chat.y + chat.height / 2;
    const swipe = dx => scroll(width * 0.85, y, dx);
    await swipe(width / 2);
    await room.getByText(/办公室.*5\s*组/).first().waitFor();
    await hold(room, width / 2, "split");
    await shot("half");
    assert.equal(await room.getByLabel(/查看分工/).count(), 5);
    assert.equal(await room.getByRole("button", { name: /上一层|下一层|楼层/ }).count(), 0);
    await swipe(width / 2);
    await fifth.waitFor();
    const { x: initial, width: labelWidth } = await fifth.boundingBox();
    const center = initial + labelWidth / 2;
    assert(center >= width, "fifth already centered in viewport");
    // Leave space to scroll farther, so a jump to the end cannot pass as restoration.
    const travel = Math.round(center - width * (touch ? 0.61 : 0.84));
    const count = touch ? 4 : 2;
    const step = Math.round(travel / count);
    if (touch) await swipe(step);
    else await drag(width * 0.85, 65, step, 0);
    await hold(fifth, initial - step, "extension");
    await shot("extension");
    for (let i = 2; i <= count; i++) {
      const moved = Math.round(travel * i / count);
      await swipe(moved - Math.round(travel * (i-1) / count));
      near((await fifth.boundingBox()).x, initial - moved, "continued swipe");
    }
    await hold(fifth, initial - travel, "fifth");
    await shot("fifth");
    for (const [tab, entry, content] of [
      ["progress", fifth, "调整朗读节奏"],
      ["people", roster, "对齐口径"],
    ]) {
      for (const target of ["body", "blank"]) {
        const before = await fifth.boundingBox();
        await click(await glyph(entry === roster ? roster.getByText("分工 ›") : entry));
        await detail.waitFor();
        await detail.getByText("跨组联调", { exact: true }).waitFor();
        const body = detail.getByText(content, { exact: true });
        await body.waitFor();
        if (target === "body") {
          const [x, y] = await blank();
          await drag(x, y, 65, 0);
          assert(await detail.isVisible(), tab + " drag closed");
          await shot(tab);
        } else {
          for (const size of [260, 188]) await checkOverflow(body, tab, size);
        }
        const point = await (target === "body" ? glyph(body) : blank());
        await click(point);
        await detail.waitFor({ state: "hidden" });
        await wait(400);
        const after = await fifth.boundingBox();
        near(after.x, before.x, tab + " x");
        near(after.y, before.y, tab + " y");
        log(tab, target, point, "restored", after.x, after.y);
      }
    }
    await shot("restored");
    assert.deepEqual(errors, []);
    log("PASS");
  } catch (error) {
    await shot("failure");
    throw error;
  } finally {
    await page.close();
  }
}

async function main() {
  mkdirSync(path.join(__dirname, "screenshots"), { recursive: true });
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
    browser = await chromium.launch({ channel: "chrome" });
    console.log(url, "Chrome", browser.version());
    const results = await Promise.allSettled([
      verify(browser, url, 1440, 720, false),
      verify(browser, url, 390, 844, true),
    ]);
    for (const result of results) {
      if (result.status === "rejected") {
        console.error(result.reason);
        process.exitCode = 1;
      }
    }
  } finally {
    server.kill();
    await browser?.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
