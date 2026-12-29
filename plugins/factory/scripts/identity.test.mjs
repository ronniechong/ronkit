import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { checkPlace, repoFolder } from "./identity.mjs";

const root = mkdtempSync(join(realpathSync(tmpdir()), "identity-test-"));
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
process.env.PATH = `${join(root, "bin")}${delimiter}${process.env.PATH}`;

const OWNER = "jo-example", EMAIL = "jo@example.com", OTHER_EMAIL = "jo-other@example.com", PASSWORD = "pw-s3cret";
const ADDRESS = `https://github.com/${OWNER}/app.git`;

function reply({ login = OWNER, owner = OWNER, name = `${OWNER}/app`, found = true, scopes = "gist, repo, workflow", body, code = 0, raw } = {}) {
  const data = body ?? { data: { viewer: { login }, repository: found ? { nameWithOwner: name, owner: { login: owner } } : null } };
  const head = ["HTTP/2.0 200 OK", "Content-Type: application/json", ...(scopes === null ? [] : [`X-Oauth-Scopes: ${scopes}`])];
  writeFileSync(REPLY, JSON.stringify({ stdout: raw ?? `${head.join("\r\n")}\r\n\r\n${JSON.stringify(data)}`, code, stderr: "" }));
  rmSync(LOG, { force: true });
}
const calls = () => existsSync(LOG) ? readFileSync(LOG, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];

function sh(cwd, ...args) {
  const { status, stdout, stderr } = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(status, 0, `git ${args.join(" ")}: ${stderr}`);
  return stdout;
}

function build(dir, commit) {
  mkdirSync(dir);
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "remote", "add", "origin", ADDRESS);
  sh(dir, "config", "user.email", EMAIL);
  sh(dir, "config", "user.name", "Jo Example");
  sh(dir, "config", "commit.gpgsign", "false");
  writeFileSync(join(dir, ".git", "info", "exclude"), ".ronkit/\n");
  if (commit) sh(dir, "commit", "-q", "--allow-empty", "-m", "start");
}
const TEMPLATE = join(root, "template");
build(TEMPLATE, true);

let count = 0;
function goodRepo({ commit = true } = {}) {
  const dir = join(root, `repo-${count++}`);
  if (commit) cpSync(TEMPLATE, dir, { recursive: true });
  else build(dir, false);
  return dir;
}
const blob = (dir, text) => spawnSync("git", ["hash-object", "-w", "--stdin"], { cwd: dir, input: text, encoding: "utf8" }).stdout.trim();
const track = (dir, path) => sh(dir, "update-index", "--add", "--cacheinfo", `100644,${blob(dir, "x\n")},${path}`);
const exclude = (dir, text) => writeFileSync(join(dir, ".git", "info", "exclude"), text);
const remote = (dir, address) => sh(dir, "remote", "set-url", "origin", address);

const seen = [];
function look(dir, { email = EMAIL, cwd = dir, env = {} } = {}) {
  const config = readFileSync(join(dir, ".git", "config"));
  const status = spawnSync("git", ["status", "--porcelain", "--ignored"], { cwd: dir, encoding: "utf8" }).stdout;
  const before = Object.fromEntries(Object.keys(env).map(name => [name, process.env[name]]));
  Object.assign(process.env, env);
  let result;
  try {
    result = checkPlace(cwd, email);
  } finally {
    for (const [name, value] of Object.entries(before)) value === undefined ? delete process.env[name] : process.env[name] = value;
  }
  assert.deepEqual(readFileSync(join(dir, ".git", "config")), config, ".git/config changed");
  assert.equal(spawnSync("git", ["status", "--porcelain", "--ignored"], { cwd: dir, encoding: "utf8" }).stdout, status, "status changed");
  seen.push(result);
  return result;
}
const texts = result => result.problems.map(({ text }) => text);
function expectProblems(result, expected) {
  assert.equal(result.problems.length, expected.length, JSON.stringify(texts(result)));
  expected.forEach((part, i) => assert.ok(result.problems[i].text.includes(part), `${part} not in ${result.problems[i].text}`));
}

