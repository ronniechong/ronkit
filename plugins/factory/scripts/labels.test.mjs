import assert from "node:assert/strict";
import { test } from "node:test";
import { allLabels, readStatus, setStatus, taskLabels } from "./labels.mjs";
import { RISKS, SIZES, STEPS, TYPES } from "./shapes.mjs";

const freeze = value => {
  if (value && typeof value === "object") Object.values(value).forEach(freeze);
  return Object.freeze(value);
};

const NAMES = {
  "Backlog": "status:backlog", "Ready": "status:ready", "Building": "status:building",
  "Review": "status:review", "Needs you": "status:needs-you"
};
const STATUSES = Object.keys(STEPS);
const OPEN_STATUSES = STATUSES.filter(status => status !== "Done");
const BOOLEANS = [false, true];

test("every status, stopped or not, is written with the exact label names", () => {
  for (const status of STATUSES) for (const stopped of BOOLEANS) {
    const expected = [...(status === "Done" ? [] : [NAMES[status]]), ...(stopped ? ["stopped"] : [])];
    assert.deepEqual(setStatus([], { status, stopped }), expected, `${status} ${stopped}`);
  }
});

test("every status, stopped or not, is read back from what was written", () => {
  for (const status of STATUSES) for (const stopped of BOOLEANS) {
    const state = status === "Done" ? "CLOSED" : "OPEN";
    const labels = setStatus(["type:feature"], { status, stopped });
    assert.deepEqual(readStatus({ labels, state }), { status, stopped }, `${status} ${stopped}`);
  }
});

test("a finished task has no status label and a closed issue", () => {
  assert.deepEqual(setStatus(["status:review"], { status: "Done", stopped: false }), []);
  assert.deepEqual(readStatus({ labels: [], state: "CLOSED" }), { status: "Done", stopped: false });
  assert.deepEqual(readStatus({ labels: ["stopped"], state: "CLOSED" }), { status: "Done", stopped: true });
});

const FOREIGN = ["type:feature", "status:blocked", "status", "not-stopped", "stopped-by-me", "status:ready-soon", "area:core", "status: ready", "x"];

test("labels that are not ours are kept, in order, around the new ones", () => {
  for (const status of STATUSES) for (const stopped of BOOLEANS) {
    const mine = setStatus([], { status, stopped });
    assert.deepEqual(setStatus(FOREIGN, { status, stopped }), [...FOREIGN, ...mine], `${status} ${stopped}`);
  }
  assert.deepEqual(setStatus(["b", "status:ready", "a", "stopped", "c"], { status: "Review", stopped: false }), ["b", "a", "c", "status:review"]);
});

test("old status labels in any capitals are replaced", () => {
  const old = ["Status:Ready", "STATUS:BUILDING", "status:Needs-You", "STOPPED", "Stopped", "Status:Review", "STATUS:BACKLOG"];
  for (const stopped of BOOLEANS) {
    assert.deepEqual(setStatus(["keep", ...old, "also"], { status: "Ready", stopped }), ["keep", "also", "status:ready", ...(stopped ? ["stopped"] : [])]);
  }
  assert.deepEqual(setStatus(old, { status: "Done", stopped: false }), []);
});

test("the list that is given is not changed", () => {
  const labels = freeze(["a", "Status:Ready", "STOPPED", "b"]);
  const copy = structuredClone(labels);
  const result = setStatus(labels, { status: "Building", stopped: true });
  assert.deepEqual(labels, copy);
  assert.notEqual(result, labels);
  const same = freeze(["a"]);
  assert.notEqual(setStatus(same, { status: "Done", stopped: false }), same);
  assert.deepEqual(readStatus(freeze({ labels, state: "OPEN" })), { status: "Ready", stopped: true });
});

test("setStatus refuses an unknown status or a stopped that is not true or false", () => {
  const bad = [
    [{ status: "Blocked", stopped: false }], [{ status: "ready", stopped: false }], [{ status: "", stopped: false }],
    [{ status: undefined, stopped: false }], [{ status: null, stopped: false }], [{ status: 1, stopped: false }],
    [{ status: ["Ready"], stopped: false }], [{ status: "constructor", stopped: false }], [{ status: "__proto__", stopped: false }],
    [{ status: "Ready" }], [{ status: "Ready", stopped: "true" }], [{ status: "Ready", stopped: 1 }], [{ status: "Ready", stopped: 0 }],
    [{ status: "Ready", stopped: null }], [{ status: "Ready", stopped: undefined }], [{ status: "Ready", stopped: [] }]
  ];
  for (const [options] of bad) assert.throws(() => setStatus([], options), TypeError, JSON.stringify(options));
});

test("readStatus reads each open status, with and without stopped", () => {
  for (const status of OPEN_STATUSES) for (const stopped of BOOLEANS) {
    const labels = ["x", NAMES[status], ...(stopped ? ["stopped"] : []), "y"];
    assert.deepEqual(readStatus({ labels, state: "OPEN" }), { status, stopped });
  }
});

