import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, describe, test } from "node:test";
import { advance, newState } from "./engine.mjs";
import { logEntries, makeCard, passageId } from "./card.mjs";
import { allLabels, setStatus, taskLabels } from "./labels.mjs";
import { HIDDEN, attemptComment, harmless, joined, needsYouComment, readMarker } from "./posts.mjs";
import { joinSettings } from "./settings.mjs";
import { checkTasks } from "./shapes.mjs";
import { PRETEND_GH } from "./simulate/github.mjs";
import { beginRun, create, oneAtATime, read as readRun, update } from "./store.mjs";

const root = mkdtempSync(join(realpathSync(tmpdir()), "publish-test-"));
after(() => rmSync(root, { recursive: true, force: true }));
for (const name of Object.keys(process.env))
  if (/^(GIT_AUTHOR_|GIT_COMMITTER_|GIT_DIR$|GIT_WORK_TREE$|GIT_INDEX_FILE$|EMAIL$|GH_|GITHUB_TOKEN$|FAKE_GH$)/.test(name)) delete process.env[name];
process.env.HOME = join(root, "nohome");

const BASE = new URL("./", import.meta.url).href;
const REAL = join(root, "real", "gh");
mkdirSync(join(root, "real")), mkdirSync(join(root, "bin")), mkdirSync(join(root, "hookbin"));
writeFileSync(REAL, PRETEND_GH);
writeFileSync(join(root, "bin", "gh"), PRETEND_GH);
// The same, but it counts the questions and can change things after the Nth call, as another program would.
const HOOK = join(root, "hook.mjs");
writeFileSync(join(root, "hookbin", "gh"), `#!/usr/bin/env node
const fs = require("node:fs"), cp = require("node:child_process");
const input = fs.readFileSync(0, "utf8"), file = process.env.FAKE_GH, argv = process.argv.slice(2);
const r = cp.spawnSync(${JSON.stringify(REAL)}, argv, { input, env: process.env, encoding: "utf8" });
process.stdout.write(r.stdout);
process.exitCode = r.status;
const at = argv.indexOf("--method"), isRead = argv[at + 2] === "graphql" && !JSON.parse(input).query.startsWith("mutation");
const kind = !isRead ? "change" : input.includes("pullRequest(number") ? "pulls" : input.includes("milestone(number") ? "milestone" : input.includes("issue(number") ? "comments" : "other";
fs.appendFileSync(file + ".calls", kind + "\\n");
const n = fs.readFileSync(file + ".calls", "utf8").split("\\n").length - 1;
if (fs.existsSync(file + ".hooks"))
  for (const h of JSON.parse(fs.readFileSync(file + ".hooks", "utf8"))) if (h.at === n || (h.from <= n && n <= (h.to ?? 1e9))) cp.spawnSync(process.execPath, [${JSON.stringify(HOOK)}, h.job]);
`);
writeFileSync(HOOK, `import { readFileSync, writeFileSync } from "node:fs";
const job = JSON.parse(readFileSync(process.argv[2], "utf8"));
if (job.folder) {
  const { update } = await import(${JSON.stringify(`${BASE}store.mjs`)});
  const r = update(job.folder, s => ({ ...s, ...(job.state && { state: job.state }), ...job.merge, ...(job.bump && { logs: { ...s.logs, 999: [...(s.logs[999] ?? []), 0] } }) }));
  if (r.problem) process.exit(1);
}
if (job.remove) {
  const s = JSON.parse(readFileSync(job.gh, "utf8"));
  s.issues = s.issues.filter(i => !job.remove.includes(i.number));
  writeFileSync(job.gh, JSON.stringify(s));
}
`);
writeFileSync(join(root, "skew.mjs"), "const real = Date.now; let n = 0; Date.now = () => real() + 3000 * n++;\n");
for (const f of [REAL, join(root, "bin", "gh"), join(root, "hookbin", "gh")]) chmodSync(f, 0o755);
const PATHS = { plain: `${join(root, "bin")}${delimiter}${process.env.PATH}`, hook: `${join(root, "hookbin")}${delimiter}${process.env.PATH}` };

const RUNNER = join(root, "runner.mjs");
writeFileSync(RUNNER, `import { readFileSync } from "node:fs";
const job = JSON.parse(readFileSync(process.argv[2], "utf8")), out = [];
const at = file => import(${JSON.stringify(BASE)} + file);
const changes = () => JSON.parse(readFileSync(process.env.FAKE_GH, "utf8")).changes;
if (job.mode === "recover") {
  const { readIssues } = await at("read-issues.mjs"), { recover } = await at("recover.mjs"), r = readIssues(job.repo, 1);
  if (r.problems) out.push({ problems: r.problems });
  else {
    const found = r.found.map(f => ({ ...f, inMilestoneBranch: job.inBranch.includes(f.number) }));
    out.push({ found, ...recover({ saved: [], found }) });
  }
} else {
  const { publish } = await at("publish.mjs");
  for (let i = 0; i < job.times; i++) out.push({ ...publish(job), changes: changes() });
}
process.stdout.write(JSON.stringify(out));
`);

const OWNER = "jo-example", REPO = `${OWNER}/app`, BLOCKED = "Zorbo", EMAIL = "jo@example.com";
const PERSONAL = { email: EMAIL, blocked: [BLOCKED], allowed: [], computerName: "" };
const SETTINGS = joinSettings().settings;
const MERGING = { ...SETTINGS, commands: { ...SETTINGS.commands, test: "npm test" } };
const STANDARD = allLabels(["core", "ui"]).map(({ name }) => name);
const fake = (...parts) => parts.join("");
const lower = s => s.toLowerCase();
const same = (a, b) => assert.deepEqual(a, b);

let count = 0, busy = 0;
const waiting = [], LIMIT = availableParallelism();
const slot = async () => busy >= LIMIT ? await new Promise(resolve => waiting.push(resolve)) : busy++;
const free = () => { const next = waiting.shift(); if (next) next(); else busy--; };

// What the pretend GitHub keeps about one issue, as `read-issues` shows it.
const idOf = number => 5000 + number;
const ghComment = (body, over = {}) => ({ fullDatabaseId: String(100 + count++), body, viewerDidAuthor: true, ...over });
const marked = (data, text = "text") => joined([text], data);
function tIssue(t, over, parent) {
  const isDone = t.status === "Done";
  const labels = isDone ? taskLabels(t) : setStatus(taskLabels(t), t);
  return {
    id: idOf(t.number), number: t.number, title: `Step ${t.number}`, body: marked({ kind: "task", key: `T${t.number}`, load: "abcdef0123456789" }),
    state: isDone ? "CLOSED" : "OPEN", stateReason: isDone ? (t.step === "merged" ? "COMPLETED" : "NOT_PLANNED") : null, author: true, labels,
    parent: parent ? idOf(parent) : null, blockedBy: t.blockedBy.map(idOf), milestone: 1, comments: [], ...over, ...(over.blockedBy && { blockedBy: over.blockedBy.map(idOf) })
  };
}
const dIssue = number => ({
  id: idOf(number), number, title: `Part ${number}`, body: marked({ kind: "deliverable", key: `D${number - 89}`, load: "abcdef0123456789" }),
  state: "OPEN", stateReason: null, author: true, labels: [], parent: null, blockedBy: [], milestone: 1, comments: []
});

const chore = (number, over = {}) => task(number, { type: "chore", areas: [], ...over });
const task = (number, over = {}) => ({
  number, type: "feature", areas: ["core"], size: "S", risk: "low", wave: 1, blockedBy: [], status: "Ready", step: "waiting", stopped: false,
  attempt: 1, round: 1, checkFixes: 0, lastTry: false, agentRuns: 0, version: null, files: [], findings: [], ...over
});
const STEP = { Backlog: "waiting", Ready: "waiting", Building: "build", Review: "review", "Needs you": "question", Done: "merged" };
const at = (number, status, over = {}) => task(number, { status, step: STEP[status], ...(status === "Needs you" && { reason: "Agents are stuck" }), ...over });

// `tasks` or `state`; `gh[n]` changes what GitHub shows about task n, `pr` gives pull request numbers, `pulls[pr]` its comments.
function world(spec = {}) {
  const { state, tasks, logs = {}, pr = {}, read = {}, cards = {}, gh = {}, parent = null, parents = {}, labels = STANDARD, pulls = {}, deliverables = [], outside = [], extra = {}, personal } = spec;
  const saved = state ?? newState(tasks).state;
  assert.deepEqual(checkTasks(saved.tasks), []);
  const dir = join(root, `w${count++}`), w = { dir, folder: join(dir, "run"), file: join(dir, "gh.json"), personal: personal ?? PERSONAL };
  mkdirSync(join(w.folder, ".ronkit"), { recursive: true });
  assert.ok(create(w.folder, saved, SETTINGS).saved);
  assert.ok(update(w.folder, s => ({ ...s, milestone: 1, logs, pullRequests: pr, read, cards })).saved);
  const issues = [
    ...deliverables.map(dIssue), ...saved.tasks.map(t => tIssue(t, gh[t.number] ?? {}, parents[t.number] ?? parent)),
    ...outside.map(n => ({ ...dIssue(n), milestone: 2, body: "Somebody's issue", author: false }))
  ];
  writeFileSync(w.file, JSON.stringify({
    login: OWNER, owner: OWNER, name: "app", pageSize: 100, queryFails: false, labels: [...labels], milestones: [{ number: 1, title: "M", description: "", state: "OPEN" }],
    issues, next: 300, changes: 0, log: [], stray: [], strayLabels: [], violations: [], faults: {}, expect: { issues: -1, links: -1 },
    pulls: Object.values(pr).map(number => ({ number, comments: pulls[number] ?? [] })), ...extra
  }));
  return w;
}
const ghOf = w => JSON.parse(readFileSync(w.file, "utf8"));
const edit = (w, change) => { const s = ghOf(w); change(s); writeFileSync(w.file, JSON.stringify(s)); };
const saved = w => readRun(w.folder).saved;
const change = (w, fn) => assert.ok(update(w.folder, s => fn(s) ?? s).saved);
const issue = (s, n) => s.issues.find(i => i.number === n);
const bodies = place => (place.comments ?? []).map(c => c.body);
const pull = (s, n) => s.pulls.find(p => p.number === n);
const sent = s => s.log.map(x => `${x.method} ${x.path}`);
const labelsOf = (s, n) => [...issue(s, n).labels].sort();
const noStrays = s => same([s.stray, s.strayLabels, s.unclear ?? []], [[], [], []]);
const unique = list => same([...new Set(list)].length, list.length);