const NOT_GITHUB = "not on github.com", NO_ORIGIN = "no remote named origin", MANY = "more than one repo", PUSH_DEFAULT = "remote.pushDefault names another";
const PUSH_REMOTE = "this branch pushes to another", FOLLOWS = "follows another remote", AUTHOR = "another author email", COMMITTER = "another committer email";
const LACKS = "lacks the \"repo\" permission", HIDDEN = "cannot see this repo", NOT_OWNER = "does not own this repo", NO_VIEWER = "did not say who";
const UNREACHED = "could not be reached", TRACKED = "Git tracks files in .ronkit/", NOT_IGNORED = "does not ignore .ronkit/";

test("a good repo has no problems", () => {
  reply();
  const dir = goodRepo();
  const result = look(dir);
  assert.deepEqual(result, { folder: dir, repo: `${OWNER}/app`, problems: [] });
  const [{ argv, stdin }] = calls();
  assert.deepEqual(argv.slice(0, 3), ["api", "--hostname", "github.com"]);
  assert.deepEqual(JSON.parse(stdin).variables, { owner: OWNER, name: "app" });
});

const ACCEPTED = [
  "https://github.com/jo-example/app", "https://github.com/jo-example/app.git", "https://github.com/jo-example/app/", "https://github.com/jo-example/app.git/",
  "https://jo@github.com/jo-example/app.git", `https://jo:${PASSWORD}@github.com/jo-example/app.git`, "https://github.com:443/jo-example/app.git",
  "https://GitHub.COM/jo-example/app.git", "ssh://git@github.com/jo-example/app.git", "ssh://github.com/jo-example/app", "ssh://git@github.com:22/jo-example/app.git",
  "git@github.com:jo-example/app.git", "git@github.com:jo-example/app", "github.com:jo-example/app", "github.com:jo-example/app.git"
];

test("addresses on github.com are accepted and give the repo", () => {
  for (const address of ACCEPTED) {
    reply();
    const dir = goodRepo();
    remote(dir, address);
    const result = look(dir);
    assert.deepEqual([address, result.problems, result.repo], [address, [], `${OWNER}/app`]);
    assert.deepEqual(JSON.parse(calls()[0].stdin).variables, { owner: OWNER, name: "app" }, address);
  }
});

const REFUSED = [
  "https://gitlab.example.com/jo-example/app.git", "https://example.com/jo-example/app", "https://github.com.evil.example/jo-example/app",
  "https://evil.example/github.com/jo-example/app", "https://github.com@evil.example/jo-example/app", "https://github.com\\@evil.example/jo-example/app",
  `https://jo:${PASSWORD}@evil.example/jo-example/app`, "http://github.com/jo-example/app", "git://github.com/jo-example/app.git", "/srv/git/jo-example/app.git",
  "../jo-example/app", "/tmp/github.com:jo-example/app", "https://github.com:8443/jo-example/app", "ssh://git@github.com:2222/jo-example/app",
  "github.com-alias:jo-example/app", "git@github.com-alias:jo-example/app.git", "https://github.com/jo-example/app/extra", "git@github.com:jo-example/app/extra",
  "https://github.com/jo-example", "https://github.com/jo-example/app?x=1", "https://github.com/jo-example/app#top", "https://github.com/jo-example/app.git?x=1",
  "https://githubxcom/jo-example/app", "ssh://git@githubxcom/jo-example/app", "git@githubxcom:jo-example/app",
  "/srv/https://github.com/jo-example/app", "/srv/ssh://github.com/jo-example/app", "ext::https://github.com/jo-example/app",
  "evil.example:jo-example/app", "https://evil.example@github.com.evil.example/jo-example/app"
];

