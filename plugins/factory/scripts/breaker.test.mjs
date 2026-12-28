import assert from "node:assert/strict";
import { test } from "node:test";
import { noProgress, ranTooLong, outOfAgents, pauseReasons } from "./breaker.mjs";

const deepFreeze = value => {
  if (value !== null && typeof value === "object") Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
};
const must = id => ({ id, role: "code", level: "must_fix", state: "open" });
const check = (...failed) => ({ kind: "checks", failed });
const fix = (changed = true, reply = [{ outcome: "fixed" }]) => ({ kind: "fix", changed, reply });
const declined = { outcome: "declined" };
const review = (...recheck) => ({ kind: "review", recheck });
const open = id => ({ finding: id, outcome: "open" });
const seen = review(open(1));
const run = (history, findings = [], task = {}) =>
  noProgress(deepFreeze({ attempt: 1, lastTry: false, findings, ...task }), deepFreeze(history.map(e => ({ attempt: 1, lastTry: false, ...e }))));
const rule = (...args) => run(...args)?.rule ?? null;

test("two useless fixes in a row trip the checks rule", () => {
  const result = run([check("c"), fix(), check("a", "b"), fix(), check("b", "a", "b"), fix(), check("b", "a", "b")]);
  assert.deepEqual(result, { rule: "same_checks_fail", checks: ["b", "a"] });
});

test("one useless fix does not trip the checks rule", () => {
  assert.equal(rule([check("a"), fix(), check("a")]), null);
});

test("three useless fixes trip the checks rule", () => {
  assert.equal(rule([check("a"), fix(), check("a"), fix(), check("a"), fix(), check("a")]), "same_checks_fail");
});

test("a different set of failed names starts the count again", () => {
  assert.equal(rule([check("a"), fix(), check("a"), fix(), check("b")]), null);
  assert.equal(rule([check("a"), fix(), check("a"), fix(), check("a", "b")]), null);
  assert.equal(rule([check("a"), fix(), check("a", "b"), fix(), check("a", "b")]), null);
});

test("checks that keep passing never trip", () => {
  assert.equal(rule([check(), fix(), check(), fix(), check(), fix(), check()]), null);
});

test("a pass starts the count again", () => {
  assert.equal(rule([check("a"), fix(), check("a"), fix(), check(), fix(), check("a")]), null);
  assert.equal(rule([check("a"), fix(), check(), fix(), check("a"), fix(), check("a"), fix(), check("a")]), "same_checks_fail");
});

test("checks run again with no fix between do not count", () => {
  assert.equal(rule([check("a"), check("a"), check("a")]), null);
  assert.equal(rule([check("a"), fix(), check("a"), check("a")]), null);
});

test("review entries between do not reset the checks count", () => {
  assert.equal(rule([check("a"), fix(), review(), check("a"), fix(), review(), check("a")]), "same_checks_fail");
});

test("a fix that changed nothing trips unless the Builder declined everything", () => {
  assert.deepEqual(run([fix(false, [])]), { rule: "nothing_changed" });
  assert.equal(rule([fix(false, [{ outcome: "fixed" }])]), "nothing_changed");
  assert.equal(rule([fix(false, [declined, { outcome: "fixed" }])]), "nothing_changed");
  assert.equal(rule([fix(false, [declined])]), null);
  assert.equal(rule([fix(false, [declined, declined])]), null);
});

test("a fix that changed something does not trip nothing_changed", () => {
  assert.equal(rule([fix(true, [])]), null);
});

test("only the latest entry matters for nothing_changed", () => {
  assert.equal(rule([fix(false, []), check("a")]), null);
  assert.equal(rule([fix(true), fix(false, [])]), "nothing_changed");
});

test("an open must_fix still open after two fixes trips the findings rule", () => {
  const result = run([seen, fix(), seen, fix(), seen], [must(1)]);
  assert.deepEqual(result, { rule: "same_findings_open", findings: [1] });
  assert.equal(rule([seen, fix(), seen], [must(1)]), null);
  assert.equal(rule([seen, fix(), seen, fix(), seen, fix(), seen], [must(1)]), "same_findings_open");
});

test("a finding from an earlier attempt counts from the first fix that answers it", () => {
  const replied = (...ids) => fix(true, ids.map(finding => ({ finding, outcome: "fixed" })));
  assert.equal(rule([replied(1), seen, replied(1), seen], [must(1)]), "same_findings_open");
  assert.equal(rule([replied(1), seen], [must(1)]), null);
  assert.equal(rule([replied(2), seen, replied(1), seen], [must(1)]), null);
  assert.equal(rule([fix(true, [{ finding: 1, ...declined }]), seen, replied(1), seen], [must(1)]), null);
});

test("an answer to a closed finding does not make it open", () => {
  const closed = review({ finding: 1, outcome: "fixed" }), replied = fix(true, [{ finding: 1, outcome: "fixed" }]);
  assert.equal(rule([seen, fix(), closed, replied, seen, replied, seen], [must(1)]), null);
});

test("suggestions and closed findings never trip", () => {
  const history = [seen, fix(), seen, fix(), seen];
  assert.equal(rule(history, [{ ...must(1), level: "suggestion" }]), null);
  assert.equal(rule(history, [{ ...must(1), state: "fixed" }]), null);
  assert.equal(rule(history, [{ ...must(1), state: "accepted" }]), null);
});

test("a finding closed in between starts the count again", () => {
  for (const outcome of ["fixed", "accepted"]) {
    const closed = review({ finding: 1, outcome });
    assert.equal(rule([seen, fix(), seen, fix(), closed, fix(), seen], [must(1)]), null, outcome);
    assert.equal(rule([seen, fix(), closed, fix(), seen, fix(), seen, fix(), seen], [must(1)]), "same_findings_open", outcome);
  }
});

