import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as jsx from "react/jsx-runtime";
import ts from "typescript";
import { officeVoiceSettings } from "../shared/office-voice-settings.ts";

const source = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("office voice is a host preference defaulting to online Xiaoxiao", () => {
  const { id, scope, version, schema } = officeVoiceSettings;
  assert.equal(id, "office-voice");
  assert.equal(scope, "host");
  assert.equal(version, 1);
  assert.deepEqual(schema.parse({}), { provider: "online" });
  assert.deepEqual(schema.parse({ provider: "local" }), { provider: "local" });
  assert.equal(schema.safeParse({ provider: "other" }).success, false);
});

test("entry points register voice settings when supported and remove the screen", () => {
  assert.match(source("index.server.ts"), /server\.registerSettings\?\.\(officeVoiceSettings\)/);
  const client = source("index.client.tsx");
  assert.match(client, /const removeVoiceSettings = client\.addSettingsScreen\?\.\(\{[^}]*id: "office-voice"[^}]*Component: OfficeVoiceSettings/);
  assert.match(client, /return \(\) => \{[^}]*removeVoiceSettings\?\.\(\)/);
});

// Inject the host-only SDK exports locally so other suites keep their own mocks.
const { outputText } = ts.transpileModule(source("client/office-voice-settings.tsx"), {
  fileName: "office-voice-settings.tsx",
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 },
});
function render(state) {
  const modules = {
    "react/jsx-runtime": jsx,
    "../shared/office-voice-settings": { officeVoiceSettings },
    "@getpaseo/plugin/client": { useSettings(definition) {
      assert.equal(definition, officeVoiceSettings);
      return state;
    } },
    "@getpaseo/plugin/client/ui": new Proxy({}, { get: (_, name) => name }),
  };
  const screen = {};
  new Function("require", "exports", outputText)(name => modules[name], screen);
  return screen.OfficeVoiceSettings().props.children.props.children;
}

test("select saves with the current revision and exposes save failures", () => {
  const writes = [];
  const state = {
    status: "ready", values: { provider: "online" }, revision: "r7",
    saving: false, save: (...args) => writes.push(args), saveError: "conflict",
  };
  const [row] = render(state);
  assert.equal(row.type, "SettingsSelect");
  assert.equal(row.props.value, "online");
  assert.deepEqual(row.props.options.map(o => o.value), ["online", "local"]);
  assert.match(row.props.options[0].label, /微软晓晓/);
  assert.match(row.props.hint, /讲解文本.*微软/);
  assert.equal(row.props.error, "conflict");
  row.props.onValueChange("online");
  row.props.onValueChange("local");
  assert.deepEqual(writes, [[{ provider: "local" }, "r7"]]);
  const [busy] = render({ ...state, saving: true });
  assert.equal(busy.props.disabled, true);
  busy.props.onValueChange("local");
  assert.equal(writes.length, 1);
});

test("loading shows no selection and recovery requires an explicit action", () => {
  assert.equal(render({ status: "loading" })[0].type, "SettingsRow");
  for (const [status, action] of [["error", "reload"], ["invalid", "reset"]]) {
    let called = false;
    const [row] = render({ status, error: "failed", [action]: () => { called = true; } });
    assert.equal(row.props.error, "failed");
    assert.equal(called, false);
    row.props.onPress();
    assert.equal(called, true);
  }
});
