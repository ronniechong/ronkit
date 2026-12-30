import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, test } from "node:test";
import { changeSettings, readSettings } from "./commands/config.mjs";
import { joinSettings } from "./settings.mjs";

const root = mkdtempSync(join(realpathSync(tmpdir()), "config-test-"));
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

const OWNER = "jo-example", EMAIL = "jo@example.com", ADDRESS = `https://github.com/${OWNER}/app.git`;
function reply({ login = OWNER } = {}) {
  const data = { data: { viewer: { login }, repository: { nameWithOwner: `${OWNER}/app`, owner: { login: OWNER } } } };
  const head = "HTTP/2.0 200 OK\r\nContent-Type: application/json\r\nX-Oauth-Scopes: gist, repo, workflow";
  writeFileSync(REPLY, JSON.stringify({ stdout: `${head}\r\n\r\n${JSON.stringify(data)}`, code: 0, stderr: "" }));
  rmSync(LOG, { force: true });
}
const calls = () => existsSync(LOG) ? readFileSync(LOG, "utf8").split("\n").filter(Boolean).length : 0;
reply();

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
writeFileSync(join(TEMPLATE, ".git", "info", "exclude"), ".ronkit/\n");

const FACTORY = new URL("./factory.mjs", import.meta.url).pathname;
const NAMES = Object.keys(joinSettings().sources);
const LONG_AGO = new Date("2001-02-03T04:05:06Z");
let count = 0;

const homeFile = w => join(w.home, ".ronkit", "config.json"), projectFile = w => join(w.repo, ".ronkit", "config.json");
function put(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content, null, 2) + "\n");
  utimesSync(path, LONG_AGO, LONG_AGO);
}

// `home` is what the owner's file holds, and `project` what the repo's file holds. Each is text, or an object to be written as JSON.
function world({ repo = false, home = repo ? { identity: { email: EMAIL } } : undefined, project } = {}) {
  const dir = join(root, `world-${count++}`);
  mkdirSync(join(dir, "home"), { recursive: true });
  const w = { dir, home: join(dir, "home"), repo: repo ? join(dir, "repo") : null };
  if (repo) cpSync(TEMPLATE, w.repo, { recursive: true });
  if (home !== undefined) put(homeFile(w), home);
  if (project !== undefined) put(projectFile(w), project);
  return w;
}
const state = path => {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat ? { bytes: readFileSync(path), mtime: stat.mtimeMs, mode: stat.mode } : null;
};
const written = path => JSON.parse(readFileSync(path, "utf8"));
const leftovers = path => existsSync(dirname(path)) ? readdirSync(dirname(path)).filter(name => name.endsWith(".tmp")) : [];

function run(w, args, { cwd = w.repo ?? w.dir, umask } = {}) {
  const env = { ...process.env, HOME: w.home };
  const [program, list] = umask === undefined ? [process.execPath, [FACTORY, ...args]]
    : ["/bin/sh", ["-c", `umask ${umask}; exec "$@"`, "sh", process.execPath, FACTORY, ...args]];
  const { status, stdout, stderr } = spawnSync(program, list, { cwd, env, encoding: "utf8" });
  return { status, stdout, stderr, all: stdout + stderr, lines: stdout.split("\n").filter(Boolean) };
}
const line = (result, name) => result.lines.find(text => text.startsWith(`${name}  `));
const HOME_NAME = "~/.ronkit/config.json", PROJECT_NAME = ".ronkit/config.json";

test("every setting is listed once, with its value and where it came from", () => {
  const w = world({
    repo: true,
    home: { identity: { email: EMAIL }, limits: { parallel: 2 }, personalInfo: { extraTerms: ["Blockedword"] } },
    project: { limits: { agentMinutes: 10 }, personalInfo: { extraTerms: ["Otherword"] }, merge: { method: "rebase" } }
  });
  const result = run(w, ["config"]);
  assert.equal(result.status, 0);
  assert.equal(result.lines.length, NAMES.length);
  for (const name of NAMES) assert.equal(result.lines.filter(text => text.startsWith(`${name}  `)).length, 1, name);
  const expected = {
    "schema": `1  (default)`, "merge.method": `"rebase"  (${PROJECT_NAME})`, "merge.auto": "true  (default)", "limits.parallel": `2  (${HOME_NAME})`,
    "limits.agentMinutes": `10  (${PROJECT_NAME})`, "commands.test": `""  (default)`, "agents.code.maxRounds": "2  (default)",
    "identity.email": `set  (${HOME_NAME})`, "personalInfo.extraTerms": `set (2)  (${HOME_NAME} and ${PROJECT_NAME})`,
    "personalInfo.allowed": "not set  (default)", "review.alwaysReview.ui": "[]  (default)"
  };
  for (const [name, text] of Object.entries(expected)) assert.equal(line(result, name), `${name}  ${text}`);
});