test("other addresses are refused and gh is never called", () => {
  for (const address of REFUSED) {
    reply();
    const dir = goodRepo();
    remote(dir, address);
    const result = look(dir);
    assert.equal(result.repo, null, address);
    expectProblems(result, [NOT_GITHUB]);
    assert.deepEqual(calls(), [], address);
  }
});

const ROWS = [];
const row = (name, setup, problems, { repo = null, email = EMAIL, env, gh = true } = {}) => ROWS.push({ name, setup, problems, repo, email, env, gh });
const GOOD = `${OWNER}/app`;
const config = (...args) => dir => sh(dir, "config", ...args);

row("a push address that differs from the address", dir => sh(dir, "remote", "set-url", "--push", "origin", "https://evil.example/jo-example/app"), [NOT_GITHUB], { gh: false });
row("a push address that is fine while the address is not", dir => { remote(dir, "https://evil.example/jo-example/app"); sh(dir, "remote", "set-url", "--push", "origin", ADDRESS); }, [], { repo: GOOD });
row("two push addresses, the second elsewhere", dir => { sh(dir, "config", "--add", "remote.origin.pushurl", ADDRESS); sh(dir, "config", "--add", "remote.origin.pushurl", "https://evil.example/jo-example/app"); }, [NOT_GITHUB], { gh: false });
row("two push addresses, the first elsewhere", dir => { sh(dir, "config", "--add", "remote.origin.pushurl", "https://evil.example/jo-example/app"); sh(dir, "config", "--add", "remote.origin.pushurl", ADDRESS); }, [NOT_GITHUB], { gh: false });
row("two push addresses on github.com for different repos", dir => { sh(dir, "config", "--add", "remote.origin.pushurl", ADDRESS); sh(dir, "config", "--add", "remote.origin.pushurl", "https://github.com/jo-example/other.git"); }, [MANY], { gh: false });
row("two push addresses for the same repo", dir => { sh(dir, "config", "--add", "remote.origin.pushurl", ADDRESS); sh(dir, "config", "--add", "remote.origin.pushurl", "git@github.com:jo-example/app"); }, [], { repo: GOOD });
row("two push addresses for the same repo in other capitals", dir => { sh(dir, "config", "--add", "remote.origin.pushurl", ADDRESS); sh(dir, "config", "--add", "remote.origin.pushurl", "https://github.com/Jo-Example/App"); }, [], { repo: GOOD });
row("insteadOf sends the address elsewhere", config("url.https://evil.example/.insteadOf", "https://github.com/"), [NOT_GITHUB], { gh: false });
row("pushInsteadOf sends pushes elsewhere", config("url.https://evil.example/.pushInsteadOf", "https://github.com/"), [NOT_GITHUB], { gh: false });
row("insteadOf turns another address into github.com", dir => { remote(dir, "gh:jo-example/app"); sh(dir, "config", "url.https://github.com/.insteadOf", "gh:"); }, [], { repo: GOOD });
row("no origin", dir => sh(dir, "remote", "remove", "origin"), [NO_ORIGIN], { gh: false });
row("the only remote is named upstream", dir => sh(dir, "remote", "rename", "origin", "upstream"), [NO_ORIGIN], { gh: false });

