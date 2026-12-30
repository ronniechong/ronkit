import assert from "node:assert/strict";
import { test } from "node:test";
import { move } from "./moves.mjs";
import { checkTask } from "./shapes.mjs";

const SHA = "a1b2c3d4e5".repeat(4);
const PII = "jo@example.com";
const SETTINGS = {
  review: { maxRounds: 2, maxCheckFixes: 3, lastTry: true }, limits: { parallel: 1, tasksPerRun: 0, pauseAtNeedsYou: 3 },
  merge: { auto: true }, commands: { test: "npm test" }
};
const SENDERS = {
  approve: ["owner"], answered: ["owner"], stop: ["owner"], resume: ["owner"], retry: ["owner"], cancel: ["owner"],
  start: ["program"], review_passed: ["program"], review_failed: ["program"], agent_failed: ["program"], push_stopped: ["program"], breaker_tripped: ["program"],
  checks_passed: ["script"], checks_failed: ["script"], merge_blocked: ["script"], merge_done: ["script"],
  owner_merged: ["script"], verify_passed: ["script"], verify_failed: ["script"],
  built: ["builder"], too_big: ["builder"], gate_safe: ["gatekeeper"], gate_not_yet: ["gatekeeper"], ask: ["builder", "gatekeeper"]
};
const INPUTS = {
  review_passed: { chosen: ["code", "qa"], passed: ["qa", "code", "ui"] }, gate_not_yet: { reasons: ["Tests are thin"] },
  owner_merged: { inMilestoneBranch: true }, verify_failed: { undone: true }, agent_failed: { restarted: false }, breaker_tripped: { rule: "nothing_changed" },
  ask: { reason: "Costs money", ask: "May we spend it?" }
};
const POOL = ["owner", "program", "script", "builder", "gatekeeper", "security_quick", "security", "code", "ui", "qa", "reviewer",
  undefined, null, "", PII, "toString", "__proto__", "constructor"];
const BUILDING = ["build", "check", "fix"], REVIEW = ["review", "gate", "merge", "verify"], NEEDS = ["question", "ready_to_merge"];
const ACTIVE = [["Building", BUILDING], ["Review", REVIEW]];
const ALL = [["Backlog", ["waiting"]], ["Ready", ["waiting"]], ["Done", ["merged", "cancelled"]], ["Needs you", NEEDS], ...ACTIVE]
  .flatMap(([status, steps]) => steps.map(step => [status, step]));
const [AGENT_BUILD, AGENT_REVIEW] = [["Building", ["build", "fix"]], ["Review", ["review", "gate"]]];

const ALLOWED = [
  ["approve", "Backlog", ["waiting"], "Ready/waiting"], ["start", "Ready", ["waiting"], "Building/build"],
  ["built", "Building", ["build", "fix"], "Building/check"], ["checks_passed", "Building", ["check"], "Review/review"],
  ["checks_failed", "Building", ["check"], "Building/fix"], ["push_stopped", "Building", ["check"], "Needs you/question", { reason: "Weakens a protection" }], ["review_passed", "Review", ["review"], "Review/gate"],
  ["review_failed", "Review", ["review"], "Building/fix"], ["gate_safe", "Review", ["gate"], "Review/merge"],
  ["gate_not_yet", "Review", ["gate"], "Building/fix"], ["merge_blocked", "Review", ["merge"], "Building/fix"],
  ["merge_done", "Review", ["merge"], "Review/verify"], ["verify_passed", "Review", ["verify"], "Done/merged"],
  ["verify_failed", "Review", ["verify"], "Building/fix"], ["answered", "Needs you", NEEDS, "Ready/waiting"],
  ["owner_merged", "Building", BUILDING, "Review/verify"], ["owner_merged", "Review", REVIEW, "Review/verify"],
  ["owner_merged", "Needs you", NEEDS, "Review/verify"],
  ["ask", "Building", ["build", "fix"], "Needs you/question", { reason: "Costs money" }],
  ["ask", "Review", ["gate"], "Needs you/question", { by: "gatekeeper", reason: "Costs money" }],
  ["too_big", "Building", ["build", "fix"], "Needs you/question", { reason: "Plan does not cover it" }],
  ...[AGENT_BUILD, AGENT_REVIEW].flatMap(([status, steps]) => [["agent_failed", status, steps, null],
    ["agent_failed", status, steps, "Needs you/question", { input: { restarted: true }, reason: "Agents are stuck" }]]),
  ...[["Building", BUILDING], ["Review", ["review", "gate"]]].map(([status, steps]) => ["breaker_tripped", status, steps, "Building/fix"]),
  ...ACTIVE.flatMap(([status, steps]) => [["stop", status, steps, null, { stopped: true }],
    ["resume", status, steps, null, { task: { stopped: true } }]]),
  ...[["Ready", ["waiting"]], ["Needs you", NEEDS], ["Building", BUILDING], ["Review", ["review", "gate"]]]
    .map(([status, steps]) => ["retry", status, steps, "Ready/waiting"]),
  ...[["Backlog", ["waiting"]], ["Ready", ["waiting"]], ["Needs you", NEEDS], ["Building", BUILDING], ["Review", ["review", "gate"]]]
    .map(([status, steps]) => ["cancel", status, steps, "Done/cancelled"])
];
const CASES = ALLOWED.flatMap(([name, status, steps, to, extra = {}]) =>
  steps.map(step => ({ name, status, step, to: to ?? `${status}/${step}`, ...extra })));

