import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { desks, progressLines, roomLayout } from "../client/office-room-layout.ts";

test("continuous crops contain each team exactly once with readable, unclipped controls", () => {
  for (const width of [280, 320, 390, 480, 640, 849, 850, 1440]) {
    for (let count = 0; count <= 21; count++) {
      const layout = roomLayout(width, count);
      const indices = [];
      let edge = 0;
      for (const frame of layout.frames) {
        const { left, origin, scale, height, seats, flip } = frame;
        assert(Math.abs(left - edge) < 1e-6);
        edge += frame.width;
        for (const { slot, index } of seats) {
          indices.push(index);
          const { x, plaque } = desks[slot];
          const half = Math.min(width - 16, 268 * scale)/2;
          const center = flip ? frame.width - (x-origin)*scale : (x-origin)*scale;
          assert(center >= half && center + half <= frame.width);
          assert((plaque+20)*scale <= height);
          if (index >= 4) assert(left + center > width);
        }
      }
      assert.deepEqual(indices.sort((a,b) => a-b), Array.from({ length: count }, (_, i) => i));
      assert(Math.abs(layout.width - Math.max(width, edge)) < 1e-6);
    }
  }
});

test("wide first four keep their coordinates as the strip grows and shrinks", () => {
  for (const count of [4,5,12,6,4]) {
    const { frames, width } = roomLayout(960, count);
    assert.equal(width > 960, count > 4);
    for (const frame of frames.slice(0,2)) {
      for (const { index, slot } of frame.seats) {
        assert.equal(slot, index);
        assert.equal(frame.left - frame.origin, 0);
        assert.equal(frame.scale, 1);
      }
    }
  }
  assert.equal(roomLayout(390, 4).width, 780);
  assert.equal(roomLayout(0, 9).width, 0);
});

test("four progress lines retain full text and substitute empty values", () => {
  const text = "验证".repeat(500);
  assert.deepEqual(progressLines({ previous: " ", current: "", acceptance: text, next: "  交付 " }),
    [["上一步","—"],["当前","待更新"],["验收",text],["下一步","交付"]]);
});

test("every pair of columns gets one whole cat, including an isolated narrow column", () => {
  for (const width of [280, 390, 849, 850, 1440]) {
    for (let count = 1; count <= 50; count++) {
      const { zones, width: span } = roomLayout(width, count);
      assert.equal(zones.length, Math.ceil(count / 4));
      for (const { first: { scale, height }, catX, catY } of zones) {
        assert(catX >= 56*scale && catX+56*scale <= span);
        assert((catY+30)*scale <= height);
      }
    }
  }
});

test("a full desktop room scales the scene by 75% without shrinking the pager", () => {
  for (const width of [1280, 1440, 1920]) {
    for (const count of [1, 2, 4, 5, 10]) {
      const original = roomLayout(width, count);
      assert.deepEqual(roomLayout(width, count, width + 200), original);
      assert.deepEqual(roomLayout(width, count, width + 360), original);
      const room = roomLayout(width, count, width);
      assert.deepEqual(roomLayout(width, count, width + 16), room);
      let edge = 0;
      for (const [i, zone] of room.zones.entries()) {
        const base = original.zones[i];
        assert.equal(zone.first.scale, base.first.scale * 0.75);
        assert(Math.abs(zone.first.height - base.first.height * 0.75) < 1e-6);
        assert(Math.abs(zone.span - base.span * 0.75) < 1e-6);
        assert(Math.abs(zone.first.left - edge) < 1e-6);
        edge += zone.span;
      }
      assert(Math.abs(room.width - Math.max(width, edge)) < 1e-6);
      if (count === 4) assert.equal(room.zones[0].catX, width / 8 + room.frames[0].width);
    }
  }
});

test("phone and docked room geometry stays unchanged", () => {
  for (const width of [320, 390, 430, 480, 600, 662, 849, 850, 960, 1440]) {
    for (const count of [1, 2, 4, 5, 10]) {
      const base = roomLayout(width, count);
      if (width <= 480) assert.deepEqual(roomLayout(width, count, width), base);
      assert.deepEqual(roomLayout(width, count, width + 200), base);
      assert.deepEqual(roomLayout(width, count, width + 300), base);
      assert.equal(base.frames[0].scale, width >= 850 ? width / 960 : Math.max(0.94, width / 390));
    }
  }
});

test("undocked desks scale continuously, including across the column breakpoint", () => {
  for (const count of [1, 2, 4, 5, 10]) {
    let previous = roomLayout(480, count, 480).frames[0].scale;
    for (let width = 481; width <= 1440; width++) {
      const layout = roomLayout(width, count, width);
      const scale = layout.frames[0].scale;
      assert(Math.abs(scale - previous) < 0.003, `jump at ${width}px, ${count} teams`);
      if (width === 662 || width === 1440) {
        assert(Math.abs(scale - 0.75 * roomLayout(width, count).frames[0].scale) < 1e-6);
      }
      if (count <= 2 || (width >= 850 && count <= 4)) assert(layout.width <= width + 1e-6);
      const painted = layout.zones.reduce((total, zone) => total + zone.before + zone.span + zone.after, 0);
      assert(Math.abs(painted - layout.width) < 1e-6);
      const indices = layout.frames.flatMap(frame => frame.seats.map(seat => seat.index));
      assert.deepEqual(indices.sort((a, b) => a - b), Array.from({ length: count }, (_, i) => i));
      for (const { first, catX } of layout.zones) {
        assert.equal(first.scale, scale);
        assert(catX >= 56 * scale && catX + 56 * scale <= layout.width);
      }
      previous = scale;
    }
  }
});

