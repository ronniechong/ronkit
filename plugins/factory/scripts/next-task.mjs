// Which tasks can be worked on now, best first, and why each of the others cannot.

const IN_PROGRESS = ["Building", "Review"];
const FINISHES_WHEN_STOPPED = ["merge", "verify"];

const isStopped = task => task.stopped && !FINISHES_WHEN_STOPPED.includes(task.step);

// A cancelled task passes nothing on: what depends on it stays blocked.
const countUnblocked = (number, tasks) => {
  const found = new Set([number]);
  for (const reached of found)
    for (const t of tasks) if (t.status !== "Done" && t.blockedBy.includes(reached)) found.add(t.number);
  return found.size - 1;
};

// Gives `{ order, held }`: task numbers to work on, and `{ task, cause }` for every other task not Done.
// Ready tasks are in `order` only while there is a free slot for them.
export function chooseNext({ tasks, settings: { limits }, paused }) {
  const merged = tasks.filter(t => t.step === "merged").map(t => t.number);
  const working = tasks.filter(t => IN_PROGRESS.includes(t.status) && !isStopped(t)).sort((a, b) => a.number - b.number);
  const tooManyWaiting = tasks.filter(t => t.status === "Needs you").length >= limits.pauseAtNeedsYou;

  const causeFor = task => {
    if (task.status === "Backlog") return { cause: "not_approved" };
    if (task.status === "Needs you") return { cause: "needs_you" };
    if (task.stopped) return { cause: "stopped" };
    const blockedBy = task.blockedBy.filter(b => !merged.includes(b));
    if (blockedBy.length) return { cause: "blocked", blockedBy };
    if (paused !== false) return { cause: "run_paused" };
    return tooManyWaiting ? { cause: "too_many_need_you" } : null;
  };

  const others = tasks.filter(t => t.status !== "Done" && !working.includes(t)).map(task => ({ task, why: causeFor(task) }));
  const startable = others.filter(({ why }) => !why)
    .map(({ task }) => ({ number: task.number, wave: task.wave, unblocks: countUnblocked(task.number, tasks) }))
    .sort((a, b) => a.wave - b.wave || b.unblocks - a.unblocks || a.number - b.number)
    .map(t => t.number);
  const starting = startable.slice(0, Math.max(0, limits.parallel - working.length));

  return {
    order: [...working.map(t => t.number), ...starting],
    held: others.filter(({ task }) => !starting.includes(task.number))
      .map(({ task, why }) => ({ task: task.number, ...(why ?? { cause: "no_free_slot" }) }))
  };
}
