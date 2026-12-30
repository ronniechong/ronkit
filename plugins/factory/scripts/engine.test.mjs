import assert from "node:assert/strict";
import { test } from "node:test";
import { advance, newState } from "./engine.mjs";
import { REVIEWERS, checkAction, checkTasks } from "./shapes.mjs";

const PII = "jo@example.com", STUCK = "Agents are stuck", BASE = "b".repeat(40);
const sha = n => n.toString(16).padStart(40, "0");
const settings = ({ agents, ...over } = {}) => {
  const base = {
    review: { maxRounds: 2, maxCheckFixes: 3, lastTry: true, alwaysReview: { security: ["src/auth/**"], ui: [] } },
    limits: { parallel: 1, tasksPerRun: 0, agentRuns: 20, agentMinutes: 30, stuckInARow: 2, pauseAtUsage: 80, pauseAtNeedsYou: 3 },
    merge: { auto: true }, commands: { test: "npm test" }
  };
  return {
    ...Object.fromEntries(Object.entries(base).map(([k, v]) => [k, { ...v, ...over[k] }])),
    agents: Object.fromEntries(["code", "security", "ui", "qa"].map(k => [k, { run: "auto", ...agents?.[k] }]))
  };
};
const task = (number, more = {}) => ({
  number, type: "chore", areas: [], size: "S", risk: "low", wave: 1, blockedBy: [], status: "Ready", step: "waiting", stopped: false,
  attempt: 1, round: 1, checkFixes: 0, lastTry: false, agentRuns: 0, version: null, files: [], findings: [], ...more
});
const deepFreeze = v => { if (v && typeof v === "object") { Object.values(v).forEach(deepFreeze); Object.freeze(v); } return v; };

// Plays the session that asks what is next, starts it and reports back.
const play = (tasks, over, context = {}, scope = null) => {
  let commits = 0, out;
  const game = {
    context: { settings: settings(over), usedPercent: 0, base: BASE, ...context },
    send(event) {
      const before = deepFreeze(structuredClone(game.state));
      const result = advance(before, deepFreeze(event), game.context);
      if (result.problems) assert.equal(JSON.stringify(result.problems).includes("example.com"), false, "a refusal repeated a value");
      if (!result.actions) { assert.equal(result.state, before); return result; }
      out = result;
      game.state = JSON.parse(JSON.stringify(out.state));
      assert.deepEqual(game.state, out.state);
      assert.deepEqual(checkTasks(game.state.tasks), []);
      for (const action of out.actions) assert.deepEqual(checkAction(action), []);
      return out;
    },
    ok(event) {
      const result = game.send(event);
      assert.equal(result.problems, undefined, `${JSON.stringify(event)}: ${result.problems}`);
      return result;
    },
    no(event, text) {
      const result = game.send(event);
      assert.ok(result.problems?.length, `${JSON.stringify(event)} was accepted`);
      assert.equal(result.actions, undefined);
      if (text) assert.ok(result.problems.some(p => p.includes(text)), `${result.problems}`);
    },
    task: (number = 1) => game.state.tasks.find(t => t.number === number),
    record: (number = 1) => game.state.records[number],
    roles: () => out.actions.map(a => a.role),
    find: (role, number = 1) => out.actions.find(a => a.role === role && a.task === number),
    start(role, number) {
      const action = game.find(role, number);
      assert.ok(action, `${role} is not offered, only: ${game.roles()}`);
      game.ok({ kind: "started", action: action.id });
      return action;
    },
    answer: (action, answer, work) => ({ kind: "answer", action: action.id, sent: { action: action.id, version: action.version, answer }, ...(work && { work }) }),
    work: (files = ["src/a.js"]) => ({ version: sha(++commits), files: ["src/a.js", ...files.filter(f => f !== "src/a.js")], fixFiles: files }),
    build({ reply = [], work = game.work(), number } = {}) {
      return game.ok(game.answer(game.start("builder", number), { result: "done", summary: "Built", reply }, work));
    },
    review(role, { findings = [], recheck = [], verdict = findings.length ? "fail" : "pass" } = {}, number) {
      return game.ok(game.answer(game.start(role, number), {
        verdict, summary: "Read it", findings: findings.map(text => ({ level: "must_fix", text, file: null })),
        recheck: Object.entries(recheck).map(([finding, outcome]) => ({ finding: Number(finding), outcome }))
      }));
    },
    gate(verdict, { recheck = {}, ...more } = {}) {
      return game.ok(game.answer(game.start("gatekeeper"), {
        verdict, summary: "Read all", reasons: [], ...more,
        recheck: Object.entries(recheck).map(([finding, outcome]) => ({ finding: Number(finding), outcome }))
      }));
    },
    script(result, more = {}, number) {
      const action = game.start("script", number);
      return game.ok({ kind: "result", action: action.id, sent: { action: action.id, version: action.version, result }, ...more });
    },
    pass: number => game.script({ outcome: "passed" }, {}, number),
    toReview(options) { game.build(options); return game.pass(options?.number); },
    toGate() { game.toReview(); game.review("security_quick"); return game.review("code"); },
    toMerge() { game.toGate(); return game.gate("safe"); }
  };
  const made = newState(tasks);
  assert.equal(made.problems, undefined, `${made.problems}`);
  game.state = made.state;
  if (scope !== false) game.ok({ kind: "run_started", scope });
  return game;
};
const at = (game, status, step, more = {}) => {
  const now = game.task();
  const expected = { status, step, ...more };
  assert.deepEqual(Object.fromEntries(Object.keys(expected).map(k => [k, now[k]])), expected);
};
const fixed = (...ids) => ids.map(finding => ({ finding, outcome: "fixed", note: "Done" }));
const declined = (...ids) => ids.map(finding => ({ finding, outcome: "declined", note: "Not needed" }));