const task = (status, step, more = {}) => ({
  number: 3, type: "feature", areas: ["docs"], size: "S", risk: "low", wave: 1, blockedBy: [2], status, step, stopped: false,
  attempt: 1, round: 1, checkFixes: 0, lastTry: false, agentRuns: 0, version: SHA, files: ["notes.md"],
  findings: [{ id: 1, role: "code", level: "must_fix", text: "Fix it", file: "notes.md", state: "fixed" }],
  ...(status === "Needs you" && { reason: "Costs money" }), ...more
});
const other = (number, status, step, more) => task(status, step, { number, blockedBy: [], ...more });
const dependent = (number, blockedBy, status = "Ready", step = "waiting") => other(number, status, step, { blockedBy });
const settings = (over = {}) => Object.fromEntries(Object.entries(SETTINGS).map(([k, v]) => [k, { ...v, ...over[k] }]));
const world = (tasks, over, paused = false, run = {}) =>
  ({ tasks: [other(2, "Done", "merged"), ...tasks], settings: settings(over), paused, stopped: null, scope: null, begun: [], ...run });
const ev = (name, more) => ({ task: 3, name, by: SENDERS[name][0], ...INPUTS[name], ...more });
const caseEvent = c => ev(c.name, { ...(c.by && { by: c.by }), ...c.input });
const caseState = (c, more) => world([task(c.status, c.step, { ...c.task, ...more })]);
const pick = (t, ...keys) => Object.fromEntries(keys.map(k => [k, t[k]]));
const say = (state, event) => JSON.stringify([event, state.tasks.find(t => t.number === event.task)?.step]);
const deepFreeze = v => { if (v && typeof v === "object") { Object.values(v).forEach(deepFreeze); Object.freeze(v); } return v; };

const ok = (state, event, changed = [3]) => {
  const frozen = deepFreeze(structuredClone(state));
  const out = move(frozen, event);
  assert.equal(out.problems, undefined, `${say(state, event)} refused: ${out.problems}`);
  assert.deepEqual(frozen, state);
  assert.equal(out.tasks.length, state.tasks.length);
  out.tasks.forEach((t, i) => {
    assert.deepEqual(checkTask(t), [], say(state, event));
    assert.equal(t.number, state.tasks[i].number);
    if (!changed.includes(t.number)) assert.deepEqual(t, state.tasks[i], `task ${t.number} changed`);
  });
  return Object.fromEntries(out.tasks.map(t => [t.number, t]));
};
const no = (state, event, ...names) => {
  const frozen = deepFreeze(structuredClone(state));
  const out = move(frozen, event);
  assert.equal(out.tasks, undefined, `${say(state, event)} was accepted`);
  assert.ok(Array.isArray(out.problems) && out.problems.length > 0 && out.problems.every(p => typeof p === "string"), say(state, event));
  assert.deepEqual(frozen, state);
  assert.equal(JSON.stringify(out.problems).includes("example.com"), false, "a refusal repeated a value");
  for (const n of names) assert.ok(out.problems.some(p => p.includes(n)), `no problem names ${n}: ${out.problems}`);
};

