const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function verify(url) {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  try {
    for (const width of [320, 390, 960, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: 820 } });
      page.setDefaultTimeout(4000);
      await page.goto(url + "?scenario=edge");
      const boardClose = page.getByTestId("office-material-panel").getByLabel("关闭");
      if (await boardClose.isVisible().catch(() => false)) await boardClose.click();
      const chatClose = page.getByTestId("office-chat-close");
      if (await chatClose.isVisible().catch(() => false)) await chatClose.click();
      await page.getByTestId("office-room-open").click();
      const room = page.getByTestId("office-room");
      const name = room.getByText(/^长任务/);
      const title = room.getByText(/^办公室跨端/);
      const people = room.getByText("分工 ›", { exact: true }).first();
      const next = room.getByText(width >= 850 ? "工作台改版" : "多人任务协作", { exact: true });
      await name.waitFor();
      await page.waitForTimeout(450);
      for (const label of [title, name, people]) {
        const { lines, fits } = await label.evaluate(el => ({
          lines: Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)),
          fits: el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
        }));
        assert(fits && (label === people ? lines === 1 : lines > 1), JSON.stringify({width, lines, fits}));
      }
      const a = await name.boundingBox(), b = await people.boundingBox(), c = await next.boundingBox();
      assert(a.x + a.width <= b.x && a.y + a.height < c.y);
      for (const link of [title, name]) {
        await page.evaluate(() => delete document.body.dataset.workspace);
        await link.click();
        assert.equal(await page.locator("body").getAttribute("data-workspace"), "ws-0");
        assert.equal(await page.getByTestId("office-detail").count(), 0);
      }
      await people.click();
      const detail = page.getByTestId("office-detail");
      await detail.getByText(/负责人 · 长任务/).waitFor();
      await page.keyboard.press("Escape");
      await room.getByText(/long-word/).click();
      await detail.getByText(/long-word/).waitFor();
      await page.close();
      console.log("labels OK", width);
    }
  } finally { await browser.close(); }
}
verify(process.argv[2] || "http://127.0.0.1:4178").catch(error => { console.error(error); process.exitCode = 1; });