test("one task runs from Ready to Done", () => {
  const g = play([task(1, { type: "feature" })]);
  at(g, "Building", "build", { version: BASE, agentRuns: 1 });
  const work = g.work(["src/a.js", "src/b.js"]);
  g.build({ work });
  at(g, "Building", "check", { version: work.version, files: work.files });
  g.pass();
  assert.deepEqual(g.roles(), ["security_quick", "code", "qa"]);
  for (const role of g.roles()) assert.equal(g.find(role).version, work.version);
  for (const role of ["qa", "security_quick", "code"]) g.review(role);
  at(g, "Review", "gate", { agentRuns: 5 });
  g.gate("safe");
  g.script({ outcome: "merged" });
  const end = g.pass();
  at(g, "Done", "merged");
  assert.deepEqual([end.actions, end.waiting, end.held], [[], [], []]);
  assert.deepEqual(g.state.endings, ["merged"]);
});

test("the same action is given until it is started, then never again", () => {
  const g = play([task(1)]);
  const first = g.ok({ kind: "look" });
  assert.equal(first.actions.length, 1);
  assert.deepEqual(first.waiting, []);
  g.context.base = sha(99);
  assert.deepEqual(g.ok({ kind: "look" }).actions, first.actions);
  const { id } = first.actions[0];
  const after = g.ok({ kind: "started", action: id });
  assert.deepEqual([after.actions, after.waiting], [[], [id]]);
  g.no({ kind: "started", action: id }, "already started");
  assert.deepEqual(g.ok({ kind: "look" }).actions, []);
});

test("other work is given while a task waits, when there is a slot", () => {
  const g = play([task(1), task(2), task(3)], { limits: { parallel: 2 } });
  assert.deepEqual(g.ok({ kind: "look" }).actions.map(a => a.task), [1, 2]);
  const out = g.ok({ kind: "started", action: g.find("builder").id });
  assert.deepEqual(out.actions.map(a => a.task), [2]);
  assert.deepEqual(out.held, [{ task: 3, cause: "no_free_slot" }]);
});

test("a result needs a known, started and unfinished action", () => {
  const g = play([task(1)]);
  const done = { result: "done", summary: "Built", reply: [] };
  const offered = g.find("builder"), event = g.answer(offered, done, g.work());
  g.no(event, "not been started");
  g.start("builder");
  for (const action of ["1-1-1-build-builder-9", PII, "__proto__", "constructor", null, 5]) g.no({ ...event, action });
  g.ok(event);
  const before = g.state;
  g.ok(event);
  assert.deepEqual(g.state, before);
  g.no({ ...event, sent: { ...event.sent, answer: { ...done, summary: "Other" } } }, "finished");
  g.no({ kind: "failed", action: offered.id }, "finished");
  g.no({ kind: "started", action: offered.id }, "finished");
});

test("a repeated reviewer answer changes nothing while the round is still going", () => {
  const g = play([task(1)]);
  g.toReview();
  const action = g.start("code"), event = g.answer(action, { verdict: "pass", summary: "Fine", findings: [], recheck: [] });
  g.ok(event);
  const before = g.state;
  g.ok(event);
  assert.deepEqual(g.state, before);
});

test("agents, scripts and the owner cannot speak for each other", () => {
  const g = play([task(1)]);
  const builder = g.start("builder");
  g.no({ kind: "result", action: builder.id, sent: { action: builder.id, version: builder.version, result: { outcome: "passed" } } });
  for (const name of ["start", "built", "checks_passed", "gate_safe", "owner_merged", "breaker_tripped", "verify_passed", PII]) g.no({ kind: "owner", task: 1, name });
  g.ok(g.answer(builder, { result: "done", summary: "Built", reply: [] }, g.work()));
  const check = g.start("script");
  const before = g.state;
  for (let i = 0; i < 3; i++) g.no(g.answer(check, { verdict: "pass" }), "from an agent");
  g.no({ kind: "failed", action: check.id });
  const result = { kind: "result", action: check.id, sent: { action: check.id, version: check.version, result: { outcome: "passed" } } };
  g.no({ ...result, sent: { ...result.sent, version: BASE } }, "sent.version");
  g.no({ ...result, sent: { ...result.sent, action: "other" } }, "sent.action");
  g.no({ ...result, sent: { ...result.sent, note: PII } });
  g.no({ ...result, undone: PII });
  assert.deepEqual(g.state, before);
  g.ok(result);
});