// Runs `publish` in its own process, because it blocks. `over`: times, path ("plain" or "hook"), skew, hooks.
async function exec(w, over = {}) {
  await slot();
  try {
    const { times = 1, path = over.hooks ? "hook" : "plain", skew = false, hooks, mode = "publish", ...more } = over;
    if (hooks) writeFileSync(`${w.file}.hooks`, JSON.stringify(hooks.map(({ job, ...h }) => {
      const file = join(w.dir, `hook-${count++}.json`);
      writeFileSync(file, JSON.stringify({ gh: w.file, folder: w.folder, ...job }));
      return { ...h, job: file };
    })));
    const input = join(w.dir, `in-${count++}.json`);
    writeFileSync(input, JSON.stringify({ mode, folder: w.folder, repo: REPO, personal: w.personal, times, ...more }));
    return await new Promise(resolve => {
      const child = spawn(process.execPath, [...(skew ? ["--import", join(root, "skew.mjs")] : []), RUNNER, input], { env: { ...process.env, FAKE_GH: w.file, PATH: PATHS[path] } });
      let out = "", err = "";
      child.stdout.on("data", chunk => out += chunk);
      child.stderr.on("data", chunk => err += chunk);
      const timer = setTimeout(() => child.kill("SIGKILL"), 40_000);
      child.on("close", (status, signal) => {
        clearTimeout(timer);
        let results = null;
        try { results = JSON.parse(out); } catch {}
        resolve({ status, signal, results, err });
      });
    });
  } finally {
    free();
  }
}
// The last result, after a good exit.
async function pub(w, over) {
  const r = await exec(w, over);
  assert.ok(r.status === 0 && r.results, `${r.signal} ${r.err}`);
  return { ...r.results.at(-1), all: r.results };
}
const callsOf = (w, kind) => existsSync(`${w.file}.calls`) ? readFileSync(`${w.file}.calls`, "utf8").split("\n").filter(k => k === kind).length : 0;
const clean = r => same([r.unread, r.problems], [[], []]);

// Texts that nobody has read are read as clean, until nothing is left. Gives the last result and every id that was read.
async function settle(w, verdict = () => "clean") {
  let r;
  for (let i = 0; i < 8; i++) {
    r = await pub(w);
    if (!r.unread.length) return r;
    change(w, s => ({ ...s, read: { ...s.read, ...Object.fromEntries(r.unread.map(u => [u.id, verdict(u)])) } }));
  }
  assert.fail("texts kept coming");
}

// Plays real events through the real rules, and keeps the log of each task, as the card tests do.
const sha = n => n.toString(16).padEnd(40, "0");
const freeze = value => {
  if (value && typeof value === "object") Object.values(value).forEach(freeze);
  return Object.freeze(value);
};
function play(tasks, settings = SETTINGS) {
  const run = { state: newState(tasks).state, logs: {}, settings, model: "test-model", clock: Date.UTC(2030, 0, 1, 10, 0), versions: 1, entries: [] };
  const open = number => run.state.records[number].current.filter(e => !e.result).map(e => e.action);
  run.send = (event, more = {}) => {
    const before = freeze(run.state), result = advance(before, event, { settings: freeze(run.settings), usedPercent: 0, base: sha(1) });
    run.clock += 5 * 60_000;
    run.entries = logEntries(before, freeze(structuredClone(event)), freeze(result.state), run.settings, { at: run.clock, startedAt: run.clock - 3 * 60_000, model: run.model, ...more });
    for (const { task: number, entry } of run.entries) (run.logs[number] ??= []).push(entry);
    run.state = result.state;
    return result;
  };
  run.task = number => run.state.tasks.find(t => t.number === number);
  const start = (number, role, step) => {
    const action = open(number).find(a => a.role === role && (step === undefined || a.step === step));
    assert.ok(action, `no ${role} to start for ${number}`);
    run.send({ kind: "started", action: action.id });
    return action;
  };
  run.begin = () => run.send({ kind: "run_started", scope: null });
  run.agent = (number, role, answer, { work, more } = {}) => {
    const action = start(number, role);
    return run.send({ kind: "answer", action: action.id, sent: { action: action.id, version: action.version, answer }, ...(work && { work }) }, more);
  };
  run.build = (number, answer, more) => {
    const { step } = run.task(number), files = ["src/a.js"];
    return run.agent(number, "builder", answer, { work: { version: sha(++run.versions), files, fixFiles: step === "fix" ? files : [] }, more });
  };
  run.script = (number, step, result) => {
    const action = start(number, "script", step);
    return run.send({ kind: "result", action: action.id, sent: { action: action.id, version: action.version, result } });
  };
  run.owner = (number, name, more = {}) => run.send({ kind: "owner", task: number, name, ...more });
  return run;
}
const done = (summary, reply = []) => ({ result: "done", summary, reply });
const review = (verdict, summary, findings = [], recheck = []) => ({ verdict, summary, findings, recheck });
const guard = (verdict, summary, reasons = [], recheck = []) => ({ verdict, summary, reasons, recheck });
const reviewed = (run, n, summary = "Fine", more) => {
  run.agent(n, "security_quick", review("pass", `${summary}, quick`));
  run.agent(n, "code", review("pass", summary));
  if (more) run.agent(n, "ui", review("pass", "Looks right"), { more });
  run.agent(n, "gatekeeper", guard("safe", "Safe to merge"));
};
// Task n ends ready to merge, with roles in `standIns` played by stand-ins.
const toMerge = (run, n, standIns = []) => {
  run.build(n, done("Built it"));
  run.script(n, "check", { outcome: "passed" });
  run.agent(n, "security_quick", review("pass", "Nothing risky, quick"));
  run.agent(n, "code", review("pass", "Looks fine"));
  for (const role of standIns) run.agent(n, role, review("pass", "Stand-in said so"), { more: { isStandIn: true } });
  run.agent(n, "gatekeeper", guard("safe", "Safe to merge"));
};
const asks = (run, n, ask = "May this cost money?", reason = "Costs money") => run.build(n, { result: "ask", summary: "Not sure", reply: [], reason, ask });
// The state of a play, with more tasks next to it that have no story.
const withOthers = (run, ...others) => newState([...run.state.tasks, ...others]).state;
const merged = (run, n) => {
  run.settings = MERGING;
  run.script(n, "merge", { outcome: "merged" });
  run.script(n, "verify", { outcome: "passed" });
};

// Every passage that a task shows can be read as clean.
function allClean(state, logs, pr, title = n => `Step ${n}`) {
  const read = {};
  for (const t of state.tasks) {
    const log = logs[t.number] ?? [];
    for (const e of log) for (const text of [e.answer?.ask, e.answer?.summary]) if (text) read[passageId(text)] = "clean";
    if (pr[t.number]) for (const u of makeCard({ task: t, title: title(t.number), pullRequest: pr[t.number], log, read: {} }).unread) read[u.id] = "clean";
  }
  return read;
}

const entry = (kind, over = {}) => ({ kind, at: 1000, attempt: 1, round: 1, lastTry: false, ...over });
const said = (answer, over = {}) => entry("answer", { action: { role: "builder", id: "1-1-1-build-builder-1", version: sha(1) }, model: "m", startedAt: 500, isStandIn: false, findings: [], states: [], answer, ...over });
const askLog = (ask, reason = "Costs money", over = {}) => [said({ result: "ask", summary: "Not sure", ask, reason }, over), entry("needs_you", { reason, ...over })];
const readOf = (...texts) => Object.fromEntries(texts.map(t => [passageId(t), "clean"]));
const withStatus = (t, name, extra = []) => [...taskLabels(t), ...setStatus([], { status: name, stopped: false }), ...extra];
const closes = s => s.log.filter(x => x.path === "graphql").map(x => [x.body.variables.id, x.body.variables.reason]);
const index = (s, test) => s.log.findIndex(test);
const isComment = (x, n) => x.method === "POST" && x.path === `issues/${n}/comments`;
const isPut = (x, n) => x.method === "PUT" && x.path === `issues/${n}/labels`;
const markerOf = c => readMarker(c.body);
const NEEDS = "status:needs-you";

