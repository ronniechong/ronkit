import assert from "node:assert/strict";
import { test } from "node:test";
import { checkAction, checkAnswer, checkScriptResult, checkTask, checkTasks } from "./shapes.mjs";

const SHA = "a1b2c3d4e5".repeat(4);
const PII = "jo@example.com", PLAIN_NAME = "JoExample";
const STATUSES = {
  "Backlog": ["waiting"], "Ready": ["waiting"], "Building": ["build", "check", "fix"],
  "Review": ["review", "gate", "merge", "verify"], "Needs you": ["question", "ready_to_merge"], "Done": ["merged", "cancelled"]
};
const REVIEWERS = ["security_quick", "security", "code", "ui", "qa"];
const PAIRS = [["build", "builder"], ["fix", "builder"], ...REVIEWERS.map(r => ["review", r]), ["gate", "gatekeeper"],
  ["check", "script"], ["merge", "script"], ["verify", "script"]];
const NASTY = [null, 0, -1, 1.5, "text", true, [], [null], [[]], {}, JSON.parse('{"toString":1}'),
  JSON.parse('{"__proto__":{"a":1}}'), JSON.parse('{"hasOwnProperty":null}'), JSON.parse('{"constructor":{"x":1}}')];

const task = (status, step, more = {}) => ({
  number: 3, type: "feature", areas: ["docs"], size: "S", risk: "low", wave: 1, blockedBy: [2], status, step, stopped: false,
  attempt: 1, round: 1, checkFixes: 0, lastTry: false, agentRuns: 0, version: SHA, files: ["notes.md"],
  findings: [{ id: 1, role: "code", level: "must_fix", text: "Fix it", file: "notes.md", state: "open" }],
  ...(status === "Needs you" && { reason: "Costs money" }), ...more
});
const action = (step, role, more = {}) =>
  ({ id: `3-1-2-${step}-${role}-1`, task: 3, attempt: 1, round: 2, step, role, try: 1, version: SHA, ...more });
const sent = body => ({ action: "3-1-2-build-builder-1", version: SHA, ...body });
const reply = [{ finding: 1, outcome: "fixed", note: "Done" }];
const recheck = [{ finding: 1, outcome: "open" }];
const review = (verdict, level, file) => ({ verdict, summary: "Looks fine", findings: [{ level, text: "Rename it", file }], recheck });
const gate = (verdict, more) => ({ verdict, summary: "Checked", reasons: [], recheck, ...more });
const ask = { reason: "Costs money", ask: "May we spend it?" };

const ANSWERS = [
  ["builder", { result: "done", summary: "Built", reply }],
  ["builder", { result: "ask", summary: "Stuck", reply: [], ...ask }],
  ["builder", { result: "too_big", summary: "Large", reply: [] }],
  ...REVIEWERS.flatMap(r => [[r, review("pass", "suggestion", null)], [r, review("fail", "must_fix", "a.js")]]),
  ["gatekeeper", gate("safe")],
  ["gatekeeper", gate("not_yet", { reasons: ["Tests are thin"] })],
  ["gatekeeper", gate("person", ask)]
];
const RESULTS = [
  ["check", { outcome: "passed" }], ["check", { outcome: "failed", failed: ["lint"] }],
  ["merge", { outcome: "merged" }], ["merge", { outcome: "conflict" }], ["merge", { outcome: "checks_failed", failed: ["unit"] }],
  ["verify", { outcome: "passed" }], ["verify", { outcome: "failed", failed: ["smoke"] }]
];

const cases = [
  ...Object.entries(STATUSES).flatMap(([status, steps]) => steps.map(step =>
    ({ name: `task ${status}/${step}`, root: "task", run: checkTask, good: task(status, step) }))),
  ...PAIRS.map(([step, role]) => ({ name: `action ${step}/${role}`, root: "action", run: checkAction, good: action(step, role) })),
  ...ANSWERS.map(([role, answer]) => ({ name: `${role} ${answer.result ?? answer.verdict}`, root: "sent", run: v => checkAnswer(role, v), good: sent({ answer }) })),
  ...RESULTS.map(([step, result]) => ({ name: `${step} ${result.outcome}`, root: "sent", run: v => checkScriptResult(step, v), good: sent({ result }) }))
];

