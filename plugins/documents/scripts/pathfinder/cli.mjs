#!/usr/bin/env node
// Usage: node cli.mjs <build|check|next> [planning folder] [--json]
//        node cli.mjs format
// Exit codes: 0 fine, 1 the files have mistakes, 2 used wrongly.
import { existsSync, readFileSync, statSync } from "node:fs";
import { build } from "./build.mjs";
import { readPlanning } from "./read.mjs";
import { check, next } from "./plan.mjs";

const args = process.argv.slice(2), json = args.includes("--json");
const [command, dir = "planning", ...extra] = args.filter(a => a !== "--json");
// Titles can quote outside pages, so control characters never reach the terminal.
const say = line => console.log(line.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, " "));

function stop(message) {
  console.error(message);
  process.exit(2);
}
if (command === "format") {
  console.log(readFileSync(new URL("format.md", import.meta.url), "utf8"));
  process.exit(0);
}
if (!["build", "check", "next"].includes(command) || extra.length || dir.startsWith("-"))
  stop("Usage: node cli.mjs <build|check|next> [planning folder] [--json], or: node cli.mjs format");
if (!existsSync(dir) || !statSync(dir).isDirectory()) stop(`No planning folder at "${dir}"`);

const planning = readPlanning(dir), { problems, warnings } = check(planning);

if (command === "check" || problems.length) {
  if (json) console.log(JSON.stringify({ problems, warnings }, null, 2));
  else {
    problems.forEach(p => say(`PROBLEM  ${p.file}: ${p.message}`));
    warnings.forEach(w => say(`LOOK AT  ${w.file}: ${w.message}`));
    say(problems.length ? `${problems.length} to fix, ${warnings.length} to look at` : `No mistakes in ${planning.questions.length} questions, ${warnings.length} to look at`);
  }
  process.exitCode = problems.length ? 1 : 0;
} else if (command === "build") {
  const changed = build(dir, planning);
  if (json) console.log(JSON.stringify({ changed, warnings }, null, 2));
  else {
    warnings.forEach(w => say(`LOOK AT  ${w.file}: ${w.message}`));
    say(changed ? "Page updated: pathfinder.html" : "Page already up to date");
  }
} else {
  const n = next(planning);
  if (json) console.log(JSON.stringify(n, null, 2));
  else {
    n.ready.forEach((q, i) => say(`${i + 1}. ${q.title} (${q.id}) - ${q.kind}, for ${q.for}, unlocks ${q.unlocks}`));
    n.working.forEach(q => say(`In progress: ${q.title} (${q.id})`));
    say(`${n.answered} answered, ${n.ready.length} ready, ${n.working.length} in progress, ${n.waiting} waiting, ${n.notClear} not clear yet`);
    if (n.finished) say("Finished: every question is settled and nothing is left unclear.");
    else if (!n.ready.length && !n.working.length) say("Nothing is ready. Turn something under \"Not clear yet\" into a question, or add the first question.");
  }
}