test("readStatus reads labels in any capitals", () => {
  assert.deepEqual(readStatus({ labels: ["Status:Ready", "STOPPED"], state: "OPEN" }), { status: "Ready", stopped: true });
  assert.deepEqual(readStatus({ labels: ["STATUS:NEEDS-YOU"], state: "OPEN" }), { status: "Needs you", stopped: false });
  assert.deepEqual(readStatus({ labels: ["Stopped"], state: "CLOSED" }), { status: "Done", stopped: true });
});

test("an open issue with no status is a problem, even when stopped", () => {
  const none = { problem: "it is open but has no status" };
  assert.deepEqual(readStatus({ labels: [], state: "OPEN" }), none);
  assert.deepEqual(readStatus({ labels: ["stopped", "type:feature"], state: "OPEN" }), none);
});

test("an open issue with two statuses is a problem, for every pair", () => {
  for (const [i, first] of OPEN_STATUSES.entries()) for (const second of OPEN_STATUSES.slice(i + 1)) for (const labels of [[NAMES[first], NAMES[second]], [NAMES[second], NAMES[first]]]) {
    const result = readStatus({ labels, state: "OPEN" });
    assert.deepEqual(Object.keys(result), ["problem"]);
    assert.equal(result.problem, `it has more than one status: ${first}, ${second}`, labels.join());
  }
});

test("a closed issue that still has a status is a problem", () => {
  for (const status of OPEN_STATUSES) {
    assert.deepEqual(readStatus({ labels: [NAMES[status]], state: "CLOSED" }), { problem: `it is closed but still has a status: ${status}` });
  }
  assert.deepEqual(readStatus({ labels: ["status:ready", "STATUS:REVIEW", "stopped"], state: "CLOSED" }),
    { problem: "it is closed but still has a status: Ready, Review" });
});

test("status labels that are not ours are ignored", () => {
  for (const label of ["status:blocked", "status:done", "status:", "status", "status:ready-soon", "status:ready ", "my-status:ready", "not-stopped"]) {
    assert.deepEqual(readStatus({ labels: [label], state: "OPEN" }), { problem: "it is open but has no status" }, label);
    assert.deepEqual(readStatus({ labels: [label], state: "CLOSED" }), { status: "Done", stopped: false }, label);
    assert.deepEqual(readStatus({ labels: [label, "status:ready"], state: "OPEN" }), { status: "Ready", stopped: false }, label);
  }
});

test("readStatus refuses a state that is not OPEN or CLOSED", () => {
  for (const state of ["open", "closed", "Open", "MERGED", "", " OPEN", undefined, null, true, 1, ["OPEN"]]) {
    assert.throws(() => readStatus({ labels: ["status:ready"], state }), TypeError, String(state));
  }
});

test("taskLabels gives the exact names, in order", () => {
  assert.deepEqual(taskLabels({ type: "feature", areas: ["core", "web"], size: "S", risk: "low" }),
    ["type:feature", "area:core", "area:web", "size:S", "risk:low"]);
  assert.deepEqual(taskLabels({ type: "research", areas: [], size: "M", risk: "high" }), ["type:research", "size:M", "risk:high"]);
});

const AREAS = ["core", "web", "a-b", "x".repeat(30)];
const produced = areas => [
  ...STATUSES.flatMap(status => BOOLEANS.flatMap(stopped => setStatus([], { status, stopped }))),
  ...TYPES.flatMap(type => SIZES.flatMap(size => RISKS.flatMap(risk => taskLabels({ type, areas, size, risk }))))
];

test("allLabels holds every label that can be produced, with no duplicates", () => {
  const names = allLabels(AREAS).map(label => label.name);
  const lower = names.map(name => name.toLowerCase());
  assert.equal(new Set(lower).size, lower.length);
  for (const name of produced(AREAS)) assert.ok(names.includes(name), `missing ${name}`);
  assert.deepEqual(new Set(names), new Set(produced(AREAS)));
  assert.deepEqual(allLabels([]).map(label => label.name).filter(name => name.startsWith("area:")), []);
  assert.equal(names.length, 6 + TYPES.length + SIZES.length + RISKS.length + AREAS.length);
});

test("every label fits what GitHub allows", () => {
  for (const label of allLabels(AREAS)) {
    assert.deepEqual(Object.keys(label).sort(), ["color", "description", "name"]);
    assert.ok(label.name.length > 0 && label.name.length <= 50, label.name);
    assert.ok(label.description.length > 0 && label.description.length <= 100, label.name);
    assert.match(label.color, /^[0-9a-fA-F]{6}$/, label.name);
  }
});

test("allLabels does not change the areas it is given", () => {
  const areas = freeze(["core"]);
  assert.equal(allLabels(areas).length, 6 + TYPES.length + SIZES.length + RISKS.length + 1);
});