test("a bad answer may be sent once more, then counts as an agent failure", () => {
  const good = { verdict: "pass", summary: "Fine", findings: [], recheck: [] };
  const bads = [{ verdict: PII }, { ...good, verdict: "fail" }, { ...good, extra: PII }];
  for (const bad of bads) {
    const g = play([task(1)]);
    g.toReview();
    const action = g.start("code");
    const first = g.send(g.answer(action, bad));
    assert.equal(first.askAgain, true);
    assert.ok(first.problems.length);
    assert.deepEqual(first.waiting, [action.id]);
    const second = g.send(g.answer(action, bad));
    assert.equal(second.askAgain, undefined);
    assert.ok(second.problems.length);
    const again = g.find("code");
    assert.deepEqual([again.try, again.round, g.task().agentRuns], [2, 1, 3]);
    assert.equal(JSON.stringify(g.state).includes("example.com"), false);
    g.review("code");
    g.review("security_quick");
    at(g, "Review", "gate");
  }
  const g = play([task(1)]);
  g.toReview();
  const action = g.start("code"), event = g.answer(action, good);
  assert.equal(g.send({ ...event, sent: { ...event.sent, version: BASE } }).askAgain, true);
  assert.equal(g.ok(event).askAgain, undefined);
  assert.equal(g.record().current.find(e => e.action.id === action.id).result.sent.answer.verdict, "pass");
});

test("an agent is restarted once, and only for its own action", () => {
  const g = play([task(1)]);
  g.toReview();
  const [code, quick] = [g.start("code"), g.start("security_quick")];
  g.ok({ kind: "failed", action: code.id });
  assert.deepEqual(g.roles(), ["code"]);
  const before = g.state;
  g.ok({ kind: "failed", action: code.id });
  assert.deepEqual(g.state, before);
  g.ok({ kind: "failed", action: quick.id });
  assert.deepEqual(g.roles().sort(), ["code", "security_quick"]);
  at(g, "Review", "review", { agentRuns: 3 });
  const again = g.start("code"), running = g.start("security_quick");
  const end = g.ok({ kind: "failed", action: again.id });
  at(g, "Needs you", "question", { reason: STUCK });
  assert.deepEqual([end.actions, end.waiting, g.state.endings], [[], [], [STUCK]]);
  g.ok({ kind: "failed", action: again.id });
  g.no({ kind: "failed", action: running.id }, "finished");
});

test("an interruption is not a failure and does not count another agent", () => {
  const g = play([task(1)]);
  for (let i = 0; i < 5; i++) {
    const action = g.start("builder");
    assert.deepEqual(g.ok({ kind: "interrupted", action: action.id }).actions, [action]);
  }
  at(g, "Building", "build", { agentRuns: 1 });
  g.no({ kind: "interrupted", action: g.find("builder").id }, "not been started");
});

test("the Builder's work must be described exactly", () => {
  const g = play([task(1)]);
  const action = g.start("builder"), done = { result: "done", summary: "Built", reply: [] };
  const good = g.work(), before = g.state;
  for (const work of [undefined, null, "x", { ...good, version: null }, { ...good, version: PII }, { ...good, files: PII }, { ...good, files: [1] },
    { ...good, fixFiles: undefined }, { ...good, fixFiles: [""] }, { ...good, version: action.version }, { ...good, note: PII }])
    g.no({ ...g.answer(action, done), work });
  assert.deepEqual(g.state, before);
  g.ok(g.answer(action, done, good));
  g.pass();
  g.no(g.answer(g.start("code"), { verdict: "pass", summary: "Fine", findings: [], recheck: [] }, good), "only a Builder");
});

test("full security joins the round when the quick pass finds something", () => {
  const g = play([task(1)]);
  g.toReview();
  g.review("code");
  g.review("security_quick", { findings: ["A name in a comment"] });
  at(g, "Review", "review");
  assert.deepEqual(g.roles(), ["security"]);
  g.review("security", { recheck: { 1: "accepted" } });
  at(g, "Review", "gate", { round: 1 });
});

test("a quick pass finding that full security does not close fails the round", () => {
  for (const recheck of [{}, { 1: "fixed" }]) {
    const g = play([task(1)]);
    g.toReview();
    g.review("security_quick", { findings: ["A name", "A key"] });
    g.review("security", { recheck });
    g.review("code");
    at(g, "Building", "fix", { round: 2 });
  }
});

test("full security has the last word on quick pass findings, in either order", () => {
  for (const order of [["security_quick", "security"], ["security", "security_quick"]]) for (const [quick, full] of [["open", "fixed"], ["fixed", "open"]]) {
    const g = play([task(1, { risk: "high" })]);
    g.toReview();
    g.review("security_quick", { findings: ["A name"] });
    g.review("code");
    g.review("security");
    at(g, "Building", "fix", { round: 2 });
    g.toReview({ reply: fixed(1) });
    g.review("code");
    const says = { security_quick: quick, security: full };
    for (const role of order) g.review(role, { verdict: says[role] === "open" ? "fail" : "pass", recheck: { 1: says[role] } });
    assert.equal(g.task().findings[0].state, full);
    full === "fixed" ? at(g, "Review", "gate") : at(g, "Building", "fix", { round: 3, lastTry: true });
  }
});

test("a sensitive file touched by any fix since the last review brings in full security", () => {
  const g = play([task(1)]);
  g.toReview();
  g.review("security_quick");
  g.review("code", { findings: ["Wrong"] });
  g.build({ reply: fixed(1), work: g.work(["src/auth/key.js"]) });
  g.script({ outcome: "failed", failed: ["lint"] });
  g.toReview({ reply: fixed(1), work: g.work(["src/c.js"]) });
  assert.deepEqual(g.roles(), ["security_quick", "security", "code"]);
});

