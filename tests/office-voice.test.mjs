import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { createOfficeVoice, officeVoice } from "../server/office-voice.ts";
import { maxVoiceBytes, officeVoiceRpc } from "../shared/office-voice.ts";

const input = { text: "你好。" };
const frame = Buffer.alloc(144);
frame.writeUInt32BE(0xfff364c4);
const mp3 = Buffer.concat([frame, frame]);

function processStub() {
  return Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), exitCode: null,
  });
}

test("office voice bounds plain text and accepts only pure base64", async () => {
  let starts = 0;
  const run = createOfficeVoice(() => { starts++; throw Error(); });
  for (const text of [" ", "\0", null, "a".repeat(161), "\ud800"]) {
    await assert.rejects(run({ text }), /Invalid voice input/);
  }
  await assert.rejects(run({ ...input, url: "elsewhere" }), /Invalid voice input/);
  assert.equal(starts, 0);
  assert.throws(() => officeVoiceRpc.output.parse({ audio: "data:audio/mp3;base64,AAAA" }));
  const child = processStub();
  const result = createOfficeVoice(() => child)(input);
  assert.equal(child.stdin.read().toString(), input.text);
  child.stdout.write(mp3.subarray(0, 1));
  child.stdout.write(mp3.subarray(1));
  child.emit("close", 0);
  assert.deepEqual(officeVoiceRpc.output.parse(await result), { audio: mp3.toString("base64") });
});

test("office voice rejects corrupt, incomplete, oversized or failed output", async () => {
  for (const data of [Buffer.alloc(288), mp3.subarray(1), Buffer.alloc(0), mp3]) {
    const child = processStub();
    const result = createOfficeVoice(() => child)(input);
    child.stdout.write(data);
    child.emit("close", data === mp3 ? 1 : 0);
    await assert.rejects(result, /^Error: Office voice unavailable$/);
  }
  const child = processStub();
  const result = createOfficeVoice(() => child)(input);
  child.stdout.write(Buffer.alloc(maxVoiceBytes));
  child.stdout.write(Buffer.alloc(1));
  await assert.rejects(result, /unavailable/);
  assert.ok(child.stdout.destroyed);
  await assert.rejects(createOfficeVoice(() => { throw Error("private"); })(input),
    /^Error: Office voice unavailable$/);
});

test("office voice has no overflow queue and releases slots on timeout and failure", async () => {
  const children = [];
  const run = createOfficeVoice(() => {
    const child = processStub();
    children.push(child);
    return child;
  }, 30);
  const first = assert.rejects(run(input), /unavailable/);
  const second = assert.rejects(run(input), /unavailable/);
  await assert.rejects(run(input), /busy/);
  assert.equal(children.length, 2);
  children[0].emit("error", Error("private"));
  await Promise.all([first, second]);
  assert.ok(children[1].stdout.destroyed);
  const result = run(input);
  children[2].stdout.write(mp3);
  children[2].emit("close", 0);
  await result;
});

test("optional online Xiaoxiao probe uses synthetic text only", {
  skip: process.env.OFFICE_VOICE_PROBE !== "1",
  timeout: 20_000,
}, async () => {
  const { audio } = officeVoiceRpc.output.parse(await officeVoice({ text: "春天到了。" }));
  assert.ok(Buffer.from(audio, "base64").length > 288);
});
