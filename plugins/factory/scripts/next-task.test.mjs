import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseNext } from "./next-task.mjs";
import { move } from "./moves.mjs";
import { STEPS, checkTasks } from "./shapes.mjs";

const STEP_FOR = { Backlog: "waiting", Ready: "waiting", Building: "build", Review: "review", "Needs you": "question", Done: "merged" };

const task = (number, more = {}) => ({
  number, type: "feature", areas: [], size: "S", risk: "low", wave: 1, blockedBy: [], status: "Ready", step: "waiting",
  stopped: false, attempt: 1, round: 1, checkFixes: 0, lastTry: false, agentRuns: 0, version: null, files: [], findings: [], ...more
});
const ready = (number, more) => task(number, more);
const building = (number, more) => task(number, { status: "Building", step: "build", ...more });
const done = (number, step = "merged") => task(number, { status: "Done", step });
const needsYou = number => task(number, { status: "Needs you", step: "question", reason: "Agents are stuck" });

const deepFreeze = value => {
  if (value !== null && typeof value === "object") Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
};
const choose = (tasks, { parallel = 3, pauseAtNeedsYou = 3, tasksPerRun = 0, paused = false, stopped = null, scope = null, begun = [], undecided = [] } = {}) =>
  chooseNext(deepFreeze({ tasks, settings: { limits: { parallel, pauseAtNeedsYou, tasksPerRun } }, paused, stopped, scope, begun, undecided }));
const causes = held => held.map(h => [h.task, h.cause]);

test("tasks in progress come first, lowest number first, whatever the wave", () => {
  const { order } = choose([ready(1), building(7, { wave: 3 }), task(4, { status: "Review", step: "gate", wave: 2 }), ready(2)]);
  assert.deepEqual(order, [4, 7, 1]);
});

test("a stopped task is left out unless it is merging or verifying", () => {
  const tasks = [building(1, { stopped: true }), task(2, { status: "Review", step: "merge", stopped: true }),
    task(3, { status: "Review", step: "verify", stopped: true }), task(4, { status: "Review", step: "gate", stopped: true })];
  const { order, held } = choose(tasks, { parallel: 5 });
  assert.deepEqual(order, [2, 3]);
  assert.deepEqual(causes(held), [[1, "stopped"], [4, "stopped"]]);
});

test("a ready task marked as stopped does not start", () => {
  const { order, held } = choose([ready(1, { stopped: true }), ready(2)]);
  assert.deepEqual([order, causes(held)], [[2], [[1, "stopped"]]]);
});

test("a stopped task does not use a slot", () => {
  const { order } = choose([building(1, { stopped: true }), ready(2), ready(3)], { parallel: 1 });
  assert.deepEqual(order, [2]);
});

test("tasks in progress carry on when paused, when too many need you, and over the limit", () => {
  const tasks = [building(1), building(2), building(3), needsYou(4), ready(5)];
  assert.deepEqual(choose(tasks, { parallel: 1, pauseAtNeedsYou: 1, paused: true }).order, [1, 2, 3]);
});

test("ready tasks start by wave, then by how many they unblock, then by number", () => {
  const tasks = [ready(10, { wave: 2 }), ready(3, { wave: 2 }), ready(9, { wave: 2 }), ready(8, { wave: 1 }),
    ready(20, { blockedBy: [10] }), ready(21, { blockedBy: [10] }), ready(22, { blockedBy: [9] })];
  assert.deepEqual(choose(tasks, { parallel: 9 }).order, [8, 10, 9, 3]);
});

test("numbers compare as numbers", () => {
  assert.deepEqual(choose([ready(10), ready(9)], { parallel: 9 }).order, [9, 10]);
});

test("unblocking counts indirect tasks once, and nothing cancelled or behind it", () => {
  const firstTwo = (...links) => choose([ready(1), ready(2), ...links], { parallel: 9 }).order.slice(0, 2);
  const after = (number, ...blockedBy) => ready(number, { blockedBy });
  assert.deepEqual(firstTwo(after(3, 1), after(4, 1), after(5, 2), after(6, 5), after(7, 6)), [2, 1], "indirect");
  assert.deepEqual(firstTwo(after(3, 1), after(4, 1), after(5, 1), after(6, 2), after(7, 2), after(8, 6, 7)), [1, 2], "once");
  assert.deepEqual(firstTwo({ ...done(3, "cancelled"), blockedBy: [2] }, after(4, 3)), [1, 2], "cancelled");
});

