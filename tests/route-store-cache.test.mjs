import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { RouteStore } from "../server/route-store.ts";

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "route-cache-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function create(store, title) {
  return store.createThing("W", {
    title, goal: "goal",
    acceptanceCriteria: [{ id: "c", kind: "manual", text: "check" }],
    steps: [{ id: "a", title: "step", handoff: "result" }],
  });
}

// Pause only the first snapshot so the writer can finish its own cold read.
async function delayedRead(store) {
  const ready = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const read = store.readBook.bind(store);
  store.readBook = async (id) => {
    store.readBook = read;
    const snapshot = await read(id);
    ready.resolve();
    await gate.promise;
    return snapshot;
  };
  const pending = store.getBook("W");
  await Promise.race([ready.promise, pending]);
  return { pending, release: gate.resolve };
}

async function pendingReview(seed) {
  await create(seed, "first");
  await seed.stepAction("W", { stepId: "a", action: "complete", summary: "done" });
  const { thing } = await seed.submitReview("W", {
    criteriaResults: [{ id: "c", passed: true, evidence: "result" }],
    report: { summary: "ready" },
  });
  assert.equal(thing.reviewStatus, "pending");
  return { thingId: thing.id, reviewId: thing.reviewId, approved: false, comment: "fix" };
}

test("late cold read cannot undo a rejection or lose it on the next write", async (t) => {
  const dir = await fixture(t);
  const verdict = await pendingReview(new RouteStore(dir));
  const store = new RouteStore(dir);
  const slow = await delayedRead(store);
  const rejected = await store.reviewThing("W", verdict);
  slow.release();
  assert.equal(await slow.pending, rejected);
  assert.equal(await store.getBook("W"), rejected);
  await assert.rejects(store.reviewThing("W", verdict), /pending/);
  await create(store, "second");
  const disk = await new RouteStore(dir).getBook("W");
  assert.equal(disk.revision, rejected.revision + 1);
  assert.equal(disk.things[0].reviewStatus, "rejected");
  assert.equal(disk.things[0].failureReason, "fix");
  assert.equal(disk.things[1].title, "second");
});

test("late ENOENT cannot erase the first write", async (t) => {
  const dir = await fixture(t);
  const store = new RouteStore(dir);
  const slow = await delayedRead(store);
  const { book } = await create(store, "first");
  slow.release();
  assert.equal(await slow.pending, book);
  await create(store, "second");
  const disk = await new RouteStore(dir).getBook("W");
  assert.deepEqual(disk.things.map((thing) => thing.title), ["first", "second"]);
  assert.equal(disk.revision, 2);
});

test("concurrent cold reads share the cached result and only writes notify", async (t) => {
  const dir = await fixture(t);
  const store = new RouteStore(dir);
  const events = [];
  store.subscribe("W", (book) => events.push(book));
  const [a, b] = await Promise.all([store.getBook("W"), store.getBook("W")]);
  assert.equal(a, b);
  assert.equal(a.revision, 0);
  assert.deepEqual(await readdir(dir), []);
  const { book } = await create(store, "first");
  assert.equal(await store.getBook("W"), book);
  assert.deepEqual(events, [book]);
  const cold = new RouteStore(dir);
  const [x, y] = await Promise.all([cold.getBook("W"), cold.getBook("W")]);
  assert.equal(x, y);
  assert.deepEqual(x, book);
});

test("unreadable history blocks writes and can be retried after repair", async (t) => {
  const dir = await fixture(t);
  const file = path.join(dir, "W.json");
  const { book } = await create(new RouteStore(dir), "first");
  const store = new RouteStore(dir);
  await writeFile(file, "{");
  await assert.rejects(store.getBook("W"), SyntaxError);
  await assert.rejects(create(store, "blocked"), SyntaxError);
  assert.equal(await readFile(file, "utf8"), "{");
  await writeFile(file, JSON.stringify(book));
  assert.deepEqual(await store.getBook("W"), book);
  assert.equal((await create(store, "second")).book.revision, 2);
});

test("a warm reviewer preserves another store's edits and only one verdict commits", async (t) => {
  const dir = await fixture(t);
  const first = new RouteStore(dir);
  const second = new RouteStore(dir);
  const verdict = await pendingReview(first);
  const { thing } = await create(second, "other");
  const { book } = await second.closeThing("W", { thingId: thing.id, reason: "paused" });
  const results = await Promise.allSettled([first.reviewThing("W", verdict), second.reviewThing("W", verdict)]);
  assert.equal(results[0].status, "fulfilled");
  assert.equal(results[1].status, "rejected");
  assert.match(results[1].reason.message, /pending/);
  const disk = await new RouteStore(dir).getBook("W");
  assert.equal(disk.revision, book.revision + 1);
  assert.equal(disk.things[0].failureReason, "fix");
  assert.equal(disk.things[1].closeReason, "paused");
  assert.deepEqual(await second.getBook("W"), disk);
});

