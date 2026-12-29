// The exact form of everything the rules accept. Each check returns a list of
// problems, empty when the value is good. Problems name the field and never
// repeat its value, which could hold personal information.

export const STEPS = {
  "Backlog": ["waiting"],
  "Ready": ["waiting"],
  "Building": ["build", "check", "fix"],
  "Review": ["review", "gate", "merge", "verify"],
  "Needs you": ["question", "ready_to_merge"],
  "Done": ["merged", "cancelled"]
};
export const REVIEWERS = ["security_quick", "security", "code", "ui", "qa"];
export const ROLES = {
  build: ["builder"], fix: ["builder"], review: REVIEWERS, gate: ["gatekeeper"],
  check: ["script"], merge: ["script"], verify: ["script"]
};
export const AGENT_REASONS = [
  "Needs an account or key", "Costs money", "Cannot be undone", "Weakens a protection", "Plan does not cover it"
];
export const REASONS = [...AGENT_REASONS, "Agents are stuck", "Ready for you to merge"];

const lookUp = (table, key) => typeof key === "string" && Object.hasOwn(table, key) ? table[key] : null;

export const rule = (test, wants) => (value, at) => test(value) ? [] : [`${at} must be ${wants}`];
export const wholeNumber = min => rule(v => Number.isSafeInteger(v) && v >= min, `a whole number, ${min} or more`);
const oneOf = names => rule(v => names.includes(v), `one of: ${names.join(", ")}`);
const orNull = check => (value, at) => value === null ? [] : check(value, at);
export const text = rule(v => typeof v === "string" && v.trim() !== "", "text that is not empty");
const yesOrNo = rule(v => typeof v === "boolean", "true or false");
const version = rule(v => typeof v === "string" && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(v), "a full Git commit id");
const id = wholeNumber(1);

export const listOf = (item, min = 0) => (value, at) => {
  if (!Array.isArray(value)) return [`${at} must be a list`];
  if (value.length < min) return [`${at} must not be empty`];
  return Array.from(value, (v, i) => item(v, `${at}[${i}]`)).flat();
};

// A field name can hold personal information too, even a plain word, so only the names used here are repeated.
const FIELDS = [
  "number", "type", "areas", "size", "risk", "wave", "blockedBy", "status", "step", "stopped", "attempt", "round",
  "checkFixes", "lastTry", "agentRuns", "version", "files", "findings", "reason", "id", "role", "level", "text", "file",
  "state", "task", "try", "action", "answer", "result", "summary", "reply", "finding", "outcome", "note", "ask",
  "verdict", "recheck", "reasons", "failed"
];
const nameOf = key => FIELDS.includes(key) ? `the field "${key}"` : "an unknown field";

// `fieldsFor` gets the value, because some fields belong only with certain answers.
export const shape = fieldsFor => (value, at) => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return [`${at} must be an object`];
  const fields = fieldsFor(value);
  return [
    ...Object.entries(fields).flatMap(([key, check]) =>
      Object.hasOwn(value, key) ? check(value[key], `${at}.${key}`) : [`${at}.${key} is missing`]),
    ...Object.keys(value).filter(key => !Object.hasOwn(fields, key)).map(key => `${at} must not have ${nameOf(key)}`)
  ];
};

const newFinding = { level: oneOf(["must_fix", "suggestion"]), text, file: orNull(text) };
const RECHECKED = ["fixed", "open", "accepted"];

export const TYPES = ["feature", "bug", "chore", "docs", "test", "research"];
export const SIZES = ["S", "M"];
export const RISKS = ["low", "high"];

// Fields that a drafted task and a loaded one share.
export const TASK_LABELS = { type: oneOf(TYPES), size: oneOf(SIZES), risk: oneOf(RISKS) };

const taskShape = shape(({ status }) => ({
  number: id,
  type: TASK_LABELS.type,
  areas: listOf(text),
  size: TASK_LABELS.size,
  risk: TASK_LABELS.risk,
  wave: wholeNumber(1),
  blockedBy: listOf(id),
  status: oneOf(Object.keys(STEPS)),
  step: oneOf(lookUp(STEPS, status) ?? Object.values(STEPS).flat()),
  stopped: yesOrNo,
  attempt: wholeNumber(1),
  round: wholeNumber(1),
  checkFixes: wholeNumber(0),
  lastTry: yesOrNo,
  agentRuns: wholeNumber(0),
  version: orNull(version),
  files: listOf(text),
  findings: listOf(shape(() => ({ id, role: oneOf([...REVIEWERS, "gatekeeper"]), ...newFinding, state: oneOf(RECHECKED) }))),
  ...(status === "Needs you" && { reason: oneOf(REASONS) })
}));

