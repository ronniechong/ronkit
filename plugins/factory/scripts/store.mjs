// Keeps what is known about a run in `.ronkit/run.json`, so that a crash loses nothing and two programs can write at once.
//
// The file holds { format, owner, settings, state }, and whatever else the caller adds:
//   owner      the Claude session that has the run, { session, pid, at }, or null. It counts only while that process is there.
//   settings   as they were when the run started. Only the start of a run changes them.
//   state      what `engine.mjs` works with
//
// A file that is not right counts as lost, because everything important is on GitHub too. Problems never repeat what it holds.

import { randomUUID } from "node:crypto";
import { linkSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { writeFile } from "./commands/config.mjs";
import { joinSettings } from "./settings.mjs";
import { checkTasks } from "./shapes.mjs";

const FORMAT = 1;
const LONGEST_WAIT = 10_000;
const ID = /^[0-9a-f-]{36}$/;

const fileOf = folder => join(folder, ".ronkit", "run.json");
const lockOf = folder => join(folder, ".ronkit", "run.lock");
const publishLockOf = folder => join(folder, ".ronkit", "publish.lock");
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Numbers are used again. One that now belongs to somebody else, or is from before the computer started, is of a process that is gone.
function isAlive({ pid, at }) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !(at > Date.now() - uptime() * 1000 - 5000)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Gives null when there is no such file, and an empty object when it says nothing useful.
function holderOf(path) {
  try {
    const holder = JSON.parse(readFileSync(path, "utf8"));
    return isObject(holder) ? holder : {};
  } catch (error) {
    return error.code === "ENOENT" ? null : {};
  }
}

// A lock appears complete or not at all, and has an id of its own. Whoever finds one from a dead process first takes the lock
// for removing exactly that one. Otherwise two could find it, and the slower would remove the new lock of the faster.
function take(path, until) {
  const id = randomUUID(), ticket = `${path}.${id}`;
  writeFileSync(ticket, JSON.stringify({ id, pid: process.pid, at: Date.now() }), { flag: "wx", mode: 0o600 });
  try {
    for (;;) {
      try {
        linkSync(ticket, path);
        return true;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
      const holder = holderOf(path);
      if (holder && !isAlive(holder)) removeDead(path, holder, until);
      else if (holder) pause(2 + Math.random() * 8);
      if (Date.now() > until) return false;
    }
  } finally {
    rmSync(ticket, { force: true });
  }
}
function removeDead(path, { id }, until) {
  const removing = `${path}-${ID.test(id) ? id : "unknown"}`;
  if (!take(removing, until)) return;
  try {
    const now = holderOf(path);
    if (now && now.id === id && !isAlive(now)) rmSync(path, { force: true });
  } finally {
    rmSync(removing, { force: true });
  }
}

// `work` must be quick and start no other program, because everybody else waits.
function alone(folder, work, lock = lockOf(folder), longest = LONGEST_WAIT) {
  if (!take(lock, Date.now() + longest)) return { problem: "busy" };
  try {
    return work();
  } finally {
    rmSync(lock, { force: true });
  }
}

// For work that takes longer and must not happen twice at once, such as changing GitHub. It holds up only others who call this,
// and `run.json` can be read and changed meanwhile. Gives what `work` gives, or `{ problem: "busy" }`.
export const oneAtATime = (folder, seconds, work) => alone(folder, work, publishLockOf(folder), seconds * 1000);

const isRight = saved => {
  if (!isObject(saved) || saved.format !== FORMAT || !isObject(saved.state) || !isObject(saved.settings)) return false;
  const { tasks, records, endings, stopped, scope, begun, undecided } = saved.state, { owner } = saved;
  return !checkTasks(tasks).length && isObject(records) && tasks.every(({ number }) => isObject(records[number]))
    && [endings, begun, undecided].every(Array.isArray) && [null, "after_step", "now"].includes(stopped)
    && (scope === null || Array.isArray(scope)) && (owner === null || isObject(owner) && typeof owner.session === "string")
    && !joinSettings({ home: saved.settings }).problems;
};

// Gives `{ saved }`, or `{ problem }`: "missing" or "damaged". Both mean that it is lost. It needs no lock.
export function read(folder) {
  let text;
  try {
    text = readFileSync(fileOf(folder), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { problem: "missing" };
    throw error;
  }
  try {
    const saved = JSON.parse(text);
    return isRight(saved) ? { saved } : { problem: "damaged" };
  } catch {
    return { problem: "damaged" };
  }
}

function write(folder, saved) {
  // Better no change than one that the next reader takes for damage.
  if (!isRight(saved)) throw new TypeError("this is not a state that can be saved");
  const path = fileOf(folder);
  // One that was cut off here had the same number as this process.
  rmSync(`${path}.${process.pid}.tmp`, { force: true });
  writeFile(path, `${JSON.stringify(saved)}\n`);
  return { saved };
}

// Changes what is saved. `change` gets it and gives the new version, or nothing to leave it. Nobody else writes in between, so
// decide everything inside. The owner and the settings stay as they are.
// Gives `{ saved }`, as it is now, or `{ problem }`: "missing", "damaged", or "busy" after ten seconds.
export function update(folder, change) {
  return alone(folder, () => {
    const now = read(folder);
    if (now.problem) return now;
    const { format, owner, settings } = now.saved, changed = change(structuredClone(now.saved));
    if (!changed) return now;
    const next = { ...changed, format, owner, settings };
    return isDeepStrictEqual(next, now.saved) ? now : write(folder, next);
  });
}

// Saves a first state, or a new one after the old was lost. Gives `{ problem: "exists" }` when somebody was faster.
export function create(folder, state, settings) {
  return alone(folder, () => read(folder).saved ? { problem: "exists" } : write(folder, { format: FORMAT, owner: null, settings, state }));
}

// The session that has the run, or null when there is none or its Claude is gone.
export const ownerOf = saved => saved.owner && isAlive(saved.owner) ? saved.owner.session : null;

// What a program that was killed left behind. Everybody who writes `run.json` has the lock, which the caller has now.
function tidy(folder) {
  const top = join(folder, ".ronkit");
  for (const name of readdirSync(top)) {
    const path = join(top, name);
    if (/^run\.json\.\d+\.tmp$/.test(name)) rmSync(path, { force: true });
    const holder = /^(?:run|publish)\.lock[.-]/.test(name) ? holderOf(path) : null;
    // An empty one may be just being written, but not for a minute.
    const isLeft = holder && (holder.id ? !isAlive(holder) : Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) > 60_000);
    if (isLeft) rmSync(path, { force: true });
  }
}

// Gives the run to a session, with the settings that count until it ends. `pid` is the process of that Claude.
// Gives `{ saved }`, or `{ problem }`: "taken" when another session has it, or as `update`.
export function beginRun(folder, { session, pid }, settings) {
  return alone(folder, () => {
    const { saved, problem } = read(folder);
    if (problem) return { problem };
    if (![null, session].includes(ownerOf(saved))) return { problem: "taken" };
    tidy(folder);
    return write(folder, { ...saved, owner: { session, pid, at: Date.now() }, settings });
  });
}

// Does nothing when another session has the run.
export function endRun(folder, session) {
  return alone(folder, () => {
    const now = read(folder);
    return now.problem || now.saved.owner?.session !== session ? now : write(folder, { ...now.saved, owner: null });
  });
}
