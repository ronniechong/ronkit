import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, cpSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative } from "node:path";
import { after, describe, test } from "node:test";
import { allLabels } from "./labels.mjs";

const root = mkdtempSync(join(realpathSync(tmpdir()), "setup-test-"));
after(() => rmSync(root, { recursive: true, force: true }));
writeFileSync(join(root, "gitconfig"), "");
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: join(root, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", HOME: join(root, "nohome"), GIT_CEILING_DIRECTORIES: root
});
for (const name of Object.keys(process.env))
  if (/^(GIT_AUTHOR_|GIT_COMMITTER_|GIT_DIR$|GIT_WORK_TREE$|GIT_INDEX_FILE$|EMAIL$|GH_|GITHUB_TOKEN$|FAKE_GH$)/.test(name)) delete process.env[name];

// A pretend `gh` with its own memory: a JSON file named by FAKE_GH, and a log of every call next to it.
mkdirSync(join(root, "bin"));
writeFileSync(join(root, "bin", "gh"), `#!/usr/bin/env node
const fs = require("node:fs");
const file = process.env.FAKE_GH;
let stdin = "";
try { stdin = fs.readFileSync(0, "utf8"); } catch {}
const argv = process.argv.slice(2), at = argv.indexOf("--method");
const method = argv[at + 1], path = argv[at + 2];
fs.appendFileSync(file + ".log", JSON.stringify({ method, path, stdin }) + "\\n");
const s = JSON.parse(fs.readFileSync(file, "utf8"));
const save = () => fs.writeFileSync(file, JSON.stringify(s));
const send = (status, body, code = 0) => {
  process.stdout.write("HTTP/2.0 " + status + "\\r\\nX-Oauth-Scopes: gist, repo\\r\\n\\r\\n" + JSON.stringify(body));
  process.exitCode = code;
};
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
if (method === "POST" && path === "graphql") {
  const { query, variables } = JSON.parse(stdin);
  if (query.includes("viewer")) {
    send("200 OK", { data: { viewer: { login: s.login }, repository: { nameWithOwner: s.owner + "/" + s.name, owner: { login: s.owner } } } });
  } else if (s.queryFails) {
    send("502 Bad Gateway", { message: "Bad gateway" }, 1);
  } else {
    const from = Number(variables.after ?? 0), to = from + s.pageSize;
    send("200 OK", { data: { repository: { hasIssuesEnabled: s.hasIssuesEnabled, isArchived: s.isArchived, labels: {
      pageInfo: { hasNextPage: to < s.labels.length, endCursor: String(to) }, nodes: s.labels.slice(from, to).map(name => ({ name })) } } } });
  }
} else if (method === "POST" && path === "repos/" + s.owner + "/" + s.name + "/labels") {
  const label = JSON.parse(stdin), n = ++s.attempts;
  const exists = s.labels.some(name => same(name, label.name));
  const make = () => { s.labels.push(label.name); s.created.push(label); };
  if (s.failAt === n) { save(); send("500 Internal Server Error", { message: "Server error" }, 1); }
  else if (s.rejectAt === n) { save(); send("422 Unprocessable Entity", { errors: [{ code: "invalid" }] }, 1); }
  else if (s.lostAt === n) { make(); save(); process.exitCode = 1; }
  else if (s.existsAt === n) { s.labels.push(label.name); save(); send("422 Unprocessable Entity", { errors: [{ code: "already_exists" }] }, 1); }
  else if (exists) { s.duplicates.push(label.name); save(); send("422 Unprocessable Entity", { errors: [{ code: "already_exists" }] }, 1); }
  else { make(); save(); send("201 Created", label); }
} else {
  s.stray.push(method + " " + path);
  save();
  send("404 Not Found", { message: "Not Found" }, 1);
}
`);
chmodSync(join(root, "bin", "gh"), 0o755);
process.env.PATH = `${join(root, "bin")}${delimiter}${process.env.PATH}`;

