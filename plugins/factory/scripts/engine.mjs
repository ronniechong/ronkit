// Turns the state of a run and one event into the next state and the actions to hand out.
//
// The state is plain data: { tasks, records, endings }. A record holds what a task's own shape does not:
//   current        the actions of the step the task is in: { action, started, isRestart, wasRefused, result, answer }
//   past           the result of every earlier action by its id, null when it was dropped without one
//   history, trips what the circuit breaker looked at, and what it said when it tripped
//   fixFiles       the files changed since the last review ended
//   undoneMerges   each one needs another pull request, because a merged one cannot be used again
//
// Events. The kind says who is speaking, so it must come from the command used, never from what was sent.
//   { kind: "look" }                                        changes nothing, only asks what is next
//   { kind: "started" | "failed" | "interrupted", action }  `interrupted`: a usage limit, sleep or outage, not a failure
//   { kind: "answer", action, sent, work }                  from an agent. `work` only from a Builder, read from Git:
//                                                           { version, files, fixFiles }, every file the task changed
//                                                           and those that differ from the action's version
//   { kind: "result", action, sent, undone }                from a script. `undone`: a merge that broke the branch is undone
//   { kind: "owner", task, name, dependents }               a move only the owner may make
//   { kind: "owner_merged", task, inMilestoneBranch }
//   { kind: "run_started" }                                 the owner started the run, which ends a pause for stuck tasks
//   { kind: "recovered", tasks, repeat }                    from recovery

import { isDeepStrictEqual } from "node:util";
import { readAnswer } from "./answers.mjs";
import { noProgress, outOfAgents, pauseReasons } from "./breaker.mjs";
import { move } from "./moves.mjs";
import { chooseNext } from "./next-task.mjs";
import { chooseReviewers } from "./reviewers.mjs";
import { ROLES, actionId, checkAction, checkScriptResult, checkTask, checkTasks } from "./shapes.mjs";

const FINISHES_WHEN_STOPPED = ["merge", "verify"];

const newRecord = () => ({ current: [], past: {}, history: [], trips: [], fixFiles: [], undoneMerges: 0 });
const refuse = (...problems) => ({ problems });

const taskOf = (run, number) => run.tasks.find(t => t.number === number);
const update = (run, number, more) => {
  run.tasks = run.tasks.map(t => t.number === number ? { ...t, ...more } : t);
};
const isHeld = task => task.stopped && !FINISHES_WHEN_STOPPED.includes(task.step);
const isOpen = finding => finding.level === "must_fix" && finding.state === "open";
const isUnfinished = entry => !entry.result;

const handBack = record => record.current.filter(isUnfinished).forEach(entry => { entry.started = false; });
const archive = (record, entries) => {
  for (const { action, result } of entries) record.past[action.id] = result;
  record.current = record.current.filter(entry => !entries.includes(entry));
};

// Actions belong to one visit to a step. When the task moves on, those left over are dropped.
const replaceTasks = (run, tasks) => {
  const place = t => t && [t.status, t.step, t.attempt, t.round];
  const before = new Map(run.tasks.map(t => [t.number, t]));
  run.tasks = tasks;
  for (const number of before.keys()) if (!taskOf(run, number)) archive(run.records[number], run.records[number].current);
  for (const task of tasks) {
    const record = run.records[task.number] ??= newRecord();
    if (!isDeepStrictEqual(place(before.get(task.number)), place(task))) archive(record, record.current);
    else if (isHeld(task)) handBack(record);
  }
};

const make = (run, event) => {
  const { tasks, problems } = move({ tasks: run.tasks, settings: run.settings, paused: run.paused }, event);
  if (problems) return { problems };
  const before = new Map(run.tasks.map(t => [t.number, t]));
  replaceTasks(run, tasks);
  for (const { number, status, step, reason } of tasks) {
    if (before.get(number).status === status) continue;
    if (status === "Needs you") run.endings.push(reason);
    if (step === "merged") run.endings.push("merged");
  }
  return {};
};

