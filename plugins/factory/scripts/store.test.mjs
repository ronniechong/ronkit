import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { newState } from "./engine.mjs";
import { joinSettings } from "./settings.mjs";
import { beginRun, create, endRun, ownerOf, read, update } from "./store.mjs";

const STORE = pathToFileURL(join(import.meta.dirname, "store.mjs")).href;
const SETTINGS = joinSettings().settings;
const OTHER = joinSettings({ home: { merge: { auto: false } } }).settings;
const LEAK = "do-not-repeat-this-value";

const task = number => ({
  number, type: "chore", areas: [], size: "S", risk: "low", wave: 1, blockedBy: [], status: "Ready", step: "waiting", stopped: false,
  attempt: 1, round: 1, checkFixes: 0, lastTry: false, agentRuns: 0, version: null, files: [], findings: []
});
const STATE = newState([task(1)]).state;

const folders = [];
const fresh = () => {
  const folder = mkdtempSync(join(tmpdir(), "store-test-"));
  mkdirSync(join(folder, ".ronkit"));
  folders.push(folder);
  return folder;
};
after(() => folders.forEach(folder => rmSync(folder, { recursive: true, force: true })));

const path = (folder, name = "run.json") => join(folder, ".ronkit", name);
const bytes = folder => readFileSync(path(folder), "utf8");
const names = folder => readdirSync(join(folder, ".ronkit")).sort();
const started = () => {
  const folder = fresh();
  assert.ok(create(folder, structuredClone(STATE), SETTINGS).saved);
  return folder;
};
const good = () => ({ format: 1, owner: null, settings: structuredClone(SETTINGS), state: structuredClone(STATE) });
const put = (folder, value) => writeFileSync(path(folder), typeof value === "string" ? value : JSON.stringify(value));
const count = folder => update(folder, saved => ({ ...saved, counter: (saved.counter ?? 0) + 1 }));

const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid;
const holder = (pid, over = {}) => ({ id: randomUUID(), pid, at: Date.now(), ...over });
const putLock = (folder, name, value) => writeFileSync(path(folder, name), typeof value === "string" ? value : JSON.stringify(value));

