import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, describe, test } from "node:test";
import { checkDraft } from "./draft.mjs";
import { preparePosts } from "./create.mjs";
import { allLabels } from "./labels.mjs";
import { readMarker } from "./posts.mjs";
import { joinSettings } from "./settings.mjs";

const root = mkdtempSync(join(realpathSync(tmpdir()), "create-test-"));
after(() => rmSync(root, { recursive: true, force: true }));
writeFileSync(join(root, "gitconfig"), "");
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: join(root, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", HOME: join(root, "nohome"), GIT_CEILING_DIRECTORIES: root
});
for (const name of Object.keys(process.env))
  if (/^(GIT_AUTHOR_|GIT_COMMITTER_|GIT_DIR$|GIT_WORK_TREE$|GIT_INDEX_FILE$|EMAIL$|GH_|GITHUB_TOKEN$|FAKE_GH$)/.test(name)) delete process.env[name];

// A pretend `gh` that acts like GitHub as measured: replies with a head and JSON, exit code 1 on errors, no duplicate check
// for issues, unknown labels on an issue are made silently. Its memory is the JSON file named by FAKE_GH.
// `faults` maps a fault to the number of the change request it hits. Every change is checked for a Ready task while
// something is missing, and the numbers where that happened are kept in `violations`.
mkdirSync(join(root, "bin"));
writeFileSync(join(root, "bin", "gh"), `#!/usr/bin/env node
const fs = require("node:fs");
const file = process.env.FAKE_GH;
let stdin = "";
try { stdin = fs.readFileSync(0, "utf8"); } catch {}
const argv = process.argv.slice(2), at = argv.indexOf("--method");
const method = argv[at + 1], path = argv[at + 2];
const s = JSON.parse(fs.readFileSync(file, "utf8"));
const save = () => fs.writeFileSync(file, JSON.stringify(s));
const send = (status, body, code = 0) => {
  process.stdout.write("HTTP/2.0 " + status + "\\r\\nX-Oauth-Scopes: gist, repo\\r\\n\\r\\n" + JSON.stringify(body));
  process.exitCode = code;
};
const low = text => text.toLowerCase();
const page = (list, map, after) => {
  const from = Number(after ?? 0), to = from + s.pageSize;
  return { pageInfo: { hasNextPage: to < list.length, endCursor: String(to) }, nodes: list.slice(from, to).map(map) };
};
const node = i => ({
  fullDatabaseId: String(i.id), number: i.number, title: i.title, body: i.body, state: i.state, stateReason: i.stateReason, viewerDidAuthor: i.author,
  parent: i.parent ? { fullDatabaseId: String(i.parent) } : null, labels: { nodes: i.labels.map(name => ({ name })) },
  blockedBy: { totalCount: i.blockedBy.length, nodes: i.blockedBy.slice(0, 50).map(id => ({ fullDatabaseId: String(id) })) }
});
if (path === "graphql") {
  const { query, variables } = JSON.parse(stdin);
  if (query.includes("viewer {")) send("200 OK", { data: { viewer: { login: s.login }, repository: { nameWithOwner: s.owner + "/" + s.name, owner: { login: s.owner } } } });
  else if (s.queryFails && (s.queryFails === true || s.queryFails--)) { save(); send("502 Bad Gateway", { message: "Bad gateway" }, 1); }
  else {
    const found = s.milestones.find(m => m.number === variables.number);
    const repository = query.includes("milestone(number")
      ? { milestone: found ? { issues: page(s.issues.filter(i => i.milestone === found.number).sort((a, b) => a.number - b.number), node, variables.after) } : null }
      : query.includes("milestones(") ? { milestones: page(s.milestones, m => m, variables.after) } : { labels: page(s.labels, name => ({ name }), variables.after) };
    send("200 OK", { data: { repository } });
  }
  process.exit();
}
const n = ++s.changes, prefix = "repos/" + s.owner + "/" + s.name + "/", rest = path.startsWith(prefix) ? path.slice(prefix.length) : path;
const body = stdin ? JSON.parse(stdin) : undefined;
s.log.push({ n, method, path: rest, body });
const fault = name => s.faults[name] === n;
const crash = kill => { save(); if (kill) process.kill(process.ppid, "SIGKILL"); process.exit(1); };
if (fault("failBefore") || fault("killBefore")) crash(fault("killBefore"));
const named = name => s.labels.find(l => low(l) === low(name)) ?? (s.strayLabels.push(name), s.labels.push(name), name);
const byNumber = number => s.issues.find(i => i.number === Number(number));
const invalid = code => ["422 Unprocessable Entity", { errors: [{ code }] }];
const route = () => {
  let m;
  if (method === "POST" && rest === "labels") {
    if (s.labels.some(l => low(l) === low(body.name))) return invalid("already_exists");
    s.labels.push(body.name);
    return ["201 Created", body];
  }
  if (method === "POST" && rest === "milestones") {
    if (s.milestones.some(x => x.title === body.title)) return invalid("already_exists");
    const made = { number: s.milestones.length + 1, title: body.title, description: body.description, state: "OPEN" };
    s.milestones.push(made);
    return ["201 Created", made];
  }
  if (method === "POST" && rest === "issues") {
    if (!s.milestones.some(x => x.number === body.milestone) || (body.parent_issue_id && !s.issues.some(i => i.id === body.parent_issue_id))) return invalid("invalid");
    const number = s.next++;
    const made = { id: 3000000000 + number * 97, number, title: body.title, body: body.body, state: "OPEN", stateReason: null, author: true,
      labels: (body.labels ?? []).map(named), parent: body.parent_issue_id ?? null, blockedBy: [], milestone: body.milestone };
    s.issues.push(made);
    return ["201 Created", { id: made.id, number }];
  }
  if (method === "POST" && (m = rest.match(/^issues\\/(\\d+)\\/dependencies\\/blocked_by$/))) {
    const issue = byNumber(m[1]);
    if (!issue || !s.issues.some(i => i.id === body.issue_id)) return invalid("invalid");
    if (issue.blockedBy.includes(body.issue_id)) return invalid("already_exists");
    issue.blockedBy.push(body.issue_id);
    return ["201 Created", {}];
  }
  if (method === "PUT" && (m = rest.match(/^issues\\/(\\d+)\\/labels$/)) && byNumber(m[1])) {
    byNumber(m[1]).labels = body.labels.map(named);
    return ["200 OK", body.labels.map(name => ({ name }))];
  }
  s.stray.push(method + " " + path);
  return ["404 Not Found", { message: "Not Found" }];
};
const [status, reply] = route();
// Somebody else changes GitHub in the meantime.
if (fault("vanishAt")) s.issues.pop();
if (fault("doubleAt")) s.issues.push({ ...s.issues.at(-1), id: 1, number: s.next++ });
const open = s.issues.filter(i => i.state === "OPEN" && i.author);
const links = open.reduce((sum, i) => sum + i.blockedBy.length, 0);
if (open.some(i => i.labels.some(l => low(l) === "status:ready")) && (open.length !== s.expect.issues || links !== s.expect.links)) s.violations.push(n);
if (fault("failAfter") || fault("killAfter")) crash(fault("killAfter"));
save();
send(status, reply, status.startsWith("2") ? 0 : 1);
`);
chmodSync(join(root, "bin", "gh"), 0o755);
process.env.PATH = `${join(root, "bin")}${delimiter}${process.env.PATH}`;

