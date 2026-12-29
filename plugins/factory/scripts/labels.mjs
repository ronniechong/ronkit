// The labels on a task's issue: what kind of work it is, where it is, and whether it was stopped.
// GitHub sees "Status:Ready" and "status:ready" as the same label, so capitals are ignored everywhere.

import { RISKS, SIZES, STEPS, TYPES } from "./shapes.mjs";

const STOPPED = "stopped";
// A finished task has no status label, because its issue is closed.
const STATUS_LABELS = new Map(Object.keys(STEPS).filter(status => status !== "Done")
  .map(status => [status, `status:${status.toLowerCase().replaceAll(" ", "-")}`]));
const OWN = [...STATUS_LABELS.values(), STOPPED];

const STATUS_MEANS = {
  "Backlog": ["ededed", "Not approved yet"],
  "Ready": ["0e8a16", "Can start when the tasks it waits for are done"],
  "Building": ["1d76db", "Being written, checked or fixed"],
  "Review": ["5319e7", "Being reviewed or merged"],
  "Needs you": ["fbca04", "Only a person can resolve it; the newest Factory comment says what to do"]
};
const GRAY = "c5def5";

const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const isOwn = label => OWN.some(own => same(own, label));

// The labels that say what kind of work a task is.
export const taskLabels = ({ type, areas, size, risk }) =>
  [`type:${type}`, ...areas.map(area => `area:${area}`), `size:${size}`, `risk:${risk}`];

// Every label the factory uses, as GitHub wants them when they are created.
export const allLabels = areas => [
  ...Object.entries(STATUS_MEANS).map(([status, [color, description]]) => ({ name: STATUS_LABELS.get(status), color, description })),
  { name: STOPPED, color: "b60205", description: "Stopped by a person, and waits until it is resumed" },
  ...TYPES.map(type => ({ name: `type:${type}`, color: GRAY, description: `Kind of work: ${type}` })),
  ...SIZES.map(size => ({ name: `size:${size}`, color: GRAY, description: size === "S" ? "Small task" : "Medium task" })),
  ...RISKS.map(risk => ({ name: `risk:${risk}`, color: risk === "high" ? "d93f0b" : GRAY, description: `Risk if it goes wrong: ${risk}` })),
  ...areas.map(area => ({ name: `area:${area}`, color: GRAY, description: `Part of the product: ${area}` }))
];

// The full new list for an issue that has `labels` now. Labels that do not show a status or a stop are kept.
export function setStatus(labels, { status, stopped }) {
  if (!Object.keys(STEPS).includes(status) || typeof stopped !== "boolean") throw new TypeError("a known status is needed, and stopped as true or false");
  return [...labels.filter(label => !isOwn(label)), ...(status === "Done" ? [] : [STATUS_LABELS.get(status)]), ...(stopped ? [STOPPED] : [])];
}

// `state` is GitHub's own word, "OPEN" or "CLOSED". Gives `{ status, stopped }`, or `{ problem }` when the labels do not
// say exactly one thing. A change can be seen half done, so read a second time before reporting a problem.
export function readStatus({ labels, state }) {
  if (state !== "OPEN" && state !== "CLOSED") throw new TypeError("the state of an issue must be OPEN or CLOSED");
  const found = [...STATUS_LABELS].filter(([, name]) => labels.some(label => same(label, name))).map(([status]) => status);
  const stopped = labels.some(label => same(label, STOPPED));
  if (state === "CLOSED") return found.length ? { problem: `it is closed but still has a status: ${found.join(", ")}` } : { status: "Done", stopped };
  if (found.length === 1) return { status: found[0], stopped };
  return { problem: found.length ? `it has more than one status: ${found.join(", ")}` : "it is open but has no status" };
}