test("stores serialize same-file writes and refresh a delayed missing-file read", async (t) => {
  const dir = await fixture(t);
  const reader = new RouteStore(dir);
  const slow = await delayedRead(reader);
  const writers = [new RouteStore(dir), new RouteStore(dir + "/.")];
  const titles = Array.from({ length: 8 }, (_, i) => String(i));
  await Promise.all(titles.map((title, i) => create(writers[i % 2], title)));
  slow.release();
  const book = await slow.pending;
  assert.equal(book.revision, titles.length);
  assert.deepEqual(book.things.map((thing) => thing.title), titles);
  assert.deepEqual(await writers[0].getBook("W"), book);
  assert.deepEqual(await new RouteStore(dir).getBook("W"), book);
});

test("foreign lock blocks writes without being removed and retry sees external replacement", async (t) => {
  const dir = await fixture(t);
  const store = new RouteStore(dir);
  await create(store, "original");
  const file = path.join(dir, "W.json");
  const lock = file + ".lock";
  await mkdir(lock);
  await assert.rejects(create(store, "blocked"), { code: "EEXIST", message: /W\.json\.lock.*旧锁.*人工检查/ });
  const external = JSON.parse(await readFile(file, "utf8"));
  external.things[0].title = "external";
  external.revision++;
  await writeFile(file + ".tmp", JSON.stringify(external));
  await rename(file + ".tmp", file);
  await rmdir(lock);
  const { book } = await create(store, "retry");
  assert.equal(book.revision, 3);
  assert.deepEqual(book.things.map((thing) => thing.title), ["external", "retry"]);
  assert.deepEqual(await readdir(dir), ["W.json"]);
});

test("an external replacement during an edit aborts the stale commit and allows retry", async (t) => {
  const dir = await fixture(t);
  const store = new RouteStore(dir);
  const { book } = await create(store, "original");
  const file = path.join(dir, "W.json");
  const external = { ...book, revision: book.revision + 1, focusThingId: null };
  const persist = store.persist.bind(store);
  store.persist = async (...args) => {
    store.persist = persist;
    await writeFile(file + ".tmp", JSON.stringify(external));
    await rename(file + ".tmp", file);
    return persist(...args);
  };
  await assert.rejects(create(store, "stale"), /刷新后重试/);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), external);
  assert.deepEqual(await readdir(dir), ["W.json"]);
  const { book: saved } = await create(store, "retry");
  assert.equal(saved.revision, external.revision + 1);
  assert.deepEqual(saved.things.map((thing) => thing.title), ["original", "retry"]);
});

// Exit inside the critical section, before the store can run its finally block.
function abandonLock(dir) {
  const result = spawnSync(process.execPath, ["-e", `
    import { RouteStore } from ${JSON.stringify(new URL("../server/route-store.ts", import.meta.url).href)};
    await new RouteStore(${JSON.stringify(dir)}).enqueue("W", async () => process.exit(42));
  `], { encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, 42, result.stderr);
}

test("a crashed local owner and a crashed successor can both be recovered", async (t) => {
  const dir = await fixture(t);
  const store = new RouteStore(dir);
  await create(store, "before");
  abandonLock(dir);
  abandonLock(dir);
  const { book } = await create(store, "after");
  assert.deepEqual(book.things.map((thing) => thing.title), ["before", "after"]);
  assert.deepEqual(await readdir(dir), ["W.json"]);
});

test("foreign, malformed and live owners are never reclaimed", async (t) => {
  const dir = await fixture(t);
  const store = new RouteStore(dir);
  const lock = path.join(dir, "W.json.lock");
  abandonLock(dir);
  const [original] = await readdir(lock);
  const [host, pid, token] = original.split(".");
  let marker = original;
  for (const [name, message] of [
    [`other.${pid}.${token}`, /本机/],
    [`${host}.0.${token}`, /持有者信息无效/],
    [`${host}.${process.pid}.${token}`, /仍在运行/],
  ]) {
    await rename(path.join(lock, marker), path.join(lock, name));
    marker = name;
    await assert.rejects(create(store, "blocked"), { code: "EEXIST", message });
    assert.deepEqual(await readdir(lock), [marker]);
  }
  await rename(path.join(lock, marker), path.join(lock, original));
  assert.equal((await create(store, "retry")).book.revision, 1);
});

test("only one process can recover a dead owner while the winner holds the lock", async (t) => {
  const dir = await fixture(t);
  abandonLock(dir);
  const code = `
    import { RouteStore } from ${JSON.stringify(new URL("../server/route-store.ts", import.meta.url).href)};
    const store = new RouteStore(${JSON.stringify(dir)});
    try {
      await store.enqueue("W", async () => {
        console.log("held");
        await new Promise(resolve => process.stdin.once("data", resolve));
      });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      console.log("busy");
    }
  `;
  const contenders = Array.from({ length: 4 }, () => {
    const child = spawn(process.execPath, ["-e", code], { timeout: 5000 });
    const closed = once(child, "close");
    const result = Promise.race([once(child.stdout, "data"), closed]).then(([value]) => String(value).trim());
    return { child, closed, result };
  });
  const results = await Promise.all(contenders.map((entry) => entry.result));
  try {
    assert.deepEqual([...results].sort(), ["busy", "busy", "busy", "held"]);
    await assert.rejects(create(new RouteStore(dir), "blocked"), /仍在运行/);
  } finally {
    contenders.forEach(({ child }, i) => { if (results[i] === "held") child.stdin.end("release"); });
    await Promise.all(contenders.map((entry) => entry.closed));
  }
  assert.deepEqual(await readdir(dir), []);
});