const RUNNER = join(root, "runner.mjs");
writeFileSync(RUNNER, `import { readFileSync } from "node:fs";
const { createIssues } = await import(${JSON.stringify(new URL("./create.mjs", import.meta.url).href)});
process.stdout.write(JSON.stringify(createIssues(JSON.parse(readFileSync(process.argv[2], "utf8")))));
`);

const OWNER = "jo-example", EMAIL = "jo@example.com", REPO = `${OWNER}/app`, BLOCKED = "Zorbo", LOAD = "abcdef0123456789", OTHER_LOAD = "0123456789abcdef";
const PERSONAL = { email: EMAIL, blocked: [BLOCKED], allowed: [], computerName: "" };
const SETTINGS = joinSettings().settings;
const STANDARD = allLabels(["core"]).map(({ name }) => name);
const fake = (...parts) => parts.join("");
const sh = (cwd, ...args) => assert.equal(spawnSync("git", args, { cwd }).status, 0, `git ${args.join(" ")}`);
const TEMPLATE = join(root, "template");
mkdirSync(TEMPLATE);
sh(TEMPLATE, "init", "-q", "-b", "main");
sh(TEMPLATE, "remote", "add", "origin", `https://github.com/${REPO}.git`);
sh(TEMPLATE, "config", "user.email", EMAIL);
sh(TEMPLATE, "config", "user.name", "Jo Example");