test("a sensitive file already reviewed does not bring full security back", () => {
  const g = play([task(1)]);
  g.toReview({ work: g.work(["src/auth/key.js"]) });
  g.review("security");
  g.review("security_quick");
  g.review("code", { findings: ["Wrong"] });
  g.toReview({ reply: fixed(1), work: { ...g.work(["src/c.js"]), files: ["src/a.js", "src/auth/key.js", "src/c.js"] } });
  assert.deepEqual(g.roles(), ["security_quick", "code"]);
});

test("the gatekeeper's reasons are added once and only it closes them", () => {
  const g = play([task(1)]);
  g.toGate();
  g.gate("not_yet", { reasons: ["Tests are thin", "Name is odd"] });
  at(g, "Building", "fix", { round: 2 });
  assert.deepEqual(g.task().findings.map(f => [f.id, f.role, f.state]), [[1, "gatekeeper", "open"], [2, "gatekeeper", "open"]]);
  g.toReview({ reply: fixed(1, 2) });
  g.review("security_quick");
  g.review("code");
  at(g, "Review", "gate");
  g.gate("safe", { recheck: { 1: "fixed", 2: "accepted" } });
  at(g, "Review", "merge");
});

test("questions reach the owner, and the answer starts a new attempt on the same work", () => {
  const g = play([task(1)]);
  const work = g.work();
  g.ok(g.answer(g.start("builder"), { result: "ask", summary: "Stopped", reply: [], reason: "Costs money", ask: "May we?" }, work));
  at(g, "Needs you", "question", { reason: "Costs money", version: work.version });
  const [next] = g.ok({ kind: "owner", task: 1, name: "answered" }).actions;
  assert.deepEqual([next.attempt, next.version, g.task().agentRuns], [2, work.version, 1]);
  g.ok(g.answer(g.start("builder"), { result: "too_big", summary: "Large", reply: [] }, g.work()));
  at(g, "Needs you", "question", { reason: "Plan does not cover it" });
  const [fresh] = g.ok({ kind: "owner", task: 1, name: "retry" }).actions;
  assert.deepEqual([fresh.attempt, fresh.version], [3, BASE]);
  g.toGate();
  g.gate("person", { reason: "Cannot be undone", ask: "Delete it?" });
  at(g, "Needs you", "question", { reason: "Cannot be undone" });
});

test("a merge that is blocked or undone goes back to the Builder", () => {
  for (const result of [{ outcome: "conflict" }, { outcome: "checks_failed", failed: ["unit"] }]) {
    const g = play([task(1)]);
    g.toMerge();
    g.script(result);
    at(g, "Building", "fix", { round: 2 });
    assert.equal(g.record().undoneMerges, 0);
  }
  const g = play([task(1)]);
  g.toMerge();
  g.script({ outcome: "merged" });
  const verify = g.start("script");
  const failed = { kind: "result", action: verify.id, sent: { action: verify.id, version: verify.version, result: { outcome: "failed", failed: ["unit"] } } };
  g.no(failed, "undone");
  g.no({ ...failed, undone: false }, "undone");
  g.ok({ ...failed, undone: true });
  at(g, "Building", "fix", { round: 2 });
  assert.equal(g.record().undoneMerges, 1);
  g.ok({ kind: "owner", task: 1, name: "retry" });
  assert.equal(g.record().undoneMerges, 1);
});

test("the owner's own merge is verified", () => {
  const g = play([task(1)], { merge: { auto: false } });
  g.toMerge();
  at(g, "Needs you", "ready_to_merge");
  g.no({ kind: "owner_merged", task: 1, inMilestoneBranch: false });
  g.ok({ kind: "owner_merged", task: 1, inMilestoneBranch: true });
  const verify = g.start("script");
  assert.deepEqual(g.ok({ kind: "owner_merged", task: 1, inMilestoneBranch: true }).waiting, [verify.id]);
  g.ok({ kind: "result", action: verify.id, sent: { action: verify.id, version: verify.version, result: { outcome: "passed" } } });
  at(g, "Done", "merged");
});

test("the same failed checks after two fixes go straight to the last try, then to the owner", () => {
  const g = play([task(1)]);
  g.build();
  const fail = () => g.script({ outcome: "failed", failed: ["unit"] });
  fail();
  for (let i = 0; i < 2; i++) { at(g, "Building", "fix", { lastTry: false, round: 1 }); g.build(); fail(); }
  at(g, "Building", "fix", { lastTry: true, round: 2 });
  assert.deepEqual(g.record().trips, [{ attempt: 1, rule: "same_checks_fail", checks: ["unit"] }]);
  g.build();
  fail();
  for (let i = 0; i < 2; i++) { at(g, "Building", "fix", { lastTry: true }); g.build(); fail(); }
  at(g, "Needs you", "question", { reason: STUCK });
});

test("different failed checks use every check fix", () => {
  const g = play([task(1)]);
  g.build();
  for (const name of ["a", "b", "c"]) { g.script({ outcome: "failed", failed: [name] }); at(g, "Building", "fix", { round: 1 }); g.build(); }
  g.script({ outcome: "failed", failed: ["d"] });
  at(g, "Building", "fix", { round: 2, lastTry: true });
  assert.deepEqual(g.record().trips, []);
});

test("a fix that changed nothing trips the breaker, declining everything does not", () => {
  for (const [reply, step, lastTry] of [[fixed(1), "fix", true], [declined(1), "check", false]]) {
    const g = play([task(1)]);
    g.toReview();
    g.review("security_quick");
    g.review("code", { findings: ["Wrong"] });
    const { version, files } = g.task();
    g.build({ reply, work: { version, files, fixFiles: [] } });
    at(g, "Building", step, { lastTry });
    assert.deepEqual(g.record().trips.map(t => t.rule), lastTry ? ["nothing_changed"] : []);
    assert.deepEqual(g.roles(), [lastTry ? "builder" : "script"]);
  }
});

