import assert from "node:assert/strict";
import { test } from "node:test";
import { onlineStep } from "../client/office-online-speech.ts";
import { speechChunk } from "../client/office-speech-chunks.ts";
import { chineseVoice, speakStep } from "../client/office-speech.ts";

const local = { name: "婷婷", lang: "zh_CN", localService: true };
const online = { name: "Microsoft Xiaoxiao Online", lang: "zh-CN", localService: false };
const unknown = { ...online, name: "Cloud" };
function engine(voices = [local]) {
  return {
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    speechSynthesis: {
      voices, items: [], cancelled: 0,
      getVoices() { return this.voices; },
      speak(item) { this.items.push(item); },
      cancel() { this.cancelled++; this.items.at(-1)?.onerror(); },
      addEventListener(_, listener) { this.listener = listener; },
      removeEventListener() { this.listener = undefined; },
    },
  };
}

test("Microsoft Chinese first, then local Chinese only", () => {
  const english = { ...online, lang: "en-US" };
  assert.equal(chineseVoice([local, online]), online);
  assert.equal(chineseVoice([english, unknown, local]), local);
  assert.equal(chineseVoice([unknown, english]), undefined);
});

test("only the final end completes a step, late events cannot advance twice", () => {
  const host = engine([online]);
  const { items } = host.speechSynthesis;
  const results = [];
  const first = "甲".repeat(50) + "。";
  const second = "乙".repeat(50) + "！";
  const stop = speakStep(`${first}\n${second}`, 0, 1.5, () => {}, ok => results.push(ok), host);
  assert.equal(items.length, 1);
  assert.equal(items[0].voice, online);
  assert.equal(items[0].text, first);
  assert.equal(items[0].rate, 1.5);
  items[0].onend();
  items[0].onerror();
  assert.equal(items[1].text, second);
  assert.deepEqual(results, []);
  items[1].onend();
  items[1].onend();
  stop();
  assert.deepEqual(results, [true]);
  assert.equal(host.speechSynthesis.cancelled, 0);
});

test("interrupt, resume at boundary with new rate, ignore stale events and release", () => {
  const host = engine();
  const synth = host.speechSynthesis;
  let cursor = 0;
  const play = rate => speakStep("你好，世界。", cursor, rate, i => cursor = i, assert.fail, host);
  const stop = play(1);
  const first = synth.items[0];
  first.onboundary({ charIndex: 3 });
  stop();
  stop();
  first.onend();
  first.onerror();
  first.onboundary({ charIndex: 4 });
  const release = play(2);
  assert.equal(synth.items[1].text, "世界。");
  assert.equal(synth.items[1].rate, 2);
  release();
  assert.equal(synth.cancelled, 2);
});

test("late voice list is usable only while active", () => {
  for (const cancelled of [true, false]) {
    const host = engine([]);
    const synth = host.speechSynthesis;
    const stop = speakStep("你好", 0, 1, () => {}, assert.fail, host);
    const notify = synth.listener;
    if (cancelled) stop();
    synth.voices.push(local);
    notify();
    assert.equal(synth.items.length, cancelled ? 0 : 1);
    stop();
    assert.equal(synth.listener, undefined);
  }
});

test("missing, rejected or stalled synthesis falls back once", () => {
  const original = globalThis.setTimeout;
  let timeout;
  try {
    globalThis.setTimeout = fn => { timeout = fn; };
    for (const scenario of ["missing", "unknown", "empty", "error", "timeout", "throw"]) {
      const host = scenario === "missing" ? {} : engine(scenario === "unknown" ? [unknown] : scenario === "empty" ? [] : [local]);
      if (scenario === "throw") host.speechSynthesis.speak = () => { throw new Error("unavailable"); };
      const results = [];
      timeout = undefined;
      const stop = speakStep("你好", 0, 1, () => {}, ok => results.push(ok), host);
      const item = host.speechSynthesis?.items[0];
      if (scenario === "error") item.onerror();
      timeout?.();
      item?.onend();
      stop();
      assert.deepEqual(results, [false]);
    }
  } finally { globalThis.setTimeout = original; }
});

test("sentence breaks and word boundaries preserve English, Chinese and graphemes", () => {
  assert.equal(speechChunk("你好！”下一句。", 5).chunk, "你好！”");
  assert.equal(speechChunk("Hello world. Next.", 15).chunk, "Hello world.");
  assert.equal(speechChunk("Hello wonderful world", 10).chunk, "Hello ");
  assert.equal(speechChunk("Hello wonderful world").cursor(11)[0], 6);
  assert.equal(speechChunk("你好世界", 3).chunk, "你好");
  assert.equal(speechChunk("你好🌏世界", 3).chunk, "你好");
  assert.equal(speechChunk("a".repeat(120)).chunk.length, 120);
});

