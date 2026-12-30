import assert from "node:assert/strict";
import { test } from "node:test";
import { assignCast, deskMembers, spriteCount } from "../client/office-cast.ts";

const person = id => ({ id, active: false });
const team = (id, ...workers) => ({ id, active: true, workers: workers.map(person) });
const teams = Array.from({ length: 10 }, (_, i) => team(String(i), i + "-a", i + "-b"));

test("seat real people once per desk, preserving the lead, idle workers and assignment order", () => {
  const desk = team("lead", "lead", "z", "a", "z");
  desk.workers.unshift({ ...person("pending"), unavailable: "unassigned" }, { ...person("gone"), unavailable: "missing" });
  assert.deepEqual(deskMembers(desk), [{ id: "lead", active: true }, person("z"), person("a")]);
  assert.equal(deskMembers(team("solo")).length, 1);
  assert.deepEqual([...assignCast([desk, team("a", "lead")]).keys()], ["a", "lead", "z"]);
  assert.equal(assignCast([]).size, 0);
});

test("ten teams use 30 distinct sprites regardless of roster order or activity", () => {
  const cast = assignCast(teams);
  assert.equal(new Set(cast.values()).size, 30);
  assert([...cast.values()].every(index => index >= 0 && index < spriteCount));
  const reordered = [...teams].reverse().map(t => ({ ...t, active: false, workers: [...t.workers].reverse() }));
  assert.deepEqual(assignCast(reordered), cast);
});

test("50 members fill indices 0–49 before the 51st gets the first accessory", () => {
  assert.equal(spriteCount, 50);
  const full = [...teams, ...Array.from({ length: 20 }, (_, i) => team("guest-" + i))];
  const cast = assignCast(full);
  assert.deepEqual([...cast.values()].sort((a,b) => a-b), Array.from({ length: 50 }, (_, i) => i));
  const overflow = assignCast([team("extra"), ...full], cast);
  assert.equal(overflow.get("extra"), 50);
  for (const [id, index] of cast) assert.equal(overflow.get(id), index);
});

test("asynchronous additions keep previous assignments even when preferred sprites collide", () => {
  let previous = new Map();
  for (let i = 1; i <= teams.length; i++) {
    const next = assignCast(teams.slice(-i), previous);
    assert.equal(previous.size, (i-1)*3);
    for (const [id, index] of previous) assert.equal(next.get(id), index);
    previous = next;
  }
});

test("overflow uses distinct accessory slots and releases them when the room shrinks", () => {
  const base = assignCast(teams);
  const extras = team("more", ...Array.from({ length: 39 }, (_, i) => "guest-" + i));
  const large = assignCast([...teams, extras], base);
  for (const [id, index] of base) assert.equal(large.get(id), index);
  assert.equal(new Set(large.values()).size, 70);
  assert.equal(Math.max(...large.values()), 69);
  assert.deepEqual(assignCast([extras, ...teams], large), large);
  const small = assignCast([...teams.slice(1), team("more")], large);
  assert.equal(new Set(small.values()).size, 28);
  assert(Math.max(...small.values()) < spriteCount);
});