test("a first build may change nothing, unless it claims to have fixed something", () => {
  const g = play([task(1)]);
  g.build({ work: { version: BASE, files: [], fixFiles: [] } });
  at(g, "Building", "check");
  g.pass();
  g.review("security_quick");
  g.review("code", { findings: ["Wrong"] });
  g.ok(g.answer(g.start("builder"), { result: "too_big", summary: "Large", reply: [] }, g.work()));
  g.ok({ kind: "owner", task: 1, name: "answered" });
  const { version, files } = g.task();
  g.build({ reply: fixed(1), work: { version, files, fixFiles: [] } });
  at(g, "Building", "fix", { lastTry: true });
});

test("the same open finding after two fixes trips the breaker, from a reviewer or the gatekeeper", () => {
  const over = { review: { maxRounds: 9 } };
  const code = play([task(1)], over);
  code.toReview();
  code.review("security_quick");
  code.review("code", { findings: ["Wrong"] });
  for (let i = 0; i < 2; i++) {
    at(code, "Building", "fix", { lastTry: false });
    code.toReview({ reply: fixed(1) });
    code.review("security_quick");
    code.review("code", { verdict: "fail", recheck: { 1: "open" } });
  }
  at(code, "Building", "fix", { lastTry: true, round: 4 });
  assert.deepEqual(code.record().trips, [{ attempt: 1, rule: "same_findings_open", findings: [1] }]);

  const gate = play([task(1)], over);
  gate.toGate();
  gate.gate("not_yet", { reasons: ["Thin"] });
  for (let i = 0; i < 2; i++) {
    at(gate, "Building", "fix", { lastTry: false });
    gate.toReview({ reply: fixed(...gate.task().findings.map(f => f.id)) });
    gate.review("security_quick");
    gate.review("code");
    gate.gate("not_yet", { reasons: [`More ${i}`], recheck: Object.fromEntries(gate.task().findings.map(f => [f.id, "open"])) });
  }
  at(gate, "Building", "fix", { lastTry: true, round: 4 });
  assert.deepEqual(gate.task().findings.map(f => f.id), [1, 2, 3]);
  assert.deepEqual(gate.record().trips.map(t => t.findings), [[1]]);
});

test("a finding full security keeps open counts, whichever of the two answers last", () => {
  for (const order of [["security_quick", "security"], ["security", "security_quick"]]) {
    const g = play([task(1, { risk: "high" })], { review: { maxRounds: 9 } });
    g.toReview();
    g.review("code");
    g.review("security_quick", { findings: ["A name"] });
    g.review("security");
    for (let i = 0; i < 2; i++) {
      at(g, "Building", "fix", { lastTry: false });
      g.toReview({ reply: fixed(1) });
      g.review("code");
      for (const role of order) g.review(role, role === "security" ? { verdict: "fail", recheck: { 1: "open" } } : { recheck: { 1: "fixed" } });
    }
    at(g, "Building", "fix", { lastTry: true, round: 4 });
    assert.deepEqual(g.record().trips.map(t => t.findings), [[1]]);
  }
});

test("a finding that was closed in between is not the same problem", () => {
  const g = play([task(1)], { review: { maxRounds: 9 } });
  g.toReview();
  g.review("security_quick");
  g.review("code", { findings: ["Wrong", "Slow"] });
  for (const first of ["fixed", "open"]) {
    g.toReview({ reply: fixed(...g.task().findings.filter(f => f.state === "open").map(f => f.id)) });
    g.review("security_quick");
    g.review("code", { verdict: "fail", findings: ["Another"], recheck: Object.fromEntries(g.task().findings.map(f => [f.id, f.id === 1 ? first : "fixed"])) });
  }
  at(g, "Building", "fix", { lastTry: false, round: 4 });
  assert.deepEqual(g.record().trips, []);
});

test("checks that failed at the merge count toward the same failure", () => {
  const g = play([task(1)], { review: { maxRounds: 9 } });
  g.toMerge();
  g.script({ outcome: "checks_failed", failed: ["unit"] });
  for (let i = 0; i < 2; i++) { at(g, "Building", "fix", { lastTry: false }); g.build(); g.script({ outcome: "failed", failed: ["unit"] }); }
  at(g, "Building", "fix", { lastTry: true });
});

test("no more agents start than the limit allows, and there is no last try", () => {
  for (const [agentRuns, started, step] of [[1, 1, "review"], [2, 1, "review"], [3, 3, "gate"]]) {
    const g = play([task(1)], { limits: { agentRuns } });
    g.toReview();
    if (step === "gate") { g.review("security_quick"); g.review("code"); }
    at(g, "Needs you", "question", { reason: STUCK, agentRuns: started });
    assert.deepEqual(g.record().trips, [{ attempt: 1, rule: "out_of_agents" }]);
  }
  const g = play([task(1)], { limits: { agentRuns: 4 } });
  g.toMerge();
  at(g, "Review", "merge", { agentRuns: 4 });
});

