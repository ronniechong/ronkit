#!/usr/bin/env node
// Usage: node factory.mjs <command> [...]
// Exit codes: 0 fine, 1 refused or something is wrong, 2 used wrongly.
import { existsSync } from "node:fs";
import { homedir } from "node:os";

const COMMANDS = [
  "config", "setup", "draft", "run", "stop", "task", "status", "next", "work", "wait", "recover", "hook", "usage-line"
];

// Settings can hold any character, and control characters must not reach the terminal.
const say = line => console.log(line.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " "));

const [name, ...args] = process.argv.slice(2);
const file = COMMANDS.includes(name) ? new URL(`commands/${name}.mjs`, import.meta.url) : null;
if (!file) {
  say(`Usage: node factory.mjs <${COMMANDS.join("|")}> [...]`);
  process.exitCode = 2;
} else if (!existsSync(file)) {
  say(`"${name}" is not available yet`);
  process.exitCode = 1;
} else {
  // Each command has `run(args, { cwd, home, say })`, which gives the exit code.
  const { run } = await import(file);
  process.exitCode = await run(args, { cwd: process.cwd(), home: homedir(), say });
}