test("a list set in both places shows both", () => {
  const w = world({ repo: true, home: { identity: { email: EMAIL } }, project: { personalInfo: { extraTerms: ["Otherword"] } } });
  assert.equal(line(run(w, ["config"]), "personalInfo.extraTerms"), `personalInfo.extraTerms  set (1)  (${PROJECT_NAME})`);
});

test("outside a repo only the owner's settings are shown, with a note", () => {
  const w = world({ home: { limits: { parallel: 3 } } });
  const result = run(w, ["config"], { cwd: w.dir });
  assert.equal(result.status, 0);
  assert.equal(result.lines.length, NAMES.length + 1);
  assert.equal(line(result, "limits.parallel"), `limits.parallel  3  (${HOME_NAME})`);
  assert.match(result.lines.at(-1), /not in a Git repo/);
});

test("a subfolder of the repo uses the repo's file", () => {
  const w = world({ repo: true, project: { limits: { agentRuns: 7 } } });
  const sub = join(w.repo, "src", "deep");
  mkdirSync(sub, { recursive: true });
  const result = run(w, ["config"], { cwd: sub });
  assert.equal(result.status, 0);
  assert.equal(line(result, "limits.agentRuns"), `limits.agentRuns  7  (${PROJECT_NAME})`);
  assert.ok(!existsSync(join(sub, ".ronkit")));
});

const TOKEN = ["gh", "p_"].join("") + "aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1";
const PRIVATE = [EMAIL, "Blockedword", "Allowedword", TOKEN];
const hidesAll = result => PRIVATE.forEach(secret => assert.ok(!result.all.includes(secret), `${secret} in ${result.all}`));

test("private values are never shown", () => {
  const w = world({
    repo: true,
    home: { identity: { email: EMAIL }, personalInfo: { extraTerms: ["Blockedword"], allowed: ["Allowedword"] }, commands: { test: "run Blockedword", lint: `mail ${EMAIL}` } },
    project: { commands: { build: `run-suite --token ${TOKEN}`, install: TOKEN, test: "run-suite" } }
  });
  const result = run(w, ["config"]);
  hidesAll(result);
  assert.equal(result.status, 0);
  assert.equal(line(result, "commands.test"), `commands.test  "run-suite"  (${PROJECT_NAME})`);
  for (const name of ["commands.lint", "commands.build", "commands.install"]) assert.match(line(result, name), /set, but not shown because it holds something private/, name);
  assert.match(line(run(w, ["config"]), "identity.email"), /^identity\.email {2}set {2}/);
});

const INVALID = [
  ["a file that is not JSON", `{"identity":{"email":"${EMAIL}"},"personalInfo":{"extraTerms":["Blockedword"],\n"allowed":["Allowedword"]},"commands":{"test":"${TOKEN}"`],
  ["JSON with a stray word", `{"identity":{"email":"${EMAIL}"}, Blockedword Allowedword ${TOKEN}}`],
  ["an email with a space after it", { identity: { email: `${EMAIL} ` } }],
  ["an email in a list", { identity: { email: [EMAIL] } }],
  ["not an email", { identity: { email: `Blockedword ${EMAIL}` } }],
  ["blocked words that are padded", { personalInfo: { extraTerms: ["Blockedword "] } }],
  ["blocked words that are text", { personalInfo: { extraTerms: "Blockedword" } }],
  ["allowed words that are padded", { personalInfo: { allowed: [" Allowedword"] } }],
  ["a command that is padded", { commands: { test: ` Blockedword ${TOKEN}` } }],
  ["a command that is a number", { commands: { test: 5 } }],
  ["a number that is an email", { limits: { parallel: EMAIL } }],
  ["an unknown setting named after a secret", { identity: { [EMAIL]: 1 }, [`${EMAIL}x`]: { Blockedword: 1 } }],
  ["an unknown name inside a group", { personalInfo: { Blockedword: [], [TOKEN]: 1 } }]
];

