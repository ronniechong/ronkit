// Puts the tasks right after a crash, from the saved data and what the board and Git show.
//
// `found` has one entry for each task on the board:
//   number, type, areas, size, risk, wave, blockedBy, status, stopped, reason (or null)
//   inMilestoneBranch   the code is there now. A merged pull request is no proof, because the merge may be undone.
//   pullRequest         null, or { state: "open" | "merged" | "closed", version, files }
//   lastAttempt         the highest attempt the board shows, 0 when it shows none
//   newComments         "owner", "factory" or "unsure" for each comment since the task last needed the owner

import { move } from "./moves.mjs";
import { REASONS, checkTask } from "./shapes.mjs";

const STUCK = "Agents are stuck", TO_MERGE = "Ready for you to merge";
const IN_PROGRESS = ["Building", "Review"];

const place = ({ reason, ...task }, status, step) => ({ ...task, status, step });

// The findings and counts are gone, so the work is checked and reviewed again from the first round.
const rebuild = ({ number, type, areas, size, risk, wave, blockedBy, status, stopped, reason, inMilestoneBranch, pullRequest, lastAttempt }) => {
  const isOpen = pullRequest?.state === "open", inProgress = IN_PROGRESS.includes(status);
  const work = isOpen || inMilestoneBranch ? pullRequest : null;
  const task = {
    number, type, areas, size, risk, wave, blockedBy, status, step: "waiting", stopped: false,
    attempt: lastAttempt + 1, round: 1, checkFixes: 0, lastTry: false, agentRuns: 0,
    version: work?.version ?? null, files: work?.files ?? [], findings: []
  };
  if (status === "Done") return place(task, "Done", inMilestoneBranch ? "merged" : "cancelled");
  if (status === "Needs you")
    return { ...task, step: reason === TO_MERGE ? "ready_to_merge" : "question", reason: REASONS.includes(reason) ? reason : STUCK };
  if (!inProgress) return task;
  if (isOpen) return place(task, "Building", "check");
  // Only a task in progress can be stopped and resumed, so a stopped one waits at its first step.
  return stopped ? place(task, "Building", "build") : place(task, "Ready", "waiting");
};

const correct = (saved, seen) => {
  const rules = [];
  let task = saved;
  const apply = (rule, next) => {
    rules.push(rule);
    task = next;
  };
  if (!saved) apply("data_lost", rebuild(seen));
  if (seen.stopped && IN_PROGRESS.includes(task.status) && !task.stopped) apply("stopped", { ...task, stopped: true });
  if (seen.inMilestoneBranch && task.status !== "Done") {
    if (task.step !== "verify") apply("in_branch", place(task, "Review", "verify"));
  } else if (task.status === "Needs you" && seen.newComments.includes("owner")) {
    apply("answered", move({ tasks: [task] }, { task: task.number, name: "answered", by: "owner" }).tasks[0]);
  }
  return { task, rules };
};

// Gives `{ tasks, corrections, repeat }`. `corrections` has `{ task, rules, status, step }` for each task changed.
// `repeat` has the tasks whose current action must be handed out again, because whoever had it is gone.
// The caller writes the result to the board. A task with damaged saved data is treated as lost.
export function recover({ saved, found }) {
  const intact = new Map((Array.isArray(saved) ? saved : []).filter(t => !checkTask(t).length).map(t => [t.number, t]));
  const results = found.map(seen => correct(intact.get(seen.number), seen));
  const numbers = found.map(f => f.number);
  const unseen = [...intact.values()].filter(t => !numbers.includes(t.number)).map(task => ({ task, rules: [] }));
  const all = [...results, ...unseen];
  return {
    tasks: all.map(r => r.task),
    corrections: all.filter(r => r.rules.length)
      .map(({ task, rules }) => ({ task: task.number, rules, status: task.status, step: task.step })),
    repeat: all.filter(({ task, rules }) => rules.every(rule => rule === "stopped") && IN_PROGRESS.includes(task.status)).map(r => r.task.number)
  };
}
