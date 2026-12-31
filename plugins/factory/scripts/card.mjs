// The report card of a task: everything the agents said about it, made again from the task's log each time.
//
// The log is a list, oldest first, that only grows. `logEntries` makes its entries. Each has `kind`, `at` (milliseconds),
// `attempt`, `round` and `lastTry`, and what belongs to its kind:
//   answer       action, model, startedAt, isStandIn, answer, findings (the new ones), states ([{ finding, outcome }])
//   failed       action, model, startedAt. The agent ended without a good answer.
//   result       action, startedAt, result, undone. From a script.
//   push_stopped, undecided, owner_merged, recovered, lost
//   owner        name
//   tripped      rule
//   needs_you    reason
//
// The text of an agent is a passage. It is shown only when `read` says that it may be, so a card never holds an unchecked one.

import { createHash } from "node:crypto";
import { readAnswer } from "./answers.mjs";
import { HIDDEN, HOW_TO_ACCEPT, LONGEST_BODY, harmless, item, joined, nameOfRole, placeOfHidden } from "./posts.mjs";

const NOT_READ = "_not checked for private details yet_";
const LONGEST_PASSAGE = 4000;
// For the first line, a repeated heading and the marker of each part.
const RESERVED = 500;

// The same text always has the same id, so a passage is read only once.
export const passageId = text => createHash("sha256").update(text).digest("hex");

const taskIn = (state, number) => state.tasks.find(t => t.number === number);
const actionIn = (state, id) => Object.values(state.records).flatMap(r => r.current).find(e => e.action.id === id)?.action;
const resultIn = (state, id) => Object.values(state.records).map(({ current, past }) => current.find(e => e.action.id === id)?.result ?? past[id]).find(Boolean) ?? null;

function answerEntry(before, after, { sent }, action, settings) {
  const old = taskIn(before, action.task), known = old.findings.map(f => f.id), { findings } = taskIn(after, action.task);
  const { answer } = readAnswer(old, action.role, sent, settings);
  return {
    kind: "answer", action, answer, findings: findings.filter(f => !known.includes(f.id)).map(({ id, level, text, file }) => ({ id, level, text, file })),
    states: (answer.recheck ?? []).map(({ finding }) => ({ finding, outcome: findings.find(f => f.id === finding).state }))
  };
}

function ofEvent(before, event, after, settings) {
  const action = event.action && actionIn(before, event.action);
  if (action) {
    if (event.kind === "undecided") return after.undecided.includes(action.task) ? [{ kind: "undecided", action }] : [];
    // What was refused, or sent twice, changed nothing.
    const result = resultIn(after, action.id);
    if (!result || resultIn(before, action.id)) return [];
    if (result.kind === "answer") return [answerEntry(before, after, event, action, settings)];
    return [{ kind: result.kind, action, ...(result.kind === "result" && { result: result.sent.result, undone: result.undone ?? false }) }];
  }
  const changed = before.tasks.filter(t => JSON.stringify(t) !== JSON.stringify(taskIn(after, t.number)));
  if (event.kind === "recovered") return changed.map(t => ({ task: t.number, kind: t.findings.length && !taskIn(after, t.number)?.findings.length ? "lost" : "recovered" }));
  if (event.kind === "owner_merged") return changed.filter(t => t.number === event.task).map(t => ({ task: t.number, kind: "owner_merged" }));
  if (event.kind !== "owner") return [];
  return changed.filter(t => t.number === event.task || taskIn(after, t.number).step === "cancelled").map(t => ({ task: t.number, kind: "owner", name: event.name }));
}

// What to add to the logs after `advance` turned the state `before` into `after`. Call it only when the event was not refused,
// or was a bad answer. `more`: { at, startedAt, model, isStandIn }, as far as they apply.
// Gives a list of `{ task, entry }`.
export function logEntries(before, event, after, settings, { at, ...more }) {
  const said = ofEvent(before, event, after, settings).map(({ task, ...entry }) => ({ task: task ?? entry.action.task, entry: { ...entry, ...(entry.action && more) } }));
  // One event can also end other tasks, such as one that has no agents left.
  const ended = before.tasks.flatMap(({ number, status }) => {
    const task = taskIn(after, number), had = before.records[number].trips.length;
    return [
      ...(after.records[number]?.trips ?? []).slice(had).map(({ rule }) => ({ task: number, entry: { kind: "tripped", rule } })),
      ...(task?.status === "Needs you" && status !== "Needs you" ? [{ task: number, entry: { kind: "needs_you", reason: task.reason } }] : [])
    ];
  });
  return [...said, ...ended].map(({ task, entry }) => {
    const { attempt, round, lastTry } = taskIn(before, task);
    return { task, entry: { ...entry, at, attempt, round, lastTry } };
  });
}

const findingText = ({ file, text }) => file === null ? text : `${file}: ${text}`;

