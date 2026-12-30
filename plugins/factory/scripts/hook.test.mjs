import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const PLUGIN = new URL("../", import.meta.url);
const root = mkdtempSync(join(realpathSync(tmpdir()), "hook-test-"));
after(() => rmSync(root, { recursive: true, force: true }));

// Only `node` is on this PATH, or nothing at all.
mkdirSync(join(root, "node-bin"));
symlinkSync(process.execPath, join(root, "node-bin", "node"));
mkdirSync(join(root, "no-bin"));
mkdirSync(join(root, "home"));

// A hook that does what its input says.
const FAKE = `export function answer(input, context) {
  if (input.mode === "throw") throw new Error("SECRET-ERROR");
  if (input.mode === "nothing") return undefined;
  return { input, context };
}
`;

function install(parent) {
  const plugin = join(parent, "the plugin");
  cpSync(new URL("scripts/", PLUGIN), join(plugin, "scripts"), { recursive: true, filter: source => !source.endsWith(".test.mjs") });
  cpSync(new URL("hooks/hook.sh", PLUGIN), join(plugin, "hooks", "hook.sh"));
  writeFileSync(join(plugin, "hooks", "tools.mjs"), FAKE);
  return join(plugin, "hooks", "hook.sh");
}
mkdirSync(join(root, "with space"));
const SH = install(join(root, "with space"));
const PLAIN_SH = install(root);

let count = 0;
function project(...ronkit) {
  const folder = join(root, `project-${count++}`);
  mkdirSync(join(folder, "sub", "deep"), { recursive: true });
  for (const name of ronkit) {
    if (name.endsWith("/")) mkdirSync(join(folder, ".ronkit", name), { recursive: true });
    else mkdirSync(join(folder, ".ronkit"), { recursive: true }), writeFileSync(join(folder, ".ronkit", name), "{}");
  }
  return folder;
}

// Runs the way Claude Code does.
function hook(args, { dir, input = "{}", path = "node-bin", script = SH } = {}) {
  const { status, stdout, stderr } = spawnSync("/bin/sh", [script, ...args], {
    input, encoding: "utf8", env: { PATH: join(root, path), HOME: join(root, "home"), CLAUDE_PROJECT_DIR: dir }
  });
  return { status, stdout, stderr };
}

test("it ends at once and silently, without node, where no listed file exists", () => {
  const cases = [["no .ronkit", project()], ["other files", project("config.json", "drafts-not/")]];
  for (const [label, dir] of cases) assert.deepEqual(hook(["tools", "run.json", "drafts"], { dir, path: "no-bin" }), { status: 0, stdout: "", stderr: "" }, label);
});

test("it finds .ronkit from a subfolder and passes the input and the places to the hook", () => {
  const input = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } };
  for (const [files, script] of [[["run.json"], SH], [["run.json"], PLAIN_SH], [["drafts/"], SH]]) {
    const dir = project(...files);
    const result = hook(["tools", "run.json", "drafts"], { dir: join(dir, "sub", "deep"), input: JSON.stringify(input), script });
    assert.deepEqual([result.status, result.stderr], [0, ""]);
    assert.equal(result.stdout, `${JSON.stringify({ input, context: { folder: dir, home: join(root, "home") } })}\n`);
  }
});

test("a hook that gives nothing prints nothing", () => {
  const result = hook(["tools", "run.json"], { dir: project("run.json"), input: JSON.stringify({ mode: "nothing" }) });
  assert.deepEqual(result, { status: 0, stdout: "", stderr: "" });
});

test("a hook without a file does nothing", () => {
  assert.deepEqual(hook(["agents", "run.json"], { dir: project("run.json") }), { status: 0, stdout: "", stderr: "" });
});

test("a missing node is an error where the factory is at work", () => {
  const result = hook(["tools", "run.json"], { dir: project("run.json"), path: "no-bin" });
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
});

const FAILURES = [
  ["a hook that throws, before a tool call", { hook_event_name: "PreToolUse", mode: "throw" }, 2],
  ["a hook that throws, at another moment", { hook_event_name: "Stop", mode: "throw" }, 1],
  ["a hook that throws, with no event", { mode: "throw" }, 1],
  ["input that is not JSON", "SECRET-INPUT {", 1],
  ["no input", "", 1]
];

test("a hook that fails says so by its exit code and repeats nothing", () => {
  for (const [label, content, status] of FAILURES) {
    const input = typeof content === "string" ? content : JSON.stringify({ ...content, secret: "SECRET-INPUT" });
    const result = hook(["tools", "run.json"], { dir: project("run.json"), input });
    assert.equal(result.status, status, label);
    assert.equal(result.stdout, "", label);
    assert.doesNotMatch(result.stderr, /SECRET/, label);
  }
});

test("a hook name that is not known fails the same way", () => {
  const result = hook(["bogus", "run.json"], { dir: project("run.json"), input: JSON.stringify({ hook_event_name: "PreToolUse" }) });
  assert.deepEqual([result.status, result.stdout], [1, ""]);
});

const CONFIG = JSON.parse(readFileSync(new URL("hooks/hooks.json", PLUGIN), "utf8"));
const ENTRIES = Object.entries(CONFIG.hooks).flatMap(([event, groups]) => groups.flatMap(group => group.hooks.map(entry => ({ event, group, ...entry }))));

test("every hook runs hook.sh through the plugin folder with a name the command knows", () => {
  const known = readFileSync(new URL("scripts/commands/hook.mjs", PLUGIN), "utf8").match(/const HOOKS = \[(.*?)\];/)[1].match(/"([^"]+)"/g).map(name => name.slice(1, -1));
  assert.ok(known.length > 0 && ENTRIES.length > 0);
  for (const { event, type, command, args, timeout } of ENTRIES) {
    assert.deepEqual([type, command], ["command", "/bin/sh"], event);
    assert.ok(Array.isArray(args) && args.every(arg => typeof arg === "string"), event);
    assert.equal(args[0], "${CLAUDE_PLUGIN_ROOT}/hooks/hook.sh", event);
    assert.ok(known.includes(args[1]), `${event}: ${args[1]}`);
    assert.ok(args.length > 2, event);
    assert.ok(timeout > 0, event);
  }
});

test("only the hooks before a tool call block when they fail", () => {
  for (const { event, onFailure, timeout } of ENTRIES) {
    if (event === "PreToolUse") assert.deepEqual([onFailure, typeof timeout], ["block", "number"], event);
    else assert.equal(onFailure, undefined, event);
  }
});

test("the tools hook is called for every tool", () => {
  const tools = ENTRIES.filter(({ event, args }) => event === "PreToolUse" && args[1] === "tools");
  assert.equal(tools.length, 1);
  assert.ok([undefined, "", "*"].includes(tools[0].group.matcher));
});
