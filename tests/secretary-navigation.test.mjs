import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import * as nav from "../client/secretary-nav-bridge.ts";

test("secretary targets are consumed once before or after mount and cleared on disposal", () => {
  const opened = [];
  nav.registerSecretaryScreenOpener(input => opened.push(input));
  try {
    nav.requestDockTarget("leader-a");
    assert.deepEqual(opened, [{ screenId: "secretary" }]);
    assert.equal(nav.consumeSecretaryTarget(), "leader-a");
    assert.equal(nav.consumeSecretaryTarget(), null);

    nav.setSecretaryScreenActive(true);
    const received = [];
    const stop = nav.subscribeSecretaryNav(() => {
      const target = nav.consumeSecretaryTarget();
      if (target) received.push(target);
    });
    nav.requestDockTarget("leader-b");
    nav.rememberLastWorkspaceId("other");
    nav.openSecretaryScreen();
    stop();
    assert.deepEqual(received, ["leader-b"]);
    assert.equal(opened.length, 1);
    nav.setSecretaryScreenActive(false);
    nav.requestDockTarget("pending");
  } finally {
    nav.registerSecretaryScreenOpener(null);
  }
  assert.equal(nav.consumeSecretaryTarget(), null);
  assert.equal(nav.getLastWorkspaceId(), null);
  assert.equal(nav.requestDockTarget("unavailable"), false);
});