const task = (key, deliverable, over = {}, ...blockers) => ({
  key, deliverable, title: `Step ${key}`, about: `What ${key} does`, type: "feature", size: "S", risk: "low", areas: ["core"], lines: 50,
  files: [`src/${key.toLowerCase()}.js`], follow: [`src/old-${key.toLowerCase()}.js`], doneWhen: [`${key} works`], proveIt: "run the tests",
  notIncluded: [`${key} extras`], decisions: [`${key} decision`], blockedBy: blockers.map(b => ({ task: b, reason: "needs it" })), ...over
});
const checked = checkDraft({
  milestone: { title: "Sign in", goal: "People can sign in" },
  deliverables: [{ key: "D1", title: "The form", about: "A form" }, { key: "D2", title: "The check", about: "A check" }],
  tasks: [task("T1", "D1", { areas: ["core", "brandnew"] }), task("T2", "D1", {}, "T1"), task("T3", "D2", {}, "T1"), task("T4", "D2", {}, "T2", "T3")],
  questions: []
}, SETTINGS, []);
assert.equal(checked.problems, undefined);
const DRAFT = checked.draft, KEYS = ["D1", "D2", "T1", "T2", "T3", "T4"];
const approve = (draft, load = LOAD, repo = REPO) => {
  const fingerprint = preparePosts(draft, load, repo).fingerprint;
  return { script: fingerprint, reader: fingerprint, owner: fingerprint };
};

let count = 0, busy = 0;
const waiting = [], LIMIT = availableParallelism();
const slot = async () => busy >= LIMIT ? await new Promise(resolve => waiting.push(resolve)) : busy++;
const free = () => { const next = waiting.shift(); if (next) next(); else busy--; };

const blank = (labels = []) => ({
  login: OWNER, owner: OWNER, name: "app", pageSize: 100, queryFails: false, labels: [...labels], milestones: [], issues: [], next: 5, changes: 0, log: [],
  stray: [], strayLabels: [], violations: [], faults: {}, expect: { issues: KEYS.length, links: 4 }
});
function world({ state = blank(), ignored = true } = {}) {
  const dir = join(root, `world-${count++}`), w = { dir, home: join(dir, "home"), repo: join(dir, "repo"), gh: join(dir, "gh.json") };
  mkdirSync(w.home, { recursive: true });
  cpSync(TEMPLATE, w.repo, { recursive: true });
  if (ignored) writeFileSync(join(w.repo, ".git", "info", "exclude"), ".ronkit/\n");
  writeFileSync(w.gh, JSON.stringify(state));
  return w;
}
const read = w => JSON.parse(readFileSync(w.gh, "utf8"));
const edit = (w, change) => { const s = read(w); change(s); writeFileSync(w.gh, JSON.stringify(s)); };

// Runs createIssues in its own process, because it is synchronous.
async function exec(w, over = {}) {
  await slot();
  try {
    const input = { cwd: w.repo, draft: DRAFT, load: LOAD, personal: PERSONAL, ...over };
    input.approval ??= approve(input.draft, input.load);
    const file = join(w.dir, `in-${count++}.json`);
    writeFileSync(file, JSON.stringify(input));
    return await new Promise(resolve => {
      const child = spawn(process.execPath, [RUNNER, file], { env: { ...process.env, HOME: w.home, FAKE_GH: w.gh } });
      let out = "";
      child.stdout.on("data", chunk => out += chunk);
      child.on("close", (status, signal) => {
        let result = null;
        try { result = JSON.parse(out); } catch {}
        resolve({ status, signal, result });
      });
    });
  } finally {
    free();
  }
}