row("pushDefault names another remote", config("remote.pushDefault", "fork"), [PUSH_DEFAULT], { repo: GOOD });
row("pushDefault names origin", config("remote.pushDefault", "origin"), [], { repo: GOOD });
row("pushDefault is empty", config("remote.pushDefault", ""), [PUSH_DEFAULT], { repo: GOOD });
row("pushRemote names another remote on this branch", config("branch.main.pushRemote", "fork"), [PUSH_REMOTE], { repo: GOOD });
row("pushRemote names origin on this branch", config("branch.main.pushRemote", "origin"), [], { repo: GOOD });
row("pushRemote is empty on this branch", config("branch.main.pushRemote", ""), [PUSH_REMOTE], { repo: GOOD });
row("pushRemote names another remote on another branch", config("branch.other.pushRemote", "fork"), [], { repo: GOOD });
row("pushDefault is origin but pushRemote is another remote", dir => { sh(dir, "config", "remote.pushDefault", "origin"); sh(dir, "config", "branch.main.pushRemote", "fork"); }, [PUSH_REMOTE], { repo: GOOD });
row("the branch follows another remote", config("branch.main.remote", "fork"), [FOLLOWS], { repo: GOOD });
row("the branch follows another remote and pushDefault is origin", dir => { sh(dir, "config", "branch.main.remote", "fork"); sh(dir, "config", "remote.pushDefault", "origin"); }, [], { repo: GOOD });
row("the branch follows another remote and its pushRemote is origin", dir => { sh(dir, "config", "branch.main.remote", "fork"); sh(dir, "config", "branch.main.pushRemote", "origin"); }, [], { repo: GOOD });
row("the branch follows origin", config("branch.main.remote", "origin"), [], { repo: GOOD });
row("the branch follows this repo", config("branch.main.remote", "."), [], { repo: GOOD });
row("the branch follows another remote on another branch", config("branch.other.remote", "fork"), [], { repo: GOOD });
row("the branch follows an empty remote", config("branch.main.remote", ""), [FOLLOWS], { repo: GOOD });
row("detached HEAD", dir => { sh(dir, "config", "branch.main.pushRemote", "fork"); sh(dir, "checkout", "-q", "--detach"); }, [], { repo: GOOD });
row("a branch with dots and slashes is fine", dir => { sh(dir, "checkout", "-q", "-b", "feature/v1.2/x.y"); sh(dir, "config", "branch.feature/v1.2/x.y.pushRemote", "origin"); }, [], { repo: GOOD });
row("a branch with dots and slashes pushes elsewhere", dir => { sh(dir, "checkout", "-q", "-b", "feature/v1.2/x.y"); sh(dir, "config", "branch.feature/v1.2/x.y.pushRemote", "fork"); }, [PUSH_REMOTE], { repo: GOOD });
row("a branch with dots and slashes follows another remote", dir => { sh(dir, "checkout", "-q", "-b", "feature/v1.2/x.y"); sh(dir, "config", "branch.feature/v1.2/x.y.remote", "fork"); }, [FOLLOWS], { repo: GOOD });

row("the author email is another one", config("author.email", OTHER_EMAIL), [AUTHOR], { repo: GOOD });
row("the committer email is another one", config("committer.email", OTHER_EMAIL), [COMMITTER], { repo: GOOD });
row("author.email is the right one", config("author.email", EMAIL), [], { repo: GOOD });
row("user.email is another one", config("user.email", OTHER_EMAIL), [AUTHOR, COMMITTER], { repo: GOOD });
row("user.email has other capitals", config("user.email", "Jo@example.com"), [AUTHOR, COMMITTER], { repo: GOOD });
row("the setting has other capitals", () => {}, [AUTHOR, COMMITTER], { repo: GOOD, email: "JO@example.com" });
row("GIT_AUTHOR_EMAIL is another one", () => {}, [AUTHOR], { repo: GOOD, env: { GIT_AUTHOR_EMAIL: OTHER_EMAIL } });
row("GIT_COMMITTER_EMAIL is another one", () => {}, [COMMITTER], { repo: GOOD, env: { GIT_COMMITTER_EMAIL: OTHER_EMAIL } });
row("both variables are another one", () => {}, [AUTHOR, COMMITTER], { repo: GOOD, env: { GIT_AUTHOR_EMAIL: OTHER_EMAIL, GIT_COMMITTER_EMAIL: OTHER_EMAIL } });
row("GIT_AUTHOR_EMAIL is the right one", config("user.email", OTHER_EMAIL), [COMMITTER], { repo: GOOD, env: { GIT_AUTHOR_EMAIL: EMAIL } });
row("both variables are the right ones", config("user.email", OTHER_EMAIL), [], { repo: GOOD, env: { GIT_AUTHOR_EMAIL: EMAIL, GIT_COMMITTER_EMAIL: EMAIL } });
row("no email at all with useConfigOnly", dir => { sh(dir, "config", "--unset", "user.email"); sh(dir, "config", "user.useConfigOnly", "true"); }, [AUTHOR, COMMITTER], { repo: GOOD });
row("an empty email in the repo", config("user.email", ""), [AUTHOR, COMMITTER], { repo: GOOD });