test("speechChunk merges short sentences within budget while preserving punctuation, word boundaries and 160 limit", () => {
  assert.equal(speechChunk("你好！”下一句。第三句？").chunk, "你好！”下一句。第三句？");
  assert.equal(speechChunk("你好。\n世界！").chunk, "你好。\n世界！");
  assert.equal(speechChunk("Hello world. Next.").chunk, "Hello world. Next.");
  assert.equal(speechChunk("第一句。第二句。第三句很长很长很长。", 10).chunk, "第一句。第二句。");
  assert.equal(speechChunk("第一句。\n第二句很长很长。", 8).chunk, "第一句。");
  assert.equal(speechChunk("你好。   ").chunk, "你好。");
  const merged = speechChunk("你好。世界！");
  assert.equal(merged.cursor(4)[0], 3);
  assert.equal(speechChunk("甲".repeat(80) + "。" + "乙".repeat(80) + "。", 200).chunk, "甲".repeat(80) + "。");
  const englishOver = speechChunk("word ".repeat(40), 200).chunk;
  assert.ok(englishOver.length <= 160);
  assert.ok(englishOver.endsWith(" "));
  assert.equal(speechChunk("a".repeat(170), 200).chunk.length, 160);
});

test("local choice excludes online voices even when Microsoft is preferred", () => {
  const host = engine([online, local]);
  const stop = speakStep("你好", 0, 1, () => {}, assert.fail, host, true);
  assert.equal(host.speechSynthesis.items[0].voice, local);
  stop();
});

test("no boundaries: scroll continuously, resume at a word and wait for real end", () => {
  const original = globalThis.setInterval;
  const now = Date.now;
  let time = 0;
  let tick;
  const host = engine();
  const results = [];
  const positions = [];
  let stop;
  try {
    globalThis.setInterval = fn => { tick = fn; };
    Date.now = () => time;
    stop = speakStep("Hello world ".repeat(6), 0, 1, (...args) => positions.push(args), ok => results.push(ok), host);
    for (time of [1000, 1080, 1160, 6000]) tick();
    assert.ok(positions[0][0] > 0);
    assert.equal(positions[0][0] % 6, 0);
    assert.ok(positions[1][1] > positions[0][1]);
    assert.ok(positions[2][1] > positions[1][1]);
    assert.ok(positions[3][1] < 72);
    assert.deepEqual(results, []);
    host.speechSynthesis.items[0].onend();
    assert.deepEqual(results, [true]);
  } finally {
    stop?.();
    Date.now = now;
    globalThis.setInterval = original;
  }
});

test("online uses one current clip, pauses and changes speed without sending it again", async () => {
  const requests = [], clips = [], results = [];
  class Clip {
    constructor() { clips.push(this); }
    async play() { this.playing = true; }
    pause() { this.playing = false; }
    removeAttribute() { this.released = true; }
    load() {}
  }
  const first = "甲".repeat(90) + "。";
  const second = "乙".repeat(90) + "！";
  const session = onlineStep(first + second, async ({ text }) => {
    requests.push(text);
    return { audio: "AA==" };
  }, () => {}, ok => results.push(ok), Clip);
  try {
    assert.deepEqual(requests, []);
    session.update(true, 1);
    session.update(false, 1);
    await Promise.resolve();
    assert.ok(!clips[0].playing);
    assert.deepEqual(requests, [first]);
    session.update(true, 1.5);
    session.update(true, 2);
    assert.equal(clips[0].playbackRate, 2);
    assert.deepEqual(requests, [first, second]);
    await Promise.resolve();
    clips[0].onended();
    assert.equal(clips[0].released, true);
    assert.deepEqual(requests, [first, second]);
    assert.equal(clips[1].playbackRate, 2);
    assert.deepEqual(results, []);
    clips[1].onended();
    assert.deepEqual(results, [true]);
  } finally { session.dispose(); }
});

test("online drops disposed replies and reports a failed request only once", async () => {
  const results = [];
  let created = 0;
  class Clip { constructor() { created++; } }
  const start = rpc => onlineStep("你好", rpc, () => {}, ok => results.push(ok), Clip);
  const session = start(async () => ({ audio: "AA==" }));
  session.update(true, 1);
  session.dispose();
  await Promise.resolve();
  assert.equal(created, 0);
  assert.deepEqual(results, []);
  const failed = start(async () => { throw Error("offline"); });
  failed.update(true, 1);
  await Promise.resolve();
  failed.update(true, 1);
  assert.deepEqual(results, [false]);
});