test("every allowed move goes where the rules say", () => {
  for (const c of CASES) {
    const out = ok(world([task(c.status, c.step, c.task), other(9, "Ready", "waiting")]), caseEvent(c))[3];
    const [status, step] = c.to.split("/");
    assert.deepEqual(pick(out, "status", "step", "stopped"), { status, step, stopped: c.stopped ?? false }, `${c.name} ${c.status}/${c.step}`);
    if (c.reason) assert.equal(out.reason, c.reason, c.name);
  }
});

test("every other event is refused at every other step, naming both", () => {
  const allowed = new Set(CASES.map(c => `${c.name} ${c.status}/${c.step}`));
  for (const name of Object.keys(SENDERS)) for (const [status, step] of ALL)
    if (!allowed.has(`${name} ${status}/${step}`)) no(world([task(status, step)]), ev(name), name, step);
});

test("every wrong sender is refused for every event", () => {
  for (const name of Object.keys(SENDERS)) for (const c of CASES.filter(c => c.name === name)) {
    for (const by of POOL.filter(by => !SENDERS[name].includes(by))) no(caseState(c), { ...caseEvent(c), by });
    const { by, ...unsigned } = caseEvent(c);
    no(caseState(c), unsigned);
  }
  for (const step of ["build", "fix"]) no(world([task("Building", step)]), ev("ask", { by: "gatekeeper" }));
  no(world([task("Review", "gate")]), ev("ask", { by: "builder" }));
});

test("an unknown task or event name is refused", () => {
  for (const number of [99, 0, -1, 3.5, "3", null, undefined, PII, [3], {}]) no(world([task("Backlog", "waiting")]), ev("approve", { task: number }));
  for (const name of ["toString", "__proto__", "constructor", "hasOwnProperty", "valueOf", "", "APPROVE", " approve", PII, undefined, null, 3, ["approve"], {}])
    no(world([task("Backlog", "waiting")]), { task: 3, name, by: "owner" });
});

test("a missing or wrong input is refused", () => {
  const review = (chosen, passed) => ({ chosen, passed });
  const BAD = {
    review_passed: [{}, review([], []), review(["code"]), review(undefined, ["code"]), review(["code"], []), review(["code", "qa"], ["code"]),
      review(["code"], ["qa"]), review("code", ["code"]), review(["code"], "code"), review(null, null), review({}, {})],
    gate_not_yet: [{}, { reasons: [] }, { reasons: [" "] }, { reasons: [""] }, { reasons: "Tests are thin" }, { reasons: [1] },
      { reasons: ["Fine", null] }, { reasons: null }, { reasons: {} }],
    owner_merged: [{}, { inMilestoneBranch: false }, { inMilestoneBranch: "true" }, { inMilestoneBranch: 1 }],
    verify_failed: [{}, { undone: false }, { undone: "true" }, { undone: 1 }],
    agent_failed: [{}, { restarted: "false" }, { restarted: 0 }, { restarted: null }, { restarted: undefined }],
    breaker_tripped: [{}, { rule: "stuck" }, { rule: "toString" }, { rule: ["nothing_changed"] }, { rule: "nothing_changed", reasons: [] },
      { rule: "nothing_changed", reasons: [" "] }, { rule: "nothing_changed", reasons: PII }],
    ask: [{}, { reason: "Costs money" }, { ask: "May we spend it?" }, { reason: "Agents are stuck", ask: "x" },
      { reason: "Ready for you to merge", ask: "x" }, { reason: "toString", ask: "x" }, { reason: ["Costs money"], ask: "x" },
      { reason: "Costs money", ask: "" }, { reason: "Costs money", ask: " " }, { reason: "Costs money", ask: 5 }]
  };
  for (const [name, inputs] of Object.entries(BAD)) for (const c of CASES.filter(c => c.name === name)) for (const input of inputs)
    no(caseState(c), { task: 3, name, by: c.by ?? SENDERS[name][0], ...input });
});

