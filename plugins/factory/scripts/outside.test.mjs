import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { git, github, graphql, runProject, wrapperWorks } from "./outside.mjs";

const root = mkdtempSync(join(realpathSync(tmpdir()), "outside-test-"));
after(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, "home"));
writeFileSync(join(root, "gitconfig"), "");
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: join(root, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", HOME: join(root, "home"), GIT_CEILING_DIRECTORIES: root
});
for (const name of Object.keys(process.env))
  if (/^(GIT_AUTHOR_|GIT_COMMITTER_|GIT_DIR$|GIT_WORK_TREE$|GIT_INDEX_FILE$|EMAIL$|GH_|GITHUB_TOKEN$)/.test(name)) delete process.env[name];

// A pretend `gh`: it notes what it was given and prints what the test wrote.
const LOG = join(root, "gh.log"), REPLY = join(root, "gh.reply");
mkdirSync(join(root, "bin"));
writeFileSync(join(root, "bin", "gh"), `#!/usr/bin/env node
const fs = require("node:fs");
let stdin = "";
try { stdin = fs.readFileSync(0, "utf8"); } catch {}
const env = Object.fromEntries(["GH_HOST", "GH_REPO", "GH_FORCE_TTY", "CLICOLOR_FORCE"].map(name => [name, name in process.env]));
fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ argv: process.argv.slice(2), stdin, env }) + "\\n");
const reply = JSON.parse(fs.readFileSync(${JSON.stringify(REPLY)}, "utf8"));
process.stderr.write(reply.stderr);
process.stdout.write(reply.stdout);
process.exitCode = reply.code;
`);
chmodSync(join(root, "bin", "gh"), 0o755);
const PATH = `${join(root, "bin")}${delimiter}${process.env.PATH}`;
process.env.PATH = PATH;

function reply({ status = "200 OK", scopes = "gist, repo, workflow", body = {}, eol = "\r\n", code = 0, stderr = "", raw } = {}) {
  const head = [`HTTP/2.0 ${status}`, "Content-Type: application/json", ...(scopes === null ? [] : [`X-Oauth-Scopes: ${scopes}`])];
  const stdout = raw ?? `${head.join(eol)}${eol}${eol}${typeof body === "string" ? body : JSON.stringify(body)}`;
  writeFileSync(REPLY, JSON.stringify({ stdout, code, stderr }));
  rmSync(LOG, { force: true });
}
const calls = () => existsSync(LOG) ? readFileSync(LOG, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];

const SCRIPTS = new URL("./", import.meta.url);
const SPAWNERS = /child_process|\bcluster\b|worker_threads|getBuiltinModule|process\s*\.\s*binding/;

test("detection notices every way of starting a program", () => {
  const planted = [
    'import { spawn } from "node:child_process";', `const a = ${["req", "uire"].join("")}("child_process");`, 'const b = await import("node:cluster");',
    'import { Worker } from "worker_threads";', 'process.getBuiltinModule("node:child_process");', 'process.binding("spawn_sync");',
    'process . binding("spawn_sync")'
  ];
  for (const code of planted) assert.match(code, SPAWNERS, code);
  assert.doesNotMatch('import { test } from "node:test";\nconst a = "child process";', SPAWNERS);
});

test("only outside.mjs can start a program", () => {
  const HOOKS = new URL("../hooks/", import.meta.url);
  const find = (folder, label) => existsSync(folder) ? readdirSync(folder, { recursive: true }).filter(name => name.endsWith(".mjs") && !name.endsWith(".test.mjs")).map(name => [`${label}${name}`, new URL(name, folder)]) : [];
  const files = [...find(SCRIPTS, ""), ...find(HOOKS, "hooks/")];
  assert.ok(files.some(([name]) => name === "outside.mjs"));
  const starters = files.filter(([, address]) => SPAWNERS.test(readFileSync(address, "utf8"))).map(([name]) => name);
  assert.deepEqual(starters, ["outside.mjs"]);
});

const NASTY = ["$(touch MARK)", "`touch MARK`", "a; touch MARK", "a' ; touch MARK ; '", 'a" ; touch MARK ; "', "a\ntouch MARK\n", "a && touch MARK", "a | touch MARK", "$MARK ${HOME} ~"];
const marker = join(root, "marker");