const keyOf = issue => readMarker(issue.body)?.key;
const view = s => {
  const keys = new Map(s.issues.map(i => [i.id, keyOf(i)]));
  return {
    labels: s.labels.map(l => l.toLowerCase()).sort(), milestones: s.milestones, keys: s.issues.map(keyOf).sort(),
    issues: Object.fromEntries(s.issues.map(i => [keyOf(i), { ...i, id: 0, number: 0, labels: [...i.labels].sort(), parent: keys.get(i.parent) ?? null,
      blockedBy: i.blockedBy.map(id => keys.get(id)).sort() }]))
  };
};
const issueOf = (s, key) => s.issues.find(i => keyOf(i) === key && i.state === "OPEN" && i.author);
const statusOf = (s, key) => issueOf(s, key).labels.filter(l => l.startsWith("status:")).join();
const noStrays = s => assert.deepEqual([s.stray, s.strayLabels, s.violations], [[], [], []]);
const done = r => assert.equal(r.result?.problems, undefined, `${r.signal} ${r.result?.problems?.join("; ")}`);

const clean = async (labels, over) => {
  const w = world({ state: blank(labels) }), r = await exec(w, over);
  done(r);
  return { w, r, s: read(w) };
};
let baseState;
const base = () => baseState ??= clean().then(({ s }) => s);
// A world that holds the finished creation, changed by `change`.
const fromBase = async change => {
  const s = structuredClone(await base());
  Object.assign(s, { changes: 0, log: [] });
  change?.(s);
  return world({ state: s });
};
const backlog = s => s.issues.filter(i => i.labels.some(l => l === "status:ready")).forEach(i => i.labels = i.labels.map(l => l === "status:ready" ? "status:backlog" : l));
const foreign = (s, over = {}) => {
  const number = s.next++;
  s.issues.push({ id: 3000000000 + number * 97, number, title: "Other", state: "OPEN", stateReason: null, author: true, labels: ["status:backlog"], parent: null, blockedBy: [],
    milestone: 1, body: `Text\n\n<!-- factory ${JSON.stringify({ kind: "task", key: "T1", load: OTHER_LOAD })} -->`, ...over });
  return s.issues.at(-1);
};
const refused = async (w, over) => {
  const r = await exec(w, over);
  assert.ok(r.result?.problems?.length, `no problem: ${JSON.stringify(r.result)}`);
  assert.equal(read(w).changes, 0);
  return r.result.problems;
};

test("a full creation sets everything, and Ready comes last", async () => {
  const { s, r } = await clean();
  assert.deepEqual(Object.keys(r.result.issues), KEYS);
  assert.equal(r.result.milestone, 1);
  assert.deepEqual(r.result.issues, Object.fromEntries(KEYS.map(k => [k, issueOf(s, k).number])));
  assert.deepEqual([s.milestones[0].title, s.milestones[0].description], ["Sign in", "People can sign in"]);
  assert.ok(s.labels.includes("area:brandnew") && allLabels(["core"]).every(({ name }) => s.labels.includes(name)));
  const parents = { T1: "D1", T2: "D1", T3: "D2", T4: "D2" }, id = k => issueOf(s, k).id;
  for (const [k, p] of Object.entries(parents)) assert.equal(issueOf(s, k).parent, id(p), k);
  for (const k of ["D1", "D2"]) assert.equal(issueOf(s, k).parent, null);
  const waits = { D1: [], D2: [], T1: [], T2: ["T1"], T3: ["T1"], T4: ["T2", "T3"] };
  for (const [k, list] of Object.entries(waits)) assert.deepEqual(issueOf(s, k).blockedBy.sort(), list.map(id).sort(), k);
  for (const k of ["T1", "T2", "T3", "T4"]) {
    const t = DRAFT.tasks.find(x => x.key === k);
    assert.deepEqual(issueOf(s, k).labels.sort(), [`type:${t.type}`, ...t.areas.map(a => `area:${a}`), `size:${t.size}`, `risk:${t.risk}`, "status:ready"].sort());
  }
  const creates = s.log.filter(x => x.method === "POST" && /^issues/.test(x.path)), tasks = creates.filter(x => x.body?.parent_issue_id);
  assert.equal(tasks.length, 4);
  assert.ok(tasks.every(x => x.body.labels.includes("status:backlog") && !x.body.labels.includes("status:ready") && x.body.milestone === 1));
  const ready = s.log.map((x, i) => x.method === "PUT" ? i : -1).filter(i => i >= 0), last = s.log.findLastIndex(x => x.method === "POST" && /^issues/.test(x.path));
  assert.equal(ready.length, 4);
  assert.ok(Math.min(...ready) > last);
  noStrays(s);
});