const WRITER = `
  import { writeSync } from "node:fs";
  import { update } from ${JSON.stringify(STORE)};
  const [folder, times] = process.argv.slice(1);
  for (let i = 0; i < Number(times); i++) {
    const result = update(folder, saved => ({ ...saved, counter: (saved.counter ?? 0) + 1 }));
    if (result.problem) process.exit(3);
    writeSync(1, "x");
  }
`;
const writer = (folder, times, killAfter) => new Promise(done => {
  const child = spawn(process.execPath, ["--input-type=module", "-e", WRITER, folder, String(times)], { stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", data => { out += data; });
  child.on("close", (code, signal) => done({ code, signal, confirmed: out.length }));
  if (killAfter !== undefined) setTimeout(() => child.kill("SIGKILL"), killAfter);
});

test("create then read gives the same, and create never replaces a good file", () => {
  const folder = fresh();
  const made = create(folder, structuredClone(STATE), SETTINGS);
  assert.deepEqual(made, { saved: good() });
  assert.deepEqual(read(folder), { saved: good() });
  const before = bytes(folder);
  assert.deepEqual(create(folder, structuredClone(STATE), OTHER), { problem: "exists" });
  assert.equal(bytes(folder), before);
  put(folder, '{"format":1');
  assert.deepEqual(create(folder, structuredClone(STATE), OTHER), { saved: { ...good(), settings: OTHER } });
  assert.deepEqual(names(folder), ["run.json"]);
});

test("read gives missing or damaged, and never repeats what the file holds", () => {
  const folder = fresh();
  assert.deepEqual(read(folder), { problem: "missing" });
  const whole = JSON.stringify({ leak: LEAK, ...good() });
  const changed = edit => { const value = { leak: LEAK, ...good() }; edit(value); return value; };
  const cases = {
    "half a file": whole.slice(0, Math.floor(whole.length / 2)),
    "empty": "",
    "not JSON": `${LEAK} is not json`,
    "other format": changed(v => { v.format = 2; }),
    "wrong task": changed(v => { v.state.tasks[0].type = 5; }),
    "record missing": changed(v => { delete v.state.records[1]; }),
    "wrong setting": changed(v => { v.settings.limits.parallel = LEAK; }),
    "a list": [LEAK]
  };
  for (const [label, value] of Object.entries(cases)) {
    put(folder, value);
    const result = read(folder);
    assert.deepEqual(result, { problem: "damaged" }, label);
    assert.equal(JSON.stringify(result).includes(LEAK), false, label);
  }
  put(folder, { leak: LEAK, ...good() });
  assert.ok(read(folder).saved);
});

test("update hands change a copy, and nothing changes when it gives nothing back", () => {
  const folder = started();
  const before = bytes(folder);
  const result = update(folder, saved => { saved.state.stopped = null; saved.settings.merge.auto = false; delete saved.records; });
  assert.deepEqual(result, { saved: good() });
  assert.equal(bytes(folder), before);
  assert.deepEqual(names(folder), ["run.json"]);
});

test("update keeps extra fields, and ignores owner and settings from change", () => {
  const folder = started();
  assert.ok(beginRun(folder, { session: "a", pid: process.pid }, OTHER).saved);
  const { owner } = read(folder).saved;
  const result = update(folder, saved => ({ ...saved, extra: { n: 1 }, owner: null, settings: SETTINGS, format: 9, state: { ...saved.state, stopped: null } }));
  assert.equal(result.saved.extra.n, 1);
  assert.deepEqual(result.saved.owner, owner);
  assert.deepEqual(result.saved.settings, OTHER);
  assert.equal(result.saved.format, 1);
  assert.equal(result.saved.state.stopped, null);
  update(folder, saved => ({ ...saved, state: { ...saved.state, stopped: "now" } }));
  assert.deepEqual(read(folder).saved.extra, { n: 1 });
});

test("a change that throws leaves the file as it was and frees the lock", () => {
  const folder = started();
  const before = bytes(folder);
  assert.throws(() => update(folder, saved => { saved.state.stopped = null; throw new Error("boom"); }), /boom/);
  assert.equal(bytes(folder), before);
  assert.deepEqual(names(folder), ["run.json"]);
  assert.equal(count(folder).saved.counter, 1);
});

test("a state that is not right is refused with a TypeError and the file stays", () => {
  const folder = started();
  const before = bytes(folder);
  const bad = [
    saved => ({ ...saved, state: { ...saved.state, stopped: "later" } }),
    saved => ({ ...saved, state: "x" }),
    saved => ({ ...saved, state: { ...saved.state, records: {} } })
  ];
  for (const change of bad) {
    assert.throws(() => update(folder, change), TypeError);
    assert.equal(bytes(folder), before);
    assert.deepEqual(names(folder), ["run.json"]);
  }
});

test("update passes on missing or damaged without calling change", () => {
  const folder = fresh();
  const never = () => assert.fail("change was called");
  assert.deepEqual(update(folder, never), { problem: "missing" });
  put(folder, "{");
  assert.deepEqual(update(folder, never), { problem: "damaged" });
  assert.deepEqual(names(folder), ["run.json"]);
});

test("run.json is private even with a loose umask, and no lock is left", () => {
  const old = process.umask(0);
  try {
    const folder = fresh();
    create(folder, structuredClone(STATE), SETTINGS);
    for (const step of [() => count(folder), () => beginRun(folder, { session: "a", pid: process.pid }, SETTINGS), () => endRun(folder, "a")]) {
      assert.ok(step().saved);
      assert.equal(statSync(path(folder)).mode & 0o777, 0o600);
      assert.deepEqual(names(folder), ["run.json"]);
    }
  } finally {
    process.umask(old);
  }
});

test("several processes at once lose no update", async () => {
  const folder = started();
  const results = await Promise.all([1, 2, 3, 4].map(() => writer(folder, 25)));
  assert.deepEqual(results.map(r => [r.code, r.confirmed]), [[0, 25], [0, 25], [0, 25], [0, 25]]);
  assert.equal(read(folder).saved.counter, 100);
  assert.deepEqual(names(folder), ["run.json"]);
});

test("writers killed at random moments lose no confirmed update", async () => {
  const folder = started();
  let confirmed = 0;
  for (let round = 0; round < 15; round++) {
    const results = await Promise.all([0, 1, 2].map(() => writer(folder, 1_000_000, 60 + Math.random() * 200)));
    confirmed += results.reduce((sum, r) => sum + r.confirmed, 0);
    const now = read(folder);
    assert.ok(now.saved, `round ${round}: ${JSON.stringify(now)}`);
    // On a busy computer, all can be killed before the first change.
    const kept = now.saved.counter ?? 0;
    assert.ok(kept >= confirmed, `round ${round}: ${kept} < ${confirmed}`);
    const began = Date.now();
    const next = count(folder);
    confirmed = next.saved.counter;
    assert.ok(Date.now() - began < 2000, `round ${round}: the next update was slow`);
  }
});

test("a lock left by a program that is gone is taken over", () => {
  const dead = deadPid();
  const cases = {
    "dead process": () => putLock(folder, "run.lock", holder(dead)),
    "before the computer started": () => putLock(folder, "run.lock", holder(process.pid, { at: 1000 })),
    "empty file": () => putLock(folder, "run.lock", ""),
    "dead lock and dead removal lock": () => {
      const lock = holder(dead);
      putLock(folder, "run.lock", lock);
      putLock(folder, `run.lock-${lock.id}`, holder(dead));
    }
  };
  let folder;
  for (const [label, set] of Object.entries(cases)) {
    folder = started();
    set();
    assert.equal(count(folder).saved?.counter, 1, label);
    assert.deepEqual(names(folder), ["run.json"], label);
  }
});

test("a lock held by a living process gives busy after ten seconds and stays", () => {
  const folder = started();
  const lock = holder(process.pid);
  putLock(folder, "run.lock", lock);
  const began = Date.now();
  assert.deepEqual(count(folder), { problem: "busy" });
  assert.ok(Date.now() - began >= 9500);
  assert.deepEqual(JSON.parse(readFileSync(path(folder, "run.lock"), "utf8")), lock);
  assert.deepEqual(names(folder), ["run.json", "run.lock"]);
  assert.equal(read(folder).saved.counter, undefined);
});

test("beginRun sets the owner and freezes the settings, and sessions take turns", () => {
  const folder = started();
  const dead = deadPid();
  const result = beginRun(folder, { session: "a", pid: process.pid }, OTHER);
  assert.deepEqual(result.saved.settings, OTHER);
  assert.equal(result.saved.owner.session, "a");
  assert.equal(result.saved.owner.pid, process.pid);
  assert.equal(ownerOf(result.saved), "a");
  update(folder, saved => ({ ...saved, settings: SETTINGS }));
  assert.deepEqual(read(folder).saved.settings, OTHER);

  const before = bytes(folder);
  assert.deepEqual(beginRun(folder, { session: "b", pid: process.pid }, SETTINGS), { problem: "taken" });
  assert.equal(bytes(folder), before);
  assert.deepEqual(beginRun(folder, { session: "a", pid: dead }, SETTINGS).saved.settings, SETTINGS);
  assert.equal(ownerOf(read(folder).saved), null);
  assert.equal(beginRun(folder, { session: "b", pid: process.pid }, OTHER).saved.owner.session, "b");
  assert.deepEqual(beginRun(fresh(), { session: "a", pid: 1 }, SETTINGS), { problem: "missing" });
});

test("endRun by another session changes nothing, by the owner clears the owner", () => {
  const folder = started();
  beginRun(folder, { session: "a", pid: process.pid }, SETTINGS);
  const before = bytes(folder);
  assert.equal(endRun(folder, "b").saved.owner.session, "a");
  assert.equal(bytes(folder), before);
  assert.equal(endRun(folder, "a").saved.owner, null);
  assert.equal(read(folder).saved.owner, null);
  assert.equal(ownerOf(read(folder).saved), null);
  assert.deepEqual(names(folder), ["run.json"]);
});

test("beginRun removes what killed programs left, but not a living program's ticket", () => {
  const folder = started();
  const dead = deadPid(), alive = holder(process.pid), old = holder(dead);
  writeFileSync(path(folder, "run.json.12345.tmp"), "half");
  putLock(folder, `run.lock.${old.id}`, old);
  putLock(folder, `run.lock-${old.id}`, old);
  putLock(folder, `run.lock.${alive.id}`, alive);
  assert.ok(beginRun(folder, { session: "a", pid: process.pid }, SETTINGS).saved);
  assert.deepEqual(names(folder), ["run.json", `run.lock.${alive.id}`]);
});