const VERDICTS = { pass: "approved", fail: "changes needed", safe: "safe to merge", not_yet: "not yet", person: "a person must decide" };
const RESULTS = { done: "finished", ask: "asked you", too_big: "too big, proposed a split" };
const NOT_CHECKED = "not checked, does not exist yet";
const STATES = { open: "open", fixed: "fixed", accepted: "accepted as it is", dropped: "dropped, because the work started again" };
const REPLIES = { fixed: "says it is fixed", declined: "declined" };
const RULES = {
  nothing_changed: "the last fix changed nothing", same_checks_fail: "the same checks kept failing",
  same_findings_open: "the same findings stayed open", out_of_agents: "it used as many agents as a task may"
};
const OWNER = {
  answered: "You answered on the issue, so a new attempt started.", retry: "You started it again from nothing.", cancel: "It was cancelled.",
  stop: "You stopped it.", resume: "You let it go on.", approve: "You approved it."
};
const SCRIPTS = { check: "Checks", merge: "Merge", verify: "Checks after the merge" };
const OUTCOMES = { passed: "passed", failed: "failed", merged: "done", conflict: "stopped by a conflict", checks_failed: "stopped, because checks failed" };

const capital = text => text[0].toUpperCase() + text.slice(1);
const time = at => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const place = ({ attempt, round }) => `attempt ${attempt}, round ${round}`;
const short = version => version ? ` \`${version.slice(0, 7)}\`` : "";
const inside = line => `  ${line.replace(/\n(?=.)/g, "\n  ")}`;

