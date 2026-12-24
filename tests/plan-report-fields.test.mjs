import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { z } from "zod";
import { buildLeaderSystemPrompt, createPlanAgentTools } from "../server/plan-agent-tools.ts";
import { RouteStore } from "../server/route-store.ts";
import { routeBookSchema } from "../shared/route-contracts.ts";

const rootId = "task-root";
const GIF_1X1 = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "plan-report-fields-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new RouteStore(directory);
  const tools = new Map(createPlanAgentTools(store).map((tool) => [tool.name, tool]));
  const context = {
    agent: { id: "leader", workspaceId: "child-workspace" },
    paseo: {
      workspaces: {
        async list() {
          return {
            entries: [
              { id: rootId },
              { id: "child-workspace", parentWorkspaceId: rootId },
            ],
          };
        },
      },
    },
    signal: new AbortController().signal,
  };
  const invoke = async (name, input) => {
    const tool = tools.get(name);
    assert.ok(tool, `tool ${name} should exist`);
    return tool.execute(tool.input.parse(input), context);
  };
  const makeImage = async (name) => {
    const filePath = path.join(directory, name);
    await writeFile(filePath, GIF_1X1);
    return filePath;
  };
  /** A thing whose single step has no acceptance points of its own, completed, ready to submit. */
  const readyThing = async (extra = {}) => {
    const created = await invoke("task_map_create", {
      title: "待提审",
      goal: "准备好提审",
      acceptanceCriteria: [{ id: "c1", text: "Auto check" }],
      steps: [{ id: "s1", title: "做完", handoff: "成品" }],
      ...extra,
    });
    assert.notEqual(created.isError, true, created.text);
    const done = await invoke("task_map_step", { stepId: "s1", action: "complete", summary: "完成" });
    assert.notEqual(done.isError, true, done.text);
    assert.equal(done.structuredContent.status, "done");
    return created.structuredContent.thingId;
  };
  const reload = async () => (await new RouteStore(directory).getBook(rootId));
  return { directory, store, tools, invoke, makeImage, readyThing, reload };
}

test("a persisted route book missing optional fields parses and loads with defaults", async (t) => {
  const { directory } = await fixture(t);
  const ts = "2026-01-01T00:00:00.000Z";
  const sparseBook = {
    taskRootWorkspaceId: rootId,
    updatedAt: ts,
    things: [
      {
        id: "t1",
        title: "Old thing",
        createdAt: ts,
        updatedAt: ts,
        acceptanceCriteria: [{ id: "c1", text: "Tests pass" }],
        steps: [
          {
            id: "s1",
            title: "Step",
            acceptanceCriteria: [{ id: "sc1", text: "Step ok", passed: true, evidence: "ok" }],
            verification: { screenshots: [{ path: "/tmp/old-step.png" }] },
          },
        ],
        preview: { summary: "Old preview", screenshots: [{ path: "/tmp/old-preview.png", caption: "Old cap" }] },
        report: { summary: "Old report", screenshots: [{ path: "/tmp/old-report.png", caption: "Report cap" }] },
      },
    ],
  };

  const assertDefaults = (book) => {
    assert.equal(book.revision, 0);
    const [thing] = book.things;
    assert.equal(thing.goal, "");
    assert.equal(thing.reviewStatus, "none");
    assert.deepEqual(thing.decisions, []);
    assert.equal(thing.acceptanceCriteria[0].description, "");
    assert.deepEqual(thing.acceptanceCriteria[0].howToVerify, []);
    assert.equal(thing.preview.leftovers, undefined);
    assert.deepEqual(thing.preview.screenshots[0].criterionIds, []);
    assert.equal(thing.preview.screenshots[0].focus, null);
    assert.equal(thing.report.leftovers, undefined);
    assert.deepEqual(thing.report.screenshots[0].criterionIds, []);
    assert.equal(thing.report.screenshots[0].focus, null);
    const [step] = thing.steps;
    assert.equal(step.handoff, "");
    assert.equal(step.status, "todo");
    assert.deepEqual(step.assignments, []);
    assert.equal(step.waitingOnUser, null);
    assert.equal(step.verification.leftovers, undefined);
    assert.deepEqual(step.verification.screenshots[0].criterionIds, []);
    assert.equal(step.verification.screenshots[0].focus, null);
  };

  assertDefaults(routeBookSchema.parse(sparseBook));

  await writeFile(path.join(directory, `${rootId}.json`), JSON.stringify(sparseBook));
  assertDefaults(await new RouteStore(directory).getBook(rootId));
});

