import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  canSendOfficeMessage,
  emptyDraft,
  hasDraftContent,
  officeMessage,
  recoverableDraft,
  removeDraftImage,
  shouldClearDraftAfterSend,
  withDraftImages,
} from "../client/office-logic.ts";

const leader = { id: "agent-a", name: "林川" };
const img1 = { data: "iVBORw0KGgoAAAANSUhEUg==", mimeType: "image/png" };
const img2 = { data: "/9j/4AAQSkZJRgABAQAAAQ==", mimeType: "image/jpeg" };

test("office supports pure-image sends, @秘书 image sends, and recipient binding on handoff", () => {
  const pureToSec = officeMessage({ text: "", images: [img1], recipient: "secretary" }, null);
  assert.equal(pureToSec.changed, false);
  assert.equal(pureToSec.input.target, "secretary");
  assert.equal(pureToSec.input.text, "");
  assert.deepEqual(pureToSec.input.images, [img1]);
  assert.equal(
    canSendOfficeMessage({
      hasState: true,
      busy: false,
      imageBusy: false,
      changed: pureToSec.changed,
      invalid: false,
      text: pureToSec.input.text,
      images: pureToSec.input.images,
    }),
    true,
  );

  // @秘书 with image only when leader is present
  const mentionImg = officeMessage({ text: "@秘书 ", images: [img1], recipient: leader.id }, leader);
  assert.equal(mentionImg.changed, false);
  assert.equal(mentionImg.input.target, "secretary");
  assert.equal(mentionImg.input.text, "");
  assert.deepEqual(mentionImg.input.images, [img1]);
  assert.equal(
    canSendOfficeMessage({
      hasState: true,
      busy: false,
      changed: mentionImg.changed,
      invalid: false,
      text: mentionImg.input.text,
      images: mentionImg.input.images,
    }),
    true,
  );

  // Recipient binding protects image-only drafts when leader departs or switches
  const leaderDeparted = officeMessage({ text: "", images: [img1], recipient: leader.id }, null);
  assert.equal(leaderDeparted.changed, true);
  assert.equal(
    canSendOfficeMessage({
      hasState: true,
      busy: false,
      changed: leaderDeparted.changed,
      invalid: false,
      text: leaderDeparted.input.text,
      images: leaderDeparted.input.images,
    }),
    false,
  );

  // Empty images + empty text cannot be sent, and imageBusy blocks sending
  const empty = officeMessage({ text: "   ", images: [] }, leader);
  assert.equal(empty.input.images, undefined);
  assert.equal(
    canSendOfficeMessage({
      hasState: true,
      busy: false,
      changed: false,
      invalid: false,
      text: empty.input.text,
      images: empty.input.images,
    }),
    false,
  );
  assert.equal(
    canSendOfficeMessage({
      hasState: true,
      busy: false,
      imageBusy: true,
      changed: false,
      invalid: false,
      text: "看图",
      images: [img1],
    }),
    false,
  );
});

test("withDraftImages and removeDraftImage bind recipient, preserve text/reference, and reset empty drafts", () => {
  assert.equal(hasDraftContent(emptyDraft), false);

  const attached = withDraftImages(emptyDraft, [img1, img2], leader.id);
  assert.equal(hasDraftContent(attached), true);
  assert.equal(attached.recipient, leader.id);
  assert.deepEqual(attached.images, [img1, img2]);

  const removedOne = removeDraftImage(attached, 0);
  assert.equal(removedOne.recipient, leader.id);
  assert.deepEqual(removedOne.images, [img2]);

  const removedAll = removeDraftImage(removedOne, 0);
  assert.equal(removedAll, emptyDraft);
  assert.equal(removedAll.recipient, undefined);
  assert.equal(removedAll.images, undefined);

  // Keeping text/reference preserves draft & recipient when last image is removed
  const withText = { text: "请看这个", reference: "结构图", recipient: leader.id, images: [img1] };
  const afterRemove = removeDraftImage(withText, 0);
  assert.equal(afterRemove.text, "请看这个");
  assert.equal(afterRemove.reference, "结构图");
  assert.equal(afterRemove.recipient, leader.id);
  assert.equal(afterRemove.images, undefined);
});

test("failure recovery preserves images and never overwrites a newer image draft or in-flight edit", () => {
  const sentDraft = { text: "", images: [img1], reference: "图 1", recipient: leader.id };
  const sent = { id: "u-1", draft: sentDraft };
  const failedState = { entries: [{ role: "user", id: "u-1" }], error: "发送超时", busy: false };

  assert.deepEqual(recoverableDraft(failedState, emptyDraft, sent), sentDraft);
  // Newer image-only draft must not be overwritten
  assert.equal(recoverableDraft(failedState, { text: "", images: [img2] }, sent), undefined);

  // Async send completion must only clear if the draft reference has not changed
  assert.equal(shouldClearDraftAfterSend(sentDraft, sentDraft), true);
  const newerDraft = { ...sentDraft, text: "新问题" };
  assert.equal(shouldClearDraftAfterSend(newerDraft, sentDraft), false);
});

test("office chat panel wires OfficeImageInput, compact single-line header, folder icon, and imageCount", () => {
  const chatSource = readFileSync(new URL("../client/office-chat-panel.tsx", import.meta.url), "utf8");
  const screenSource = readFileSync(new URL("../client/office-screen.tsx", import.meta.url), "utf8");

  assert(
    chatSource.includes('import { OfficeImageInput } from "./office-image-input"'),
    "must import OfficeImageInput from ./office-image-input",
  );
  for (const snippet of [
    "inputRef={inputRef}",
    "images={draftImages}",
    "onChange={handleImagesChange}",
    "onError={handleImageError}",
    "onBusyChange={handleImageBusyChange}",
    'testID="office-chat-folder"',
    'testID="office-image-preview-list"',
    "office-image-thumb-",
    "office-image-remove-",
    'testID="office-image-error"',
    "office-entry-images-",
    "imageCount",
    "onOpenWork",
    "materialOpen",
  ]) {
    assert(chatSource.includes(snippet), `missing expected chat panel wiring: ${snippet}`);
  }

  // Compact single-line header without duplicate idle status or tabs
  assert(!chatSource.includes("在场 · "), "must not render duplicate idle presence status");
  assert(!chatSource.includes("秘书在线"), "must not render duplicate idle secretary status");
  assert(!chatSource.includes('accessibilityRole="tablist"'), "must not add tabs to chat header");

  // Screen wires materialOpen, onOpenWork, onImagesChange, onImageBusyChange
  for (const snippet of [
    'materialOpen={panels.boardOpen && syncedLeft.tab === "material"}',
    "onOpenWork={openWork}",
    "onImagesChange={updateImages}",
    "onImageBusyChange={setImageBusy}",
  ]) {
    assert(screenSource.includes(snippet), `missing expected office-screen wiring: ${snippet}`);
  }
});