test("a failed round goes to fix in the next round below the limit", () => {
  for (const [name, step] of [["review_failed", "review"], ["gate_not_yet", "gate"], ["merge_blocked", "merge"], ["verify_failed", "verify"]])
    for (const [over, round] of [[{}, 1], [{ review: { maxRounds: 5 } }, 4], [{ review: { maxRounds: 5, lastTry: false } }, 4]]) {
      const out = ok(world([task("Review", step, { round, checkFixes: 2 })], over), ev(name))[3];
      assert.deepEqual(pick(out, "status", "step", "round", "checkFixes", "lastTry"),
        { status: "Building", step: "fix", round: round + 1, checkFixes: 0, lastTry: false }, name);
    }
});

test("at or above the round limit the last try is a new round", () => {
  for (const [name, step] of [["review_failed", "review"], ["gate_not_yet", "gate"], ["merge_blocked", "merge"], ["verify_failed", "verify"]])
    for (const [over, round] of [[{}, 2], [{}, 3], [{ review: { maxRounds: 4 } }, 4]]) {
      const out = ok(world([task("Review", step, { round, checkFixes: 2 })], over), ev(name))[3];
      assert.deepEqual(pick(out, "status", "step", "round", "checkFixes", "lastTry"),
        { status: "Building", step: "fix", round: round + 1, checkFixes: 0, lastTry: true }, name);
    }
});

test("a failed round with no last try left is stuck, whatever the round", () => {
  for (const [name, step] of [["review_failed", "review"], ["gate_not_yet", "gate"], ["merge_blocked", "merge"], ["verify_failed", "verify"]]) {
    for (const round of [1, 2, 3, 7]) {
      const out = ok(world([task("Review", step, { round, lastTry: true })]), ev(name))[3];
      assert.deepEqual(pick(out, "status", "step", "reason", "stopped"), { status: "Needs you", step: "question", reason: "Agents are stuck", stopped: false });
    }
    const out = ok(world([task("Review", step, { round: 2 })], { review: { lastTry: false } }), ev(name))[3];
    assert.deepEqual(pick(out, "status", "step", "reason"), { status: "Needs you", step: "question", reason: "Agents are stuck" });
  }
});

test("failed checks add a check fix up to the limit, then follow the limit rule", () => {
  const fail = (more, over) => ok(world([task("Building", "check", more)], over), ev("checks_failed"))[3];
  const keys = ["status", "step", "round", "checkFixes", "lastTry", "reason"];
  for (const [checkFixes, over, round] of [[0, {}, 2], [2, {}, 2], [1, { review: { maxCheckFixes: 9 } }, 1], [0, { review: { maxCheckFixes: 1 } }, 1]])
    assert.deepEqual(pick(fail({ checkFixes, round, lastTry: true }, over), ...keys),
      { status: "Building", step: "fix", round, checkFixes: checkFixes + 1, lastTry: true, reason: undefined });
  for (const [checkFixes, over, round] of [[3, {}, 1], [4, {}, 2], [1, { review: { maxCheckFixes: 1 } }, 1], [0, { review: { maxCheckFixes: 0 } }, 2]])
    assert.deepEqual(pick(fail({ checkFixes, round }, over), ...keys), { status: "Building", step: "fix", round: round + 1, checkFixes: 0, lastTry: true, reason: undefined });
  for (const [more, over] of [[{ checkFixes: 3, lastTry: true }, {}], [{ checkFixes: 3 }, { review: { lastTry: false } }], [{ checkFixes: 5, lastTry: true }, {}]])
    assert.deepEqual(pick(fail(more, over), "status", "step", "reason"), { status: "Needs you", step: "question", reason: "Agents are stuck" });
});

test("the gatekeeper's reasons become open must-fix findings with the next free numbers", () => {
  const old = { id: 5, role: "qa", level: "suggestion", text: "Old", file: null, state: "accepted" };
  const gatekeeper = (id, text) => ({ id, role: "gatekeeper", level: "must_fix", text, file: null, state: "open" });
  const reasons = ["Tests are thin", "Docs are stale"];
  for (const [findings, first] of [[[old], 6], [[], 1], [[{ ...old, id: 2 }, { ...old, id: 7 }], 8]])
    for (const [more, over, status] of [[{}, {}, "Building"], [{ round: 2 }, {}, "Building"], [{ round: 2 }, { review: { lastTry: false } }, "Needs you"], [{ lastTry: true }, {}, "Needs you"]]) {
      const out = ok(world([task("Review", "gate", { findings, ...more })], over), ev("gate_not_yet", { reasons }))[3];
      assert.equal(out.status, status);
      assert.deepEqual(out.findings, [...findings, gatekeeper(first, reasons[0]), gatekeeper(first + 1, reasons[1])]);
    }
});