row("someone else owns the repo", () => reply({ login: "someone-else" }), [NOT_OWNER]);
row("the owner has other capitals", () => reply({ login: "Jo-Example" }), [NOT_OWNER]);
row("the repo cannot be found", () => reply({ found: false }), [HIDDEN]);
row("the repo cannot be found and the login lacks repo", () => reply({ found: false, scopes: "gist" }), [LACKS, HIDDEN]);
row("the header with scopes is missing", () => reply({ scopes: null }), [LACKS]);
row("only public_repo", () => reply({ scopes: "public_repo" }), [LACKS]);
row("only repo:status", () => reply({ scopes: "repo:status, gist" }), [LACKS]);
row("the scopes are empty", () => reply({ scopes: "" }), [LACKS]);
row("there is no viewer", () => reply({ body: { data: { viewer: null, repository: null }, errors: [{ message: "Bad credentials" }] } }), [NO_VIEWER]);
row("the reply has no data", () => reply({ body: {} }), [NO_VIEWER]);
row("the viewer has an empty login", () => reply({ login: "" }), [NO_VIEWER]);
row("the reply is not JSON", () => reply({ body: "<html></html>" }), [NO_VIEWER]);
row("gh gives no reply at all", () => reply({ raw: "", code: 1 }), [UNREACHED]);
row("gh gives an error and exit 1", () => reply({ code: 1, body: { message: "Bad credentials" } }), [NO_VIEWER]);
row("the repo was renamed", () => reply({ name: `${OWNER}/app-renamed` }), [], { repo: `${OWNER}/app-renamed` });
row("the repo is found under another name and owner", () => reply({ name: "someone-else/app", owner: "someone-else" }), [NOT_OWNER]);

row("a tracked file in .ronkit", dir => { exclude(dir, ""); sh(dir, "update-index", "--add", "--cacheinfo", `100644,${blob(dir, "{}\n")},.ronkit/config.json`); }, [TRACKED], { repo: GOOD });
row("a tracked file in .ronkit that is also ignored", dir => track(dir, ".ronkit/config.json"), [TRACKED], { repo: GOOD });
row("a tracked file in .Ronkit", dir => track(dir, ".Ronkit/config.json"), [TRACKED], { repo: GOOD });
row("a tracked file named .ronkit", dir => track(dir, ".ronkit"), [TRACKED], { repo: GOOD });
row("a tracked file in .RONKIT", dir => track(dir, ".RONKIT/drafts/a.json"), [TRACKED], { repo: GOOD });
row("a tracked .ronkit-notes is fine", dir => track(dir, ".ronkit-notes"), [], { repo: GOOD });
row("a tracked docs/.ronkit/x is fine", dir => track(dir, "docs/.ronkit/x"), [], { repo: GOOD });
row("a tracked .ronkit.json is fine", dir => track(dir, ".ronkit.json"), [], { repo: GOOD });
row(".ronkit is not ignored", dir => exclude(dir, ""), [NOT_IGNORED], { repo: GOOD });
row(".ronkit is only ignored for one name", dir => exclude(dir, ".ronkit/config.json\n"), [NOT_IGNORED], { repo: GOOD });
row(".ronkit is partly ignored", dir => exclude(dir, ".ronkit/*\n!.ronkit/drafts/\n"), [NOT_IGNORED], { repo: GOOD });
row(".ronkit is ignored except for the settings", dir => exclude(dir, ".ronkit/*\n!.ronkit/config.json\n"), [NOT_IGNORED], { repo: GOOD });
row("only today's files in .ronkit are ignored", dir => exclude(dir, ".ronkit/config.json\n.ronkit/drafts/\n"), [NOT_IGNORED], { repo: GOOD });
row("the list of tracked files cannot be read", dir => writeFileSync(join(dir, ".git", "index"), "damaged"), ["could not list its files"], { repo: GOOD });
row(".ronkit is ignored by .gitignore", dir => { exclude(dir, ""); writeFileSync(join(dir, ".gitignore"), ".ronkit/\n"); }, [], { repo: GOOD });
row(".ronkit is ignored from a global file", dir => { exclude(dir, ""); writeFileSync(join(dir, "ignores"), ".ronkit/\n"); sh(dir, "config", "core.excludesFile", join(dir, "ignores")); }, [], { repo: GOOD });
row(".ronkit is a link to another folder", dir => { mkdirSync(join(dir, "elsewhere")); symlinkSync("elsewhere", join(dir, ".ronkit")); }, [NOT_IGNORED], { repo: GOOD });