test("stuck tasks in a row pause the run until the owner starts it", () => {
  const g = play([task(1), task(2), task(3)], { limits: { agentRuns: 1 } });
  g.build();
  g.pass();
  assert.equal(g.task(1).reason, STUCK);
  g.build({ number: 2 });
  const out = g.pass(2);
  assert.deepEqual([out.actions, out.pauses], [[], ["stuck_in_a_row"]]);
  assert.deepEqual(out.held.at(-1), { task: 3, cause: "run_paused" });
  const resumed = g.ok({ kind: "run_started", scope: null });
  assert.deepEqual([resumed.pauses, resumed.actions.map(a => a.task)], [[], [3]]);
});

test("the usage limit holds new tasks only, and ends by itself", () => {
  const g = play([task(1), task(2)], { limits: { parallel: 2 } }, { usedPercent: 80 });
  assert.deepEqual(g.ok({ kind: "look" }).pauses, ["usage"]);
  at(g, "Ready", "waiting");
  g.context.usedPercent = 79;
  g.ok({ kind: "look" });
  g.context.usedPercent = 95;
  g.build();
  at(g, "Building", "check");
  assert.deepEqual(g.roles(), ["script", "builder"]);
});

test("a stopped task hands out nothing, refuses late results, and repeats its action when resumed", () => {
  const g = play([task(1)]);
  g.toReview();
  g.review("code");
  const quick = g.start("security_quick");
  const pass = g.answer(quick, { verdict: "pass", summary: "Fine", findings: [], recheck: [] });
  const stopped = g.ok({ kind: "owner", task: 1, name: "stop" });
  assert.deepEqual([stopped.actions, stopped.waiting, stopped.held], [[], [], [{ task: 1, cause: "stopped" }]]);
  g.no(pass, "stopped");
  g.no({ kind: "started", action: quick.id }, "stopped");
  g.no({ kind: "failed", action: quick.id }, "stopped");
  assert.deepEqual(g.ok({ kind: "owner", task: 1, name: "resume" }).actions, [quick]);
  g.no(pass, "not been started");
  g.start("security_quick");
  g.ok(pass);
  at(g, "Review", "gate");
});

test("a stop during a merge waits for the step to end", () => {
  const g = play([task(1)]);
  g.toMerge();
  const merge = g.start("script");
  assert.deepEqual(g.ok({ kind: "owner", task: 1, name: "stop" }).waiting, [merge.id]);
  const out = g.ok({ kind: "result", action: merge.id, sent: { action: merge.id, version: merge.version, result: { outcome: "conflict" } } });
  at(g, "Building", "fix", { stopped: true });
  assert.deepEqual(out.actions, []);
  assert.deepEqual(g.ok({ kind: "owner", task: 1, name: "resume" }).actions.map(a => a.role), ["builder"]);
});

test("cancelling drops running work for every task it reaches", () => {
  const g = play([task(1), task(2, { blockedBy: [1] })]);
  const action = g.start("builder");
  g.no({ kind: "owner", task: 1, name: "cancel" });
  const out = g.ok({ kind: "owner", task: 1, name: "cancel", dependents: "cancel" });
  assert.deepEqual([out.actions, out.waiting, out.held, g.state.endings], [[], [], [], []]);
  g.no({ kind: "failed", action: action.id }, "finished");
});

test("after recovery the current action is handed out again and moved tasks start clean", () => {
  const g = play([task(1), task(2)], { limits: { parallel: 2 } });
  const [one, two] = [g.start("builder", 1), g.start("builder", 2)];
  const moved = { ...g.task(2), status: "Review", step: "verify" };
  const out = g.ok({ kind: "recovered", tasks: [g.task(1), moved], repeat: [1] });
  assert.deepEqual(out.actions.map(a => [a.task, a.step]), [[1, "build"], [2, "verify"]]);
  assert.equal(out.actions[0].id, one.id);
  g.no({ kind: "failed", action: two.id }, "finished");
  g.no({ kind: "recovered", tasks: PII, repeat: [] });
  g.no({ kind: "recovered", tasks: [g.task(1)], repeat: PII });
  g.ok({ kind: "recovered", tasks: [g.task(1)], repeat: [] });
  g.no({ kind: "started", action: out.actions[1].id }, "finished");
});

test("a new attempt found by recovery drops the action of the old one", () => {
  const g = play([task(1)]);
  const old = g.start("builder");
  const [next] = g.ok({ kind: "recovered", tasks: [{ ...g.task(), attempt: 2 }], repeat: [] }).actions;
  assert.equal(next.attempt, 2);
  g.no({ kind: "failed", action: old.id }, "finished");
});

test("a task recovered without its records carries on from its step", () => {
  const g = play([task(1, { status: "Building", step: "check", attempt: 3, version: sha(7) })]);
  g.pass();
  at(g, "Review", "review", { version: sha(7) });
  const verify = play([task(1, { status: "Review", step: "verify" })]);
  assert.equal(verify.find("script").version, BASE);
});

test("reviewers with nothing left to say still have to run again", () => {
  const g = play([task(1, { type: "feature", areas: ["ui"], risk: "high" })]);
  g.toReview();
  assert.deepEqual(g.roles(), REVIEWERS);
  for (const role of REVIEWERS) g.review(role, role === "qa" ? { findings: ["Broken"] } : {});
  g.toReview({ reply: fixed(1) });
  assert.deepEqual(g.roles(), ["security_quick", "security", "code", "qa"]);
});