test("a tripped breaker skips the tries left but not the last try", () => {
  const steps = CASES.filter(c => c.name === "breaker_tripped");
  for (const rule of ["nothing_changed", "same_checks_fail", "same_findings_open"]) for (const c of steps) {
    const trip = (more, over) => ok(world([task(c.status, c.step, more)], over), ev("breaker_tripped", { rule }))[3];
    assert.deepEqual(pick(trip({ checkFixes: 1 }), "step", "round", "checkFixes", "lastTry"), { step: "fix", round: 2, checkFixes: 0, lastTry: true });
    for (const out of [trip({ lastTry: true }), trip({}, { review: { lastTry: false } })])
      assert.deepEqual(pick(out, "status", "step", "reason"), { status: "Needs you", step: "question", reason: "Agents are stuck" });
  }
});

test("running out of agents gives no last try", () => {
  for (const c of CASES.filter(c => c.name === "breaker_tripped")) for (const lastTry of [true, false]) {
    const out = ok(caseState(c, { lastTry }), ev("breaker_tripped", { rule: "out_of_agents" }))[3];
    assert.deepEqual(pick(out, "status", "step", "reason"), { status: "Needs you", step: "question", reason: "Agents are stuck" });
  }
});

test("a breaker that trips at the gate keeps the gatekeeper's reasons", () => {
  const event = ev("breaker_tripped", { rule: "same_findings_open", reasons: ["Tests are thin"] });
  const out = ok(world([task("Review", "gate", { findings: [] })]), event)[3];
  assert.deepEqual(out.findings, [{ id: 1, role: "gatekeeper", level: "must_fix", text: "Tests are thin", file: null, state: "open" }]);
  for (const [status, step] of [["Building", "fix"], ["Review", "review"]]) no(world([task(status, step)]), event);
});

test("review passes only when every chosen reviewer passed and no must-fix is open", () => {
  const finding = (role, level, state, id = 1) => ({ id, role, level, text: "Fix it", file: null, state });
  const rows = [
    [[finding("code", "must_fix", "open")], false], [[finding("security_quick", "must_fix", "open")], false],
    [[finding("gatekeeper", "must_fix", "fixed"), finding("qa", "must_fix", "open", 2)], false],
    [[finding("gatekeeper", "must_fix", "open")], true], [[finding("code", "suggestion", "open")], true],
    [[finding("code", "must_fix", "fixed")], true], [[finding("code", "must_fix", "accepted")], true], [[], true]
  ];
  for (const [findings, passes] of rows)
    passes ? ok(world([task("Review", "review", { findings })]), ev("review_passed")) : no(world([task("Review", "review", { findings })]), ev("review_passed"));
  ok(world([task("Review", "review")]), ev("review_passed", { chosen: ["ui"], passed: ["ui"] }));
});

test("a safe verdict merges only with automatic merging and a test command", () => {
  const merged = ok(world([task("Review", "gate")]), ev("gate_safe"))[3];
  assert.deepEqual(pick(merged, "status", "step"), { status: "Review", step: "merge" });
  for (const over of [{ merge: { auto: false } }, { commands: { test: "" } }, { commands: { test: "  " } }, { merge: { auto: false }, commands: { test: " " } }]) {
    const out = ok(world([task("Review", "gate")], over), ev("gate_safe"))[3];
    assert.deepEqual(pick(out, "status", "step", "reason"), { status: "Needs you", step: "ready_to_merge", reason: "Ready for you to merge" });
  }
});

