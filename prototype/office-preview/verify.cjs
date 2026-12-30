const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");

module.exports = async function verify(url, output) {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  try {
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: true });
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      page.setDefaultTimeout(5000);
      const id = name => page.getByTestId("office-" + name);
      const chat = id("chat");
      const input = id("composer-input");
      let draft = "这段先保留，稍后继续。";
      const shot = async name => {
        const file = path.join(output, name + "-" + width + ".png");
        await page.screenshot({ path: file });
        console.log(file);
      };
      const settled = async name => {
        await page.waitForFunction(name => {
          const node = document.querySelector('[data-testid="office-' + name + '"]');
          if (!node || node.closest("[inert]")) return false;
          const rect = node.getBoundingClientRect();
          return rect.width > 0 && rect.x >= 0 && rect.right <= innerWidth + 1;
        }, name);
        await page.waitForTimeout(350);
        assert.deepEqual(errors, []);
      };
      const checkOffset = async offset => {
        await page.waitForTimeout(400);
        const { x } = await id("room").boundingBox();
        assert(Math.abs(width - x - offset) <= 2, `expected offset ${offset}, got ${width - x}`);
      };
      const editHalfway = async () => {
        await checkOffset(width / 2);
        const box = await input.boundingBox();
        await page.mouse.click(box.x + box.width - 24, box.y + box.height / 2);
        assert(await input.evaluate(el => document.activeElement === el));
        await input.evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
        await page.keyboard.insertText("继续");
        draft += "继续";
        assert.equal(await input.inputValue(), draft);
        await checkOffset(width / 2);
      };
      const openRoomViaDoor = async () => {
        const boardClose = id("material-panel").getByLabel("关闭");
        if (await boardClose.isVisible().catch(() => false)) await boardClose.click();
        if (await id("left-close").isVisible().catch(() => false)) await id("left-close").click();
        if (await id("chat-close").isVisible().catch(() => false)) await id("chat-close").click();
        await settled("room-open");
        await id("room-open").click();
      };
      await page.goto(url);
      await settled("chat");
      await checkOffset(0);
      await id("player-next").click();
      await id("player-speed").click();
      const speed = await id("player-speed").innerText();
      assert.notEqual(speed, "1×");
      await input.fill(draft);
      await shot("meeting");
      const feed = await chat.boundingBox();
      const x = feed.x + feed.width * 0.8;
      const y = feed.y + feed.height * 0.5;
      const before = await chat.evaluate(node => node.scrollTop);
      await page.mouse.move(x, y);
      await page.mouse.wheel(3, -160);
      await page.waitForTimeout(350);
      assert(await chat.evaluate(node => node.scrollTop) < before, "chat must scroll vertically");
      await settled("chat");
      // Horizontal slide into Team Panorama preserves open panels & lecture step
      await page.mouse.move(x, y);
      await page.mouse.wheel(width, 0);
      await settled("room-back");
      await id("room").getByText("同步团队进度", { exact: true }).first().waitFor();
      await shot("room");
      await page.getByLabel("小林 · 查看分工").click();
      await id("detail").getByText("协作 · 开发 · 工作中").waitFor();
      await id("detail").getByText("协作 · 测试 · 空闲").waitFor();
      await id("detail").getByText("返回全景").click();
      await id("room-back").click();
      await settled("chat");
      const checkMeeting = async () => {
        assert.equal(await input.inputValue(), draft);
        assert.equal(await id("player-index").innerText(), "2/3");
        assert.equal(await id("player-speed").innerText(), speed);
      };
      await checkMeeting();
      if (width > 900) {
        await page.mouse.move(x, y);
        await page.mouse.wheel(160, 2);
        await checkOffset(160);
        await page.mouse.wheel(width / 2 - 160, 2);
        await editHalfway();
        await page.setViewportSize({ width: 1100, height });
        await page.waitForFunction(() => Math.abs(document.querySelector('[data-testid="office-room"]').getBoundingClientRect().x - innerWidth/2) < 1);
        await page.setViewportSize({ width, height });
        await checkOffset(width / 2);
        await page.mouse.move(x, y);
        await page.mouse.wheel(-width / 2, 2);
      } else {
        const session = await page.context().newCDPSession(page);
        const swipe = async (startX, startY, dx, dy) => {
          for (let i = 0; i <= 12; i++) {
            await session.send("Input.dispatchTouchEvent", {
              type: i ? "touchMove" : "touchStart",
              touchPoints: [{ x: startX + i * dx / 12, y: startY + i * dy / 12 }],
            });
            await page.waitForTimeout(16);
          }
          await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        };
        await swipe(x, y, -width / 2, 8);
        await editHalfway();
        await swipe(x, y, -width / 2, 8);
        await checkOffset(width);
        await settled("room-back");
        await swipe(x, y, -width / 2, 4);
        await checkOffset(width * 1.5);
        await swipe(60, y, width / 2, 4);
        await page.setViewportSize({ width, height: 460 });
        const last = page.getByLabel("辰辰 · 查看分工");
        const pos = await last.boundingBox();
        await swipe(140, 345, 5, -200);
        await page.waitForTimeout(500);
        assert((await last.boundingBox()).y < pos.y, "vertical swipe should scroll the room");
        const second = page.getByLabel("阿遥 · 查看分工");
        const scrolled = await second.boundingBox();
        await second.tap();
        await id("detail").getByText("同步团队进度", { exact: true }).tap();
        await id("detail").waitFor({ state: "detached" });
        assert.deepEqual(await second.boundingBox(), scrolled, "detail must preserve both axes");
        await page.setViewportSize({ width, height });
        await settled("room-back");
        await swipe(60, y, width / 2, 4);
        await checkOffset(width / 2);
        await swipe(60, y, width / 2, 4);
      }
      await settled("chat");
      await checkOffset(0);
      await checkMeeting();
      if (width === 390) {
        await page.goto(url + "?scenario=edge");
        await openRoomViaDoor();
        await settled("room-back");
        await shot("edge");
        await id("room").getByText("待明确").first().waitFor();
        await id("room").getByText(/long-word/).click();
        await id("detail").getByText("返回全景").waitFor();
        assert.equal(await id("detail").getByText(/long-word/).innerText(), "long-word".repeat(40));
        await page.mouse.move(180, 300);
        await page.mouse.wheel(0, 170);
        await page.waitForTimeout(250);
        assert(await id("detail").evaluate(el => el.scrollTop > 0));
        await page.keyboard.press("Escape");
        await id("detail").waitFor({ state: "detached" });
        await page.goto(url + "?scenario=many");
        await openRoomViaDoor();
        await settled("room-back");
        await page.mouse.move(180, 300);
        await page.mouse.wheel(width * 3, 0);
        await checkOffset(width * 3);
        await id("room").getByText("跨组联调").waitFor();
        await page.getByLabel("小林 · 查看分工").last().click();
        await id("detail").getByText("协作 · 待分配", { exact: true }).waitFor();
        await id("detail").getByText("协作 · Worker · 目录中未找到").waitFor();
        await id("detail").getByText("检查日志").tap();
        await checkOffset(width * 3);
        assert.equal(await id("detail").count(), 0);
        await id("room-back").click();
        await checkOffset(0);
        await id("room").getByText("同步团队进度").first().waitFor();
        await page.goto(url + "?scenario=empty");
        await openRoomViaDoor();
        await settled("room-back");
        await id("room").getByText("暂无负责人").waitFor();
      }
      assert.deepEqual(errors, []);
      await page.close();
      console.log(width + "px OK");
    }
    await require("./verify-scale.cjs")(browser, url, output);
  } finally {
    await browser.close();
  }
};
