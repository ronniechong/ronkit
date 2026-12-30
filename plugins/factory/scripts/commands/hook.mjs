// What Claude Code calls through `hooks/hook.sh`. Each hook has its own file in `hooks/`, which may not exist yet. It has
// `answer(input, { folder, home })`, which gives what Claude Code should do, or nothing to let things go on.
//
// A hook that fails says so with its exit code, and never repeats what it was given. Before a tool call that refuses the
// call. At all other moments things go on, because 2 would there hold Claude or throw away what the owner typed.

import { existsSync, readFileSync } from "node:fs";

const HOOKS = ["tools", "agents", "stop", "owner"];

export async function run([name, folder, ...rest], { home, say }) {
  let event;
  try {
    if (!HOOKS.includes(name) || !folder || rest.length) throw new Error("used wrongly");
    const file = new URL(`../../hooks/${name}.mjs`, import.meta.url);
    if (!existsSync(file)) return 0;
    const input = JSON.parse(readFileSync(0, "utf8"));
    event = input.hook_event_name;
    const { answer } = await import(file);
    const reply = await answer(input, { folder, home });
    if (reply) say(JSON.stringify(reply));
    return 0;
  } catch {
    console.error(`The factory's own check "${HOOKS.includes(name) ? name : "unknown"}" failed.`);
    return event === "PreToolUse" ? 2 : 1;
  }
}