test("new fields round-trip across create, plan, step complete, submit_review, and reload", async (t) => {
  const { invoke, makeImage, reload } = await fixture(t);
  const previewShot = await makeImage("preview.gif");
  const stepShot = await makeImage("step.gif");
  const reportShot = await makeImage("report.gif");

  const created = await invoke("task_map_create", {
    title: "验收报告升级",
    goal: "让验收者 5 秒看懂结论",
    method: "- 新增结构化字段\n- 归一化 focus\n\n明确不做：不做截图标注编辑器。",
    preview: {
      summary: "新版详情页预览",
      screenshots: [
        {
          path: previewShot,
          caption: "结论条预览",
          criterionIds: ["c1", "c2"],
          focus: { x: 0.1, y: 0.2, w: 0.5, h: 0.3 },
        },
      ],
    },
    acceptanceCriteria: [
      { id: "c1", text: "单测全部通过", kind: "auto", description: "确保契约与服务端归一化逻辑全部覆盖并通过。" },
      {
        id: "c2",
        text: "人工核对视觉层级",
        kind: "manual",
        description: "确认顶部结论条在宽窄栏下都清晰可读。",
        howToVerify: ["打开节点详情页", "查看顶部结论条", "切换到窄栏检查无溢出"],
      },
    ],
    steps: [
      {
        id: "s1",
        title: "契约实现",
        handoff: "通过测试的契约",
        acceptanceCriteria: [
          { id: "sc1", text: "契约测试通过", description: "验证新字段解析与归一化。", howToVerify: ["运行 bun test"] },
        ],
      },
    ],
  });
  assert.notEqual(created.isError, true, created.text);
  assert.equal(created.structuredContent.warnings, undefined);
  const thingId = created.structuredContent.thingId;

  // plan keeps existing criterion description/howToVerify when omitted and updates when provided
  const planned = await invoke("task_map_plan", {
    thingId,
    acceptanceCriteria: [
      { id: "c1", text: "单测全部通过", kind: "auto" },
      { id: "c2", text: "人工核对视觉层级", kind: "manual", description: "更新后的大白话说明", howToVerify: ["打开详情页", "核对结论条"] },
    ],
  });
  assert.notEqual(planned.isError, true, planned.text);

  const stepDone = await invoke("task_map_step", {
    thingId,
    stepId: "s1",
    action: "complete",
    summary: "路径验证完成",
    criteriaResults: [{ id: "sc1", passed: true, evidence: "bun test passed" }],
    screenshots: [
      { path: stepShot, caption: "路径截图", criterionIds: ["sc1"], focus: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } },
    ],
    leftovers: ["旧数据前端兜底由前端路径负责"],
  });
  assert.notEqual(stepDone.isError, true, stepDone.text);
  assert.equal(stepDone.structuredContent.status, "done");
  assert.doesNotMatch(stepDone.text, /警告：/);

  const submitted = await invoke("task_map_submit_review", {
    thingId,
    criteriaResults: [
      { id: "c1", passed: true, evidence: "All tests pass" },
      { id: "c2", passed: false, evidence: "See report screenshot" },
    ],
    report: {
      summary: "核心契约与归一化已就绪",
      screenshots: [
        { path: reportShot, caption: "验收截图", criterionIds: ["c1", "c2"], focus: { x: 0.05, y: 0.1, w: 0.4, h: 0.4 } },
      ],
      leftovers: ["暗色主题微调留待下一迭代"],
    },
  });
  assert.notEqual(submitted.isError, true, submitted.text);
  assert.equal(submitted.structuredContent.warnings, undefined);

  const thing = (await reload()).things.find((entry) => entry.id === thingId);
  const step = thing.steps[0];
  assert.equal(step.acceptanceCriteria[0].description, "验证新字段解析与归一化。");
  assert.deepEqual(step.acceptanceCriteria[0].howToVerify, ["运行 bun test"]);
  assert.deepEqual(step.verification.leftovers, ["旧数据前端兜底由前端路径负责"]);
  assert.deepEqual(step.verification.screenshots[0].criterionIds, ["sc1"]);
  assert.deepEqual(step.verification.screenshots[0].focus, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 });

  assert.equal(thing.reviewStatus, "pending");
  assert.equal(thing.acceptanceCriteria[0].description, "确保契约与服务端归一化逻辑全部覆盖并通过。");
  assert.deepEqual(thing.acceptanceCriteria[0].howToVerify, []);
  assert.equal(thing.acceptanceCriteria[1].description, "更新后的大白话说明");
  assert.deepEqual(thing.acceptanceCriteria[1].howToVerify, ["打开详情页", "核对结论条"]);
  assert.deepEqual(thing.preview.screenshots[0].criterionIds, ["c1", "c2"]);
  assert.deepEqual(thing.preview.screenshots[0].focus, { x: 0.1, y: 0.2, w: 0.5, h: 0.3 });
  assert.deepEqual(thing.report.leftovers, ["暗色主题微调留待下一迭代"]);
  assert.deepEqual(thing.report.screenshots[0].criterionIds, ["c1", "c2"]);
  assert.deepEqual(thing.report.screenshots[0].focus, { x: 0.05, y: 0.1, w: 0.4, h: 0.4 });
});

