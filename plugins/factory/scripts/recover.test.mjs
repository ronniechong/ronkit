import assert from "node:assert/strict";
import { test } from "node:test";
import { recover } from "./recover.mjs";
import { REASONS, STEPS, checkTasks } from "./shapes.mjs";

const V1 = "a".repeat(40), V2 = "b".repeat(40), FILES = ["src/a.js", "src/b.js"];
const STATUSES = Object.keys(STEPS), WORKING = ["Building", "Review"];
const PR = (state, version = V1) => ({ state, version, files: FILES });
const FINDING = { id: 1, role: "code", level: "must_fix", text: "Fix it", file: null, state: "open" };

const task = (number, more = {}) => ({
  number, type: "bug", areas: ["web"], size: "M", risk: "high", wave: 2, blockedBy: [], status: "Ready", step: "waiting",
  stopped: false, attempt: 2, round: 3, checkFixes: 1, lastTry: true, agentRuns: 4, version: V2, files: ["old.js"], findings: [FINDING], ...more
});
const fresh = (number, more = {}) => task(number, { attempt: 4, round: 1, checkFixes: 0, lastTry: false, agentRuns: 0, version: null, files: [], findings: [], ...more });
const seen = (number, more = {}) => ({
  number, type: "bug", areas: ["web"], size: "M", risk: "high", wave: 2, blockedBy: [], status: "Ready", stopped: false, reason: null,
  inMilestoneBranch: false, pullRequest: null, lastAttempt: 3, newComments: [], ...more
});

const deepFreeze = value => {
  if (value !== null && typeof value === "object") Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
};
const run = (saved, found) => recover(deepFreeze({ saved, found }));
const one = (saved, more) => {
  const result = run(saved === null ? [] : [saved], [seen(1, more)]);
  return { ...result, task: result.tasks[0] };
};
const correction = (rules, status, step) => [{ task: 1, rules, status, step }];

test("a change in the branch sends any unfinished task to verify", () => {
  for (const [status, step] of [["Backlog", "waiting"], ["Ready", "waiting"], ["Building", "fix"], ["Review", "gate"]]) {
    const r = one(task(1, { status, step }), { status: "Ready", inMilestoneBranch: true });
    assert.deepEqual(r.task, task(1, { status: "Review", step: "verify" }), status);
    assert.deepEqual(r.corrections, correction(["in_branch"], "Review", "verify"), status);
  }
});

test("a change in the branch wins over an owner comment and drops the reason", () => {
  const saved = task(1, { status: "Needs you", step: "question", reason: "Costs money" });
  const r = one(saved, { status: "Needs you", reason: "Costs money", inMilestoneBranch: true, newComments: ["owner"] });
  assert.deepEqual(r.task, task(1, { status: "Review", step: "verify" }));
});

test("a task already at verify is left alone and listed to repeat", () => {
  const saved = task(1, { status: "Review", step: "verify" });
  const r = one(saved, { status: "Review", inMilestoneBranch: true });
  assert.deepEqual([r.tasks, r.corrections, r.repeat], [[saved], [], [1]]);
});

test("a done task stays as it is", () => {
  for (const step of ["merged", "cancelled"]) {
    const saved = task(1, { status: "Done", step });
    const r = one(saved, { status: "Ready", inMilestoneBranch: true });
    assert.deepEqual([r.tasks, r.corrections], [[saved], []], step);
  }
});

test("lost data with the change in the branch goes to verify with the merged pull request", () => {
  for (const status of ["Backlog", "Ready", "Building", "Review", "Needs you"]) {
    const r = one(null, { status, reason: "Costs money", inMilestoneBranch: true, pullRequest: PR("merged") });
    assert.deepEqual(r.task, fresh(1, { status: "Review", step: "verify", version: V1, files: FILES }), status);
    assert.ok(r.corrections[0].rules.includes("in_branch"), status);
  }
});

test("saved data that is intact wins over the board's status", () => {
  for (const status of WORKING) for (const step of STEPS[status]) for (const board of ["Backlog", "Ready", "Building", "Needs you"]) {
    const saved = task(1, { status, step });
    const r = one(saved, { status: board });
    assert.deepEqual([r.tasks, r.corrections, r.repeat], [[saved], [], [1]], `${status} ${step} ${board}`);
  }
});

test("lost data with an open pull request goes back to check", () => {
  for (const status of WORKING) {
    const r = one(null, { status, pullRequest: PR("open", V1) });
    assert.deepEqual(r.task, fresh(1, { status: "Building", step: "check", version: V1, files: FILES }), status);
    assert.deepEqual(r.corrections, correction(["data_lost"], "Building", "check"), status);
  }
});