test("running again changes nothing", async () => {
  const w = await fromBase();
  const r = await exec(w);
  done(r);
  assert.equal(read(w).changes, 0);
  assert.deepEqual(r.result.issues, Object.fromEntries(KEYS.map(k => [k, issueOf(read(w), k).number])));
});

describe("interrupted creation", () => {
  let reference, total = 0, cases = 0;
  const FAULTS = ["failBefore", "failAfter", "killBefore", "killAfter"];
  test("every change request, with every kind of fault, ends as a clean run does", async () => {
    const first = await clean(STANDARD);
    reference = view(first.s);
    total = first.s.log.length;
    assert.ok(total > 10);
    const all = FAULTS.flatMap(fault => Array.from({ length: total }, (_, i) => [fault, i + 1]));
    await Promise.all(all.map(async ([fault, n]) => {
      const w = world({ state: { ...blank(STANDARD), faults: { [fault]: n } } }), name = `${fault} at ${n}`;
      const hit = await exec(w);
      cases++;
      if (fault.startsWith("kill")) assert.equal(hit.signal, "SIGKILL", name);
      const s = read(w), ready = s.issues.some(i => statusOf(s, keyOf(i)) === "status:ready");
      assert.ok(!ready || (s.issues.length === s.expect.issues && s.issues.flatMap(i => i.blockedBy).length === s.expect.links), `${name}: Ready while something is missing`);
      // A lost reply is looked up, and a change that was not made is never sent again by itself.
      if (fault === "failAfter") done(hit);
      if (fault === "failBefore") assert.deepEqual([hit.result.problems.length, s.changes], [1, n], name);
      let last = hit;
      for (let again = 0; again < 2 && (!last.result || last.result.problems); again++) last = await exec(w);
      done(last);
      const end = read(w);
      assert.deepEqual(view(end), reference, name);
      assert.deepEqual(last.result.issues, Object.fromEntries(KEYS.map(k => [k, issueOf(end, k).number])), name);
      noStrays(end);
    }));
    assert.equal(cases, 4 * total);
  });
});

for (const [fault, reason] of [["vanishAt", /does not show everything yet, so nothing is Ready/], ["doubleAt", /T4 is there more than once/]])
  test(`nothing is Ready when GitHub changed during the creation: ${fault}`, async () => {
    const lastStep = (await base()).log.findLastIndex(x => x.method === "POST") + 1;
    const w = world({ state: { ...blank(), faults: { [fault]: lastStep } } }), r = await exec(w);
    assert.match(r.result.problems.join(), reason);
    assert.ok(read(w).log.every(x => x.method !== "PUT"));
  });