test("leftovers distinguishes omitted (undefined) from explicit empty array ([]) on reports and steps", async (t) => {
  const { invoke, readyThing, reload } = await fixture(t);
  const thingId = await readyThing();
  const stepLeftovers = async () => (await reload()).things[0].steps[0].verification.leftovers;

  // Step completed without leftovers -> undefined; explicit [] -> []; omitted again keeps the [].
  assert.equal(await stepLeftovers(), undefined);
  await invoke("task_map_step", { thingId, stepId: "s1", action: "complete", summary: "重做", leftovers: [] });
  assert.deepEqual(await stepLeftovers(), []);
  await invoke("task_map_step", { thingId, stepId: "s1", action: "complete", summary: "再做" });
  assert.deepEqual(await stepLeftovers(), []);

  const omitted = await invoke("task_map_submit_review", {
    thingId,
    criteriaResults: [{ id: "c1", passed: true, evidence: "ok" }],
    report: { summary: "No leftovers field passed" },
  });
  assert.notEqual(omitted.isError, true, omitted.text);
  assert.equal((await reload()).things[0].report.leftovers, undefined);

  const explicitEmpty = await invoke("task_map_submit_review", {
    thingId,
    criteriaResults: [{ id: "c1", passed: true, evidence: "ok" }],
    report: { summary: "Explicitly no leftovers", leftovers: [] },
  });
  assert.notEqual(explicitEmpty.isError, true, explicitEmpty.text);
  assert.deepEqual((await reload()).things[0].report.leftovers, []);
});

test("unknown criterionIds are dropped with warnings without hard-failing", async (t) => {
  const { store, invoke, makeImage } = await fixture(t);
  const previewShot = await makeImage("preview-warn.gif");
  const stepShot = await makeImage("step-warn.gif");
  const reportShot = await makeImage("report-warn.gif");

  const created = await invoke("task_map_create", {
    title: "Warning test",
    goal: "Check warning behavior",
    preview: {
      summary: "Preview",
      screenshots: [{ path: previewShot, caption: "预览图", criterionIds: ["c1", "ghost-1", "c1", "ghost-2"] }],
    },
    acceptanceCriteria: [{ id: "c1", text: "Auto check" }],
    steps: [{ id: "s1", title: "Step 1", handoff: "x", acceptanceCriteria: [{ id: "sc1", text: "Step check" }] }],
  });
  assert.notEqual(created.isError, true, created.text);
  assert.ok(Array.isArray(created.structuredContent.warnings));
  assert.equal(created.structuredContent.warnings.length, 1);
  assert.match(created.structuredContent.warnings[0], /ghost-1, ghost-2/);
  assert.match(created.text, /警告：/);

  const completed = await invoke("task_map_step", {
    stepId: "s1",
    action: "complete",
    summary: "Done",
    criteriaResults: [{ id: "sc1", passed: true, evidence: "ok" }],
    screenshots: [{ path: stepShot, caption: "路径图", criterionIds: ["missing-pc", "sc1"] }],
  });
  assert.notEqual(completed.isError, true, completed.text);
  assert.match(completed.text, /警告：[\s\S]*missing-pc/);

  const submitted = await invoke("task_map_submit_review", {
    criteriaResults: [{ id: "c1", passed: true, evidence: "passed" }],
    report: { summary: "Submitted", screenshots: [{ path: reportShot, caption: "报告图", criterionIds: ["no-such-id"] }] },
  });
  assert.notEqual(submitted.isError, true, submitted.text);
  assert.equal(submitted.structuredContent.warnings.length, 1);
  assert.match(submitted.structuredContent.warnings[0], /no-such-id/);

  const thing = (await store.getBook(rootId)).things[0];
  assert.deepEqual(thing.preview.screenshots[0].criterionIds, ["c1"]);
  assert.deepEqual(thing.steps[0].verification.screenshots[0].criterionIds, ["sc1"]);
  assert.deepEqual(thing.report.screenshots[0].criterionIds, []);
});