test("only as many ready tasks start as there are free slots", () => {
  const { order, held } = choose([building(1), ready(2), ready(3), ready(4)], { parallel: 3 });
  assert.deepEqual(order, [1, 2, 3]);
  assert.deepEqual(causes(held), [[4, "no_free_slot"]]);
  const overLimit = [building(1), building(2), ready(3), ready(4), ready(5)];
  assert.deepEqual(choose(overLimit, { parallel: 1 }).order, [1, 2]);
});

test("every cause shows, with only the unmerged direct blockers", () => {
  const tasks = [task(1, { status: "Backlog" }), needsYou(2), building(3, { stopped: true }), done(4), done(5, "cancelled"), building(6),
    ready(7, { blockedBy: [4, 5, 6] }), ready(8, { blockedBy: [7] })];
  const { held } = choose(tasks);
  assert.deepEqual(causes(held), [[1, "not_approved"], [2, "needs_you"], [3, "stopped"], [7, "blocked"], [8, "blocked"]]);
  assert.deepEqual(held.find(h => h.task === 7).blockedBy, [5, 6]);
  assert.deepEqual(held.find(h => h.task === 8).blockedBy, [7]);
});

test("a ready task is held for the first cause that applies", () => {
  const tasks = [needsYou(1), ready(2, { blockedBy: [1] }), ready(3)];
  assert.deepEqual(causes(choose(tasks, { pauseAtNeedsYou: 1, paused: true }).held).slice(1), [[2, "blocked"], [3, "run_paused"]]);
  assert.deepEqual(causes(choose(tasks, { pauseAtNeedsYou: 1 }).held).slice(1), [[2, "blocked"], [3, "too_many_need_you"]]);
  assert.deepEqual(causes(choose([building(1), ready(2)], { parallel: 1, paused: true }).held), [[2, "run_paused"]]);
  assert.deepEqual(causes(choose([building(1), needsYou(3), ready(2)], { parallel: 1, pauseAtNeedsYou: 1 }).held), [[3, "needs_you"], [2, "too_many_need_you"]]);
});

test("anything but false counts as paused", () => {
  for (const paused of [true, undefined, null, 0, "false"]) {
    const settings = { limits: { parallel: 2, pauseAtNeedsYou: 3, tasksPerRun: 0 } };
    const { order, held } = chooseNext(deepFreeze({ tasks: [ready(1)], settings, paused, stopped: null, scope: null, begun: [], undecided: [] }));
    assert.deepEqual([order, causes(held)], [[], [[1, "run_paused"]]], String(paused));
  }
});

test("a stopped run holds everything but a merge and its check", () => {
  const tasks = [building(1), task(2, { status: "Review", step: "gate" }), task(3, { status: "Review", step: "merge" }),
    task(4, { status: "Review", step: "verify" }), ready(5), building(6, { stopped: true }), ready(7, { blockedBy: [1] })];
  for (const stopped of ["after_step", "now"]) {
    const { order, held } = choose(tasks, { parallel: 9, stopped });
    assert.deepEqual(order, [3, 4], stopped);
    assert.deepEqual(causes(held), [[1, "run_stopped"], [2, "run_stopped"], [5, "run_stopped"], [6, "stopped"], [7, "blocked"]], stopped);
  }
});

test("a ready task is held by scope and by the task limit unless it has begun", () => {
  const tasks = [ready(1), ready(2), ready(3), ready(4), building(5)];
  const limits = { parallel: 9, tasksPerRun: 2 };
  const { order, held } = choose(tasks, { ...limits, scope: [2, 3, 4] });
  assert.deepEqual([order, causes(held)], [[5, 2, 3], [[1, "not_in_scope"], [4, "task_limit"]]]);
  const begun = choose(tasks, { ...limits, scope: [2], begun: [1, 5] });
  assert.deepEqual([begun.order, causes(begun.held)], [[5, 1], [[2, "task_limit"], [3, "not_in_scope"], [4, "not_in_scope"]]]);
});

test("the task limit counts before slots do, so tasks it leaves out are not just waiting for a slot", () => {
  const tasks = [ready(1), ready(2), ready(3)];
  assert.deepEqual(causes(choose(tasks, { parallel: 2, tasksPerRun: 1 }).held), [[2, "task_limit"], [3, "task_limit"]]);
  assert.deepEqual(causes(choose(tasks, { parallel: 1, tasksPerRun: 2 }).held), [[2, "no_free_slot"], [3, "task_limit"]]);
  assert.deepEqual(choose(tasks, { parallel: 2, tasksPerRun: 5, begun: [4, 5, 6] }).order, [1, 2]);
});