test("nothing starts until the owner starts a run, and a run may be limited to some tasks", () => {
  const g = play([task(1), task(2)], { limits: { parallel: 2 } }, {}, false);
  const before = g.ok({ kind: "look" });
  assert.deepEqual([before.actions, before.held, g.state.stopped], [[], [{ task: 1, cause: "run_stopped" }, { task: 2, cause: "run_stopped" }], "now"]);
  for (const scope of [undefined, [], [3], [1, 3], PII, [PII], 1, {}]) g.no({ kind: "run_started", scope });
  assert.equal(g.state.stopped, "now");
  const out = g.ok({ kind: "run_started", scope: [2] });
  assert.deepEqual([out.actions.map(a => a.task), out.held, g.state.scope, g.state.begun, g.state.stopped], [[2], [{ task: 1, cause: "not_in_scope" }], [2], [2], null]);
});

test("a run begins no more tasks than the limit, and what it began carries on in the next run", () => {
  const g = play([task(1), task(2)], { limits: { parallel: 2, tasksPerRun: 1 } });
  assert.deepEqual([g.roles(), g.ok({ kind: "look" }).held], [["builder"], [{ task: 2, cause: "task_limit" }]]);
  g.start("builder");
  g.ok({ kind: "run_stopped", now: false });
  const again = g.ok({ kind: "run_started", scope: null });
  assert.deepEqual([again.actions, again.waiting.length, again.held, g.state.begun], [[], 1, [{ task: 2, cause: "task_limit" }], [1]]);
  g.ok({ kind: "owner", task: 1, name: "cancel" });
  const fresh = g.ok({ kind: "run_started", scope: null });
  assert.deepEqual([fresh.actions.map(a => a.task), g.state.begun], [[2], [2]]);
});

test("a run started again clears its endings, and begins the tasks in progress that are not stopped", () => {
  const g = play([task(1), task(2), task(3)], { limits: { parallel: 3 } });
  g.start("builder", 1);
  g.start("builder", 2);
  g.ok({ kind: "owner", task: 2, name: "stop" });
  g.ok(g.answer(g.start("builder", 3), { result: "ask", summary: "Stopped", reply: [], reason: "Costs money", ask: "May we?" }, g.work()));
  assert.deepEqual(g.state.endings, ["Costs money"]);
  g.ok({ kind: "run_stopped", now: false });
  g.ok({ kind: "run_started", scope: [3] });
  assert.deepEqual([g.state.endings, g.state.begun, g.state.scope], [[], [1], [3]]);
});

test("a run stopped after the step lets running agents finish and offers nothing else", () => {
  const g = play([task(1), task(2), task(3)], { limits: { parallel: 3 } });
  const first = g.start("builder", 1);
  g.start("builder", 2);
  const out = g.ok({ kind: "run_stopped", now: false });
  assert.deepEqual([out.actions, out.waiting.length, out.held], [[], 2, [{ task: 3, cause: "run_stopped" }]]);
  g.no({ kind: "started", action: g.record(3).current[0].action.id }, "stopped");
  const done = g.ok(g.answer(first, { result: "done", summary: "Built", reply: [] }, g.work()));
  at(g, "Building", "check");
  assert.deepEqual([done.actions, done.waiting.length, done.held.map(h => [h.task, h.cause])], [[], 1, [[1, "run_stopped"], [3, "run_stopped"]]]);
});

test("a run stopped after the step still finishes a merge and its check", () => {
  const g = play([task(1), task(2)], { limits: { parallel: 2 } });
  g.toMerge();
  g.ok({ kind: "run_stopped", now: false });
  assert.deepEqual(g.roles(), ["script"]);
  g.script({ outcome: "merged" });
  assert.deepEqual(g.roles(), ["script"]);
  const end = g.pass();
  at(g, "Done", "merged");
  assert.deepEqual(end.held, [{ task: 2, cause: "run_stopped" }]);
});

test("a run stopped now takes running agents back, for good, and the next run offers them again", () => {
  const g = play([task(1)]);
  const action = g.start("builder"), event = g.answer(action, { result: "done", summary: "Built", reply: [] }, g.work());
  const out = g.ok({ kind: "run_stopped", now: true });
  assert.deepEqual([out.actions, out.waiting, out.held], [[], [], [{ task: 1, cause: "run_stopped" }]]);
  g.no(event, "stopped");
  g.ok({ kind: "run_stopped", now: false });
  assert.equal(g.state.stopped, "now");
  g.no(event, "stopped");
  g.no({ kind: "failed", action: action.id }, "stopped");
  const [again] = g.ok({ kind: "run_started", scope: null }).actions;
  assert.deepEqual([again, g.task().agentRuns], [action, 1]);
  g.no(event, "not been started");
  g.start("builder");
  g.ok(event);
  at(g, "Building", "check");
});

test("a run stopped now still lets a merge end", () => {
  const g = play([task(1)]);
  g.toMerge();
  const merge = g.start("script");
  assert.deepEqual(g.ok({ kind: "run_stopped", now: true }).waiting, [merge.id]);
  g.ok({ kind: "result", action: merge.id, sent: { action: merge.id, version: merge.version, result: { outcome: "merged" } } });
  at(g, "Review", "verify");
  assert.deepEqual(g.roles(), ["script"]);
});

