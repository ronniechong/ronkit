import assert from "node:assert/strict";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, describe, test } from "node:test";
import { setStatus, taskLabels } from "./labels.mjs";
import { attemptComment, issuePosts, needsYouComment } from "./posts.mjs";
import { readIssues } from "./read-issues.mjs";
import { recover } from "./recover.mjs";
import { REASONS, RISKS, SIZES, TYPES, checkTasks } from "./shapes.mjs";
import { PRETEND_GH } from "./simulate/github.mjs";

const root = mkdtempSync(join(realpathSync(tmpdir()), "read-issues-test-"));
after(() => rmSync(root, { recursive: true, force: true }));

// The pretend `gh` sits behind a small wrapper that keeps a log of the questions, and can swap the memory after the first one.
const FILE = join(root, "gh.json"), LOG = `${FILE}.log`, SWAP = `${FILE}.swap`;
mkdirSync(join(root, "real")), mkdirSync(join(root, "bin"));
writeFileSync(join(root, "real", "gh"), PRETEND_GH);
writeFileSync(join(root, "bin", "gh"), `#!/usr/bin/env node
const fs = require("node:fs");
const input = fs.readFileSync(0, "utf8"), file = process.env.FAKE_GH;
const kind = input.includes("issue(number") ? "comments" : input.includes("milestone(number") ? "milestone" : "other";
const r = require("node:child_process").spawnSync(${JSON.stringify(join(root, "real", "gh"))}, process.argv.slice(2), { input, env: process.env, encoding: "utf8" });
fs.appendFileSync(file + ".log", kind + "\\n");
if (kind === "milestone" && fs.existsSync(file + ".swap")) fs.renameSync(file + ".swap", file);
process.stdout.write(r.stdout);
process.stderr.write(r.stderr);
process.exitCode = r.status;
`);
chmodSync(join(root, "real", "gh"), 0o755);
chmodSync(join(root, "bin", "gh"), 0o755);
process.env.PATH = `${join(root, "bin")}${delimiter}${process.env.PATH}`;
process.env.FAKE_GH = FILE;

const REPO = "jo-example/app", LOAD = "abcdef0123456789", OLD = "0123456789abcdef", LEAK = "Quokkaleak";
const mine = body => ({ body, viewerDidAuthor: true });
const other = body => ({ body, viewerDidAuthor: false });
const numberOf = key => Number(key.slice(1)) + (key[0] === "T" ? 10 : 0);

const postOf = (key, load) => {
  const isTask = key[0] === "T", head = { key, title: `Step ${key} ${LEAK}`, about: `What ${key} does ${LEAK}` };
  const posts = issuePosts({
    milestone: { title: "Sign in", goal: "People can sign in" }, deliverables: isTask ? [] : [head],
    tasks: isTask ? [{ ...head, doneWhen: ["it works"], proveIt: "run the tests", files: ["src/a.js"], follow: ["src/b.js"], decisions: ["none"], notIncluded: ["extras"] }] : []
  }, load);
  return isTask ? posts.tasks[0] : posts.deliverables[0];
};

const LOOKS = { type: "feature", areas: ["core"], size: "S", risk: "low" };
// A task issue as the pretend GitHub keeps it. `status` and `stopped` become labels, as the factory writes them.
function taskIssue(key, spec = {}) {
  const { status = "Ready", stopped = false, load = LOAD, blockedBy = [], comments = [], author = true, parent = 1001, ...kinds } = spec;
  const number = spec.number ?? numberOf(key), state = spec.state ?? (status === "Done" ? "CLOSED" : "OPEN");
  return {
    id: 1000 + number, number, title: `Step ${key} ${LEAK}`, body: spec.body ?? postOf(key, load).body, state,
    stateReason: spec.stateReason ?? (state === "CLOSED" ? "COMPLETED" : null), author,
    labels: spec.labels ?? setStatus(taskLabels({ ...LOOKS, ...kinds }), { status, stopped }),
    parent, blockedBy: blockedBy.map(b => typeof b === "string" ? 1000 + numberOf(b) : b), milestone: 1, comments
  };
}
const deliverable = (key = "D1", load = LOAD) => ({
  id: 1000 + numberOf(key), number: numberOf(key), title: `Step ${key} ${LEAK}`, body: postOf(key, load).body, state: "OPEN", stateReason: null,
  author: true, labels: [], parent: null, blockedBy: [], milestone: 1, comments: []
});
const stateOf = (issues, over = {}) => ({
  pageSize: 100, queryFails: false, milestones: [{ number: 1, title: "Sign in", state: "OPEN" }], issues, changes: 0, log: [], stray: [], ...over
});
const tasksOf = (...specs) => stateOf([deliverable(), ...specs.map(([key, spec]) => taskIssue(key, spec))]);