test("odd arguments reach git unchanged and run nothing", () => {
  for (const nasty of NASTY.map(arg => arg.replaceAll("MARK", marker))) {
    const { ok, out } = git(["-c", `test.value=${nasty}`, "config", "--get", "test.value"], root);
    assert.deepEqual([ok, out], [true, `${nasty}\n`]);
  }
  assert.equal(existsSync(marker), false);
});

test("odd arguments reach gh unchanged and run nothing", () => {
  reply();
  for (const nasty of NASTY.map(arg => arg.replaceAll("MARK", marker))) {
    github("jo-example/app", "GET", nasty);
    graphql("jo-example/app", nasty, { own: nasty });
  }
  const made = calls();
  assert.equal(made.length, NASTY.length * 2);
  NASTY.forEach((arg, i) => {
    const nasty = arg.replaceAll("MARK", marker);
    assert.ok(made[i * 2].argv.includes(`repos/jo-example/app/${nasty}`));
    const sent = JSON.parse(made[i * 2 + 1].stdin);
    assert.deepEqual([sent.query, sent.variables.own], [nasty, nasty]);
  });
  assert.equal(existsSync(marker), false);
});

test("git says what happened", () => {
  const outside = mkdtempSync(join(root, "plain-"));
  assert.deepEqual(git(["config", "--get", "user.name"], outside), { ok: false, code: 1, out: "" });
  const missing = git(["rev-parse", "--verify", "nothing"], outside);
  assert.deepEqual([missing.ok, missing.code, missing.out], [false, 128, ""]);
  const fine = git(["--version"], outside);
  assert.deepEqual([fine.ok, fine.code, fine.out.startsWith("git version")], [true, 0, true]);
});

test("git gives code null when the program is missing", () => {
  process.env.PATH = join(root, "nowhere");
  try {
    assert.deepEqual(git(["--version"], root), { ok: false, code: null, out: "" });
  } finally {
    process.env.PATH = PATH;
  }
});

const CALLS = [
  ["GET", "issues/1", undefined], ["POST", "issues/1/labels", { labels: ["a"] }], ["PATCH", "pulls/2", { title: "t" }],
  ["DELETE", "issues/1/labels/a", undefined], ["PUT", "pulls/2/merge", {}]
];

test("every call names github.com and the repo", () => {
  reply();
  for (const [method, path, body] of CALLS) github("jo-example/app", method, path, body);
  graphql("jo-example/app", "query { viewer { login } }");
  const made = calls();
  assert.equal(made.length, CALLS.length + 1);
  made.forEach(({ argv }) => assert.deepEqual(argv.slice(0, 4), ["api", "--hostname", "github.com", "--include"]));
  CALLS.forEach(([method, path], i) => {
    const { argv } = made[i];
    assert.deepEqual(argv.slice(4, 7), ["--method", method, `repos/jo-example/app/${path}`]);
  });
  assert.deepEqual(made.at(-1).argv.slice(4, 7), ["--method", "POST", "graphql"]);
  assert.deepEqual(JSON.parse(made.at(-1).stdin).variables, { owner: "jo-example", name: "app" });
});

test("a query cannot replace the owner or the name", () => {
  reply();
  graphql("jo-example/app", "q", { owner: "evil", name: "other", first: 5 });
  assert.deepEqual(JSON.parse(calls()[0].stdin).variables, { first: 5, owner: "jo-example", name: "app" });
});

test("gh is not given variables that change where it goes", () => {
  reply();
  Object.assign(process.env, { GH_HOST: "evil.example", GH_REPO: "evil/other", GH_FORCE_TTY: "1", CLICOLOR_FORCE: "1" });
  try {
    github("jo-example/app", "GET", "issues");
  } finally {
    for (const name of ["GH_HOST", "GH_REPO", "GH_FORCE_TTY", "CLICOLOR_FORCE"]) delete process.env[name];
  }
  assert.deepEqual(calls()[0].env, { GH_HOST: false, GH_REPO: false, GH_FORCE_TTY: false, CLICOLOR_FORCE: false });
});

