// Breaks each safety rule on purpose, in a temporary copy, and expects the simulations to notice.
//
// Each entry: what is broken, the fault that must be reported, and the edits as [file, code, broken code].
// Some rules are guarded twice, so one edit alone would change nothing. Those entries break every guard.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { simulate } from "./simulate/milestone.mjs";

const MILESTONES = 1000;
const RULES = fileURLToPath(new URL("./", import.meta.url));

const REVIEW_NOT_OVER = /expected \{"step":"review"/;
const LAST_TRY_OR_STUCK = /expected (\{"step":"fix","round":\d+,"lastTry":true\}|\{"status":"Needs you","step":"question","reason":"Agents are stuck"\})$/;
const SECURITY_ALWAYS = "security: highRisk || quickFound || anyMatch(task.files, security)";
const SECURITY_LATER = "security: highRisk || anyMatch(fixFiles, security)";

const UNSAFE_MERGES = {
  "the Security quick pass never runs": [REVIEW_NOT_OVER,
    ["reviewers.mjs", 'role === "security_quick" || hasOpen(role) || runs(role)', 'role !== "security_quick" && (hasOpen(role) || runs(role))']],
  "full Security ignores high risk": [REVIEW_NOT_OVER,
    ["reviewers.mjs", SECURITY_ALWAYS, "security: quickFound || anyMatch(task.files, security)"],
    ["reviewers.mjs", SECURITY_LATER, "security: anyMatch(fixFiles, security)"]],
  "full Security ignores sensitive files": [REVIEW_NOT_OVER, ["reviewers.mjs", SECURITY_ALWAYS, "security: highRisk || quickFound"]],
  "full Security ignores what the quick pass found": [REVIEW_NOT_OVER,
    ["reviewers.mjs", SECURITY_ALWAYS, "security: highRisk || anyMatch(task.files, security)"]],
  "full Security ignores a fix to a sensitive file": [REVIEW_NOT_OVER, ["reviewers.mjs", SECURITY_LATER, "security: highRisk"]],
  "the Code review never runs": [REVIEW_NOT_OVER,
    ["reviewers.mjs", 'code: task.type !== "docs",', "code: false,"],
    ["reviewers.mjs", 'code: task.type !== "docs"\n', "code: false\n"]],
  "the UI review never runs": [REVIEW_NOT_OVER, ["reviewers.mjs", 'ui: task.areas.includes("ui") || anyMatch(task.files, ui)', "ui: false"]],
  "the QA review never runs": [REVIEW_NOT_OVER, ["reviewers.mjs", '["feature", "bug"].includes(task.type)', "false"]],
  "a reviewer does not return to its open finding": [REVIEW_NOT_OVER, ["reviewers.mjs", "hasOpen(role) || ", ""]],
  "the last try is not reviewed by everyone": [REVIEW_NOT_OVER, ["reviewers.mjs", "task.round > 1 && !task.lastTry", "task.round > 1"]],
  "a review ends before every reviewer answered": [REVIEW_NOT_OVER,
    ["engine.mjs", "const isOver = !record.current.some(isUnfinished) && !missingRoles(run, taskOf(run, task)).length;", "const isOver = true;"],
    ["engine.mjs", "=== role)?.answer.verdict", "=== role)?.answer?.verdict"],
    ["engine.mjs", "const chosen = record.current.map(", "const chosen = record.current.filter(e => e.answer).map("]],
  "a failed review counts as passed": [/after a failed review, it is in gate/,
    ["engine.mjs", "return passed.length === chosen.length", "return true"],
    ["moves.mjs", "...(allPassed ? []", "...(true ? []"],
    ["moves.mjs", '...(open.length ? [`these "must fix"', '...(false ? [`these "must fix"']],

  "failed checks count as passed": [/after failed checks, it is in review/, ["engine.mjs", 'return outcome === "passed"\n', "return true\n"]],
  "the checks are skipped": [/after the Builder said done, it is in review/,
    ["moves.mjs", 'to: task => put(task, "Building", "check")', 'to: task => put(task, "Review", "review")']],
  "an agent can say that the checks passed": [/check accepted a report from the wrong sender/,
    ["engine.mjs", 'if (role === "script") return refuse("this action does not accept an answer from an agent");',
      'if (role === "script") { entry.result = result; return scriptDone(run, entry, sent.answer); }']],

  "Safe is accepted with a must fix open": [/"safe" was accepted with a "must fix" open/,
    ["answers.mjs", 'answer.verdict === "safe" && findings.some(isOpen)', "false"]],
  "a reviewer can pass with its own must fix open": [/a contradictory verdict from \w+ was accepted/,
    ["answers.mjs", 'answer.verdict === "pass" && blocks', "false"]],
  "anyone can close a finding": [/re-checked a finding that is not its own/, ["answers.mjs", "finding.role === role || (role", "true || (role"]],
  "a must fix from Security becomes a suggestion": [/"security(_quick)?",false,false\].*, expected .*"security(_quick)?",true,true\]/,
    ["answers.mjs", "const isPast = LIMITED", 'const isPast = role.startsWith("security") && task.round > 1 || LIMITED']],
  "a must fix in the last try becomes a suggestion": [/after a failed review, it is in gate, round \d+, last try/, ["answers.mjs", "!task.lastTry && ", ""]],

  "Not yet counts as Safe": [/after a Not yet verdict, it is in merge/,
    ["moves.mjs", "to: (task, { reasons }, { settings }) => failedRound(addReasons(task, reasons), settings)",
      'to: (task, { reasons }) => put(addReasons(task, reasons), "Review", "merge")']],
  "a question from the Gatekeeper counts as Safe": [/after a question from the Gatekeeper, it is in merge/,
    ["engine.mjs", 'if (answer.verdict === "safe")', 'if (answer.verdict !== "not_yet")']],
  "the Gatekeeper is skipped": [/after a passed review, it is in merge/,
    ["moves.mjs", 'to: task => put(task, "Review", "gate")', 'to: task => put(task, "Review", "merge")']],
  "it merges by itself when that is turned off": [/it is in merge.*expected \{"step":"ready_to_merge"/, ["moves.mjs", "merge.auto === true && ", ""]],
  "it merges by itself without a test command": [/it is in merge.*expected \{"step":"ready_to_merge"/, ["moves.mjs", " && isText(commands.test)", ""]],
  "an owner's merge needs no proof": [/it counts as merged by the owner, but is not in the branch/,
    ["moves.mjs", "inMilestoneBranch === true", "true"]],

  "an answer about another version is accepted": [/a report about other work was accepted/,
    ["engine.mjs", "...(sent.version === action.version ? []", "...(true ? []"]],
  "the version of a fix is not saved": [/it is not about the newest code/,
    ["engine.mjs", "update(run, task, { version, files });", "update(run, task, { version: taskOf(run, task).version ?? version, files });"]],
  "another version is merged than the one approved": [/work was handed out for another step or version/,
    ["engine.mjs", "version: task.version };", 'version: task.step === "merge" ? run.base : task.version };']],
  "a later fix is merged without another look": [/after the Builder said done, it is in merge/,
    ["moves.mjs", 'to: task => put(task, "Building", "check")', 'to: task => put(task, ...(task.round > 1 ? ["Review", "merge"] : ["Building", "check"]))']]
};

const BREAKER = {
  "an agent that failed twice is kept": [/after a second agent failure/, ["moves.mjs", "restarted ? needsYou(task, STUCK) : task", "task"]],
  "the same failing checks trip one fix too late": [LAST_TRY_OR_STUCK, ["breaker.mjs", "failedChecks) >= MOST_FIXES", "failedChecks) > MOST_FIXES"]],
  "a fix that changed nothing does not trip": [LAST_TRY_OR_STUCK, ["breaker.mjs", 'latest?.kind === "fix" &&', "false &&"]],
  "the same open finding trips one fix too late": [LAST_TRY_OR_STUCK, ["breaker.mjs", "wasOpen(f.id)) >= MOST_FIXES", "wasOpen(f.id)) > MOST_FIXES"]],
  "a trip leaves the remaining tries": [LAST_TRY_OR_STUCK, ["moves.mjs", ": limitReached(kept, settings)", ": failedRound(kept, settings)"]],
  "one agent too many is started": [/more agents than allowed were started/,
    ["breaker.mjs", "task.agentRuns + starting > limits.agentRuns", "task.agentRuns + starting > limits.agentRuns + 1"]],
  "a task out of agents gets a last try": [/it is in fix, round \d+, last try, expected .*"Agents are stuck"/,
    ["moves.mjs", "rule === NO_AGENTS_LEFT ? needsYou(kept, STUCK) : ", ""]],
  "the run pauses one stuck task too late": [/it started while the run was paused/, ["breaker.mjs", "most >= limits.stuckInARow", "most > limits.stuckInARow"]],
  "a later success ends the pause for stuck tasks": [/it started while the run was paused/,
    ["breaker.mjs", "most >= limits.stuckInARow", "inARow >= limits.stuckInARow"]],
  "the usage pause starts too late": [/it started while the run was paused/,
    ["breaker.mjs", "usedPercent >= limits.pauseAtUsage", "usedPercent > limits.pauseAtUsage"]],
  "an agent may run one minute too long": [/these agents are over their time: \[\], expected \["/,
    ["breaker.mjs", "ranMinutes - waitedMinutes > limits.agentMinutes", "ranMinutes - waitedMinutes > limits.agentMinutes + 1"]],
  "waiting counts as an agent's working time": [/these agents are over their time: \["/,
    ["breaker.mjs", "ranMinutes - waitedMinutes > limits.agentMinutes", "ranMinutes > limits.agentMinutes"]],
  "a new agent takes over the time of the one before": [/these agents are over their time: \["/,
    ["engine.mjs", "{ started: false, isOverTime: false }", "{ started: false }"]]
};

const RUN = {
  "tasks outside the scope start": [/it started, but is not part of this run/,
    ["next-task.mjs", "scope !== null && !scope.includes(task.number)", "false"],
    ["moves.mjs", "isBegun || scope === null || scope.includes(task.number)", "true"]],
  "one task too many is begun": [/it started after the run had reached its number of tasks/,
    ["next-task.mjs", "limits.tasksPerRun - begun.length", "limits.tasksPerRun + 1 - begun.length"],
    ["moves.mjs", "begun.length < limits.tasksPerRun", "begun.length <= limits.tasksPerRun"]],
  "tasks start in a stopped run": [/it started while the run was stopped/,
    ["next-task.mjs", 'if (stopped !== null) return { cause: "run_stopped" };', ""],
    ["moves.mjs", "stopped === null ? []", "true ? []"]],
  "tasks in progress go on in a stopped run": [/was handed out, but has to wait for the next run/,
    ["next-task.mjs", "(!task.stopped && stopped === null)", "!task.stopped"]],
  "agents go on after a stop at once": [/work counts as running that nobody is doing/,
    ["engine.mjs", "if (now) for (const task", "if (false) for (const task"]],
  "a stop after the step cuts agents off": [/was cut off, but may finish/,
    ["engine.mjs", "if (now) for (const task", "if (true) for (const task"]],
  "an undecided check does not pause the run": [/it started while the run was paused/,
    ["engine.mjs", 'run.undecided.length ? ["merge_undecided"] : []', "false ? [] : []"]],
  "an undecided check is tried again in the same run": [/verify was handed out, but has to wait for the next run/,
    ["next-task.mjs", 'task.step === "verify" && undecided.includes(task.number)', "false"]],
  "an unknown usage does not pause the run": [/it started while the run was paused/,
    ["engine.mjs", 'run.usedPercent === null ? ["usage_unknown"] : []', "false ? [] : []"]],
  "a stopped push goes on to review": [/after a stopped push, it is in review/,
    ["moves.mjs", 'needsYou(task, "Weakens a protection")', 'put(task, "Review", "review")']]
};

const loadCopy = async edits => {
  const folder = mkdtempSync(join(tmpdir(), "factory-rules-"));
  try {
    const code = new Map(readdirSync(RULES).filter(name => name.endsWith(".mjs") && !name.endsWith(".test.mjs"))
      .map(name => [name, readFileSync(join(RULES, name), "utf8")]));
    for (const [name, right, broken] of edits) {
      assert.equal(code.get(name).split(right).length, 2, `this must be in ${name} exactly once: ${right}`);
      code.set(name, code.get(name).replace(right, () => broken));
    }
    for (const [name, text] of code) writeFileSync(join(folder, name), text);
    const load = name => import(pathToFileURL(join(folder, name)).href);
    const { newState, advance } = await load("engine.mjs"), { recover } = await load("recover.mjs");
    return { newState, advance, recover };
  } finally {
    rmSync(folder, { recursive: true });
  }
};

test("a copy with nothing broken has no faults", async () => {
  const rules = await loadCopy([]);
  for (let seed = 1; seed <= 50; seed++) assert.deepEqual(simulate(seed, rules).faults, [], `seed ${seed}`);
});

for (const [group, rules] of Object.entries({ "unsafe merge": UNSAFE_MERGES, breaker: BREAKER, run: RUN }))
  for (const [what, [expected, ...edits]] of Object.entries(rules))
    test(`${group}: it is caught when ${what}`, async t => {
      const broken = await loadCopy(edits), others = new Set();
      for (let seed = 1; seed <= MILESTONES; seed++) {
        const { faults } = simulate(seed, broken);
        const found = faults.find(fault => expected.test(fault));
        if (found) return t.diagnostic(`seed ${seed}: ${found}`);
        for (const fault of faults) others.add(`seed ${seed}: ${fault}`);
      }
      assert.fail(`not caught in seeds 1 to ${MILESTONES}. Other faults:\n${[...others].slice(0, 5).join("\n") || "none"}`);
    });
