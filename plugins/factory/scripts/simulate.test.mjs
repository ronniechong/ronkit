import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { advance, newState } from "./engine.mjs";
import { recover } from "./recover.mjs";
import { simulate } from "./simulate/milestone.mjs";

const RULES = { newState, advance, recover };
const FIRST_SEED = Number(process.env.FACTORY_SEED ?? 1);
const MILESTONES = Number(process.env.FACTORY_MILESTONES ?? 1000);

const runAll = (t, options) => {
  const seen = {}, faults = [], all = [];
  for (let seed = FIRST_SEED; seed < FIRST_SEED + MILESTONES; seed++) {
    let result;
    try {
      result = simulate(seed, RULES, options);
    } catch (error) {
      error.message = `seed ${seed}: ${error.message}`;
      throw error;
    }
    all.push(result);
    for (const [what, times] of Object.entries(result.seen)) seen[what] = (seen[what] ?? 0) + times;
    if (result.faults.length) faults.push(`seed ${seed}: ${result.faults.join("; ")}`);
  }
  t.diagnostic(`seeds ${FIRST_SEED} to ${FIRST_SEED + MILESTONES - 1}, repeat one with FACTORY_SEED=<seed> FACTORY_MILESTONES=1`);
  assert.equal(faults.length, 0, `${faults.length} milestones went wrong:\n${faults.slice(0, 10).join("\n")}`);
  return { seen, all };
};

test("whole milestones always stop, and nothing unsafe merges", t => {
  const { seen } = runAll(t);
  if (MILESTONES < 1000) return;
  const mustHappen = [
    "merged by the program", "merged by the owner", "ready for the owner to merge", "merge blocked", "merge undone", "done",
    "bad answer", "refused", "report repeated", "agent restarted", "agent failed twice", "asked", "too big",
    "last try", "rounds used up", "check fixes used up", "out of agents", "same checks failed", "must fix still open", "fix changed nothing",
    "quick pass brought in full Security", "must fix made a suggestion",
    "push stopped", "merge undecided", "agent over time", "run stopped after the step", "run stopped at once", "carried on in a new run",
    "owner: approve", "owner: answered", "owner: stop", "owner: resume", "owner: retry", "owner: cancel",
    "recovery: data lost", "recovery: found in the branch", "recovery: owner answered",
    "ended: needs_you", "ended: stopped", "ended: blocked", "ended: run_paused", "ended: too_many_need_you",
    "ended: run_stopped", "ended: not_in_scope", "ended: task_limit", "ended: merge_undecided"
  ];
  assert.deepEqual(mustHappen.filter(what => !seen[what]), [], "these never happened, so they were not tested");
});

test("agents that never get anywhere are stopped early", t => {
  const { all } = runAll(t, { isStuck: true });
  for (const { seed, settings, mostStarts } of all)
    assert.ok(mostStarts <= settings.limits.agentRuns * 2, `seed ${seed}: ${mostStarts} agents were started for one task`);
});

test("the same seed plays the same milestone", () => {
  for (const seed of [1, 2, 3]) assert.deepEqual(simulate(seed, RULES), simulate(seed, RULES));
  assert.notDeepEqual(simulate(1, RULES).seen, simulate(2, RULES).seen);
});

test("the simulation shares no code with the rules, and the checker with nothing", () => {
  const folder = new URL("./simulate/", import.meta.url);
  const importsOf = name => [...readFileSync(new URL(name, folder), "utf8").matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map(m => m[1]);
  assert.deepEqual(importsOf("milestone.mjs"), ["./checker.mjs", "./random.mjs"]);
  for (const name of readdirSync(folder)) if (name !== "milestone.mjs") assert.deepEqual(importsOf(name), [], name);
});
