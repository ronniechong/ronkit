// Fills the page with a plan's data. The same files always give the same page.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { index, next, settled, stateOf } from "./plan.mjs";

export function pageData(planning) {
  const { map, questions } = planning, byId = index(questions);
  const dates = questions.flatMap(q => [...q.talk.map(t => t.at), ...q.earlier.map(e => e.on)]).sort();
  return {
    schema: 1, project: map.project, destination: map.destination,
    updatedAt: dates.at(-1) ?? null, // from the content, never from the clock
    finished: next(planning).finished,
    questions: questions.map(({ file, status, ...q }) => ({
      ...q, state: stateOf({ ...q, status }, byId), waitsFor: q.after.filter(id => !settled(byId.get(id))).length
    })),
    fog: map.fog, outside: map.outside
  };
}

export function pageFor(planning) {
  const template = readFileSync(new URL("page.html", import.meta.url), "utf8");
  // "<" is escaped so that no text in a plan can end the data block early.
  const data = JSON.stringify(pageData(planning), null, 1).replaceAll("<", "\\u003c");
  return template.replace("{{DATA}}", () => data);
}

// Returns whether the page changed.
export function build(dir, planning) {
  const file = join(dir, "pathfinder.html"), page = pageFor(planning);
  if (existsSync(file) && readFileSync(file, "utf8") === page) return false;
  writeFileSync(file, page);
  return true;
}