test("private values are not shown when the file is wrong", () => {
  for (const [name, content] of INVALID) for (const place of ["home", "project"]) {
    const w = world({ repo: true, home: place === "home" ? content : { identity: { email: EMAIL } }, project: place === "project" ? content : undefined });
    const result = run(w, ["config"]);
    assert.equal(result.status, 1, name);
    assert.match(result.stdout, /^PROBLEM {2}(home|project): /, name);
    hidesAll(result);
  }
});

test("private values are not shown when a change is refused or made", () => {
  const w = world({ repo: true });
  const attempts = [
    ["set", "identity.email", `Blockedword ${EMAIL}`, 1], ["set", "personalInfo.extraTerms", `["Blockedword "]`, 1], ["add", "personalInfo.allowed", " Allowedword", 1],
    ["set", "commands.test", ` ${TOKEN}`, 1], ["set", "personalInfo.extraTerms", `["Blockedword"]`, 0], ["add", "personalInfo.allowed", "Allowedword", 0],
    ["set", "commands.test", TOKEN, 0], ["remove", "personalInfo.allowed", "Allowedword", 0]
  ];
  for (const [action, name, value, status] of attempts) {
    const result = run(w, ["config", action, name, value, "--home"]);
    assert.equal(result.status, status, `${action} ${name}`);
    hidesAll(result);
  }
});

const VALID = { limits: { parallel: 2 } };
const SYMLINKS = [".ronkit", "config.json"];

// Each: what to type, what the file holds, and what the answer must say.
const REFUSED = [
  ["a number out of range", ["set", "limits.parallel", "9"], "limits.parallel"],
  ["a number that is zero", ["set", "limits.parallel", "0"], "limits.parallel"],
  ["a number that is not whole", ["set", "limits.agentMinutes", "1.5"], "limits.agentMinutes"],
  ["a number given as text", ["set", "limits.parallel", '"2"'], "limits.parallel"],
  ["text where a number goes", ["set", "limits.parallel", "two"], "limits.parallel"],
  ["a number where text goes", ["set", "commands.build", "12345"], "commands.build"],
  ["a word that is not allowed", ["set", "agents.code.model", "gpt"], "agents.code.model"],
  ["a word with other capitals", ["set", "agents.code.model", "Opus"], "agents.code.model"],
  ["text where true or false goes", ["set", "merge.auto", "yes"], "merge.auto"],
  ["an unknown name", ["set", "nope.thing", "1"], "nope"],
  ["an unknown name in a group", ["set", "limits.nope", "1"], "nope"],
  ["a name with a dot too many", ["set", "limits.parallel.x", "1"], "limits"],
  ["a group name", ["set", "limits", "5"], "limits"],
  ["a group name given an object", ["set", "limits", '{"parallel":2}'], "limits"],
  ["a group name to reset", ["reset", "limits"], "limits"],
  ["__proto__", ["set", "__proto__.x", "1"], "unknown setting"],
  ["__proto__ as a group", ["set", "__proto__", '{"parallel":2}'], "unknown setting"],
  ["constructor", ["set", "constructor", "1"], "constructor"],
  ["a nested constructor", ["set", "limits.constructor", "1"], "constructor"],
  ["toString", ["reset", "toString"], "toString"],
  ["an add on a setting that is not a list", ["add", "limits.parallel", "1"], "limits.parallel"],
  ["a remove on a setting that is not a list", ["remove", "commands.test", "x"], "commands.test"],
  ["a list item that is padded", ["add", "personalInfo.allowed", " x"], "personalInfo.allowed"],
  ["a list item that is empty", ["add", "personalInfo.extraTerms", ""], "personalInfo.extraTerms"],
  ["a pattern that is not allowed", ["add", "review.alwaysReview.ui", "src/{a,b}/**"], "review.alwaysReview.ui"],
  ["a file with another mistake", ["set", "merge.auto", "false"], "limits.parallel", { limits: { parallel: 99 } }],
  ["a file with an unknown setting", ["set", "merge.auto", "false"], "nothing", { nothing: 1 }],
  ["a file that is not JSON", ["set", "merge.auto", "false"], "not valid JSON", "{ not json"],
  ["a file that is empty", ["set", "merge.auto", "false"], "not valid JSON", ""],
  ["a file with limits as 5", ["set", "limits.parallel", "2"], "limits", { limits: 5 }],
  ["a file with limits as a list", ["add", "limits.parallel", "2"], "limits", { limits: [] }],
  ["a file that is a list", ["set", "limits.parallel", "2"], "must be an object", []],
  ["a file that is a number", ["set", "limits.parallel", "2"], "must be an object", "5"],
  ["a file that is null", ["reset", "limits.parallel"], "must be an object", "null"]
];