test("lost data without an open pull request goes back to ready", () => {
  for (const status of WORKING) for (const pullRequest of [null, PR("merged"), PR("closed")]) {
    const r = one(null, { status, pullRequest });
    assert.deepEqual(r.task, fresh(1), `${status} ${pullRequest?.state}`);
    assert.deepEqual(r.corrections, correction(["data_lost"], "Ready", "waiting"), status);
  }
});

test("a stopped task on the board stays stopped, and a stop in the saved data stays", () => {
  for (const [status, step] of [["Building", "fix"], ["Review", "gate"]]) {
    const r = one(task(1, { status, step }), { status, stopped: true });
    assert.deepEqual(r.task, task(1, { status, step, stopped: true }), step);
    assert.deepEqual([r.corrections, r.repeat], [correction(["stopped"], status, step), [1]], step);
    const kept = task(1, { status, step, stopped: true });
    assert.deepEqual(one(kept, { status, stopped: false }).tasks, [kept], step);
  }
});

test("lost data on a stopped task keeps it stopped", () => {
  const open = one(null, { status: "Review", stopped: true, pullRequest: PR("open") });
  assert.deepEqual(open.task, fresh(1, { status: "Building", step: "check", stopped: true, version: V1, files: FILES }));
  assert.deepEqual(one(null, { status: "Building", stopped: true }).task, fresh(1, { status: "Building", step: "build", stopped: true }));
  assert.deepEqual(one(null, { status: "Review", stopped: true, pullRequest: PR("merged") }).task, fresh(1, { status: "Building", step: "build", stopped: true }));
});

test("stopped is only kept in building and review", () => {
  for (const status of ["Backlog", "Ready", "Needs you", "Done"]) {
    assert.equal(one(null, { status, stopped: true }).task.stopped, false, `lost ${status}`);
  }
  const saved = task(1);
  assert.deepEqual(one(saved, { status: "Ready", stopped: true }).tasks, [saved]);
});

test("an owner comment sends a task that needs you back to ready with a new attempt", () => {
  const saved = task(1, { status: "Needs you", step: "question", reason: "Costs money" });
  for (const newComments of [["owner"], ["factory", "owner", "unsure"]]) {
    const r = one(saved, { status: "Needs you", reason: "Costs money", newComments });
    assert.deepEqual(r.task, task(1, { status: "Ready", step: "waiting", attempt: 3, round: 1, checkFixes: 0, lastTry: false, agentRuns: 0 }));
    assert.deepEqual(r.corrections, correction(["answered"], "Ready", "waiting"));
  }
  const lost = one(null, { status: "Needs you", reason: "Costs money", newComments: ["owner"] });
  assert.deepEqual({ ...lost.task, attempt: 0 }, fresh(1, { attempt: 0 }));
  assert.ok(lost.task.attempt > 3);
  assert.deepEqual(lost.corrections, correction(["data_lost", "answered"], "Ready", "waiting"));
});

test("other comments, or none, leave a task in needs you", () => {
  const saved = task(1, { status: "Needs you", step: "question", reason: "Costs money" });
  for (const newComments of [[], ["factory"], ["unsure", "factory"]]) {
    const r = one(saved, { status: "Needs you", newComments });
    assert.deepEqual([r.tasks, r.corrections], [[saved], []], String(newComments));
  }
});

test("an owner comment on a task in another status changes nothing", () => {
  for (const status of ["Backlog", "Ready", "Building", "Review"]) {
    const saved = task(1, { status, step: STEPS[status][0] });
    const r = one(saved, { status: "Needs you", newComments: ["owner"] });
    assert.deepEqual([r.tasks, r.corrections.map(c => c.rules)], [[saved], []], status);
  }
});

test("lost data keeps backlog and ready", () => {
  for (const status of ["Backlog", "Ready"]) assert.deepEqual(one(null, { status }).task, fresh(1, { status }), status);
});

test("lost data keeps the reason of a task that needs you", () => {
  for (const reason of ["Costs money", "Agents are stuck"]) {
    assert.deepEqual(one(null, { status: "Needs you", reason }).task, fresh(1, { status: "Needs you", step: "question", reason }), reason);
  }
  const merge = one(null, { status: "Needs you", reason: "Ready for you to merge" });
  assert.deepEqual(merge.task, fresh(1, { status: "Needs you", step: "ready_to_merge", reason: "Ready for you to merge" }));
  for (const reason of [null, "Made up reason"]) {
    assert.deepEqual(one(null, { status: "Needs you", reason }).task, fresh(1, { status: "Needs you", step: "question", reason: "Agents are stuck" }), String(reason));
  }
});

