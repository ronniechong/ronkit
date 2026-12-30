// Plays one whole milestone with pretend agents, scripts, Git, crashes, a clock and an owner, all decided by the seed.
// `rules` holds the functions under test: { newState, advance, recover }.

import { newChecker } from "./checker.mjs";
import { newRandom } from "./random.mjs";

const MOST_STEPS = 20_000;
const REVIEWERS = ["security_quick", "security", "code", "ui", "qa"];
const QUESTIONS = ["Needs an account or key", "Costs money", "Cannot be undone", "Weakens a protection", "Plan does not cover it"];
const FILES = ["src/a.js", "src/b.js", "src/auth/login.js", "src/ui/page.js", "notes.md"];
const CHECKS = ["unit", "lint", "build"];

// How often things go wrong. `stuck` agents work without ever getting anywhere.
const MOODS = {
  smooth: { crash: 0.02, bad: 0.02, checkFails: 0.1, finds: 0.1, fixes: 0.9, idle: 0.02, notYet: 0.05, asks: 0.01, blocked: 0.05, verifyFails: 0.05, slow: 0.02, undecided: 0.02, stopsPush: 0.01 },
  rough: { crash: 0.08, bad: 0.1, checkFails: 0.3, finds: 0.25, fixes: 0.6, idle: 0.1, notYet: 0.25, asks: 0.05, blocked: 0.2, verifyFails: 0.25, slow: 0.1, undecided: 0.1, stopsPush: 0.03 },
  awful: { crash: 0.2, bad: 0.2, checkFails: 0.6, finds: 0.5, fixes: 0.2, idle: 0.2, notYet: 0.5, asks: 0.1, blocked: 0.4, verifyFails: 0.5, slow: 0.2, undecided: 0.2, stopsPush: 0.05 }
};
const STUCK = [
  { checkFails: 1 },
  { finds: 1, fixes: 0 },
  { finds: 1, fixes: 1 },
  { notYet: 1 },
  { blocked: 1 },
  { verifyFails: 1 },
  { crash: 1 },
  { bad: 1 },
  { slow: 1 },
  { undecided: 1 },
  { stopsPush: 1 },
  { idle: 1, finds: 1, fixes: 0 },
  { crash: 0.5, checkFails: 0.7, finds: 0.9, fixes: 0.5, notYet: 1 }
];
const NEVER = { crash: 0, bad: 0, checkFails: 0, finds: 0, fixes: 1, idle: 0, notYet: 0, asks: 0, blocked: 0, verifyFails: 0, slow: 0, undecided: 0, stopsPush: 0 };

const newSettings = ({ chance, whole, pick }) => {
  const run = () => chance(0.8) ? "auto" : pick(["always", "never"]);
  const limit = p => chance(p) ? { maxRounds: 1 } : {};
  return {
    agents: { code: { run: run(), ...limit(0.2) }, security: { run: run() }, ui: { run: run(), maxRounds: chance(0.7) ? 1 : whole(2, 5) }, qa: { run: run(), ...limit(0.2) } },
    review: { maxRounds: whole(1, 5), maxCheckFixes: whole(1, 5), lastTry: chance(0.7), alwaysReview: { security: ["src/auth/**"], ui: ["src/ui/**"] } },
    limits: {
      parallel: whole(1, 3), agentRuns: chance(0.5) ? 20 : whole(3, 30), agentMinutes: pick([10, 30]), tasksPerRun: chance(0.25) ? whole(1, 3) : 0,
      stuckInARow: whole(1, 4), pauseAtUsage: 80, pauseAtNeedsYou: whole(1, 4)
    },
    merge: { auto: chance(0.85) }, commands: { test: chance(0.9) ? "npm test" : "" }
  };
};
const newTasks = ({ chance, whole, pick, some }) => Array.from({ length: whole(1, 8) }, (_, i) => ({
  number: i + 1, type: pick(["feature", "bug", "chore", "docs", "test", "research"]), areas: some(["ui", "api"], 0.3),
  size: pick(["S", "M"]), risk: chance(0.25) ? "high" : "low", wave: whole(1, 3),
  blockedBy: some(Array.from({ length: i }, (_, n) => n + 1), 0.25),
  status: chance(0.7) ? "Ready" : "Backlog", step: "waiting", stopped: false,
  attempt: 1, round: 1, checkFixes: 0, lastTry: false, agentRuns: 0, version: null, files: [], findings: []
}));

