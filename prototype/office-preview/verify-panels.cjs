// node prototype/office-preview/verify-panels.cjs
// Independent regression for OfficeScreen real panels (1440x900 & 390x844):
// - No top-right 3 buttons / no left tabs: uses stage folder, secretary, door (only when no panels open),
//   office-panel-chat, office-chat-folder, office-left-close, office-chat-close, material cards & Board close.
// - office-plan-bubble opening real SecretaryPlansPanel (secretary-plan-timeline)
// - Left work panel (pending / todo / plans) <-> workbench material switching
// - Real browser image paste (1440px), real mobile filechooser (390px), remove, pure-image send, draft, target & history image count
// - Lecture quote reference (选文引用 -> 引用追问 -> send)
// - Mentioning secretary (@秘书) & restoring default target while leader is present
// - Inviting leader from pending acceptance & visitor walk-in / departure (hide returns work panel)
// - Chat toolbar (secretary model config, popover, update, leader model lock)
const assert = require("node:assert/strict");
const { mkdirSync } = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const { startServer } = require("./verify-stage.cjs");

// Valid 1x1 PNG (real PNG magic header & signature, passes officeImageAttachmentSchema)
const SAMPLE_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
const SAMPLE_PNG_BYTES = Array.from(Buffer.from(SAMPLE_PNG_BASE64, "base64"));

async function pastePngIntoFocusedComposer(page, fileName) {
  await page.evaluate(
    ({ bytes, name }) => {
      const dt = new DataTransfer();
      const file = new File([new Uint8Array(bytes)], name, { type: "image/png" });
      dt.items.add(file);
      const ev = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      (document.activeElement || window).dispatchEvent(ev);
    },
    { bytes: SAMPLE_PNG_BYTES, name: fileName },
  );
}