const remember = (run, number, entry) => {
  const { attempt, lastTry } = taskOf(run, number);
  run.records[number].history.push({ attempt, lastTry, ...entry });
};
const trip = (run, number, found, more) => {
  run.records[number].trips.push({ attempt: taskOf(run, number).attempt, ...found });
  return make(run, { task: number, name: "breaker_tripped", by: "program", rule: found.rule, ...more });
};
const moveUnlessTripped = (run, event) => {
  const found = noProgress(taskOf(run, event.task), run.records[event.task].history);
  return found ? trip(run, event.task, found, event.reasons && { reasons: event.reasons }) : make(run, event);
};

// The try also tells apart several fixes in one round.
const addAction = (run, task, role, isRestart = false) => {
  const record = run.records[task.number];
  const parts = { task: task.number, attempt: task.attempt, round: task.round, step: task.step, role };
  const start = actionId({ ...parts, try: "" });
  const used = [...Object.keys(record.past), ...record.current.map(e => e.action.id)].filter(id => id.startsWith(start)).length;
  const numbered = { ...parts, try: used + 1 };
  const action = { id: actionId(numbered), ...numbered, version: task.version };
  record.current.push({ action, started: false, isRestart, wasRefused: false, result: null, answer: null });
};

const missingRoles = (run, task) => {
  const { current, fixFiles } = run.records[task.number];
  const quick = current.find(e => e.action.role === "security_quick")?.answer;
  const quickFound = Boolean(quick && (quick.verdict === "fail" || quick.findings.length));
  const roles = task.step === "review" ? chooseReviewers(task, run.settings, { quickFound, fixFiles }) : ROLES[task.step];
  return roles.filter(role => !current.some(e => e.action.role === role));
};

const addActions = (run, task, roles) => {
  const agents = roles.filter(role => role !== "script").length;
  if (agents && outOfAgents(task, run.settings, agents)) return trip(run, task.number, { rule: "out_of_agents" });
  update(run, task.number, { version: task.version ?? run.base, agentRuns: task.agentRuns + agents });
  for (const role of roles) addAction(run, taskOf(run, task.number), role);
  return {};
};

// Starts tasks and creates actions until everything that can be worked on has its actions.
const settle = run => {
  for (;;) {
    const pauses = pauseReasons(run, run.settings);
    run.paused = pauses.length > 0;
    const { order, held } = chooseNext(run);
    const tasks = order.map(number => taskOf(run, number));
    const ready = tasks.find(t => t.status === "Ready");
    const short = tasks.find(t => t.status !== "Ready" && missingRoles(run, t).length);
    if (!ready && !short) {
      const entries = order.flatMap(number => run.records[number].current).filter(isUnfinished);
      const ids = started => entries.filter(e => e.started === started).map(e => e.action);
      return { actions: ids(false), waiting: ids(true).map(a => a.id), held, pauses };
    }
    const { problems } = short
      ? addActions(run, short, missingRoles(run, short))
      : make(run, { task: ready.number, name: "start", by: "program" });
    if (problems) throw new Error(`the rules contradict each other: ${problems.join("; ")}`);
  }
};

const failAgent = (run, entry, result) => {
  const { task, role } = entry.action, record = run.records[task];
  const { problems } = make(run, { task, name: "agent_failed", by: "program", restarted: entry.isRestart });
  if (problems) return { problems };
  entry.result = result;
  if (entry.isRestart) record.past[entry.action.id] = result;
  else {
    archive(record, [entry]);
    addAction(run, taskOf(run, task), role, true);
  }
  return {};
};