const OWNER = "jo-example", EMAIL = "jo@example.com", ADDRESS = `https://github.com/${OWNER}/app.git`, BLOCKED = "Zorbo";
const LABELS = allLabels(["ui", "data", "build"]), NAMES = LABELS.map(({ name }) => name), L = LABELS.length;
const FACTORY = new URL("./factory.mjs", import.meta.url).pathname;
const LONG_AGO = new Date("2001-02-03T04:05:06Z");

function sh(cwd, ...args) {
  const { status, stderr } = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(status, 0, `git ${args.join(" ")}: ${stderr}`);
}
const TEMPLATE = join(root, "template");
mkdirSync(TEMPLATE);
sh(TEMPLATE, "init", "-q", "-b", "main");
sh(TEMPLATE, "remote", "add", "origin", ADDRESS);
sh(TEMPLATE, "config", "user.email", EMAIL);
sh(TEMPLATE, "config", "user.name", "Jo Example");
sh(TEMPLATE, "config", "commit.gpgsign", "false");

const FULL = ["--email", EMAIL, "--block", BLOCKED, "--test", "make test", "--lint", "make lint"];
const HOME_DONE = { identity: { email: EMAIL }, personalInfo: { extraTerms: [BLOCKED] } };
const PROJECT_DONE = { schema: 1, commands: { test: "make test", lint: "make lint" } };
const LABELS_URL = `repos/${OWNER}/app/labels`;

let count = 0;
const homeFile = w => join(w.home, ".ronkit", "config.json"), projectFile = w => join(w.repo, ".ronkit", "config.json");
const excludeFile = w => join(w.repo, ".git", "info", "exclude");
function put(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content, null, 2) + "\n");
  utimesSync(path, LONG_AGO, LONG_AGO);
}
const ghState = w => JSON.parse(readFileSync(w.gh, "utf8"));
const setGh = (w, patch) => writeFileSync(w.gh, JSON.stringify({ ...ghState(w), ...patch }));
const ghLog = w => existsSync(`${w.gh}.log`) ? readFileSync(`${w.gh}.log`, "utf8").split("\n").filter(Boolean).map(text => JSON.parse(text)) : [];
const created = w => ghState(w).created.map(({ name }) => name);
const readJson = path => JSON.parse(readFileSync(path, "utf8"));
const excludeLines = w => readFileSync(excludeFile(w), "utf8").split("\n").filter(text => text === ".ronkit/");

function world({ home, project, ignored = false, gh = {} } = {}) {
  const dir = join(root, `world-${count++}`), w = { dir, home: join(dir, "home"), repo: join(dir, "repo"), gh: join(dir, "gh.json") };
  mkdirSync(w.home, { recursive: true });
  cpSync(TEMPLATE, w.repo, { recursive: true });
  if (ignored) writeFileSync(excludeFile(w), ".ronkit/\n");
  if (home !== undefined) put(homeFile(w), home);
  if (project !== undefined) put(projectFile(w), project);
  writeFileSync(w.gh, JSON.stringify({
    login: OWNER, owner: OWNER, name: "app", labels: [], hasIssuesEnabled: true, isArchived: false, pageSize: 100,
    attempts: 0, created: [], duplicates: [], stray: [], ...gh
  }));
  return w;
}

// Everything on disk, by path, with bytes and mode. Git's own folders are left out except .git/info.
function tree(dir, base = dir, out = {}) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name), name = relative(base, path);
    if (name.endsWith(".log") || /\.git\/(?!info(\/|$))/.test(name)) continue;
    if (entry.isSymbolicLink()) out[name] = `link ${readlinkSync(path)}`;
    else if (entry.isDirectory()) {
      out[name] = "folder";
      tree(path, base, out);
    } else out[name] = `${statSync(path).mode & 0o777} ${readFileSync(path).toString("hex")}`;
  }
  return out;
}
const snap = w => tree(w.dir);