export function simulate(seed, rules, { isStuck = false } = {}) {
  const random = newRandom(seed), { chance, whole, pick, some } = random;
  const settings = newSettings(random), tasks = newTasks(random);
  const mood = isStuck ? { ...NEVER, ...pick(STUCK) } : MOODS[pick(["smooth", "rough", "awful"])];
  const checker = newChecker({ settings, tasks });

  let commits = 0, words = 0, usedPercent = 0, state = rules.newState(tasks).state;
  let offered = [], running = [], late = [], reports = [];
  let clock = 0;
  const timers = new Map();
  const newVersion = () => (++commits).toString(16).padStart(40, "0");
  let base = newVersion();
  const text = () => `Finding ${++words}`;

  // What is really in Git: the pull request and branch of each task, and the files changed at each version.
  const pulls = new Map(), inBranch = new Set(), filesAt = new Map();
  const push = (number, version, files) => {
    filesAt.set(version, files);
    pulls.set(number, { state: "open", version, files });
  };
  const land = number => {
    pulls.get(number).state = "merged";
    inBranch.add(number);
    base = newVersion();
  };

  const send = (event, more = {}) => {
    const result = rules.advance(state, event, { settings, usedPercent, base });
    checker.saw({ event, result, usedPercent, inBranch, ...more });
    state = result.state;
    if (!result.actions) return result;
    offered = result.actions;
    const stopped = running.filter(a => !result.waiting.includes(a.id));
    running = running.filter(a => !stopped.includes(a));
    if (stopped.length && chance(0.3)) late.push(...stopped);
    return result;
  };
  const taskOf = number => state.tasks.find(t => t.number === number);

  const recheck = (task, role, fixes) => {
    const mine = task.findings.filter(f => f.level === "must_fix" && f.role === role);
    const quick = role === "security" ? task.findings.filter(f => f.level === "must_fix" && f.role === "security_quick" && chance(0.7)) : [];
    return [...mine.filter(f => f.state === "open" || chance(0.1)), ...quick]
      .map(f => ({ finding: f.id, outcome: chance(fixes) ? pick(["fixed", "fixed", "accepted"]) : "open" }));
  };
  const isOpenIn = answer => answer.recheck.some(r => r.outcome === "open");
  const question = () => ({ reason: pick(QUESTIONS), ask: "Please decide" });

  const build = (task, { version, step }) => {
    const open = task.findings.filter(f => f.level === "must_fix" && f.state === "open");
    const isIdle = chance(mood.idle), files = isIdle ? [] : [pick(FILES), ...some(FILES, 0.2)].filter((f, i, all) => all.indexOf(f) === i);
    const says = isIdle && open.length && chance(0.5) ? () => "declined" : () => chance(0.85) ? "fixed" : "declined";
    const reply = open.map(f => ({ finding: f.id, outcome: says(), note: "Looked at it" }));
    const before = filesAt.get(version) ?? [];
    const work = { version: isIdle ? version : newVersion(), files: [...new Set([...before, ...files])], fixFiles: files };
    const answer = chance(mood.asks) ? { result: "ask", summary: "Not sure", reply: [], ...question() }
      : chance(mood.asks) ? { result: "too_big", summary: "Too much", reply: [] }
      : { result: "done", summary: step === "fix" ? "Fixed it" : "Built it", reply };
    return { answer, work };
  };
  const reviewCode = (task, { role }) => {
    const answer = { recheck: recheck(task, role, mood.fixes), findings: [] };
    if (chance(mood.finds)) answer.findings = Array.from({ length: whole(1, 2) }, () =>
      ({ level: isStuck || chance(0.6) ? "must_fix" : "suggestion", text: text(), file: chance(0.5) ? pick(FILES) : null }));
    const isFailing = isOpenIn(answer) || answer.findings.some(f => f.level === "must_fix");
    return { verdict: isFailing ? "fail" : "pass", summary: "Read it", ...answer };
  };
  const guard = (task, { role }) => {
    const answer = { summary: "Read everything", reasons: [], recheck: recheck(task, role, mood.fixes) };
    if (chance(mood.asks)) return { verdict: "person", ...answer, ...question() };
    if (chance(mood.notYet) || isOpenIn(answer)) return { verdict: "not_yet", ...answer, reasons: [text()] };
    return { verdict: "safe", ...answer };
  };

  // Ways an answer can go wrong. Some leave it valid, which the checker works out for itself.
  const spoil = (answer, action, task) => {
    if (action.role === "gatekeeper" && chance(0.5)) return { ...answer, verdict: "safe" };
    const others = task.findings.filter(f => f.role !== action.role);
    return pick([
      () => ({ ...answer, extra: "field" }),
      () => ({ ...answer, summary: "" }),
      () => answer.verdict ? { ...answer, verdict: { pass: "fail", fail: "pass", safe: "not_yet", not_yet: "safe", person: "safe" }[answer.verdict] } : { ...answer, result: "finished" },
      () => answer.verdict ? { ...answer, recheck: answer.recheck.slice(1) } : { ...answer, reply: answer.reply.slice(1) },
      () => others.length && answer.verdict ? { ...answer, recheck: [...answer.recheck, { finding: pick(others).id, outcome: "fixed" }] } : null,
      () => ({ outcome: "passed" })
    ])();
  };

  const agentReport = action => {
    const task = taskOf(action.task);
    if (chance(mood.crash)) return { event: { kind: "failed", action: action.id }, isHonest: true };
    const { answer, work } = action.role === "builder" ? build(task, action)
      : { answer: (action.role === "gatekeeper" ? guard : reviewCode)(task, action) };
    // Rare by itself, and the last thing between an open problem and a merge.
    const isBlind = action.role === "gatekeeper" && isOpenIn(answer) && chance(0.5);
    const isSpoiled = isBlind || chance(mood.bad);
    const sent = {
      action: action.id, version: isSpoiled && chance(0.2) ? newVersion() : action.version,
      answer: isBlind ? { ...answer, verdict: "safe" } : isSpoiled ? spoil(answer, action, task) : answer
    };
    return { event: { kind: "answer", action: action.id, sent, ...(work && { work }) }, isHonest: !isSpoiled };
  };
  // Gives true when the agent may only hand back its answer.
  const readTimer = ({ id }) => {
    const { since, waited } = timers.get(id);
    return send({ kind: "time", action: id, ranMinutes: clock - since, waitedMinutes: waited }, { isHonest: true }).overTime.includes(id);
  };
  const sleep = () => {
    const minutes = whole(20, 300);
    clock += minutes;
    for (const { id } of running) timers.get(id).waited += minutes;
  };
  const failure = () => ({ outcome: "failed", failed: isStuck || chance(0.6) ? ["unit"] : [pick(CHECKS), "unit"] });
  // A script finds things as they are, also when an earlier one was cut off half way.
  const runScript = ({ task: number, step }) => {
    if (step === "check") return { result: chance(mood.checkFails) ? failure() : { outcome: "passed" } };
    if (step === "merge") {
      if (!inBranch.has(number) && chance(mood.blocked)) return { result: chance(0.5) ? { outcome: "conflict" } : { ...failure(), outcome: "checks_failed" } };
      if (!inBranch.has(number)) land(number);
      return { result: { outcome: "merged" } };
    }
    if (inBranch.has(number) && !chance(mood.verifyFails)) return { result: { outcome: "passed" } };
    inBranch.delete(number);
    return { result: failure(), undone: true };
  };
  const scriptReport = action => {
    const says = kind => ({ event: { kind, action: action.id }, isHonest: true });
    if (action.step === "check" && chance(mood.stopsPush)) return says("push_stopped");
    if (action.step === "verify" && chance(mood.undecided)) return says("undecided");
    const { result, undone } = runScript(action);
    return { event: { kind: "result", action: action.id, sent: { action: action.id, version: action.version, result }, ...(undone && { undone }) }, isHonest: true };
  };

  const finish = action => {
    const isScript = action.role === "script";
    if (isScript && chance(0.05)) send({ kind: "answer", action: action.id, sent: { action: action.id, version: action.version, answer: { outcome: "passed" } } });
    if (!isScript && chance(0.05)) send({ kind: "result", action: action.id, sent: { action: action.id, version: action.version, result: { outcome: "passed" } } });
    if (action.step !== "check" && chance(0.03)) send({ kind: "push_stopped", action: action.id });
    if (action.step !== "verify" && chance(0.03)) send({ kind: "undecided", action: action.id });
    if (!isScript && chance(mood.slow)) clock += settings.limits.agentMinutes + 1;
    const isCutOff = !isScript && readTimer(action) && (isStuck || chance(0.5));
    const { event, isHonest } = isCutOff ? { event: { kind: "failed", action: action.id }, isHonest: true }
      : isScript ? scriptReport(action) : agentReport(action);
    if (event.undone && chance(0.3)) send({ ...event, undone: false });
    const result = send(event, { isHonest });
    if (!result.actions || result.askAgain) return;
    running = running.filter(a => a !== action);
    if (event.work && !result.problems) push(action.task, event.work.version, event.work.files);
    if (chance(0.1)) reports.push(event);
  };

  const startRun = () => {
    const numbers = state.tasks.map(t => t.number);
    if (chance(0.05)) send({ kind: "run_started", scope: pick([undefined, [], [numbers.length + 1], numbers.length]) });
    const chosen = chance(0.25) ? some(numbers, 0.5) : [];
    send({ kind: "run_started", scope: chosen.length ? chosen : null }, { isHonest: true });
  };

  const askOwner = () => {
    const task = pick(state.tasks), { number, status, step } = task;
    const isOnGitHub = pulls.get(number)?.state === "open" && !["Backlog", "Ready", "Done"].includes(status);
    if (isOnGitHub && chance(step === "ready_to_merge" ? 0.8 : 0.1)) {
      if (chance(0.2)) send({ kind: "owner_merged", task: number, inMilestoneBranch: false });
      land(number);
      if (chance(0.3)) return crash();
      return send({ kind: "owner_merged", task: number, inMilestoneBranch: true }, { isHonest: true });
    }
    if (chance(0.15)) return startRun();
    if (chance(0.15)) return send({ kind: "run_stopped", now: chance(0.5) }, { isHonest: true });
    const usual = { "Backlog": ["approve"], "Needs you": ["answered", "answered", "answered", "retry", "cancel"], "Ready": ["retry", "cancel"], "Done": [] }[status]
      ?? (task.stopped ? ["resume", "resume", "retry", "cancel"] : ["stop", "stop", "retry", "cancel"]);
    const name = usual.length && chance(0.9) ? pick(usual) : pick(["approve", "answered", "stop", "resume", "retry", "cancel", "start", "gate_safe", "merge_done"]);
    const dependents = name === "cancel" && state.tasks.some(t => t.status !== "Done" && t.blockedBy.includes(number)) && chance(0.8) ? pick(["unlink", "unlink", "cancel"]) : undefined;
    const result = send({ kind: "owner", task: number, name, ...(dependents && { dependents }) });
    if (name === "retry" && result.actions) pulls.delete(number);
  };

  // Everyone who was working is gone, some of them half way. The board and Git survive.
  const crash = () => {
    for (const action of running) {
      if (action.role === "script" && chance(0.5)) runScript(action);
      if (action.role === "builder" && chance(0.3)) push(action.task, newVersion(), [...new Set([...(filesAt.get(action.version) ?? []), pick(FILES)])]);
    }
    running = [];
    const isAllLost = chance(0.2), lost = state.tasks.filter(() => isAllLost || chance(0.1)).map(t => t.number);
    const found = state.tasks.map(t => ({
      number: t.number, type: t.type, areas: t.areas, size: t.size, risk: t.risk, wave: t.wave, blockedBy: t.blockedBy,
      status: t.status, step: t.step, stopped: t.stopped, reason: t.reason ?? null, inMilestoneBranch: inBranch.has(t.number),
      pullRequest: structuredClone(pulls.get(t.number) ?? null), lastAttempt: t.attempt,
      newComments: some(["owner", "factory", "unsure"], 0.3)
    }));
    const isKept = number => !lost.includes(number);
    const isRunLost = lost.length === found.length;
    state = isRunLost ? rules.newState([]).state : {
      ...state,
      tasks: state.tasks.filter(t => isKept(t.number)),
      records: Object.fromEntries(Object.entries(state.records).filter(([number]) => isKept(Number(number))))
    };
    const { tasks: right, repeat } = rules.recover({ saved: state.tasks, found: found.map(({ step, ...seen }) => seen) });
    send({ kind: "recovered", tasks: right, repeat }, { isHonest: true, found, lost });
    if (isRunLost && chance(0.9)) startRun();
  };

  const disturb = () => pick([
    askOwner, askOwner, askOwner, crash, sleep,
    () => { usedPercent = pick([10, 50, 79, 80, 95, null]); send({ kind: "look" }); },
    () => {
      if (!running.length) return;
      const action = pick(running);
      running = running.filter(a => a !== action);
      send({ kind: "interrupted", action: action.id }, { isHonest: true });
    }
  ])();

  let disturbances = isStuck ? 0 : whole(0, 25), newRuns = isStuck ? 0 : whole(0, 3), steps = 0;
  send({ kind: "look" });
  startRun();
  for (; steps < MOST_STEPS && !checker.faults.length; steps += 1) {
    clock += whole(0, 2);
    if (late.length) {
      const { event } = agentOrScriptLate(late.pop());
      send(event);
    } else if (reports.length && chance(0.5)) send(reports.pop());
    else if (disturbances && chance(0.05)) {
      disturbances -= 1;
      disturb();
    } else if (chance(0.03)) send({ kind: "look" });
    else if (chance(0.1) && running.some(a => a.role !== "script")) readTimer(pick(running.filter(a => a.role !== "script")));
    else if (offered.length && (!running.length || chance(0.6))) {
      const action = pick(offered);
      if (!send({ kind: "started", action: action.id }, { isHonest: true }).problems) {
        running.push(action);
        timers.set(action.id, { since: clock, waited: 0 });
      }
      if (chance(0.03)) send({ kind: "started", action: action.id });
    } else if (running.length) finish(pick(running));
    else if (state.tasks.some(t => t.status === "Backlog")) send({ kind: "owner", task: state.tasks.find(t => t.status === "Backlog").number, name: "approve" });
    else if (newRuns && chance(0.7)) {
      newRuns -= 1;
      startRun();
    } else if (disturbances) {
      disturbances -= 1;
      disturb();
    } else break;
  }
  const last = send({ kind: "look" });
  if (steps === MOST_STEPS) checker.faults.push("the run never ended");
  else if (!checker.faults.length) checker.ended(last);
  return { seed, faults: checker.faults, seen: checker.seen, steps, tasks: state.tasks, settings, mostStarts: checker.mostStarts() };

  // Someone who was told to stop but answers anyway. A script like that touches nothing, because it was stopped.
  function agentOrScriptLate(action) {
    if (action.role !== "script") return agentReport(action);
    return { event: { kind: "result", action: action.id, sent: { action: action.id, version: action.version, result: { outcome: action.step === "merge" ? "merged" : "passed" } } } };
  }
}