const workProblems = (task, action, work) => {
  if (work === null || typeof work !== "object") return ["work must say what the Builder changed"];
  const { version, files, fixFiles, ...extra } = work;
  if (Object.keys(extra).length) return ["work has a field that does not belong"];
  if (version === null) return ["work.version must be a full Git commit id"];
  const isList = Array.isArray(fixFiles) && fixFiles.every(f => typeof f === "string" && f.trim() !== "");
  return [
    ...checkTask({ ...task, version, files }).map(p => p.replace(/^task\./, "work.")),
    ...(isList ? [] : ["work.fixFiles must be a list of file names"]),
    ...(isList && fixFiles.length && version === action.version ? ["work.fixFiles must be empty when the version is the same"] : [])
  ];
};

const builderDone = (run, { action }, answer, { version, files, fixFiles }) => {
  const { task, step } = action, record = run.records[task];
  update(run, task, { version, files });
  record.fixFiles = [...new Set([...record.fixFiles, ...fixFiles])];
  const event = { task, by: "builder" };
  if (answer.result === "ask") return make(run, { ...event, name: "ask", reason: answer.reason, ask: answer.ask });
  if (answer.result === "too_big") return make(run, { ...event, name: "too_big" });
  // A first build has nothing to fix, so building nothing is left for the reviewers to judge.
  if (step === "build" && !answer.reply.length) return make(run, { ...event, name: "built" });
  remember(run, task, { kind: "fix", changed: fixFiles.length > 0, reply: answer.reply });
  return moveUnlessTripped(run, { ...event, name: "built" });
};

const reviewEntry = (findings, before, recheck) => {
  const known = before.map(f => f.id);
  const states = new Map(findings.map(f => [f.id, f.state]));
  return {
    kind: "review",
    recheck: [
      ...recheck.map(({ finding }) => ({ finding, outcome: states.get(finding) })),
      ...findings.filter(f => !known.includes(f.id) && isOpen(f)).map(f => ({ finding: f.id, outcome: "open" }))
    ]
  };
};

const gatekeeperDone = (run, { action: { task } }, answer, findings) => {
  const before = taskOf(run, task).findings;
  update(run, task, { findings });
  remember(run, task, reviewEntry(findings, before, answer.recheck));
  const entry = run.records[task].history.at(-1);
  const event = { task, by: "gatekeeper" };
  if (answer.verdict === "safe") return make(run, { ...event, name: "gate_safe" });
  if (answer.verdict === "person") return make(run, { ...event, name: "ask", reason: answer.reason, ask: answer.ask });
  const outcome = moveUnlessTripped(run, { ...event, name: "gate_not_yet", reasons: answer.reasons });
  // The move gives the reasons their ids, so they are remembered after it.
  entry.recheck = reviewEntry(taskOf(run, task).findings, before, answer.recheck).recheck;
  return outcome;
};

const finishReview = (run, number) => {
  const { findings } = taskOf(run, number), record = run.records[number];
  const verdictOf = role => record.current.find(e => e.action.role === role)?.answer.verdict;
  const quickCleared = verdictOf("security") === "pass" && !findings.some(f => f.role === "security_quick" && isOpen(f));
  const chosen = record.current.map(e => e.action.role);
  const passed = chosen.filter(role => verdictOf(role) === "pass" || (role === "security_quick" && quickCleared));
  record.fixFiles = [];
  const event = { task: number, by: "program" };
  return passed.length === chosen.length
    ? make(run, { ...event, name: "review_passed", chosen, passed })
    : moveUnlessTripped(run, { ...event, name: "review_failed" });
};

// The breaker must not count a finding as closed when full Security says in the same round that it is open.
const correctQuickPass = (history, said) => {
  const round = history.slice(history.findLastIndex(e => e.kind !== "review") + 1);
  for (const known of round.flatMap(e => e.recheck)) known.outcome = said.find(r => r.finding === known.finding)?.outcome ?? known.outcome;
};

