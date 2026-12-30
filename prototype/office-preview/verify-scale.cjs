const assert = require("node:assert/strict");
const path = require("node:path");

module.exports = async function verifyScale(browser, url, output) {
  const compact = 662 / 390 * 0.75;
  for (const [width, scale, scenario = "four", sidebar = 0] of [
    [390, 1], [662, compact], [849, 1 + (compact - 1) / 188], [850, 1], [1440, 1.125],
    [662, compact, "one"], [662, compact, "two"], [1440, 1.125, "one"],
    [850, 1, "many"], [1440, 1.125, "many"],
    [662, 662 / 390, "four", 300], [1140, 1140 / 960, "four", 300],
  ]) {
    const page = await browser.newPage({
      viewport: { width: width + sidebar, height: width === 390 ? 844 : 960 },
      reducedMotion: "reduce", isMobile: width === 390, hasTouch: width === 390,
    });
    page.setDefaultTimeout(6000);
    await page.goto(url + "?scenario=" + scenario);
    if (sidebar) await page.locator("#root").evaluate((root, px) => root.style.marginLeft = px + "px", sidebar);
    const boardClose = page.getByTestId("office-material-panel").getByLabel("关闭");
    if (await boardClose.isVisible().catch(() => false)) await boardClose.click();
    const leftClose = page.getByTestId("office-left-close");
    if (await leftClose.isVisible().catch(() => false)) await leftClose.click();
    const chatClose = page.getByTestId("office-chat-close");
    if (await chatClose.isVisible().catch(() => false)) await chatClose.click();
    await page.getByTestId("office-room-open").click();
    const room = page.getByTestId("office-room");
    await room.getByLabel(/查看进度/).first().waitFor();
    await page.waitForFunction(x =>
      Math.abs(document.querySelector('[data-testid="office-room"]').getBoundingClientRect().x - x) < 0.01, sidebar);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(Array.from(document.images, i => i.decode()));
    });
    const actor = await room.getByTestId(/^office-actor-/).first().boundingBox();
    assert(Math.abs(actor.width - 80 * scale) < 0.1, "leader size at " + width);
    const font = text => room.getByText(text, { exact: true }).first().evaluate(node => parseFloat(getComputedStyle(node).fontSize));
    const title = await font("办公室实时讲解");
    const body = await font("调整朗读节奏");
    assert(title >= 14 && body >= 12);
    if (scenario === "one" || scenario === "two") {
      assert.equal((await room.boundingBox()).width, width);
      const cat = await room.getByTestId("office-cat").boundingBox();
      assert(Math.abs(cat.x + cat.width / 2 - width / 2) < 1);
      assert(cat.y > 46 && cat.y + cat.height <= 960);
    }
    if (!sidebar && width > 480) {
      const panels = await room.getByTestId("office-room-panel").evaluateAll(nodes =>
        nodes.map(node => node.getBoundingClientRect().toJSON()));
      let edge = 0;
      for (const panel of panels) {
        assert(Math.abs(panel.left - edge) < 0.1, "gap between backdrops");
        assert(panel.top <= 46 && panel.bottom >= 960);
        edge = panel.right;
      }
      assert(Math.abs(edge - (await room.boundingBox()).width) < 0.1, "unpainted right margin");
    }
    const name = (sidebar ? "sidebar" : scenario) + "-" + width;
    console.log(name, { leader: actor.width, title, body });
    await page.screenshot({ path: path.join(output, name + ".png") });
    await page.close();
  }
};
