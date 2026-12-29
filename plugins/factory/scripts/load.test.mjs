import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { allLabels } from "./labels.mjs";
import { PRETEND_GH } from "./simulate/github.mjs";

const root = mkdtempSync(join(realpathSync(tmpdir()), "load-test-"));
after(() => rmSync(root, { recursive: true, force: true }));
writeFileSync(join(root, "gitconfig"), "");
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: join(root, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", HOME: join(root, "nohome"), GIT_CEILING_DIRECTORIES: root
});
for (const name of Object.keys(process.env))
  if (/^(GIT_AUTHOR_|GIT_COMMITTER_|GIT_DIR$|GIT_WORK_TREE$|GIT_INDEX_FILE$|EMAIL$|GH_|GITHUB_TOKEN$|FAKE_GH$)/.test(name)) delete process.env[name];
mkdirSync(join(root, "bin"));
writeFileSync(join(root, "bin", "gh"), PRETEND_GH);
chmodSync(join(root, "bin", "gh"), 0o755);
process.env.PATH = `${join(root, "bin")}${delimiter}${process.env.PATH}`;

const OWNER = "jo-example", EMAIL = "jo@example.com", REPO = `${OWNER}/app`, BLOCKED = "Zorbo", NAME = "login", NOBODY = "000000000000";
const FACTORY = new URL("./factory.mjs", import.meta.url).pathname;
const LABELS = allLabels(["core"]).length;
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
  files: [`src/${key.toLowerCase()}.js`], follow: [], doneWhen: [`${key} works`], proveIt: "run the tests",
  notIncluded: [], decisions: [`${key} decision`], blockedBy: blockers.map(b => ({ task: b, reason: "needs it" })), ...over
});
const DRAFT = {
  milestone: { title: "Sign in", goal: "People can sign in" },
  deliverables: [{ key: "D1", title: "The form", about: "A form" }, { key: "D2", title: "The check", about: "A check" }],
  tasks: [task("T1", "D1", { title: "Read and store", files: ["src/auth/login.js"] }), task("T2", "D1", {}, "T1"), task("T3", "D2", {}, "T1"), task("T4", "D2", {}, "T2", "T3")],
  questions: []
};
const KEYS = ["D1", "D2", "T1", "T2", "T3", "T4"];
const changed = change => { const copy = structuredClone(DRAFT); change(copy); return copy; };

let count = 0;
const blank = (over = {}) => ({
  login: OWNER, owner: OWNER, name: "app", pageSize: 100, queryFails: false, labels: [], milestones: [], issues: [], next: 5, changes: 0, log: [],
  stray: [], strayLabels: [], violations: [], faults: {}, expect: { issues: KEYS.length, links: 4 }, ...over
});
function world({ ignored = true, gh = {} } = {}) {
  const dir = join(root, `world-${count++}`), w = { dir, home: join(dir, "home"), repo: join(dir, "repo"), gh: join(dir, "gh.json") };
  mkdirSync(join(w.home, ".ronkit"), { recursive: true });
  cpSync(TEMPLATE, w.repo, { recursive: true });
  mkdirSync(join(w.repo, ".ronkit"));
  if (ignored) writeFileSync(join(w.repo, ".git", "info", "exclude"), ".ronkit/\n");
  writeFileSync(join(w.home, ".ronkit", "config.json"), JSON.stringify({ identity: { email: EMAIL }, personalInfo: { extraTerms: [BLOCKED] } }));
  writeFileSync(join(w.repo, ".ronkit", "config.json"), JSON.stringify({ review: { alwaysReview: { security: ["src/auth/**"] } } }));
  writeFileSync(w.gh, JSON.stringify(blank(gh)));
  return w;
}
const github = w => JSON.parse(readFileSync(w.gh, "utf8"));
const editGithub = (w, change) => { const s = github(w); change(s); writeFileSync(w.gh, JSON.stringify(s)); };