test("a body goes on stdin as JSON and not in the arguments", () => {
  reply();
  const body = { title: "Fix $(it)", labels: ["a", "b"] };
  github("jo-example/app", "POST", "issues", body);
  const [{ argv, stdin }] = calls();
  assert.deepEqual(argv.slice(-2), ["--input", "-"]);
  assert.deepEqual(JSON.parse(stdin), body);
  assert.ok(!argv.join(" ").includes("Fix"));
});

test("no body means no --input and nothing on stdin", () => {
  reply();
  github("jo-example/app", "GET", "issues");
  const [{ argv, stdin }] = calls();
  assert.ok(!argv.includes("--input"));
  assert.equal(stdin, "");
});

const GOOD = { id: 7, title: "x" };
const FAILED = { message: "Not Found", status: "404" };
const GRAPHQL_FAILED = { data: null, errors: [{ type: "NOT_FOUND", message: "Could not resolve" }] };
const REPLIES = [
  ["a normal reply", { body: GOOD }, { ok: true, status: 200, scopes: ["gist", "repo", "workflow"], data: GOOD }],
  ["a created reply", { status: "201 Created", body: GOOD }, { ok: true, status: 201, scopes: ["gist", "repo", "workflow"], data: GOOD }],
  ["an empty reply body", { status: "204 No Content", body: "" }, { ok: true, status: 204, scopes: ["gist", "repo", "workflow"], data: null }],
  ["not found, with exit 1", { status: "404 Not Found", body: FAILED, code: 1 }, { ok: false, status: 404, scopes: ["gist", "repo", "workflow"], data: FAILED }],
  ["a refusal, with exit 1", { status: "403 Forbidden", body: FAILED, code: 1 }, { ok: false, status: 403, scopes: ["gist", "repo", "workflow"], data: FAILED }],
  ["a GraphQL error with HTTP 200 and exit 1", { body: GRAPHQL_FAILED, code: 1 }, { ok: false, status: 200, scopes: ["gist", "repo", "workflow"], data: GRAPHQL_FAILED }],
  ["a 2xx reply with exit 1", { body: GOOD, code: 1 }, { ok: false, status: 200, scopes: ["gist", "repo", "workflow"], data: GOOD }],
  ["no output at all", { raw: "", code: 1 }, { ok: false, status: 0, scopes: [], data: null }],
  ["no output and exit 0", { raw: "" }, { ok: false, status: 0, scopes: [], data: null }],
  ["a body that is not JSON", { body: "<html>Bad gateway</html>" }, { ok: true, status: 200, scopes: ["gist", "repo", "workflow"], data: null }],
  ["a 502 that is not JSON", { status: "502 Bad Gateway", body: "<html></html>", code: 1 }, { ok: false, status: 502, scopes: ["gist", "repo", "workflow"], data: null }],
  ["only a status line", { raw: "HTTP/2.0 200 OK\r\n\r\n" }, { ok: true, status: 200, scopes: [], data: null }],
  ["line ends of \\n", { eol: "\n", body: GOOD }, { ok: true, status: 200, scopes: ["gist", "repo", "workflow"], data: GOOD }],
  ["line ends of \\n and an error", { eol: "\n", status: "404 Not Found", body: FAILED, code: 1 }, { ok: false, status: 404, scopes: ["gist", "repo", "workflow"], data: FAILED }],
  ["HTTP/1.1", { raw: `HTTP/1.1 200 OK\r\nX-Oauth-Scopes: repo\r\n\r\n${JSON.stringify(GOOD)}` }, { ok: true, status: 200, scopes: ["repo"], data: GOOD }],
  ["a body with a blank line in it", { body: "{\n\n\"id\":\r\n\r\n7}" }, { ok: true, status: 200, scopes: ["gist", "repo", "workflow"], data: { id: 7 } }]
];

test("replies are read as they come", () => {
  for (const [name, options, expected] of REPLIES) {
    reply(options);
    assert.deepEqual(github("jo-example/app", "GET", "issues/1"), expected, name);
    reply(options);
    assert.deepEqual(graphql("jo-example/app", "q"), expected, name);
  }
});

const SCOPES = [
  ["gist, repo, workflow", ["gist", "repo", "workflow"]], ["repo", ["repo"]], ["public_repo,repo:status", ["public_repo", "repo:status"]],
  ["  repo ,  ", ["repo"]], ["", []], [null, []]
];

