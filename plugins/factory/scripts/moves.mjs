// Every move a task may make. Anything not listed here is refused.

import { AGENT_REASONS } from "./shapes.mjs";

const STUCK = "Agents are stuck";
const IN_PROGRESS = ["Building", "Review"];
const FINISHES_WHEN_STOPPED = ["merge", "verify"];
const NO_PROGRESS = ["nothing_changed", "same_checks_fail", "same_findings_open"];
const NO_AGENTS_LEFT = "out_of_agents";
const FRESH_COUNTS = { round: 1, checkFixes: 0, lastTry: false, agentRuns: 0 };

const isText = value => typeof value === "string" && value.trim() !== "";
const listed = tasks => tasks.map(t => t.number).join(", ");

// Only a task in progress can be resumed, so a stop must not outlive that.
const put = ({ reason, ...task }, status, step, more) =>
  ({ ...task, ...more, status, step, stopped: task.stopped && IN_PROGRESS.includes(status) });
const needsYou = (task, reason, step = "question") => put(task, "Needs you", step, { reason });
const newAttempt = (task, more) => put(task, "Ready", "waiting", { ...FRESH_COUNTS, ...more, attempt: task.attempt + 1 });

const nextRound = (task, lastTry) => put(task, "Building", "fix", { round: task.round + 1, checkFixes: 0, lastTry });
const limitReached = (task, { review }) =>
  review.lastTry && !task.lastTry ? nextRound(task, true) : needsYou(task, STUCK);
const failedRound = (task, settings) =>
  !task.lastTry && task.round < settings.review.maxRounds ? nextRound(task, false) : limitReached(task, settings);

const toFix = (task, event, { settings }) => failedRound(task, settings);

const addReasons = (task, reasons) => {
  const last = Math.max(0, ...task.findings.map(f => f.id));
  const added = reasons.map((text, i) => ({ id: last + i + 1, role: "gatekeeper", level: "must_fix", text, file: null, state: "open" }));
  return { ...task, findings: [...task.findings, ...added] };
};

const startProblems = (task, event, { tasks, settings: { limits }, paused, stopped, scope, begun }) => {
  const merged = tasks.filter(t => t.step === "merged").map(t => t.number);
  const blockers = task.blockedBy.filter(b => !merged.includes(b));
  const working = tasks.filter(t => IN_PROGRESS.includes(t.status) && (!t.stopped || FINISHES_WHEN_STOPPED.includes(t.step)));
  const waiting = tasks.filter(t => t.status === "Needs you");
  const isBegun = begun.includes(task.number);
  return [
    ...(stopped === null ? [] : ["the run is stopped"]),
    ...(isBegun || scope === null || scope.includes(task.number) ? [] : [`task ${task.number} is not part of this run`]),
    ...(isBegun || limits.tasksPerRun === 0 || begun.length < limits.tasksPerRun ? [] : ["this run has begun as many tasks as it may"]),
    ...(blockers.length ? [`task ${task.number} is blocked by: ${blockers.join(", ")}`] : []),
    ...(working.length < limits.parallel ? [] : ["there is no free slot"]),
    ...(paused === false ? [] : ["the run is paused"]),
    ...(waiting.length < limits.pauseAtNeedsYou ? [] : ["too many tasks need you"])
  ];
};

const reviewProblems = (task, { chosen, passed }) => {
  const open = task.findings.filter(f => f.level === "must_fix" && f.state === "open" && f.role !== "gatekeeper");
  const allPassed = Array.isArray(chosen) && Array.isArray(passed) && chosen.length && chosen.every(role => passed.includes(role));
  return [
    ...(allPassed ? [] : ["not every chosen reviewer passed"]),
    ...(open.length ? [`these "must fix" findings are open: ${open.map(f => f.id).join(", ")}`] : [])
  ];
};

const dependentsOf = (numbers, tasks) =>
  tasks.filter(t => t.status !== "Done" && !numbers.includes(t.number) && t.blockedBy.some(b => numbers.includes(b)));