test("a good repo gives no problems when the email is not set, but says so", () => {
  reply();
  const result = look(goodRepo(), { email: "" });
  assert.deepEqual(result.problems.map(({ kind }) => kind), ["email not set"]);
  assert.equal(result.repo, GOOD);
});

for (const { name, setup, problems, repo, email, env, gh } of ROWS) {
  test(name, () => {
    reply();
    const dir = goodRepo();
    setup(dir);
    const before = calls().length;
    const result = look(dir, { email, env });
    expectProblems(result, problems);
    assert.equal(result.repo, repo);
    assert.deepEqual(result.problems.map(({ kind }) => kind), problems.map(text => text === NOT_IGNORED ? "not ignored" : "wrong"));
    if (!gh) assert.deepEqual(calls().slice(before), []);
  });
}

test("a repo with no commits works", () => {
  reply();
  const dir = goodRepo({ commit: false });
  assert.deepEqual(look(dir), { folder: dir, repo: GOOD, problems: [] });
  sh(dir, "config", "branch.main.pushRemote", "fork");
  expectProblems(look(dir), [PUSH_REMOTE]);
});

test("it works from a subfolder", () => {
  reply();
  const dir = goodRepo();
  mkdirSync(join(dir, "src", "deep"), { recursive: true });
  assert.deepEqual(look(dir, { cwd: join(dir, "src", "deep") }), { folder: dir, repo: GOOD, problems: [] });
  assert.equal(repoFolder(join(dir, "src")), dir);
});

test("it works from a linked worktree", () => {
  reply();
  const dir = goodRepo();
  const linked = join(root, "linked-tree");
  sh(dir, "worktree", "add", "-q", linked, "-b", "other");
  assert.deepEqual(checkPlace(linked, EMAIL), { folder: linked, repo: GOOD, problems: [] });
  sh(dir, "config", "branch.other.pushRemote", "fork");
  expectProblems(checkPlace(linked, EMAIL), [PUSH_REMOTE]);
});

test("outside a repo is a problem", () => {
  reply();
  const plain = mkdtempSync(join(root, "plain-"));
  const result = checkPlace(plain, EMAIL);
  assert.deepEqual([result.folder, result.repo, result.problems.length, result.problems[0].kind], [null, null, 1, "wrong"]);
  assert.ok(result.problems[0].text.includes("not in a Git repo"));
  assert.equal(repoFolder(plain), null);
  assert.deepEqual(calls(), []);
});

test("no problem text holds an address, a password, the owner or an email", () => {
  const bad = seen.filter(({ problems }) => problems.length);
  assert.ok(bad.length > 60);
  const secrets = [PASSWORD, OWNER, EMAIL, OTHER_EMAIL, "Jo@example.com", "JO@example.com", "evil.example", "someone-else", "github.com/", "jo-example", "app-renamed"];
  for (const { problems } of bad) for (const { text } of problems) for (const secret of secrets)
    assert.ok(!text.toLowerCase().includes(secret.toLowerCase()), `${secret} in: ${text}`);
});