test("an unknown screenshot file is a hard error for the report", async (t) => {
  const { invoke, readyThing } = await fixture(t);
  await readyThing();
  const missing = await invoke("task_map_submit_review", {
    criteriaResults: [{ id: "c1", passed: true, evidence: "ok" }],
    report: { summary: "s", screenshots: [{ path: "/nonexistent/shot.png", caption: "x" }] },
  });
  assert.equal(missing.isError, true);
  assert.match(missing.text, /截图文件不存在/);
});

test("focus normalization clamps to [0,1], shrinks overflow, and nulls tiny or non-finite values with warnings", async (t) => {
  const { store, invoke, makeImage, readyThing } = await fixture(t);
  const s1 = await makeImage("clamp.gif");
  const s2 = await makeImage("shrink.gif");
  const s3 = await makeImage("tiny.gif");
  const s4 = await makeImage("edge-zero.gif");
  const s5 = await makeImage("non-finite.gif");
  const s6 = await makeImage("boundary-ok.gif");
  const thingId = await readyThing();

  // Via tool: clamp negative, shrink x+w > 1 & y+h > 1, tiny w <= 0.005, x=1 shrinks w to 0, valid boundary
  const submitted = await invoke("task_map_submit_review", {
    criteriaResults: [{ id: "c1", passed: true, evidence: "ok" }],
    report: {
      summary: "Focus checks",
      screenshots: [
        { path: s1, caption: "clamp", focus: { x: -0.2, y: -0.1, w: 0.5, h: 0.4 } },
        { path: s2, caption: "shrink", focus: { x: 0.8, y: 0.75, w: 0.5, h: 0.5 } },
        { path: s3, caption: "tiny", focus: { x: 0.1, y: 0.1, w: 0.005, h: 0.2 } },
        { path: s4, caption: "edge-zero", focus: { x: 1.2, y: 0.2, w: 0.3, h: 0.3 } },
        { path: s6, caption: "boundary-ok", focus: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 } },
      ],
    },
  });
  assert.notEqual(submitted.isError, true, submitted.text);
  assert.equal(submitted.structuredContent.warnings.length, 4);
  assert.match(submitted.text, /警告：/);

  const thing = (await store.getBook(rootId)).things[0];
  const [r1, r2, r3, r4, r6] = thing.report.screenshots;
  assert.deepEqual(r1.focus, { x: 0, y: 0, w: 0.5, h: 0.4 });
  assert.ok(r2.focus);
  assert.equal(r2.focus.x, 0.8);
  assert.equal(r2.focus.y, 0.75);
  assert.ok(Math.abs(r2.focus.w - 0.2) < 1e-12);
  assert.ok(Math.abs(r2.focus.h - 0.25) < 1e-12);
  assert.equal(r3.focus, null);
  assert.equal(r4.focus, null);
  assert.deepEqual(r6.focus, { x: 0.5, y: 0.5, w: 0.5, h: 0.5 });

  // Direct store call with non-finite numbers (NaN / Infinity) -> null + warning
  const { book, gaps, warnings } = await store.submitReview(rootId, {
    thingId,
    criteriaResults: [{ id: "c1", passed: true, evidence: "ok" }],
    report: {
      summary: "Non-finite focus",
      screenshots: [
        { path: s5, caption: "nan-focus", focus: { x: Number.NaN, y: 0.1, w: 0.2, h: 0.2 } },
        { path: s1, caption: "inf-focus", focus: { x: 0.1, y: Number.POSITIVE_INFINITY, w: 0.2, h: 0.2 } },
      ],
    },
  });
  assert.deepEqual(gaps, []);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /非有限数值/);
  assert.match(warnings[1], /非有限数值/);
  assert.equal(book.things[0].report.screenshots[0].focus, null);
  assert.equal(book.things[0].report.screenshots[1].focus, null);
});