const callsOf = kind => existsSync(LOG) ? readFileSync(LOG, "utf8").split("\n").filter(k => k === kind).length : 0;
// Reads the pretend GitHub. Reading must never change it.
function read(state, { number = 1, swap } = {}) {
  writeFileSync(FILE, JSON.stringify(state));
  rmSync(LOG, { force: true });
  rmSync(SWAP, { force: true });
  if (swap) writeFileSync(SWAP, JSON.stringify(swap));
  const result = readIssues(REPO, number), after = JSON.parse(readFileSync(FILE, "utf8"));
  assert.deepEqual([after.changes, after.log, after.stray], [0, [], []]);
  return result;
}
const good = (state, options) => {
  const result = read(state, options);
  assert.equal(result.problems, undefined, result.problems?.join("; "));
  return result;
};
// Every issue gets texts that must never come back in a problem.
const bad = (state, options) => {
  for (const issue of state.issues) issue.comments = [...(issue.comments ?? []), mine(`note ${LEAK}`), other(`note ${LEAK}`)];
  const result = read(state, options);
  assert.equal(Object.keys(result).join(), "problems");
  assert.equal(callsOf("milestone") >= 2, true, "a problem is read twice");
  assert.equal(JSON.stringify(result).toLowerCase().includes(LEAK.toLowerCase()), false, "a problem repeats a text");
  return result.problems;
};

const want = (number, over = {}) => ({
  number, ...LOOKS, wave: 1, blockedBy: [], status: "Ready", stopped: false, reason: null, inMilestoneBranch: false, pullRequest: null,
  lastAttempt: 0, newComments: [], ...over
});
const ask = (reason, attempt = 1) => needsYouComment({
  task: 11, attempt, round: 1, reason,
  ...(reason === "Agents are stuck" ? {} : reason === "Ready for you to merge" ? { pullRequest: 5, notChecked: [] } : { ask: "Please decide" })
});

describe("every status", () => {
  const FIXED = ask("Ready for you to merge");
  const cases = [
    ["Backlog", {}, 0], ["Ready", {}, 0], ["Building", {}, 1], ["Review", {}, 1],
    ["Needs you", { comments: [mine(FIXED)] }, 1, "Ready for you to merge"],
    ["Done", {}, 1], ["Done", { stateReason: "NOT_PLANNED" }, 1]
  ];
  for (const [status, over, lastAttempt, reason = null] of cases)
    for (const stopped of [false, true])
      test(`${status}${over.stateReason ? " (not planned)" : ""}${stopped ? ", stopped" : ""}`, () => {
        const result = good(tasksOf(["T1", {}], ["T2", { status, stopped, blockedBy: ["T1"], ...over }], ["T3", { blockedBy: ["T1", "T2"] }], ["T4", { blockedBy: ["T1"] }]));
        assert.deepEqual(result.found, [
          want(11), want(12, { status, stopped, reason, lastAttempt, wave: 2, blockedBy: [11] }),
          want(13, { wave: 3, blockedBy: [11, 12] }), want(14, { wave: 2, blockedBy: [11] })
        ]);
        assert.deepEqual([result.title, result.state, result.load], ["Sign in", "OPEN", LOAD]);
        const { tasks } = recover({ saved: null, found: result.found });
        assert.deepEqual(checkTasks(tasks), []);
      });
});