test("a bad change is refused and the file is left exactly as it was", () => {
  for (const [label, args, mention, content = VALID] of REFUSED) {
    const w = world({ home: content });
    const before = state(homeFile(w));
    const result = run(w, ["config", ...args, "--home"]);
    assert.equal(result.status, 1, label);
    assert.ok(result.stdout.includes(mention), `${label}: ${result.stdout}`);
    assert.ok(result.stdout.includes("Nothing was changed."), label);
    assert.deepEqual(state(homeFile(w)), before, label);
    assert.deepEqual(leftovers(homeFile(w)), [], label);
    assert.deepEqual(readdirSync(w.home), [".ronkit"], label);
  }
});

test("a bad change creates no file when there is none", () => {
  for (const [label, args, mention, content] of REFUSED.filter(row => row.length === 3)) {
    const w = world();
    const result = run(w, ["config", ...args, "--home"]);
    assert.equal(result.status, 1, label);
    assert.ok(result.stdout.includes(mention), label);
    assert.deepEqual(readdirSync(w.home), [], label);
  }
});

test("a bad change in a project file is refused the same way", () => {
  for (const [label, args, mention, content = VALID] of REFUSED.filter((_, i) => i % 4 === 0)) {
    const w = world({ repo: true, project: content });
    const before = state(projectFile(w));
    const result = run(w, ["config", ...args, "--project"]);
    assert.equal(result.status, 1, label);
    assert.ok(result.stdout.includes(mention), `${label}: ${result.stdout}`);
    assert.deepEqual(state(projectFile(w)), before, label);
    assert.deepEqual(leftovers(projectFile(w)), [], label);
  }
});

test("settings only the owner may hold are refused for a project", () => {
  for (const args of [["set", "identity.email", "jo@example.com"], ["set", "personalInfo.allowed", '["x"]'], ["add", "personalInfo.allowed", "x"]]) {
    const w = world({ repo: true, project: VALID });
    const before = state(projectFile(w));
    const result = run(w, ["config", ...args, "--project"]);
    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.stdout, /^PROBLEM {2}project: (identity|personalInfo\.allowed) is accepted only from ~\/\.ronkit\/config\.json/, args.join(" "));
    assert.deepEqual(state(projectFile(w)), before);
  }
});

test("a link in place of the file or its folder is not followed", () => {
  for (const which of SYMLINKS) for (const place of ["home", "project"]) {
    if (place === "project" && which === ".ronkit") continue;
    const w = world({ repo: true });
    const base = place === "home" ? w.home : w.repo;
    const target = join(w.dir, "target");
    mkdirSync(target);
    put(join(target, "config.json"), VALID);
    rmSync(join(base, ".ronkit"), { recursive: true, force: true });
    if (which === ".ronkit") symlinkSync(target, join(base, ".ronkit"));
    else {
      mkdirSync(join(base, ".ronkit"), { recursive: true });
      symlinkSync(join(target, "config.json"), join(base, ".ronkit", "config.json"));
    }
    const before = state(join(target, "config.json"));
    const result = run(w, ["config", "set", "limits.parallel", "3", `--${place}`]);
    assert.equal(result.status, 1, `${which} ${place}`);
    assert.match(result.stdout, /is a link to another place/, `${which} ${place}`);
    assert.deepEqual(state(join(target, "config.json")), before, `${which} ${place}`);
    assert.deepEqual(readdirSync(target), ["config.json"]);
    assert.ok(lstatSync(join(base, ".ronkit", ...(which === ".ronkit" ? [] : ["config.json"]))).isSymbolicLink());
  }
});

test("a wrong value can be replaced or reset when it is the only mistake", () => {
  for (const place of ["home", "project"]) {
    const mistake = { limits: { parallel: 99 }, merge: { auto: true } };
    const w = world({ repo: true, home: { identity: { email: EMAIL }, ...(place === "home" ? mistake : {}) }, project: place === "project" ? mistake : undefined });
    const file = place === "home" ? homeFile(w) : projectFile(w);
    const first = run(w, ["config", "set", "limits.parallel", "3", `--${place}`]);
    assert.equal(first.status, 0, first.stdout);
    assert.equal(written(file).limits.parallel, 3);
    put(file, mistake);
    const second = run(w, ["config", "reset", "limits.parallel", `--${place}`]);
    assert.equal(second.status, 0, second.stdout);
    assert.deepEqual(written(file), { limits: {}, merge: { auto: true } });
  }
});