test("a stale play rejection after rapid resume is ignored, current rejection still fails", async () => {
  const rejects = [], results = [];
  class Clip {
    play() { return new Promise((_, reject) => rejects.push(reject)); }
    pause() {}
    removeAttribute() {}
    load() {}
  }
  const session = onlineStep("你好。", async () => ({ audio: "AA==" }), () => {}, ok => results.push(ok), Clip);
  try {
    session.update(true, 1);
    await Promise.resolve();
    session.update(false, 1);
    session.update(true, 1);
    rejects[0](Error("paused"));
    await Promise.resolve();
    assert.deepEqual(results, []);
    rejects[1](Error("unavailable"));
    await Promise.resolve();
    assert.deepEqual(results, [false]);
  } finally { session.dispose(); }
});

test("oversized words stream to completion in bounded, lossless UTF-16 chunks", async () => {
  for (const text of ["a".repeat(161), "b".repeat(641), "c".repeat(159) + "e\u0301long", "𐐀".repeat(87)]) {
    const requests = [], results = [];
    let clip;
    class Clip {
      constructor() { clip = this; }
      async play() {}
      pause() {}
      removeAttribute() {}
      load() {}
    }
    const session = onlineStep(text, async input => {
      requests.push(input.text);
      return { audio: "AA==" };
    }, () => {}, ok => results.push(ok), Clip);
    try {
      session.update(true, 1);
      for (let i = 0; i < 10 && !results.length; i++) {
        await Promise.resolve();
        clip.onended();
      }
      assert.deepEqual(results, [true]);
      assert.equal(requests.join(""), text);
      assert.ok(requests.every(part => part.length > 0 && part.length <= 160 && !/[\uD800-\uDFFF]/u.test(part)));
      if (text.startsWith("a")) assert.deepEqual(requests.map(part => part.length), [160, 1]);
      if (text.startsWith("c")) assert.equal(requests[0].length, 159);
    } finally { session.dispose(); }
  }
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test("online prefetches only the next chunk while playing and applies latest speed immediately on end", async () => {
  const requests = [], pending = [], clips = [], results = [];
  class Clip {
    constructor(src) { this.src = src; clips.push(this); }
    async play() { this.playing = true; }
    pause() { this.playing = false; }
    removeAttribute() { this.released = true; }
    load() {}
  }
  const c1 = "甲".repeat(90) + "。";
  const c2 = "乙".repeat(90) + "。";
  const c3 = "丙".repeat(90) + "。";
  const session = onlineStep(c1 + c2 + c3, ({ text }) => {
    requests.push(text);
    const d = deferred();
    pending.push(d);
    return d.promise;
  }, () => {}, ok => results.push(ok), Clip);
  try {
    session.update(true, 1);
    assert.deepEqual(requests, [c1]);
    pending[0].resolve({ audio: "QQ==" });
    await Promise.resolve();
    assert.equal(clips.length, 1);
    assert.equal(clips[0].playing, true);
    assert.deepEqual(requests, [c1, c2]);
    // Resolving c2 while c1 is playing caches it without prefetching c3 or creating a second Audio clip.
    pending[1].resolve({ audio: "Qg==" });
    await Promise.resolve();
    assert.equal(clips.length, 1);
    assert.deepEqual(requests, [c1, c2]);
    session.update(true, 1.75);
    assert.equal(clips[0].playbackRate, 1.75);
    assert.deepEqual(requests, [c1, c2]);
    // Ending c1 starts c2 immediately at 1.75x and only now prefetches c3.
    clips[0].onended();
    assert.equal(clips[0].released, true);
    assert.equal(clips.length, 2);
    assert.equal(clips[1].src, "data:audio/mpeg;base64,Qg==");
    assert.equal(clips[1].playing, true);
    assert.equal(clips[1].playbackRate, 1.75);
    assert.deepEqual(requests, [c1, c2, c3]);
    pending[2].resolve({ audio: "Qw==" });
    await Promise.resolve();
    clips[1].onended();
    assert.equal(clips.length, 3);
    assert.equal(clips[2].playbackRate, 1.75);
    clips[2].onended();
    assert.deepEqual(results, [true]);
  } finally { session.dispose(); }
});

test("online waits for in-flight prefetch on end without duplicate request and handles pause/resume and stale callbacks", async () => {
  const requests = [], pending = [], clips = [], results = [];
  class Clip {
    constructor(src) { this.src = src; clips.push(this); }
    async play() { this.playing = true; }
    pause() { this.playing = false; }
    removeAttribute() { this.released = true; }
    load() {}
  }
  const c1 = "甲".repeat(90) + "。";
  const c2 = "乙".repeat(90) + "。";
  const c3 = "丙".repeat(90) + "。";
  const session = onlineStep(c1 + c2 + c3, ({ text }) => {
    requests.push(text);
    const d = deferred();
    pending.push(d);
    return d.promise;
  }, () => {}, ok => results.push(ok), Clip);
  try {
    session.update(true, 1);
    pending[0].resolve({ audio: "QQ==" });
    await Promise.resolve();
    assert.deepEqual(requests, [c1, c2]);
    // Pause and resume while c2 prefetch is still in flight must not re-request c2.
    session.update(false, 1);
    session.update(true, 1.25);
    assert.deepEqual(requests, [c1, c2]);
    // End c1 before c2 resolves: wait for the in-flight prefetch without sending a duplicate request.
    const firstClip = clips[0];
    const staleEnded = firstClip.onended;
    const staleError = firstClip.onerror;
    firstClip.onended();
    assert.equal(clips.length, 1);
    assert.deepEqual(requests, [c1, c2]);
    // Late callbacks on released clip are ignored.
    staleEnded?.();
    staleError?.();
    assert.deepEqual(results, []);
    // Pause while waiting for c2, then resolve c2: clip is created paused and c3 is not prefetched yet.
    session.update(false, 1.25);
    pending[1].resolve({ audio: "Qg==" });
    await Promise.resolve();
    assert.equal(clips.length, 2);
    assert.ok(!clips[1].playing);
    assert.deepEqual(requests, [c1, c2]);
    // Resume at 1.5x: c2 plays at 1.5x and c3 prefetch starts.
    session.update(true, 1.5);
    assert.equal(clips[1].playing, true);
    assert.equal(clips[1].playbackRate, 1.5);
    assert.deepEqual(requests, [c1, c2, c3]);
  } finally { session.dispose(); }
});

test("online prefetch failure waits until current clip ends, and disposed prefetch replies are dropped", async () => {
  const c1 = "甲".repeat(90) + "。";
  const c2 = "乙".repeat(90) + "。";
  // Case 1: c2 prefetch fails while c1 is playing; c1 keeps playing and fails once on end.
  {
    const requests = [], pending = [], clips = [], results = [];
    class Clip {
      constructor() { clips.push(this); }
      async play() { this.playing = true; }
      pause() { this.playing = false; }
      removeAttribute() { this.released = true; }
      load() {}
    }
    const session = onlineStep(c1 + c2, ({ text }) => {
      requests.push(text);
      const d = deferred();
      pending.push(d);
      return d.promise;
    }, () => {}, ok => results.push(ok), Clip);
    try {
      session.update(true, 1);
      pending[0].resolve({ audio: "QQ==" });
      await Promise.resolve();
      pending[1].reject(Error("offline"));
      await Promise.resolve();
      assert.deepEqual(results, []);
      assert.ok(!clips[0].released);
      // Pause/resume must not re-send the failed prefetch.
      session.update(false, 1);
      session.update(true, 1);
      assert.deepEqual(requests, [c1, c2]);
      clips[0].onended();
      assert.deepEqual(results, [false]);
    } finally { session.dispose(); }
  }
  // Case 2: dispose while c2 prefetch is in flight; late resolve or reject does nothing.
  for (const shouldReject of [false, true]) {
    const pending = [], clips = [], results = [];
    class Clip {
      constructor() { clips.push(this); }
      async play() { this.playing = true; }
      pause() { this.playing = false; }
      removeAttribute() { this.released = true; }
      load() {}
    }
    const session = onlineStep(c1 + c2, () => {
      const d = deferred();
      pending.push(d);
      return d.promise;
    }, () => {}, ok => results.push(ok), Clip);
    session.update(true, 1);
    pending[0].resolve({ audio: "QQ==" });
    await Promise.resolve();
    const lateEnd = clips[0].onended;
    session.dispose();
    if (shouldReject) pending[1].reject(Error("late fail"));
    else pending[1].resolve({ audio: "Qg==" });
    await Promise.resolve();
    lateEnd?.();
    assert.equal(clips.length, 1);
    assert.deepEqual(results, []);
  }
});