describe("reasons", () => {
  for (const reason of REASONS)
    test(reason, () => {
      const result = good(tasksOf(["T1", { status: "Needs you", comments: [mine(ask(reason))] }]));
      assert.equal(result.found[0].reason, reason);
      assert.deepEqual(checkTasks(recover({ saved: null, found: result.found }).tasks), []);
    });
  test("Needs you without a comment has no reason, and recover still gives a good task", () => {
    const { found } = good(tasksOf(["T1", { status: "Needs you" }]));
    assert.equal(found[0].reason, null);
    const { tasks } = recover({ saved: null, found });
    assert.deepEqual([checkTasks(tasks), tasks[0].reason], [[], "Agents are stuck"]);
  });
  for (const status of ["Backlog", "Ready", "Building", "Review", "Done"])
    test(`no reason once the task is ${status}`, () => {
      const { found } = good(tasksOf(["T1", { status, comments: [mine(ask("Costs money"))] }]));
      assert.equal(found[0].reason, null);
    });
});

describe("comment rows", () => {
  const rows = comments => good(tasksOf(["T1", { status: "Needs you", comments }])).found[0].newComments;
  const asked = mine(ask("Costs money"));
  test("owner, factory and unsure, one row each", () => {
    assert.deepEqual(rows([asked, mine("Go ahead"), mine(attemptComment(2)), mine("**Factory** · something"), mine("> Factory\n> quoted")]),
      ["owner", "factory", "unsure", "unsure"]);
  });
  test("a comment from someone else is ignored", () => {
    assert.deepEqual(rows([other("Go ahead"), asked, other("Me too"), mine("Go ahead"), other(ask("Costs money"))]), ["owner"]);
  });
  test("only comments after the newest needs-you comment count", () => {
    const comments = [mine("early"), mine(ask("Cannot be undone")), mine("middle"), mine(attemptComment(3)), asked, mine("late")];
    const { found } = good(tasksOf(["T1", { status: "Needs you", comments }]));
    assert.deepEqual([found[0].newComments, found[0].reason], [["owner"], "Costs money"]);
  });
  test("nothing after the needs-you comment gives no rows", () => assert.deepEqual(rows([mine("early"), asked]), []));
  test("without a needs-you comment every comment is unsure", () => {
    assert.deepEqual(rows([mine("Hello"), mine(attemptComment(2)), other("Hi")]), ["unsure", "unsure"]);
    assert.deepEqual(good(tasksOf(["T1", { status: "Building", comments: [mine("Hello")] }])).found[0].newComments, ["unsure"]);
  });
});

describe("last attempt", () => {
  const attempts = (status, comments = []) => good(tasksOf(["T1", { status, comments }])).found[0].lastAttempt;
  for (const [status, expected] of [["Backlog", 0], ["Ready", 0], ["Building", 1], ["Review", 1], ["Needs you", 1], ["Done", 1]])
    test(`${status} with no attempt comment is ${expected}`, () => assert.equal(attempts(status), expected));
  test("Ready that needed the owner before is 1", () => assert.equal(attempts("Ready", [mine(ask("Costs money")), mine("ok")]), 1));
  test("the highest attempt comment wins", () => {
    assert.equal(attempts("Building", [mine(attemptComment(2)), mine(attemptComment(4)), mine(attemptComment(3))]), 4);
    assert.equal(attempts("Ready", [mine(attemptComment(3))]), 3);
    assert.equal(attempts("Needs you", [mine(ask("Costs money")), mine(attemptComment(2))]), 2);
  });
  test("a needs-you comment counts with its own attempt", () => {
    assert.equal(attempts("Needs you", [mine(ask("Costs money", 4))]), 4);
    assert.equal(attempts("Ready", [mine(ask("Costs money", 3)), mine("ok")]), 3);
    assert.equal(attempts("Needs you", [mine(attemptComment(5)), mine(ask("Costs money", 2))]), 5);
    assert.equal(attempts("Needs you", [mine(attemptComment(2)), mine(ask("Costs money", 6))]), 6);
    assert.equal(attempts("Building", [other(ask("Costs money", 7))]), 1);
  });
  test("an attempt comment from someone else does not count", () => assert.equal(attempts("Building", [other(attemptComment(5))]), 1));
});

