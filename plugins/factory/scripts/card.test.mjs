import assert from "node:assert/strict";
import { test } from "node:test";
import { advance, newState } from "./engine.mjs";
import { logEntries, makeCard, passageId } from "./card.mjs";
import { LONGEST_BODY, readMarker } from "./posts.mjs";
import { recover } from "./recover.mjs";
import { joinSettings } from "./settings.mjs";
import { simulate } from "./simulate/milestone.mjs";

const SETTINGS = joinSettings().settings;
const MERGING = { ...SETTINGS, commands: { ...SETTINGS.commands, test: "npm test" } };
const sha = n => n.toString(16).padEnd(40, "0");
const freeze = value => {
  if (value && typeof value === "object") Object.values(value).forEach(freeze);
  return Object.freeze(value);
};
const task = (number, over = {}) => ({
  number, type: "chore", areas: [], size: "S", risk: "low", wave: 1, blockedBy: [], status: "Ready", step: "waiting", stopped: false,
  attempt: 1, round: 1, checkFixes: 0, lastTry: false, agentRuns: 0, version: null, files: [], findings: [], ...over
});

// Plays real events through the real rules, and keeps the log of each task as the entries come.
function play(tasks, settings = SETTINGS) {
  const run = { state: newState(tasks).state, logs: {}, settings, model: "test-model", clock: Date.UTC(2026, 5, 1, 10, 0), versions: 1, entries: [] };
  const open = number => run.state.records[number].current.filter(e => !e.result).map(e => e.action);
  run.send = (event, more = {}) => {
    const before = freeze(run.state), result = advance(before, event, { settings: freeze(run.settings), usedPercent: 0, base: sha(1) });
    run.clock += 5 * 60_000;
    run.entries = logEntries(before, freeze(structuredClone(event)), freeze(result.state), run.settings, { at: run.clock, startedAt: run.clock - 3 * 60_000, model: run.model, ...more });
    for (const { task: number, entry } of run.entries) (run.logs[number] ??= []).push(entry);
    run.state = result.state;
    return result;
  };
  run.log = number => run.logs[number] ?? [];
  run.task = number => run.state.tasks.find(t => t.number === number);
  const start = (number, role, step) => {
    const action = open(number).find(a => a.role === role && (step === undefined || a.step === step));
    assert.ok(action, `no ${role} to start for ${number}`);
    run.send({ kind: "started", action: action.id });
    return action;
  };
  run.begin = (scope = null) => run.send({ kind: "run_started", scope });
  run.agent = (number, role, answer, { work, more } = {}) => {
    const action = start(number, role);
    return run.send({ kind: "answer", action: action.id, sent: { action: action.id, version: action.version, answer }, ...(work && { work }) }, more);
  };
  run.build = (number, answer, more) => {
    const { step } = run.task(number), files = ["src/a.js"];
    return run.agent(number, "builder", answer, { work: { version: sha(++run.versions), files, fixFiles: step === "fix" ? files : [] }, more });
  };
  run.script = (number, step, result, more = {}) => {
    const action = start(number, "script", step);
    return run.send({ kind: "result", action: action.id, sent: { action: action.id, version: action.version, result }, ...more });
  };
  run.fail = (number, role) => run.send({ kind: "failed", action: start(number, role).id });
  run.owner = (number, name, more = {}) => run.send({ kind: "owner", task: number, name, ...more });
  return run;
}

const done = (summary, reply = []) => ({ result: "done", summary, reply });
const review = (verdict, summary, findings = [], recheck = []) => ({ verdict, summary, findings, recheck });
const guard = (verdict, summary, reasons = [], recheck = []) => ({ verdict, summary, reasons, recheck });
const reviewers = (run, number, summary = "Fine", recheck = []) => {
  run.agent(number, "security_quick", review("pass", `${summary}, quick`));
  run.agent(number, "code", review("pass", summary, [], recheck));
};

// What a card holds once every passage was read and found clean.
const cardOf = (run, number, over = {}) => {
  const input = { task: run.task(number), title: "Sign in form", pullRequest: 7, log: run.log(number), ...over };
  const { unread } = makeCard({ ...input, read: {} });
  return makeCard({ ...input, read: { ...Object.fromEntries(unread.map(u => [u.id, "clean"])), ...over.read } });
};
const textOf = card => card.parts.join("\n");

// One story that has a failed review, a fix with a reply, a re-check, failing checks, an agent that failed, a gatekeeper who said
// "not yet", a task that is ready to merge, an answer by the owner, a second attempt, a merge and its check.
function bigStory() {
  const run = play([task(1)]);
  run.begin();
  run.build(1, done("Built the form"));
  run.script(1, "check", { outcome: "passed" });
  run.agent(1, "security_quick", review("pass", "Nothing risky"));
  run.agent(1, "code", review("fail", "Needs a guard", [{ level: "must_fix", text: "Missing guard", file: "src/a.js" }, { level: "suggestion", text: "Rename x", file: null }]));
  run.build(1, done("Added the guard", [{ finding: 1, outcome: "fixed", note: "Added the guard" }]));
  run.script(1, "check", { outcome: "failed", failed: ["unit"] });
  run.fail(1, "builder");
  run.build(1, done("Fixed the test", [{ finding: 1, outcome: "fixed", note: "Kept the guard" }]));
  run.script(1, "check", { outcome: "passed" });
  reviewers(run, 1, "Guard is there", [{ finding: 1, outcome: "fixed" }]);
  run.agent(1, "gatekeeper", guard("not_yet", "Docs missing", ["Docs are missing"]));
  run.build(1, done("Wrote the docs", [{ finding: 3, outcome: "fixed", note: "Docs added" }]));
  run.script(1, "check", { outcome: "passed" });
  reviewers(run, 1, "Good");
  run.agent(1, "gatekeeper", guard("safe", "Safe to merge", [], [{ finding: 3, outcome: "fixed" }]));
  const ready = structuredClone(run.task(1)), readyLog = structuredClone(run.log(1));
  run.owner(1, "answered");
  run.settings = MERGING;
  run.build(1, done("Built again"));
  run.script(1, "check", { outcome: "passed" });
  reviewers(run, 1, "Good again");
  run.agent(1, "gatekeeper", guard("safe", "Safe"));
  run.script(1, "merge", { outcome: "merged" });
  run.script(1, "verify", { outcome: "passed" });
  return { run, ready, readyLog };
}