test("scopes are read from the header", () => {
  for (const [header, expected] of SCOPES) {
    reply({ scopes: header });
    assert.deepEqual(github("jo-example/app", "GET", "x").scopes, expected, String(header));
  }
  reply({ raw: "HTTP/2.0 200 OK\r\nx-oauth-scopes: repo\r\n\r\n{}" });
  assert.deepEqual(github("jo-example/app", "GET", "x").scopes, ["repo"]);
});

test("scopes in the body are not taken for the header", () => {
  for (const eol of ["\r\n", "\n"]) {
    reply({ scopes: null, eol, body: { note: "x-oauth-scopes: repo" } });
    assert.deepEqual(github("jo-example/app", "GET", "x").scopes, []);
    reply({ scopes: null, eol, body: "x-oauth-scopes: repo\nX-Oauth-Scopes: repo" });
    assert.deepEqual(github("jo-example/app", "GET", "x").scopes, []);
    reply({ scopes: "gist", eol, body: "\nX-Oauth-Scopes: repo" });
    assert.deepEqual(github("jo-example/app", "GET", "x").scopes, ["gist"]);
  }
});

test("what the programs write as errors never appears in a result", () => {
  const secret = "hunter2 jo@example.com";
  for (const options of [{ stderr: secret }, { code: 1, status: "404 Not Found", body: FAILED, stderr: secret }, { raw: "", code: 1, stderr: secret }]) {
    reply(options);
    assert.ok(!JSON.stringify(github("jo-example/app", "GET", "x")).includes("hunter2"));
    assert.ok(!JSON.stringify(graphql("jo-example/app", "q")).includes("hunter2"));
  }
  const failed = git(["rev-parse", "--verify", "jo@example.com"], root);
  assert.deepEqual(failed, { ok: false, code: 128, out: "" });
});

test("a repo that is not owner/name is refused", () => {
  reply();
  const bad = ["a", "a/b/c", "a/b?x", "a/.", "a/..", "-", "a/b\n", "\na/b", "{owner}/{repo}", "", "a/", "/b", "a b/c", "a/b c", "a/b#c", "a/b%2F", "a\\b", "a/b;ls", "a/$(b)", "ä/b", "a@b/c", " a/b", "a/b "];
  for (const repo of bad) {
    assert.throws(() => github(repo, "GET", "issues"), TypeError, JSON.stringify(repo));
    assert.throws(() => graphql(repo, "q"), TypeError, JSON.stringify(repo));
  }
  assert.throws(() => github(undefined, "GET", "x"), TypeError);
  assert.throws(() => graphql(null, "q"), TypeError);
  assert.deepEqual(calls(), []);
});

test("ordinary repo names are accepted", () => {
  reply();
  for (const repo of ["a/b", "jo-example/app", "Jo-9/my_app.js", "x/.github", "x/a-b.c_d"]) assert.equal(github(repo, "GET", "x").ok, true, repo);
});

const NODE = process.execPath;

test("a project command gives its exit code", () => {
  for (const code of [0, 1, 7, 255]) assert.equal(runProject([NODE, "-e", `process.exit(${code})`], root, 1), code);
});

test("a project command gets its arguments unchanged, with no shell", () => {
  const out = join(root, "args.json"), marker = join(root, "run-marker");
  const args = [...NASTY.map(arg => arg.replaceAll("MARK", marker)), "", " a  b ", "*", "~", "--", "-e"];
  const script = `require("node:fs").writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(1)))`;
  assert.equal(runProject([NODE, "-e", script, ...args], root, 1), 0);
  assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), args);
  assert.equal(existsSync(marker), false);
});

test("a project command that is missing gives null", () => {
  assert.equal(runProject(["no-such-program-zq", "a"], root, 1), null);
  assert.equal(runProject([join(root, "nowhere", "run")], root, 1), null);
});

test("a project command that takes too long gives null", () => {
  const started = Date.now();
  assert.equal(runProject([NODE, "-e", "setTimeout(() => {}, 20000)"], root, 0.02), null);
  assert.ok(Date.now() - started < 10000);
});