describe("many tasks and comments", () => {
  test("130 tasks over several pages", () => {
    const keys = Array.from({ length: 130 }, (_, i) => `T${i + 1}`);
    const specs = keys.map((key, i) => [key, i % 10 === 9 ? { blockedBy: [keys[i - 1]], status: "Backlog" } : {}]);
    const result = good(stateOf([deliverable(), ...specs.map(([key, spec]) => taskIssue(key, spec))], { pageSize: 50 }));
    assert.equal(callsOf("milestone"), 3);
    assert.deepEqual(result.found.map(t => t.number), keys.map(numberOf));
    assert.deepEqual([result.tasks.length, result.deliverables.length], [130, 1]);
    assert.deepEqual(result.found.filter(t => t.wave === 2).map(t => t.number), keys.filter((_, i) => i % 10 === 9).map(numberOf));
  });
  for (const [pageSize, total] of [[20, 60], [100, 130]])
    test(`${total} comments, the needs-you and attempt comments among the oldest, pages of ${pageSize}`, () => {
      const comments = [mine(attemptComment(3)), mine(ask("Costs money")), ...Array.from({ length: total - 2 }, (_, i) => mine(`answer ${i}`))];
      const result = good(stateOf([deliverable(), taskIssue("T1", { status: "Needs you", comments })], { pageSize }));
      const [found] = result.found;
      assert.deepEqual([found.reason, found.lastAttempt, found.newComments.length], ["Costs money", 3, total - 2]);
      assert.deepEqual(found.newComments.filter(row => row !== "owner"), []);
      assert.equal(result.tasks[0].comments.length, total);
      assert.equal(callsOf("comments"), Math.ceil(total / pageSize));
    });
  test("exactly 50 comments need no second look", () => {
    const comments = [mine(ask("Costs money")), ...Array.from({ length: 49 }, () => mine("answer"))];
    const result = good(tasksOf(["T1", { status: "Needs you", comments }]));
    assert.deepEqual([callsOf("comments"), result.found[0].newComments.length], [0, 49]);
  });
});

describe("a problem is read twice", () => {
  const broken = () => tasksOf(["T1", { labels: ["type:feature", "size:S", "risk:low"] }], ["T2", {}]);
  test("wrong status: none, two, or closed with one", () => {
    const cases = [
      [{ labels: ["type:feature", "size:S", "risk:low"] }, "#12: it is open but has no status"],
      [{ labels: [...setStatus(taskLabels(LOOKS), { status: "Ready", stopped: false }), "status:building"] }, "#12: it has more than one status: Ready, Building"],
      [{ labels: setStatus(taskLabels(LOOKS), { status: "Ready", stopped: false }), state: "CLOSED" }, "#12: it is closed but still has a status: Ready"]
    ];
    for (const [spec, text] of cases) {
      const problems = bad(tasksOf(["T1", {}], ["T2", spec]));
      assert.deepEqual(problems, [text]);
      assert.equal(callsOf("milestone"), 2);
    }
  });
  test("a problem is read exactly twice", () => {
    read(broken());
    assert.equal(callsOf("milestone"), 2);
  });
  test("a good result is read once", () => {
    good(tasksOf(["T1", {}]));
    assert.equal(callsOf("milestone"), 1);
  });
  test("a status that is wrong only on the first read gives a good result", () => {
    const result = good(broken(), { swap: tasksOf(["T1", {}], ["T2", {}]) });
    assert.deepEqual(result.found.map(t => [t.number, t.status]), [[11, "Ready"], [12, "Ready"]]);
    assert.equal(callsOf("milestone"), 2);
  });
  test("a problem that stays is still reported after the second read", () => {
    const state = broken();
    assert.deepEqual(read(state, { swap: state }), { problems: ["#11: it is open but has no status"] });
  });
});