// Each step is typed in order, and `file` is what the file should hold afterwards.
const PLACES = ["home", "project"];
const CHANGES = [
  ["set takes a number", [["set", "limits.parallel", "2"]], { limits: { parallel: 2 } }],
  ["set takes a word as text", [["set", "agents.code.model", "opus"]], { agents: { code: { model: "opus" } } }],
  ["set takes text with spaces", [["set", "commands.test", "make all -j 4"]], { commands: { test: "make all -j 4" } }],
  ["set takes true or false", [["set", "merge.auto", "false"]], { merge: { auto: false } }],
  ["set takes JSON text as a string", [["set", "commands.build", '"12345"']], { commands: { build: "12345" } }],
  ["set takes a list", [["set", "review.alwaysReview.ui", '["a/**","b/*.css"]']], { review: { alwaysReview: { ui: ["a/**", "b/*.css"] } } }],
  ["set replaces", [["set", "limits.parallel", "2"], ["set", "limits.parallel", "3"]], { limits: { parallel: 3 } }],
  ["set keeps the rest", [["set", "limits.parallel", "2"], ["set", "limits.agentRuns", "9"]], { limits: { parallel: 2, agentRuns: 9 } }],
  ["add puts in a list", [["add", "review.alwaysReview.ui", "a/**"]], { review: { alwaysReview: { ui: ["a/**"] } } }],
  ["add does not repeat", [["add", "review.alwaysReview.ui", "a/**"], ["add", "review.alwaysReview.ui", "b/**"], ["add", "review.alwaysReview.ui", "a/**"]], { review: { alwaysReview: { ui: ["a/**", "b/**"] } } }],
  ["add keeps numbers as text", [["add", "review.alwaysReview.security", "12345"]], { review: { alwaysReview: { security: ["12345"] } } }],
  ["add keeps true as text", [["add", "personalInfo.extraTerms", "true"]], { personalInfo: { extraTerms: ["true"] } }],
  ["add after set", [["set", "review.alwaysReview.ui", '["a/**"]'], ["add", "review.alwaysReview.ui", "b/**"]], { review: { alwaysReview: { ui: ["a/**", "b/**"] } } }],
  ["remove takes one out", [["add", "review.alwaysReview.ui", "a/**"], ["add", "review.alwaysReview.ui", "b/**"], ["remove", "review.alwaysReview.ui", "a/**"]], { review: { alwaysReview: { ui: ["b/**"] } } }],
  ["remove of what is not there", [["add", "review.alwaysReview.ui", "a/**"], ["remove", "review.alwaysReview.ui", "z/**"]], { review: { alwaysReview: { ui: ["a/**"] } } }],
  ["remove takes numbers as text", [["add", "review.alwaysReview.ui", "12345"], ["remove", "review.alwaysReview.ui", "12345"]], { review: { alwaysReview: { ui: [] } } }],
  ["reset takes a setting out", [["set", "limits.parallel", "2"], ["set", "limits.agentRuns", "9"], ["reset", "limits.parallel"]], { limits: { agentRuns: 9 } }]
];

test("set, add, remove and reset change the file", () => {
  for (const place of PLACES) for (const [label, steps, file] of CHANGES) {
    if (place === "project" && !/^(set takes a (number|list)|add (keeps numbers|does not)|remove takes one|reset)/.test(label)) continue;
    const w = world({ repo: true });
    const path = place === "home" ? homeFile(w) : projectFile(w);
    const base = place === "home" ? { identity: { email: EMAIL } } : {};
    for (const step of steps) {
      const result = run(w, ["config", ...step, `--${place}`]);
      assert.equal(result.status, 0, `${label}: ${result.stdout}`);
    }
    assert.deepEqual(written(path), { ...base, ...file }, `${place}: ${label}`);
    assert.equal(readFileSync(path, "utf8"), `${JSON.stringify({ ...base, ...file }, null, 2)}\n`);
    assert.deepEqual(leftovers(path), []);
  }
});