test("the cause of a ready task is the first of: run stopped, scope, task limit, paused, too many waiting", () => {
  const tasks = [needsYou(2), ready(1)];
  const state = { stopped: "now", scope: [9], begun: [8], tasksPerRun: 1, paused: true, pauseAtNeedsYou: 1 };
  const changes = [{}, { stopped: null }, { scope: null }, { begun: [] }, { paused: false }];
  const found = changes.map((_, i) => choose(tasks, Object.assign({}, state, ...changes.slice(0, i + 1))).held.find(h => h.task === 1).cause);
  assert.deepEqual(found, ["run_stopped", "not_in_scope", "task_limit", "run_paused", "too_many_need_you"]);
});

test("a task whose check after the merge is undecided waits, and the others carry on", () => {
  const verify = number => task(number, { status: "Review", step: "verify" });
  const tasks = [verify(1), verify(2), building(3), ready(4)];
  const { order, held } = choose(tasks, { paused: true, undecided: [1, 3] });
  assert.deepEqual(order, [2, 3]);
  assert.deepEqual(causes(held), [[1, "merge_undecided"], [4, "run_paused"]]);
});

test("the answer ignores input order, leaves input alone, and leaves out Done tasks", () => {
  const tasks = [ready(5, { wave: 2 }), building(2), done(1), needsYou(4), ready(3, { blockedBy: [2] }), task(6, { status: "Backlog" }), ready(7)];
  const a = choose(tasks, { parallel: 2 });
  const b = choose([...tasks].reverse(), { parallel: 2 });
  assert.deepEqual(b.order, a.order);
  const sorted = held => causes(held).sort((x, y) => x[0] - y[0]);
  assert.deepEqual(sorted(b.held), sorted(a.held));
  assert.deepEqual(causes(a.held).map(([n]) => n), [5, 4, 3, 6]);
  assert.ok(![...a.order, ...a.held.map(h => h.task)].includes(1));
});

const random = seed => () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;

const randomState = seed => {
  const next = random(seed), pick = list => list[Math.floor(next() * list.length)];
  const tasks = Array.from({ length: 2 + Math.floor(next() * 6) }, (_, i) => {
    const status = pick(Object.keys(STEPS)), step = pick(STEPS[status]);
    const lower = Array.from({ length: i }, (_, n) => n + 1).filter(() => next() < 0.35);
    const reason = status === "Needs you" ? { reason: "Agents are stuck" } : {};
    return task(i + 1, { ...reason, status, step, wave: 1 + Math.floor(next() * 3), blockedBy: lower, stopped: ["Ready", "Building", "Review"].includes(status) && next() < 0.3 });
  });
  const limits = { parallel: 1 + Math.floor(next() * 3), pauseAtNeedsYou: 1 + Math.floor(next() * 3), tasksPerRun: pick([0, 1, 2, 3, 4]) };
  const numbers = tasks.map(t => t.number), some = chance => numbers.filter(() => next() < chance);
  const undecided = tasks.filter(t => t.step === "verify" && next() < 0.5).map(t => t.number);
  // An undecided task always pauses the run.
  return {
    tasks, settings: { limits }, paused: undecided.length > 0 || next() < 0.1, undecided,
    stopped: pick([null, null, null, null, null, "after_step", "now"]), scope: next() < 0.7 ? null : numbers.filter(() => next() < 0.6), begun: some(0.15)
  };
};

test("starting agrees with the moves over generated states", () => {
  for (let seed = 1; seed <= 2000; seed++) {
    const state = deepFreeze(randomState(seed)), at = `seed ${seed}`;
    assert.deepEqual(checkTasks(state.tasks), [], at);
    const { order, held } = chooseNext(state);
    const working = state.tasks.filter(t => ["Building", "Review"].includes(t.status) && (!t.stopped || ["merge", "verify"].includes(t.step)));
    const slotFree = working.length < state.settings.limits.parallel;
    const { tasksPerRun } = state.settings.limits, room = tasksPerRun === 0 ? Infinity : Math.max(0, tasksPerRun - state.begun.length);
    for (const t of state.tasks.filter(t => t.status === "Ready")) {
      const startable = !move(state, { task: t.number, name: "start", by: "program" }).problems;
      const heldFor = held.find(h => h.task === t.number)?.cause;
      // Held for the limit only because other tasks take the room that is left: the move still allows it, if a slot is free.
      const mayStart = order.includes(t.number) || (heldFor === "no_free_slot" && slotFree) || (heldFor === "task_limit" && room > 0 && slotFree);
      assert.equal(mayStart, startable, `${at} task ${t.number}`);
    }
    for (const t of state.tasks.filter(t => t.status !== "Done")) {
      const places = (order.includes(t.number) ? 1 : 0) + held.filter(h => h.task === t.number).length;
      assert.equal(places, 1, `${at} task ${t.number}`);
    }
  }
});