test("an owner's answer keeps the work, a retry starts from nothing", () => {
  const finding = { id: 1, role: "code", level: "must_fix", text: "Fix it", file: null, state: "open" };
  const used = { attempt: 2, round: 3, checkFixes: 2, lastTry: true, agentRuns: 4, findings: [finding], files: ["a.md", "b.md"], version: SHA };
  const fresh = { status: "Ready", step: "waiting", stopped: false, attempt: 3, round: 1, checkFixes: 0, lastTry: false, agentRuns: 0 };
  for (const c of CASES.filter(c => c.name === "answered" || c.name === "retry")) {
    const out = ok(caseState(c, used), caseEvent(c))[3];
    const kept = c.name === "answered" ? { findings: [finding], files: ["a.md", "b.md"], version: SHA } : { findings: [], files: [], version: null };
    assert.deepEqual(pick(out, ...Object.keys(fresh), ...Object.keys(kept)), { ...fresh, ...kept }, `${c.name} ${c.status}/${c.step}`);
  }
});

test("a task starts only when every blocker is merged", () => {
  const many = { limits: { parallel: 9 } };
  const run = (...blockers) => world([task("Ready", "waiting", { blockedBy: [2, ...blockers.map(b => b.number)] }), ...blockers], many);
  ok(run(other(4, "Done", "merged")), ev("start"));
  ok(world([task("Ready", "waiting", { blockedBy: [] })]), ev("start"));
  for (const [status, step] of ALL.filter(([, step]) => step !== "merged")) no(run(other(4, status, step)), ev("start"));
  no(run(other(4, "Done", "merged"), other(5, "Done", "cancelled")), ev("start"));
  no(run(other(4, "Done", "merged"), other(5, "Ready", "waiting")), ev("start"));
});

test("a task starts only when a slot is free", () => {
  const run = (parallel, ...busy) => world([task("Ready", "waiting"), ...busy.map((b, i) => other(10 + i, ...b))], { limits: { parallel } });
  for (const [status, steps] of ACTIVE) for (const step of steps) {
    const one = [status, step], stopped = [status, step, { stopped: true }];
    no(run(1, one), ev("start"));
    ok(run(2, one), ev("start"));
    no(run(2, one, one), ev("start"));
    ok(run(3, one, one), ev("start"));
    no(run(3, one, one, one), ev("start"));
    assert.equal(!!move(run(1, stopped), ev("start")).tasks, !["merge", "verify"].includes(step), `stopped in ${step}`);
  }
  for (const idle of [["Backlog", "waiting"], ["Ready", "waiting"], ["Needs you", "question"], ["Done", "merged"], ["Done", "cancelled"]]) ok(run(1, idle), ev("start"));
});

test("a task starts only below the number of tasks waiting for the owner", () => {
  const run = (count, over, paused) => world([task("Ready", "waiting"), ...Array.from({ length: count }, (_, i) => other(10 + i, "Needs you", NEEDS[i % 2]))], over, paused);
  for (const count of [0, 1, 2]) ok(run(count), ev("start"));
  for (const count of [3, 4, 9]) no(run(count), ev("start"));
  for (const [count, limit] of [[0, 1], [4, 5], [1, 2]]) ok(run(count, { limits: { parallel: 1, pauseAtNeedsYou: limit } }), ev("start"));
  for (const [count, limit] of [[1, 1], [5, 5], [2, 2], [6, 5]]) no(run(count, { limits: { parallel: 1, pauseAtNeedsYou: limit } }), ev("start"));
});

test("a task starts only when the run is exactly not paused", () => {
  const run = paused => ({ ...world([task("Ready", "waiting")]), paused });
  ok(run(false), ev("start"));
  for (const paused of [true, undefined, null, "false", 0, "", {}]) no(run(paused), ev("start"));
});

test("a task starts only when the run is going, the task is in scope and the limit leaves room", () => {
  const run = (over, state, ...more) => world([task("Ready", "waiting"), ...more], over, false, state);
  for (const stopped of ["after_step", "now"]) no(run({}, { stopped }), ev("start"), "stopped");
  ok(run({}, { scope: [3, 4] }), ev("start"));
  no(run({}, { scope: [4] }), ev("start"), "not part");
  const limit = { limits: { parallel: 9, tasksPerRun: 2 } };
  ok(run(limit, { begun: [7] }), ev("start"));
  no(run(limit, { begun: [7, 8] }), ev("start"), "as many");
  ok(run({ limits: { parallel: 9, tasksPerRun: 0 } }, { begun: [7, 8, 9] }), ev("start"));
  ok(run(limit, { begun: [3, 8], scope: [4] }), ev("start"));
});