function go(w, args, { cwd = w.repo } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [FACTORY, "setup", ...args], { cwd, env: { ...process.env, HOME: w.home, FAKE_GH: w.gh } });
    let out = "";
    child.stdout.on("data", chunk => out += chunk);
    child.stderr.on("data", chunk => out += chunk);
    child.on("close", status => resolve({ status, out, lines: out.split("\n").filter(Boolean) }));
  });
}
async function plan(w, answers = FULL, options) {
  const result = await go(w, ["plan", ...answers], options);
  return { ...result, code: result.out.match(/this plan: ([0-9a-f]{12})/)?.[1] };
}
const doit = (w, code, answers = FULL, options) => go(w, ["do", code, ...answers], options);
async function setUp(w, answers = FULL, options) {
  const shown = await plan(w, answers, options);
  assert.equal(shown.status, 0, shown.out);
  const done = await doit(w, shown.code, answers, options);
  assert.equal(done.status, 0, done.out);
  return done;
}
const mistakes = result => assert.ok(result.lines.some(text => text.startsWith("PROBLEM  ")), result.out);
const wholeSetup = w => {
  assert.deepEqual(readJson(homeFile(w)), HOME_DONE);
  assert.deepEqual(readJson(projectFile(w)), PROJECT_DONE);
  assert.equal(excludeLines(w).length, 1);
  assert.deepEqual(created(w).toSorted(), NAMES.toSorted());
  assert.deepEqual([ghState(w).duplicates, ghState(w).stray], [[], []]);
};