describe("publish", { concurrency: true }, () => {
  describe("labels", { concurrency: true }, () => {
    test("each status shows exactly one status label, and the owner's labels stay as they are", async () => {
      const names = ["Backlog", "Ready", "Building", "Review", "Needs you"];
      const tasks = names.map((s, i) => at(i + 1, s));
      const gh = Object.fromEntries(tasks.map((t, i) => [t.number, { labels: [...taskLabels(t), ...setStatus([], { status: names[(i + 1) % 5], stopped: false }), "Owner-Note", "MY_label"] }]));
      const w = world({ tasks, gh, labels: [...STANDARD, "Owner-Note", "MY_label"] }), r = await pub(w), s = ghOf(w);
      clean(r);
      for (const [i, t] of tasks.entries()) {
        const want = [...taskLabels(t), ...setStatus([], { status: names[i], stopped: false }), "Owner-Note", "MY_label"].sort();
        same(labelsOf(s, t.number), want, names[i]);
        same(s.log.filter(x => isPut(x, t.number)).length, 1);
      }
      same(s.log.filter(x => x.method === "POST").length, 1, "only the comment of the stuck task");
      noStrays(s);
      same((await pub(w)).changes, s.changes);
    });
    test("stopped appears and disappears, and only that is changed", async () => {
      const tasks = [at(1, "Building", { stopped: true }), at(2, "Building"), at(3, "Review", { stopped: true }), at(4, "Ready")];
      const gh = { 1: { labels: withStatus(tasks[0], "Building") }, 2: { labels: withStatus(tasks[1], "Building", ["stopped"]) }, 3: { labels: withStatus(tasks[2], "Review", ["Stopped"]) },
        4: { labels: withStatus(tasks[3], "Ready", ["stopped"]) } };
      const w = world({ tasks, gh }), s = (await pub(w), ghOf(w));
      same(labelsOf(s, 1), [...withStatus(tasks[0], "Building", ["stopped"])].sort());
      same(labelsOf(s, 2), [...withStatus(tasks[1], "Building")].sort());
      same(labelsOf(s, 3), [...withStatus(tasks[2], "Review", ["Stopped"])].sort(), "capitals alone do not count");
      same(labelsOf(s, 4), [...withStatus(tasks[3], "Ready")].sort());
      same(s.log.length, 3);
    });
    test("labels that differ only in capitals cause no change", async () => {
      const t = at(1, "Building", { stopped: true });
      const w = world({ tasks: [t, at(2, "Needs you", { reason: "Agents are stuck" })], read: {}, gh: {
        1: { labels: ["TYPE:Feature", "Area:CORE", "Size:s", "RISK:LOW", "Status:BUILDING", "STOPPED"] },
        2: { labels: withStatus(task(2), "Needs you").map(l => l.toUpperCase()), comments: [ghComment(needsYouComment({ task: 2, attempt: 1, round: 1, reason: "Agents are stuck" }))] } } });
      clean(await pub(w));
      same(ghOf(w).changes, 0);
    });
    test("missing status labels are created, with colour and description, before any status changes", async () => {
      const t = [at(1, "Building"), at(2, "Review")];
      const w = world({ tasks: t, labels: STANDARD.filter(l => !/^(status:|stopped)/.test(l)).concat("Status:Ready"), gh: { 1: { labels: withStatus(t[0], "Ready") }, 2: { labels: withStatus(t[1], "Ready") } } });
      clean(await pub(w));
      const s = ghOf(w), creates = s.log.filter(x => x.path === "labels");
      same(creates.map(x => x.body.name).sort(), ["status:backlog", "status:building", "status:needs-you", "status:review", "stopped"], "Ready is there, in other capitals");
      assert.ok(creates.every(x => /^[0-9a-f]{6}$/.test(x.body.color) && x.body.description.length > 5));
      assert.ok(Math.max(...s.log.map((x, i) => x.path === "labels" ? i : -1)) < index(s, x => x.method === "PUT"));
      noStrays(s);
      const w2 = world({ tasks: [at(1, "Ready")], labels: STANDARD.filter(l => l !== "status:building"), gh: { 1: { labels: withStatus(task(1), "Ready") } } });
      await pub(w2);
      same(ghOf(w2).changes, 0, "no change, so no label is made");
    });
    test("an own label with a blocked word does not stop a status change", async () => {
      const t = at(1, "Building"), note = `${BLOCKED}-note`, w = world({ tasks: [t], labels: [...STANDARD, note], gh: { 1: { labels: withStatus(t, "Ready", [note]) } } });
      clean(await pub(w));
      same(labelsOf(ghOf(w), 1), [...withStatus(t, "Building", [note])].sort());
    });
    test("a status label in other capitals is replaced, not kept next to the right one", async () => {
      const t = at(1, "Review"), w = world({ tasks: [t], gh: { 1: { labels: [...taskLabels(t), "STATUS:Building"] } } });
      clean(await pub(w));
      same(labelsOf(ghOf(w), 1), [...withStatus(t, "Review")].sort());
    });
  });

  describe("closing", { concurrency: true }, () => {
    test("done tasks are closed with their reason and without status labels, in one request", async () => {
      const tasks = [at(1, "Done", { step: "merged" }), at(2, "Done", { step: "cancelled" })];
      const gh = Object.fromEntries(tasks.map(t => [t.number, { state: "OPEN", stateReason: null, labels: [...taskLabels(t), "status:review", "stopped", "Owner-Note"] }]));
      const w = world({ tasks, gh }), r = await pub(w), s = ghOf(w);
      clean(r);
      same(closes(s), [["I_5002", "NOT_PLANNED"], ["I_5001", "COMPLETED"]], "cancelled first");
      same(s.log.length, 2);
      for (const n of [1, 2]) same([issue(s, n).state, labelsOf(s, n)], ["CLOSED", [...taskLabels(task(n)), "Owner-Note"].sort()]);
      same(issue(s, 1).stateReason, "COMPLETED");
      same(issue(s, 2).stateReason, "NOT_PLANNED");
      same((await pub(w)).changes, 2);
    });
    test("an issue closed by hand and then done is corrected, and a right one is left", async () => {
      const t = n => at(n, "Done", { step: n % 2 ? "merged" : "cancelled" });
      const tasks = [t(1), t(2), t(3), t(4), t(5)];
      const closed = (reason, labels = []) => ({ state: "CLOSED", stateReason: reason, labels: [...taskLabels(task(1)), ...labels] });
      const gh = { 1: closed("NOT_PLANNED"), 2: closed("COMPLETED"), 3: closed("COMPLETED"), 4: closed("NOT_PLANNED"), 5: closed("COMPLETED", ["status:ready"]) };
      const w = world({ tasks, gh }), s = (clean(await pub(w)), ghOf(w));
      same(closes(s).map(([id, reason]) => `${id} ${reason}`).sort(), ["I_5001 COMPLETED", "I_5002 NOT_PLANNED", "I_5005 COMPLETED"]);
      same(labelsOf(s, 5), [...taskLabels(task(5))].sort());
    });
    test("closed by hand while the work is not done is a problem, and the others are still published", async () => {
      const tasks = [at(1, "Building"), at(2, "Ready"), at(3, "Review", { step: "verify" })];
      const gh = { 1: { state: "CLOSED", stateReason: "COMPLETED", labels: taskLabels(tasks[0]) }, 2: { labels: withStatus(tasks[1], "Backlog") },
        3: { state: "CLOSED", stateReason: "COMPLETED", labels: taskLabels(tasks[2]) } };
      const w = world({ tasks, gh }), r = await pub(w), s = ghOf(w);
      same(r.problems.length, 1);
      assert.match(r.problems[0], /#1 was closed on GitHub, but its work is not done/);
      same(s.log.map(x => x.path), ["issues/2/labels"]);
      same(labelsOf(s, 2), [...withStatus(tasks[1], "Ready")].sort());
      same(issue(s, 1).state, "CLOSED");
    });
    test("a reopened issue after Done is a problem and is not closed again", async () => {
      const tasks = [at(1, "Done", { step: "merged" }), at(2, "Done", { step: "merged" }), at(3, "Done", { step: "cancelled" })];
      const gh = { 1: { state: "OPEN", stateReason: "REOPENED", labels: taskLabels(tasks[0]) }, 2: { state: "OPEN", stateReason: null, labels: taskLabels(tasks[1]) },
        3: { state: "OPEN", stateReason: "REOPENED", labels: withStatus(tasks[2], "Ready") } };
      const w = world({ tasks, gh }), r = await pub(w), s = ghOf(w);
      same(r.problems.length, 1);
      assert.match(r.problems[0], /#1 was reopened/);
      same(issue(s, 1).state, "OPEN");
      same(closes(s).map(([id]) => id).sort(), ["I_5002", "I_5003"], "an open one that was never closed, and a reopened one that has a status, are closed");
    });
    test("a parent closes only when all its tasks are done, completed if any was merged", async () => {
      const m = n => at(n, "Done", { step: "merged" }), c = n => at(n, "Done", { step: "cancelled" });
      const tasks = [m(1), c(2), c(3), c(4), m(5), at(6, "Ready"), m(7)];
      const parents = { 1: 90, 2: 90, 3: 91, 4: 91, 5: 92, 6: 92, 7: 94 };
      const w = world({ tasks, parents, deliverables: [90, 91, 92, 93, 94] });
      edit(w, s => Object.assign(issue(s, 94), { state: "CLOSED", stateReason: "NOT_PLANNED" }));
      clean(await pub(w));
      const s = ghOf(w);
      same(closes(s).sort(), [["I_5090", "COMPLETED"], ["I_5091", "NOT_PLANNED"]]);
      same(s.log.length, 2);
      same([90, 91, 92, 93, 94].map(n => issue(s, n).state), ["CLOSED", "CLOSED", "OPEN", "OPEN", "CLOSED"]);
    });
  });

  describe("links", { concurrency: true }, () => {
    test("only a link to a cancelled task that the state no longer has is removed", async () => {
      const tasks = [at(1, "Done", { step: "cancelled" }), at(2, "Ready", { blockedBy: [4] }), at(3, "Ready"), at(4, "Ready"), at(5, "Done", { step: "cancelled" }), at(6, "Ready", { blockedBy: [5] }), at(7, "Done", { step: "merged" })];
      const gh = { 2: { blockedBy: [1, 3, 4, 500] }, 6: { blockedBy: [5] }, 7: { blockedBy: [1] } };
      const w = world({ tasks, gh, outside: [500] }), r = await pub(w), s = ghOf(w);
      clean(r);
      same(sent(s), ["DELETE issues/2/dependencies/blocked_by/5001"]);
      same(issue(s, 2).blockedBy.sort(), [5003, 5004, 5500]);
      same(issue(s, 6).blockedBy, [5005]);
      same(issue(s, 7).blockedBy, [5001], "a finished task keeps its links");
    });
    test("the link goes before the cancelled issue closes, and cancelled dependents close first", async () => {
      const tasks = [at(1, "Done", { step: "cancelled" }), at(2, "Ready"), at(3, "Done", { step: "cancelled", wave: 2, blockedBy: [1] }), at(4, "Ready", { blockedBy: [3] })];
      const gh = { 1: { state: "OPEN", stateReason: null, labels: withStatus(tasks[0], "Ready") }, 2: { blockedBy: [1] }, 3: { state: "OPEN", stateReason: null, labels: withStatus(tasks[2], "Ready") }, 4: { blockedBy: [3] } };
      const w = world({ tasks: tasks.map(t => t.number === 4 ? { ...t, blockedBy: [] } : t), gh }), s = (clean(await pub(w)), ghOf(w));
      same(sent(s), ["DELETE issues/2/dependencies/blocked_by/5001", "DELETE issues/4/dependencies/blocked_by/5003", "POST graphql", "POST graphql"].map(x => x));
      same(closes(s).map(([id]) => id), ["I_5003", "I_5001"]);
    });
  });

  describe("comments", { concurrency: true }, () => {
    const attemptOf = (s, n) => bodies(issue(s, n)).filter(b => markerOf({ body: b })?.kind === "attempt");
    test("an attempt is announced once, for attempt 2 or later, while Building or Review and not in the merge or check after it", async () => {
      const tasks = [at(1, "Building", { attempt: 2 }), at(2, "Review", { attempt: 3 }), at(3, "Building"), at(4, "Review", { attempt: 2, step: "merge" }),
        at(5, "Review", { attempt: 2, step: "verify" }), at(6, "Ready", { attempt: 2 }), at(7, "Building", { attempt: 2, stopped: true }), at(8, "Review", { attempt: 2, step: "gate" })];
      const gh = { 1: { labels: withStatus(tasks[0], "Ready") } };
      const w = world({ tasks, gh }), r = await pub(w), s = ghOf(w);
      clean(r);
      same(attemptOf(s, 1), [attemptComment(2)]);
      same(attemptOf(s, 2), [attemptComment(3)]);
      same(attemptOf(s, 8), [attemptComment(2)]);
      for (const n of [3, 4, 5, 6, 7]) same(attemptOf(s, n), [], `task ${n}`);
      assert.ok(index(s, x => isComment(x, 1)) < index(s, x => isPut(x, 1)), "comment before label");
      same((await pub(w)).changes, s.changes);
      // Resumed: now it is said.
      change(w, v => ({ ...v, state: { ...v.state, tasks: v.state.tasks.map(t => t.number === 7 ? { ...t, stopped: false } : t) } }));
      clean(await pub(w));
      const after = ghOf(w);
      same(attemptOf(after, 7), [attemptComment(2)]);
      assert.ok(!labelsOf(after, 7).includes("stopped"));
      assert.ok(index(after, x => isComment(x, 7)) < index(after, x => isPut(x, 7)));
    });
    test("comments of other people, and markers that are not exactly one, do not count", async () => {
      const text = attemptComment(2), tasks = [at(1, "Building", { attempt: 2 }), at(2, "Building", { attempt: 2 }), at(3, "Building", { attempt: 2 }), at(4, "Building", { attempt: 2 })];
      const gh = { 1: { comments: [ghComment(text, { viewerDidAuthor: false })] }, 2: { comments: [ghComment(text)] },
        3: { comments: [ghComment(`${text}\n\n${text}`)] }, 4: { comments: [ghComment(text.replace('"attempt":2', '"attempt":3'))] } };
      const w = world({ tasks, gh }), s = (clean(await pub(w)), ghOf(w));
      same(sent(s), ["POST issues/1/comments", "POST issues/3/comments", "POST issues/4/comments"]);
    });
    test("a marker among more than 50 comments is found", async () => {
      const filler = Array.from({ length: 60 }, (_, i) => ghComment(`Chat ${i}`));
      const tasks = [at(1, "Building", { attempt: 2 }), at(2, "Building", { attempt: 2 }), at(3, "Needs you", { reason: "Costs money" }), at(4, "Needs you", { reason: "Costs money" })];
      const gh = {
        1: { comments: [ghComment(attemptComment(2)), ...filler] }, 2: { comments: filler },
        3: { comments: [ghComment(needsYouComment({ task: 3, attempt: 7, round: 2, reason: "Costs money", ask: "Pay?" })), ...filler] }, 4: { comments: filler }
      };
      const w = world({ tasks, gh }), s = (clean(await pub(w)), ghOf(w));
      same(sent(s).filter(x => x.includes("comments")), ["POST issues/2/comments", "POST issues/4/comments"]);
      same(issue(s, 3).labels.includes(NEEDS), true);
    });

    const FIXED = { "Weakens a protection": "touches `.github/`", "Agents are stuck": "could not finish this task" };
    test("every reason of the owner gets its comment before its label, once", async () => {
      const split = "Split it into the form and the check", pay = "May this cost money?";
      const tasks = [at(1, "Needs you", { reason: "Costs money", attempt: 2, round: 3 }), at(2, "Needs you", { reason: "Plan does not cover it" }),
        at(3, "Needs you", { reason: "Weakens a protection" }), at(4, "Needs you", { reason: "Agents are stuck" })];
      const logs = {
        1: askLog(pay, "Costs money", { attempt: 2, round: 3 }),
        2: [said({ result: "too_big", summary: split }), entry("needs_you", { reason: "Plan does not cover it" })],
        3: [said({ result: "done", summary: "Built" }), entry("push_stopped"), entry("needs_you", { reason: "Weakens a protection" })],
        4: [entry("tripped", { rule: "out_of_agents" }), entry("needs_you", { reason: "Agents are stuck" })]
      };
      const gh = Object.fromEntries(tasks.map(t => [t.number, { labels: withStatus(t, "Building") }]));
      const w = world({ tasks, logs, read: readOf(pay, split), gh }), r = await pub(w), s = ghOf(w);
      clean(r);
      const posted = n => bodies(issue(s, n));
      same(posted(1), [needsYouComment({ task: 1, attempt: 2, round: 3, reason: "Costs money", ask: pay })]);
      same(posted(2), [needsYouComment({ task: 2, attempt: 1, round: 1, reason: "Plan does not cover it", split })]);
      assert.match(posted(2)[0], /bigger than planned/);
      same(posted(3), [needsYouComment({ task: 3, attempt: 1, round: 1, reason: "Weakens a protection", ask: posted(3)[0].match(/The change touches[^\n]*/)[0] })]);
      assert.ok(posted(3)[0].includes(FIXED["Weakens a protection"]));
      same(posted(4), [needsYouComment({ task: 4, attempt: 1, round: 1, reason: "Agents are stuck" })]);
      for (const n of [1, 2, 3, 4]) {
        assert.ok(index(s, x => isComment(x, n)) < index(s, x => isPut(x, n)), `task ${n}`);
        assert.ok(labelsOf(s, n).includes(NEEDS));
      }
      same((await pub(w)).changes, s.changes);
    });
    test("the same reason again in the same round posts again, exactly once", async () => {
      const ask = "Pay?", one = needsYouComment({ task: 1, attempt: 1, round: 1, reason: "Costs money", ask });
      const t = at(1, "Needs you", { reason: "Costs money" });
      const logs = { 1: [...askLog(ask), entry("owner", { name: "answered" }), ...askLog(ask)] };
      const w = world({ tasks: [t], logs, read: readOf(ask), gh: { 1: { labels: withStatus(t, "Needs you"), comments: [ghComment(one)] } } });
      clean(await pub(w));
      const s = ghOf(w);
      same(bodies(issue(s, 1)), [one, needsYouComment({ task: 1, attempt: 1, round: 1, reason: "Costs money", ask, times: 2 })]);
      same((await pub(w)).changes, s.changes);
      // A third time is a third comment.
      change(w, v => ({ ...v, logs: { 1: [...v.logs[1], ...askLog(ask)] } }));
      await pub(w);
      same(bodies(issue(ghOf(w), 1)).length, 3);
    });
    test("earlier needs-you entries of another round, attempt or reason are not counted as the same reason again", async () => {
      const ask = "Pay?", tasks = [at(1, "Needs you", { reason: "Costs money", round: 2 }), at(2, "Needs you", { reason: "Costs money", attempt: 2 }), at(3, "Needs you", { reason: "Costs money" })];
      const logs = {
        1: [...askLog(ask), ...askLog(ask, "Costs money", { round: 2 })], 2: [...askLog(ask), ...askLog(ask, "Costs money", { attempt: 2 })],
        3: [...askLog(ask, "Needs an account or key"), ...askLog(ask)]
      };
      const gh = Object.fromEntries(tasks.map(t => [t.number, { labels: withStatus(t, "Needs you") }]));
      const w = world({ tasks, logs, read: readOf(ask), gh }), r = await pub(w), s = ghOf(w);
      clean(r);
      for (const t of tasks) same(bodies(issue(s, t.number)), [needsYouComment({ task: t.number, attempt: t.attempt, round: t.round, reason: "Costs money", ask })], `task ${t.number}`);
    });
    test("a comment for another round, attempt or reason does not stand for this one", async () => {
      const ask = "Pay?", tasks = [1, 2, 3].map(n => at(n, "Needs you", { reason: "Costs money", attempt: 2, round: 2 }));
      const old = (n, over) => ghComment(needsYouComment({ task: n, attempt: 2, round: 2, reason: "Costs money", ask, ...over }));
      const logs = Object.fromEntries(tasks.map(t => [t.number, askLog(ask, "Costs money", { attempt: 2, round: 2 })]));
      const gh = { 1: { comments: [old(1, { round: 1 })] }, 2: { comments: [old(2, { attempt: 1 })] }, 3: { comments: [old(3, { reason: "Needs an account or key" })] } };
      for (const n of [1, 2, 3]) gh[n].labels = withStatus(tasks[0], "Needs you");
      const w = world({ tasks, logs, read: readOf(ask), gh }), r = await pub(w), s = ghOf(w);
      clean(r);
      same(sent(s), ["POST issues/1/comments", "POST issues/2/comments", "POST issues/3/comments"]);
    });
    test("when the log is lost and the comment is there, nothing is posted; another reason, or another author, posts one", async () => {
      const mk = (n, reason) => at(n, "Needs you", { reason }), tasks = [mk(1, "Costs money"), mk(2, "Costs money"), mk(3, "Costs money")];
      const mine = reason => ghComment(needsYouComment({ task: 1, attempt: 5, round: 4, reason, ask: "Old question?" }));
      const gh = { 1: { comments: [mine("Costs money")] }, 2: { comments: [mine("Needs an account or key")] }, 3: { comments: [{ ...mine("Costs money"), viewerDidAuthor: false }] } };
      for (const n of [1, 2, 3]) gh[n].labels = withStatus(tasks[0], "Building");
      const w = world({ tasks, gh }), r = await pub(w), s = ghOf(w);
      clean(r);
      same(sent(s).filter(x => x.includes("comments")), ["POST issues/2/comments", "POST issues/3/comments"]);
      assert.match(bodies(issue(s, 2)).at(-1), /What the agent asked was lost/);
      for (const n of [1, 2, 3]) assert.ok(labelsOf(s, n).includes(NEEDS));
    });
    test("the question of an earlier attempt is not given again for a later one without its own entry", async () => {
      const t = at(1, "Needs you", { reason: "Costs money", attempt: 2 });
      const w = world({ tasks: [t], logs: { 1: askLog("Old question?", "Costs money", { attempt: 1 }) }, read: readOf("Old question?"), gh: { 1: { labels: withStatus(t, "Building") } } });
      clean(await pub(w));
      const text = bodies(issue(ghOf(w), 1))[0];
      assert.match(text, /What the agent asked was lost/);
      assert.ok(!text.includes("Old question"));
    });
    test("a lost log does not hide a comment that is far back", async () => {
      const filler = Array.from({ length: 60 }, (_, i) => ghComment(`Chat ${i}`)), t = at(1, "Needs you", { reason: "Costs money" });
      const w = world({ tasks: [t], gh: { 1: { labels: withStatus(t, "Building"), comments: [ghComment(needsYouComment({ task: 1, attempt: 1, round: 1, reason: "Costs money", ask: "Old?" })), ...filler] } } });
      clean(await pub(w));
      same(sent(ghOf(w)), ["PUT issues/1/labels"]);
    });
  });

  describe("texts by agents", { concurrency: true }, () => {
    const ASK = "Please send the weekly report to the team";
    const setup = (over = {}) => {
      const t = at(1, "Needs you", { reason: "Costs money" }), other = at(2, "Ready");
      return world({ tasks: [t, other], logs: { 1: askLog(ASK) }, gh: { 1: { labels: withStatus(t, "Building") }, 2: { labels: withStatus(other, "Backlog") } }, ...over });
    };
    test("an unread question is given back, nothing about it is posted, and the label stays; then it is posted when read", async () => {
      const w = setup(), r = await pub(w), s = ghOf(w);
      same(r.problems, []);
      same(r.unread, [{ task: 1, id: passageId(ASK), where: "the question to the owner", text: ASK }]);
      same(sent(s), ["PUT issues/2/labels"], "the other task goes on");
      same(labelsOf(s, 1), [...withStatus(at(1, "Building"), "Building")].sort());
      change(w, v => ({ ...v, read: { [passageId(ASK)]: "clean" } }));
      clean(await pub(w));
      const after = ghOf(w);
      same(bodies(issue(after, 1)), [needsYouComment({ task: 1, attempt: 1, round: 1, reason: "Costs money", ask: ASK })]);
      assert.ok(labelsOf(after, 1).includes(NEEDS));
    });
    test("the same text of two tasks is given back once", async () => {
      const tasks = [at(1, "Needs you", { reason: "Costs money" }), at(2, "Needs you", { reason: "Costs money" })];
      const w = world({ tasks, logs: { 1: askLog(ASK), 2: askLog(ASK) } }), r = await pub(w);
      same(r.unread.map(u => u.id), [passageId(ASK)]);
    });
    test("hidden posts the hidden text and never the original", async () => {
      const w = setup({ read: { [passageId(ASK)]: "hidden" } }), r = await pub(w), s = ghOf(w);
      clean(r);
      same(bodies(issue(s, 1)), [needsYouComment({ task: 1, attempt: 1, round: 1, reason: "Costs money", ask: ASK, isHidden: true })]);
      assert.ok(bodies(issue(s, 1))[0].includes(HIDDEN));
      assert.ok(!JSON.stringify(s.log).includes("weekly report"));
    });
    for (const [name, value] of [["a blocked word", BLOCKED], ["an email", "sam@acme-corp.net"], ["a token", fake("gh", "p_", "a1".repeat(18))]])
      for (const before of [undefined, "clean"])
        test(`a text with ${name} is hidden without a reader${before ? ", also when it was said to be clean earlier" : ""}, and the value is never sent`, async () => {
          const ask = `Please look at ${value} now`;
          const t = at(1, "Needs you", { reason: "Costs money" });
          const w = world({ tasks: [t], logs: { 1: askLog(ask) }, read: before ? { [passageId(ask)]: before } : {}, gh: { 1: { labels: withStatus(t, "Building") } } });
          const r = await pub(w), s = ghOf(w);
          same([r.unread, r.problems], [[], []]);
          same(saved(w).read[passageId(ask)], "hidden");
          assert.ok(!JSON.stringify([s.log, r]).toLowerCase().includes(value.toLowerCase()));
          assert.ok(bodies(issue(s, 1))[0].includes(HIDDEN));
        });
    test("a text that holds something only in the form it is shown in is hidden too", async () => {
      const ask = `Please see Zo\u0001rbo now`, t = at(1, "Needs you", { reason: "Costs money" });
      const w = world({ tasks: [t], logs: { 1: askLog(ask) }, gh: { 1: { labels: withStatus(t, "Building") } } }), r = await pub(w), s = ghOf(w);
      same([r.unread, r.problems, saved(w).read[passageId(ask)]], [[], [], "hidden"]);
      assert.ok(bodies(issue(s, 1))[0].includes(HIDDEN));
    });
    test("a private title stops its card with a problem that shows nothing, and the other tasks go on", async () => {
      const run = play([chore(1)]);
      run.begin();
      toMerge(run, 1);
      const logs = run.logs, pr = { 1: 101 }, t2 = at(2, "Ready"), state = withOthers(run, t2);
      const w = world({ state, logs, pr, read: allClean(state, logs, pr, () => "Fix sam@acme-corp.net"), gh: { 1: { title: "Fix sam@acme-corp.net", labels: withStatus(task(1), "Review") }, 2: { labels: withStatus(t2, "Backlog") } } });
      const r = await pub(w), s = ghOf(w);
      same(r.problems.length, 1);
      assert.match(r.problems[0], /not posted, because it may hold something private/);
      assert.ok(!r.problems[0].includes("sam@acme") && !JSON.stringify(s.log).includes("sam@acme"));
      same(sent(s), ["PUT issues/2/labels"]);
    });
  });

  describe("cards", { concurrency: true }, () => {
    const PR = 101;
    const cardsOf = (s, n = PR) => bodies(pull(s, n)).filter(b => markerOf({ body: b })?.kind === "card");
    const story = (standIns = [], over = {}) => {
      const run = play([chore(1, over)]);
      run.begin();
      toMerge(run, 1, standIns);
      return run;
    };
    const fromStory = (run, spec = {}) => world({ state: run.state, logs: run.logs, pr: { 1: PR }, read: allClean(run.state, run.logs, { 1: PR }), gh: { 1: { labels: withStatus(run.task(1), "Review") } }, ...spec });
    const expectedCard = (run, over = {}) => makeCard({ task: run.task(1), title: "Step 1", pullRequest: PR, log: run.logs[1], read: allClean(run.state, run.logs, { 1: PR }), ...over });

    test("ready to merge: the card goes on the pull request before the comment and the label, and not-checked roles are named", async () => {
      const run = story(["ui"], { areas: ["ui"] }), w = fromStory(run), r = await pub(w), s = ghOf(w);
      clean(r);
      same(cardsOf(s), expectedCard(run).parts);
      same(markerOf({ body: cardsOf(s)[0] }).since, run.logs[1][0].at, "a card says where its log begins");
      const comment = bodies(issue(s, 1))[0];
      assert.match(comment, /Ready for you to merge/);
      assert.match(comment, /\*\*Not checked,\*\* because these agents do not exist yet: UI reviewer\./);
      assert.ok(index(s, x => isComment(x, PR)) < index(s, x => isComment(x, 1)) && index(s, x => isComment(x, 1)) < index(s, x => isPut(x, 1)));
      same(sent(s).filter(x => x.startsWith("POST")).length, 2, "one card, one comment");
      same(saved(w).cards[1].length, 64);
      noStrays(s);
    });
    test("a passage of a card with something private is hidden without a reader, and the value never goes out", async () => {
      const run = play([chore(1)]);
      run.begin();
      run.build(1, done(`Built it for ${BLOCKED}`));
      run.script(1, "check", { outcome: "passed" });
      run.agent(1, "security_quick", review("pass", "Nothing risky, quick"));
      run.agent(1, "code", review("pass", "Looks fine"));
      run.agent(1, "gatekeeper", guard("safe", "Safe to merge"));
      const w = world({ state: run.state, logs: run.logs, pr: { 1: PR }, gh: { 1: { labels: withStatus(run.task(1), "Review") } } }), r = await pub(w);
      assert.ok(r.unread.length >= 3 && r.unread.every(u => !u.text.includes(BLOCKED)));
      clean(await settle(w));
      const s = ghOf(w);
      assert.ok(cardsOf(s)[0].includes(HIDDEN) && !JSON.stringify(s.log).includes(BLOCKED));
      same(saved(w).read[passageId(`Built it for ${BLOCKED}`)], "hidden");
    });
    test("a stand-in of an earlier attempt is not said to be not checked in this one", async () => {
      const t = at(1, "Needs you", { reason: "Ready for you to merge", step: "ready_to_merge", attempt: 2 }), role = (name, over) => ({ action: { role: name, id: `1-1-1-review-${name}-1`, version: sha(1) }, ...over });
      const logs = { 1: [
        said({ verdict: "pass", summary: "Stand-in text" }, { ...role("ui", { isStandIn: true }), isStandIn: true }), entry("needs_you", { reason: "Ready for you to merge" }),
        entry("owner", { name: "answered" }), said({ verdict: "pass", summary: "Real text" }, { ...role("code", {}), attempt: 2 }), entry("needs_you", { reason: "Ready for you to merge", attempt: 2 })
      ] };
      const w = world({ tasks: [t], logs, pr: { 1: PR }, read: allClean({ tasks: [t] }, logs, { 1: PR }), gh: { 1: { labels: withStatus(t, "Review") } } });
      clean(await pub(w));
      const text = bodies(issue(ghOf(w), 1))[0];
      assert.match(text, /Ready for you to merge/);
      assert.ok(!text.includes("Not checked"));
    });
    test("without stand-ins nothing is said to be not checked", async () => {
      const run = story(), w = fromStory(run);
      await pub(w);
      assert.ok(!bodies(issue(ghOf(w), 1))[0].includes("Not checked"));
    });
    test("with an unread passage there is neither card, comment nor label", async () => {
      const run = story(), w = fromStory(run, { read: {} }), r = await pub(w), s = ghOf(w);
      same(r.problems, []);
      assert.ok(r.unread.length >= 3 && r.unread.every(u => u.task === 1 && u.text && u.id === passageId(u.text)));
      same(s.log, []);
      const r2 = await settle(w), after = ghOf(w);
      clean(r2);
      same(cardsOf(after).length, 1);
      assert.ok(labelsOf(after, 1).includes(NEEDS));
    });
    test("the card changes in place, once, after the closing, and a third run changes nothing", async () => {
      const run = story(), w = fromStory(run);
      clean(await pub(w));
      const first = pull(ghOf(w), PR).comments[0].fullDatabaseId;
      run.send({ kind: "owner_merged", task: 1, inMilestoneBranch: true });
      run.script(1, "verify", { outcome: "passed" });
      const state = run.state;
      assert.equal(run.task(1).step, "merged");
      change(w, s => ({ ...s, state, logs: run.logs, read: allClean(state, run.logs, { 1: PR }) }));
      clean(await pub(w));
      const s = ghOf(w), patches = s.log.filter(x => x.method === "PATCH");
      same(pull(s, PR).comments.map(c => c.fullDatabaseId), [first]);
      same(patches.map(x => x.path), [`issues/comments/${first}`]);
      assert.ok(index(s, x => x.path === "graphql") < index(s, x => x.method === "PATCH"));
      same(cardsOf(s), makeCard({ task: run.task(1), title: "Step 1", pullRequest: PR, log: run.logs[1], read: allClean(state, run.logs, { 1: PR }) }).parts);
      same((await pub(w)).changes, s.changes);
    });
    test("a card that was already shown is not looked at again when nothing changed", async () => {
      const run = story(), w = fromStory(run);
      clean(await pub(w, { path: "hook" }));
      const looks = callsOf(w, "pulls"), print = saved(w).cards[1], changes = ghOf(w).changes;
      assert.ok(looks >= 1);
      clean(await pub(w, { path: "hook" }));
      same([callsOf(w, "pulls"), saved(w).cards[1], ghOf(w).changes], [looks, print, changes]);
    });
    test("a card that was posted but not noted is found again and not posted twice", async () => {
      const run = story(), w = fromStory(run);
      await pub(w);
      change(w, s => { const { cards, ...rest } = s; return { ...rest, cards: {} }; });
      const changes = ghOf(w).changes;
      await pub(w);
      same(ghOf(w).changes, changes);
      same(saved(w).cards[1].length, 64);
    });
    test("more or fewer parts add or delete exactly the right comments", async () => {
      const run = story(), base = run.logs[1], first = base.find(e => e.kind === "answer");
      const logOf = k => [base[0], ...Array.from({ length: k }, (_, i) => ({ ...first, at: first.at + i + 1, answer: { ...first.answer, summary: `${i} ${"word ".repeat(790)}` } })), ...base.slice(1)];
      const parts = k => makeCard({ task: run.task(1), title: "Step 1", pullRequest: PR, log: logOf(k), read: allClean(run.state, { 1: logOf(k) }, { 1: PR }) }).parts.length;
      const [few, many] = [parts(20), parts(40)];
      assert.ok(1 < few && few < many, `${few} ${many}`);
      const w = fromStory(run, { logs: { 1: logOf(20) } });
      const now = async k => {
        if (k !== 20) change(w, s => ({ ...s, logs: { 1: logOf(k) } }));
        await settle(w);
        const s = ghOf(w), cards = cardsOf(s);
        same(cards.map(b => markerOf({ body: b }).part), Array.from({ length: cards.length }, (_, i) => i + 1));
        assert.ok(cards.every(b => markerOf({ body: b }).parts === cards.length));
        unique(cards);
        return { s, ids: pull(s, PR).comments.map(c => c.fullDatabaseId) };
      };
      const a = await now(20), b = await now(40), c = await now(0);
      same([a.ids.length, b.ids.length, c.ids.length], [few, many, 1]);
      same(b.ids.slice(0, few), a.ids, "the old ones stay in place");
      same(c.ids, [a.ids[0]]);
      same(c.s.log.filter(x => x.method === "DELETE").length, many - 1);
      same((await pub(w)).changes, c.s.changes);
    });
    test("old parts are matched by their number, not by their place", async () => {
      const run = story(), base = run.logs[1], first = base.find(e => e.kind === "answer");
      const log = [base[0], ...Array.from({ length: 20 }, (_, i) => ({ ...first, at: first.at + i + 1, answer: { ...first.answer, summary: `${i} ${"word ".repeat(790)}` } })), ...base.slice(1)];
      const parts = makeCard({ task: run.task(1), title: "Step 1", pullRequest: PR, log, read: allClean(run.state, { 1: log }, { 1: PR }) }).parts;
      same(parts.length, 2);
      const old = i => ghComment(joined([`**Factory** · Report card for #1, part ${i} of 2`, "old"], { kind: "card", task: 1, part: i, parts: 2, since: log[0].at }));
      const [two, one] = [old(2), old(1)], w = fromStory(run, { logs: { 1: log }, read: allClean(run.state, { 1: log }, { 1: PR }), pulls: { [PR]: [two, one] } });
      clean(await pub(w));
      const s = ghOf(w), comment = id => pull(s, PR).comments.find(c => c.fullDatabaseId === id).body;
      same([comment(two.fullDatabaseId), comment(one.fullDatabaseId)], [parts[1], parts[0]]);
      same(pull(s, PR).comments.length, 2);
    });
    test("a card with another beginning is left alone and a new one is posted next to it", async () => {
      const run = story(), old = joined(["**Factory** · Report card for #1", "old"], { kind: "card", task: 1, part: 1, parts: 1, since: 12345 });
      const w = fromStory(run, { pulls: { [PR]: [ghComment(old)] } });
      clean(await pub(w));
      const s = ghOf(w);
      same(bodies(pull(s, PR)).length, 2);
      same(bodies(pull(s, PR))[0], old);
      same(s.log.filter(x => x.method !== "POST" || x.path !== `issues/${PR}/comments`).filter(x => x.path.includes("comments/")), []);
    });
    test("a card of another task on the same pull request is left alone", async () => {
      const run = story(), foreign = joined(["**Factory** · Report card for #2", "other"], { kind: "card", task: 2, part: 1, parts: 1, since: run.logs[1][0].at });
      const w = fromStory(run, { pulls: { [PR]: [ghComment(foreign)] } });
      clean(await pub(w));
      const s = ghOf(w);
      same([bodies(pull(s, PR))[0], bodies(pull(s, PR)).length, s.log.some(x => ["PATCH", "DELETE"].includes(x.method))], [foreign, 2, false]);
    });
    test("comments of others on the pull request are not taken for a card", async () => {
      const run = story(), card = expectedCard(run).parts[0];
      const w = fromStory(run, { pulls: { [PR]: [ghComment(card, { viewerDidAuthor: false })] } });
      clean(await pub(w));
      same(cardsOf(ghOf(w)).length, 2);
    });
    test("a cancelled task never asks for a reader, and only an existing card is brought up to date", async () => {
      const run = story();
      run.owner(1, "cancel");
      assert.equal(run.task(1).step, "cancelled");
      const unreadFirst = world({ state: run.state, logs: run.logs, pr: { 1: PR } });
      const r = await pub(unreadFirst);
      same([r.unread, r.problems, ghOf(unreadFirst).log], [[], [], []]);
      const shown = world({ state: run.state, logs: run.logs, pr: { 1: PR }, cards: { 1: "old" }, read: allClean(run.state, run.logs, { 1: PR }) });
      clean(await pub(shown));
      same(cardsOf(ghOf(shown)), expectedCard(run).parts);
      const none = world({ state: run.state, logs: run.logs, pr: { 1: PR }, read: allClean(run.state, run.logs, { 1: PR }) });
      clean(await pub(none));
      same(ghOf(none).log, [], "no card is made for it");
      const partly = world({ state: run.state, logs: run.logs, pr: { 1: PR }, cards: { 1: "old" } });
      same((await pub(partly)).unread, []);
      same(ghOf(partly).log, []);
    });
    test("ready to merge without a known pull request is a problem for that task only", async () => {
      const t = at(1, "Needs you", { reason: "Ready for you to merge", step: "ready_to_merge" }), other = at(2, "Ready");
      const w = world({ tasks: [t, other], gh: { 1: { labels: withStatus(t, "Review") }, 2: { labels: withStatus(other, "Backlog") } } }), r = await pub(w);
      same(r.problems.length, 1);
      assert.match(r.problems[0], /#1 is ready to merge, but its pull request is not known/);
      same(sent(ghOf(w)), ["PUT issues/2/labels"]);
    });
    test("a merged task waits for the reader before its card", async () => {
      const run = story();
      run.send({ kind: "owner_merged", task: 1, inMilestoneBranch: true });
      run.script(1, "verify", { outcome: "passed" });
      const w = world({ state: run.state, logs: run.logs, pr: { 1: PR } }), r = await pub(w);
      assert.ok(r.unread.length >= 3);
      same(ghOf(w).log, [], "no card yet");
    });
  });

  describe("the interruption gate", { concurrency: true }, () => {
    const BIG = { ...SETTINGS, limits: { ...SETTINGS.limits, parallel: 12 } };
    const PRS = { 1: 101, 6: 106 };
    const REASONS = { 1: "Ready for you to merge", 2: "Costs money" };
    // One story with every kind of change on GitHub: labels, statuses, comments, an attempt, cards, links, closings and parents.
    const scene = (() => {
      const run = play([1, 2, 3, 4, 6, 7, 8, 9, 11].map(n => chore(n, n === 8 ? { blockedBy: [7] } : n === 11 ? { blockedBy: [9], wave: 2 } : {})), BIG);
      run.begin();
      toMerge(run, 1);
      asks(run, 2);
      asks(run, 3, "Which colour?");
      run.owner(3, "answered");
      run.build(4, done("Built it"));
      run.owner(4, "stop");
      toMerge(run, 6);
      run.send({ kind: "owner_merged", task: 6, inMilestoneBranch: true });
      run.script(6, "verify", { outcome: "passed" });
      run.owner(7, "cancel", { dependents: "unlink" });
      run.owner(9, "cancel", { dependents: "cancel" });
      return run;
    })();
    const rich = (extra = {}) => {
      const { state, logs } = structuredClone({ state: scene.state, logs: scene.logs }), t = n => state.tasks.find(x => x.number === n);
      assert.deepEqual(state.tasks.map(x => [x.number, x.status, x.step, x.stopped, x.attempt]), [
        [1, "Needs you", "ready_to_merge", false, 1], [2, "Needs you", "question", false, 1], [3, "Building", "build", false, 2], [4, "Building", "check", true, 1],
        [6, "Done", "merged", false, 1], [7, "Done", "cancelled", false, 1], [8, "Building", "build", false, 1], [9, "Done", "cancelled", false, 1], [11, "Done", "cancelled", false, 1]]);
      const open = (n, name) => ({ state: "OPEN", stateReason: null, labels: withStatus(t(n), name) });
      const gh = {
        1: { labels: withStatus(t(1), "Review") }, 2: { labels: withStatus(t(2), "Building") }, 3: { labels: withStatus(t(3), "Ready") }, 4: { labels: withStatus(t(4), "Building") },
        6: open(6, "Review"), 7: open(7, "Building"), 8: { labels: withStatus(t(8), "Ready"), blockedBy: [7] }, 9: open(9, "Ready"), 11: { ...open(11, "Ready"), blockedBy: [9] }
      };
      const old = i => ghComment(joined([`**Factory** · Report card for #6, part ${i} of 2`, "old"], { kind: "card", task: 6, part: i, parts: 2, since: logs[6][0].at }));
      return world({
        state, logs, pr: PRS, gh, parents: { 1: 92, 2: 92, 3: 92, 4: 92, 6: 90, 7: 90, 8: 92, 9: 91, 11: 91 }, deliverables: [90, 91, 92], pulls: { 106: [old(1), old(2)] },
        labels: STANDARD.filter(l => !["status:needs-you", "stopped"].includes(l)), read: allClean(state, logs, PRS), ...extra
      });
    };
    const kindOf = x => {
      if (x.path === "labels") return "label created";
      if (x.method === "PUT") return "status";
      if (x.path === "graphql") return x.body.variables.id.startsWith("I_509") ? "parent" : x.body.variables.reason === "COMPLETED" ? "closed completed" : "closed not planned";
      if (x.method === "DELETE") return x.path.includes("dependencies") ? "unlink" : "card deleted";
      if (x.method === "PATCH") return "card patched";
      const [, n] = x.path.match(/^issues\/(\d+)\//);
      return Number(n) >= 100 ? "card posted" : /Attempt \d+ has started/.test(x.body.body) ? "attempt" : "comment";
    };
    // What GitHub shows, without the numbers of comments, which differ by the order of creation.
    const view = s => ({
      labels: s.labels.map(lower).sort(),
      issues: s.issues.map(i => ({ number: i.number, state: i.state, stateReason: i.stateReason, labels: [...i.labels].sort(), links: [...i.blockedBy].sort(), comments: bodies(i).sort() })),
      pulls: s.pulls.map(p => ({ number: p.number, comments: bodies(p).sort() }))
    });
    const FAULTS = ["failBefore", "failAfter", "killBefore", "killAfter"];
    let reference, total;
    const START = (async () => {
      const w = rich(), r = await pub(w), s = ghOf(w);
      clean(r);
      const kinds = s.log.map(kindOf);
      return { s, kinds, w };
    })();

    test("one publish makes at least 15 changes of every kind", async () => {
      const { s, kinds } = await START;
      assert.ok(s.log.length >= 15, `${s.log.length}`);
      same([...new Set(kinds)].sort(), ["attempt", "card deleted", "card patched", "card posted", "closed completed", "closed not planned", "comment", "label created", "parent", "status", "unlink"]);
      noStrays(s);
      same(s.log.filter(x => x.path === "graphql").length, 6);
    });
    test("every change, with every kind of fault, ends as the undisturbed run does", async () => {
      const { s } = await START;
      reference = view(s);
      total = s.log.length;
      const cases = FAULTS.flatMap(fault => Array.from({ length: total }, (_, i) => [fault, i + 1]));
      await Promise.all(cases.map(async ([fault, n]) => {
        const name = `${fault} at ${n}`, w = rich({ extra: { faults: { [fault]: n } } }), first = await exec(w);
        if (fault.startsWith("kill")) same(first.signal, "SIGKILL", name);
        else same([first.status, first.results[0].problems.length, ghOf(w).changes], [0, 1, n], `${name}: one problem, and nothing sent again by itself`);
        if (fault === "killAfter") {
          // Everything on this computer is gone: the board alone must be enough.
          const back = (await exec(w, { mode: "recover", inBranch: [6] })).results[0];
          assert.ok(!back.problems, `${name}: ${back.problems}`);
          for (const t of back.tasks) {
            if (t.status !== "Done") assert.deepEqual(t.blockedBy.filter(b => back.tasks.some(o => o.number === b && o.status === "Done" && o.step === "cancelled")), [], `${name}: #${t.number} waits for a cancelled task`);
            if (t.status === "Needs you") same(t.reason, REASONS[t.number], `${name}: #${t.number} lost its reason`);
          }
        }
        const second = await exec(w, { times: 2 });
        same(second.status, 0, `${name} ${second.err}`);
        const [again, last] = second.results;
        same([again.unread, again.problems], [[], []], name);
        same(last.changes, again.changes, `${name}: a third run changes nothing`);
        const end = ghOf(w);
        same(view(end), reference, name);
        same(end.unclear ?? [], [], `${name}: two statuses, or closed with one`);
        for (const place of [...end.issues, ...end.pulls]) unique(bodies(place));
      }));
    });
  });

  describe("two at once, saved data, and no connection", { concurrency: true }, () => {
    const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid;
    const holder = (pid, over = {}) => JSON.stringify({ id: randomUUID(), pid, at: Date.now(), ...over });
    const lock = (w, name, value) => writeFileSync(join(w.folder, ".ronkit", name), value);
    // A task that is ready to merge, a stopped one and a cancelled one: every kind of change.
    const busyWorld = (extra = {}) => {
      const run = play([chore(1), chore(2)], { ...SETTINGS, limits: { ...SETTINGS.limits, parallel: 2 } });
      run.begin();
      toMerge(run, 1);
      asks(run, 2);
      const pr = { 1: 101 };
      return world({ state: run.state, logs: run.logs, pr, read: allClean(run.state, run.logs, pr), gh: { 1: { labels: withStatus(run.task(1), "Review") }, 2: { labels: withStatus(run.task(2), "Building") } }, ...extra });
    };
    const view = s => JSON.stringify([s.labels, s.issues.map(i => [i.number, i.state, [...i.labels].sort(), bodies(i).sort()]), s.pulls.map(p => bodies(p).sort())]);

    test("two or three processes at once post nothing twice", async () => {
      const one = busyWorld();
      await pub(one);
      const reference = view(ghOf(one)), total = ghOf(one).changes;
      await Promise.all(Array.from({ length: 4 }, async () => {
        const w = busyWorld(), all = await Promise.all([pub(w), pub(w), pub(w)]);
        all.forEach(clean);
        const s = ghOf(w);
        same([s.changes, view(s)], [total, reference]);
        for (const place of [...s.issues, ...s.pulls]) unique(bodies(place));
        noStrays(s);
      }));
    });
    test("a state changed while publish runs is on GitHub when it returns", async () => {
      const tasks = [at(1, "Ready"), at(2, "Ready")], later = newState([at(1, "Building"), at(2, "Review")]).state;
      const w = world({ tasks }), r = await pub(w, { hooks: [{ at: 1, job: { state: later } }] }), s = ghOf(w);
      clean(r);
      same([labelsOf(s, 1), labelsOf(s, 2)], [[...withStatus(tasks[0], "Building")].sort(), [...withStatus(tasks[1], "Review")].sort()]);
    });
    test("a log changed while publish runs is used too", async () => {
      const t = at(1, "Needs you", { reason: "Costs money" }), ask = "First question?", log = askLog(ask);
      const w = world({ tasks: [t], logs: { 1: log }, read: readOf(ask), gh: { 1: { labels: withStatus(t, "Building") } } });
      clean(await pub(w, { hooks: [{ at: 1, job: { merge: { logs: { 1: [...log, ...askLog(ask)] } } } }] }));
      const about = { task: 1, attempt: 1, round: 1, reason: "Costs money", ask };
      same(bodies(issue(ghOf(w), 1)), [needsYouComment(about), needsYouComment({ ...about, times: 2 })]);
    });
    test("a state that keeps changing does not keep publish running for ever", async () => {
      const tasks = [at(1, "Ready")], w = world({ tasks });
      const hooks = [1, 2, 3, 4, 5, 6].map(at => ({ at, job: { state: newState([{ ...tasks[0], attempt: at + 1 }]).state } }));
      const r = await exec(w, { hooks });
      same(r.status, 0);
      assert.ok(ghOf(w).changes <= 2);
    });
    test("a state that never stops changing is looked at a few times only", async () => {
      const w = world({ tasks: [at(1, "Ready")] }), r = await exec(w, { hooks: [{ from: 1, job: { bump: true } }] });
      same([r.status, r.signal], [0, null]);
      same(r.results[0].problems, []);
    });
    test("with a problem, publish does not look again, even when the state changed", async () => {
      const tasks = [at(1, "Ready"), at(2, "Ready")], later = newState([at(1, "Building"), at(2, "Building")]).state;
      const gh = Object.fromEntries(tasks.map(t => [t.number, { labels: withStatus(t, "Backlog") }]));
      const w = world({ tasks, gh, extra: { faults: { failBefore: 1 } } }), r = await pub(w, { hooks: [{ at: 1, job: { state: later } }] });
      same([r.problems.length, ghOf(w).changes], [1, 1]);
    });
    test("a lock left by a dead process does not block", async () => {
      const w = busyWorld();
      lock(w, "publish.lock", holder(deadPid()));
      lock(w, "run.lock", holder(deadPid()));
      clean(await pub(w));
      assert.ok(ghOf(w).changes >= 5);
    });
    test("a lock of a live process gives a clear problem and changes nothing", async () => {
      const w = busyWorld();
      lock(w, "publish.lock", holder(process.pid));
      const r = await pub(w, { skew: true });
      same(r.unread, []);
      same(r.problems.length, 1);
      assert.match(r.problems[0], /another part of the factory is still changing GitHub/);
      same(ghOf(w).log, []);
    });
    test("saved data that is busy at the end gives a problem, and running again changes nothing more", async () => {
      const w = busyWorld(), reference = busyWorld();
      await pub(reference);
      lock(w, "run.lock", holder(process.pid));
      const r = await pub(w, { skew: true });
      same(r.problems.length, 1);
      assert.match(r.problems[0], /another part of the factory/);
      rmSync(join(w.folder, ".ronkit", "run.lock"));
      clean(await pub(w));
      same(view(ghOf(w)), view(ghOf(reference)));
      same(ghOf(w).changes, ghOf(reference).changes);
    });
    test("missing or damaged data gives a clear problem and changes nothing, and never repeats what the file holds", async () => {
      const LEAK = "do-not-repeat-this";
      const damage = {
        "missing": w => rmSync(join(w.folder, ".ronkit", "run.json")),
        "garbage": w => writeFileSync(join(w.folder, ".ronkit", "run.json"), `${LEAK} {`),
        "half": w => writeFileSync(join(w.folder, ".ronkit", "run.json"), readFileSync(join(w.folder, ".ronkit", "run.json"), "utf8").slice(0, 200)),
        "wrong shape": w => writeFileSync(join(w.folder, ".ronkit", "run.json"), JSON.stringify({ format: 1, leak: LEAK, state: { tasks: LEAK } })),
        "no folder": w => rmSync(join(w.folder, ".ronkit"), { recursive: true }),
        "empty": w => writeFileSync(join(w.folder, ".ronkit", "run.json"), "")
      };
      await Promise.all(Object.entries(damage).map(async ([name, hurt]) => {
        const w = busyWorld();
        hurt(w);
        const r = await pub(w);
        same([r.unread, r.problems.length], [[], 1], name);
        assert.match(r.problems[0], ["missing", "no folder"].includes(name) ? /there is no saved data about a run/ : /the saved data about the run is damaged/, name);
        assert.ok(!JSON.stringify(r).includes(LEAK));
        same(ghOf(w).log, [], name);
      }));
    });
    test("saved data without the milestone, or with the issue missing, is a problem for that part only", async () => {
      const w = busyWorld();
      edit(w, s => { s.issues = s.issues.filter(i => i.number !== 2); });
      const r = await pub(w), s = ghOf(w);
      same(r.problems.length, 1);
      assert.match(r.problems[0], /#2/);
      assert.ok(s.log.length >= 3 && labelsOf(s, 1).includes(NEEDS));
      const w2 = busyWorld({ extra: { milestones: [] } }), r2 = await pub(w2);
      same([r2.problems.length, ghOf(w2).log], [1, []]);
    });

    test("no connection stops everything with one problem, and nothing is sent again by itself", async () => {
      await Promise.all(["failBefore", "failAfter"].flatMap(fault => [1, 3].map(async n => {
        const w = busyWorld({ extra: { faults: { [fault]: n } } }), r = await pub(w);
        same([r.unread, r.problems.length, ghOf(w).changes], [[], 1, n], `${fault} ${n}`);
        assert.match(r.problems[0], /GitHub did not confirm this step/);
        const more = await pub(w);
        clean(more);
      })));
    });
    test("GitHub that cannot be read gives one problem and no change", async () => {
      const w = busyWorld({ extra: { queryFails: true } }), r = await pub(w);
      same([r.problems.length, ghOf(w).log], [1, []]);
    });
    test("a 404 on one task does not hold up the others", async () => {
      const tasks = [at(1, "Building"), at(2, "Building"), at(3, "Building")], gh = Object.fromEntries(tasks.map(t => [t.number, { labels: withStatus(t, "Ready") }]));
      const w = world({ tasks, gh }), r = await pub(w, { hooks: [{ at: 1, job: { remove: [2] } }] }), s = ghOf(w);
      same(r.problems.length, 1);
      assert.match(r.problems[0], /GitHub did not confirm this step: the status of #2/);
      same([labelsOf(s, 1), labelsOf(s, 3)], [[...withStatus(tasks[0], "Building")].sort(), [...withStatus(tasks[2], "Building")].sort()]);
    });
  });

  describe("random milestones", { concurrency: true }, () => {
    const SEEDS = Number(process.env.FACTORY_PUBLISH_SEEDS ?? 48), FIRST = Number(process.env.FACTORY_SEED ?? 1), RUNNERS = Math.min(LIMIT, 8);
    // One process plays many milestones through the real rules, publishing at random points, some of them interrupted.
    const SIMULATOR = join(root, "simulator.mjs");
    writeFileSync(SIMULATOR, `import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const job = JSON.parse(readFileSync(process.argv[2], "utf8")), at = file => import(${JSON.stringify(BASE)} + file);
const [{ advance, newState }, { logEntries }, { recover }, { simulate }, { newRandom }, store, { publish }, { allLabels, setStatus, taskLabels }, { readMarker }, { joinSettings }] = await Promise.all(
  ["engine.mjs", "card.mjs", "recover.mjs", "simulate/milestone.mjs", "simulate/random.mjs", "store.mjs", "publish.mjs", "labels.mjs", "posts.mjs", "settings.mjs"].map(at));
if (job.mode === "one") {
  process.env.FAKE_GH = job.file;
  process.stdout.write(JSON.stringify(publish(job)));
  process.exit();
}
const STANDARD = allLabels(["ui", "api"]).map(l => l.name), personal = { email: "jo@example.com", blocked: [], allowed: [], computerName: "" };
const KINDS = ["failBefore", "failAfter", "killBefore", "killAfter"], lower = s => s.toLowerCase(), out = [];
const STATUS = { Backlog: "status:backlog", Ready: "status:ready", Building: "status:building", Review: "status:review", "Needs you": "status:needs-you" };
const idOf = n => 5000 + n, repo = "jo-example/app";

function runSeed(seed) {
  const dir = join(job.dir, "s" + seed), folder = join(dir, "run"), file = join(dir, "gh.json"), mine = newRandom(seed * 7919 + 13);
  mkdirSync(join(folder, ".ronkit"), { recursive: true });
  process.env.FAKE_GH = file;
  const faults = [], logs = {}, hidden = new Set(), links = new Map(), read = () => JSON.parse(readFileSync(file, "utf8"));
  let ready = false, clock = 1e9, last = null, publishes = 0, count = 0;
  const problem = (why, text) => faults.length < 6 && faults.push("seed " + seed + " " + why + ": " + text);
  const marked = data => "text\\n\\n<!-- factory " + JSON.stringify(data) + " -->";

  function setup(tasks, state) {
    const issues = [{ id: idOf(90), number: 90, title: "Part", body: marked({ kind: "deliverable", key: "D1", load: "abcdef0123456789" }), state: "OPEN", stateReason: null, author: true, labels: [], parent: null, blockedBy: [], milestone: 1, comments: [] },
      ...tasks.map(t => ({ id: idOf(t.number), number: t.number, title: "Step " + t.number, body: marked({ kind: "task", key: "T" + t.number, load: "abcdef0123456789" }), state: "OPEN", stateReason: null, author: true,
        labels: setStatus(taskLabels(t), t), parent: idOf(90), blockedBy: t.blockedBy.map(idOf), milestone: 1, comments: [] }))];
    for (const t of tasks) links.set(t.number, t.blockedBy);
    writeFileSync(file, JSON.stringify({ login: "jo-example", owner: "jo-example", name: "app", pageSize: 100, queryFails: false, labels: STANDARD, milestones: [{ number: 1, title: "M", description: "", state: "OPEN" }],
      issues, next: 300, changes: 0, log: [], stray: [], strayLabels: [], violations: [], faults: {}, expect: { issues: -1, links: -1 }, pulls: tasks.map(t => ({ number: 100 + t.number, comments: [] })) }));
    store.create(folder, state, joinSettings().settings);
    store.update(folder, s => ({ ...s, milestone: 1, logs: {}, pullRequests: Object.fromEntries(tasks.map(t => [t.number, 100 + t.number])), read: {}, cards: {} }));
    ready = true;
  }
  function publishOnce(kind) {
    const g = read();
    g.faults = kind ? { [kind]: g.changes + mine.whole(1, 5) } : {};
    writeFileSync(file, JSON.stringify(g));
    const input = { folder, repo, personal, mode: "one", file };
    let r;
    if (kind?.startsWith("kill")) {
      const f = join(dir, "job" + count++ + ".json");
      writeFileSync(f, JSON.stringify(input));
      const c = spawnSync(process.execPath, [process.argv[1], f], { encoding: "utf8", env: process.env });
      try { r = JSON.parse(c.stdout); } catch { r = null; }
    } else r = publish(input);
    const after = read();
    after.faults = {};
    writeFileSync(file, JSON.stringify(after));
    publishes++;
    return r;
  }
  function verify(state, why) {
    const g = read(), by = n => g.issues.find(i => i.number === n);
    if (g.stray.length || g.strayLabels.length || (g.unclear ?? []).length) problem(why, "stray " + JSON.stringify([g.stray, g.strayLabels, g.unclear]));
    for (const place of [...g.issues, ...g.pulls]) {
      const b = (place.comments ?? []).map(c => c.body);
      if (new Set(b).size !== b.length) problem(why, "a comment twice on #" + place.number);
      for (const text of hidden) if (b.some(x => new RegExp("\\\\b" + text + "\\\\b").test(x))) problem(why, "hidden text shown on #" + place.number);
    }
    const state_of = n => state.tasks.find(t => t.number === n);
    for (const t of state.tasks) {
      const i = by(t.number), own = i.labels.filter(l => /^(status:|stopped$)/i.test(l)).map(lower).sort(), at = "#" + t.number + " (" + t.status + "/" + t.step + ")";
      if (t.status === "Done") {
        const reason = t.step === "merged" ? "COMPLETED" : "NOT_PLANNED";
        if (i.state !== "CLOSED" || i.stateReason !== reason || own.length) problem(why, at + " is " + i.state + " " + i.stateReason + " " + own);
        continue;
      }
      const want = [STATUS[t.status], ...(t.stopped ? ["stopped"] : [])].sort();
      if (i.state !== "OPEN" || JSON.stringify(own) !== JSON.stringify(want)) problem(why, at + " shows " + i.state + " " + own + ", wanted " + want);
      for (const b of links.get(t.number) ?? []) {
        const gone = state_of(b)?.status === "Done" && state_of(b).step === "cancelled" && !t.blockedBy.includes(b);
        if (i.blockedBy.includes(idOf(b)) === gone) problem(why, at + " link to #" + b + " is " + (gone ? "still there" : "gone"));
      }
      const markers = (i.comments ?? []).map(c => readMarker(c.body)).filter(Boolean);
      // Without an entry in the log for this attempt and round, an earlier comment for the same reason is taken as the one.
      const exact = (logs[t.number] ?? []).some(e => e.kind === "needs_you" && e.reason === t.reason && e.attempt === t.attempt && e.round === t.round);
      if (t.status === "Needs you" && !markers.some(m => m.kind === "needs_you" && m.reason === t.reason && (!exact || (m.attempt === t.attempt && m.round === t.round)))) problem(why, at + " has no comment for " + t.reason);
      if (["Building", "Review"].includes(t.status) && !["merge", "verify"].includes(t.step) && !t.stopped && t.attempt > 1 && !markers.some(m => m.kind === "attempt" && m.attempt === t.attempt)) problem(why, at + " has no attempt comment");
    }
    const parent = by(90), all = state.tasks.every(t => t.status === "Done"), anyMerged = state.tasks.some(t => t.step === "merged" && t.status === "Done");
    if (state.tasks.length && (parent.state === "CLOSED") !== all) problem(why, "the parent is " + parent.state + " with all done " + all);
    if (all && state.tasks.length && parent.stateReason !== (anyMerged ? "COMPLETED" : "NOT_PLANNED")) problem(why, "the parent is closed as " + parent.stateReason);
  }
  function check(state, why) {
    store.update(folder, s => ({ ...s, state, logs: structuredClone(logs) }));
    if (mine.chance(0.35)) publishOnce(mine.pick(KINDS));
    for (let i = 0; i < 8; i++) {
      const r = publishOnce(null);
      if (!r) return problem(why, "no answer");
      if (r.problems.length) return problem(why, r.problems.join("; "));
      if (!r.unread.length) return verify(state, why);
      const said = Object.fromEntries(r.unread.map(u => [u.id, mine.chance(0.2) ? "hidden" : "clean"]));
      for (const u of r.unread) if (said[u.id] === "hidden") hidden.add(u.text);
      store.update(folder, s => ({ ...s, read: { ...s.read, ...said } }));
    }
    problem(why, "texts kept coming");
  }
  const rules = {
    recover,
    newState(tasks) {
      const r = newState(tasks);
      if (!ready && r.state) setup(tasks, r.state);
      return r;
    },
    advance(state, event, context) {
      const result = advance(state, event, context);
      // The saved data of a task that was lost is gone with its log.
      if (event.kind === "recovered") for (const { number } of event.tasks) if (!state.tasks.some(t => t.number === number)) delete logs[number];
      if (result.state !== state) {
        clock += 300000;
        for (const { task, entry } of logEntries(state, structuredClone(event), result.state, context.settings, { at: clock, startedAt: clock - 180000, model: "m" })) (logs[task] ??= []).push(entry);
      }
      last = result.state;
      if (ready && result.state.tasks.length && publishes < 14 && !faults.length && mine.chance(0.04)) check(result.state, "after " + event.kind);
      return result;
    }
  };
  simulate(seed, rules);
  if (ready && last.tasks.length && !faults.length) check(last, "at the end");
  out.push({ seed, faults, publishes });
}
for (const seed of job.seeds) runSeed(seed);
process.stdout.write(JSON.stringify(out));
`);
    test("simulated milestones are put right on GitHub at every point, also after interruptions", async () => {
      const seeds = Array.from({ length: SEEDS }, (_, i) => FIRST + i), dir = join(root, "sim");
      mkdirSync(dir);
      const results = await Promise.all(Array.from({ length: RUNNERS }, async (_, k) => {
        await slot();
        try {
          const mine = seeds.filter((_, i) => i % RUNNERS === k), file = join(dir, `job-${k}.json`);
          writeFileSync(file, JSON.stringify({ seeds: mine, dir }));
          return await new Promise(resolve => {
            const child = spawn(process.execPath, [SIMULATOR, file], { env: { ...process.env, PATH: PATHS.plain } });
            let out = "", err = "";
            child.stdout.on("data", c => out += c);
            child.stderr.on("data", c => err += c);
            child.on("close", status => { try { resolve(JSON.parse(out)); } catch { resolve([{ seed: mine, faults: [`the simulator ended with ${status}: ${err.slice(0, 800)}`] }]); } });
          });
        } finally {
          free();
        }
      }));
      const all = results.flat(), faults = all.flatMap(r => r.faults);
      assert.equal(faults.length, 0, `repeat one with FACTORY_SEED=<seed> FACTORY_PUBLISH_SEEDS=1\n${faults.slice(0, 8).join("\n")}`);
      assert.equal(all.length, SEEDS);
      assert.ok(all.reduce((sum, r) => sum + r.publishes, 0) > SEEDS * 3, "publishes were made");
    });
  });

  describe("the lock for publishing", { concurrency: true }, () => {
    const folderOf = () => world({ tasks: [at(1, "Ready")] }).folder;
    const names = folder => readdirSync(join(folder, ".ronkit")).sort();
    const deadHolder = () => JSON.stringify({ id: randomUUID(), pid: spawnSync(process.execPath, ["-e", ""]).pid, at: Date.now() });
    const liveHolder = () => JSON.stringify({ id: randomUUID(), pid: process.pid, at: Date.now() });
    test("it gives what the work gives, frees the lock, also when the work throws, and does not hold up run.json", () => {
      const folder = folderOf();
      same(oneAtATime(folder, 5, () => "done"), "done");
      same(names(folder), ["run.json"]);
      assert.throws(() => oneAtATime(folder, 5, () => { throw new Error("boom"); }), /boom/);
      same(names(folder), ["run.json"]);
      same(oneAtATime(folder, 5, () => update(folder, s => ({ ...s, extra: 1 })).saved.extra), 1);
    });
    test("a live holder gives busy after the time asked, a dead one is taken over", () => {
      const folder = folderOf(), lock = join(folder, ".ronkit", "publish.lock");
      writeFileSync(lock, liveHolder());
      const from = Date.now();
      same(oneAtATime(folder, 0.3, () => "no"), { problem: "busy" });
      assert.ok(Date.now() - from >= 250 && Date.now() - from < 5000);
      assert.ok(existsSync(lock), "the lock of somebody else stays");
      writeFileSync(lock, deadHolder());
      same(oneAtATime(folder, 5, () => "yes"), "yes");
      same(names(folder), ["run.json"]);
    });
    test("it is not the lock of run.json", () => {
      const folder = folderOf();
      writeFileSync(join(folder, ".ronkit", "run.lock"), liveHolder());
      same(oneAtATime(folder, 5, () => "yes"), "yes");
      rmSync(join(folder, ".ronkit", "run.lock"));
      writeFileSync(join(folder, ".ronkit", "publish.lock"), liveHolder());
      same(update(folder, s => ({ ...s, extra: 2 })).saved.extra, 2);
    });
    test("starting a run clears what a killed publish left, and only from dead processes", () => {
      const folder = folderOf(), top = join(folder, ".ronkit"), id = randomUUID();
      writeFileSync(join(top, `publish.lock.${id}`), deadHolder());
      writeFileSync(join(top, `publish.lock-${id}`), deadHolder());
      writeFileSync(join(top, "publish.lock"), deadHolder());
      writeFileSync(join(top, `publish.lock.${randomUUID()}`), liveHolder());
      assert.ok(beginRun(folder, { session: "a", pid: process.pid }, SETTINGS).saved);
      const left = names(folder);
      same(left.length, 3, left.join());
      assert.ok(left.includes("publish.lock") && left.includes("run.json") && left.some(n => /^publish\.lock\.[0-9a-f-]{36}$/.test(n) && !n.endsWith(id)));
    });
  });
});
