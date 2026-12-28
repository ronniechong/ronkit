// Notices when more tries will not help. Time, usage and history all come from the caller.
//
// The history of a task is a list, oldest first. Every entry has `attempt` and `lastTry`, and one of:
//   { kind: "checks", failed }          names of the failed checks and tests, empty when all passed
//   { kind: "fix", changed, reply }     whether the code changed, and the Builder's replies
//   { kind: "review", recheck }         from a reviewer or the Gatekeeper, with each new finding as "open"

const STUCK = "Agents are stuck";
const MOST_FIXES = 2;

const sameNames = names => JSON.stringify([...new Set(names)].sort());
const declinedAll = ({ reply }) => reply.length > 0 && reply.every(r => r.outcome === "declined");

// How many fixes in a row left a problem as it was. `look` gives what an entry says about the problem:
// a name for it, null when it is gone, or undefined when the entry says nothing.
// Several fixes before the next look count once, because nobody judged them one by one.
// `knownBy` gives the problem a fix was already about, for one that is older than these entries.
const uselessFixes = (entries, look, counts = () => true, knownBy = () => null) => {
  let seen, fixed = false, useless = 0;
  for (const entry of entries) {
    if (entry.kind === "fix") {
      fixed ||= counts(entry);
      if (seen === undefined) seen = knownBy(entry);
    }
    const now = look(entry);
    if (now === undefined) continue;
    useless = now === null || now !== seen ? 0 : useless + (fixed ? 1 : 0);
    [seen, fixed] = [now, false];
  }
  return useless;
};

const failedChecks = entry => entry.kind !== "checks" ? undefined : entry.failed.length ? sameNames(entry.failed) : null;
const stateOf = id => entry => {
  const found = entry.kind === "review" ? entry.recheck.find(r => r.finding === id) : undefined;
  return found && (found.outcome === "open" ? "open" : null);
};

const wasOpen = id => fix => fix.reply.some(r => r.finding === id) ? "open" : null;

// Gives the rule that tripped and what is still failing, or null. The limit rule then applies at once.
export function noProgress(task, history) {
  // The last try is a fresh start on a stronger model, so earlier failures do not count against it.
  const entries = history.filter(e => e.attempt === task.attempt && e.lastTry === task.lastTry);
  const latest = entries.at(-1);
  if (latest?.kind === "fix" && !latest.changed && !declinedAll(latest)) return { rule: "nothing_changed" };

  if (uselessFixes(entries, failedChecks) >= MOST_FIXES)
    return { rule: "same_checks_fail", checks: [...new Set(entries.findLast(e => e.kind === "checks").failed)] };

  const findings = task.findings
    .filter(f => f.level === "must_fix" && f.state === "open")
    .filter(f => uselessFixes(entries, stateOf(f.id), fix => !declinedAll(fix), wasOpen(f.id)) >= MOST_FIXES)
    .map(f => f.id);
  return findings.length ? { rule: "same_findings_open", findings } : null;
}

// `waitedMinutes`: the part spent waiting for a usage limit, a sleeping computer or an outage.
export const ranTooLong = ({ ranMinutes, waitedMinutes }, { limits }) => ranMinutes - waitedMinutes > limits.agentMinutes;

// Ask before starting agents. `starting` is how many would start together. Restarts do not count.
export const outOfAgents = (task, { limits }, starting = 1) => task.agentRuns + starting > limits.agentRuns;

// Every reason not to start new tasks, empty when there is none.
// `endings`: how each task ended since the owner last started the run, oldest first: "merged", or why it needs you.
// A later success does not end a pause, because only the owner may.
export function pauseReasons({ endings, usedPercent }, { limits }) {
  let inARow = 0, most = 0;
  for (const ending of endings) most = Math.max(most, inARow = ending === STUCK ? inARow + 1 : 0);
  return [
    ...(most >= limits.stuckInARow ? ["stuck_in_a_row"] : []),
    ...(usedPercent >= limits.pauseAtUsage ? ["usage"] : [])
  ];
}
