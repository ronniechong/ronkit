// Which tasks can be worked on now, best first, and why each of the others cannot.

const IN_PROGRESS = ["Building", "Review"];
const FINISHES_WHEN_STOPPED = ["merge", "verify"];

// A cancelled task passes nothing on: what depends on it stays blocked.
const countUnblocked = (number, tasks) => {
  const found = new Set([number]);
  for (const reached of found)
    for (const t of tasks) if (t.status !== "Done" && t.blockedBy.includes(reached)) found.add(t.number);
  return found.size - 1;
};

// Gives `{ order, held }`: task numbers to work on, and `{ task, cause }` for every other task not Done.
// Ready tasks are in `order` only while there is a free slot for them.
// `stopped`, `scope`, `begun` and `undecided` are those of the run, as in `engine.mjs`.
export function chooseNext({ tasks, settings: { limits }, paused, stopped, scope, begun, undecided }) {
  const isUndecided = task => task.step === "verify" && undecided.includes(task.number);
  const goesOn = task => IN_PROGRESS.includes(task.status) && !isUndecided(task)
    && (FINISHES_WHEN_STOPPED.includes(task.step) || (!task.stopped && stopped === null));
  const merged = tasks.filter(t => t.step === "merged").map(t => t.number);
  const working = tasks.filter(goesOn).sort((a, b) => a.number - b.number);
  const tooManyWaiting = tasks.filter(t => t.status === "Needs you").length >= limits.pauseAtNeedsYou;

  const isBegun = number => begun.includes(number);
  const room = limits.tasksPerRun === 0 ? Infinity : Math.max(0, limits.tasksPerRun - begun.length);

  // Causes that last until the owner starts another run come before those that can pass by themselves.
  const causeFor = task => {
    if (task.status === "Backlog") return { cause: "not_approved" };
    if (task.status === "Needs you") return { cause: "needs_you" };
    if (isUndecided(task)) return { cause: "merge_undecided" };
    if (task.stopped) return { cause: "stopped" };
    if (IN_PROGRESS.includes(task.status)) return { cause: "run_stopped" };
    const blockedBy = task.blockedBy.filter(b => !merged.includes(b));
    if (blockedBy.length) return { cause: "blocked", blockedBy };
    if (stopped !== null) return { cause: "run_stopped" };
    if (!isBegun(task.number)) {
      if (scope !== null && !scope.includes(task.number)) return { cause: "not_in_scope" };
      if (!room) return { cause: "task_limit" };
    }
    if (paused !== false) return { cause: "run_paused" };
    return tooManyWaiting ? { cause: "too_many_need_you" } : null;
  };

  const others = tasks.filter(t => t.status !== "Done" && !working.includes(t)).map(task => ({ task, why: causeFor(task) }));
  const startable = others.filter(({ why }) => !why)
    .map(({ task }) => ({ number: task.number, wave: task.wave, unblocks: countUnblocked(task.number, tasks) }))
    .sort((a, b) => a.wave - b.wave || b.unblocks - a.unblocks || a.number - b.number)
    .map(t => t.number);
  const overLimit = startable.filter(number => !isBegun(number)).slice(room);
  const starting = startable.filter(number => !overLimit.includes(number)).slice(0, Math.max(0, limits.parallel - working.length));

  return {
    order: [...working.map(t => t.number), ...starting],
    held: others.filter(({ task }) => !starting.includes(task.number))
      .map(({ task, why }) => ({ task: task.number, ...(why ?? { cause: overLimit.includes(task.number) ? "task_limit" : "no_free_slot" }) }))
  };
}