test("a change says what the setting is now", () => {
  const w = world({ repo: true });
  const result = run(w, ["config", "set", "limits.parallel", "2", "--project"]);
  assert.deepEqual(result.lines, [`limits.parallel  2  (${PROJECT_NAME})`]);
  assert.deepEqual(run(w, ["config", "set", "limits.parallel", "3", "--home"]).lines, [`limits.parallel  2  (${PROJECT_NAME})`]);
});

test("reset falls back to the next source", () => {
  const w = world({ repo: true, home: { identity: { email: EMAIL }, limits: { parallel: 2 } }, project: { limits: { parallel: 3 } } });
  assert.equal(line(run(w, ["config"]), "limits.parallel"), `limits.parallel  3  (${PROJECT_NAME})`);
  assert.deepEqual(run(w, ["config", "reset", "limits.parallel", "--project"]).lines, [`limits.parallel  2  (${HOME_NAME})`]);
  assert.deepEqual(run(w, ["config", "reset", "limits.parallel", "--home"]).lines, ["limits.parallel  1  (default)"]);
});

test("reset does not create a file", () => {
  const w = world({ repo: true });
  assert.equal(run(w, ["config", "reset", "limits.parallel", "--home"]).status, 0);
  assert.equal(run(w, ["config", "reset", "limits.parallel", "--project"]).status, 0);
  assert.equal(existsSync(projectFile(w)), false);
  assert.equal(existsSync(join(w.repo, ".ronkit")), false);
  assert.equal(written(homeFile(w)).limits, undefined);
});

test("a new file is private, and so is a new folder", () => {
  for (const umask of [undefined, "0", "022"]) for (const place of PLACES) {
    const w = world({ repo: true, home: place === "home" ? undefined : { identity: { email: EMAIL } } });
    const file = place === "home" ? homeFile(w) : projectFile(w);
    if (place === "home") rmSync(join(w.home, ".ronkit"), { recursive: true });
    const result = run(w, ["config", "set", "limits.parallel", "2", `--${place}`], { umask });
    assert.equal(result.status, 0, result.stdout);
    assert.equal(statSync(file).mode & 0o777, 0o600, `${place} file, umask ${umask}`);
    assert.equal(statSync(dirname(file)).mode & 0o777, 0o700, `${place} folder, umask ${umask}`);
  }
});

test("a file that was readable by others becomes private after a change", () => {
  const w = world({ repo: true, project: VALID });
  chmodSync(projectFile(w), 0o644);
  assert.equal(run(w, ["config", "set", "limits.parallel", "3", "--project"]).status, 0);
  assert.equal(statSync(projectFile(w)).mode & 0o777, 0o600);
  chmodSync(join(w.home, ".ronkit", "config.json"), 0o644);
  assert.equal(run(w, ["config", "set", "limits.parallel", "3", "--home"], { umask: "0" }).status, 0);
  assert.equal(statSync(homeFile(w)).mode & 0o777, 0o600);
});

test("a change that changes nothing does not rewrite the file", () => {
  const w = world({ repo: true, home: '{"identity":{"email":"jo@example.com"},"limits":{"parallel":2,"agentRuns":5},"review":{"alwaysReview":{"ui":["a/**"]}}}' });
  chmodSync(homeFile(w), 0o644);
  const before = state(homeFile(w));
  for (const step of [["set", "limits.parallel", "2"], ["add", "review.alwaysReview.ui", "a/**"], ["remove", "review.alwaysReview.ui", "b/**"], ["reset", "limits.agentMinutes"], ["set", "limits.agentRuns", "5"]]) {
    const result = run(w, ["config", ...step, "--home"]);
    assert.equal(result.status, 0, step.join(" "));
    assert.deepEqual(state(homeFile(w)), before, step.join(" "));
  }
});