test("a project command runs in the given folder", () => {
  const folder = mkdtempSync(join(root, "run-in-"));
  assert.equal(runProject([NODE, "-e", 'require("node:fs").writeFileSync("here.txt", "x")'], folder, 1), 0);
  assert.deepEqual(readdirSync(folder), ["here.txt"]);
});

test("a project command's output reaches neither stdout nor stderr", () => {
  const url = new URL("./outside.mjs", import.meta.url).href;
  const loud = "console.log('LOUD-OUT'); console.error('LOUD-ERR')";
  const script = `import { runProject } from ${JSON.stringify(url)}; process.exitCode = runProject([process.execPath, "-e", ${JSON.stringify(loud)}], ${JSON.stringify(root)}, 1);`;
  const { status, stdout, stderr } = spawnSync(NODE, ["--input-type=module", "-e", script], { encoding: "utf8" });
  assert.deepEqual([status, stdout, stderr], [0, "", ""]);
});

const GIT_IDENTITY = [["user.name", "t"], ["user.email", "t@example.com"]];
function repo(name) {
  const folder = join(root, name);
  mkdirSync(folder);
  spawnSync("git", ["init", "-q"], { cwd: folder });
  for (const [key, value] of GIT_IDENTITY) spawnSync("git", ["config", key, value], { cwd: folder });
  return folder;
}
const plant = (file, mark) => {
  writeFileSync(file, `#!/bin/sh\ntouch ${JSON.stringify(mark)}\n`);
  chmodSync(file, 0o755);
};
const COMMIT = ["git", "commit", "-q", "--allow-empty", "-m", "x"];

test("git ignores hooks and a file watcher that a repo has planted", () => {
  const folder = repo("planted");
  const hookMark = join(root, "hook-mark"), watchMark = join(root, "watch-mark");
  plant(join(folder, ".git", "hooks", "pre-commit"), hookMark);
  plant(join(folder, "watch.sh"), watchMark);
  spawnSync("git", ["config", "core.fsmonitor", join(folder, "watch.sh")], { cwd: folder });
  assert.equal(git(["commit", "-q", "--allow-empty", "-m", "x"], folder).ok, true);
  assert.equal(git(["status"], folder).ok, true);
  assert.deepEqual([existsSync(hookMark), existsSync(watchMark)], [false, false]);
  spawnSync("git", ["commit", "-q", "--allow-empty", "-m", "y"], { cwd: folder });
  spawnSync("git", ["status"], { cwd: folder });
  assert.deepEqual([existsSync(hookMark), existsSync(watchMark)], [true, true], "the planted programs do run when git is started plainly");
});

test("git takes a time limit in minutes", () => {
  const started = Date.now();
  assert.deepEqual(git(["-c", "alias.slow=!exec sleep 20", "slow"], root, { minutes: 0.01 }), { ok: false, code: null, out: "" });
  assert.ok(Date.now() - started < 10000);
});

const LOGINS = { GH_TOKEN: "a", GITHUB_TOKEN: "b", GH_ENTERPRISE_TOKEN: "c", SSH_AUTH_SOCK: "/tmp/agent", SSH_ASKPASS: "/tmp/ask", GIT_SSH: "/tmp/ssh", GIT_CONFIG_PARAMETERS: "'user.name=x'" };
const dump = path => `require("node:fs").writeFileSync(${JSON.stringify(path)}, JSON.stringify(process.env))`;

test("a project command has no login, and git itself keeps its environment", () => {
  const file = join(root, "env.json");
  Object.assign(process.env, LOGINS);
  try {
    assert.equal(runProject([NODE, "-e", dump(file)], root, 1), 0);
    const seen = JSON.parse(readFileSync(file, "utf8"));
    for (const name of Object.keys(LOGINS)) assert.equal(name in seen, false, name);
    assert.deepEqual([seen.GIT_TERMINAL_PROMPT, seen.GH_PROMPT_DISABLED, seen.GH_CONFIG_DIR], ["0", "1", "/var/empty"]);
    const own = git(["-c", "alias.env=!env", "env"], root).out;
    assert.match(own, /^GH_TOKEN=a$/m);
    assert.doesNotMatch(own, /^GIT_CONFIG_COUNT=|^GIT_ASKPASS=/m);
  } finally {
    for (const name of Object.keys(LOGINS)) delete process.env[name];
  }
});