describe("setup", { concurrency: 8 }, () => {
  test("a full setup: look, plan, do, then nothing left to do", async () => {
    const w = world();
    const first = await go(w, []);
    assert.equal(first.status, 0);
    assert.match(first.out, /This repo can be set up/);
    assert.ok(!first.lines.some(text => text.startsWith("PROBLEM")));
    const shown = await plan(w);
    assert.equal(shown.status, 0, shown.out);
    for (const part of ["Repo: jo-example/app", "Tell Git to ignore .ronkit/", "Write to ~/.ronkit/config.json:", "Write to .ronkit/config.json:", `Create ${L} labels on GitHub: ${NAMES.join(", ")}`])
      assert.ok(shown.out.includes(part), part);
    assert.ok(shown.lines.includes("  commands.test  \"make test\"  (.ronkit/config.json)"), shown.out);
    assert.deepEqual([created(w), existsSync(homeFile(w)), existsSync(projectFile(w))], [[], false, false]);

    const done = await doit(w, shown.code);
    assert.deepEqual([done.status, done.lines.at(-1)], [0, "Everything is set up."]);
    wholeSetup(w);
    assert.deepEqual(ghState(w).created, LABELS);
    assert.deepEqual(readFileSync(excludeFile(w), "utf8").split("\n").slice(-2), [".ronkit/", ""]);
    assert.equal(statSync(homeFile(w)).mode & 0o777, 0o600);
    assert.equal(statSync(projectFile(w)).mode & 0o777, 0o600);

    const before = snap(w), attempts = ghState(w).attempts;
    const again = await plan(w);
    assert.deepEqual([again.status, again.lines[0], again.code], [0, "Everything is already set up. Nothing was changed.", undefined]);
    const rerun = await doit(w, shown.code);
    assert.deepEqual([rerun.status, rerun.lines[0]], [0, "Everything is already set up. Nothing was changed."]);
    assert.deepEqual(snap(w), before);
    assert.equal(ghState(w).attempts, attempts);
  });

  const OTHER_CODE = async w => (await plan(w, ["--email", EMAIL, "--block", "Another"])).code;
  for (const [name, status, args] of [
    ["look", 0, async () => []],
    ["plan", 0, async () => ["plan", ...FULL]],
    ["do with a wrong code", 1, async () => ["do", "000000000000", ...FULL]],
    ["do with the code for other answers", 1, async w => ["do", await OTHER_CODE(w), ...FULL]],
    ["do with the answers left out", 1, async w => ["do", (await plan(w)).code]]
  ]) test(`${name} changes nothing`, async () => {
    const w = world({ home: { identity: { email: EMAIL } }, gh: { labels: ["bug"] } });
    const words = await args(w), before = snap(w);
    const result = await go(w, words);
    assert.equal(result.status, status, result.out);
    if (status) assert.match(result.out, /not for this plan[^]*Nothing was changed\./);
    assert.deepEqual(snap(w), before);
    assert.deepEqual(ghLog(w).filter(({ path }) => path === LABELS_URL), []);
  });

  const BAD_PLACES = [
    ["wrong host", w => sh(w.repo, "remote", "set-url", "origin", "https://gitlab.example.com/jo-example/app.git")],
    ["wrong email", w => sh(w.repo, "config", "user.email", "other@example.com")],
    ["not owned", w => setGh(w, { owner: "someone-else" })],
    ["tracked .ronkit", w => {
      put(join(w.repo, ".ronkit", "note.txt"), "x");
      sh(w.repo, "add", "-f", ".ronkit/note.txt");
    }],
    ["outside a repo", w => ({ cwd: w.dir })],
    ["email not set and not given", () => ({ answers: FULL.slice(2) })],
    ["email Git would not use", () => ({ answers: ["--email", "other@example.com"] })],
    ["issues off", w => setGh(w, { hasIssuesEnabled: false })],
    ["archived", w => setGh(w, { isArchived: true })],
    ["labels query failing", w => setGh(w, { queryFails: true })],
    ["a bad command", () => ({ answers: [...FULL, "--build", "make && make"] })],
    ["home file with a mistake", w => put(homeFile(w), { limits: { parallel: 9 } })],
    ["home file that is not JSON", w => put(homeFile(w), "{")],
    ["project file with a mistake", w => put(projectFile(w), { merge: { method: "x" } })],
    ["project file that is not JSON", w => put(projectFile(w), "nope")],
    [".ronkit being a link", w => {
      mkdirSync(join(w.dir, "elsewhere"));
      symlinkSync(join(w.dir, "elsewhere"), join(w.repo, ".ronkit"));
    }]
  ];
  for (const [name, spoil] of BAD_PLACES) test(`refused with nothing changed: ${name}`, async () => {
    const w = world();
    const { cwd = w.repo, answers = FULL } = spoil(w) ?? {};
    const before = snap(w);
    for (const args of [["plan", ...answers], ["do", "000000000000", ...answers]]) {
      const result = await go(w, args, { cwd });
      assert.equal(result.status, 1, result.out);
      mistakes(result);
      assert.match(result.lines.at(-1), /Nothing was changed\.$/);
    }
    assert.deepEqual(snap(w), before);
    assert.deepEqual(ghLog(w).filter(({ path }) => path === LABELS_URL), []);
  });

  test("!.ronkit/ in .gitignore is refused after the exclude line, before any file or label", async () => {
    const w = world();
    writeFileSync(join(w.repo, ".gitignore"), "!.ronkit/\n");
    const shown = await plan(w);
    assert.equal(shown.status, 0, shown.out);
    const done = await doit(w, shown.code);
    assert.equal(done.status, 1);
    assert.match(done.out, /Git still does not ignore \.ronkit\//);
    assert.deepEqual([excludeLines(w).length, existsSync(homeFile(w)), existsSync(projectFile(w)), ghState(w).attempts], [1, false, false, 0]);
  });

  describe("the code", { concurrency: true }, () => {
    const CHANGES = [
      ["a block word", async w => ({ answers: ["--email", EMAIL, "--block", "Other", "--test", "make test", "--lint", "make lint"] })],
      ["a command", async () => ({ answers: [...FULL.slice(0, 5), "make other", ...FULL.slice(6)] })],
      ["an extra answer", async () => ({ answers: [...FULL, "--build", "make"] })],
      ["a missing answer", async () => ({ answers: FULL.slice(0, 6) })],
      ["a label", async w => setGh(w, { labels: [NAMES[5]] })],
      ["the exclude line", async w => writeFileSync(excludeFile(w), ".ronkit/\n")],
      ["the project file", async w => put(projectFile(w), { schema: 1 })],
      ["the home file", async w => put(homeFile(w), { identity: { email: EMAIL } })]
    ];
    for (const [name, change] of CHANGES) test(`changes with ${name}, and do is refused`, async () => {
      const w = world(), shown = await plan(w);
      const { answers = FULL } = await change(w) ?? {};
      const before = snap(w), result = await doit(w, shown.code, answers);
      assert.equal(result.status, 1, result.out);
      assert.match(result.out, /not for this plan/);
      assert.deepEqual(snap(w), before);
      assert.equal(ghState(w).attempts, 0);
    });
  });

  describe("interruptions", { concurrency: true }, () => {
    const INDEXES = NAMES.map((_, i) => i + 1);
    test("stopping at each label, then finishing", async () => {
      await Promise.all(INDEXES.map(async k => {
        const w = world({ gh: { failAt: k } }), shown = await plan(w);
        const failed = await doit(w, shown.code);
        assert.equal(failed.status, 1, failed.out);
        assert.ok(failed.out.includes(`GitHub did not create the label ${NAMES[k - 1]}`), failed.out);
        assert.match(failed.out, /Setup is not complete/);
        assert.deepEqual(created(w), NAMES.slice(0, k - 1), `k ${k}`);
        assert.deepEqual([readJson(homeFile(w)), readJson(projectFile(w)), excludeLines(w).length], [HOME_DONE, PROJECT_DONE, 1]);

        setGh(w, { failAt: null });
        const rest = await plan(w);
        assert.deepEqual(rest.lines.slice(0, -1), [`Repo: ${OWNER}/app`, `Create ${L - k + 1} labels on GitHub: ${NAMES.slice(k - 1).join(", ")}`], `k ${k}`);
        const done = await doit(w, rest.code);
        assert.deepEqual([done.status, done.lines.at(-1)], [0, "Everything is set up."], `k ${k}`);
        wholeSetup(w);
        assert.equal(ghState(w).attempts, L + 1);
      }));
    });

    test("a reply lost after the label was made", async () => {
      await Promise.all([1, L].map(async k => {
        const w = world({ gh: { lostAt: k } }), shown = await plan(w);
        const failed = await doit(w, shown.code);
        assert.equal(failed.status, 1, failed.out);
        assert.deepEqual(created(w), NAMES.slice(0, k));
        setGh(w, { lostAt: null });
        const rest = await plan(w);
        if (k === L) assert.equal(rest.lines[0], "Everything is already set up. Nothing was changed.");
        else assert.ok(rest.out.includes(`Create ${L - k} labels on GitHub: ${NAMES.slice(k).join(", ")}`), rest.out);
        if (k < L) assert.equal((await doit(w, rest.code)).status, 0);
        wholeSetup(w);
        assert.equal(ghState(w).attempts, L);
      }));
    });

    test("already_exists is fine, and another error is not", async () => {
      await Promise.all([1, L].map(async k => {
        const w = world({ gh: { existsAt: k } });
        const done = await setUp(w);
        assert.equal(done.lines.at(-1), "Everything is set up.");
        assert.deepEqual([ghState(w).labels.length, ghState(w).duplicates, created(w).length], [L, [], L - 1]);
      }));
      const w = world({ gh: { rejectAt: 3 } }), shown = await plan(w);
      const result = await doit(w, shown.code);
      assert.equal(result.status, 1);
      assert.ok(result.out.includes(`did not create the label ${NAMES[2]}`), result.out);
    });

    const STATES = [
      ["only the exclude line", { ignored: true }, ["Tell Git"]],
      ["only the home file", { home: HOME_DONE }, ["Write to ~/"]],
      ["only the project file", { project: PROJECT_DONE }, ["Write to .ronkit/"]]
    ];
    for (const [name, options, gone] of STATES) test(`a new plan holds only the rest, after ${name}`, async () => {
      const w = world(options), shown = await plan(w);
      assert.equal(shown.status, 0, shown.out);
      assert.ok(!shown.lines.some(text => gone.some(start => text.includes(start))), shown.out);
      assert.ok(shown.out.includes(`Create ${L} labels`));
      assert.equal((await doit(w, shown.code)).status, 0);
      wholeSetup(w);
      assert.equal(ghState(w).attempts, L);
    });
  });

  describe("labels", { concurrency: true }, () => {
    test("labels in other capitals count as present, and others are left alone", async () => {
      const own = [NAMES[0].toUpperCase(), NAMES[6].toUpperCase(), NAMES.at(-1).toUpperCase()], others = ["bug", "Custom thing", "wontfix"];
      const w = world({ gh: { labels: [...others, ...own] } }), shown = await plan(w);
      assert.ok(shown.out.includes(`Create ${L - 3} labels`));
      assert.equal((await doit(w, shown.code)).status, 0);
      const state = ghState(w);
      assert.deepEqual(created(w), NAMES.filter((_, i) => ![0, 6, L - 1].includes(i)));
      assert.deepEqual(state.labels.slice(0, 6), [...others, ...own]);
      assert.deepEqual([state.duplicates, state.stray], [[], []]);
      for (const { method, path } of ghLog(w)) assert.ok(method === "POST" && (path === "graphql" || path === LABELS_URL), `${method} ${path}`);
    });

    test("more labels than one page", async () => {
      const present = [...Array.from({ length: 7 }, (_, i) => `other-${i}`), ...NAMES.slice(0, -1).toReversed()];
      const w = world({ home: HOME_DONE, project: PROJECT_DONE, ignored: true, gh: { labels: present, pageSize: 4 } });
      const shown = await plan(w);
      assert.ok(shown.out.includes(`Create 1 labels on GitHub: ${NAMES.at(-1)}`), shown.out);
      const pages = ghLog(w).filter(({ stdin }) => stdin.includes("labels(first")).length;
      assert.ok(pages >= Math.ceil(present.length / 4), `pages ${pages}`);
      setGh(w, { labels: [...present, NAMES.at(-1)] });
      const done = await plan(w);
      assert.equal(done.lines[0], "Everything is already set up. Nothing was changed.");
    });
  });

  describe("the repo", { concurrency: true }, () => {
    test("an exclude file without a final newline", async () => {
      const w = world();
      writeFileSync(excludeFile(w), "build");
      await setUp(w);
      assert.equal(readFileSync(excludeFile(w), "utf8"), "build\n.ronkit/\n");
    });

    test("a missing info folder", async () => {
      const w = world();
      rmSync(join(w.repo, ".git", "info"), { recursive: true });
      await setUp(w);
      assert.equal(readFileSync(excludeFile(w), "utf8"), ".ronkit/\n");
    });

    test("a linked worktree", async () => {
      const w = world(), tree2 = join(w.dir, "linked");
      sh(w.repo, "commit", "-q", "--allow-empty", "-m", "start");
      sh(w.repo, "worktree", "add", "-q", "-b", "second", tree2);
      await setUp(w, FULL, { cwd: tree2 });
      assert.equal(excludeLines(w).length, 1);
      assert.deepEqual([existsSync(join(tree2, ".ronkit", "config.json")), existsSync(join(w.repo, ".ronkit"))], [true, false]);
      assert.deepEqual(readJson(join(tree2, ".ronkit", "config.json")), PROJECT_DONE);
      assert.ok(!readdirSync(join(w.repo, ".git", "worktrees")).some(name => existsSync(join(w.repo, ".git", "worktrees", name, "info", "exclude"))));
      const again = await plan(w, FULL, { cwd: tree2 });
      assert.equal(again.lines[0], "Everything is already set up. Nothing was changed.");
    });
  });

  describe("answers", { concurrency: true }, () => {
    test("--block adds up with words already there, once each", async () => {
      const w = world({ home: { identity: { email: EMAIL }, personalInfo: { extraTerms: ["Existing"] } } });
      await setUp(w, ["--block", BLOCKED, "--block", "Quux", "--block", BLOCKED]);
      assert.deepEqual(readJson(homeFile(w)).personalInfo.extraTerms, ["Existing", BLOCKED, "Quux"]);
    });

    test("answers left out keep what is set", async () => {
      const home = { identity: { email: EMAIL }, personalInfo: { extraTerms: ["Keep"] } };
      const w = world({ home, project: { schema: 1, commands: { test: "make test", build: "make" } } });
      const shown = await plan(w, ["--lint", "make lint"]);
      assert.ok(!shown.out.includes("~/.ronkit"), shown.out);
      assert.equal((await doit(w, shown.code, ["--lint", "make lint"])).status, 0);
      assert.deepEqual(readJson(projectFile(w)).commands, { test: "make test", build: "make", lint: "make lint" });
      assert.deepEqual(readJson(homeFile(w)), home);
      assert.equal(statSync(homeFile(w)).mtime.getTime(), LONG_AGO.getTime());
    });

    test("--test '' empties it", async () => {
      const w = world({ home: HOME_DONE, project: PROJECT_DONE, ignored: true, gh: { labels: NAMES } });
      const shown = await plan(w, ["--test", ""]);
      assert.ok(shown.lines.includes("  commands.test  \"\"  (.ronkit/config.json)"), shown.out);
      assert.equal((await doit(w, shown.code, ["--test", ""])).status, 0);
      assert.deepEqual(readJson(projectFile(w)).commands, { test: "", lint: "make lint" });
    });
  });

  test("the email, blocked words and a key-like command never appear", async () => {
    const token = ["ghp", "_", "a1B2c3D4e5".repeat(4)].join(""), command = `node run.mjs ${token}`;
    const secrets = [EMAIL, "jo@", BLOCKED, token], outputs = [];
    const w = world({ ignored: true });
    writeFileSync(join(w.repo, "run.mjs"), "console.log('x');\n");
    const answers = ["--email", EMAIL, "--block", BLOCKED, "--test", command];
    outputs.push((await go(w, [])).out);
    const shown = await plan(w, answers);
    outputs.push(shown.out);
    assert.match(shown.out, /not shown because it holds something private/);
    outputs.push((await doit(w, shown.code, answers)).out, (await go(w, ["try"])).out, (await go(w, ["look"])).out);
    outputs.push((await plan(w, answers)).out);

    const refused = [
      [world({ ignored: true }), ["plan", "--email", EMAIL, "--block", BLOCKED, "--test", `make && ${token}`]],
      [world({ home: { identity: { email: `${BLOCKED.toLowerCase()}@example.com x` }, personalInfo: { extraTerms: [` ${BLOCKED}`] } } }), ["plan", ...answers]],
      [world({ home: HOME_DONE, project: { commands: { test: `a && ${token}` } } }), ["plan"]],
      [world({ home: HOME_DONE, project: `{ "${token}": 1 }` }), ["plan"]],
      [world({ home: { identity: { email: "other@example.com" } } }), ["do", "000000000000", "--email", "other@example.com", "--test", command]]
    ];
    const wrongEmail = refused[4][0];
    sh(wrongEmail.repo, "config", "user.email", EMAIL);
    for (const [other, args] of refused) {
      const result = await go(other, args);
      assert.notEqual(result.status, 0, result.out);
      outputs.push(result.out);
    }
    for (const out of outputs) for (const secret of secrets) assert.ok(!out.toLowerCase().includes(secret.toLowerCase()), `${secret}: ${out}`);
  });

  describe("try", { concurrency: true }, () => {
    const MARK = `import { appendFileSync } from "node:fs";
appendFileSync("order.txt", process.argv[2] + "\\n");
console.log("LOUD-OUT");
console.error("LOUD-ERR");
process.exit(Number(process.argv[3] ?? 0));
`;
    function tryWorld(commands, options = {}) {
      const w = world({ home: { identity: { email: EMAIL } }, project: { schema: 1, commands }, ignored: true, ...options });
      writeFileSync(join(w.repo, "mark.mjs"), MARK);
      return w;
    }
    const ALL = { install: "node mark.mjs install", test: "node mark.mjs test", lint: "node mark.mjs lint", build: "node mark.mjs build" };

    test("works, in order, in the top folder, without showing output", async () => {
      const w = tryWorld(ALL), sub = join(w.repo, "src", "deep");
      mkdirSync(sub, { recursive: true });
      const before = snap(w), result = await go(w, ["try"], { cwd: sub });
      assert.deepEqual([result.status, result.lines], [0, ["install: works", "test: works", "lint: works", "build: works"]]);
      assert.equal(readFileSync(join(w.repo, "order.txt"), "utf8"), "install\ntest\nlint\nbuild\n");
      assert.ok(!existsSync(join(sub, "order.txt")));
      assert.ok(!result.out.includes("LOUD"));
      assert.deepEqual(Object.keys(snap(w)).filter(name => !(name in before)), ["repo/order.txt"]);
    });

    test("a command that fails, cannot start, or is not set gives a warning and the exit status 0", async () => {
      const w = tryWorld({ install: "node mark.mjs install 3", lint: "no-such-program-zq", build: "node mark.mjs build" });
      const before = readFileSync(projectFile(w), "utf8"), result = await go(w, ["try"]);
      assert.equal(result.status, 0);
      assert.deepEqual(result.lines, [
        "WARNING  install: failed with exit code 3. The setting is kept",
        "WARNING  test: not set, so nothing would be merged automatically",
        "WARNING  lint: could not start, or took longer than 15 minutes. The setting is kept",
        "build: works"
      ]);
      assert.equal(readFileSync(projectFile(w), "utf8"), before);
      const none = await go(tryWorld({}), ["try"]);
      assert.deepEqual(none.lines, ["install: not set", "WARNING  test: not set, so nothing would be merged automatically", "lint: not set", "build: not set"]);
    });

    const REFUSED = [
      ["the place check fails", w => sh(w.repo, "remote", "set-url", "origin", "https://gitlab.example.com/jo-example/app.git")],
      ["Git does not ignore .ronkit/", w => writeFileSync(excludeFile(w), "")],
      ["a settings file has a mistake", w => put(projectFile(w), { schema: 1, commands: ALL, limits: { parallel: 9 } })]
    ];
    for (const [name, spoil] of REFUSED) test(`refused without running anything when ${name}`, async () => {
      const w = tryWorld(ALL);
      spoil(w);
      const result = await go(w, ["try"]);
      assert.equal(result.status, 1, result.out);
      mistakes(result);
      assert.ok(!existsSync(join(w.repo, "order.txt")));
    });
  });

  describe("wrong use", { concurrency: true }, () => {
    const USES = [
      ["an unknown step", ["frobnicate"]], ["an unknown answer", ["plan", "--nope", "x"]], ["an answer without a value", ["plan", "--email"]],
      ["an answer twice", ["plan", "--test", "a", "--test", "b"]], ["the email twice", ["plan", "--email", EMAIL, "--email", EMAIL]],
      ["do without a code", ["do"]], ["try with extras", ["try", "now"]], ["a stray word", ["plan", "stray"]]
    ];
    for (const [name, args] of USES) test(`${name} gives 2 and the usage`, async () => {
      const w = world(), before = snap(w), result = await go(w, args);
      assert.equal(result.status, 2, result.out);
      assert.ok(result.lines[0].startsWith("Usage: setup"), result.out);
      assert.equal(result.lines.length, 6);
      assert.deepEqual(snap(w), before);
      assert.deepEqual(ghLog(w), []);
    });
  });
});