function smallStory() {
  const run = play([task(1)]);
  run.begin();
  run.build(1, done("Built it"));
  run.script(1, "check", { outcome: "passed" });
  reviewers(run, 1, "Looks fine");
  run.agent(1, "gatekeeper", guard("safe", "Safe to merge"));
  return run;
}

const ACCEPT = "**To accept it,** only merge the pull request. **To change something,** comment on the issue, not on the pull request. Any comment on the issue starts a new attempt, even \"looks good\".";

test("one small card is written exactly", () => {
  const run = smallStory();
  const card = cardOf(run, 1);
  assert.deepEqual(card.unread, []);
  assert.equal(card.parts.length, 1);
  assert.equal(card.parts[0], [
    "**Factory** · Report card for #1",
    "# Sign in form",
    "- **Result:** ready for you to merge\n- **Pull request:** #7\n- **Now at:** attempt 1, round 1\n- **Started:** 2026-06-01 10:12 UTC",
    ACCEPT,
    "| Agent | Latest verdict | When | Version |\n|---|---|---|---|\n| Security quick pass | Approved | Attempt 1, round 1 | `2000000` |\n| Code reviewer | Approved | Attempt 1, round 1 | `2000000` |\n| Gatekeeper | Safe to merge | Attempt 1, round 1 | `2000000` |",
    "## Attempt 1, round 1",
    "### Builder (test-model): finished", "2026-06-01 10:15 UTC, took 3 minutes", "Built it",
    "### Checks: passed", "2026-06-01 10:25 UTC, took 3 minutes, looked at version `2000000`",
    "### Security quick pass (test-model): approved", "2026-06-01 10:35 UTC, took 3 minutes, looked at version `2000000`", "Looks fine, quick",
    "### Code reviewer (test-model): approved", "2026-06-01 10:45 UTC, took 3 minutes, looked at version `2000000`", "Looks fine",
    "### Gatekeeper (test-model): safe to merge", "2026-06-01 10:55 UTC, took 3 minutes, looked at version `2000000`", "Safe to merge",
    "2026-06-01 10:55 UTC: It needed you: Ready for you to merge.",
    `<!-- factory {"kind":"card","task":1,"part":1,"parts":1,"since":${run.log(1)[0].at}} -->`
  ].join("\n\n"));
});

test("a task that is not ready to merge does not say how to accept it, and one that is done says when it finished", () => {
  const { run, ready } = bigStory();
  const first = makeCard({ task: ready, title: "T", pullRequest: null, log: [], read: {} }).parts[0];
  assert.ok(first.includes(ACCEPT), "ready to merge");
  assert.ok(first.includes("**Result:** ready for you to merge"));
  assert.ok(!first.includes("**Pull request:**"), "no pull request yet");
  assert.ok(!first.includes("**Started:**") && !first.includes("**Finished:**"), "an empty log has no times");
  const text = textOf(cardOf(run, 1));
  assert.ok(!text.includes(ACCEPT));
  assert.ok(text.includes("- **Result:** merged\n- **Pull request:** #7\n- **Now at:** attempt 2, round 1\n- **Started:** 2026-06-01 10:12 UTC\n- **Finished:** 2026-06-01 14:10 UTC"));
});

