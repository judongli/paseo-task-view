import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import * as logic from "../client/office-logic.ts";
import { onlineStep } from "../client/office-online-speech.ts";
import { officeVoiceSettings } from "../shared/office-voice-settings.ts";

const source = readFileSync(new URL("../client/office-player.tsx", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  fileName: "office-player.tsx",
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React },
});
const ready = provider => ({ status: "ready", values: officeVoiceSettings.schema.parse({ provider }) });

// Scope hooks, native controls and the reading clock to one player. No module
// replacements or process-wide timer changes leak into other Bun tests.
function mount(t) {
  const slots = [], timers = new Set(), requests = [], clips = [], local = [];
  let cursor, effects, tree, now = 0, settings = { status: "loading" };
  let player = { index: 0, mode: "auto", open: "board", speed: 1 };
  const react = {
    createElement: (_, props, ...children) => ({ ...props, children }),
    useRef: current => slots[cursor++] ??= { current },
    useState(initial) {
      const slot = react.useRef(initial);
      return [slot.current, value => { slot.current = value; }];
    },
    useReducer(reduce, initial) {
      const slot = react.useRef(initial);
      return [slot.current, () => { slot.current = reduce(slot.current); }];
    },
    useEffect(run, deps) {
      const slot = react.useRef();
      if (slot.deps && deps.every((d, i) => Object.is(d, slot.deps[i]))) return;
      slot.cleanup?.();
      slot.deps = deps;
      effects.push(() => { slot.cleanup = run(); });
    },
  };
  t.after(() => slots.forEach(slot => slot.cleanup?.()));
  class Clip {
    constructor() { clips.push(this); }
    async play() { this.playing = true; }
    pause() { this.playing = false; }
    removeAttribute() { this.released = true; }
    load() {}
  }
  const modules = {
    react: { default: react, ...react },
    "react-native": { StyleSheet: { create: styles => styles } },
    "@getpaseo/plugin/client": { useSettings(definition) {
      assert.equal(definition, officeVoiceSettings);
      return settings;
    } },
    "../shared/office-voice-settings": { officeVoiceSettings },
    "./office-logic": logic,
    "./office-online-speech": { onlineStep: (...args) => onlineStep(...args, Clip) },
    "./office-speech": { speakStep(text, offset, speed, position, finish, host, localOnly) {
      assert.equal(localOnly, true);
      const item = { text, offset, speed, position, finish };
      local.push(item);
      return () => { item.stopped = true; };
    } },
  };
  const exports = {};
  new Function("exports", "require", "Date", "setInterval", "clearInterval", outputText)(
    exports, id => modules[id], { now: () => now },
    fn => { timers.add(fn); return fn; }, fn => timers.delete(fn));
  const props = {
    source: "board", theme: { colors: {} }, steps: [{ text: "甲乙" }, { text: "丙丁" }],
    script: { scroll: {}, content: { current: 0 }, height: { current: 0 } },
    change(update) { player = typeof update === "function" ? update(player) : update; },
    async synthesize({ text }) { requests.push(text); return { audio: "AA==" }; },
  };
  function render(next = settings) {
    settings = next;
    cursor = 0;
    effects = [];
    tree = exports.OfficePlayer({ ...props, player, playing: player.mode === "auto" });
    effects.forEach(run => run());
  }
  render();
  return {
    requests, clips, local, render, get player() { return player; },
    press(id) {
      const button = tree.children.find(child => child?.testID === "office-player-" + id);
      assert.ok(button && !button.disabled, id);
      button.onPress();
      render();
    },
    tick(count = 1) {
      while (count--) {
        now += 80;
        timers.forEach(fn => fn());
        render();
      }
    },
  };
}

test("loading waits for host settings; invalid and error advance silently", t => {
  const p = mount(t);
  p.tick(25);
  assert.equal(p.player.index, 0);
  p.render({ status: "invalid" });
  p.tick(20);
  assert.equal(p.player.index, 1);
  p.render({ status: "error" });
  p.tick(20);
  assert.equal(p.player.mode, "ended");
  assert.deepEqual(p.requests, []);
  assert.deepEqual(p.local, []);
});

test("local selection stays local; switching disposes speech and ignores pending online replies", async t => {
  const p = mount(t);
  p.render(ready("local"));
  assert.deepEqual(p.requests, []);
  p.local[0].position(1, 1);
  p.render(ready("online"));
  assert.equal(p.local[0].stopped, true);
  assert.deepEqual(p.requests, ["甲乙"]);
  p.render(ready("local"));
  await Promise.resolve();
  assert.equal(p.clips.length, 0);
  assert.equal(p.local[1].offset, 0);
  p.local[1].finish(false);
  p.tick(20);
  assert.equal(p.player.index, 1);
  assert.equal(p.local.length, 2);
  p.press("voice");
  assert.equal(p.local[2].text, "丙丁");
  assert.deepEqual(p.requests, ["甲乙"]);
});

test("default online playback reuses audio on pause and speed change; mute survives steps and replay", async t => {
  const p = mount(t);
  p.render(ready());
  await Promise.resolve();
  const clip = p.clips[0];
  assert.equal(clip.playing, true);
  p.press("toggle");
  assert.equal(clip.playing, false);
  p.press("speed");
  p.press("toggle");
  assert.equal(clip.playbackRate, 1.25);
  assert.equal(clip.playing, true);
  p.press("voice");
  assert.equal(clip.released, true);
  p.press("next");
  p.press("prev");
  p.press("replay");
  p.tick(15);
  assert.equal(p.player.index, 1);
  assert.deepEqual(p.requests, ["甲乙"]);
  p.press("voice");
  assert.deepEqual(p.requests, ["甲乙", "丙丁"]);
  await Promise.resolve();
  p.clips[1].onended();
  p.tick();
  assert.equal(p.player.mode, "ended");
});

test("losing settings releases active audio; changing provider while muted does not start speech", async t => {
  const p = mount(t);
  p.render(ready());
  await Promise.resolve();
  p.render({ status: "loading" });
  assert.equal(p.clips[0].released, true);
  p.tick(25);
  assert.equal(p.player.index, 0);
  p.render(ready("local"));
  p.press("voice");
  assert.equal(p.local[0].stopped, true);
  p.render(ready("online"));
  assert.deepEqual(p.requests, ["甲乙"]);
  p.press("voice");
  assert.deepEqual(p.requests, ["甲乙", "甲乙"]);
});