const keys = (v, p = []) => v && typeof v === "object" ? Object.keys(v).flatMap(k => [[...p, k], ...keys(v[k], [...p, k])]) : [];
const get = (v, p) => p.reduce((n, k) => n[k], v);
const label = (root, good, p) => p.reduce(([at, n], k) => [at + (Array.isArray(n) ? `[${k}]` : `.${k}`), n[k]], [root, good])[0];
const edit = (good, p, fn) => { const copy = structuredClone(good); fn(get(copy, p.slice(0, -1)), p.at(-1)); return copy; };
const put = (o, k, v) => Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
const objects = good => [[], ...keys(good)].filter(p => { const v = get(good, p); return v && typeof v === "object" && !Array.isArray(v); });
const withExtra = (good, p, key) => { const copy = structuredClone(good); put(get(copy, p), key, 1); return copy; };
const refused = (problems, ...names) => {
  assert.ok(problems.length > 0, "expected problems");
  for (const name of names) assert.ok(problems.some(p => p.includes(name)), `no problem names ${name}: ${problems}`);
};

test("every good example is accepted", () => {
  for (const c of cases) assert.deepEqual(c.run(c.good), [], c.name);
});

test("a missing, wrong or extra field is refused, and its place is named", () => {
  for (const c of cases) for (const p of keys(c.good)) {
    const name = label(c.root, c.good, p);
    if (!Array.isArray(get(c.good, p.slice(0, -1)))) refused(c.run(edit(c.good, p, (o, k) => delete o[k])), name);
    refused(c.run(edit(c.good, p, (o, k) => { o[k] = {}; })), name);
  }
  for (const c of cases) for (const p of objects(c.good)) for (const key of ["extra_field", "toString", "__proto__"])
    refused(c.run(withExtra(c.good, p, key)), `${label(c.root, c.good, p)} must not have an unknown field`);
});

test("a known field in the wrong place is named", () => {
  const known = new Set(cases.flatMap(c => keys(c.good).map(p => p.at(-1))).filter(key => !/^\d+$/.test(key)));
  for (const key of known) {
    const [c, p] = cases.flatMap(c => objects(c.good).map(p => [c, p])).find(([c, p]) => !Object.hasOwn(get(c.good, p), key));
    refused(c.run(withExtra(c.good, p, key)), `${label(c.root, c.good, p)} must not have the field "${key}"`);
  }
});

test("personal data in any value or key name is never repeated", () => {
  const all = [];
  for (const c of cases) {
    for (const p of keys(c.good)) all.push(c.run(edit(c.good, p, (o, k) => { o[k] = PII; })));
    for (const p of objects(c.good)) for (const name of [PII, PLAIN_NAME]) all.push(c.run(withExtra(c.good, p, name)));
    all.push(c.run(PII));
  }
  for (const name of [PII, `${PII}-9`]) all.push(checkAnswer(name, sent({})), checkScriptResult(name, sent({})), checkTasks([task("Ready", name)]));
  all.push(checkTasks([task("Ready", "waiting", { number: PII })]), checkTasks([task("Ready", "waiting", { blockedBy: [PII] })]));
  assert.ok(all.every(Array.isArray));
  assert.ok(all.some(p => p.length));
  for (const name of [PII, PLAIN_NAME]) assert.equal(JSON.stringify(all).includes(name), false);
});

test("no JSON value, anywhere, makes a check throw", () => {
  for (const c of cases) for (const bad of NASTY) {
    assert.ok(Array.isArray(c.run(bad)));
    for (const p of keys(c.good)) assert.ok(Array.isArray(c.run(edit(c.good, p, (o, k) => { o[k] = bad; }))), c.name);
  }
  for (const bad of NASTY) for (const out of [checkAnswer(bad, sent({})), checkScriptResult(bad, sent({})), checkTasks([bad]), checkTasks([task("Ready", "waiting", { blockedBy: [bad] })])])
    assert.ok(out.length);
  for (const bad of NASTY) assert.ok(Array.isArray(checkTasks(bad)));
});

test("a step must belong to its status", () => {
  for (const [status, steps] of Object.entries(STATUSES)) for (const step of Object.values(STATUSES).flat().filter(s => !steps.includes(s)))
    refused(checkTask(task(status, step)), "task.step");
  for (const step of ["bogus", "toString", "__proto__"]) refused(checkTask(task("Ready", step)), "task.step");
  refused(checkTask(task("Bogus", "waiting")), "task.status");
});

test("a role must belong to its step, and unknown ones are refused", () => {
  const roles = [...new Set(PAIRS.map(p => p[1])), "bogus", "toString", "constructor"];
  for (const step of new Set(PAIRS.map(p => p[0]))) for (const role of roles)
    if (!PAIRS.some(p => p[0] === step && p[1] === role)) refused(checkAction(action(step, role)), "action.role");
  for (const step of ["bogus", "toString", "__proto__"]) refused(checkAction(action(step, "builder")), "action.step");
});

test("an action's id must match its other parts", () => {
  for (const change of [{ task: 4 }, { attempt: 2 }, { round: 3 }, { try: 2 }, { step: "fix" }, { id: "x" }])
    refused(checkAction(action("build", "builder", change)), "action.id");
  refused(checkAction(action("review", "code", { role: "qa" })), "action.id");
});