const reviewerDone = (run, { action: { task, role } }, answer, findings) => {
  const record = run.records[task], before = taskOf(run, task).findings;
  // What full Security said about a quick pass finding stands, whichever of the two answers last.
  const security = role === "security_quick" ? record.current.find(e => e.action.role === "security")?.answer : null;
  const said = new Map((security?.recheck ?? []).map(r => [r.finding, r.outcome]));
  const settled = findings.map(f => said.has(f.id) ? { ...f, state: said.get(f.id) } : f);
  update(run, task, { findings: settled });
  if (role === "security") correctQuickPass(record.history, answer.recheck);
  remember(run, task, reviewEntry(settled, before, answer.recheck));
  const isOver = !record.current.some(isUnfinished) && !missingRoles(run, taskOf(run, task)).length;
  return isOver ? finishReview(run, task) : {};
};

const scriptDone = (run, { action: { task, step } }, { outcome, failed }, undone) => {
  const event = { task, by: "script" };
  if (step === "check") {
    remember(run, task, { kind: "checks", failed: failed ?? [] });
    return outcome === "passed"
      ? make(run, { ...event, name: "checks_passed" })
      : moveUnlessTripped(run, { ...event, name: "checks_failed" });
  }
  if (step === "merge" && outcome === "merged") return make(run, { ...event, name: "merge_done" });
  if (step === "verify" && outcome === "passed") return make(run, { ...event, name: "verify_passed" });
  if (failed) remember(run, task, { kind: "checks", failed });
  if (step === "merge") return make(run, { ...event, name: "merge_blocked" });
  run.records[task].undoneMerges += 1;
  return make(run, { ...event, name: "verify_failed", undone });
};

// Finds the action an event is about, and refuses what can no longer change anything.
const about = (run, { kind, action: id }, result = null) => {
  if (typeof id !== "string") return refuse("action must be the id of an action");
  for (const { current, past } of Object.values(run.records)) {
    const entry = current.find(e => e.action.id === id);
    const finished = entry ? entry.result : Object.hasOwn(past, id) ? past[id] : undefined;
    if (finished && isDeepStrictEqual(finished, result)) return { isRepeated: true };
    if (finished || finished === null && !entry) return refuse("this action is finished");
    if (!entry) continue;
    const task = taskOf(run, entry.action.task);
    if (isHeld(task)) return refuse(`task ${task.number} is stopped`);
    if (kind === "started" && entry.started) return refuse("this action was already started");
    if (kind !== "started" && !entry.started) return refuse("this action has not been started");
    return { entry, task };
  }
  return refuse("there is no action with this id");
};
const sentProblems = (action, sent) => [
  ...(sent.action === action.id ? [] : ["sent.action is not the id of this action"]),
  ...(sent.version === action.version ? [] : ["sent.version is not the version this action is about"])
];