const refusedProject = (label, options, mention) => test(`--project is refused for ${label}`, () => {
  const w = world({ repo: true, ...options.world });
  options.after?.(w);
  const before = state(homeFile(w));
  const result = run(w, ["config", "set", "limits.parallel", "2", "--project"]);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /^PROBLEM {2}/);
  assert.ok(result.stdout.includes(mention), result.stdout);
  assert.equal(existsSync(join(w.repo, ".ronkit")), false);
  assert.deepEqual(state(homeFile(w)), before);
  hidesAll(result);
});
refusedProject("a repo on another host", { after: w => sh(w.repo, "remote", "set-url", "origin", "https://gitlab.example.com/jo-example/app.git") }, "not on github.com");
refusedProject("a repo with no origin", { after: w => sh(w.repo, "remote", "remove", "origin") }, "no remote named origin");
refusedProject("another email", { world: { home: { identity: { email: "jo-other@example.com" } } } }, "another author email");
refusedProject("no email set", { world: { home: { limits: { parallel: 2 } } } }, "identity.email is not set");
refusedProject("a repo that someone else owns", { after: () => reply({ login: "someone-else" }) }, "does not own this repo");
refusedProject("a repo that does not ignore .ronkit", { after: w => writeFileSync(join(w.repo, ".git", "info", "exclude"), "") }, "does not ignore .ronkit/");
refusedProject("a home file that is wrong", { world: { home: { identity: { email: EMAIL }, limits: { parallel: 99 } } } }, "limits.parallel");

test("--project is refused outside a repo", () => {
  const w = world({ home: { identity: { email: EMAIL } } });
  const result = run(w, ["config", "set", "limits.parallel", "2", "--project"], { cwd: w.dir });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /not in a Git repo/);
  assert.deepEqual(readdirSync(w.dir).sort(), ["home"]);
});

test("--project asks GitHub, and --home never does", () => {
  const w = world({ repo: true });
  reply();
  assert.equal(run(w, ["config", "set", "limits.parallel", "2", "--project"]).status, 0);
  assert.equal(calls(), 1);
  reply();
  sh(w.repo, "remote", "set-url", "origin", "https://gitlab.example.com/jo-example/app.git");
  for (const args of [["set", "limits.parallel", "3", "--home"], ["add", "personalInfo.extraTerms", "x", "--home"], ["reset", "limits.parallel", "--home"], ["set", "limits.nope", "3", "--home"], []])
    run(w, ["config", ...args]);
  assert.equal(calls(), 0);
  const plain = world();
  assert.equal(run(plain, ["config", "set", "limits.parallel", "3", "--home"], { cwd: plain.dir }).status, 0);
  assert.equal(calls(), 0);
});

test("several edits are saved together", () => {
  const w = world();
  const where = { home: w.home, folder: null };
  const result = changeSettings(where, "home", [
    { action: "set", name: "limits.parallel", value: 2 }, { action: "add", name: "review.alwaysReview.ui", value: "a/**" },
    { action: "add", name: "review.alwaysReview.ui", value: "b/**" }, { action: "remove", name: "review.alwaysReview.ui", value: "a/**" },
    { action: "set", name: "merge.method", value: "rebase" }
  ]);
  assert.equal(result.problems, undefined);
  assert.deepEqual(written(homeFile(w)), { limits: { parallel: 2 }, review: { alwaysReview: { ui: ["b/**"] } }, merge: { method: "rebase" } });
  assert.deepEqual(readSettings(where).settings, result.settings);
  assert.equal(readSettings(where).settings.limits.parallel, 2);
});

const MIXED = [
  ["a later edit is out of range", [{ action: "set", name: "limits.parallel", value: 2 }, { action: "set", name: "limits.agentRuns", value: 999 }]],
  ["a later edit has the wrong type", [{ action: "set", name: "limits.parallel", value: 2 }, { action: "set", name: "merge.auto", value: "no" }]],
  ["a later edit has an unknown name", [{ action: "set", name: "limits.parallel", value: 2 }, { action: "set", name: "limits.nope", value: 1 }]],
  ["a later edit names a group", [{ action: "set", name: "limits.parallel", value: 2 }, { action: "set", name: "limits", value: { parallel: 1 } }]],
  ["a later edit adds to what is not a list", [{ action: "set", name: "limits.parallel", value: 2 }, { action: "add", name: "limits.agentRuns", value: "1" }]],
  ["the first edit is the bad one", [{ action: "set", name: "limits.parallel", value: 0 }, { action: "set", name: "limits.agentRuns", value: 5 }]],
  ["the same setting is set twice, the last badly", [{ action: "set", name: "limits.parallel", value: 2 }, { action: "set", name: "limits.parallel", value: 4 }]],
  ["an edit cannot go in the home-only place", [{ action: "set", name: "limits.parallel", value: 2 }, { action: "set", name: "identity.email", value: "jo@example.com" }], "project"]
];