// Keep the React and host mocks isolated from other suites.
async function checkNavigation() {
  const assert = (await import("node:assert/strict")).default;
  const { mock } = await import("bun:test");
  const React = require("react");
  const state = [];
  let cursor = 0;
  const host = {
    ...React,
    useSyncExternalStore: (_, read) => read(),
    useRef: current => ({ current }),
    useCallback: fn => fn,
    useLayoutEffect() {},
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial;
      return [state[index], next => {
        state[index] = typeof next === "function" ? next(state[index]) : next;
      }];
    },
  };
  mock.module("react", () => ({ ...host, default: host }));
  mock.module("react-native", () => ({
    Platform: { OS: "ios" }, ScrollView: "ScrollView", Animated: { Value: class { setValue() {} } },
    View: "View", Text: "Text", Pressable: "Pressable", StyleSheet: { create: x => x },
  }));
  let roomNavigation;
  mock.module("./client/office-room.tsx", () => ({
    OfficeRoom: "OfficeRoom", useRoom: (_host, _visible, _width, navigation) => {
      roomNavigation = navigation;
      return { layout: { width: 780 } };
    },
  }));
  mock.module("./client/office-detail.tsx", () => ({ OfficeDetail: "OfficeDetail" }));
  mock.module("@getpaseo/plugin/client", () => ({
    useWorkspaces: () => [{ hostId: "test", id: "fallback" }],
  }));
  for (const [path, name] of Object.entries({
    "task-map-composer-item.tsx": "registerTaskMapComposer",
    "explorer-branch-switcher.ts": "mountExplorerBranchSwitchers",
    "layout-bridge.ts": "getWorkspaceLayoutFromClient",
  })) mock.module("./client/" + path, () => ({ [name]: () => () => {} }));
  for (const [path, name] of Object.entries({
    "memo-panel": "MemoPanel", "progress-map-panel": "ProgressMapPanel",
    "secretary-screen": "SecretaryScreen", "office-screen": "OfficeScreen", "sidebar-view": "TaskSidebarView",
  })) mock.module("./client/" + path + ".tsx", () => ({ [name]: name }));

  const { default: contribute } = await import("./index.client.tsx");
  const nav = await import("./client/secretary-nav-bridge.ts");
  const keys = new Set();
  globalThis.addEventListener = (name, fn, capture) => {
    assert.equal(name, "keydown");
    assert.equal(capture, true);
    keys.add(fn);
  };
  globalThis.removeEventListener = (name, fn, capture) => {
    assert.equal(name, "keydown");
    assert.equal(capture, true);
    assert.ok(keys.delete(fn));
  };
  const screens = new Map(), commands = new Map(), views = new Map();
  const register = map => entry => {
    assert.ok(!map.has(entry.id));
    map.set(entry.id, entry);
    return () => assert.ok(map.delete(entry.id));
  };
  const opened = [], returned = [];
  const client = {
    openScreen: input => opened.push(input.screenId),
    addScreen: register(screens), addCommandCenterItem: register(commands),
    addSidebarView: register(views), addWorkspacePanel: () => () => {},
    paseo: { workspaces: { subscribe: () => () => {} } },
  };
  for (let i = 0; i < 2; i++) {
    const dispose = contribute(client);
    assert.deepEqual([...screens.keys()].sort(), ["office", "secretary"]);
    assert.equal(screens.get("office").Component, "OfficeScreen");
    assert.ok(![...commands.values()].some(c => /overview|总览/i.test(c.title + c.id)));
    const theme = { colors: {} };
    const pageProps = {
      theme, host: { id: "test" }, navigation: { openWorkspace: input => returned.push(input.workspaceId) },
    };
    const renderSecretary = () => screens.get("secretary").Component(pageProps);
    renderSecretary().props.children(() => {}).props.children[0].props.onPress();
    assert.deepEqual(returned.splice(0), ["fallback"]);
    const root = views.get("task-view").Component({ theme, active: { workspace: { id: "child" } }, dismiss() {} });
    const [row, body] = root.type(root.props).props.children;
    assert.equal(body.props.children.type, "TaskSidebarView");
    const [secretary, office] = row.props.children;
    secretary.props.onPress();
    const page = renderSecretary();
    assert.equal(page.props.hostId, "test");
    assert.equal(page.props.theme, theme);
    // Exercise the actual native OfficePager with a phone-sized viewport.
    const native = page.type(page.props);
    state.length = 0;
    const renderPager = () => {
      cursor = 0;
      return native.type(native.props).props;
    };
    renderPager().onLayout({ nativeEvent: { layout: { width: 390 } } });
    const [strip] = renderPager().children;
    assert.equal(strip.type, "ScrollView");
    assert.equal(strip.props.horizontal, true);
    assert.equal(strip.props.directionalLockEnabled, true);
    const [left, right] = strip.props.children;
    const [back, screen] = left.props.children.props.children;
    const room = right.props.children;
    assert.equal(room.type, "OfficeRoom");
    assert.equal(roomNavigation, pageProps.navigation);
    assert.equal(room.props.visible, false);
    const scrollToOffset = x => {
      strip.props.onScroll({ nativeEvent: { contentOffset: { x } } });
      const [chat, officePane] = renderPager().children[0].props.children;
      return [!chat.props.accessibilityElementsHidden, officePane.props.children.props.visible];
    };
    assert.deepEqual(scrollToOffset(75), [true, true]);
    assert.deepEqual(scrollToOffset(390), [false, true]);
    assert.deepEqual(scrollToOffset(0), [true, false]);
    const scrolls = [];
    strip.props.ref.current = { scrollTo: input => scrolls.push(input) };
    screen.props.onOpenRoom();
    room.props.onBack();
    assert.deepEqual(scrolls, [{ x: 390, animated: true }, { x: 0, animated: true }]);
    assert.deepEqual(opened, ["secretary"]);
    assert.equal(screen.type, "SecretaryScreen");
    assert.equal(screen.props.variant, undefined);
    back.props.onPress();
    nav.registerReturnToWorkspaceHandler(() => { returned.push("sidebar"); return true; });
    back.props.onPress();
    assert.deepEqual(returned.splice(0), ["child", "sidebar"]);
    commands.get("open-secretary").onSelect();
    office.props.onPress();
    commands.get("open-office").onSelect();
    assert.deepEqual(opened.splice(0), ["secretary", "secretary", "office", "office"]);

    assert.equal(keys.size, 1);
    const [keydown] = keys;
    nav.setSecretaryScreenActive(true);
    const event = { code: "KeyM", metaKey: true, preventDefault() { this.defaultPrevented = true; } };
    keydown(event);
    assert.equal(event.defaultPrevented, true);
    keydown(event);
    for (const overrides of [{ repeat: true }, { shiftKey: true }, { isComposing: true }, { metaKey: false }, { code: "KeyX" }]) {
      keydown({ code: "KeyM", metaKey: true, ...overrides });
    }
    assert.deepEqual(opened.splice(0), ["office"]);
    assert.deepEqual(returned, []);
    dispose();
    assert.equal(keys.size + screens.size + commands.size + views.size, 0);
    assert.equal(nav.openSecretaryScreen(), false);
    assert.equal(nav.returnToWorkspace(), false);
    assert.equal(nav.getSecretaryScreenActive(), false);
  }
}

test("sidebar and commands share one office and one secretary, Cmd+M opens only office", () => {
  const result = spawnSync(process.execPath, ["-e", `await (${checkNavigation})();`], {
    cwd: new URL("../", import.meta.url), encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
});