test("several fixes before the next review count once", () => {
  assert.equal(rule([seen, fix(), fix(), fix(), seen], [must(1)]), null);
  assert.equal(rule([seen, fix(), fix(), seen, fix(), fix(), seen], [must(1)]), "same_findings_open");
});

test("two reviews with no fix between count once", () => {
  assert.equal(rule([seen, fix(), seen, seen], [must(1)]), null);
  assert.equal(rule([seen, seen, fix(), seen], [must(1)]), null);
});

test("a review that does not mention the finding neither counts nor resets", () => {
  assert.equal(rule([seen, fix(), seen, fix(), review(), seen], [must(1)]), "same_findings_open");
  assert.equal(rule([seen, fix(), review(), fix(), seen], [must(1)]), null);
  assert.equal(rule([seen, fix(), review(open(2)), fix(), seen], [must(1)]), null);
});

test("a fix where every reply was declined does not count, a mixed one does", () => {
  assert.equal(rule([seen, fix(false, [declined]), seen, fix(false, [declined]), seen], [must(1)]), null);
  assert.equal(rule([seen, fix(true, [declined]), seen, fix(true, [declined]), seen], [must(1)]), null);
  assert.equal(rule([seen, fix(true, [declined, { outcome: "fixed" }]), seen, fix(true, [declined, { outcome: "fixed" }]), seen], [must(1)]), "same_findings_open");
});

test("a declined fix does not cancel a real one before the same review", () => {
  const both = [fix(), fix(true, [declined])];
  assert.equal(rule([seen, ...both, seen, ...both, seen], [must(1)]), "same_findings_open");
});

test("only the stuck findings are listed", () => {
  const both = review(open(1), open(2));
  const history = [both, fix(), both, fix(), review(open(1), { finding: 2, outcome: "fixed" })];
  assert.deepEqual(run(history, [must(1), must(2), must(3)]).findings, [1]);
});

test("only entries of the current attempt and the same lastTry count", () => {
  const tripping = [check("a"), fix(), check("a"), fix(), check("a")];
  const but = (n, more) => tripping.map((e, i) => (i === n ? { ...e, ...more } : e));
  assert.equal(rule(but(2, { attempt: 2 })), null);
  assert.equal(rule(but(4, { lastTry: true })), null);
  const later = tripping.map(e => ({ ...e, attempt: 2, lastTry: true }));
  assert.equal(rule(later, [], { attempt: 2, lastTry: true }), "same_checks_fail");
  assert.equal(rule(later), null);
  assert.equal(rule([{ ...fix(false, []), attempt: 2 }]), null);
  assert.equal(rule([fix(false, []), { ...check("a"), attempt: 2 }]), "nothing_changed");
});

test("an empty history gives null", () => {
  assert.equal(run([], [must(1)]), null);
});

test("running too long counts only the time not waited", () => {
  const limits = { agentMinutes: 60 };
  assert.equal(ranTooLong({ ranMinutes: 61, waitedMinutes: 0 }, { limits }), true);
  assert.equal(ranTooLong({ ranMinutes: 60, waitedMinutes: 0 }, { limits }), false);
  assert.equal(ranTooLong({ ranMinutes: 59, waitedMinutes: 0 }, { limits }), false);
  assert.equal(ranTooLong({ ranMinutes: 100, waitedMinutes: 40 }, { limits }), false);
  assert.equal(ranTooLong({ ranMinutes: 100, waitedMinutes: 39 }, { limits }), true);
});

test("out of agents counts the ones starting", () => {
  const settings = { limits: { agentRuns: 5 } };
  assert.equal(outOfAgents({ agentRuns: 4 }, settings), false);
  assert.equal(outOfAgents({ agentRuns: 5 }, settings), true);
  assert.equal(outOfAgents({ agentRuns: 3 }, settings, 2), false);
  assert.equal(outOfAgents({ agentRuns: 3 }, settings, 3), true);
  assert.equal(outOfAgents({ agentRuns: 0 }, settings, 6), true);
});

test("a full row of stuck endings pauses, anywhere in the list", () => {
  const settings = { limits: { stuckInARow: 3, pauseAtUsage: 80 } };
  const S = "Agents are stuck";
  const pause = endings => pauseReasons(deepFreeze({ endings, usedPercent: 0 }), settings);
  assert.deepEqual(pause([S, S]), []);
  assert.deepEqual(pause([S, S, S]), ["stuck_in_a_row"]);
  assert.deepEqual(pause([S, S, S, S]), ["stuck_in_a_row"]);
  assert.deepEqual(pause(["merged", S, S, S, "merged"]), ["stuck_in_a_row"]);
  assert.deepEqual(pause([S, S, "merged", S]), []);
  assert.deepEqual(pause([S, S, "Costs money", S]), []);
  assert.deepEqual(pause([S, S, S, "merged"]), ["stuck_in_a_row"]);
});

test("usage pauses at the percentage and ends when it drops", () => {
  const settings = { limits: { stuckInARow: 3, pauseAtUsage: 80 } };
  const S = "Agents are stuck";
  const pause = (usedPercent, endings = []) => pauseReasons(deepFreeze({ endings, usedPercent }), settings);
  assert.deepEqual(pause(79), []);
  assert.deepEqual(pause(80), ["usage"]);
  assert.deepEqual(pause(81), ["usage"]);
  assert.deepEqual(pause(80, [S, S, S]), ["stuck_in_a_row", "usage"]);
  assert.deepEqual(pause(79, [S, S, S]), ["stuck_in_a_row"]);
});
