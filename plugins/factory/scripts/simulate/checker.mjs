// Judges a simulated milestone from the outside: what was sent, what came back and what is really in Git.
// It keeps its own books and shares no code with the rules, so a fault in them cannot hide itself. It must import nothing.

const STUCK = "Agents are stuck", TO_MERGE = "Ready for you to merge", NOT_COVERED = "Plan does not cover it";
const IN_PROGRESS = ["Building", "Review"];
const AGENT_STEPS = { build: ["builder"], fix: ["builder"], review: ["security_quick", "security", "code", "ui", "qa"], gate: ["gatekeeper"] };
const SCRIPT_STEPS = ["check", "merge", "verify"];
const SECURITY = ["security_quick", "security"];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isWorking = t => IN_PROGRESS.includes(t.status);
const finishesWhenStopped = t => ["merge", "verify"].includes(t.step);
const isHeld = t => t.stopped && !finishesWhenStopped(t);

// Only folders are understood, which is all the simulations use.
const touches = (files, patterns) => patterns.some(pattern => {
  if (!pattern.endsWith("/**")) throw new Error("the checker only understands folders");
  return files.some(f => f.startsWith(pattern.slice(0, -2)));
});

// `fixes` in a row left the same checks failing. `fix` is the one not judged yet.
const noFailure = () => ({ key: null, fixes: 0, declined: 0, fix: null });
const newBook = (attempt, findings = new Map()) => ({
  attempt, round: 1, lastTry: false, checkFixes: 0,
  findings, touched: [], checks: noFailure(),
  required: [], answers: new Map(), isJudged: true, checkedVersion: null, safeVersion: null,
  agents: new Set(), version: null, files: []
});