// Runs `node factory.mjs draft ...` with its own HOME, and its own memory for the pretend gh.
const go = (w, args, { gh = w.gh } = {}) => new Promise(resolve => {
  const child = spawn(process.execPath, [FACTORY, "draft", ...args], { cwd: w.repo, env: { ...process.env, HOME: w.home, FAKE_GH: gh } });
  let out = "";
  child.stdout.on("data", chunk => out += chunk);
  child.stderr.on("data", chunk => out += chunk);
  child.on("close", (status, signal) => resolve({ status, signal, out }));
});

const at = (w, name, file) => join(w.repo, ".ronkit", "drafts", name, file);
const state = (w, name = NAME) => JSON.parse(readFileSync(at(w, name, "load.json"), "utf8"));
const put = (w, name, draft) => writeFileSync(at(w, name, "draft.json"), typeof draft === "string" ? draft : JSON.stringify(draft, null, 2));
const texts = (w, name = NAME) => readFileSync(at(w, name, "texts.txt"), "utf8");
const readerCode = (w, name = NAME) => texts(w, name).trimEnd().split("\n").at(-1).match(/^== END, code ([0-9a-f]{12})$/)[1];
const ownerCode = (w, name = NAME) => {
  const { approval, draft, notes } = state(w, name);
  return createHash("sha256").update(`owner ${JSON.stringify([approval.script, draft, notes])}`).digest("hex").slice(0, 12);
};
const ownerIn = out => out.match(/this plan: ([0-9a-f]{12})/)?.[1];

const ok = r => { assert.equal(r.status, 0, r.out); return r; };
const no = (r, reason) => {
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /^PROBLEM {2}/m);
  if (reason) assert.match(r.out, reason, r.out);
  return r;
};
const untouched = w => assert.equal(github(w).changes, 0);

// Steps up to "new", "check" or "reader". Gives the codes that the later steps need.
async function prepare(w, name = NAME, draft = DRAFT, upTo = "reader") {
  ok(await go(w, ["new", name]));
  put(w, name, draft);
  if (upTo === "new") return {};
  ok(await go(w, ["check", name]));
  if (upTo === "check") return { reader: readerCode(w, name) };
  const reader = readerCode(w, name), shown = ok(await go(w, ["reader", name, "CLEAN", reader]));
  return { reader, owner: ownerIn(shown.out) };
}
async function load(w, name = NAME, draft = DRAFT) {
  const { owner } = await prepare(w, name, draft);
  return ok(await go(w, ["create", name, owner]));
}
const listed = async (w, pattern) => assert.match((await go(w, [])).out, pattern);
const keyOf = issue => issue.body.match(/"key":"(\w+)"/)?.[1];
const statusOf = i => i.labels.filter(l => l.startsWith("status:")).join();
function whole(w, issues = KEYS.length) {
  const s = github(w);
  assert.deepEqual([s.stray, s.strayLabels, s.violations], [[], [], []]);
  const open = s.issues.filter(i => i.state === "OPEN");
  assert.deepEqual(open.map(keyOf).sort(), KEYS);
  assert.equal(s.issues.length, issues);
  assert.ok(open.filter(i => keyOf(i).startsWith("T")).every(i => statusOf(i) === "status:ready"), "Ready");
  return s;
}