function makePngHeader(width, height = 100) {
  const buf = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

test("wide focus warning checks both ratio (w > 0.6) and estimated pixel width (w * imgPxW > 600), with ratio fallback when unreadable", async (t) => {
  const { directory, store, invoke, readyThing } = await fixture(t);
  const narrow400 = path.join(directory, "narrow-400.png");
  const wide1440 = path.join(directory, "wide-1440.png");
  const dpr2880 = path.join(directory, "dpr2-2880.png");
  const unreadable = path.join(directory, "unreadable.png");

  await writeFile(narrow400, makePngHeader(400));
  await writeFile(wide1440, makePngHeader(1440));
  await writeFile(dpr2880, makePngHeader(2880));
  await writeFile(unreadable, Buffer.from("not a valid png header"));
  await readyThing();

  const submitted = await invoke("task_map_submit_review", {
    criteriaResults: [{ id: "c1", passed: true, evidence: "ok" }],
    report: {
      summary: "Wide focus test",
      leftovers: [],
      screenshots: [
        // 400px * 0.865 = 346px <= 600 -> no warning
        { path: narrow400, caption: "窄图400", focus: { x: 0.05, y: 0.1, w: 0.865, h: 0.2 } },
        // 1440px * 0.87 = 1252.8px > 600 and w > 0.6 -> warning
        { path: wide1440, caption: "宽图1440", focus: { x: 0.05, y: 0.1, w: 0.87, h: 0.12 } },
        // 2880px * 0.13 = 374.4px and w <= 0.6 -> no warning
        { path: dpr2880, caption: "高分2880", focus: { x: 0.1, y: 0.1, w: 0.13, h: 0.2 } },
        // unreadable header, w = 0.75 > 0.6 -> fallback to ratio rule -> warning
        { path: unreadable, caption: "无尺寸宽", focus: { x: 0.1, y: 0.1, w: 0.75, h: 0.2 } },
        // unreadable header, w = 0.6 <= 0.6 -> fallback to ratio rule -> no warning
        { path: unreadable, caption: "无尺寸边界", focus: { x: 0.1, y: 0.1, w: 0.6, h: 0.2 } },
      ],
    },
  });
  assert.notEqual(submitted.isError, true, submitted.text);
  assert.equal(submitted.structuredContent.warnings.length, 2);
  assert.match(submitted.structuredContent.warnings[0], /截图「宽图1440」的 focus 宽度占 87%.*element 截图/);
  assert.match(submitted.structuredContent.warnings[1], /截图「无尺寸宽」的 focus 宽度占 75%.*element 截图/);
  assert.doesNotMatch(submitted.text, /窄图400|高分2880|无尺寸边界/);

  const thing = (await store.getBook(rootId)).things[0];
  // Warning never mutates focus values
  assert.deepEqual(thing.report.screenshots[0].focus, { x: 0.05, y: 0.1, w: 0.865, h: 0.2 });
  assert.deepEqual(thing.report.screenshots[1].focus, { x: 0.05, y: 0.1, w: 0.87, h: 0.12 });
  assert.deepEqual(thing.report.screenshots[2].focus, { x: 0.1, y: 0.1, w: 0.13, h: 0.2 });
  assert.deepEqual(thing.report.screenshots[3].focus, { x: 0.1, y: 0.1, w: 0.75, h: 0.2 });
  assert.deepEqual(thing.report.screenshots[4].focus, { x: 0.1, y: 0.1, w: 0.6, h: 0.2 });
});

test("MCP tool JSON schemas expose all report fields and descriptions", async (t) => {
  const { tools } = await fixture(t);
  const focusChecks = (focusProps) => {
    assert.match(focusProps.description, /locator\.boundingBox\(\)/);
    assert.match(focusProps.description, /window\.scrollX/);
    assert.match(focusProps.description, /window\.scrollY/);
    assert.match(focusProps.description, /同一时刻量取/);
    assert.match(focusProps.description, /600 CSS px/);
    assert.match(focusProps.description, /45%/);
    assert.match(focusProps.description, /DPR/);
  };

  const createSchema = z.toJSONSchema(tools.get("task_map_create").input, { io: "input" });
  const createCriterionProps = createSchema.properties.acceptanceCriteria.items.properties;
  assert.match(createCriterionProps.text.description, /大白话短句（20 字以内）/);
  assert.ok(createCriterionProps.description);
  assert.ok(createCriterionProps.howToVerify);
  const previewShotProps = createSchema.properties.preview.properties.screenshots.items.properties;
  assert.ok(previewShotProps.criterionIds);
  assert.ok(previewShotProps.focus);
  focusChecks(previewShotProps.focus);
  assert.match(createSchema.properties.method.description, /明确不做：/);
  // Each route step carries its own acceptance points with the same field docs.
  const stepProps = createSchema.properties.steps.items.properties;
  assert.ok(stepProps.handoff);
  assert.ok(stepProps.assignments);
  assert.ok(stepProps.waitingOnUser);
  assert.ok(stepProps.acceptanceCriteria.items.properties.howToVerify);
  assert.match(stepProps.acceptanceCriteria.items.properties.text.description, /大白话短句（20 字以内）/);

  const planSchema = z.toJSONSchema(tools.get("task_map_plan").input, { io: "input" });
  assert.match(planSchema.properties.method.description, /明确不做：/);
  assert.match(planSchema.properties.acceptanceCriteria.items.properties.text.description, /大白话短句（20 字以内）/);
  assert.ok(planSchema.properties.acceptanceCriteria.items.properties.howToVerify);
  assert.ok(planSchema.properties.replanFrom);

  const stepSchema = z.toJSONSchema(tools.get("task_map_step").input, { io: "input" });
  const stepShotProps = stepSchema.properties.screenshots.items.properties;
  assert.ok(stepShotProps.criterionIds);
  assert.ok(stepShotProps.focus);
  focusChecks(stepShotProps.focus);
  assert.match(stepSchema.properties.screenshots.description, /按验收点分组关联（criterionIds）.*caption 写 15 字内/);
  assert.match(stepShotProps.caption.description, /15 字以内/);
  assert.ok(stepSchema.properties.leftovers);
  assert.match(stepSchema.properties.leftovers.description, /空数组 \[\]/);

  const submitSchema = z.toJSONSchema(tools.get("task_map_submit_review").input, { io: "input" });
  const submitReportProps = submitSchema.properties.report.properties;
  assert.ok(submitReportProps.leftovers);
  assert.ok(submitReportProps.screenshots.items.properties.criterionIds);
  assert.ok(submitReportProps.screenshots.items.properties.focus);
  assert.match(submitReportProps.summary.description, /第一句就是一句话结论/);
  assert.match(submitReportProps.screenshots.description, /按验收点分组关联（criterionIds）.*caption 写 15 字内/);
  assert.match(submitReportProps.screenshots.items.properties.caption.description, /15 字以内/);
  assert.match(submitReportProps.screenshots.items.properties.focus.description, /locator\.boundingBox\(\)/);
  assert.match(submitReportProps.leftovers.description, /必须提供 leftovers/);
  assert.match(submitReportProps.leftovers.description, /空数组 \[\]/);
  const submitDesc = tools.get("task_map_submit_review").description;
  assert.match(submitDesc, /必须提供 report\.leftovers/);
  assert.match(submitDesc, /600 CSS px/);
  assert.match(submitDesc, /按验收点分组关联（criterionIds.*caption 写 15 字内/);
  assert.doesNotMatch(submitDesc, /自动播放|演示/);

  const leaderPrompt = buildLeaderSystemPrompt();
  assert.match(leaderPrompt, /大白话短句，20 字以内/);
  assert.match(leaderPrompt, /按验收点分组关联 criterionIds.*caption 写 15 字内/);
  assert.doesNotMatch(leaderPrompt, /自动播放|演示/);
});