describe("approvals and fingerprints", () => {
  const SAME = preparePosts(DRAFT, LOAD, REPO).fingerprint;
  const set = (path, value) => {
    const copy = structuredClone(DRAFT);
    path.slice(0, -1).reduce((o, k) => o[k], copy)[path.at(-1)] = value;
    return copy;
  };
  const FIELDS = [
    [["milestone", "title"], "Sign out"], [["milestone", "goal"], "People can sign out"], [["deliverables", 0, "title"], "Another form"],
    [["deliverables", 0, "about"], "Another form text"], [["tasks", 0, "title"], "Another step"], [["tasks", 0, "about"], "Does more"], [["tasks", 0, "type"], "bug"],
    [["tasks", 0, "areas"], ["core", "other"]], [["tasks", 0, "size"], "M"], [["tasks", 0, "risk"], "high"], [["tasks", 0, "files"], ["src/other.js"]],
    [["tasks", 0, "follow"], ["src/new-style.js"]], [["tasks", 0, "doneWhen"], ["it also works"]], [["tasks", 0, "proveIt"], "run more tests"],
    [["tasks", 0, "notIncluded"], ["something else"]], [["tasks", 0, "decisions"], ["another decision"]],
    [["tasks", 3, "blockedBy"], [{ task: "T1", reason: "needs it" }, { task: "T3", reason: "needs it" }]], [["tasks", 1, "deliverable"], "D2"]
  ];
  test("the fingerprint changes with every field that is posted, and with the load and the repo", () => {
    assert.equal(preparePosts(structuredClone(DRAFT), LOAD, REPO).fingerprint, SAME);
    const prints = FIELDS.map(([path, value]) => preparePosts(set(path, value), LOAD, REPO).fingerprint);
    for (const [i, print] of prints.entries()) assert.notEqual(print, SAME, FIELDS[i][0].join("."));
    assert.equal(new Set([...prints, SAME, preparePosts(DRAFT, OTHER_LOAD, REPO).fingerprint, preparePosts(DRAFT, LOAD, `${OWNER}/other`).fingerprint]).size, FIELDS.length + 3);
  });
  test("an approval that is missing or stale is refused without any change", async () => {
    const w = world();
    const cases = ["script", "reader", "owner"].flatMap(name => [undefined, "0".repeat(64), approve(set(["tasks", 0, "about"], "Does more"))[name]].map(value => ({ ...approve(DRAFT), [name]: value })));
    const results = await Promise.all([...cases, undefined, {}].map(approval => exec(w, { approval: approval ?? {} })));
    assert.ok(results.every(r => r.result.problems.every(p => p.endsWith("exactly these texts"))));
    assert.equal(read(w).changes, 0);
  });
});