test("an agent over its time is reported until it ends, and may still answer", () => {
  const g = play([task(1)]);
  const action = g.start("builder"), time = (ranMinutes, waitedMinutes) => ({ kind: "time", action: action.id, ranMinutes, waitedMinutes });
  for (const [ran, waited] of [[-1, 0], [5, -1], [5, 6], [NaN, 0], [5, NaN], ["40", 0], [40, "5"], [undefined, 0], [Infinity, 0], [null, 0]]) g.no(time(ran, waited));
  assert.deepEqual(g.ok(time(30, 0)).overTime, []);
  assert.deepEqual(g.ok(time(39, 9)).overTime, []);
  const over = g.ok(time(41, 10));
  assert.deepEqual([over.overTime, over.waiting], [[action.id], [action.id]]);
  assert.deepEqual(g.ok(time(1, 0)).overTime, [action.id]);
  assert.deepEqual(g.ok({ kind: "look" }).overTime, [action.id]);
  g.no({ kind: "time", action: "1-1-1-build-builder-9", ranMinutes: 1, waitedMinutes: 0 });
  const failed = g.ok({ kind: "failed", action: action.id });
  assert.deepEqual([failed.overTime, failed.actions.map(a => a.id)], [[], [failed.actions[0].id]]);
  const retry = g.start("builder");
  assert.deepEqual(g.ok({ kind: "time", action: retry.id, ranMinutes: 99, waitedMinutes: 0 }).overTime, [retry.id]);
  g.ok({ kind: "interrupted", action: retry.id });
  assert.deepEqual(g.ok({ kind: "look" }).overTime, []);
  g.start("builder");
  g.ok({ kind: "time", action: retry.id, ranMinutes: 99, waitedMinutes: 0 });
  g.ok(g.answer(retry, { result: "done", summary: "Built", reply: [] }, g.work()));
  at(g, "Building", "check");
  const check = g.start("script");
  g.no({ kind: "time", action: check.id, ranMinutes: 99, waitedMinutes: 0 }, "agent");
});

test("an agent that fails again after running over its time leaves the task stuck", () => {
  const g = play([task(1)]);
  for (let i = 0; i < 2; i++) {
    const action = g.start("builder");
    g.ok({ kind: "time", action: action.id, ranMinutes: 99, waitedMinutes: 0 });
    g.ok({ kind: "failed", action: action.id });
  }
  at(g, "Needs you", "question", { reason: STUCK });
});

test("a push that was stopped needs the owner, once, and the owner's answer gives a new attempt", () => {
  const g = play([task(1)]);
  g.build();
  const check = g.start("script"), event = { kind: "push_stopped", action: check.id };
  g.no({ kind: "owner", task: 1, name: "push_stopped" });
  g.no({ ...event, action: PII });
  g.ok(event);
  at(g, "Needs you", "question", { reason: "Weakens a protection" });
  const before = g.state;
  g.ok(event);
  assert.deepEqual(g.state, before);
  assert.deepEqual(g.state.endings, ["Weakens a protection"]);
  const [next] = g.ok({ kind: "owner", task: 1, name: "answered" }).actions;
  assert.equal(next.attempt, 2);
  const builder = g.start("builder");
  g.no({ kind: "push_stopped", action: builder.id });
});

test("a check after a merge that decides nothing pauses the run, and is offered again in the next", () => {
  const g = play([task(1), task(2), task(3)], { limits: { parallel: 2 } });
  g.toMerge();
  g.script({ outcome: "merged" });
  const verify = g.start("script"), builder = g.start("builder", 2);
  g.no({ kind: "undecided", action: builder.id }, "after a merge");
  const out = g.ok({ kind: "undecided", action: verify.id });
  assert.deepEqual([out.actions, out.waiting, out.pauses], [[], [builder.id], ["merge_undecided"]]);
  assert.deepEqual(out.held, [{ task: 1, cause: "merge_undecided" }, { task: 3, cause: "run_paused" }]);
  g.no({ kind: "started", action: verify.id }, "next run");
  g.ok(g.answer(builder, { result: "done", summary: "Built", reply: [] }, g.work()));
  assert.deepEqual(g.roles(), ["script"]);
  const resumed = g.ok({ kind: "run_started", scope: null });
  assert.deepEqual([resumed.pauses, resumed.actions.find(a => a.task === 1), g.state.undecided], [[], verify, []]);
});

test("an unknown usage pauses new tasks only", () => {
  const g = play([task(1), task(2)]);
  const action = g.start("builder");
  g.context.usedPercent = null;
  const out = g.ok({ kind: "look" });
  assert.deepEqual([out.pauses, out.held], [["usage_unknown"], [{ task: 2, cause: "run_paused" }]]);
  g.ok(g.answer(action, { result: "done", summary: "Built", reply: [] }, g.work()));
  assert.deepEqual(g.roles(), ["script"]);
  for (const usedPercent of [undefined, "5"]) {
    g.context.usedPercent = usedPercent;
    g.no({ kind: "look" });
  }
});

test("unknown events, bad inputs and bad task lists are refused", () => {
  const g = play([task(1)]);
  for (const kind of [PII, "toString", "__proto__", undefined, null, 3]) g.no({ kind });
  g.no(null);
  for (const context of [{ usedPercent: undefined }, { usedPercent: NaN }, { usedPercent: "5" }, { base: null }, { base: PII }]) {
    const good = g.context;
    g.context = { ...good, ...context };
    g.no({ kind: "look" });
    g.context = good;
  }
  assert.ok(newState([task(1, { blockedBy: [1] })]).problems.length);
  assert.ok(newState([task(1, { blockedBy: [2] })]).problems.length);
});