test("a project command cannot use the owner's git credential helpers", () => {
  const mark = join(root, "helper-mark"), helper = join(root, "helper.sh");
  writeFileSync(helper, `#!/bin/sh\ntouch ${mark}\necho username=jo\necho password=SECRET\n`);
  chmodSync(helper, 0o755);
  writeFileSync(join(root, "gitconfig"), `[credential]\n\thelper = ${helper}\n[credential "https://example.com"]\n\thelper = ${helper}\n`);
  const ask = ["/bin/sh", "-c", 'printf "protocol=https\\nhost=example.com\\n\\n" | git credential fill'];
  try {
    const plain = spawnSync(ask[0], ask.slice(1), { encoding: "utf8" });
    assert.match(plain.stdout, /password=SECRET/, "the helper is used when git is started plainly");
    rmSync(mark);
    const kept = join(root, "credential.out");
    assert.notEqual(runProject(ask, root, 1, { keepIn: kept }), 0);
    assert.doesNotMatch(readFileSync(kept, "utf8"), /SECRET/);
    assert.equal(existsSync(mark), false);
  } finally {
    writeFileSync(join(root, "gitconfig"), "");
  }
});

test("planted hooks do not run when a project command commits", () => {
  const folder = repo("commit-by-command");
  const mark = join(root, "command-mark");
  plant(join(folder, ".git", "hooks", "pre-commit"), mark);
  assert.equal(runProject(COMMIT, folder, 1), 0);
  assert.equal(existsSync(mark), false);
  assert.match(git(["log", "--format=%s"], folder).out, /^x\n$/);
});

test("keepIn holds stdout and stderr, replaces what was there and is for the owner only", () => {
  const file = join(root, "kept.txt");
  assert.equal(runProject([NODE, "-e", "console.log('OUT-LINE'); console.error('ERR-LINE')"], root, 1, { keepIn: file }), 0);
  const kept = readFileSync(file, "utf8");
  assert.ok(kept.includes("OUT-LINE") && kept.includes("ERR-LINE"));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  chmodSync(file, 0o644);
  assert.equal(runProject([NODE, "-e", "console.log('SECOND')"], root, 1, { keepIn: file }), 0);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(readFileSync(file, "utf8"), "SECOND\n");
});

test("what a command that takes too long started is stopped with it", async () => {
  const pidFile = join(root, "child.pid");
  const script = `const c = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); setTimeout(() => {}, 30000)`;
  assert.equal(runProject([NODE, "-e", script], root, 0.05), null);
  const pid = Number(readFileSync(pidFile, "utf8"));
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  try {
    for (let i = 0; i < 40 && alive(); i++) await new Promise(done => setTimeout(done, 50));
    assert.equal(alive(), false);
  } finally {
    try { process.kill(pid, "SIGKILL"); } catch {}
  }
});

// The wrapper is macOS's own. Temporary folders are always writable inside it, so the test folder is in this plugin.
const MAC = { skip: process.platform !== "darwin" && "needs macOS" };
const OTHER = { skip: process.platform === "darwin" && "needs another system than macOS" };
const PLUGIN_FOLDER = fileURLToPath(new URL("../", import.meta.url));
const base = mkdtempSync(join(PLUGIN_FOLDER, ".test-"));
after(() => rmSync(base, { recursive: true, force: true }));
const WORK = join(base, "work \"q\" (b) [c] 'd'"), EXTRA = join(base, "extra"), AWAY = join(base, "away");
for (const folder of [WORK, EXTRA, AWAY]) mkdirSync(folder);
symlinkSync(AWAY, join(WORK, "link"));
const WRAPPER = { writable: [EXTRA] };
const inside = (words, options = WRAPPER, keepIn = null) => runProject(words, WORK, 1, { wrapper: options, keepIn });
const WRITE = file => ["/bin/sh", "-c", 'echo x > "$1"', "sh", file];

test("in the wrapper a command writes in its folder and in `writable`, and nowhere else", MAC, () => {
  const cases = [
    ["its folder", join(WORK, "a.txt"), true], ["a writable folder", join(EXTRA, "a.txt"), true], ["a folder next to it", join(AWAY, "a.txt"), false],
    ["the plugin folder", join(base, "a.txt"), false], ["a link in its folder", join(WORK, "link", "a.txt"), false]
  ];
  for (const [label, file, allowed] of cases) {
    assert.equal(inside(WRITE(file)) === 0, allowed, label);
    assert.equal(existsSync(file), allowed, label);
  }
});