describe("draft", { concurrency: 8 }, () => {
  test("the full path, and then it is loaded", async () => {
    const w = world();
    assert.match((await go(w, [])).out, /There are no drafts/);
    const made = ok(await go(w, ["new", NAME]));
    assert.match(made.out, /Write the draft to: .*login\/draft\.json/);
    assert.match(made.out, /5 files, not counting tests, 300 changed lines, and 5 checks/);
    assert.ok(!existsSync(at(w, NAME, "draft.json")));
    await listed(w, /login: being written/);
    put(w, NAME, DRAFT);

    const shown = ok(await go(w, ["check", NAME]));
    for (const part of ["Repo: jo-example/app", "Milestone: Sign in", "  People can sign in", "D1  The form", "D2  The check", "Wave 1:", "Wave 2:", "Wave 3:",
      "T1  Read and store  (D1, feature, S, high risk, raised by the security setting, about 50 lines)", "T4  Step T4", "      waits for T1: needs it", "      waits for T3: needs it",
      "      done when: T2 works", "      may change: src/auth/login.js", 'WARNING  T1 has "and" in its title', "The reader has to read the full texts"])
      assert.ok(shown.out.includes(part), part);
    assert.ok(!shown.out.includes("The code for a yes"));
    assert.equal(ownerIn(shown.out), undefined);
    untouched(w);
    await listed(w, /login: waiting for the reader/);

    const reader = readerCode(w), passed = ok(await go(w, ["reader", NAME, "CLEAN", reader]));
    assert.equal(ownerIn(passed.out), ownerCode(w));
    untouched(w);
    await listed(w, /login: both posting checks passed, waiting for a yes/);

    const created = ok(await go(w, ["create", NAME, ownerIn(passed.out)]));
    assert.match(created.out, /Created milestone 1: https:\/\/github\.com\/jo-example\/app\/milestone\/1/);
    assert.match(created.out, /Every task is Ready/);
    const s = whole(w);
    assert.equal(s.changes, LABELS + 1 + 6 + 4 + 4);
    assert.ok(s.issues.filter(i => keyOf(i).startsWith("T")).every(i => statusOf(i) === "status:ready"));
    assert.ok(!existsSync(at(w, NAME, "creating")));
    await listed(w, /login: loaded as milestone 1 on GitHub/);

    const before = github(w), again = ok(await go(w, ["create", NAME, ownerIn(passed.out)]));
    assert.match(again.out, /Already loaded as milestone 1/);
    assert.deepEqual(github(w), before);
    no(await go(w, ["check", NAME]), /already loaded/);
    assert.deepEqual(github(w), before);
  });


  // Every refusal leaves GitHub as it was.
  const REFUSED = {
    "before check": [w => prepare(w, NAME, DRAFT, "new").then(() => NOBODY), /Check it first/],
    "before the reader": [w => prepare(w, NAME, DRAFT, "check").then(() => ownerCode(w)), /reader has not passed/],
    "with a wrong code": [w => prepare(w).then(() => NOBODY), /not for this plan/],
    "with the reader's code as the owner's": [w => prepare(w).then(p => p.reader), /not for this plan/],
    "after the draft changed by one letter": [async w => {
      const { owner } = await prepare(w);
      put(w, NAME, changed(d => { d.tasks[1].about = "What T2 doeS"; }));
      return owner;
    }, /Check it first/],
    "after FOUND": [async w => {
      await prepare(w, NAME, DRAFT, "check");
      const owner = ownerCode(w);
      ok(await go(w, ["reader", NAME, "FOUND"]));
      return owner;
    }, /Check it first/]
  };
  for (const [name, [code, reason]] of Object.entries(REFUSED)) test(`create refused ${name}`, async () => {
    const w = world();
    no(await go(w, ["create", NAME, await code(w)]), reason);
    untouched(w);
    assert.ok(!existsSync(at(w, NAME, "creating")));
  });

  describe("the reader", () => {
    test("a wrong code is refused", async () => {
      const w = world();
      await prepare(w, NAME, DRAFT, "check");
      no(await go(w, ["reader", NAME, "CLEAN", NOBODY]), /not at the end of these texts/);
      assert.equal(state(w).approval.reader, undefined);
      await listed(w, /login: waiting for the reader/);
      untouched(w);
    });
    test("FOUND blocks the same texts, and a changed text passes", async () => {
      const w = world();
      await prepare(w, NAME, DRAFT, "check");
      const owner = ownerCode(w);
      assert.match(ok(await go(w, ["reader", NAME, "FOUND"])).out, /Nothing was posted/);
      assert.equal(state(w).approval, undefined);
      no(await go(w, ["check", NAME]), /reader found something in exactly these texts/);
      assert.ok(!existsSync(at(w, NAME, "texts.txt")));
      no(await go(w, ["create", NAME, owner]), /Check it first/);
      put(w, NAME, changed(d => { d.tasks[1].about = "Another text"; }));
      ok(await go(w, ["check", NAME]));
      ok(await go(w, ["reader", NAME, "CLEAN", readerCode(w)]));
      put(w, NAME, DRAFT);
      no(await go(w, ["check", NAME]), /reader found something/);
      untouched(w);
    });
    test("malformed answers give exit 2", async () => {
      const w = world();
      await prepare(w, NAME, DRAFT, "check");
      const before = readFileSync(at(w, NAME, "load.json"), "utf8");
      for (const rest of [[], ["MAYBE", "abc"], ["CLEAN"], ["clean", "abc"], ["FOUND", "abc"], ["CLEAN", "a", "b"], ["FOUND", "a", "b"]])
        assert.equal((await go(w, ["reader", NAME, ...rest])).status, 2, rest.join(" "));
      assert.equal(readFileSync(at(w, NAME, "load.json"), "utf8"), before);
    });
    test("refused after the draft changed", async () => {
      const w = world();
      const { reader } = await prepare(w, NAME, DRAFT, "check");
      put(w, NAME, changed(d => { d.milestone.goal = "People can sign out"; }));
      no(await go(w, ["reader", NAME, "CLEAN", reader]), /Check it first/);
      no(await go(w, ["reader", NAME, "FOUND"]), /Check it first/);
      assert.deepEqual(state(w).found, []);
      untouched(w);
    });
  });

  describe("approvals", () => {
    test("a changed draft drops it, the same draft keeps it, and a failed check drops it", async () => {
      const w = world();
      const { reader, owner } = await prepare(w);
      const same = ok(await go(w, ["check", NAME]));
      assert.equal(ownerIn(same.out), owner);
      assert.equal(readerCode(w), reader);

      put(w, NAME, changed(d => { d.tasks[1].about = "Does more"; }));
      const next = ok(await go(w, ["check", NAME]));
      assert.equal(ownerIn(next.out), undefined);
      assert.match(next.out, /The reader has to read/);
      assert.equal(state(w).approval.reader, undefined);
      no(await go(w, ["reader", NAME, "CLEAN", reader]), /not at the end of these texts/);
      no(await go(w, ["create", NAME, owner]), /reader has not passed/);

      ok(await go(w, ["reader", NAME, "CLEAN", readerCode(w)]));
      put(w, NAME, changed(d => { d.questions = ["Which colour?"]; }));
      no(await go(w, ["check", NAME]), /questions still to be answered: 1/);
      assert.deepEqual(Object.keys(state(w)).sort(), ["found", "load"]);
      assert.ok(!existsSync(at(w, NAME, "texts.txt")));
      put(w, NAME, changed(d => { d.tasks[1].about = "Does more"; }));
      assert.equal(ownerIn(ok(await go(w, ["check", NAME])).out), undefined);
      await listed(w, /login: waiting for the reader/);
      untouched(w);
    });
  });

  describe("private things", () => {
    const VALUES = [BLOCKED, "sam@acme-corp.net", "555-010-1234", fake("gh", "p_", "a1".repeat(18))];
    const PLACES = {
      "milestone goal": (d, v) => { d.milestone.goal = `see ${v} here`; },
      "a task title": (d, v) => { d.tasks[1].title = `Step ${v}`; },
      "a decision": (d, v) => { d.tasks[1].decisions = [`see ${v} here`]; },
      "a blockedBy reason": (d, v) => { d.tasks[1].blockedBy[0].reason = `see ${v} here`; }
    };
    test("are refused, kept out of the files and never shown", async () => {
      const w = world(), cases = Object.entries(PLACES).flatMap(([place, set]) => VALUES.map(value => [place, set, value]));
      await Promise.all(cases.map(async ([place, set, value], i) => {
        const name = `private-${i}`;
        await prepare(w, name, changed(d => set(d, value)), "new");
        const r = no(await go(w, ["check", name]), /may hold something private: /);
        assert.ok(!r.out.toLowerCase().includes(value.toLowerCase()), `${place} shows its value`);
        assert.ok(!existsSync(at(w, name, "texts.txt")), place);
        assert.deepEqual(Object.keys(state(w, name)), ["load", "found"], place);
      }));
      untouched(w);
    });
  });

  describe("drafts that cannot go on", () => {
    const BAD = {
      "open questions": [d => { d.questions = ["Which colour?"]; }, /questions still to be answered: 1/],
      "too many files": [d => { d.tasks[1].files = ["a", "b", "c", "d", "e", "f"].map(f => `src/${f}.js`); }, /T2 has 6 files, not counting tests, and the most is 5/],
      "a loop": [d => { d.tasks[0].blockedBy = [{ task: "T2", reason: "needs it" }]; }, /tasks block each other in a loop/]
    };
    for (const [name, [change, reason]] of Object.entries(BAD)) test(`refused: ${name}`, async () => {
      const w = world();
      await prepare(w, NAME, changed(change), "new");
      no(await go(w, ["check", NAME]), reason);
      assert.ok(!existsSync(at(w, NAME, "texts.txt")));
      untouched(w);
    });
    test("bad JSON names the line and never repeats the contents", async () => {
      const w = world();
      await prepare(w, NAME, '{\n  "milestone": {\n    "title": "Quokka" "goal": "Quokka"\n  }\n}\n', "new");
      const r = no(await go(w, ["check", NAME]), /draft\.json is not valid JSON, near line 3$/m);
      assert.ok(!/quokka/i.test(r.out));
      rmSync(at(w, NAME, "draft.json"));
      no(await go(w, ["check", NAME]), /there is no draft\.json yet/);
    });
  });

  describe("loaded already", () => {
    const loaded = async () => {
      const w = world();
      await load(w);
      return { w, changes: github(w).changes };
    };
    for (const title of ["Sign in", "SIGN IN"]) test(`another draft with the title "${title}" is refused`, async () => {
      const { w, changes } = await loaded();
      await prepare(w, "again", changed(d => { d.milestone.title = title; }), "new");
      no(await go(w, ["check", "again"]), /already loaded/);
      assert.equal(github(w).changes, changes);
    });
    test("it is allowed when the issues were closed as not planned", async () => {
      const { w } = await loaded();
      editGithub(w, s => s.issues.forEach(i => Object.assign(i, { state: "CLOSED", stateReason: "NOT_PLANNED" })));
      await load(w, "again");
      const s = github(w);
      assert.equal(s.issues.filter(i => i.state === "OPEN").length, KEYS.length);
      assert.equal(s.milestones.length, 1);
    });
    test("issues by someone else with a marker are ignored", async () => {
      const { w } = await loaded();
      editGithub(w, s => s.issues.forEach(i => { i.author = false; }));
      await prepare(w, "again", DRAFT, "check");
    });
  });

  describe("interruption", () => {
    const CASES = [["failBefore", 3], ["failBefore", LABELS + 4], ["killBefore", LABELS + 6], ["killAfter", LABELS + 8], ["failBefore", LABELS + 12], ["killAfter", LABELS + 14]];
    for (const [fault, n] of CASES) test(`${fault} at change ${n} is finished by the same command`, async () => {
      const w = world({ gh: { faults: { [fault]: n } } });
      const { owner } = await prepare(w);
      const hit = await go(w, ["create", NAME, owner]);
      if (fault.startsWith("kill")) assert.equal(hit.signal, "SIGKILL");
      else no(hit, /Not everything was created\. Nothing is lost: the same command does the rest/);
      await listed(w, /login: approved, but creating the issues did not finish/);

      const hasIssues = github(w).issues.length > 0, before = { gh: github(w), state: readFileSync(at(w, NAME, "load.json"), "utf8") };
      if (hasIssues) for (const change of [() => {}, d => { d.tasks[1].about = "Does more"; }, d => { d.milestone.title = "Sign out"; }]) {
        put(w, NAME, changed(change));
        no(await go(w, ["check", NAME]), /some issues of this draft are already on GitHub/);
        assert.match((await go(w, ["check", NAME])).out, new RegExp(`draft create ${NAME} ${owner}`));
      }
      assert.deepEqual({ gh: github(w), state: readFileSync(at(w, NAME, "load.json"), "utf8") }, before);

      put(w, NAME, changed(d => { d.milestone.title = "Sign out"; d.tasks[1].about = "Does more"; }));
      ok(await go(w, ["create", NAME, owner]));
      const s = whole(w);
      assert.deepEqual(s.milestones.map(m => m.title), ["Sign in"]);
      assert.ok(!existsSync(at(w, NAME, "creating")));
      await listed(w, /login: loaded as milestone 1 on GitHub/);
    });
  });

  describe("the lock", () => {
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    for (const [name, content, goesOn] of [["a live process", String(process.pid), false], ["a dead process", String(dead), true], ["an empty file", "", true]])
      test(`a creating file with ${name} ${goesOn ? "is removed" : "refuses"}`, async () => {
        const w = world(), { owner } = await prepare(w);
        writeFileSync(at(w, NAME, "creating"), content);
        const r = await go(w, ["create", NAME, owner]);
        if (goesOn) {
          ok(r);
          assert.ok(!existsSync(at(w, NAME, "creating")));
          whole(w);
        } else {
          no(r, /are being created right now/);
          assert.equal(readFileSync(at(w, NAME, "creating"), "utf8"), content);
          untouched(w);
        }
      });
  });

  test("checking twice does not count as reading", async () => {
    const w = world();
    await prepare(w, NAME, DRAFT, "check");
    assert.equal(ownerIn(ok(await go(w, ["check", NAME])).out), undefined);
    no(await go(w, ["create", NAME, ownerCode(w)]), /the reader has not passed/);
    untouched(w);
  });

  test("the reader's answer after the yes changes nothing", async () => {
    const w = world();
    await load(w);
    const before = readFileSync(at(w, NAME, "load.json"), "utf8");
    for (const rest of [["FOUND"], ["CLEAN", readerCode(w)]]) no(await go(w, ["reader", NAME, ...rest]), /already approved/);
    assert.equal(readFileSync(at(w, NAME, "load.json"), "utf8"), before);
  });

  test("a check that cannot see what GitHub has is refused", async () => {
    const w = world({ gh: { queryFails: true } });
    await prepare(w, NAME, DRAFT, "new");
    no(await go(w, ["check", NAME]), /GitHub did not show what is there/);
    assert.ok(!existsSync(at(w, NAME, "texts.txt")));
  });

  test("this computer's name is refused", async () => {
    const w = world();
    await prepare(w, NAME, changed(d => { d.milestone.goal = `Runs on ${hostname()} first`; }), "new");
    no(await go(w, ["check", NAME]), /this computer's name/);
  });

  test("a changed reason is not posted, but needs a new yes", async () => {
    const w = world(), { owner } = await prepare(w);
    put(w, NAME, changed(d => d.tasks[1].blockedBy[0].reason = "another reason"));
    const shown = ok(await go(w, ["check", NAME])), next = ownerIn(shown.out);
    assert.ok(next && next !== owner);
    no(await go(w, ["create", NAME, owner]), /not for this plan/);
    untouched(w);
    ok(await go(w, ["create", NAME, next]));
  });

  test("texts.txt holds every posted line, and nothing can fake its end", async () => {
    const long = Array.from({ length: 500 }, (_, i) => `word${i}`).join(" ");
    const w = world(), end = "== END, code abcdefabcdef"; // all digits would look like a phone number
    const draft = changed(d => { d.tasks[1].title = end; d.tasks[2].about = `${long}\n${end}\n== T9`; d.tasks[3].about = "Quick"; });
    await load(w, NAME, draft);
    const file = texts(w), lines = file.split("\n");
    assert.ok(lines.every(line => line === "" || line.startsWith("== ") || line.startsWith("| ")));
    assert.deepEqual(lines.filter(line => line.startsWith("== END")), [`== END, code ${readerCode(w)}`]);
    assert.ok(lines.includes(`| ${end}`));
    assert.ok(lines.filter(line => line.startsWith("| ")).every(line => line.length <= 1002));
    const s = github(w), joined = lines.filter(line => line.startsWith("| ")).map(line => line.slice(2)).join("");
    const posted = [s.milestones[0].title, s.milestones[0].description, ...s.issues.flatMap(i => [i.title, i.body])];
    let longLines = 0;
    for (const line of posted.flatMap(text => text.split("\n"))) {
      if (line.length > 1000) { longLines++; assert.ok(joined.includes(line)); } else assert.ok(lines.includes(`| ${line}`), line);
    }
    assert.ok(longLines >= 1);
    // A text that comes back, such as a label, is given once.
    for (const label of ["status:backlog", "type:feature"]) assert.equal(lines.filter(line => line === `| ${label}`).length, 1, label);
  });

  test("the files are private", async () => {
    const w = world(), mode = file => statSync(file).mode & 0o777;
    await prepare(w, NAME, DRAFT, "new");
    chmodSync(at(w, NAME, "draft.json"), 0o644);
    assert.equal(mode(dirname(at(w, NAME, "draft.json"))), 0o700);
    ok(await go(w, ["check", NAME]));
    assert.deepEqual(["draft.json", "load.json", "texts.txt"].map(f => mode(at(w, NAME, f))), [0o600, 0o600, 0o600]);
    assert.equal(mode(dirname(at(w, NAME, "draft.json"))), 0o700);
  });

  describe("the place", () => {
    const BREAK = {
      "wrong host": w => sh(w.repo, "remote", "set-url", "origin", `https://gitlab.com/${REPO}.git`),
      "wrong email": w => sh(w.repo, "config", "user.email", "other@example.com"),
      "not ignored": w => writeFileSync(join(w.repo, ".git", "info", "exclude"), "")
    };
    const tree = (dir, out = {}) => {
      for (const entry of readdirSync(dir, { withFileTypes: true }).filter(e => e.name !== ".git")) {
        const path = join(dir, entry.name), mode = statSync(path).mode & 0o777;
        if (entry.isDirectory()) { out[path] = `folder ${mode}`; tree(path, out); } else out[path] = `${mode} ${readFileSync(path).toString("hex")}`;
      }
      return out;
    };
    for (const [name, spoil] of Object.entries(BREAK)) test(`${name} refuses every step`, async () => {
      const w = world(), { owner } = await prepare(w);
      spoil(w);
      const before = tree(w.dir);
      for (const args of [[], ["new", "other"], ["check", NAME], ["reader", NAME, "FOUND"], ["reader", NAME, "CLEAN", NOBODY], ["create", NAME, owner]])
        no(await go(w, args), undefined);
      assert.deepEqual(tree(w.dir), before);
    });
  });

  describe("usage", () => {
    const WRONG = [["bogus", "x"], ["new"], ["new", "../x"], ["new", "A"], ["new", "a".repeat(41)], ["new", "x", "y"], ["check"], ["check", "x", "y"],
      ["reader", "x"], ["reader", "x", "CLEAN"], ["create", "x"], ["create", "x", "a", "b"], ["list"]];
    test("mistakes exit 2 without contacting GitHub", async () => {
      const w = world();
      for (const args of WRONG) {
        const r = await go(w, args, { gh: join(w.dir, "missing.json") });
        assert.equal(r.status, 2, args.join(" "));
        assert.match(r.out, /Usage: draft/);
      }
      assert.ok(!existsSync(join(w.repo, ".ronkit", "drafts")));
    });
    test("new twice and an unknown name are refused", async () => {
      const w = world();
      ok(await go(w, ["new", NAME]));
      const before = readFileSync(at(w, NAME, "load.json"), "utf8");
      no(await go(w, ["new", NAME]), /already a draft with this name/);
      assert.equal(readFileSync(at(w, NAME, "load.json"), "utf8"), before);
      for (const args of [["check", "nope"], ["reader", "nope", "FOUND"], ["create", "nope", NOBODY]]) no(await go(w, args), /no draft with this name/);
      assert.ok(!existsSync(at(w, "nope", "load.json")));
      untouched(w);
    });
  });
});