describe("other problems", () => {
  const one = (state, pattern) => {
    const problems = bad(state);
    assert.equal(problems.length, 1, problems.join("; "));
    assert.match(problems[0], pattern);
    return problems[0];
  };
  const KNOWN = { type: TYPES, size: SIZES, risk: RISKS }, TWO = { type: "type:bug", size: "size:M", risk: "risk:high" };
  for (const kind of Object.keys(KNOWN))
    for (const [what, change] of [
      ["missing", labels => labels.filter(l => !l.startsWith(`${kind}:`))],
      ["twice", labels => [...labels, TWO[kind]]],
      ["unknown", labels => labels.map(l => l.startsWith(`${kind}:`) ? `${kind}:${LEAK}` : l)]
    ])
      test(`${kind} label ${what}`, () => {
        const labels = change(setStatus(taskLabels(LOOKS), { status: "Ready", stopped: false }));
        const text = one(tasksOf(["T1", { labels }]), /^#11: it needs exactly one of these labels: /);
        assert.equal(text, `#11: it needs exactly one of these labels: ${KNOWN[kind].map(n => `${kind}:${n}`).join(", ")}`);
      });
  test("capitals in labels are accepted", () => {
    const labels = ["Type:Bug", "SIZE:s", "Risk:HIGH", "Area:Core", "Status:Ready"];
    const { found } = good(tasksOf(["T1", { labels }]));
    assert.deepEqual(found, [want(11, { type: "bug", size: "S", risk: "high", areas: ["core"] })]);
  });
  test("a loop of three", () => {
    const text = one(tasksOf(["T1", { blockedBy: ["T3"] }], ["T2", { blockedBy: ["T1"] }], ["T3", { blockedBy: ["T2"] }]), /in a loop: #1[123] -> #1[123] -> #1[123] -> #1[123]\./);
    for (const n of [11, 12, 13]) assert.match(text, new RegExp(`#${n}`));
  });
  test("waiting for an open issue outside the tasks is a problem", () => {
    const outside = { ...taskIssue("T9", { number: 90 }), milestone: null, title: LEAK };
    const state = tasksOf(["T1", { blockedBy: [outside.id] }]);
    state.issues.push(outside);
    one(state, /^#11: it waits for issues that are not tasks of this milestone: #90\./);
  });
  test("waiting for a closed issue outside the tasks is ignored", () => {
    const outside = { ...taskIssue("T9", { number: 90, status: "Done" }), milestone: null };
    const state = tasksOf(["T1", { blockedBy: [outside.id] }]);
    state.issues.push(outside);
    assert.deepEqual(good(state).found, [want(11)]);
  });
  test("more than 50 blockers", () => {
    const outside = Array.from({ length: 51 }, (_, i) => ({ ...taskIssue("T9", { number: 100 + i, status: "Done" }), milestone: null }));
    const state = tasksOf(["T1", { blockedBy: outside.map(o => o.id) }]);
    state.issues.push(...outside);
    one(state, /^#11: it waits for too many issues/);
  });
  test("a task whose marker is gone but still has a status label", () => {
    for (const body of ["Just words", "<!-- factory {broken} -->"]) {
      const text = one(tasksOf(["T1", {}], ["T2", { body }]), /^these look like tasks, but the hidden line .*: #12\./);
      assert.equal(text.includes("#11"), false);
    }
  });
  test("a lost marker without a status label, or on a given-up issue, is ignored", () => {
    const labels = taskLabels(LOOKS);
    const state = tasksOf(["T1", {}], ["T2", { body: "Just words", labels }], ["T3", { body: "Just words", status: "Ready", state: "CLOSED", stateReason: "NOT_PLANNED" }]);
    assert.deepEqual(good(state).found.map(t => t.number), [11]);
  });
  test("two active issues with the same key", () => {
    one(tasksOf(["T1", {}], ["T1", { number: 21 }], ["T2", {}]), /^these are the same task: #11, #21\./);
  });
  test("an active issue wins over one closed as not planned with the same key", () => {
    const result = good(tasksOf(["T1", { status: "Done", stateReason: "NOT_PLANNED" }], ["T1", { number: 21 }]));
    assert.deepEqual(result.found.map(t => [t.number, t.status]), [[21, "Ready"]]);
    assert.deepEqual(result.tasks.map(t => t.number), [21]);
  });
  test("two loads active", () => {
    one(tasksOf(["T1", {}], ["T2", { load: OLD }]), /more than one load: #1, #11, #12\. Close the wrong ones as "not planned"$/);
  });
  test("an old load closed as not planned is ignored", () => {
    const old = { status: "Done", stateReason: "NOT_PLANNED", load: OLD };
    const result = good(tasksOf(["T1", { ...old, number: 31 }], ["T2", { ...old, number: 32 }], ["T1", {}], ["T2", { blockedBy: ["T1"] }]));
    assert.deepEqual([result.load, result.found.map(t => t.number)], [LOAD, [11, 12]]);
  });
  test("markers written by someone else are ignored", () => {
    const state = tasksOf(["T1", {}], ["T1", { number: 21, author: false, labels: [] }], ["T5", { number: 25, author: false, labels: [], load: OLD }]);
    const result = good(state);
    assert.deepEqual([result.found.map(t => t.number), result.tasks.map(t => t.number)], [[11], [11]]);
  });
  test("no loaded issues, or no tasks", () => {
    one(stateOf([{ ...taskIssue("T1"), body: "Plain" }]), /^this milestone has no issues made by \/factory:load$/);
    one(stateOf([]), /^this milestone has no issues made by/);
    one(stateOf([deliverable()]), /^this milestone has no tasks$/);
  });
  test("no such milestone number", () => {
    assert.deepEqual(bad(tasksOf(["T1", {}]), { number: 7 }), ["GitHub has no milestone with this number"]);
  });
  test("GitHub failing every time", () => {
    const problems = bad(stateOf([deliverable(), taskIssue("T1")], { queryFails: true }));
    assert.deepEqual([problems.length, problems[0].startsWith("GitHub did not show what is there.")], [1, true]);
  });
  test("GitHub failing a few times still works", () => {
    for (const queryFails of [1, 2, 3]) assert.deepEqual(good(stateOf([deliverable(), taskIssue("T1")], { queryFails })).found, [want(11)]);
    assert.equal(read(stateOf([deliverable(), taskIssue("T1")], { queryFails: 4 })).problems?.length, 1);
  });
});

describe("what is given back", () => {
  test("a closed milestone", () => {
    const state = tasksOf(["T1", {}]);
    state.milestones[0] = { number: 1, title: "Old one", state: "CLOSED" };
    const result = good(state);
    assert.deepEqual([result.state, result.title], ["CLOSED", "Old one"]);
  });
  test("tasks and deliverables are the issues themselves, oldest first", () => {
    const comments = [mine("hello"), other("hi")];
    const state = stateOf([
      deliverable("D1"), deliverable("D2"),
      taskIssue("T2", { parent: 1002, comments }), taskIssue("T1", { status: "Building" }), taskIssue("T3", { status: "Done", stateReason: "NOT_PLANNED", parent: 1002 })
    ]);
    state.issues.reverse();
    const result = good(state);
    const plain = (issue, key, parent) => ({
      number: issue.number, id: issue.id, key, title: issue.title, body: issue.body, state: issue.state, stateReason: issue.stateReason,
      labels: issue.labels, parent, comments: issue.comments
    });
    const by = key => state.issues.find(i => i.number === numberOf(key));
    assert.deepEqual(result.tasks, [plain(by("T1"), "T1", 1), plain(by("T2"), "T2", 2), plain(by("T3"), "T3", 2)]);
    assert.deepEqual(result.deliverables, [plain(by("D1"), "D1", null), plain(by("D2"), "D2", null)]);
    assert.deepEqual(result.tasks[1].comments, comments);
    assert.deepEqual(result.found.map(t => t.number), [11, 12, 13]);
  });
  test("reading changes nothing, whatever the result", () => {
    for (const state of [tasksOf(["T1", {}]), tasksOf(["T1", { labels: [] }]), stateOf([])]) {
      read(state);
      assert.equal(JSON.parse(readFileSync(FILE, "utf8")).changes, 0);
    }
  });
});