const allDependentsOf = (task, tasks) => {
  const found = [];
  for (let more = [task]; more.length; found.push(...more)) more = dependentsOf([task, ...found].map(t => t.number), tasks);
  return found;
};

const cancelProblems = (task, { dependents }, { tasks }) => {
  const direct = dependentsOf([task.number], tasks);
  if (!direct.length || dependents === "unlink") return [];
  if (dependents !== "cancel") return [`choose "unlink" or "cancel" for the tasks that depend on this one: ${listed(direct)}`];
  const merging = allDependentsOf(task, tasks).filter(t => FINISHES_WHEN_STOPPED.includes(t.step));
  return merging.length ? [`these dependent tasks are being merged and cannot be cancelled: ${listed(merging)}`] : [];
};
const cancel = (task, { dependents }, { tasks }) => {
  const cancelled = t => put(t, "Done", "cancelled");
  if (dependents === "cancel") return [task, ...allDependentsOf(task, tasks)].map(cancelled);
  const unlinked = dependentsOf([task.number], tasks).map(t => ({ ...t, blockedBy: t.blockedBy.filter(b => b !== task.number) }));
  return [cancelled(task), ...unlinked];
};

const askProblems = (task, { by, reason, ask }) => [
  ...((by === "gatekeeper") === (task.step === "gate") ? [] : ["this agent does not work on this step"]),
  ...(AGENT_REASONS.includes(reason) ? [] : [`reason must be one of: ${AGENT_REASONS.join(", ")}`]),
  ...(isText(ask) ? [] : ["ask must say what the owner should do"])
];

const isReasons = reasons => Array.isArray(reasons) && reasons.length > 0 && reasons.every(isText);
const REASONS_PROBLEM = "reasons must be a list of texts, not empty";

// Only the Gatekeeper gives reasons, so they belong only to a trip at the gate.
const breakerProblems = (task, { rule, reasons }) => [
  ...(rule === NO_AGENTS_LEFT || NO_PROGRESS.includes(rule) ? [] : [`rule must be one of: ${[...NO_PROGRESS, NO_AGENTS_LEFT].join(", ")}`]),
  ...(reasons === undefined || isReasons(reasons) ? [] : [REASONS_PROBLEM]),
  ...(reasons === undefined || task.step === "gate" ? [] : ["reasons are accepted only at the gate"])
];

const mergesItself = ({ merge, commands }) => merge.auto === true && isText(commands.test);
const needs = (ok, problem) => ok ? [] : [problem];