test("lost data on a done task gives merged only when the change is in the branch", () => {
  assert.deepEqual(one(null, { status: "Done" }).task, fresh(1, { status: "Done", step: "cancelled" }));
  assert.deepEqual(one(null, { status: "Done", pullRequest: PR("merged") }).task, fresh(1, { status: "Done", step: "cancelled" }));
  const inBranch = one(null, { status: "Done", inMilestoneBranch: true, pullRequest: PR("merged") });
  assert.deepEqual(inBranch.task, fresh(1, { status: "Done", step: "merged", version: V1, files: FILES }));
});

test("damaged saved data counts as lost, for that task only", () => {
  const good = task(2, { status: "Building", step: "fix" });
  const board = [seen(1, { status: "Building" }), seen(2, { status: "Building" })];
  for (const bad of [{ ...task(1, { status: "Building", step: "fix" }), round: 0 }, { ...task(1, { status: "Building", step: "fix" }), extra: true }]) {
    assert.deepEqual(run([bad, good], board).tasks, [fresh(1), good]);
  }
  for (const saved of [null, "nothing", { 1: good }]) assert.deepEqual(run(saved, [board[0]]).tasks, [fresh(1)], String(saved));
});

test("only an unchanged action is repeated", () => {
  const saved = [task(1, { status: "Review", step: "merge" }), task(2), task(3, { status: "Needs you", step: "question", reason: "Costs money" }),
    task(4, { status: "Done", step: "merged" }), task(5, { status: "Building", step: "build" })];
  const found = [seen(1, { inMilestoneBranch: true }), seen(2), seen(3), seen(4), seen(5), seen(6, { status: "Building", pullRequest: PR("open") })];
  assert.deepEqual(run(saved, found).repeat, [5]);
});

test("saved tasks the board does not show are kept unchanged", () => {
  const hidden = task(9, { status: "Building", step: "check" });
  const r = run([task(1), hidden], [seen(1)]);
  assert.deepEqual([r.tasks, r.corrections], [[task(1), hidden], []]);
});

const random = seed => () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;

const randomCase = seed => {
  const next = random(seed), pick = list => list[Math.floor(next() * list.length)], chance = p => next() < p;
  const saved = [], found = [], merged = new Set();
  for (let n = 1, count = 1 + Math.floor(next() * 5); n <= count; n++) {
    const status = pick(STATUSES), kind = pick(["intact", "lost", "damaged"]);
    const mine = task(n, { status, step: pick(STEPS[status]), stopped: WORKING.includes(status) && chance(0.4), ...(status === "Needs you" && { reason: pick(REASONS) }) });
    if (kind === "intact") saved.push(mine);
    if (kind === "intact" && mine.step === "merged") merged.add(n);
    if (kind === "damaged") saved.push(chance(0.5) ? { ...mine, round: 0 } : { ...mine, extra: true });
    found.push(seen(n, {
      status: chance(0.6) ? status : pick(STATUSES), stopped: chance(0.3), reason: pick([null, "Made up reason", ...REASONS]),
      inMilestoneBranch: chance(0.3), pullRequest: pick([null, PR("open"), PR("merged"), PR("closed")]),
      lastAttempt: Math.floor(next() * 4), newComments: ["owner", "factory", "unsure"].filter(() => chance(0.4))
    }));
  }
  if (chance(0.3)) saved.push(task(99, { status: "Building", step: "build" }));
  const lostAll = chance(0.05);
  return { saved: lostAll ? null : saved, found, merged: lostAll ? new Set() : merged };
};

test("running twice changes nothing more, over generated states", () => {
  for (let seed = 1; seed <= 400; seed++) {
    const { saved, found, merged } = randomCase(seed), at = `seed ${seed}`, before = structuredClone({ saved, found });
    const first = run(saved, found);
    assert.deepEqual({ saved, found }, before, `${at} input changed`);
    assert.deepEqual(checkTasks(first.tasks), [], at);
    for (const t of first.tasks.filter(t => t.step === "merged")) {
      const f = found.find(f => f.number === t.number);
      assert.ok(merged.has(t.number) || (f?.status === "Done" && f.inMilestoneBranch), `${at} task ${t.number} became merged`);
    }
    const written = found.map(f => {
      const t = first.tasks.find(t => t.number === f.number);
      return { ...f, status: t.status, stopped: t.stopped, reason: t.reason ?? null };
    });
    const second = run(first.tasks, written);
    assert.deepEqual(second.corrections, [], at);
    assert.deepEqual(second.tasks, first.tasks, at);
  }
});