test("a stopped task refuses results except in merge, verify and an owner merge", () => {
  for (const c of CASES.filter(c => c.status === "Building" || c.status === "Review")) {
    const state = caseState(c, { stopped: true }), event = caseEvent(c), name = `${c.name} ${c.status}/${c.step}`;
    if (c.name === "stop" || (event.by !== "owner" && c.name !== "owner_merged" && !["merge", "verify"].includes(c.step))) { no(state, event); continue; }
    const out = ok(state, event)[3];
    assert.equal(out.stopped, c.name !== "resume" && ["Building", "Review"].includes(out.status), name);
  }
  assert.equal(ok(world([task("Review", "merge", { stopped: true })]), ev("merge_done"))[3].stopped, true);
  assert.equal(ok(world([task("Review", "verify", { stopped: true })]), ev("verify_passed"))[3].stopped, false);
});

test("stopping twice or resuming a task that is not stopped is refused", () => {
  for (const [status, steps] of ACTIVE) for (const step of steps) {
    no(world([task(status, step, { stopped: true })]), ev("stop"));
    no(world([task(status, step)]), ev("resume"));
  }
});

test("cancelling a task others wait on needs a choice for them", () => {
  const tasks = [task("Ready", "waiting"), dependent(4, [3, 2]), dependent(5, [4], "Needs you", "question"), dependent(6, [3], "Done", "merged"), dependent(7, [3], "Done", "cancelled")];
  const cancel = dependents => ev("cancel", { dependents });
  const state = world(tasks);
  for (const bad of [undefined, "", "toString", "Unlink", true, ["unlink"], PII]) no(state, cancel(bad), "4");
  const unlinked = ok(state, cancel("unlink"), [3, 4]);
  assert.deepEqual(pick(unlinked[3], "status", "step"), { status: "Done", step: "cancelled" });
  assert.deepEqual(unlinked[4].blockedBy, [2]);
  const all = ok(state, cancel("cancel"), [3, 4, 5]);
  for (const n of [3, 4, 5]) assert.deepEqual(pick(all[n], "status", "step"), { status: "Done", step: "cancelled" });
  assert.deepEqual([all[6].step, all[7].step], ["merged", "cancelled"]);
  const idle = world([task("Ready", "waiting"), tasks[3], tasks[4]]);
  ok(idle, ev("cancel"));
  ok(idle, ev("cancel", { dependents: "cancel" }));
});

test("cancelling dependents is refused while one is being merged, unlinking is not", () => {
  for (const [status, step] of [["Review", "merge"], ["Review", "verify"]]) {
    for (const list of [[dependent(4, [3], status, step)], [dependent(4, [3]), dependent(5, [4], status, step)]]) {
      const state = world([task("Ready", "waiting"), ...list]);
      no(state, ev("cancel", { dependents: "cancel" }));
      const out = ok(state, ev("cancel", { dependents: "unlink" }), [3, 4]);
      assert.equal(out[3].step, "cancelled");
      assert.equal(out[4].blockedBy.includes(3), false);
      assert.equal(out[4].step, list[0].step);
    }
  }
});

test("a refusal never repeats what was refused", () => {
  const gate = world([task("Review", "gate")]), question = world([task("Building", "build")]);
  no(gate, ev("gate_safe", { name: PII }));
  no(gate, ev("gate_safe", { by: PII }));
  no(gate, ev("gate_safe", { task: PII }));
  no(gate, ev("gate_not_yet", { reasons: [PII, " "] }));
  no(gate, ev("gate_not_yet", { reasons: PII }));
  no(gate, ev("ask", { by: "gatekeeper", reason: PII, ask: PII }));
  no(question, ev("ask", { reason: PII, ask: PII }));
  no(question, ev("agent_failed", { restarted: PII }));
  no(world([task("Review", "review")]), ev("review_passed", { chosen: [PII], passed: [] }));
  no(world([task("Ready", "waiting"), dependent(4, [3])]), ev("cancel", { dependents: PII }));
});