export const repeated = values => [...new Set(values.filter((v, i) => values.indexOf(v) !== i))];

export function checkTask(task) {
  const problems = taskShape(task, "task");
  if (problems.length) return problems;
  return repeated(task.findings.map(f => f.id)).map(n => `task.findings has the id ${n} more than once`);
}

// One example loop as a list of task numbers, or null.
export function findLoop(tasks) {
  const left = new Map(tasks.map(t => [t.number, t.blockedBy]));
  for (let before = -1; before !== left.size;) {
    before = left.size;
    for (const [number, blockers] of left) if (!blockers.some(b => left.has(b))) left.delete(number);
  }
  if (!left.size) return null;
  const path = [];
  let at = left.keys().next().value;
  while (!path.includes(at)) {
    path.push(at);
    at = left.get(at).find(b => left.has(b));
  }
  return [...path.slice(path.indexOf(at)), at];
}

export function checkTasks(tasks) {
  if (!Array.isArray(tasks)) return ["tasks must be a list"];
  const problems = Array.from(tasks, (task, i) => checkTask(task).map(p => `tasks[${i}]: ${p}`)).flat();
  if (problems.length) return problems;
  const numbers = tasks.map(t => t.number), loop = findLoop(tasks);
  return [
    ...repeated(numbers).map(n => `task ${n} is listed more than once`),
    ...tasks.flatMap(t => t.blockedBy.filter(b => !numbers.includes(b)).map(b => `task ${t.number} is blocked by ${b}, which does not exist`)),
    ...(loop ? [`tasks block each other in a loop: ${loop.join(" -> ")}`] : [])
  ];
}

export const actionId = ({ task, attempt, round, step, role, try: count }) => [task, attempt, round, step, role, count].join("-");

const actionShape = shape(({ step }) => ({
  id: text,
  task: id,
  attempt: wholeNumber(1),
  round: wholeNumber(1),
  step: oneOf(Object.keys(ROLES)),
  role: oneOf(lookUp(ROLES, step) ?? [...new Set(Object.values(ROLES).flat())]),
  try: wholeNumber(1),
  version
}));

export function checkAction(action) {
  const problems = actionShape(action, "action");
  if (problems.length) return problems;
  return action.id === actionId(action) ? [] : ["action.id does not match the rest of the action"];
}

const question = { reason: oneOf(AGENT_REASONS), ask: text };
const recheck = listOf(shape(() => ({ finding: id, outcome: oneOf(RECHECKED) })));

const builder = shape(({ result }) => ({
  result: oneOf(["done", "ask", "too_big"]),
  summary: text,
  reply: listOf(shape(() => ({ finding: id, outcome: oneOf(["fixed", "declined"]), note: text }))),
  ...(result === "ask" && question)
}));
const reviewer = shape(() => ({
  verdict: oneOf(["pass", "fail"]),
  summary: text,
  findings: listOf(shape(() => newFinding)),
  recheck
}));
const gatekeeper = shape(({ verdict }) => ({
  verdict: oneOf(["safe", "not_yet", "person"]),
  summary: text,
  reasons: listOf(text, verdict === "not_yet" ? 1 : 0),
  recheck,
  ...(verdict === "person" && question)
}));
const ANSWERS = { builder, gatekeeper, ...Object.fromEntries(REVIEWERS.map(role => [role, reviewer])) };

// `failed` holds the names of the failed checks and tests, not their output.
const outcome = (names, failure) => shape(value => ({
  outcome: oneOf(names),
  ...(value.outcome === failure && { failed: listOf(text, 1) })
}));
const RESULTS = {
  check: outcome(["passed", "failed"], "failed"),
  merge: outcome(["merged", "conflict", "checks_failed"], "checks_failed"),
  verify: outcome(["passed", "failed"], "failed")
};

// The role and step come from the saved action, never from what was sent back.
export function checkAnswer(role, sent) {
  const answer = lookUp(ANSWERS, role);
  if (!answer) return ["this action does not accept an answer from an agent"];
  return shape(() => ({ action: text, version, answer }))(sent, "sent");
}

export function checkScriptResult(step, sent) {
  const result = lookUp(RESULTS, step);
  if (!result) return ["this action does not accept a result from a script"];
  return shape(() => ({ action: text, version, result }))(sent, "sent");
}