function when({ at, startedAt, action }, isReview) {
  const minutes = startedAt === undefined ? null : Math.max(1, Math.round((at - startedAt) / 60_000));
  const took = minutes === null ? "" : `, took ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  return `${time(at)}${took}${isReview && action.version ? `, looked at version${short(action.version)}` : ""}`;
}

const heading = ({ action: { role }, model }, verdict) => `### ${nameOfRole(role)}${model ? ` (${harmless(model)})` : ""}: ${verdict}`;
const verdictOf = ({ isStandIn, answer }) => isStandIn ? NOT_CHECKED : VERDICTS[answer.verdict] ?? RESULTS[answer.result];

// What later entries say about each finding. Its number is used again after the work started from nothing.
function follow(log) {
  const about = new Map();
  let known = new Map();
  const drop = () => {
    for (const f of known.values()) if (f.state === "open") f.state = "dropped";
    known = new Map();
  };
  for (const entry of log) {
    if (entry.kind === "lost" || (entry.kind === "owner" && entry.name === "retry")) drop();
    if (entry.kind !== "answer") continue;
    for (const { finding, outcome, note } of entry.answer.reply ?? [])
      known.get(finding)?.said.push({ who: `Builder, ${place(entry)}, ${REPLIES[outcome]}`, note });
    for (const { finding, outcome } of entry.states) {
      const f = known.get(finding);
      if (!f) continue;
      f.state = outcome;
      f.said.push({ who: `${nameOfRole(entry.action.role)}, ${place(entry)}: ${STATES[outcome]}` });
    }
    about.set(entry, entry.findings.map(finding => {
      const f = { ...finding, state: "open", said: [] };
      known.set(f.id, f);
      return f;
    }));
  }
  return about;
}

const ONE_LINE = {
  push_stopped: () => "The change was not pushed, because it touches a protection of this repo.",
  undecided: () => "The checks after the merge could not decide. They run again in the next run.",
  owner_merged: () => "You merged it.",
  recovered: () => "The factory was interrupted, and went on from what GitHub shows.",
  lost: () => "What was saved on this computer got lost, so the work was checked again from the start.",
  owner: ({ name }) => OWNER[name],
  tripped: ({ rule }) => `The factory stopped trying, because ${RULES[rule]}.`,
  needs_you: ({ reason }) => `It needed you: ${reason}.`
};

// The pieces of an entry. Each is `{ text, isNext }`, where `isNext` keeps it in the list of the one before.
function show(entry, findings, passage) {
  const { kind, action } = entry, para = text => ({ text }), who = action && nameOfRole(action.role);
  if (kind === "failed") return [para(heading(entry, "ended without a usable answer")), para(when(entry, action.role !== "builder"))];
  if (kind === "result") {
    const { outcome, failed = [] } = entry.result;
    return [
      para(`### ${SCRIPTS[action.step]}: ${OUTCOMES[outcome]}`), para(when(entry, true)),
      ...failed.map((name, i) => ({ text: item(harmless(name.slice(0, 200))), isNext: i > 0 })),
      ...(entry.undone ? [para("The merge was undone.")] : [])
    ];
  }
  if (kind !== "answer") return [para(`${time(entry.at)}: ${ONE_LINE[kind](entry)}`)];
  const { answer, isStandIn } = entry;
  if (isStandIn) return [para(heading(entry, verdictOf(entry)))];
  const at = what => `${who}, ${place(entry)}, ${what}`;
  const reasons = answer.verdict === "not_yet" ? [] : answer.reasons ?? [];
  const list = [
    ...reasons.map(text => [item(passage(text, at("reason")))]),
    ...findings.map(f => [
      item(`**${f.level === "must_fix" ? "Must fix" : "Suggestion"}${f.level === "must_fix" || f.state !== "open" ? `, ${STATES[f.state]}` : ""}:** ${passage(findingText(f), at("finding"))}`),
      ...f.said.map(({ who: speaker, note }) => inside(item(note === undefined ? speaker : `${speaker}: ${passage(note, `${speaker}, note`)}`)))
    ])
  ].flat();
  return [
    para(heading(entry, verdictOf(entry))), para(when(entry, action.role !== "builder")), para(passage(answer.summary, at("summary"))),
    ...(answer.ask ? [para(`**Asked you:** ${passage(answer.ask, at("question"))}`)] : []),
    ...list.map((text, i) => ({ text, isNext: i > 0 }))
  ];
}

const resultOf = ({ status, step, reason, stopped }) =>
  step === "ready_to_merge" ? "ready for you to merge" : status === "Needs you" ? `needs you: ${reason}` : status === "Done" ? step
  : `${status.toLowerCase()}${stopped ? ", stopped" : ""}`;

function table(log) {
  const latest = new Map();
  for (const entry of log) if (entry.kind === "answer" && entry.action.role !== "builder") latest.set(entry.action.role, entry);
  if (!latest.size) return [];
  return [[
    "| Agent | Latest verdict | When | Version |", "|---|---|---|---|",
    ...[...latest].map(([role, entry]) => `| ${nameOfRole(role)} | ${capital(verdictOf(entry))} | ${capital(place(entry))} |${entry.isStandIn ? "" : short(entry.action.version)} |`)
  ].join("\n")];
}

// Puts the pieces in as few parts as possible. A part that starts in the middle of a round says which one it is.
function pack(pieces, longest) {
  const parts = [];
  let heading = null;
  for (const { text, isNext, isRound } of pieces) {
    const last = parts.at(-1), sep = isNext ? "\n" : "\n\n";
    if (last !== undefined && last.length + sep.length + text.length <= longest) parts[parts.length - 1] += sep + text;
    else parts.push(heading && !isRound ? `${heading}, continued\n\n${text}` : text);
    if (isRound) heading = text;
  }
  return parts;
}

// `task`: as it is saved. `title`: of its issue. `pullRequest`: its number, or null. `read`: what the scan and the reader said about
// each passage by its id, "clean" or "hidden".
// The hidden marker of each part says since when the log goes, because a log that was lost and began again gives another card.
// Gives `{ parts, unread }`: the text of each comment, and `{ id, where, text }` for each passage that nobody has read. Those are
// not shown, so post the card only when `unread` is empty.
export function makeCard({ task, title, pullRequest, log, read, longest = LONGEST_BODY }) {
  const unread = new Map();
  let hasHidden = false;
  const passage = (text, where) => {
    const id = passageId(text), said = Object.hasOwn(read, id) ? read[id] : null;
    if (said === "hidden") hasHidden = true;
    else if (said !== "clean" && !unread.has(id)) unread.set(id, { id, where, text });
    if (said !== "clean") return said === "hidden" ? HIDDEN : NOT_READ;
    // Half a character would be left at the cut.
    return text.length <= LONGEST_PASSAGE ? harmless(text)
      : `${harmless(text.slice(0, LONGEST_PASSAGE).replace(/[\uD800-\uDBFF]$/, ""))} … _cut here, the rest is in_ ${placeOfHidden(task.number)}`;
  };

  const about = follow(log);
  const rounds = log.flatMap((entry, i) => {
    const before = log[i - 1], isNew = !before || before.attempt !== entry.attempt || before.round !== entry.round;
    return [
      ...(isNew ? [{ text: `## ${capital(place(entry))}${entry.lastTry ? ", the last try" : ""}`, isRound: true }] : []),
      ...show(entry, about.get(entry), passage)
    ];
  });
  const facts = [
    `**Result:** ${resultOf(task)}`, ...(pullRequest === null ? [] : [`**Pull request:** #${pullRequest}`]), `**Now at:** ${place(task)}`,
    ...(log.length ? [`**Started:** ${time(log[0].startedAt ?? log[0].at)}`] : []),
    ...(log.length && task.status === "Done" ? [`**Finished:** ${time(log.at(-1).at)}`] : [])
  ];
  const top = [
    `# ${harmless(title)}`, facts.map(item).join("\n"), ...(task.step === "ready_to_merge" ? [HOW_TO_ACCEPT] : []),
    ...(hasHidden ? [`Some passages are hidden. You can read them on your computer, in ${placeOfHidden(task.number)}.`] : []), ...table(log)
  ].map(text => ({ text }));

  const parts = pack([...top, ...rounds], longest - RESERVED);
  return {
    parts: parts.map((text, i) => joined([`**Factory** · Report card for #${task.number}${parts.length > 1 ? `, part ${i + 1} of ${parts.length}` : ""}`, text],
      { kind: "card", task: task.number, part: i + 1, parts: parts.length, since: log[0]?.at ?? 0 })),
    unread: [...unread.values()]
  };
}