export function newChecker({ settings, tasks: firstTasks }) {
  const { review, limits, agents: roles } = settings;
  const faults = [], seen = {}, actions = new Map(), books = new Map(firstTasks.map(t => [t.number, newBook(t.attempt)]));
  const starts = new Map(), stoppedByOwner = new Set();
  let tasks = structuredClone(firstTasks), offered = [], stuckRow = 0, stuckPause = false, usedPercent = 0;
  // Nothing runs until the owner starts it. `begun` holds the tasks that count as part of the run, whatever its scope.
  let runStopped = "now", scope = null, begun = new Set(), undecided = new Set();

  const fault = text => faults.push(text);
  const count = what => { seen[what] = (seen[what] ?? 0) + 1; };
  const taskIn = (list, number) => list.find(t => t.number === number);
  const now = number => taskIn(tasks, number);
  const isPaused = () => stuckPause || undecided.size > 0 || usedPercent === null || usedPercent >= limits.pauseAtUsage;
  const isUndecided = t => t.step === "verify" && undecided.has(t.number);
  const isParked = t => isUndecided(t) || Boolean(runStopped) && !finishesWhenStopped(t);
  const needYou = list => list.filter(t => t.status === "Needs you").length;
  const openIn = book => [...book.findings.values()].filter(f => f.isOpen);

  // The first way for things to go on that fits is taken. None fitting is a fault.
  const expect = (number, why, ...ways) => {
    const task = now(number);
    const way = ways.find(w => Object.keys(w.to).every(k => same(w.to[k], task[k])));
    if (!way) fault(`task ${number}: after ${why}, it is in ${task.step}, round ${task.round}${task.lastTry ? ", last try" : ""}, expected ${ways.map(w => JSON.stringify(w.to)).join(" or ")}`);
    else if (way.name) count(way.name);
  };
  const stuck = name => ({ name, to: { status: "Needs you", step: "question", reason: STUCK } });
  const outOfAgents = (book, needed) => book.agents.size + needed > limits.agentRuns ? [stuck("out of agents")] : [];
  const limited = (book, name) => review.lastTry && !book.lastTry
    ? { name: "last try", to: { step: "fix", round: book.round + 1, lastTry: true } }
    : stuck(name);
  // `trips` is "yes" when the breaker must trip, and "maybe" when declined findings leave it open.
  const orTripped = (book, trips, name, usual) => {
    if (trips === "yes") count(name);
    const ways = trips === "yes" ? [limited(book, name)] : trips === "maybe" ? [usual, limited(book, name)] : [usual];
    return [...ways, ...outOfAgents(book, 1)];
  };
  const failedRound = book => book.lastTry || book.round >= review.maxRounds
    ? limited(book, "rounds used up")
    : { to: { step: "fix", round: book.round + 1, lastTry: false } };

  const forgetTries = findings => findings.forEach(f => Object.assign(f, { stillOpen: 0, declined: 0, fix: null }));
  const enterRound = (book, task) => {
    if (book.round === task.round) return;
    // The owner can merge in the middle of a review. What was said until then still counts.
    if (!book.isJudged) judgeRechecks(book);
    const startsLastTry = task.lastTry && !book.lastTry;
    Object.assign(book, { round: task.round, lastTry: task.lastTry, checkFixes: 0, answers: new Map(), checkedVersion: null, safeVersion: null });
    if (!startsLastTry) return;
    book.checks = noFailure();
    forgetTries(book.findings);
  };

  const isOff = role => roles[role].run === "never";
  const chosenFromTheStart = (task, book) => {
    const wants = (role, isNeeded) => !isOff(role) && (roles[role].run === "always" || isNeeded);
    return [
      "security_quick",
      ...(wants("security", task.risk === "high" || touches(book.files, review.alwaysReview.security)) ? ["security"] : []),
      ...(wants("code", task.type !== "docs") ? ["code"] : []),
      ...(wants("ui", task.areas.includes("ui") || touches(book.files, review.alwaysReview.ui)) ? ["ui"] : []),
      ...(wants("qa", ["feature", "bug"].includes(task.type)) ? ["qa"] : [])
    ];
  };
  const chosenLater = (task, book) => [
    "security_quick",
    ...(!isOff("security") && (task.risk === "high" || touches(book.touched, review.alwaysReview.security)) ? ["security"] : []),
    ...(!isOff("code") && task.type !== "docs" ? ["code"] : [])
  ];
  const chooseReviewers = (task, book) => {
    const withOpen = openIn(book).map(f => f.role).filter(role => role !== "gatekeeper");
    const chosen = book.round === 1 || book.lastTry ? chosenFromTheStart(task, book) : chosenLater(task, book);
    Object.assign(book, { required: [...new Set([...chosen, ...withOpen])], answers: new Map(), isJudged: false });
  };

  const isPastLimit = (role, book) =>
    !SECURITY.includes(role) && !book.lastTry && book.round > (roles[role]?.maxRounds ?? review.maxRounds);

  // Finding ids come from the rules, so new findings are matched by their text, which the simulation never repeats.
  const addFindings = (book, task, role, sent) => {
    for (const { level, text } of sent) {
      const stored = task.findings.find(f => f.text === text);
      if (!stored) { fault(`task ${task.number}: a finding from ${role} was lost`); continue; }
      const isSuggestion = level === "suggestion" || isPastLimit(role, book);
      if (isSuggestion && level === "must_fix") count("must fix made a suggestion");
      book.findings.set(stored.id, { id: stored.id, role, isMustFix: !isSuggestion, isOpen: !isSuggestion, stillOpen: 0, declined: 0, fix: null });
    }
  };
  const compareFindings = (book, task) => {
    const mine = [...book.findings].map(([id, f]) => [id, f.role, f.isMustFix, f.isOpen]).sort((a, b) => a[0] - b[0]);
    const theirs = task.findings.map(f => [f.id, f.role, f.level === "must_fix", f.level === "must_fix" && f.state === "open"]).sort((a, b) => a[0] - b[0]);
    if (!same(mine, theirs)) fault(`task ${task.number}: the findings are ${JSON.stringify(theirs)}, expected ${JSON.stringify(mine)}`);
  };
  // Several fixes before one re-check count as one. Declining every finding is not a fix.
  const noteFix = (book, fix) => {
    for (const f of [book.checks, ...openIn(book)]) if (f.fix !== "counts") f.fix = fix;
  };
  // Counts each finding that was still open after a fix, and says whether that is once too often.
  const stillOpenTooOften = (book, rechecked) => {
    let trips = "no";
    for (const f of rechecked.map(id => book.findings.get(id)).filter(Boolean)) {
      if (!f.isOpen) Object.assign(f, { stillOpen: 0, declined: 0 });
      else if (f.fix) f[f.fix === "counts" ? "stillOpen" : "declined"] += 1;
      f.fix = null;
      if (f.stillOpen >= 2) trips = "yes";
      else if (f.stillOpen + f.declined >= 2 && trips === "no") trips = "maybe";
    }
    return trips;
  };

  const judgeRechecks = book => {
    const rechecked = new Set([...book.answers.values()].flatMap(a => a.recheck.map(r => r.finding)));
    book.isJudged = true;
    return stillOpenTooOften(book, [...rechecked]);
  };

  const builderAnswered = (task, book, { step }, answer, work) => {
    const number = task.number, where = `the Builder said ${answer.result}`;
    book.touched.push(...work.fixFiles);
    Object.assign(book, { version: work.version, files: work.files });
    if (answer.result === "ask") return expect(number, where, { name: "asked", to: { step: "question", reason: answer.reason } });
    if (answer.result === "too_big") return expect(number, where, { name: "too big", to: { step: "question", reason: NOT_COVERED } });
    const replied = answer.reply.map(r => r.finding);
    if (openIn(book).some(f => !replied.includes(f.id))) fault(`task ${number}: a Builder was done without a reply to every open "must fix"`);
    const isChanged = work.fixFiles.length > 0, declinedAll = answer.reply.length > 0 && answer.reply.every(r => r.outcome === "declined");
    const isFix = step === "fix" || answer.reply.length > 0;
    if (isFix) noteFix(book, declinedAll ? "declined" : "counts");
    // An owner's merge can get past a problem that was already there too often. The breaker may act on it here.
    const isOverdue = book.checks.fixes + book.checks.declined >= 2 || openIn(book).some(f => f.stillOpen + f.declined >= 2);
    const trips = isFix && !isChanged && !declinedAll ? "yes" : isOverdue ? "maybe" : "no";
    expect(number, where, ...orTripped(book, trips, "fix changed nothing", { to: { step: "check", round: book.round } }));
  };

  const checksEnded = (task, book, { version }, { outcome, failed }) => {
    if (outcome === "passed") {
      book.checks = noFailure();
      book.checkedVersion = version;
      chooseReviewers(task, book);
      return expect(task.number, "passing checks", { to: { step: "review", round: book.round } }, ...outOfAgents(book, book.required.length));
    }
    rememberFailed(book, failed);
    const usual = book.checkFixes >= review.maxCheckFixes ? limited(book, "check fixes used up") : { to: { step: "fix", round: book.round, lastTry: book.lastTry } };
    book.checkFixes += 1;
    const { fixes, declined } = book.checks;
    const trips = fixes >= 2 ? "yes" : fixes + declined >= 2 ? "maybe" : "no";
    expect(task.number, "failed checks", ...orTripped(book, trips, "same checks failed", usual));
  };
  const rememberFailed = (book, failed) => {
    const key = JSON.stringify([...new Set(failed)].sort()), { fix, ...last } = book.checks;
    book.checks = last.key !== key ? { ...noFailure(), key }
      : { ...last, fix: null, fixes: last.fixes + (fix === "counts"), declined: last.declined + (fix === "declined") };
  };

  const checkRecheck = (task, book, role, recheck) => {
    const open = openIn(book).filter(f => f.role === role).map(f => f.id);
    if (open.some(id => !recheck.some(r => r.finding === id))) fault(`task ${task.number}: ${role} did not re-check everything it raised`);
    for (const { finding, outcome } of recheck) {
      const f = book.findings.get(finding);
      const isAllowed = f && (f.role === role || role === "security" && f.role === "security_quick");
      if (!isAllowed) fault(`task ${task.number}: ${role} re-checked a finding that is not its own`);
      else if (f.isMustFix && !(role === "security_quick" && book.answers.get("security")?.recheck.some(r => r.finding === finding))) f.isOpen = outcome === "open";
    }
  };

  const reviewerAnswered = (task, book, { role, version }, answer) => {
    const said = answer.recheck.filter(r => r.outcome === "open" && book.findings.get(r.finding)?.isMustFix).length;
    checkRecheck(task, book, role, answer.recheck);
    addFindings(book, task, role, answer.findings);
    const isFailing = said > 0 || answer.findings.some(f => f.level === "must_fix" && !isPastLimit(role, book));
    const wasMadePass = answer.verdict === "fail" && !isFailing && answer.findings.some(f => f.level === "must_fix");
    if (!wasMadePass && (answer.verdict === "fail") !== isFailing) fault(`task ${task.number}: a contradictory verdict from ${role} was accepted`);
    book.answers.set(role, { passed: !isFailing, version, recheck: answer.recheck });
    if (role === "security_quick" && (book.round === 1 || book.lastTry) && (isFailing || answer.findings.length) && !isOff("security") && !book.required.includes("security")) {
      book.required.push("security");
      count("quick pass brought in full Security");
    }
    const missing = book.required.filter(r => !book.answers.has(r));
    const waits = { to: { step: "review", round: book.round } };
    if (missing.length) return expect(task.number, `an answer from ${role}`, waits, ...(missing.includes("security") ? outOfAgents(book, 1) : []));
    const isOpen = openIn(book).some(f => f.role !== "gatekeeper");
    const trips = judgeRechecks(book);
    book.touched = [];
    if (isOpen) expect(task.number, "a failed review", ...orTripped(book, trips, "must fix still open", failedRound(book)));
    else expect(task.number, "a passed review", { to: { step: "gate", round: book.round } }, ...outOfAgents(book, 1));
  };

  const gatekeeperAnswered = (task, book, { role, version }, answer) => {
    const number = task.number;
    checkRecheck(task, book, role, answer.recheck);
    const trips = stillOpenTooOften(book, answer.recheck.map(r => r.finding));
    if (answer.verdict === "person") return expect(number, "a question from the Gatekeeper", { name: "asked", to: { step: "question", reason: answer.reason } });
    if (answer.verdict === "safe") {
      if (openIn(book).length) fault(`task ${number}: "safe" was accepted with a "must fix" open`);
      book.safeVersion = version;
      return expect(number, "a Safe verdict", settings.merge.auto && settings.commands.test
        ? { to: { step: "merge" } }
        : { name: "ready for the owner to merge", to: { step: "ready_to_merge", reason: TO_MERGE } });
    }
    addFindings(book, task, role, answer.reasons.map(text => ({ level: "must_fix", text })));
    expect(number, "a Not yet verdict", ...orTripped(book, trips, "must fix still open", failedRound(book)));
  };

  const mergeEnded = (task, book, { outcome, failed }) => {
    if (outcome === "merged") return expect(task.number, "a merge", { name: "merged by the program", to: { step: "verify" } });
    if (failed) rememberFailed(book, failed);
    count("merge blocked");
    expect(task.number, "a blocked merge", failedRound(book), ...outOfAgents(book, 1));
  };
  const verifyEnded = (task, book, { outcome, failed }, inBranch) => {
    if (outcome === "passed") return expect(task.number, "a passed verify", { name: "done", to: { status: "Done", step: "merged" } });
    if (inBranch.has(task.number)) fault(`task ${task.number}: it went back to be fixed while its merge was not undone`);
    rememberFailed(book, failed);
    count("merge undone");
    expect(task.number, "a failed verify", failedRound(book), ...outOfAgents(book, 1));
  };

  const agentFailed = (task, action) => {
    if (action.isRestart) return expect(task.number, "a second agent failure", stuck("agent failed twice"));
    action.replaced = true;
    count("agent restarted");
    expect(task.number, "an agent failure", { to: { step: action.step, round: action.round } });
  };

  // Files touched since the last review stay touched, whichever attempt they are from.
  const newAttempt = (number, findings, code, isLost = false) => {
    const { attempt, touched } = books.get(number);
    books.set(number, { ...newBook(attempt + 1, findings), touched: isLost ? [] : touched, ...code });
  };
  const NO_CODE = { version: null, files: [] };
  const keepCode = number => ({ version: books.get(number).version, files: books.get(number).files });
  const codeOf = ({ pullRequest, inMilestoneBranch }) =>
    pullRequest?.state === "open" || inMilestoneBranch ? { version: pullRequest.version, files: pullRequest.files } : NO_CODE;
  const keepFindings = number => {
    const { findings } = books.get(number);
    forgetTries(findings);
    return findings;
  };
  const READY = [{ to: { status: "Ready", step: "waiting" } }, { to: { status: "Building", step: "build", stopped: false } }];

  const dependsOn = (list, number) => list.filter(t => t.status !== "Done" && t.blockedBy.includes(number));
  // Gives true or false when the rules say whether the owner may do this, and null when they leave it open.
  const mayOwner = ({ task: number, name, dependents }) => {
    const { status, step, stopped } = now(number);
    switch (name) {
      case "approve": return status === "Backlog";
      case "answered": return status === "Needs you";
      case "stop": case "resume": return !IN_PROGRESS.includes(status) ? false : (name === "stop") !== stopped ? true : null;
      case "retry": return status !== "Backlog" && status !== "Done" && !["merge", "verify"].includes(step);
      case "cancel":
        if (status === "Done" || ["merge", "verify"].includes(step)) return false;
        if (!dependsOn(tasks, number).length) return dependents === undefined ? true : null;
        return dependents === undefined ? false : dependents === "unlink" ? true : null;
      default: return false;
    }
  };

  const ownerActed = (before, { task: number, name, dependents }) => {
    count(`owner: ${name}`);
    if (name === "approve") return expect(number, name, ...READY);
    if (name === "stop") { stoppedByOwner.add(number); return expect(number, name, { to: { stopped: true, step: taskIn(before, number).step } }); }
    if (name === "resume") { stoppedByOwner.delete(number); return expect(number, name, { to: { stopped: false, step: taskIn(before, number).step } }, ...outOfAgents(books.get(number), 1)); }
    if (name === "cancel") {
      expect(number, name, { to: { status: "Done", step: "cancelled" } });
      for (const { number: other } of dependsOn(before, number)) {
        if (dependents === "cancel") expect(other, "its blocker was cancelled", { to: { step: "cancelled" } });
        else if (now(other).blockedBy.includes(number)) fault(`task ${other}: it is still blocked by ${number}`);
      }
      return;
    }
    stoppedByOwner.delete(number);
    newAttempt(number, ...(name === "answered" ? [keepFindings(number), keepCode(number)] : [new Map(), NO_CODE]));
    expect(number, name, ...READY);
    if (now(number).attempt !== books.get(number).attempt) fault(`task ${number}: ${name} did not start a new attempt`);
  };

  const isOver = action => action.outcome !== undefined;
  const reported = (before, { event, result }, inBranch) => {
    const action = actions.get(event.action);
    if (!action) return fault("something was accepted for an action that was never handed out");
    const { task: number, step, version } = action, task = now(number), book = books.get(number);
    if (isOver(action)) {
      if (!same(before, tasks)) fault(`task ${number}: a repeated report changed something`);
      return count("report repeated");
    }
    if (action.isDropped) return fault(`task ${number}: a late report for ${step} was accepted`);
    if (runStopped === "now" && !["merge", "verify"].includes(step)) fault(`task ${number}: a report was accepted after the run was stopped at once`);
    if (event.kind === "started") {
      if (action.isStarted) fault(`task ${number}: the same work was started twice`);
      if (isParked(task)) fault(`task ${number}: work was started that has to wait for the next run`);
      Object.assign(action, { isStarted: true, isOverTime: false });
      if (step === "merge") judgeMerge(task, book, action);
      return;
    }
    if (!action.isStarted) fault(`task ${number}: a report was accepted before the work was started`);
    if (event.kind === "interrupted") { action.isStarted = false; return; }
    if (event.kind === "time") {
      if (SCRIPT_STEPS.includes(step)) fault(`task ${number}: a script was given a time limit`);
      if (action.isOverTime || event.ranMinutes - event.waitedMinutes <= limits.agentMinutes) return;
      action.isOverTime = true;
      return count("agent over time");
    }
    if (event.kind === "undecided") {
      if (step !== "verify") fault(`task ${number}: ${step} was accepted as undecided`);
      action.isStarted = false;
      undecided.add(number);
      return expect(number, "an undecided check", { name: "merge undecided", to: { step: "verify" } });
    }
    if (event.kind === "push_stopped") {
      if (step !== "check") fault(`task ${number}: a push was stopped at ${step}`);
      action.outcome = "reported";
      return expect(number, "a stopped push", { name: "push stopped", to: { status: "Needs you", step: "question", reason: "Weakens a protection" } });
    }
    if (result.problems) {
      if (result.askAgain && action.wasRefused) fault(`task ${number}: an agent was asked for a third answer`);
      if (result.askAgain) { action.wasRefused = true; return count("bad answer"); }
      if (!action.wasRefused) fault(`task ${number}: a first bad answer was not asked for again`);
    }
    if (event.kind === "failed" || result.problems) {
      if (SCRIPT_STEPS.includes(step)) fault(`task ${number}: a script was treated as an agent`);
      action.outcome = "failed";
      return agentFailed(task, action);
    }
    action.outcome = "reported";
    const { sent } = event;
    if (sent.action !== event.action || sent.version !== version) fault(`task ${number}: a report about other work was accepted`);
    if (SCRIPT_STEPS.includes(step) !== (event.kind === "result")) return fault(`task ${number}: ${step} accepted a report from the wrong sender`);
    if (step === "check") checksEnded(task, book, action, sent.result);
    else if (step === "merge") mergeEnded(task, book, sent.result);
    else if (step === "verify") verifyEnded(task, book, sent.result, inBranch);
    else if (step === "review") reviewerAnswered(task, book, action, sent.answer);
    else if (step === "gate") gatekeeperAnswered(task, book, action, sent.answer);
    else builderAnswered(task, book, action, sent.answer, event.work);
  };

  const judgeMerge = (task, book, { version }) => {
    const passed = role => {
      const answer = book.answers.get(role);
      const isCleared = role === "security_quick" && book.answers.get("security")?.passed && !openIn(book).some(f => f.role === role);
      return answer?.version === version && (answer.passed || isCleared);
    };
    const missing = [
      ...(settings.merge.auto && settings.commands.test ? [] : ["permission to merge by itself"]),
      ...book.required.filter(role => !passed(role)).map(role => `a pass from ${role}`),
      ...(book.version === version ? [] : ["the newest code"]),
      ...(book.required.length ? [] : ["any review"]),
      ...(book.checkedVersion === version ? [] : ["passing checks"]),
      ...(openIn(book).length ? ["an answer to every must fix"] : []),
      ...(book.safeVersion === version ? [] : ["a Safe verdict"])
    ];
    if (missing.length) fault(`task ${task.number}: UNSAFE MERGE without ${missing.join(", ")} for this version`);
  };

  const newRun = (stopped, newScope, inProgress) => {
    [stuckRow, stuckPause] = [0, false];
    [runStopped, scope, begun, undecided] = [stopped, newScope, new Set(inProgress), new Set()];
  };
  const runStarted = (before, { scope: chosen }) => {
    if (chosen !== null && !(Array.isArray(chosen) && chosen.length && chosen.every(now))) return fault("a run was started for tasks that do not exist");
    const waited = before.filter(t => isWorking(t) && !isHeld(t) && isParked(t));
    newRun(null, chosen, before.filter(t => isWorking(t) && !isHeld(t)).map(t => t.number));
    for (const { number, step, round } of waited) {
      const book = books.get(number), needed = step === "review" ? book.required.filter(r => !book.answers.has(r)).length : 1;
      const isForAgents = !SCRIPT_STEPS.includes(step);
      expect(number, "a new run", { name: "carried on in a new run", to: { step, round } }, ...(isForAgents ? outOfAgents(book, needed) : []));
    }
    return waited.map(t => t.number);
  };
  const runWasStopped = ({ now: atOnce }) => {
    count(atOnce ? "run stopped at once" : "run stopped after the step");
    if (runStopped !== "now") runStopped = atOnce ? "now" : "after_step";
    if (atOnce) for (const a of actions.values()) if (!isOver(a) && !["merge", "verify"].includes(a.step)) a.isStarted = false;
  };

  const recovered = (before, { found, lost }) => {
    // Only saved data tells about the run and how tasks ended, so losing all of it ends the run and every pause.
    if (lost.length === found.length) newRun("now", null, []);
    for (const a of actions.values()) if (a.isStarted && !isOver(a)) a.isStarted = false;
    for (const seen of found) {
      const { number } = seen, task = now(number), wasStopped = stoppedByOwner.has(number);
      if (lost.includes(number)) newAttempt(number, new Map(), codeOf(seen), true);
      if (seen.inMilestoneBranch) {
        const isDone = seen.status === "Done";
        if (!isDone && taskIn(before, number)?.step !== "verify") count("recovery: found in the branch");
        expect(number, "recovery found it in the branch", { to: isDone ? { step: "merged" } : { step: "verify" } });
        continue;
      }
      if (seen.status === "Needs you" && seen.newComments.includes("owner")) {
        count("recovery: owner answered");
        if (!lost.includes(number)) newAttempt(number, keepFindings(number), keepCode(number));
        else books.get(number).attempt += 1;
        stoppedByOwner.delete(number);
        expect(number, "recovery found an answer", ...READY);
      } else if (seen.status === "Needs you") expect(number, "recovery", { to: { status: "Needs you" } });
      else if (lost.includes(number) && isWorking(seen)) {
        count("recovery: data lost");
        if (seen.pullRequest?.state === "open") expect(number, "recovery", { to: { step: "check", version: seen.pullRequest.version } });
        else if (!wasStopped) expect(number, "recovery", ...READY);
      } else if (!lost.includes(number) && isWorking(seen)) expect(number, "recovery", { to: { step: seen.step } });
      if (wasStopped && !task.stopped) fault(`task ${number}: recovery started a stopped task again`);
    }
  };

  const watchChanges = (before, about) => {
    for (const task of tasks) {
      const old = taskIn(before, task.number), book = books.get(task.number);
      enterRound(book, task);
      if (!isWorking(task)) stoppedByOwner.delete(task.number);
      if (!about.includes(task.number) && !same({ ...task, blockedBy: 0 }, { ...old, blockedBy: 0 }) && !(old.status === "Ready" && task.step === "build"))
        fault(`task ${task.number}: it changed because of something about another task`);
      if (old?.status !== task.status && (task.status === "Needs you" || task.step === "merged")) {
        stuckRow = task.reason === STUCK ? stuckRow + 1 : 0;
        if (stuckRow >= limits.stuckInARow) stuckPause = true;
      }
    }
    for (const task of tasks) {
      const old = taskIn(before, task.number);
      const isStarted = task.step === "build" && !task.stopped && (old?.step !== "build" || old.attempt !== task.attempt);
      if (!isStarted) continue;
      if (task.blockedBy.some(b => now(b).step !== "merged")) fault(`task ${task.number}: it started before its blockers were done`);
      if (tasks.filter(t => isWorking(t) && !isHeld(t)).length > limits.parallel) fault(`task ${task.number}: it started without a free slot`);
      if (isPaused()) fault(`task ${task.number}: it started while the run was paused`);
      if (runStopped) fault(`task ${task.number}: it started while the run was stopped`);
      if (scope && !scope.includes(task.number) && !begun.has(task.number)) fault(`task ${task.number}: it started, but is not part of this run`);
      if (!begun.has(task.number) && limits.tasksPerRun && begun.size >= limits.tasksPerRun) fault(`task ${task.number}: it started after the run had reached its number of tasks`);
      begun.add(task.number);
      if (needYou(tasks) >= limits.pauseAtNeedsYou) fault(`task ${task.number}: it started while too many tasks need the owner`);
    }
  };

  const watchActions = ({ actions: next, waiting, overTime }) => {
    const ids = [...next.map(a => a.id), ...waiting];
    for (const a of actions.values()) if (!isOver(a) && !ids.includes(a.id)) {
      const task = now(a.task), isSamePlace = same([a.attempt, a.round, a.step], [task.attempt, task.round, task.step]);
      if (!isSamePlace || !isHeld(task) && !isParked(task)) a.isDropped = true;
      else {
        if (a.isStarted && !isHeld(task)) fault(`task ${a.task}: ${a.role} was cut off, but may finish`);
        a.isStarted = false;
      }
    }
    for (const id of waiting) if (!actions.get(id)?.isStarted) fault("work counts as running that nobody is doing");
    const late = waiting.filter(id => actions.get(id)?.isOverTime);
    if (!same([...overTime].sort(), [...late].sort())) fault(`these agents are over their time: ${JSON.stringify(overTime)}, expected ${JSON.stringify(late)}`);
    for (const sent of next) {
      const task = now(sent.task), book = books.get(sent.task), known = actions.get(sent.id);
      if (isParked(task)) fault(`task ${sent.task}: ${sent.step} was handed out, but has to wait for the next run`);
      if (known?.isStarted || known?.isDropped || known && isOver(known)) fault(`task ${sent.task}: ${sent.step} was handed out twice`);
      if (known) continue;
      const replaces = [...actions.values()].find(a => a.replaced && same([a.task, a.attempt, a.round, a.step, a.role], [sent.task, sent.attempt, sent.round, sent.step, sent.role]));
      if (replaces) replaces.replaced = false;
      actions.set(sent.id, { ...sent, isRestart: Boolean(replaces) });
      if (isHeld(task)) fault(`task ${sent.task}: work was handed out while it is stopped`);
      if (!same([task.attempt, task.round, task.step, task.version], [sent.attempt, sent.round, sent.step, sent.version])) fault(`task ${sent.task}: work was handed out for another step or version`);
      if (sent.step === "review" && !book.required.includes(sent.role)) fault(`task ${sent.task}: ${sent.role} was chosen without a reason`);
      if (SCRIPT_STEPS.includes(sent.step)) continue;
      if (!AGENT_STEPS[sent.step].includes(sent.role)) fault(`task ${sent.task}: ${sent.role} was handed ${sent.step}`);
      const slot = `${sent.task} attempt ${sent.attempt}`;
      starts.set(slot, (starts.get(slot) ?? 0) + 1);
      if (!replaces) book.agents.add(sent.id);
      if (book.agents.size > limits.agentRuns) fault(`task ${sent.task}: more agents than allowed were started`);
    }
    offered = next;
  };

  // `event` is what was sent and `result` what came back. `inBranch` holds the tasks whose code is in the milestone
  // branch now. `isHonest` marks an agent or script that kept to the rules, so refusing it is a fault.
  const saw = ({ event, result, usedPercent: used, inBranch, isHonest = false, found = [], lost = [] }) => {
    usedPercent = used;
    const isAccepted = Boolean(result.actions), before = tasks;
    if (event.kind === "owner") {
      const may = mayOwner(event);
      if (may !== null && may !== isAccepted) fault(`task ${event.task}: the owner's ${event.name} was ${isAccepted ? "accepted" : "refused"} in ${now(event.task).step}: ${result.problems}`);
    }
    if (result.problems && isHonest) fault(`an honest ${event.kind} was refused: ${result.problems}`);
    if (!isAccepted) {
      if (!same(result.state.tasks, tasks)) fault("a refusal changed something");
      return count("refused");
    }
    const wasOffered = offered;
    tasks = structuredClone(result.state.tasks);
    let about = tasks.map(t => t.number);
    if (event.kind === "look") {
      about = [];
      if (same(before, tasks) && !same(wasOffered, result.actions)) fault("asking again gave other work");
    } else if (event.kind === "run_started") {
      about = runStarted(before, event) ?? [];
    } else if (event.kind === "run_stopped") {
      about = [];
      runWasStopped(event);
    } else if (event.kind === "recovered") recovered(before, { found, lost });
    else if (event.kind === "owner") {
      ownerActed(before, event);
      if (event.name !== "cancel") about = [event.task];
    } else if (event.kind === "owner_merged") {
      about = [event.task];
      if (!inBranch.has(event.task)) fault(`task ${event.task}: it counts as merged by the owner, but is not in the branch`);
      expect(event.task, "the owner merged it", { name: "merged by the owner", to: { step: "verify" } });
    } else {
      about = [actions.get(event.action)?.task];
      reported(before, { event, result }, inBranch);
    }
    watchChanges(before, about);
    watchActions(result);
    for (const task of tasks) {
      const book = books.get(task.number);
      compareFindings(book, task);
      if (book.version && !same([task.version, task.files], [book.version, book.files])) fault(`task ${task.number}: it is not about the newest code`);
      if (task.step === "merged" && !inBranch.has(task.number)) fault(`task ${task.number}: it is Done, but not in the branch`);
    }
  };

  // Every task that is not Done must have a cause that is true, and be the one the rules name.
  const ended = ({ actions: left, waiting, held }) => {
    if (left.length || waiting.length) fault("the run ended with work left to do");
    const proofs = {
      needs_you: t => t.status === "Needs you" && Boolean(t.reason),
      stopped: t => t.stopped && stoppedByOwner.has(t.number),
      blocked: (t, { blockedBy }) => t.status === "Ready" && blockedBy?.length > 0 && blockedBy.every(b => t.blockedBy.includes(b) && now(b).step !== "merged"),
      run_paused: t => t.status === "Ready" && isPaused(),
      run_stopped: t => Boolean(runStopped) && !t.stopped && (t.status === "Ready" || isWorking(t) && !finishesWhenStopped(t)),
      not_in_scope: t => t.status === "Ready" && Boolean(scope) && !scope.includes(t.number) && !begun.has(t.number),
      task_limit: t => t.status === "Ready" && !begun.has(t.number) && limits.tasksPerRun > 0 && begun.size >= limits.tasksPerRun,
      merge_undecided: t => isUndecided(t),
      // The owner frees such a task by answering another, so it counts as needing the owner.
      too_many_need_you: t => t.status === "Ready" && t.blockedBy.every(b => now(b).step === "merged") && needYou(tasks) >= limits.pauseAtNeedsYou
    };
    for (const task of tasks.filter(t => t.status !== "Done")) {
      const why = held.find(h => h.task === task.number);
      if (!why || !Object.hasOwn(proofs, why.cause) || !proofs[why.cause](task, why)) fault(`task ${task.number}: it ended in ${task.step} with no true cause, only ${JSON.stringify(why)}`);
      else count(`ended: ${why.cause}`);
    }
  };

  return { saw, ended, faults, seen, mostStarts: () => Math.max(0, ...starts.values()) };
}