async function checkOfficeRoomChrome() {
  const assert = (await import("node:assert/strict")).default;
  const { mock } = await import("bun:test");
  const React = require("react");
  const host = {
    ...React,
    useEffect() {},
    useRef: current => ({ current }),
    useState: initial => [typeof initial === "function" ? initial() : initial, () => {}],
  };
  mock.module("react", () => ({ ...host, default: host }));
  mock.module("react-native", () => ({
    AccessibilityInfo: { isReduceMotionEnabled: async () => true, addEventListener: () => ({ remove() {} }) },
    Animated: { Value: class { setValue() {} }, View: "Animated.View" },
    Image: "Image", Pressable: "Pressable", ScrollView: "ScrollView",
    StyleSheet: { create: x => x }, Text: "Text", View: "View",
    useWindowDimensions: () => ({ width: 1440, height: 900 }),
  }));
  mock.module("./client/office-teams.ts", () => ({ useOfficeTeams: () => ({}) }));
  mock.module("./client/office-workstation.tsx", () => ({ Workstation: "Workstation", CatCorner: "CatCorner" }));

  const { OfficeRoom } = await import("./client/office-room.tsx");
  const { roomLayout } = await import("./client/office-room-layout.ts");

  const walk = (node, out = []) => {
    if (!node || typeof node !== "object") return out;
    if (Array.isArray(node)) { for (const child of node) walk(child, out); return out; }
    out.push(node);
    if (node.props?.children) walk(node.props.children, out);
    return out;
  };
  const findAll = (tree, testID) => walk(tree).filter(el => el.props?.testID === testID);
  const flatStyle = style => Object.assign({}, ...(Array.isArray(style) ? style.flat(Infinity).filter(Boolean) : [style].filter(Boolean)));
  const team = (id, name) => ({
    id, workspaceId: "ws-" + id, name, active: true, title: "事项 " + id,
    previous: "完成", current: "推进", acceptance: "通过", next: "收尾", workers: [],
  });
  const theme = { colors: { surface0: "#fff", border: "#ddd", accent: "#06f", foreground: "#111" } };

  let backs = 0, retries = 0;
  const shift = { setValue() {} };
  const populated = OfficeRoom({
    visible: true, theme, onBack: () => backs++, width: 1440, shift, section: 1,
    room: {
      teams: [team("a", "一组"), team("b", "二组")],
      loading: false, error: undefined, retry: () => retries++,
      isStale: () => false, cast: new Map(), navigation: undefined,
      layout: roomLayout(1440, 2, 1440), content: undefined, setDetail() {},
    },
  });
  assert.equal(populated.props.testID, "office-room");
  // No in-flow header above ScrollView: ScrollView is the first rendered element.
  const direct = populated.props.children.filter(Boolean);
  assert.equal(direct[0].type, "ScrollView");
  const [hud] = findAll(populated, "office-room-hud");
  assert.equal(hud.props.pointerEvents, "box-none");
  assert.equal(flatStyle(hud.props.style).position, "absolute");
  const [back] = findAll(populated, "office-room-back");
  back.props.onPress();
  assert.equal(backs, 1);
  const panels = findAll(populated, "office-room-panel");
  assert.equal(panels.length, 1);
  assert.equal(flatStyle(panels[0].props.style).alignSelf, "stretch");
  assert.equal(findAll(populated, "office-room-count").length, 1);
  assert.equal(findAll(populated, "office-room-retry").length, 0);

  // Partial error with visible teams shows inline floating status + retry button.
  const partialError = OfficeRoom({
    visible: true, theme, onBack: () => backs++, width: 640, shift, section: 1,
    room: {
      teams: [team("a", "一组")],
      loading: false, error: "部分团队刷新失败", retry: () => retries++,
      isStale: () => true, cast: new Map(), navigation: undefined,
      layout: roomLayout(640, 1, 640), content: undefined, setDetail() {},
    },
  });
  const partialStatus = findAll(partialError, "office-room-status");
  assert.equal(partialStatus.length, 1);
  assert.equal(partialStatus[0].props.children, "部分团队刷新失败");
  const [partialRetry] = findAll(partialError, "office-room-retry");
  partialRetry.props.onPress();
  assert.equal(retries, 1);

  // Empty error state renders continuous backdrop + centered retry card without duplicate testIDs.
  const emptyError = OfficeRoom({
    visible: true, theme, onBack: () => backs++, width: 1280, shift, section: 1,
    room: {
      teams: [],
      loading: false, error: "办公室状态刷新失败", retry: () => retries++,
      isStale: () => true, cast: new Map(), navigation: undefined,
      layout: roomLayout(1280, 0, 1280), content: undefined, setDetail() {},
    },
  });
  assert.equal(emptyError.props.children.filter(Boolean)[0].type, "Image");
  assert.equal(findAll(emptyError, "office-room-status").length, 1);
  assert.equal(findAll(emptyError, "office-room-retry").length, 1);
  findAll(emptyError, "office-room-retry")[0].props.onPress();
  assert.equal(retries, 2);
}

test("office room uses floating wooden plaques without a 46px header and supports error retry", () => {
  const result = spawnSync(process.execPath, ["-e", `await (${checkOfficeRoomChrome})();`], {
    cwd: new URL("../", import.meta.url), encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
});