describe("what is scanned", () => {
  const MAIL = "sam@acme-corp.net", TOKEN = fake("gh", "p_", "a1".repeat(18));
  const PLACES = [["milestone", "title"], ["milestone", "goal"], ["deliverables", 0, "title"], ["deliverables", 0, "about"], ["tasks", 1, "title"], ["tasks", 1, "about"],
    ["tasks", 1, "doneWhen", 0], ["tasks", 1, "proveIt"], ["tasks", 1, "follow", 0], ["tasks", 1, "decisions", 0], ["tasks", 1, "notIncluded", 0], ["tasks", 1, "files", 0], ["tasks", 1, "areas", 0]];
  test("a private value in any place is refused, though the approvals match, and is never shown", async () => {
    const w = world();
    await Promise.all(PLACES.flatMap(place => [MAIL, BLOCKED, EMAIL, TOKEN].map(async value => {
      const draft = structuredClone(DRAFT);
      place.slice(0, -1).reduce((o, k) => o[k], draft)[place.at(-1)] = `see ${value} here`;
      const r = await exec(w, { draft });
      assert.match(r.result.problems?.[0] ?? "", /, line \d+: /, `${place} ${value}`);
      assert.ok(r.result.problems.every(p => !p.toLowerCase().includes(value.toLowerCase())), `${place} shows its value`);
    })));
    assert.equal(read(w).changes, 0);
  });
  test("an owner's label with a blocked word on an existing Backlog issue stops the move to Ready", async () => {
    const w = await fromBase(s => { backlog(s); issueOf(s, "T1").labels.push(`${BLOCKED}-note`); s.labels.push(`${BLOCKED}-note`); });
    const r = await exec(w);
    assert.ok(r.result.problems.some(p => /blocked word/.test(p)));
    assert.equal(read(w).log.filter(x => x.method === "PUT").length, 0);
  });
  test("create.mjs has exactly one call of github(", () => {
    assert.equal(readFileSync(new URL("./create.mjs", import.meta.url), "utf8").match(/(?<![\w.])github\(/g).length, 1);
  });
});

describe("wrong place", () => {
  const CASES = [
    ["wrong commit email", {}, w => sh(w.repo, "config", "user.email", "other@example.com")],
    ["not the owner", {}, w => edit(w, s => { s.login = "someone-else"; })],
    ["empty email", { personal: { ...PERSONAL, email: "" } }],
    ["not ignored", {}, undefined, false]
  ];
  for (const [name, over, change, ignored] of CASES) test(name, async () => {
    const w = world({ ignored: ignored ?? true });
    change?.(w);
    await refused(w, over);
  });
});

describe("states found on GitHub", () => {
  const dup = (s, key, over = {}) => { const copy = structuredClone(issueOf(s, key)); copy.number = s.next++; copy.id = 3000000000 + copy.number * 97; s.issues.push(Object.assign(copy, over)); };
  const REFUSED = {
    "milestone closed": [/the milestone is closed/, s => { s.milestones[0].state = "CLOSED"; }],
    "another description": [/another text/, s => { s.milestones[0].description = "Other goal"; }],
    "title with other capitals": [/another text/, s => { s.milestones[0].title = "SIGN IN"; }],
    "open issues of another load": [/another load/, s => foreign(s)],
    "completed closed issue of another load": [/another load/, s => foreign(s, { state: "CLOSED", stateReason: "COMPLETED", labels: [] })],
    "duplicate open issues with one marker": [/T2 is there more than once/, s => dup(s, "T2")],
    "task issue closed": [/T2 was closed/, s => Object.assign(issueOf(s, "T2"), { state: "CLOSED", stateReason: "COMPLETED", labels: [] })],
    "edited title": [/T2 .*another title/, s => { issueOf(s, "T2").title += " (edited)"; }],
    "edited body": [/T2 .*another text/, s => { issueOf(s, "T2").body = `Changed\n\n${issueOf(s, "T2").body}`; }],
    "missing label": [/T1 .*other labels/, s => { issueOf(s, "T1").labels = issueOf(s, "T1").labels.filter(l => l !== "type:feature"); }],
    "two statuses": [/T1 .*more than one status/, s => issueOf(s, "T1").labels.push("status:backlog")],
    "no status": [/T1 .*no status/, s => { issueOf(s, "T1").labels = issueOf(s, "T1").labels.filter(l => l !== "status:ready"); }],
    "other parent": [/T1 .*another parent/, s => { issueOf(s, "T1").parent = issueOf(s, "D2").id; }],
    "extra blocked by link": [/T1 .*other "blocked by" links/, s => issueOf(s, "T1").blockedBy.push(issueOf(s, "T3").id)],
    "an open issue with a task's title but no marker": [/has the title of T3/, s => { s.issues = s.issues.filter(i => keyOf(i) !== "T3"); foreign(s, { title: "Step T3", body: "Mine" }); }],
    "something missing while another task is already Ready": [/already left the backlog: T1, T2, T3/, s => { s.issues = s.issues.filter(i => keyOf(i) !== "T4"); }]
  };
  for (const [name, [reason, change]] of Object.entries(REFUSED)) test(`refused: ${name}`, async () => {
    assert.match((await refused(await fromBase(change))).join("\n"), reason);
  });

  const ACCEPTED = {
    "other load's issues closed as not planned": [s => foreign(s, { state: "CLOSED", stateReason: "NOT_PLANNED", labels: [] }), () => {}],
    "a marker not written by the viewer is ignored": [s => { foreign(s, { author: false }); foreign(s, { author: false, body: issueOf(s, "T2").body }); }, () => {}],
    "one duplicate closed while the other stays open": [s => dup(s, "T2", { state: "CLOSED", stateReason: "NOT_PLANNED", labels: [] }), () => {}],
    "hand-added labels are kept": [s => { issueOf(s, "T1").labels.push("owner-note"); s.labels.push("owner-note"); }, s => assert.ok(issueOf(s, "T1").labels.includes("owner-note"))],
    "another milestone whose title has other capitals": [s => s.milestones.unshift({ number: 9, title: "SIGN IN", description: "", state: "OPEN" }), () => {}],
    "stopped is kept": [s => { issueOf(s, "T1").labels.push("stopped"); s.labels.push("stopped"); }, s => assert.ok(issueOf(s, "T1").labels.includes("stopped"))],
    "a Building task stays Building": [s => { issueOf(s, "T2").labels = issueOf(s, "T2").labels.map(l => l === "status:backlog" ? "status:building" : l); },
      s => assert.deepEqual(["T1", "T2", "T3", "T4"].map(k => statusOf(s, k)), ["status:ready", "status:building", "status:ready", "status:ready"])]
  };
  for (const [name, [change, check]] of Object.entries(ACCEPTED)) test(`accepted: ${name}`, async () => {
    const w = await fromBase(s => { backlog(s); change(s); });
    const r = await exec(w), s = read(w);
    done(r);
    check(s);
    assert.equal(s.log.filter(x => x.method === "PUT").length, statusOf(s, "T2") === "status:building" ? 3 : 4);
    assert.ok(s.log.every(x => x.method === "PUT"));
    noStrays(s);
  });

  test("labels that exist with other capitals are not created again", async () => {
    const w = world({ state: blank(allLabels(["core", "brandnew"]).map(({ name }) => name.toUpperCase())) });
    done(await exec(w));
    const s = read(w);
    assert.deepEqual(s.log.filter(x => x.path === "labels"), []);
    assert.equal(s.labels.length, allLabels(["core", "brandnew"]).length);
    noStrays(s);
  });
});

describe("paging and failures", () => {
  test("more than one page of labels, milestones and issues", async () => {
    const state = { ...blank(), pageSize: 2 };
    state.milestones = ["A", "B", "C"].map((title, i) => ({ number: i + 1, title, description: "", state: "OPEN" }));
    const w = world({ state }), r = await exec(w);
    done(r);
    const s = read(w);
    assert.equal(s.milestones[3].title, "Sign in");
    assert.equal(s.issues.length, KEYS.length);
    noStrays(s);
    const changes = s.changes;
    done(await exec(w));
    assert.equal(read(w).changes, changes);
  });
  test("GitHub failing to list gives a problem and no change", async () => {
    await refused(world({ state: { ...blank(), queryFails: true } }));
    await refused(await fromBase(s => { s.queryFails = true; }));
  });
});

test("one failed read is tried again", async () => {
  const w = world({ state: { ...blank(), queryFails: 1 } });
  done(await exec(w));
  noStrays(read(w));
});

describe("limits", () => {
  test("more than 100 tasks in a deliverable, or 50 blockers on a task, are refused", () => {
    const many = structuredClone(DRAFT);
    many.tasks = Array.from({ length: 101 }, (_, i) => task(`T${i + 1}`, "D1"));
    assert.match(preparePosts(many, LOAD, REPO).problems.join(), /D1 has too many tasks/);
    many.tasks.pop();
    assert.equal(preparePosts(many, LOAD, REPO).problems, undefined);
    const blocked = structuredClone(DRAFT);
    blocked.tasks = Array.from({ length: 52 }, (_, i) => task(`T${i + 1}`, "D1", {}, ...(i === 51 ? Array.from({ length: 51 }, (_, j) => `T${j + 1}`) : [])));
    assert.match(preparePosts(blocked, LOAD, REPO).problems.join(), /T52 waits for too many/);
    blocked.tasks[51].blockedBy.pop();
    assert.equal(preparePosts(blocked, LOAD, REPO).problems, undefined);
  });
});