test("fields that belong only with certain values", () => {
  const person = more => sent({ answer: gate("person", { ...ask, ...more }) });
  const rows = [
    [checkTask(task("Building", "build", { reason: "Costs money" })), "reason"],
    ...["Agents are stuck", "Ready for you to merge"].flatMap(reason => [
      [checkAnswer("builder", sent({ answer: { result: "ask", summary: "s", reply: [], ...ask, reason } })), "reason"],
      [checkAnswer("gatekeeper", person({ reason })), "reason"]]),
    [checkAnswer("builder", sent({ answer: { result: "done", summary: "s", reply, ...ask } })), "reason", "ask"],
    [checkAnswer("code", sent({ answer: { ...review("pass", "suggestion", null), ...ask } })), "reason", "ask"],
    [checkAnswer("gatekeeper", sent({ answer: gate("safe", ask) })), "reason", "ask"],
    [checkAnswer("gatekeeper", sent({ answer: gate("not_yet", ask) })), "reason", "ask"],
    [checkAnswer("gatekeeper", sent({ answer: gate("not_yet") })), "reasons"],
    [checkAnswer("gatekeeper", sent({ answer: gate("not_yet", { reasons: [" "] }) })), "reasons"],
    ...[["check", "passed"], ["verify", "passed"], ["merge", "merged"], ["merge", "conflict"]].map(([step, outcome]) =>
      [checkScriptResult(step, sent({ result: { outcome, failed: ["x"] } })), "failed"]),
    ...[["check", "failed"], ["verify", "failed"], ["merge", "checks_failed"]].flatMap(([step, outcome]) => [
      [checkScriptResult(step, sent({ result: { outcome } })), "failed"],
      [checkScriptResult(step, sent({ result: { outcome, failed: [] } })), "failed"]])
  ];
  for (const [problems, ...names] of rows) refused(problems, ...names);
  for (const reason of ["Needs an account or key", "Agents are stuck", "Ready for you to merge"])
    assert.deepEqual(checkTask(task("Needs you", "question", { reason })), []);
});

const t = (number, ...blockedBy) => task("Ready", "waiting", { number, blockedBy });

test("tasks that wait on each other in a line or a diamond are fine", () => {
  assert.deepEqual(checkTasks([t(11), t(12, 11), t(13, 12)]), []);
  assert.deepEqual(checkTasks([t(11), t(12, 11), t(13, 11), t(14, 12, 13)]), []);
  assert.deepEqual(checkTasks([]), []);
});

test("bad task lists are refused with the numbers named", () => {
  refused(checkTasks([t(11), t(11)]), "11");
  refused(checkTasks([t(11, 99)]), "11", "99");
  refused(checkTasks([t(11, 11)]), "11");
  refused(checkTasks([t(11, 12), t(12, 11)]), "11", "12");
  refused(checkTasks({}), "list");
  refused(checkTasks([t(11), { number: 12 }]), "tasks[1]");
});

test("the loop shown is only the loop, not tasks hanging off it", () => {
  const problems = checkTasks([t(24, 21), t(25, 24), t(21, 23, 28), t(22, 21), t(23, 22), t(28)]);
  refused(problems, "21", "22", "23");
  for (const other of ["24", "25", "28"]) assert.equal(problems.join("\n").includes(other), false, other);
});

test("an answer is not a script result, nor one role's answer another's", () => {
  for (const [role, answer] of ANSWERS) {
    for (const step of ["check", "merge", "verify"]) refused(checkScriptResult(step, sent({ answer })));
    for (const [other, body] of ANSWERS) {
      const kind = r => REVIEWERS.includes(r) ? "reviewer" : r;
      if (kind(role) !== kind(other)) refused(checkAnswer(other, sent({ answer })));
    }
  }
  for (const [, result] of RESULTS) for (const [role] of ANSWERS) refused(checkAnswer(role, sent({ result })));
  for (const [a, resultA] of RESULTS) for (const [b] of RESULTS)
    if ((a === "merge") !== (b === "merge")) refused(checkScriptResult(b, sent({ result: resultA })));
});

test("script steps and roles refuse agent answers, agent roles refuse script results", () => {
  const answer = ANSWERS[0][1];
  for (const name of ["script", "check", "merge", "verify", "build", "bogus", "toString", "__proto__", "constructor"])
    refused(checkAnswer(name, sent({ answer })));
  for (const name of ["builder", "gatekeeper", "code", "build", "review", "gate", "script", "bogus", "toString", "__proto__"])
    refused(checkScriptResult(name, sent({ result: { outcome: "passed" } })));
});
