// node prototype/office-preview/verify-stage.cjs
// Launches the real OfficeScreen via office-preview's esbuild bundle and verifies
// the dynamic office stage in real Chrome across desktop (1440x900) and phone (390x844).
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { mkdirSync } = require("node:fs");
const path = require("node:path");
const { build } = require("esbuild");
const { chromium } = require("playwright");

async function startServer() {
  const bundle = await build({
    entryPoints: [path.join(__dirname, "index.jsx")],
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
        name: "preview-host",
        setup(b) {
          b.onResolve({ filter: /^@getpaseo\/plugin(\/|$)/ }, () => ({
            path: path.join(__dirname, "host.jsx"),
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
        <title>OfficeScreen · 动态办公室验证</title><style>body{margin:0}#root{display:flex;height:100dvh}</style>
        <div id="root"></div><script src="/app.js"></script></html>`);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: "http://127.0.0.1:" + server.address().port };
}

async function main() {
  const output = path.join(__dirname, "screenshots");
  mkdirSync(output, { recursive: true });
  const { server, url } = await startServer();
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });
  try {
    // 1. Desktop (1440x900) full dynamic stage flow
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.setDefaultTimeout(6000);
    const id = (name) => page.getByTestId("office-" + name);
    const shot = async (name) => {
      const file = path.join(output, "stage-" + name + ".png");
      await page.screenshot({ path: file });
      console.log(file);
    };

    // Initial pure office stage (boss desk left, folder, secretary, lounge, cat, gate)
    await page.goto(url + "?scenario=stage");
    await id("stage-folder").waitFor();
    await id("stage-secretary").waitFor();
    await id("room-open").waitFor();
    assert.equal(await id("stage-board").isVisible(), false, "board starts hidden on idle stage");
    assert.equal(await id("stage-chat").isVisible(), false, "chat starts hidden on idle stage");
    assert.equal(await id("stage-guest").count(), 0, "no guest before invite");
    await page.waitForTimeout(300);
    await shot("home-1440");

    const assertSameXWidth = (actual, expected, label) => {
      assert(
        Math.abs(actual.x - expected.x) <= 1,
        `${label} x changed: expected ${expected.x}, got ${actual.x}`,
      );
      assert(
        Math.abs(actual.width - expected.width) <= 1,
        `${label} width changed: expected ${expected.width}, got ${actual.width}`,
      );
    };
    const measureChatAndInput = async (stageName) => {
      const chatBox = await id("stage-chat").boundingBox();
      const inputBox = await id("composer-input").boundingBox();
      assert(chatBox && chatBox.width > 0 && chatBox.height > 0, `${stageName}: stage-chat must be visible`);
      assert(inputBox && inputBox.width > 0 && inputBox.height > 0, `${stageName}: composer-input must be visible`);
      console.log(
        `[chat-geom] ${stageName}: chat=(x:${chatBox.x.toFixed(1)}, w:${chatBox.width.toFixed(1)}, h:${chatBox.height.toFixed(1)}) input=(x:${inputBox.x.toFixed(1)}, w:${inputBox.width.toFixed(1)})`,
      );
      return { chatBox, inputBox };
    };
    const assertLeftSceneClickable = async (stageName, chatLeftX) => {
      const folderBox = await id("stage-folder").boundingBox();
      assert(folderBox && folderBox.width > 0 && folderBox.height > 0, `${stageName}: stage-folder must be visible`);
      assert(
        folderBox.x + folderBox.width <= chatLeftX + 1,
        `${stageName}: stage-folder right (${folderBox.x + folderBox.width}) must stay in exposed left half (< ${chatLeftX})`,
      );
      const cx = folderBox.x + folderBox.width / 2;
      const cy = folderBox.y + folderBox.height / 2;
      const hit = await page.evaluate(
        ({ x, y }) => {
          const el = document.elementFromPoint(x, y);
          if (!el) return { ok: false, hit: null };
          const folder = el.closest('[data-testid="office-stage-folder"]');
          return { ok: !!folder, hit: el.getAttribute("data-testid") || el.tagName };
        },
        { x: cx, y: cy },
      );
      assert(hit.ok, `${stageName}: left scene folder center (${cx.toFixed(1)}, ${cy.toFixed(1)}) must be clickable, hit=${hit.hit}`);
    };

    // Click secretary -> right chat opens fixed on right half (>=760), exposing interactive office on left
    await id("stage-secretary").click();
    await id("stage-chat").waitFor({ state: "visible" });
    await id("composer-input").waitFor({ state: "visible" });
    assert.equal(await id("stage-board").isVisible(), false, "board stays hidden when only chat opens");
    const { chatBox: singleChat1440, inputBox: singleInput1440 } = await measureChatAndInput("1440-chat-only");
    assert(
      singleChat1440.x >= 1440 / 2 - 8,
      `1440px single-open chat must stay fixed on right half (x>=712), got x=${singleChat1440.x}`,
    );
    assert(
      singleChat1440.width >= 1440 / 2 - 20 && singleChat1440.width <= 1440 / 2 + 8,
      `1440px single-open chat must occupy right half width (~714), got ${singleChat1440.width}`,
    );
    assert(
      singleChat1440.x + singleChat1440.width >= 1440 - 16,
      `1440px single-open chat must align with right edge, got right=${singleChat1440.x + singleChat1440.width}`,
    );
    assert(singleChat1440.height >= 900 - 60, `1440px single-open chat must fill height, got ${singleChat1440.height}`);
    await assertLeftSceneClickable("1440-chat-only", singleChat1440.x);

    // Keep draft across single-open chat -> click exposed left folder (work panel dual-open) -> close work panel
    const fixedHalfDraft = "右半屏固定草稿验证";
    await id("composer-input").fill(fixedHalfDraft);
    await page.waitForTimeout(150);
    await shot("chat-only-1440");

    // Click exposed left scene folder directly while chat is single-open -> work panel opens on left half (dual-open)
    await id("stage-folder").click();
    await id("stage-board").waitFor({ state: "visible" });
    await id("work-panel").waitFor({ state: "visible" });
    const workDualBoard1440 = await id("stage-board").boundingBox();
    const { chatBox: workDualChat1440, inputBox: workDualInput1440 } = await measureChatAndInput("1440-work-dual");
    assertSameXWidth(workDualChat1440, singleChat1440, "1440 work-dual chat");
    assertSameXWidth(workDualInput1440, singleInput1440, "1440 work-dual input");
    assert(workDualBoard1440.x + workDualBoard1440.width <= workDualChat1440.x + 1, "1440px work-dual panels must sit side-by-side");
    assert(workDualBoard1440.width + workDualChat1440.width >= 1440 - 20, "1440px work-dual panels must fill full width");
    assert(workDualBoard1440.height >= 900 - 60, `1440px work-dual board must fill height, got ${workDualBoard1440.height}`);
    assert.equal(await id("composer-input").inputValue(), fixedHalfDraft, "draft preserved when opening work panel from left scene");
    await page.waitForTimeout(150);
    await shot("work-dual-1440");

    // Close work panel -> chat & input x/width stay unchanged, draft preserved, left scene clickable again
    await id("left-close").click();
    assert.equal(await id("stage-board").isVisible(), false, "work panel closes cleanly");
    assert.equal(await id("stage-chat").isVisible(), true, "chat stays open after closing work panel");
    const { chatBox: afterWorkCloseChat, inputBox: afterWorkCloseInput } = await measureChatAndInput("1440-after-work-close");
    assertSameXWidth(afterWorkCloseChat, singleChat1440, "1440 after-work-close chat");
    assertSameXWidth(afterWorkCloseInput, singleInput1440, "1440 after-work-close input");
    assert.equal(await id("composer-input").inputValue(), fixedHalfDraft, "draft preserved after closing work panel");
    await assertLeftSceneClickable("1440-after-work-close", afterWorkCloseChat.x);
    await page.waitForTimeout(150);
    await shot("after-work-close-1440");

    // Invite leader 阿遥 via real office.send -> leader walks in UNOBSTRUCTED above chat without losing focus!
    await id("composer-input").fill("请阿遥过来汇报");
    await id("send").click();
    await id("stage-guest").waitFor({ state: "visible" });
    await id("stage-notice").waitFor({ state: "visible" });
    // Verify input keeps focus and accepts typing WHILE leader is walking in!
    await id("composer-input").click();
    await id("composer-input").fill("边走边记的草稿");
    assert.equal(await id("composer-input").evaluate((el) => document.activeElement === el), true, "input must keep focus during walk");
    await page.waitForTimeout(700);
    // Verify walking guest is visibly above the chat panel (unobstructed!)
    const guestZ = await id("stage-guest").evaluate((el) => Number(getComputedStyle(el).zIndex || 0));
    const chatZ = await id("stage-chat").evaluate((el) => Number(getComputedStyle(el).zIndex || 0));
    assert(guestZ > chatZ, `walking guest zIndex (${guestZ}) must be above chat zIndex (${chatZ})`);
    assert.equal(await id("composer-input").evaluate((el) => document.activeElement === el), true, "input focus preserved mid-walk");
    await shot("walking-1440");

    // Wait for walk-in to complete -> leader stands beside secretary, draft & focus & right-half geometry preserved
    await id("stage-notice").waitFor({ state: "detached" });
    assert.equal(await id("composer-input").inputValue(), "边走边记的草稿");
    await id("secretary").waitFor({ state: "visible" }); // @秘书 button available when leader is present
    const { chatBox: arrivedChat1440, inputBox: arrivedInput1440 } = await measureChatAndInput("1440-leader-arrived");
    assertSameXWidth(arrivedChat1440, singleChat1440, "1440 leader-arrived chat");
    assertSameXWidth(arrivedInput1440, singleInput1440, "1440 leader-arrived input");
    await shot("arrived-1440");

    // Trigger real event-driven show material (小林 + show action) -> left workbench auto-opens (dual open!)
    await id("composer-input").fill("请小林来展示方案");
    await id("send").click();
    await id("stage-board").waitFor({ state: "visible" });
    await id("player-next").waitFor({ state: "visible" });
    await id("player-next").click();
    assert.equal(await id("player-index").innerText(), "2/3");
    await id("stage-notice").waitFor({ state: "detached" });
    await page.waitForTimeout(300);
    // Verify desktop dual-open fills viewport side-by-side & chat/input x, width unchanged
    const dualBoard1440 = await id("stage-board").boundingBox();
    const { chatBox: dualChat1440, inputBox: dualInput1440 } = await measureChatAndInput("1440-material-dual");
    assertSameXWidth(dualChat1440, singleChat1440, "1440 material-dual chat");
    assertSameXWidth(dualInput1440, singleInput1440, "1440 material-dual input");
    assert(dualBoard1440.x + dualBoard1440.width <= dualChat1440.x + 1, "1440px dual panels must sit side-by-side");
    assert(Math.abs(dualBoard1440.y - dualChat1440.y) <= 1, "1440px dual panels must align at top");
    assert(dualBoard1440.width + dualChat1440.width >= 1440 - 20, "1440px dual panels must fill full width");
    assert(dualBoard1440.height >= 900 - 60 && dualChat1440.height >= 900 - 60, "1440px dual panels must fill full height");
    await shot("both-1440");

    // Verify folding & reopening both workbench and chat preserves scroll offset, player step/speed, and draft!
    await id("player-speed").click();
    const speedBeforeFold = await id("player-speed").innerText();
    await id("composer-input").fill("保留这段草稿");
    await id("secretary").click();
    assert.equal(await id("composer-input").inputValue(), "@秘书 保留这段草稿");
    // Close Board via its 关闭 button -> chat stays fixed on right half, draft preserved, left scene clickable again
    await id("material-panel").getByLabel("关闭").click();
    assert.equal(await id("stage-board").isVisible(), false, "material board closes cleanly");
    assert.equal(await id("stage-chat").isVisible(), true, "chat stays open on right half after closing material");
    const { chatBox: afterMaterialCloseChat, inputBox: afterMaterialCloseInput } = await measureChatAndInput("1440-after-material-close");
    assertSameXWidth(afterMaterialCloseChat, singleChat1440, "1440 after-material-close chat");
    assertSameXWidth(afterMaterialCloseInput, singleInput1440, "1440 after-material-close input");
    assert.equal(await id("composer-input").inputValue(), "@秘书 保留这段草稿", "draft preserved after closing material");
    await assertLeftSceneClickable("1440-after-material-close", afterMaterialCloseChat.x);
    await page.waitForTimeout(150);
    await shot("after-close-1440");

    // Close chat via office-chat-close -> pure stage restored (door, folder, secretary all visible & clickable)
    await id("chat-close").click();
    assert.equal(await id("stage-board").isVisible(), false);
    assert.equal(await id("stage-chat").isVisible(), false);
    await id("room-open").waitFor({ state: "visible" });
    await id("stage-folder").waitFor({ state: "visible" });
    await id("stage-secretary").waitFor({ state: "visible" });
    await page.waitForTimeout(150);
    await shot("restored-1440");

    // Independently verify clicking stage-folder from fully collapsed state opens work panel full-coverage
    await id("stage-folder").click();
    await id("stage-board").waitFor({ state: "visible" });
    await id("work-panel").waitFor({ state: "visible" });
    const singleBoard1440 = await id("stage-board").boundingBox();
    assert(singleBoard1440.width >= 1440 - 16, `1440px single-open board must fill width, got ${singleBoard1440.width}`);
    assert(singleBoard1440.height >= 900 - 20, `1440px single-open board must fill height, got ${singleBoard1440.height}`);
    // Open chat from work panel via office-panel-chat -> dual-open; reopen material via office-open-material
    await id("panel-chat").click();
    await id("stage-chat").waitFor({ state: "visible" });
    const { chatBox: reopenedDualChat, inputBox: reopenedDualInput } = await measureChatAndInput("1440-reopened-dual");
    assertSameXWidth(reopenedDualChat, singleChat1440, "1440 reopened-dual chat");
    assertSameXWidth(reopenedDualInput, singleInput1440, "1440 reopened-dual input");
    assert.equal(await id("composer-input").inputValue(), "@秘书 保留这段草稿", "chat draft preserved across fold/reopen");
    await id("open-material").click();
    await id("material-panel").waitFor({ state: "visible" });
    assert.equal(await id("player-speed").innerText(), speedBeforeFold, "workbench speed preserved across close/reopen");
    await id("player-next").click();
    assert.equal(await id("player-index").innerText(), "2/3");

    // Horizontal slide to Team Panorama -> verify white top header is removed & open panel state preserved
    const chatBoxForSlide = await id("chat").boundingBox();
    await page.mouse.move(chatBoxForSlide.x + chatBoxForSlide.width * 0.5, chatBoxForSlide.y + chatBoxForSlide.height * 0.5);
    await page.mouse.wheel(1440, 0);
    await id("room-back").waitFor({ state: "visible" });
    await id("room-hud").waitFor({ state: "visible" });
    await page.waitForTimeout(400);
    const roomPanelBox = await id("room-panel").first().boundingBox();
    assert(roomPanelBox.y <= 1, `team room must start at top edge without white header, got y=${roomPanelBox.y}`);
    assert(roomPanelBox.height >= 900 - 1, `team room must fill full viewport height, got ${roomPanelBox.height}`);
    await shot("team-1440");
    await id("room-back").click();
    await id("stage-chat").waitFor({ state: "visible" });
    await page.waitForTimeout(400);
    assert.equal(await id("composer-input").inputValue(), "@秘书 保留这段草稿");
    assert.equal(await id("player-index").innerText(), "2/3");

    // Close both panels -> wooden door office-room-open is clickable when no panel is open, then capture horizontal seam
    await id("material-panel").getByLabel("关闭").click();
    if (await id("left-close").isVisible().catch(() => false)) await id("left-close").click();
    await id("chat-close").click();
    assert.equal(await id("stage-board").isVisible(), false);
    assert.equal(await id("stage-chat").isVisible(), false);
    await id("room-open").click();
    await id("room-back").waitFor({ state: "visible" });
    await page.waitForTimeout(350);
    await id("room-back").click();
    await id("room-open").waitFor({ state: "visible" });
    await page.waitForTimeout(350);
    await page.mouse.move(720, 450);
    await page.mouse.wheel(720, 0);
    await page.waitForTimeout(450);
    const seamRoom = await id("room").boundingBox();
    assert(Math.abs(seamRoom.x - 720) <= 4, `expected horizontal seam at x≈720, got ${seamRoom.x}`);
    await shot("seam-1440");
    await page.mouse.wheel(-720, 0);
    await page.waitForTimeout(450);
    await id("stage-secretary").click();
    await id("stage-chat").waitFor({ state: "visible" });

    // Verify real leader departure -> leader walks back out unobstructed
    await id("composer-input").fill("请小林先回去吧");
    await id("send").click();
    await id("stage-notice").waitFor({ state: "visible" });
    await id("stage-guest").waitFor({ state: "detached" });

    // Verify closing and reopening chat preserves chat scrollTop on a long transcript
    await page.goto(url);
    await id("chat").waitFor({ state: "visible" });
    await id("player-next").waitFor({ state: "visible" });
    await page.waitForTimeout(250);
    const feed = await id("chat").boundingBox();
    await page.mouse.move(feed.x + feed.width * 0.5, feed.y + feed.height * 0.5);
    await page.mouse.wheel(0, -240);
    await page.waitForTimeout(250);
    const scrolledTop = await id("chat").evaluate((el) => el.scrollTop);
    await id("chat-close").click();
    assert.equal(await id("stage-chat").isVisible(), false);
    await id("material-panel").getByLabel("关闭").click();
    await id("stage-secretary").click();
    assert.equal(await id("stage-chat").isVisible(), true);
    await page.waitForTimeout(200);
    assert.equal(await id("chat").evaluate((el) => el.scrollTop), scrolledTop, "chat scrollTop must survive close/reopen");

    assert.deepEqual(errors, []);
    await page.close();
    console.log("1440px stage OK");

    // 2. Narrow phone (390x844) verification
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const phoneErrors = [];
    phone.on("pageerror", (err) => phoneErrors.push(err.message));
    phone.setDefaultTimeout(6000);
    const pid = (name) => phone.getByTestId("office-" + name);

    await phone.goto(url + "?scenario=stage");
    await pid("stage-folder").waitFor();
    await pid("stage-secretary").waitFor();
    await phone.waitForTimeout(300);
    const home390 = path.join(output, "stage-home-390.png");
    await phone.screenshot({ path: home390 });
    console.log(home390);

    // Open chat on narrow phone -> single-open fills viewport below toolbar
    await pid("stage-secretary").click();
    await pid("stage-chat").waitFor({ state: "visible" });
    const singleChat390 = await pid("stage-chat").boundingBox();
    assert(singleChat390.width >= 390 - 12, `390px single-open chat must fill width, got ${singleChat390.width}`);
    assert(singleChat390.height >= 844 - 56, `390px single-open chat must fill height, got ${singleChat390.height}`);

    await pid("composer-input").fill("请小林来展示方案");
    await pid("send").click();
    await pid("stage-board").waitFor({ state: "visible" });
    await pid("player-index").waitFor({ state: "visible" });
    await phone.waitForTimeout(350);
    const both390 = path.join(output, "stage-both-390.png");
    await phone.screenshot({ path: both390 });
    console.log(both390);

    // Verify dual panels stack vertically without overlapping and fill viewport
    const boardBox = await pid("stage-board").boundingBox();
    const chatBox = await pid("stage-chat").boundingBox();
    assert(boardBox.y + boardBox.height <= chatBox.y + 1, "narrow dual panels must stack vertically");
    assert(boardBox.width >= 390 - 12 && chatBox.width >= 390 - 12, "narrow dual panels must fill full width");
    assert(boardBox.height + chatBox.height >= 844 - 64, "narrow dual panels must fill full height");

    assert.deepEqual(phoneErrors, []);
    await phone.close();
    console.log("390px stage OK");
  } finally {
    await browser.close();
    server.close();
  }
}

module.exports = { startServer };

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
