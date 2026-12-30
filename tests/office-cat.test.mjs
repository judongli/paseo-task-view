import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { officeCatArt } from "../client/office-cat-art.ts";

test("each cat has a distinct local PNG with ten square frames and alpha", () => {
  assert.ok(officeCatArt.length >= 12);
  assert.equal(new Set(officeCatArt).size, officeCatArt.length);
  for (const uri of officeCatArt) {
    assert.match(uri, /^data:image\/png;base64,/);
    const png = Buffer.from(uri.split(",")[1], "base64");
    assert.equal(png.toString("hex", 0, 8), "89504e470d0a1a0a");
    assert.equal(png.readUInt32BE(16), png.readUInt32BE(20) * 10);
    assert.ok([4, 6].includes(png[25]) || png.includes(Buffer.from("tRNS")));
  }
});

// Run host and timer mocks in isolation so they never affect other component tests.
async function checkHost(os) {
  const assert = (await import("node:assert/strict")).default;
  const { mock } = await import("bun:test");
  const { officeCatArt } = await import("./client/office-cat-art.ts");
  let advance, subscribe, snapshot;
  globalThis.setInterval = fn => {
    assert.equal(advance, undefined, "only one shared clock");
    advance = fn;
    return 1;
  };
  globalThis.clearInterval = () => { advance = undefined; };
  const React = require("react");
  mock.module("react-native", () => ({ Image: "Image", View: "View", Platform: { OS: os } }));
  mock.module("react", () => ({
    ...React,
    memo: fn => fn,
    useSyncExternalStore(listen, read) {
      subscribe = listen;
      snapshot = read;
      return read();
    },
  }));
  const { OfficeCat } = await import("./client/office-cat.tsx");
  function mount(index, active) {
    const { props } = OfficeCat({ index, active, size: 31 });
    const image = props.children.props;
    assert.equal(props.style.width, 31);
    assert.equal(props.style.height, 31);
    assert.equal(props.style.overflow, "hidden");
    assert.equal(image.style.width, 310);
    assert.equal(image.style.imageRendering, os === "web" ? "pixelated" : undefined);
    assert.equal(image.style.transform[0].translateX, -31 * snapshot());
    const frames = new Set([snapshot()]);
    const read = snapshot;
    const stop = subscribe(() => frames.add(read()));
    return { frames, read, stop, uri: image.source.uri };
  }

  const sleeping = mount(-1, false);
  assert.equal(sleeping.uri, officeCatArt.at(-1));
  assert.equal(advance, undefined);
  const first = mount(officeCatArt.length, true);
  const second = mount(1, true);
  assert.equal(first.uri, officeCatArt[0]);
  let staggered = false;
  for (let i = 0; i < 180; i++) {
    advance();
    if (first.read() !== second.read()) staggered = true;
  }
  assert.ok(staggered);
  assert.deepEqual(sleeping.frames, new Set([2]));
  assert.deepEqual(first.frames, new Set([0,1,2,3,4,5,6,7,8,9]));
  first.stop();
  advance();
  second.stop();
  assert.equal(advance, undefined);
  sleeping.stop();
}

for (const os of ["web", "ios", "android"]) {
  test(`OfficeCat clips frames, shares motion and releases the clock on ${os}`, () => {
    const result = spawnSync(process.execPath, ["-e", `await (${checkHost})("${os}");`], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      encoding: "utf8",
      timeout: 10000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
  });
}