async function main() {
  const output = path.join(__dirname, "screenshots");
  mkdirSync(output, { recursive: true });
  const { server, url } = await startServer();
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" });

  try {
    // ─── 1. Desktop (1440x900) ───────────────────────────────────────────────
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.setDefaultTimeout(7000);
    const id = (name) => page.getByTestId("office-" + name);
    const shot = async (name) => {
      const file = path.join(output, "panels-" + name + ".png");
      await page.screenshot({ path: file });
      console.log(file);
    };

    await page.goto(url + "?scenario=panels");
    await id("plan-bubble").waitFor({ state: "visible" });
    await id("stage-folder").waitFor({ state: "visible" });
    await id("stage-secretary").waitFor({ state: "visible" });
    await id("room-open").waitFor({ state: "visible" });
    assert.equal(await id("stage-board").isVisible(), false, "left panel starts hidden");
    assert.equal(await id("stage-chat").isVisible(), false, "chat starts hidden");
    assert.equal(await id("stage-guest").count(), 0, "no visitor initially");

    const clickFloating = async (locator) => {
      const box = await locator.boundingBox();
      assert(box && box.width > 0 && box.height > 0, "floating element must have positive bounding box");
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    };

    // 1a. office-plan-bubble opens real SecretaryPlansPanel (single-open fills 1440px viewport)
    await clickFloating(id("plan-bubble"));
    await id("stage-board").waitFor({ state: "visible" });
    const singlePlan1440 = await id("stage-board").boundingBox();
    assert(singlePlan1440.width >= 1440 - 16, `1440px single-open work panel must fill width, got ${singlePlan1440.width}`);
    assert(singlePlan1440.height >= 900 - 20, `1440px single-open work panel must fill height, got ${singlePlan1440.height}`);
    await id("work-plans").waitFor({ state: "visible" });
    await page.getByTestId("secretary-plan-timeline").waitFor({ state: "visible" });
    await page.getByTestId("secretary-plan-timeline").getByText("定时跟进").waitFor();
    await page.getByTestId("secretary-plan-timeline").getByText("核对办公室实时讲解的字幕与语音同步节奏").waitFor();
    await page.waitForTimeout(250);
    await shot("plan-1440");

    // 1b. Switch left work panel tabs: plans -> todo -> pending
    await id("work-tab-todo").click();
    await id("work-todo").waitFor({ state: "visible" });
    await id("work-todo").getByText(/验收小林的办公室实时讲解方案/).waitFor();
    await page.waitForTimeout(200);
    await shot("todo-1440");

    await id("work-tab-pending").click();
    await id("work-pending").waitFor({ state: "visible" });
    await id("matter-ws-0:thing-0").waitFor({ state: "visible" });
    await id("matter-ws-1:thing-1").waitFor({ state: "visible" });
    await id("invite-ws-1:thing-1").waitFor({ state: "visible" });
    await page.waitForTimeout(200);
    await shot("pending-1440");

    // 1c. Open chat via office-panel-chat (dual-open side-by-side full-coverage) & test model toolbar
    await id("panel-chat").click();
    await id("stage-chat").waitFor({ state: "visible" });
    const dualBoard1440 = await id("stage-board").boundingBox();
    const dualChat1440 = await id("stage-chat").boundingBox();
    assert(dualBoard1440.x + dualBoard1440.width <= dualChat1440.x + 1, "1440px dual panels must sit side-by-side");
    assert(dualBoard1440.width + dualChat1440.width >= 1440 - 20, "1440px dual panels must fill full width");
    assert(dualBoard1440.height >= 900 - 20 && dualChat1440.height >= 900 - 20, "1440px dual panels must fill full height");
    await id("secretary-model-trigger").waitFor({ state: "visible" });
    await id("secretary-thinking-trigger").waitFor({ state: "visible" });
    await id("secretary-mode-trigger").waitFor({ state: "visible" });
    await id("secretary-model-trigger").click();
    await id("secretary-model-popover").waitFor({ state: "visible" });
    await id("secretary-handoff-btn").waitFor({ state: "visible" });
    await page.waitForTimeout(200);
    await shot("toolbar-1440");
    await id("secretary-model-popover").getByText("快速响应").click();
    await id("secretary-model-popover").waitFor({ state: "detached" });

    // 1d. Real browser image paste (1440px): paste 2 PNGs, remove 1, verify draft across close/reopen, pure-image send
    await id("composer-input").click();
    await id("composer-input").fill("图片草稿待核对");
    await pastePngIntoFocusedComposer(page, "paste-1.png");
    await id("image-preview-list").waitFor({ state: "visible" });
    await id("image-thumb-0").waitFor({ state: "visible" });
    await pastePngIntoFocusedComposer(page, "paste-2.png");
    await id("image-thumb-1").waitFor({ state: "visible" });
    await page.waitForTimeout(150);
    await shot("image-paste-1440");

    // Remove first image -> 1 thumbnail remains; close chat & reopen via office-panel-chat -> draft + image preserved
    await id("image-remove-0").click();
    await id("image-thumb-1").waitFor({ state: "detached" });
    await id("image-thumb-0").waitFor({ state: "visible" });
    await id("chat-close").click();
    assert.equal(await id("stage-chat").isVisible(), false);
    await id("panel-chat").click();
    await id("stage-chat").waitFor({ state: "visible" });
    assert.equal(await id("composer-input").inputValue(), "图片草稿待核对", "text draft preserved with image");
    await id("image-thumb-0").waitFor({ state: "visible" });

    // Pure-image delivery (clear text, send only the attached image to secretary) -> history shows 1 张图片
    await id("composer-input").fill("");
    await id("send").click();
    await id("image-preview-list").waitFor({ state: "detached" });
    await id("chat").getByText(/已收到你发来的 1 张图片/).waitFor();
    const imgBadgesAfterPure = page.locator('[data-testid^="office-entry-images-"]');
    assert.equal(await imgBadgesAfterPure.count(), 1, "pure-image entry must show historical image count badge");
    assert(
      (await imgBadgesAfterPure.first().innerText()).includes("1"),
      "historical image badge must report 1 image",
    );

    // 1d-2. Real office.stream segmented streaming: first chunk appears before last, final reply committed exactly once
    await id("composer-input").fill("请流式汇报今日进展");
    await id("send").click();
    const streamPreview = id("stream-preview");
    await streamPreview.getByText(/第一段流式回复/).waitFor({ state: "visible" });
    const firstChunkAt = Date.now();
    assert.equal(
      await streamPreview.getByText(/最后一段流式回复/).count(),
      0,
      "first streaming chunk must arrive before the final chunk",
    );
    await shot("stream-1440");
    await streamPreview.getByText(/最后一段流式回复/).waitFor({ state: "visible" });
    const lastChunkAt = Date.now();
    assert(firstChunkAt < lastChunkAt, `first chunk (${firstChunkAt}) must arrive strictly before last chunk (${lastChunkAt})`);
    await streamPreview.waitFor({ state: "detached" });
    const fullReplyText = "第一段流式回复：正在整理核心指标，第二段流式回复：已完成逐项核对，最后一段流式回复：全部结论已就绪。";
    await id("chat").getByText(fullReplyText, { exact: true }).waitFor({ state: "visible" });
    assert.equal(
      await id("chat").getByText(fullReplyText, { exact: true }).count(),
      1,
      "committed streaming reply must appear exactly once without duplicate",
    );

    // 1e. Invite leader from 待验收 panel (matches unique workspaceTitle: 请 多人任务协作 的负责人来办公室)
    await id("invite-ws-1:thing-1").click();
    const inviteDraft = await id("composer-input").inputValue();
    assert(inviteDraft.includes("多人任务协作"), `expected unique workspace title in invite draft, got: ${inviteDraft}`);
    await id("send").click();
    await id("stage-guest").waitFor({ state: "visible" });
    await id("stage-notice").waitFor({ state: "visible" });
    const guestZ = await id("stage-guest").evaluate((el) => Number(getComputedStyle(el).zIndex || 0));
    const chatZ = await id("stage-chat").evaluate((el) => Number(getComputedStyle(el).zIndex || 0));
    assert(guestZ > chatZ, `walking guest zIndex (${guestZ}) must be above chat zIndex (${chatZ})`);
    await id("stage-notice").waitFor({ state: "detached" });
    await id("leader-model-lock").waitFor({ state: "visible" });
    await page.waitForTimeout(200);
    await shot("visit-1440");

    // 1f. Mention secretary (@秘书), toggle back to default leader, send 2 pasted images to @秘书 & verify target + history count
    await id("composer-input").fill("先帮我记一条会后跟进");
    await id("secretary").click();
    assert.equal(await id("composer-input").inputValue(), "@秘书 先帮我记一条会后跟进");
    assert.equal(await id("secretary").innerText(), "取消 @秘书");
    // Toggle off @秘书 -> restores default recipient (阿遥)
    await id("secretary").click();
    assert.equal(await id("composer-input").inputValue(), "先帮我记一条会后跟进");
    assert.equal(await id("secretary").innerText(), "@秘书");
    await id("leader-model-lock").waitFor({ state: "visible" });
    // Toggle @秘书 back on, paste 2 images, and send -> secretary replies while 阿遥 remains present
    await id("secretary").click();
    assert.equal(await id("composer-input").inputValue(), "@秘书 先帮我记一条会后跟进");
    await id("composer-input").click();
    await pastePngIntoFocusedComposer(page, "sec-1.png");
    await id("image-thumb-0").waitFor({ state: "visible" });
    await pastePngIntoFocusedComposer(page, "sec-2.png");
    await id("image-thumb-1").waitFor({ state: "visible" });
    await id("send").click();
    await id("chat").getByText(/我已单独记录给秘书处理（附 2 张图片）/).waitFor();
    assert.equal(await id("stage-guest").count(), 1, "leader stays present when mentioning @秘书");
    const allImgBadges = page.locator('[data-testid^="office-entry-images-"]');
    assert.equal(await allImgBadges.count(), 2, "two historical entries with images");
    assert(
      (await allImgBadges.last().innerText()).includes("2"),
      "second historical image badge must report 2 images",
    );
    // After sending @秘书, composer resets to default (阿遥 · 负责人独立模型)
    await id("leader-model-lock").waitFor({ state: "visible" });
    assert.equal(await id("secretary").innerText(), "@秘书");

    // Draft survives tab switching, closing chat, and reopening via office-panel-chat
    await id("composer-input").fill("草稿跨切换保留测试");
    await id("work-tab-plans").click();
    await page.getByTestId("secretary-plan-timeline").waitFor({ state: "visible" });
    await id("work-tab-pending").click();
    await id("chat-close").click();
    assert.equal(await id("stage-chat").isVisible(), false);
    await id("panel-chat").click();
    assert.equal(await id("stage-chat").isVisible(), true);
    assert.equal(await id("composer-input").inputValue(), "草稿跨切换保留测试", "draft must survive tab & close/reopen");

    // 1g. Same present leader (阿遥) shows material -> switch via office-chat-folder <-> material card -> lecture reference
    await id("composer-input").fill("展示方案");
    await id("send").click();
    await id("material-panel").waitFor({ state: "visible" });
    await id("player-next").waitFor({ state: "visible" });
    await id("player-next").click();
    assert.equal(await id("player-index").innerText(), "2/3");
    await id("player-speed").click();
    const speedBeforeSwitch = await id("player-speed").innerText();

    // Switch to left work panel via office-chat-folder, then back to lecture material via material card in chat!
    await id("chat-folder").click();
    await id("work-panel").waitFor({ state: "visible" });
    await id("chat").locator('[data-testid^="office-material-"]').last().click();
    await id("material-panel").waitFor({ state: "visible" });
    assert.equal(
      await id("material-panel").getByLabel("关闭").count(),
      1,
      "only one Board instance (one close button) may exist after switching back via material card",
    );
    assert.equal(
      await id("player-index").innerText(),
      "2/3",
      "same material must keep current lecture step (2/3) without clicking next again",
    );
    assert.equal(await id("player-speed").innerText(), speedBeforeSwitch, "workbench speed preserved across work/material switch");
    await page.waitForTimeout(150);

    // Lecture reference (选文引用 -> 引用追问 -> quote pill in composer -> send) using the FIRST 选文引用 button
    await id("material-panel").getByLabel("选文引用").first().click();
    await id("material-panel").getByLabel("引用追问").click();
    await id("stage-chat").getByText(/引用 ·/).waitFor({ state: "visible" });
    await id("composer-input").fill("这里同步策略可以再细化一下");
    await page.waitForTimeout(200);
    await shot("lecture-ref-1440");
    await id("send").click();
    await id("chat").getByText(/结合你引用的/).waitFor();

    // 1h. Leader departure emits hide action -> hands left panel back to work panel & restores secretary model trigger
    await id("composer-input").fill("请阿遥先回去吧");
    await id("send").click();
    await id("stage-notice").waitFor({ state: "visible" });
    await id("stage-guest").waitFor({ state: "detached" });
    await id("work-panel").waitFor({ state: "visible" });
    assert.equal(await id("material-panel").isVisible(), false, "hide action on departure must return left panel to work panel");
    await id("secretary-model-trigger").waitFor({ state: "visible" });

    // Close work panel via office-left-close & chat via office-chat-close -> pure stage door clickable
    await id("left-close").click();
    await id("chat-close").click();
    assert.equal(await id("stage-board").isVisible(), false);
    assert.equal(await id("stage-chat").isVisible(), false);
    await id("room-open").waitFor({ state: "visible" });

    assert.deepEqual(errors, [], `desktop pageerrors: ${errors.join("; ")}`);
    await page.close();
    console.log("1440px panels OK");

    // ─── 2. Narrow Phone (390x844) ───────────────────────────────────────────
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const phoneErrors = [];
    phone.on("pageerror", (err) => phoneErrors.push(err.message));
    phone.setDefaultTimeout(7000);
    const pid = (name) => phone.getByTestId("office-" + name);

    await phone.goto(url + "?scenario=panels");
    await pid("plan-bubble").waitFor({ state: "visible" });
    await pid("stage-secretary").waitFor({ state: "visible" });

    // Tap plan bubble -> real SecretaryPlansPanel with actual plan content on narrow screen (single-open fills 390px)
    const bubbleBox = await pid("plan-bubble").boundingBox();
    assert(bubbleBox && bubbleBox.width > 0 && bubbleBox.height > 0, "narrow plan bubble must have positive bounding box");
    await phone.touchscreen.tap(bubbleBox.x + bubbleBox.width / 2, bubbleBox.y + bubbleBox.height / 2);
    await pid("stage-board").waitFor({ state: "visible" });
    const singlePlan390 = await pid("stage-board").boundingBox();
    assert(singlePlan390.width >= 390 - 12, `390px single-open work panel must fill width, got ${singlePlan390.width}`);
    assert(singlePlan390.height >= 844 - 16, `390px single-open work panel must fill height, got ${singlePlan390.height}`);
    await phone.getByTestId("secretary-plan-timeline").waitFor({ state: "visible" });
    await phone.getByTestId("secretary-plan-timeline").getByText("核对办公室实时讲解的字幕与语音同步节奏").waitFor();
    await phone.waitForTimeout(250);
    const plan390 = path.join(output, "panels-plan-390.png");
    await phone.screenshot({ path: plan390 });
    console.log(plan390);

    // Open chat via office-panel-chat -> dual panels stack vertically without overlap, toolbar visible
    await pid("panel-chat").click();
    await pid("stage-chat").waitFor({ state: "visible" });
    await pid("composer-toolbar").waitFor({ state: "visible" });
    await pid("secretary-model-trigger").waitFor({ state: "visible" });
    const boardBox = await pid("stage-board").boundingBox();
    const chatBox = await pid("stage-chat").boundingBox();
    assert(boardBox.y + boardBox.height <= chatBox.y + 1, "narrow dual panels must stack vertically without overlap");
    assert(boardBox.width >= 390 - 12 && chatBox.width >= 390 - 12, "narrow dual panels must fill full width");
    assert(boardBox.height + chatBox.height >= 844 - 24, "narrow dual panels must fill full height");

    // Real mobile filechooser image pick + pure-image send -> verify preview & history image count
    const [chooser] = await Promise.all([
      phone.waitForEvent("filechooser"),
      pid("image-pick").click(),
    ]);
    await chooser.setFiles({
      name: "mobile-shot.png",
      mimeType: "image/png",
      buffer: Buffer.from(SAMPLE_PNG_BASE64, "base64"),
    });
    await pid("image-preview-list").waitFor({ state: "visible" });
    await pid("image-thumb-0").waitFor({ state: "visible" });
    await phone.waitForTimeout(150);
    const img390 = path.join(output, "panels-image-390.png");
    await phone.screenshot({ path: img390 });
    console.log(img390);
    await pid("send").click();
    await pid("image-preview-list").waitFor({ state: "detached" });
    await pid("chat").getByText(/已收到你发来的 1 张图片/).waitFor();
    const phoneImgBadges = phone.locator('[data-testid^="office-entry-images-"]');
    assert.equal(await phoneImgBadges.count(), 1, "mobile pure-image entry must show historical image count");

    // Click pending acceptance invite button (not fuzzy name), confirm send -> leader arrives -> ask same leader to show material
    await pid("work-tab-pending").click();
    await pid("work-pending").waitFor({ state: "visible" });
    await pid("invite-ws-0:thing-0").click();
    const phoneInviteDraft = await pid("composer-input").inputValue();
    assert(phoneInviteDraft.includes("办公室实时讲解"), `expected unique workspace title on 390px invite, got: ${phoneInviteDraft}`);
    await pid("send").click();
    await pid("stage-guest").waitFor({ state: "visible" });
    await pid("stage-notice").waitFor({ state: "detached" });
    await pid("composer-input").fill("展示方案");
    await pid("send").click();
    await pid("material-panel").waitFor({ state: "visible" });
    await pid("player-index").waitFor({ state: "visible" });
    await phone.waitForTimeout(350);
    const dual390 = path.join(output, "panels-dual-390.png");
    await phone.screenshot({ path: dual390 });
    console.log(dual390);

    assert.deepEqual(phoneErrors, [], `phone pageerrors: ${phoneErrors.join("; ")}`);
    await phone.close();
    console.log("390px panels OK");
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