test("the whole story is on the card, in order", () => {
  const { run } = bigStory();
  const card = cardOf(run, 1);
  assert.deepEqual(card.unread, []);
  const text = textOf(card);
  const inOrder = [
    "## Attempt 1, round 1\n", "### Builder (test-model): finished", "### Checks: passed", "### Security quick pass (test-model): approved",
    "### Code reviewer (test-model): changes needed", "- **Must fix, fixed:** src/a.js: Missing guard",
    "  - Builder, attempt 1, round 2, says it is fixed: Added the guard", "  - Builder, attempt 1, round 2, says it is fixed: Kept the guard",
    "  - Code reviewer, attempt 1, round 2: fixed", "- **Suggestion:** Rename x",
    "## Attempt 1, round 2\n", "### Checks: failed", "- unit", "### Builder (test-model): ended without a usable answer",
    "### Builder (test-model): finished\n\n2026-06-01 11:25 UTC", "### Code reviewer (test-model): approved", "Guard is there",
    "### Gatekeeper (test-model): not yet", "Docs missing", "- **Must fix, fixed:** Docs are missing", "  - Builder, attempt 1, round 3, says it is fixed: Docs added",
    "  - Gatekeeper, attempt 1, round 3: fixed", "## Attempt 1, round 3, the last try", "### Gatekeeper (test-model): safe to merge",
    "It needed you: Ready for you to merge.", "You answered on the issue, so a new attempt started.", "## Attempt 2, round 1", "Built again",
    "### Merge: done", "### Checks after the merge: passed"
  ];
  let at = 0;
  for (const part of inOrder) {
    const found = text.indexOf(part, at);
    assert.ok(found >= at, `missing or out of order: ${part}`);
    at = found + part.length;
  }
  assert.equal(text.match(/^## /gm).length, 4);
  assert.ok(!text.includes("Docs are missing\n\n###"), "the reason of a not yet is a finding, not a second line");
  assert.ok(!text.includes("\n- Docs are missing"), "it is not listed twice");
});

test("the same input gives the same card, and nothing that was given is changed", () => {
  const { run } = bigStory();
  const input = { task: run.task(1), title: "Sign in form", pullRequest: 7, log: run.log(1), read: {} };
  const first = makeCard(input);
  const read = Object.fromEntries(first.unread.map(u => [u.id, u.id.endsWith("0") ? "hidden" : "clean"]));
  const copy = structuredClone({ ...input, read });
  const frozen = freeze(structuredClone({ ...input, read }));
  const again = makeCard(frozen);
  assert.deepEqual(makeCard(frozen), again);
  assert.deepEqual(frozen, copy);
  assert.deepEqual(makeCard(copy), again);
  assert.deepEqual(first, makeCard(input));
  assert.deepEqual(run.log(1), JSON.parse(JSON.stringify(run.log(1))), "an entry holds nothing that JSON would change");
  const viaJson = JSON.parse(JSON.stringify({ ...input, read }));
  assert.deepEqual(makeCard(viaJson), makeCard({ ...input, read }));
});

test("passageId is the same for the same text and different for another", () => {
  assert.equal(passageId("a"), passageId("a"));
  assert.notEqual(passageId("a"), passageId("b"));
  assert.match(passageId("a"), /^[0-9a-f]{64}$/);
});

// A task that found one must fix and one suggestion in its first attempt, and one must fix in its second.
function twoAttempts(restart) {
  const run = play([task(1)]);
  run.begin();
  run.build(1, done("Built it"));
  run.script(1, "check", { outcome: "passed" });
  run.agent(1, "security_quick", review("pass", "Fine"));
  run.agent(1, "code", review("fail", "Not good", [{ level: "must_fix", text: "First problem", file: null }, { level: "suggestion", text: "First idea", file: null }]));
  restart(run);
  run.build(1, done("Built again"));
  run.script(1, "check", { outcome: "passed" });
  run.agent(1, "security_quick", review("pass", "Fine"));
  run.agent(1, "code", review("fail", "Still not good", [{ level: "must_fix", text: "Second problem", file: null }]));
  run.build(1, done("Fixed", [{ finding: 1, outcome: "fixed", note: "Done" }]));
  run.script(1, "check", { outcome: "passed" });
  reviewers(run, 1, "Better", [{ finding: 1, outcome: "fixed" }]);
  return run;
}

const lines = (run, number) => textOf(cardOf(run, number)).split("\n");

test("several attempts are shown, and after a retry the open findings of the first show as dropped", () => {
  const run = twoAttempts(r => r.owner(1, "retry"));
  assert.equal(run.log(1).filter(e => e.kind === "owner").length, 1);
  const text = lines(run, 1);
  for (const heading of ["## Attempt 1, round 1", "## Attempt 2, round 1", "## Attempt 2, round 2"]) assert.ok(text.includes(heading), heading);
  assert.ok(text.some(l => l.endsWith(": You started it again from nothing.")));
  assert.ok(text.includes("- **Must fix, dropped, because the work started again:** First problem"));
  assert.ok(text.includes("- **Suggestion, dropped, because the work started again:** First idea"));
  assert.ok(text.includes("- **Must fix, fixed:** Second problem"), "the same number again is another finding");
  assert.ok(!text.some(line => line.includes("First problem") && line.includes("fixed")));
  const mine = text.slice(text.indexOf("- **Must fix, fixed:** Second problem"));
  assert.deepEqual(mine.slice(0, 3), ["- **Must fix, fixed:** Second problem", "  - Builder, attempt 2, round 2, says it is fixed: Done", "  - Code reviewer, attempt 2, round 2: fixed"]);
});

test("a finding that was fixed before the retry stays fixed, and one that was dropped is not changed by later answers", () => {
  const run = play([task(1)]);
  run.begin();
  run.build(1, done("Built it"));
  run.script(1, "check", { outcome: "passed" });
  run.agent(1, "security_quick", review("pass", "Fine"));
  run.agent(1, "code", review("fail", "Not good", [{ level: "must_fix", text: "One", file: null }, { level: "must_fix", text: "Two", file: null }]));
  run.build(1, done("Fixed one", [{ finding: 1, outcome: "fixed", note: "n" }, { finding: 2, outcome: "declined", note: "no" }]));
  run.script(1, "check", { outcome: "passed" });
  run.agent(1, "security_quick", review("pass", "Fine"));
  run.agent(1, "code", review("fail", "Still two", [], [{ finding: 1, outcome: "fixed" }, { finding: 2, outcome: "open" }]));
  run.owner(1, "retry");
  run.build(1, done("Again"));
  run.script(1, "check", { outcome: "passed" });
  run.agent(1, "security_quick", review("pass", "Fine"));
  run.agent(1, "code", review("fail", "New", [{ level: "must_fix", text: "Three", file: null }]));
  const text = lines(run, 1);
  assert.ok(text.includes("- **Must fix, fixed:** One"));
  assert.ok(text.includes("- **Must fix, dropped, because the work started again:** Two"));
  assert.ok(text.includes("- **Must fix, open:** Three"));
  assert.ok(text.includes("  - Builder, attempt 1, round 2, declined: no"));
});

test("findings that the saved data lost are dropped likewise, and a number used again is not mixed up", () => {
  const run = twoAttempts(r => {
    const lost = r.state.tasks.map(t => ({ ...t, findings: [] }));
    r.send({ kind: "recovered", tasks: lost, repeat: [] });
    assert.deepEqual(r.entries.map(e => e.entry.kind), ["lost"]);
  });
  const text = lines(run, 1);
  assert.ok(text.includes("- **Must fix, dropped, because the work started again:** First problem"));
  assert.ok(text.includes("- **Suggestion, dropped, because the work started again:** First idea"));
  assert.ok(text.includes("- **Must fix, fixed:** Second problem"));
  assert.ok(text.some(l => l.endsWith(": What was saved on this computer got lost, so the work was checked again from the start.")));
});

test("a task that was recovered without losing findings keeps them, and says so", () => {
  const run = play([task(1)]);
  run.begin();
  run.build(1, done("Built it"));
  run.script(1, "check", { outcome: "passed" });
  run.agent(1, "security_quick", review("pass", "Fine"));
  run.agent(1, "code", review("fail", "Not good", [{ level: "must_fix", text: "First problem", file: null }]));
  run.send({ kind: "recovered", tasks: run.state.tasks.map(t => ({ ...t, agentRuns: t.agentRuns + 1 })), repeat: [] });
  assert.deepEqual(run.entries.map(e => e.entry.kind), ["recovered"]);
  const text = lines(run, 1);
  assert.ok(text.some(l => l.endsWith(": The factory was interrupted, and went on from what GitHub shows.")));
  assert.ok(text.includes("- **Must fix, open:** First problem"));
});

// The Builder asks, the owner answers, and then every kind of passage appears in the second attempt.
// `say` gives the text of each kind.
function passageStory(say, model) {
  const run = play([task(1)]);
  if (model) run.model = model;
  run.begin();
  run.build(1, { result: "ask", summary: say("ask summary"), reply: [], reason: "Costs money", ask: say("ask") });
  run.owner(1, "answered");
  run.build(1, done(say("builder summary")));
  run.script(1, "check", { outcome: "failed", failed: [say("check")] });
  run.build(1, done(say("first fix summary")));
  run.script(1, "check", { outcome: "passed" });
  run.agent(1, "security_quick", review("pass", say("quick summary")));
  run.agent(1, "code", review("fail", say("code summary"), [{ level: "must_fix", text: say("finding"), file: say("file") }]));
  run.build(1, done(say("second fix summary"), [{ finding: 1, outcome: "fixed", note: say("note") }]));
  run.script(1, "check", { outcome: "passed" });
  reviewers(run, 1, say("later summary"), [{ finding: 1, outcome: "fixed" }]);
  run.agent(1, "gatekeeper", guard("safe", say("gate summary"), [say("reason")]));
  return run;
}
const KINDS = ["ask summary", "ask", "builder summary", "first fix summary", "quick summary", "code summary", "second fix summary", "later summary", "gate summary", "note", "reason", "file", "finding"];
const plain = kind => `TEXT-${kind.replaceAll(" ", "-")}-END`;
const input = run => ({ task: run.task(1), title: "Sign in form", pullRequest: 7, log: run.log(1) });
const WHERE = {
  [plain("ask summary")]: "Builder, attempt 1, round 1, summary", [plain("ask")]: "Builder, attempt 1, round 1, question",
  [plain("builder summary")]: "Builder, attempt 2, round 1, summary", [plain("first fix summary")]: "Builder, attempt 2, round 1, summary",
  [plain("quick summary")]: "Security quick pass, attempt 2, round 1, summary", [plain("code summary")]: "Code reviewer, attempt 2, round 1, summary",
  [`${plain("file")}: ${plain("finding")}`]: "Code reviewer, attempt 2, round 1, finding",
  [plain("second fix summary")]: "Builder, attempt 2, round 2, summary", [plain("note")]: "Builder, attempt 2, round 2, says it is fixed, note",
  [plain("later summary")]: "Code reviewer, attempt 2, round 2, summary", [`${plain("later summary")}, quick`]: "Security quick pass, attempt 2, round 2, summary",
  [plain("gate summary")]: "Gatekeeper, attempt 2, round 2, summary", [plain("reason")]: "Gatekeeper, attempt 2, round 2, reason"
};
const NOT_READ = "_not checked for private details yet_";
const HIDDEN = "_hidden, may hold private details_";

test("a passage that nobody has read is named, with its id, place and full text, and is nowhere in the card", () => {
  const run = passageStory(plain);
  const card = makeCard({ ...input(run), read: {} });
  assert.deepEqual(Object.fromEntries(card.unread.map(u => [u.text, u.where])), WHERE);
  for (const u of card.unread) assert.equal(u.id, passageId(u.text));
  assert.deepEqual(card.unread.map(u => Object.keys(u).sort().join()), card.unread.map(() => "id,text,where"));
  const text = textOf(card);
  assert.ok(!text.replace(plain("check"), "").includes("TEXT-"), "no unread text in the card");
  assert.ok(text.includes(NOT_READ));
  assert.ok(!text.includes(HIDDEN));
  assert.ok(!text.includes("Some passages are hidden"));
});

test("every kind of passage is shown once it is clean, and then nothing is unread", () => {
  const run = passageStory(plain);
  const card = cardOf(run, 1);
  assert.deepEqual(card.unread, []);
  const text = textOf(card);
  assert.ok(!text.includes(NOT_READ));
  for (const kind of KINDS) assert.ok(text.includes(plain(kind)), kind);
  assert.ok(text.includes(`**Asked you:** ${plain("ask")}`));
  assert.ok(text.includes(`- **Must fix, fixed:** ${plain("file")}: ${plain("finding")}`));
  assert.ok(text.includes(`- ${plain("reason")}`));
  assert.ok(text.includes(`  - Builder, attempt 2, round 2, says it is fixed: ${plain("note")}`));
});

test("a hidden passage shows the hidden text and the place to read it, and nothing else of its own", () => {
  const run = passageStory(plain);
  const { unread } = makeCard({ ...input(run), read: {} });
  const read = Object.fromEntries(unread.map(u => [u.id, u.text === plain("note") || u.text === plain("ask") ? "hidden" : "clean"]));
  const card = makeCard({ ...input(run), read });
  assert.deepEqual(card.unread, []);
  const text = textOf(card);
  assert.ok(!text.includes(plain("note")) && !text.includes(plain("ask")));
  assert.ok(text.includes(plain("builder summary")));
  assert.ok(text.includes(`**Asked you:** ${HIDDEN}`));
  assert.ok(text.includes(`says it is fixed: ${HIDDEN}`));
  const note = "Some passages are hidden. You can read them on your computer, in `.ronkit/runs/1/`.";
  assert.equal(text.split(note).length - 1, 1, "said once");
  assert.ok(text.indexOf(note) < text.indexOf("## Attempt 1"), "said at the top");
  assert.ok(!makeCard({ ...input(run), read: Object.fromEntries(unread.map(u => [u.id, "clean"])) }).parts[0].includes("Some passages are hidden"));
});

test("a passage that is hidden and every other that is not read gives both the hidden text and the unread list", () => {
  const run = passageStory(plain);
  const { unread } = makeCard({ ...input(run), read: {} });
  const only = unread.find(u => u.text === plain("builder summary"));
  const card = makeCard({ ...input(run), read: { [only.id]: "hidden", "not an id": "clean" } });
  assert.equal(card.unread.length, unread.length - 1);
  assert.ok(!card.unread.some(u => u.id === only.id));
  assert.ok(textOf(card).includes(HIDDEN) && textOf(card).includes(NOT_READ));
});

test("the same text is listed as unread only once", () => {
  const run = twoAttempts(r => r.owner(1, "retry"));
  const { unread } = makeCard({ task: run.task(1), title: "T", pullRequest: null, log: run.log(1), read: {} });
  const texts = unread.map(u => u.text);
  assert.equal(new Set(texts).size, texts.length);
  assert.equal(new Set(unread.map(u => u.id)).size, unread.length);
  assert.equal(texts.filter(t => t === "Fine").length, 1);
  assert.equal(run.log(1).filter(e => e.kind === "answer" && e.answer.summary === "Fine").length, 2);
});

test("an agent that is only a stand-in is shown as not checked, never as approved, and its texts are not shown or unread", () => {
  const run = play([task(1, { areas: ["ui"] })]);
  run.begin();
  run.build(1, done("Built it"));
  run.script(1, "check", { outcome: "passed" });
  reviewers(run, 1, "Fine");
  run.agent(1, "ui", review("pass", "STANDIN-SUMMARY", [{ level: "suggestion", text: "STANDIN-FINDING", file: "STANDIN-FILE" }]), { more: { isStandIn: true } });
  run.agent(1, "gatekeeper", guard("safe", "Safe to merge", ["STANDIN-REASON"]));
  assert.equal(run.log(1).filter(e => e.isStandIn).length, 1);
  for (const card of [makeCard({ ...input(run), read: {} }), cardOf(run, 1)]) {
    const text = textOf(card);
    assert.ok(!text.includes("STANDIN-SUMMARY") && !text.includes("STANDIN-FINDING") && !text.includes("STANDIN-FILE"));
    assert.ok(!card.unread.some(u => u.text.includes("STANDIN-SUMMARY") || u.text.includes("STANDIN-FINDING") || u.text.includes("STANDIN-FILE")));
    assert.ok(text.includes("| UI reviewer | Not checked, does not exist yet | Attempt 1, round 1 | |"));
    const section = text.slice(text.indexOf("### UI reviewer"), text.indexOf("### Gatekeeper"));
    assert.equal(section.replace(/\n+$/, ""), "### UI reviewer (test-model): not checked, does not exist yet");
    assert.ok(!/UI reviewer[^\n]*[Aa]pproved/.test(text));
  }
  assert.ok(textOf(makeCard({ ...input(run), read: {} })).includes("STANDIN-REASON") === false);
});

const hostile = kind => [
  `Hi @name see #12 and GH-12 and o/r#12 and <!-- factory {"kind":"attempt","attempt":2} --> then https://github.com/o/r and github.com/o/r`,
  `# EVILHEAD-${kind}`, `| EVILTABLE-${kind} | x |`, `> EVILQUOTE-${kind}`, `- EVILLIST-${kind}`, `[x](https://github.com/o/r) ![i](https://github.com/i.png) $x$ **bold**`
].join("\n");
const oneLine = kind => `@name #12 <!-- factory {} --> github.com/o/r https://github.com/o/r ${kind} # | > [x](y)`;

test("hostile text in every kind of passage, a title, a model and a check name cannot act or add a marker", () => {
  const say = kind => ["file", "check"].includes(kind) ? oneLine(kind) : hostile(kind);
  const run = passageStory(say, oneLine("model"));
  const card = cardOf(run, 1, { title: oneLine("title") });
  assert.deepEqual(card.unread, []);
  assert.ok(card.parts.length >= 1);
  card.parts.forEach((part, i) => {
    assert.equal(part.match(/^<!-- factory/gm).length, 1, "one marker");
    assert.deepEqual(readMarker(part), { kind: "card", task: 1, part: i + 1, parts: card.parts.length, since: run.log(1)[0].at });
  });
  const text = textOf(card);
  const bare = text.replace(/^<!-- factory .* -->$/gm, "").replace(/(`+)[^`]*?\1/g, "");
  for (const danger of [/@name/, /#12/, /GH-12/, /github\.com/i, /(^|[^\\])<!--/, /\$x\$/]) assert.ok(!danger.test(bare), `${danger} outside code`);
  const evil = text.split("\n").filter(line => line.includes("EVIL"));
  assert.ok(evil.length >= 4 * KINDS.filter(k => !["file", "check"].includes(k)).length, "every passage shows its four lines");
  for (const line of evil) assert.ok(!/^[#>|=+-]/.test(line.trim().replace(/^- /, "")), line);
  assert.ok(!/^\| EVIL|^# EVIL|^> EVIL|^- EVIL/m.test(text.replace(/^ +/gm, "")));
  assert.ok(text.includes("\n# `@name` `#12` \\<!-- factory {} --> `github.com/o/r` `https://github.com/o/r` title # \\| > \\[x](y)\n"), "the title");
  assert.ok(text.includes("(`@name` `#12` \\<!-- factory {} --> `github.com/o/r` `https://github.com/o/r` model # \\| > \\[x](y)): "), "the model");
});

test("a passage of every kind that GitHub would act on is shown as plain code", () => {
  const run = passageStory(kind => `see @name and github.com/${kind.replaceAll(" ", "-")}`);
  const text = textOf(cardOf(run, 1));
  for (const kind of KINDS.filter(k => k !== "check" && k !== "file")) assert.ok(text.includes(`see \`@name\` and \`github.com/${kind.replaceAll(" ", "-")}\``), kind);
  assert.ok(!/(^|[^`])@name/.test(text));
});

const longRun = summary => {
  const run = play([task(1)]);
  run.begin();
  run.build(1, done(summary));
  return run;
};
const CUT = " … _cut here, the rest is in_ `.ronkit/runs/1/`";

test("a passage over 4000 characters is cut with a pointer to the whole, and one of exactly 4000 is not", () => {
  const exact = textOf(cardOf(longRun("x".repeat(4000)), 1));
  assert.ok(exact.includes(`\n${"x".repeat(4000)}\n`) && !exact.includes("cut here"));
  const run = longRun("x".repeat(5000));
  const text = textOf(cardOf(run, 1));
  assert.ok(text.includes(`\n${"x".repeat(4000)}${CUT}\n`));
  assert.ok(!text.includes("x".repeat(4001)));
  const { unread } = makeCard({ ...input(run), read: {} });
  assert.deepEqual(unread.map(u => u.text.length), [5000], "the unread list holds the whole text");
});

test("a cut in the middle of an emoji leaves neither half of it", () => {
  const cut = textOf(cardOf(longRun(`${"a".repeat(3999)}😀${"b".repeat(50)}`), 1));
  assert.ok(cut.isWellFormed());
  assert.ok(cut.includes(`\n${"a".repeat(3999)}${CUT}\n`));
  assert.ok(!/[\uD800-\uDFFF]/.test(cut));
  const whole = textOf(cardOf(longRun(`${"a".repeat(3998)}😀${"b".repeat(50)}`), 1));
  assert.ok(whole.isWellFormed());
  assert.ok(whole.includes(`\n${"a".repeat(3998)}😀${CUT}\n`));
});

test("a hidden passage that is long shows only the hidden text", () => {
  const run = longRun("x".repeat(5000));
  const { unread } = makeCard({ ...input(run), read: {} });
  const text = textOf(makeCard({ ...input(run), read: { [unread[0].id]: "hidden" } }));
  assert.ok(text.includes(HIDDEN) && !text.includes("xxx") && !text.includes("cut here"));
});

// The same words in every part, each one different.
const bulky = cycles => {
  const run = play([task(1)]);
  run.begin();
  const long = (n, role) => `${n} ${role} ${"word ".repeat(600)}`.trim();
  for (let n = 1; n <= cycles; n++) {
    run.build(1, done(long(n, "builder")));
    run.script(1, "check", { outcome: "passed" });
    run.agent(1, "security_quick", review("pass", long(n, "quick")));
    run.agent(1, "code", review("pass", long(n, "code")));
    run.agent(1, "gatekeeper", guard("safe", long(n, "gatekeeper")));
    if (n < cycles) run.owner(1, "answered");
  }
  return run;
};
const core = parts => parts.flatMap(part => part.split("\n").slice(1)).filter(l => l !== "" && !l.startsWith("<!-- factory") && !/^## .*, continued$/.test(l));

function checkSplit(run, longest) {
  const whole = cardOf(run, 1, { longest: 10 ** 9 });
  assert.equal(whole.parts.length, 1);
  const card = cardOf(run, 1, { longest });
  const { parts } = card;
  assert.ok(parts.length >= 2, `${parts.length} parts`);
  parts.forEach((part, i) => {
    assert.ok(part.length <= longest, `part ${i + 1} has ${part.length}`);
    assert.ok(part.isWellFormed());
    assert.deepEqual(readMarker(part), { kind: "card", task: 1, part: i + 1, parts: parts.length, since: run.log(1)[0].at });
    assert.ok(part.startsWith(`**Factory** · Report card for #1, part ${i + 1} of ${parts.length}\n\n`));
    assert.equal(part.match(/^<!-- factory/gm).length, 1);
  });
  assert.ok(whole.parts[0].startsWith("**Factory** · Report card for #1\n\n"), "one part has no number");
  assert.deepEqual(core(parts), core(whole.parts), "nothing lost, nothing twice");
  assert.deepEqual(card.unread, []);
  let heading = null, continued = 0;
  parts.forEach((part, i) => {
    const first = part.split("\n\n")[1];
    if (i > 0) {
      assert.ok(/^## Attempt \d+, round \d+(, the last try)?(, continued)?$/.test(first), first);
      if (first.endsWith(", continued")) { continued++; assert.equal(first.replace(/, continued$/, ""), heading, "it names the round that goes on"); }
    }
    heading = part.match(/^## .*$/gm)?.map(h => h.replace(/, continued$/, "")).at(-1) ?? heading;
  });
  return { parts, continued };
}

test("a card that is too long is split into parts that are each within the most, with the round named where one goes on", () => {
  const run = bulky(7);
  assert.ok(textOf(cardOf(run, 1, { longest: 10 ** 9 })).length > LONGEST_BODY, "it would not fit in one");
  const { parts, continued } = checkSplit(run, LONGEST_BODY);
  assert.ok(parts.length >= 2);
  assert.ok(continued >= 1 || parts.length >= 2);
});

test("a small most gives many parts, every one within it", () => {
  const { run } = bigStory();
  for (const [longest, most] of [[1500, 4], [2200, 3], [4000, 2]]) {
    const { parts, continued } = checkSplit(run, longest);
    assert.ok(parts.length >= most, `${longest}: ${parts.length}`);
    assert.ok(continued >= 1, `${longest}: some part starts in the middle of a round`);
  }
});

test("a card that fits in one part is one part, within the most", () => {
  const { run } = bigStory();
  const { parts } = cardOf(run, 1, { longest: LONGEST_BODY });
  assert.equal(parts.length, 1);
  assert.ok(parts[0].length < 5000);
});

const kindsOf = run => run.entries.map(({ task: number, entry }) => [number, entry.kind]);
const sending = (run, ...events) => events.map(event => { run.send(event); return run.entries; });

test("a look, a start, a time and an interruption leave nothing in the log", () => {
  const run = play([task(1)]);
  run.begin();
  const action = run.state.records[1].current[0].action;
  const seen = sending(run,
    { kind: "look" }, { kind: "started", action: action.id }, { kind: "time", action: action.id, ranMinutes: 5, waitedMinutes: 1 },
    { kind: "interrupted", action: action.id }, { kind: "started", action: action.id });
  assert.deepEqual(seen, [[], [], [], [], []]);
  assert.deepEqual(run.log(1), []);
});

test("an event that was refused, or that came twice, is logged once or not at all", () => {
  const run = play([task(1)]);
  run.begin();
  const { id, version } = run.state.records[1].current[0].action;
  const answer = { kind: "answer", action: id, sent: { action: id, version, answer: done("Built it") }, work: { version: sha(2), files: ["a"], fixFiles: [] } };
  run.send(answer);
  assert.ok(run.entries.length === 0, "it was not started, so it is refused");
  run.send({ kind: "started", action: id });
  run.send(answer);
  assert.deepEqual(kindsOf(run), [[1, "answer"]]);
  run.send(answer);
  assert.deepEqual(run.entries, [], "the same answer again");
  assert.equal(run.log(1).length, 1);
  run.send({ kind: "answer", action: "nothing", sent: {} });
  assert.deepEqual(run.entries, []);
  run.send({ kind: "nonsense" });
  assert.deepEqual(run.entries, []);
});

test("a first bad answer is not logged, and a second one is logged as a failure", () => {
  const run = play([task(1)]);
  run.begin();
  const { id, version } = run.state.records[1].current[0].action;
  run.send({ kind: "started", action: id });
  const bad = { kind: "answer", action: id, sent: { action: id, version, answer: { summary: "" } }, work: { version: sha(2), files: ["a"], fixFiles: [] } };
  const result = run.send(bad);
  assert.equal(result.askAgain, true);
  assert.deepEqual(run.entries, []);
  run.send(bad);
  assert.deepEqual(kindsOf(run), [[1, "failed"]]);
  const [{ entry }] = run.entries;
  assert.deepEqual([entry.action.id, entry.model, entry.attempt, entry.round, entry.lastTry], [id, "test-model", 1, 1, false]);
  assert.equal("answer" in entry, false);
  assert.ok(textOf(cardOf(run, 1)).includes("### Builder (test-model): ended without a usable answer"));
});

test("an answer entry holds the answer, the new findings with their ids, and what each re-check said", () => {
  const run = play([task(1)]);
  run.begin();
  run.build(1, done("Built it"));
  run.script(1, "check", { outcome: "passed" });
  run.agent(1, "security_quick", review("pass", "Fine"));
  run.agent(1, "code", review("fail", "No", [{ level: "must_fix", text: "A", file: "a.js" }, { level: "suggestion", text: "B", file: null }]));
  const [{ entry }] = run.entries;
  assert.deepEqual(entry.findings, [{ id: 1, level: "must_fix", text: "A", file: "a.js" }, { id: 2, level: "suggestion", text: "B", file: null }]);
  assert.deepEqual([entry.kind, entry.answer.verdict, entry.states, entry.attempt, entry.round, entry.lastTry], ["answer", "fail", [], 1, 1, false]);
  run.build(1, done("Fixed", [{ finding: 1, outcome: "fixed", note: "ok" }]));
  run.script(1, "check", { outcome: "passed" });
  run.agent(1, "security_quick", review("pass", "Fine"));
  run.agent(1, "code", review("pass", "Yes", [], [{ finding: 1, outcome: "fixed" }]));
  assert.deepEqual(run.entries[0].entry.states, [{ finding: 1, outcome: "fixed" }]);
  assert.deepEqual(run.entries[0].entry.findings, []);
});

test("a reviewer past its limit gives suggestions and a pass", () => {
  const settings = { ...SETTINGS, agents: { ...SETTINGS.agents, code: { ...SETTINGS.agents.code, maxRounds: 1 } }, review: { ...SETTINGS.review, maxRounds: 3, lastTry: false } };
  const run = play([task(1)], settings);
  run.begin();
  run.build(1, done("Built it"));
  run.script(1, "check", { outcome: "passed" });
  run.agent(1, "security_quick", review("pass", "Fine"));
  run.agent(1, "code", review("fail", "No", [{ level: "must_fix", text: "A", file: null }]));
  assert.equal(run.entries[0].entry.answer.verdict, "fail", "within its limit a must fix stands");
  run.build(1, done("Fixed", [{ finding: 1, outcome: "fixed", note: "ok" }]));
  run.script(1, "check", { outcome: "passed" });
  run.agent(1, "security_quick", review("pass", "Fine"));
  run.agent(1, "code", review("fail", "More", [{ level: "must_fix", text: "B", file: null }], [{ finding: 1, outcome: "fixed" }]));
  const [{ entry }] = run.entries;
  assert.deepEqual([entry.answer.verdict, entry.findings.map(f => [f.id, f.level])], ["pass", [[2, "suggestion"]]]);
  assert.equal(run.task(1).step, "gate");
  const text = lines(run, 1);
  assert.ok(text.includes("- **Suggestion:** B"));
  assert.ok(text.includes("### Code reviewer (test-model): approved"));
});

test("a push that was stopped is logged, with the task needing the owner", () => {
  const run = play([task(1)]);
  run.begin();
  run.build(1, done("Built it"));
  const action = run.state.records[1].current[0].action;
  run.send({ kind: "started", action: action.id });
  run.send({ kind: "push_stopped", action: action.id });
  assert.deepEqual(kindsOf(run), [[1, "push_stopped"], [1, "needs_you"]]);
  assert.equal(run.entries[1].entry.reason, "Weakens a protection");
  const text = lines(run, 1);
  assert.ok(text.some(l => l.endsWith(": The change was not pushed, because it touches a protection of this repo.")));
  assert.ok(text.some(l => l.endsWith(": It needed you: Weakens a protection.")));
});

function toVerify() {
  const run = play([task(1)], MERGING);
  run.begin();
  run.build(1, done("Built it"));
  run.script(1, "check", { outcome: "passed" });
  reviewers(run, 1);
  run.agent(1, "gatekeeper", guard("safe", "Safe"));
  run.script(1, "merge", { outcome: "merged" });
  return run;
}

test("a check after the merge that could not decide is logged", () => {
  const run = toVerify();
  const { id } = run.state.records[1].current.find(e => !e.result).action;
  run.send({ kind: "started", action: id });
  run.send({ kind: "undecided", action: id });
  assert.deepEqual(kindsOf(run), [[1, "undecided"]]);
  assert.ok(lines(run, 1).some(l => l.endsWith(": The checks after the merge could not decide. They run again in the next run.")));
  run.send({ kind: "undecided", action: "nothing" });
  assert.deepEqual(run.entries, []);
});

test("a merge by the owner is logged, and one that is refused is not", () => {
  const run = play([task(1)]);
  run.begin();
  run.build(1, done("Built it"));
  run.script(1, "check", { outcome: "passed" });
  reviewers(run, 1);
  run.agent(1, "gatekeeper", guard("safe", "Safe"));
  assert.equal(run.task(1).step, "ready_to_merge");
  run.send({ kind: "owner_merged", task: 1, inMilestoneBranch: true });
  assert.deepEqual(kindsOf(run), [[1, "owner_merged"]]);
  assert.ok(lines(run, 1).some(l => l.endsWith(": You merged it.")));
  run.send({ kind: "owner_merged", task: 1, inMilestoneBranch: false });
  assert.deepEqual(run.entries, [], "refused");
});

test("a merge that broke the branch is undone and logged, with the checks that failed", () => {
  const run = toVerify();
  run.script(1, "verify", { outcome: "failed", failed: ["unit"] }, { undone: true });
  assert.deepEqual(kindsOf(run), [[1, "result"]]);
  assert.equal(run.entries[0].entry.undone, true);
  const text = lines(run, 1);
  assert.ok(text.includes("### Checks after the merge: failed"));
  assert.ok(text.includes("- unit"));
  assert.ok(text.includes("The merge was undone."));
});

test("a recovery logs a task that changed as recovered, or as lost when its findings are gone, and only that task", () => {
  const run = play([task(1), task(2), task(3)]);
  run.begin();
  run.build(1, done("Built it"));
  run.script(1, "check", { outcome: "passed" });
  run.agent(1, "security_quick", review("pass", "Fine"));
  run.agent(1, "code", review("fail", "No", [{ level: "must_fix", text: "A", file: null }]));
  const recovered = changes => run.send({ kind: "recovered", tasks: run.state.tasks.map(t => ({ ...t, ...changes[t.number] })), repeat: [] });
  recovered({ 2: { blockedBy: [] }, 3: {} });
  assert.deepEqual(run.entries, [], "nothing changed");
  recovered({ 1: { agentRuns: 9 }, 3: { type: "docs" } });
  assert.deepEqual(kindsOf(run), [[1, "recovered"], [3, "recovered"]]);
  recovered({ 1: { findings: [] }, 2: { wave: 2 } });
  assert.deepEqual(kindsOf(run), [[1, "lost"], [2, "recovered"]]);
  recovered({ 1: { findings: [], agentRuns: 3 } });
  assert.deepEqual(kindsOf(run), [[1, "recovered"]], "it had no findings left to lose");
});

test("cancelling a task with dependents gives an entry for each one that is cancelled, and unlinking only for the one", () => {
  const tasks = () => [task(1), task(2, { blockedBy: [1] }), task(3, { blockedBy: [2] }), task(4), task(5, { blockedBy: [1] })];
  const all = play(tasks());
  all.owner(1, "cancel", { dependents: "cancel" });
  assert.deepEqual(kindsOf(all), [[1, "owner"], [2, "owner"], [3, "owner"], [5, "owner"]]);
  assert.ok(all.entries.every(({ entry }) => entry.name === "cancel"));
  assert.deepEqual(all.state.tasks.map(t => t.step), ["cancelled", "cancelled", "cancelled", "waiting", "cancelled"]);
  assert.deepEqual(all.log(4), []);
  assert.ok(lines(all, 3).some(l => l.endsWith(": It was cancelled.")));
  const some = play(tasks());
  some.owner(1, "cancel", { dependents: "unlink" });
  assert.deepEqual(kindsOf(some), [[1, "owner"]]);
  const refused = play(tasks());
  refused.owner(1, "cancel");
  assert.deepEqual(refused.entries, []);
});

test("each answer of the owner is logged with its name", () => {
  const run = play([task(1)]);
  run.begin();
  run.build(1, { result: "ask", summary: "Not sure", reply: [], reason: "Costs money", ask: "Pay?" });
  assert.deepEqual(kindsOf(run), [[1, "answer"], [1, "needs_you"]]);
  assert.equal(run.entries[1].entry.reason, "Costs money");
  run.owner(1, "answered");
  assert.deepEqual(run.entries.map(e => [e.entry.kind, e.entry.name, e.entry.attempt]), [["owner", "answered", 1]]);
  run.owner(1, "stop");
  assert.deepEqual(run.entries.map(e => [e.entry.name, e.entry.attempt]), [["stop", 2]]);
  run.owner(1, "resume");
  run.owner(1, "retry");
  assert.deepEqual(run.entries.map(e => [e.entry.name, e.entry.attempt]), [["retry", 2]]);
  const text = lines(run, 1);
  for (const said of ["You stopped it.", "You let it go on.", "You started it again from nothing.", "You answered on the issue, so a new attempt started."])
    assert.ok(text.some(l => l.endsWith(`: ${said}`)), said);
  run.owner(1, "approve");
  assert.deepEqual(run.entries, [], "refused");
});

test("a task that ran out of agents because of another task's event is logged on its own", () => {
  const full = play([task(1), task(2), task(3)], { ...SETTINGS, limits: { ...SETTINGS.limits, parallel: 2 } });
  full.begin();
  full.settings = { ...full.settings, limits: { ...full.settings.limits, agentRuns: 0 } };
  full.build(1, { result: "ask", summary: "Not sure", reply: [], reason: "Costs money", ask: "Pay?" });
  assert.deepEqual(kindsOf(full), [[1, "answer"], [1, "needs_you"], [3, "tripped"], [3, "needs_you"]]);
  assert.deepEqual(full.entries[2].entry, { kind: "tripped", rule: "out_of_agents", at: full.clock, attempt: 1, round: 1, lastTry: false });
  assert.equal(full.entries[3].entry.reason, "Agents are stuck");
  assert.ok(lines(full, 3).some(l => l.endsWith(": The factory stopped trying, because it used as many agents as a task may.")));
  full.send({ kind: "look" });
  assert.deepEqual(full.entries, []);
  full.owner(2, "stop");
  assert.deepEqual(kindsOf(full), [[2, "owner"]], "a trip that was logged is not logged again");
});

// Whole milestones from the simulation: every task's log is made by the real rules, whatever happens to it.
const SHOWN_STATE = { open: "open", fixed: "fixed", accepted: "accepted as it is" };

test("in simulated milestones, every card shows the findings as the rules hold them, and every part reads back", () => {
  let cards = 0, withFindings = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const logs = {};
    let last, at = Date.UTC(2026, 0, 15, 13, 21);
    const wrapped = (state, event, context) => {
      const result = advance(state, event, context);
      for (const { task: number, entry } of logEntries(state, event, result.state, context.settings, { at: at += 60_000, startedAt: at - 300_000, model: "test-model" }))
        (logs[number] ??= []).push(JSON.parse(JSON.stringify(entry)));
      last = result.state;
      return result;
    };
    simulate(seed, { newState, advance: wrapped, recover }, { isStuck: seed % 2 === 0 });
    for (const t of last.tasks) {
      const log = logs[t.number] ?? [], make = read => makeCard({ task: t, title: "A task", pullRequest: 7, log, read });
      const unread = make({});
      assert.ok(!/Finding \d+/.test(textOf(unread)), `seed ${seed} #${t.number}: an unread text is shown`);
      const card = make(Object.fromEntries(unread.unread.map(u => [u.id, "clean"])));
      assert.deepEqual(card.unread, []);
      card.parts.forEach((part, i) => assert.deepEqual(readMarker(part), { kind: "card", task: t.number, part: i + 1, parts: card.parts.length, since: log[0]?.at ?? 0 }, `seed ${seed}`));
      const shown = textOf(card).split("\n");
      for (const f of t.findings) {
        const label = f.level === "must_fix" ? "Must fix" : "Suggestion";
        const want = `- **${label}${f.level === "must_fix" || f.state !== "open" ? `, ${SHOWN_STATE[f.state]}` : ""}:** `;
        const line = shown.filter(l => l.startsWith("- **") && l.endsWith(f.text)).at(-1);
        assert.ok(line?.startsWith(want), `seed ${seed} #${t.number}: wanted ${want}${f.text}, got ${line}`);
        withFindings++;
      }
      cards++;
    }
  }
  assert.ok(cards > 300 && withFindings > 100, `${cards} cards, ${withFindings} findings`);
});

test("the time an agent took is at least a minute, and is left out when the start is not known", () => {
  const run = play([task(1)]);
  run.begin();
  const times = { 10_000: "took 1 minute", 59_000: "took 1 minute", 90_000: "took 2 minutes", 600_000: "took 10 minutes" };
  const sentences = [];
  for (const [ms, said] of Object.entries(times)) {
    run.build(1, done(`Took ${ms}`), { startedAt: run.clock + 10 * 60_000 - Number(ms) });
    sentences.push([said, `Took ${ms}`]);
    run.script(1, "check", { outcome: "failed", failed: [`check ${ms}`] });
  }
  run.build(1, done("Unknown"), { startedAt: undefined });
  const text = textOf(cardOf(run, 1));
  for (const [said, summary] of sentences) assert.ok(new RegExp(`UTC, ${said}\\n\\n${summary}\\n`).test(text), `${said} ${summary}`);
  assert.ok(/UTC\n\nUnknown\n/.test(text));
});