test("several edits are saved together or not at all", () => {
  for (const [label, edits, place = "home"] of MIXED) {
    for (const exists of [true, false]) {
      const w = world({ repo: true, project: exists ? VALID : undefined, home: exists ? { identity: { email: EMAIL }, limits: { agentMinutes: 5 } } : { identity: { email: EMAIL } } });
      const path = place === "home" ? homeFile(w) : projectFile(w);
      const before = state(path);
      const result = changeSettings({ home: w.home, folder: w.repo }, place, edits);
      assert.ok(result.problems?.length > 0, label);
      assert.deepEqual(state(path), before, label);
      assert.deepEqual(leftovers(path), [], label);
    }
  }
});

test("changeSettings leaves a broken file alone", () => {
  const w = world({ home: "{ nope" });
  const before = state(homeFile(w));
  const result = changeSettings({ home: w.home, folder: null }, "home", [{ action: "set", name: "limits.parallel", value: 2 }]);
  assert.match(result.problems[0], /not valid JSON/);
  assert.deepEqual(state(homeFile(w)), before);
});

const USAGE = [
  ["no command", []], ["an unknown command", ["frobnicate"]], ["a command with other capitals", ["Config"]], ["an object name", ["constructor"]],
  ["no place", ["config", "set", "limits.parallel", "2"]], ["no place for a reset", ["config", "reset", "limits.parallel"]],
  ["an unknown place", ["config", "set", "limits.parallel", "2", "--both"]], ["a place with one dash", ["config", "set", "limits.parallel", "2", "-home"]],
  ["two values", ["config", "set", "limits.parallel", "2", "3", "--home"]], ["no value", ["config", "set", "limits.parallel", "--home"]],
  ["a value for a reset", ["config", "reset", "limits.parallel", "2", "--home"]], ["an unknown action", ["config", "frob", "limits.parallel", "2", "--home"]],
  ["an action with other capitals", ["config", "SET", "limits.parallel", "2", "--home"]], ["only an action", ["config", "set"]], ["only a place", ["config", "--home"]],
  ["the place first", ["config", "--home", "set", "limits.parallel", "2"]]
];

test("a command used wrongly gives exit 2 and the usage", () => {
  for (const [label, args] of USAGE) {
    const w = world({ repo: true, home: { identity: { email: EMAIL }, limits: { agentRuns: 4 } } });
    const before = state(homeFile(w));
    const result = run(w, args);
    assert.equal(result.status, 2, `${label}: ${result.all}`);
    assert.match(result.stdout, /Usage:/, label);
    assert.deepEqual(state(homeFile(w)), before, label);
    assert.equal(existsSync(join(w.repo, ".ronkit")), false, label);
  }
  assert.match(run(world(), []).stdout, /Usage: node factory\.mjs <config\|setup\|draft\|run\|stop\|task\|status\|next\|work\|wait\|recover\|hook\|usage-line>/);
});

test("a command whose file is missing says it is not available yet", () => {
  const copy = join(root, "scripts-copy");
  cpSync(new URL("./", import.meta.url), copy, { recursive: true, filter: source => !source.endsWith(".test.mjs") });
  for (const name of ["setup", "draft"]) rmSync(join(copy, "commands", `${name}.mjs`), { force: true });
  for (const name of ["setup", "draft", "run", "usage-line"]) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [join(copy, "factory.mjs"), name], { cwd: root, encoding: "utf8", env: { ...process.env, HOME: join(root, "home") } });
    assert.deepEqual([status, stdout, stderr], [1, `"${name}" is not available yet\n`, ""]);
  }
  const config = spawnSync(process.execPath, [join(copy, "factory.mjs"), "config"], { cwd: root, encoding: "utf8", env: { ...process.env, HOME: join(root, "home") } });
  assert.equal(config.status, 0);
});

test("control characters in a value do not reach the screen raw", () => {
  const nasty = "run\u007f\u0085\u202e\u2066\u200f\u009b31m end";
  const w = world({ repo: true, project: { commands: { test: nasty } } });
  const result = run(w, ["config"]);
  assert.equal(result.status, 0);
  assert.match(line(result, "commands.test"), /^commands\.test {2}"run.*end" {2}\(\.ronkit\/config\.json\)$/);
  assert.doesNotMatch(result.all, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/);
  const escape = run(w, ["config", "set", "commands.lint", "a\u001b2Jb\u0007cd", "--home"]);
  assert.equal(escape.status, 0);
  assert.doesNotMatch(escape.all, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
});