// `from` holds statuses, which cover all their steps, or single steps.
const MOVES = {
  approve: { from: ["Backlog"], by: ["owner"], to: task => put(task, "Ready", "waiting") },
  start: { from: ["Ready"], by: ["program"], problems: startProblems, to: task => put(task, "Building", "build") },
  built: { from: ["build", "fix"], by: ["builder"], to: task => put(task, "Building", "check") },
  checks_passed: { from: ["check"], by: ["script"], to: task => put(task, "Review", "review") },
  checks_failed: {
    from: ["check"], by: ["script"],
    to: (task, event, { settings }) => task.checkFixes < settings.review.maxCheckFixes
      ? put(task, "Building", "fix", { checkFixes: task.checkFixes + 1 })
      : limitReached(task, settings)
  },
  push_stopped: { from: ["check"], by: ["program"], to: task => needsYou(task, "Weakens a protection") },
  review_passed: { from: ["review"], by: ["program"], problems: reviewProblems, to: task => put(task, "Review", "gate") },
  review_failed: { from: ["review"], by: ["program"], to: toFix },
  gate_safe: {
    from: ["gate"], by: ["gatekeeper"],
    to: (task, event, { settings }) => mergesItself(settings)
      ? put(task, "Review", "merge")
      : needsYou(task, "Ready for you to merge", "ready_to_merge")
  },
  gate_not_yet: {
    from: ["gate"], by: ["gatekeeper"],
    problems: (task, { reasons }) => needs(isReasons(reasons), REASONS_PROBLEM),
    to: (task, { reasons }, { settings }) => failedRound(addReasons(task, reasons), settings)
  },
  merge_blocked: { from: ["merge"], by: ["script"], to: toFix },
  merge_done: { from: ["merge"], by: ["script"], to: task => put(task, "Review", "verify") },
  owner_merged: {
    from: ["Building", "Review", "Needs you"], by: ["script"],
    problems: (task, { inMilestoneBranch }) => needs(inMilestoneBranch === true, "the change is not in the milestone branch"),
    to: task => put(task, "Review", "verify")
  },
  verify_passed: { from: ["verify"], by: ["script"], to: task => put(task, "Done", "merged") },
  verify_failed: {
    from: ["verify"], by: ["script"],
    problems: (task, { undone }) => needs(undone === true, "the merge must be undone first"),
    to: toFix
  },
  ask: { from: ["build", "fix", "gate"], by: ["builder", "gatekeeper"], problems: askProblems, to: (task, { reason }) => needsYou(task, reason) },
  too_big: { from: ["build", "fix"], by: ["builder"], to: task => needsYou(task, "Plan does not cover it") },
  agent_failed: {
    from: ["build", "fix", "review", "gate"], by: ["program"],
    problems: (task, { restarted }) => needs(typeof restarted === "boolean", "restarted must be true or false"),
    to: (task, { restarted }) => restarted ? needsYou(task, STUCK) : task
  },
  breaker_tripped: {
    from: ["Building", "review", "gate"], by: ["program"], problems: breakerProblems,
    to: (task, { rule, reasons = [] }, { settings }) => {
      const kept = addReasons(task, reasons);
      return rule === NO_AGENTS_LEFT ? needsYou(kept, STUCK) : limitReached(kept, settings);
    }
  },
  answered: { from: ["Needs you"], by: ["owner"], to: task => newAttempt(task) },
  stop: {
    from: IN_PROGRESS, by: ["owner"],
    problems: task => needs(!task.stopped, `task ${task.number} is already stopped`),
    to: task => ({ ...task, stopped: true })
  },
  resume: {
    from: IN_PROGRESS, by: ["owner"],
    problems: task => needs(task.stopped, `task ${task.number} is not stopped`),
    to: task => ({ ...task, stopped: false })
  },
  retry: {
    from: ["Ready", "Building", "Needs you", "review", "gate"], by: ["owner"],
    to: task => newAttempt(task, { version: null, files: [], findings: [] })
  },
  cancel: {
    from: ["Backlog", "Ready", "Building", "Needs you", "review", "gate"], by: ["owner"],
    problems: cancelProblems, to: cancel
  }
};

const isLate = (task, { name, by }) =>
  task.stopped && by !== "owner" && name !== "owner_merged" && !FINISHES_WHEN_STOPPED.includes(task.step);

// Gives `{ tasks }` with the move made, or `{ problems }` when it is refused. Only `start` looks at the run itself:
// `paused`, `stopped`, `scope` and `begun`, as in `engine.mjs`.
// `by` must come from the saved action or the command used, never from what was sent.
export function move(state, event) {
  const refuse = (...problems) => ({ problems });
  const task = state.tasks.find(t => t.number === event.task);
  if (!task) return refuse("there is no task with this number");
  if (typeof event.name !== "string" || !Object.hasOwn(MOVES, event.name)) return refuse("there is no move with this name");
  const { from, by, problems = () => [], to } = MOVES[event.name];
  if (!by.includes(event.by)) return refuse(`"${event.name}" is accepted only from: ${by.join(", ")}`);
  if (!from.includes(task.status) && !from.includes(task.step))
    return refuse(`"${event.name}" is not allowed while task ${task.number} is in ${task.status}, step ${task.step}`);
  if (isLate(task, event)) return refuse(`task ${task.number} is stopped`);
  const found = problems(task, event, state);
  if (found.length) return refuse(...found);
  const changed = new Map([to(task, event, state)].flat().map(t => [t.number, t]));
  return { tasks: state.tasks.map(t => changed.get(t.number) ?? t) };
}