const HANDLERS = {
  look: () => ({}),
  started: (run, event) => {
    const { entry, problems } = about(run, event);
    if (problems) return { problems };
    entry.started = true;
    return {};
  },
  interrupted: (run, event) => {
    const { entry, problems } = about(run, event);
    if (problems) return { problems };
    entry.started = false;
    return {};
  },
  failed: (run, event) => {
    const result = { kind: "failed" };
    const { entry, isRepeated, problems } = about(run, event, result);
    if (isRepeated || problems) return { problems };
    return failAgent(run, entry, result);
  },
  answer: (run, event) => {
    const { sent, work } = event;
    const result = { kind: "answer", sent, ...(work !== undefined && { work }) };
    const { entry, task, isRepeated, problems } = about(run, event, result);
    if (isRepeated || problems) return { problems };
    const { action } = entry, { role } = action;
    if (role === "script") return refuse("this action does not accept an answer from an agent");
    const wrongWork = role === "builder" ? workProblems(task, action, work ?? null) : work === undefined ? [] : ["only a Builder changes the code"];
    if (wrongWork.length) return refuse(...wrongWork);

    const read = readAnswer(task, role, sent, run.settings);
    const bad = read.problems ?? sentProblems(action, sent);
    if (bad.length && entry.wasRefused) {
      const { problems: refused } = failAgent(run, entry, { kind: "failed" });
      return refused ? { problems: refused } : { badAnswer: bad };
    }
    if (bad.length) {
      entry.wasRefused = true;
      return { badAnswer: bad, askAgain: true };
    }
    entry.result = result;
    entry.answer = read.answer;
    if (role === "builder") return builderDone(run, entry, read.answer, work);
    return (role === "gatekeeper" ? gatekeeperDone : reviewerDone)(run, entry, read.answer, read.findings);
  },
  result: (run, event) => {
    const { sent, undone } = event;
    const result = { kind: "result", sent, ...(undone !== undefined && { undone }) };
    const { entry, isRepeated, problems } = about(run, event, result);
    if (isRepeated || problems) return { problems };
    if (undone !== undefined && typeof undone !== "boolean") return refuse("undone must be true or false");
    const { action } = entry, wrongShape = checkScriptResult(action.step, sent);
    if (wrongShape.length) return refuse(...wrongShape);
    const wrongAction = sentProblems(action, sent);
    if (wrongAction.length) return refuse(...wrongAction);
    entry.result = result;
    return scriptDone(run, entry, sent.result, undone);
  },
  owner: (run, { task, name, dependents }) => make(run, { task, name, dependents, by: "owner" }),
  owner_merged: (run, { task, inMilestoneBranch }) => make(run, { task, name: "owner_merged", inMilestoneBranch, by: "script" }),
  run_started: run => {
    run.endings = [];
    return {};
  },
  recovered: (run, { tasks, repeat }) => {
    const problems = checkTasks(tasks);
    if (problems.length) return { problems };
    if (!Array.isArray(repeat)) return refuse("repeat must be a list of task numbers");
    replaceTasks(run, structuredClone(tasks));
    for (const { number } of tasks) if (repeat.includes(number)) handBack(run.records[number]);
    return {};
  }
};

const contextProblems = ({ usedPercent, base }) => {
  const sample = { task: 1, attempt: 1, round: 1, step: "build", role: "builder", try: 1 };
  return [
    ...(Number.isFinite(usedPercent) ? [] : ["usedPercent must be a number"]),
    ...(checkAction({ id: actionId(sample), ...sample, version: base }).length ? ["base must be a full Git commit id"] : [])
  ];
};

// Gives `{ state }`, or `{ problems }` when the tasks are refused.
export function newState(tasks) {
  const problems = checkTasks(tasks);
  if (problems.length) return { problems };
  return { state: { tasks: structuredClone(tasks), records: Object.fromEntries(tasks.map(t => [t.number, newRecord()])), endings: [] } };
}

// `base` is the newest version of the milestone branch, where new work starts.
// `usedPercent` is how much of the usage window is gone.
//
// Gives `{ state, actions, waiting, held, pauses }`: the actions to start, the ids of those already running, why every
// other task is not worked on, and why no new task starts. An agent whose id is not in `waiting` must be stopped.
// A refused event gives `{ state, problems }` with the state as it was. A bad answer gives both, because it counts
// against the agent. With `askAgain`, the same agent may answer once more.
export function advance(state, event, { settings, usedPercent, base }) {
  const wrong = contextProblems({ usedPercent, base });
  if (wrong.length) return { state, problems: wrong };
  if (typeof event?.kind !== "string" || !Object.hasOwn(HANDLERS, event.kind)) return { state, problems: ["there is no event of this kind"] };
  const run = { ...structuredClone(state), settings, usedPercent, base, paused: false };
  const { problems, badAnswer, askAgain } = HANDLERS[event.kind](run, structuredClone(event));
  if (problems) return { state, problems };
  const next = settle(run);
  const { tasks, records, endings } = run;
  return {
    state: { tasks, records, endings }, ...next,
    ...(badAnswer && { problems: badAnswer }), ...(askAgain && { askAgain })
  };
}
