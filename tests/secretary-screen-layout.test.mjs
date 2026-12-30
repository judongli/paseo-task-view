import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

// Run the screen and its toolbar in isolation. Never start host effects or load real workspaces.
async function checkScreen() {
  const { mock } = await import("bun:test");
  const assert = (await import("node:assert/strict")).default;
  let width, state, cursor, refresh, tree, toolbar;
  const React = require("react");
  const hooks = {
    ...React,
    useState(initial) {
      const i = cursor++;
      if (!(i in state)) state[i] = typeof initial === "function" ? initial() : initial;
      return [state[i], next => { state[i] = typeof next === "function" ? next(state[i]) : next; }];
    },
    useRef: current => hooks.useState({ current })[0],
    useMemo: create => create(),
    useCallback: fn => fn,
    useEffect() {},
    useLayoutEffect() {},
  };
  mock.module("react", () => ({ ...hooks, default: hooks }));
  mock.module("react-native", () => ({
    ActivityIndicator: "ActivityIndicator", Easing: {}, Image: "Image", StyleSheet: { create: x => x }, Animated: { Value: class {} }, Platform: { OS: "ios" },
    processColor: () => 0, useWindowDimensions: () => ({ width, height: 720 }),
    View: "View", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView", TextInput: "TextInput",
  }));
  const item = { workspaceTitle: "Test", workspaceId: "one", agentId: "a", kind: "pending_review", unread: true };
  const calls = [];
  mock.module("@getpaseo/plugin/client", () => ({
    usePaseo: () => ({}), useWorkspaces: () => [],
    useSubscription: (_, input, notify) => { refresh = notify; },
    useRpc: contract => async () => {
      calls.push(contract.name);
      return {
        inboxItems: [item, { ...item, workspaceId: "two", unread: false }],
        leaderRoster: [], receipts: [], secretaryMessages: [], mentionableLeaders: [item],
      };
    },
  }));
  mock.module("@getpaseo/plugin/client/ui", () => ({}));
  mock.module("paseo-plugin-genui/client/runtime", () => ({ propsKey: () => "" }));
  for (const [file, name] of Object.entries({
    "task-route-view": "TaskRouteView", "todo-doc-view": "TodoDocView", "memo-library-view": "MemoLibraryView",
    "secretary-plans-panel": "SecretaryPlansPanel", "image-lightbox": "ImageLightbox", "memory-drawer": "MemoryDrawer",
    "secretary-question-card": "SecretaryQuestionCard", "inline-app-block": "InlineAppBlock",
    "leader-turn-view": "LeaderTurnView", "genui-standard": "InlineGenUiBlock",
  })) mock.module("./client/" + file + ".tsx", () => ({ [name]: name }));
  const { SecretaryScreen } = await import("./client/secretary-screen.tsx");
  const { SecretaryDockToolbar } = await import("./client/secretary-dock-toolbar.tsx");
  const nodes = node => Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : [];
  const byId = id => [...nodes(tree), ...nodes(toolbar)].find(node => node.props.testID === id)?.props;
  const component = type => nodes(tree).find(node => node.type === type)?.props;
  const hidden = id => byId(id).style.flat().some(style => style?.display === "none");
  const opened = [];
  const draw = () => {
    cursor = 0;
    tree = SecretaryScreen({
      theme: { colors: {} }, onOpenRoom: () => opened.push("room"),
      navigation: { openWorkspace: ({ workspaceId }) => opened.push(workspaceId) },
    });
    toolbar = SecretaryDockToolbar(component(SecretaryDockToolbar));
  };
  for (width of [320, 390, 768, 1440]) {
    state = [];
    draw();
    const phone = width < 640;
    assert.ok(byId("secretary-memory-trigger"));
    assert.ok(!byId("secretary-dock-more-row"));
    assert.equal(component("MemoryDrawer").context, undefined);
    assert.equal(hidden("secretary-agenda-pane"), phone);
    assert.equal(!!component("SecretaryPlansPanel"), !phone);
    assert.ok(!nodes(tree).some(node => node.props.pagingEnabled));
    const todoRef = component("TodoDocView").ref;
    todoRef.current = { flush: () => false };
    byId("secretary-composer-input").onChangeText("draft");
    byId("secretary-open-room").onPress();
    assert.equal(opened.pop(), "room");
    if (phone) byId("secretary-dock-todo-toggle").onPress();
    draw();
    assert.equal(hidden("secretary-chat-pane"), phone);
    assert.equal(byId("secretary-todo-tab").accessibilityLabel, "待办与计划");
    assert.ok(component("SecretaryPlansPanel"));
    assert.ok(!byId("secretary-plans-tab"));
    await byId("secretary-notes-tab").onPress();
    draw();
    assert.ok(component("SecretaryPlansPanel"), "failed flush must keep the editor open");
    byId(phone ? "secretary-back-to-chat" : "secretary-close-agenda").onPress();
    draw();
    assert.equal(hidden("secretary-chat-pane"), false);
    assert.equal(component("TodoDocView").ref, todoRef);
    assert.equal(byId("secretary-composer-input").value, "draft");
    assert.ok(!component("SecretaryPlansPanel"));
    refresh();
    await Promise.resolve();
    draw();
    assert.deepEqual(calls.splice(0), ["secretary.feed.get"]);
    byId("secretary-leader-header").onPress();
    assert.equal(opened.pop(), "one");
    assert.ok(!component("TaskRouteView"));
    byId("secretary-review-toggle").onPress();
    draw();
    assert.equal(component("TaskRouteView").workspaceId, "one");
    assert.deepEqual(component("MemoryDrawer").context, { workspaceId: "one" });
    assert.deepEqual(Object.keys(component("TaskRouteView")).sort(), ["embedded", "theme", "workspaceId"]);
    assert.equal(component("TaskRouteView").embedded, true);
    byId("secretary-review-toggle").onPress();
    draw();
    byId("secretary-dock-more-toggle").onPress();
    draw();
    assert.ok(byId("secretary-dock-more-row"));
    assert.ok(nodes(toolbar).some(node => node.props.children === "查看已读"));
    byId("secretary-composer-input").onChangeText("draft @Test");
    draw();
    byId("secretary-mention-option-one").onPress();
    draw();
    assert.ok(byId("secretary-reply-target"));
    byId("secretary-memory-trigger").onPress();
    draw();
    assert.ok(component("MemoryDrawer").open);
    assert.deepEqual(component("MemoryDrawer").context, { workspaceId: "one" });
    component("MemoryDrawer").onClose();
    draw();
    assert.equal(byId("secretary-composer-input").value.trim(), "draft");
    byId("secretary-dock-todo-toggle").onPress();
    draw();
    assert.ok(component("SecretaryPlansPanel"));
    assert.equal(component("TodoDocView").ref, todoRef);
    todoRef.current = { flush: () => true };
    await byId("secretary-notes-tab").onPress();
    draw();
    assert.ok(!component("SecretaryPlansPanel"));
    assert.ok(byId("secretary-reply-target"));
    assert.equal(byId("secretary-composer-input").value.trim(), "draft");
  }
}

test("Secretary keeps both editors mounted, opens the office and loads reviews only on demand", () => {
  const result = spawnSync(process.execPath, ["-e", `await (${checkScreen})();`], {
    cwd: new URL("../", import.meta.url), encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
});
