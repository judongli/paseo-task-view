// Run with node verify-continuous.cjs. Build the real screen on a private loopback port.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

async function verify(browser, width, height, mobile, url) {
  const page = await browser.newPage({
    viewport: { width, height }, isMobile: mobile, hasTouch: mobile, reducedMotion: "no-preference",
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const log = (...args) => console.log(width, ...args);
  const id = name => page.getByTestId("office-" + name);
  const room = id("room");
  const chat = id("chat");
  const input = id("composer-input");
  const output = name => path.join(__dirname, "screenshots", "continuous-" + width + "-" + name + ".png");
  const shot = async name => {
    const file = output(name);
    await page.screenshot({ path: file });
    log(file);
  };
  const session = mobile && await page.context().newCDPSession(page);
  async function scroll(x, y, dx, dy = 0) {
    if (!mobile) {
      await page.mouse.move(x, y);
      await page.mouse.wheel(dx, dy);
      return;
    }
    for (let i = 0; i <= 16; i++) {
      await session.send("Input.dispatchTouchEvent", {
        type: i ? "touchMove" : "touchStart",
        touchPoints: [{ x: x - dx * i / 16, y: y - dy * i / 16 }],
      });
      await page.waitForTimeout(16);
    }
    // Lift a stationary finger so inertia does not obscure the release position.
    await page.waitForTimeout(180);
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }

  // Measure the rendered seam, including any browser scroll caused by focusing the textarea.
  const offset = async () => width - (await room.boundingBox()).x;
  async function hold(fraction, label) {
    await page.waitForTimeout(500);
    const start = await offset();
    await page.waitForTimeout(650);
    const end = await offset();
    log(label, start, end);
    assert(Math.abs(end - width * fraction) <= 2, label + " wrong position: " + end);
    assert(Math.abs(start - end) <= 1, label + " drift");
    assert.deepEqual(errors, []);
  }

  await page.goto(url);
  await input.waitFor();
  await hold(0, "start");
  const feed = await chat.boundingBox();
  const y = feed.y + feed.height / 2;
  await scroll(width * 0.8, y, width / 4);
  await hold(0.25, "quarter");
  await shot("quarter");
  await scroll(width * 0.6, y, width / 4);
  await hold(0.5, "half");
  await room.getByText("同步团队进度", { exact: true }).first().waitFor();
  await shot("half");

  // Sample a fixed, visible actor mask. A static sprite, unrelated caret or moving
  // viewport must not count as animation.
  const mask = room.getByTestId(/^office-actor-\d+$/).nth(1);
  const actor = mask.locator('div[style*="translateX"]').first();
  await actor.waitFor({ state: "attached" });
  const box = await mask.boundingBox();
  const clip = {
    x: Math.ceil(box.x), y: Math.ceil(box.y),
    width: Math.floor(Math.min(width, box.x + box.width) - Math.ceil(box.x)),
    height: Math.floor(box.height),
  };
  assert(clip.x >= width / 2 - 2 && clip.width > 12 && clip.y >= 0 && clip.y + clip.height <= height);
  const frames = new Set();
  const positions = [];
  for (let i = 0; i < 12; i++) {
    positions.push(await actor.evaluate(el => new DOMMatrix(getComputedStyle(el).transform).m41));
    frames.add((await page.screenshot({ clip })).toString("base64"));
    await page.waitForTimeout(90);
  }
  assert.deepEqual(await mask.boundingBox(), box);
  const motion = Math.max(...positions) - Math.min(...positions);
  log("actor displacement", motion, "distinct crops", frames.size);
  assert(motion > 0.5 && frames.size > 1, "no visible actor motion");

  for (const [i, png] of [...frames].slice(0, 2).entries()) {
    const file = output("motion-" + (i + 1));
    writeFileSync(file, png, "base64");
    log(file);
  }

  const startSample = () => room.evaluate(el => {
    const samples = [];
    let frame;
    const read = () => {
      samples.push(innerWidth - el.getBoundingClientRect().x);
      frame = requestAnimationFrame(read);
    };
    read();
    window.stopOfficeSample = () => {
      cancelAnimationFrame(frame);
      return samples;
    };
  });
  const stopSample = () => page.evaluate(() => window.stopOfficeSample());
  await startSample();
  const rect = await input.boundingBox();
  const point = [(Math.max(0, rect.x) + Math.min(width, rect.x + rect.width)) / 2, rect.y + rect.height / 2];
  if (mobile) await page.touchscreen.tap(...point);
  else await page.mouse.click(...point);
  assert(await input.evaluate(el => el === document.activeElement), "input focus");
  // A short draft starts beyond the left edge. Make the tail visible in the split.
  const prefix = "保留当前位置，继续核对办公室里的任务进展。";
  const draft = prefix + "半屏输入 123";
  await page.keyboard.insertText(prefix);
  await page.keyboard.type("半屏输入 123", { delay: 75 });
  await hold(0.5, "typing");
  const samples = await stopSample();
  log("input frames", samples.length, Math.min(...samples), Math.max(...samples));
  assert(samples.length > 5 && samples.every(x => Math.abs(x - width / 2) <= 2), "input jumped");
  assert.equal(await input.inputValue(), draft);
  await shot("input");

  const top = () => chat.evaluate(el => el.scrollTop);
  const before = await top();
  await scroll(width / 5, y, 0, -140);
  await hold(0.5, "chat vertical");
  log("chat scrollTop", before, await top());
  assert(before - await top() > 20, "chat did not scroll");
  await shot("chat-scroll");
  await scroll(width * 0.85, y, width * 0.5);
  await hold(1, "room");
  await shot("room");
  if (mobile) await page.setViewportSize({ width, height: 460 });
  const last = page.getByLabel("辰辰 · 查看分工");
  const oldY = (await last.boundingBox()).y;
  await scroll(width * 0.35, mobile ? 350 : height * 0.65, 0, 160);
  await hold(1, "room vertical");
  const change = oldY - (await last.boundingBox()).y;
  log("room vertical displacement", change);
  assert(change > 20, "room did not scroll");
  await shot("room-scroll");
  if (mobile) await page.setViewportSize({ width, height });
  for (const fraction of [0.5, 0]) {
    await scroll(width * 0.12, y, -width / 2);
    await hold(fraction, "reverse " + fraction);
  }
  // Close open panels so wooden door office-room-open is directly clickable
  const boardClose = id("material-panel").getByLabel("关闭");
  if (await boardClose.isVisible().catch(() => false)) await boardClose.click();
  if (await id("chat-close").isVisible().catch(() => false)) await id("chat-close").click();
  for (const [button, target] of [["room-open", 1], ["room-back", 0]]) {
    await startSample();
    await id(button).click();
    await hold(target, button);
    const travel = await stopSample();
    const intermediate = new Set(travel.filter(x => x > 1 && x < width - 1));
    log(button, "intermediate positions", intermediate.size);
    assert(intermediate.size >= 3, button + " jumped");
  }
  await id("stage-secretary").click();
  assert.equal(await input.inputValue(), draft);
  await shot("return");
  await page.close();
  log("PASS");
}

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, "preview.cjs")], {
    env: { ...process.env, PORT: "0" }, stdio: ["ignore", "pipe", "inherit"],
  });
  let browser;
  try {
    const url = await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.once("exit", code => reject(new Error("Preview exited before listening: " + code)));
      server.stdout.once("data", line => resolve(line.toString().trim()));
    });
    console.log(url);
    browser = await chromium.launch({ channel: "chrome" });
    console.log("Chrome", browser.version());
    // Both scenes overflow vertically at these viewport heights.
    const results = await Promise.allSettled([
      verify(browser, 390, 844, true, url),
      verify(browser, 1440, 720, false, url),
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