test("in the wrapper exit codes pass through, and a missing program gives null", MAC, () => {
  for (const code of [0, 1, 7]) assert.equal(inside(["/bin/sh", "-c", `exit ${code}`]), code);
  assert.equal(inside([join(base, "no-such-program")]), null);
});

test("in the wrapper the secrets of the home folder cannot be read", MAC, () => {
  const home = process.env.HOME;
  const secrets = [".ssh/id_test", ".config/gh/hosts.yml", ".netrc", ".git-credentials"];
  for (const secret of secrets) {
    mkdirSync(join(home, secret, ".."), { recursive: true });
    writeFileSync(join(home, secret), "SECRET-VALUE");
  }
  writeFileSync(join(home, "readable"), "SECRET-VALUE");
  const kept = join(root, "secrets.out");
  for (const secret of secrets) {
    assert.notEqual(inside(["/bin/cat", join(home, secret)], WRAPPER, kept), 0, secret);
    assert.doesNotMatch(readFileSync(kept, "utf8"), /SECRET-VALUE/, secret);
  }
  assert.equal(inside(["/bin/cat", join(home, "readable")], WRAPPER, kept), 0);
  assert.match(readFileSync(kept, "utf8"), /SECRET-VALUE/);
});

test("in the wrapper this computer can be reached and nothing else", MAC, async () => {
  const server = spawn(NODE, ["-e", 'const s = require("node:http").createServer((q, r) => r.end("HELLO-LOCAL")); s.listen(0, "127.0.0.1", () => console.log(s.address().port));'], { stdio: ["ignore", "pipe", "ignore"] });
  try {
    const port = await new Promise(done => server.stdout.once("data", data => done(Number(data))));
    const kept = join(root, "net.out");
    assert.equal(inside(["/usr/bin/curl", "-sS", "--max-time", "5", `http://127.0.0.1:${port}/`], WRAPPER, kept), 0);
    assert.equal(readFileSync(kept, "utf8"), "HELLO-LOCAL");
    const started = Date.now();
    const reach = 'require("node:net").connect(80, "192.0.2.1").setTimeout(5000, () => process.exit(4)).on("error", e => { console.log(e.code); process.exit(3); })';
    assert.equal(inside([NODE, "-e", reach], WRAPPER, kept), 3);
    assert.equal(readFileSync(kept, "utf8"), "EPERM\n");
    assert.ok(Date.now() - started < 4000);
  } finally {
    server.kill();
  }
});

test("in the wrapper a folder name cannot add a rule", MAC, () => {
  const rule = join(base, 'x") (allow file-write*) (subpath ("y');
  mkdirSync(rule);
  const away = join(AWAY, "rule.txt");
  assert.equal(wrapperWorks(rule, {}), true);
  assert.notEqual(runProject(WRITE(away), rule, 1, { wrapper: {} }), 0);
  assert.equal(existsSync(away), false);
  assert.equal(runProject(WRITE(join(rule, "in.txt")), rule, 1, { wrapper: {} }), 0);
});

test("the wrapper is not used when it does not hold", MAC, () => {
  const mark = join(WORK, "ran.txt");
  assert.equal(wrapperWorks(WORK, WRAPPER), true);
  assert.equal(wrapperWorks(join(base, "missing"), {}), false);
  const own = { writable: [fileURLToPath(new URL("./", import.meta.url))] };
  assert.equal(wrapperWorks(WORK, own), false);
  assert.equal(runProject(WRITE(mark), WORK, 1, { wrapper: own }), null);
  assert.equal(runProject(WRITE(mark), join(base, "missing"), 1, { wrapper: {} }), null);
  assert.equal(existsSync(mark), false);
});

test("without macOS there is no wrapper and nothing runs in it", OTHER, () => {
  const mark = join(root, "other-mark");
  assert.equal(wrapperWorks(root, {}), false);
  assert.equal(runProject(WRITE(mark), root, 1, { wrapper: {} }), null);
  assert.equal(existsSync(mark), false);
});
