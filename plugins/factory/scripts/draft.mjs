// Checks a drafted milestone against the task rules, before anything is created from it.
// Problems name the place and never repeat a text or path, which could hold personal information.

import { anyMatch } from "./reviewers.mjs";
import { findLoop, listOf, repeated, rule, shape, TASK_LABELS, text, wholeNumber } from "./shapes.mjs";

const LONGEST_TITLE = 200; // GitHub refuses a title of more than 256 characters.
const LONGEST_CHAIN = 4;
const TINY_LINES = 20;

// Keys are printed and end up in the issues, so their form leaves no room for a name.
const key = letter => rule(v => typeof v === "string" && new RegExp(`^${letter}[1-9]\\d{0,2}$`).test(v), `${letter} and a number, such as ${letter}1`);
const title = rule(v => typeof v === "string" && v !== "" && v.trim() === v && v.length <= LONGEST_TITLE && !/\p{Cc}|[\u2028\u2029]/u.test(v),
  `one line of at most ${LONGEST_TITLE} characters, without spaces around it`);
// Reviewers are chosen by exact name, so "UI" would call nobody.
const area = rule(v => typeof v === "string" && /^[a-z0-9][a-z0-9-]{0,29}$/.test(v), "a short name in small letters, such as ui");
// A path in any other form could hide that two tasks touch the same file.
const path = rule(v => typeof v === "string" && v.trim() === v && !/[*?\\\p{Cc}]|^~/u.test(v) && !/(^|\/)\.{0,2}(\/|$)/.test(v.replace(/\/$/, "")),
  'a file from the top of the repo, such as "src/a.js", or a folder such as "src/", without wildcards');

const draftShape = shape(() => ({
  milestone: shape(() => ({ title, goal: text })),
  deliverables: listOf(shape(() => ({ key: key("D"), title, about: text })), 1),
  tasks: listOf(shape(({ type }) => ({
    key: key("T"),
    deliverable: key("D"),
    title,
    about: text,
    ...TASK_LABELS,
    areas: listOf(area),
    // The result of research can be an answer, without any change to the repo.
    lines: wholeNumber(type === "research" ? 0 : 1),
    files: listOf(path, type === "research" ? 0 : 1),
    follow: listOf(text),
    doneWhen: listOf(text, 1),
    proveIt: text,
    notIncluded: listOf(text),
    decisions: listOf(text),
    blockedBy: listOf(shape(() => ({ task: key("T"), reason: text })))
  })), 1),
  questions: listOf(text)
}));

const TEST_FILE = /(^|\/)(tests?|__tests__|androidTest|e2e)\/|[._-](test|spec)\.[^/]+$|(^|\/)test_[^/]+$|[a-z0-9]Tests?\.[^/.]+$/;
const notTests = files => files.filter(file => !TEST_FILE.test(file));

// Without a "/" at the end, a name with no dot could still be a folder.
const maybeFolder = file => file.endsWith("/") || !file.slice(file.lastIndexOf("/") + 1).includes(".");

// Macs ignore case in file names, and can write one accent in two ways.
const plain = value => value.normalize("NFC").toLowerCase().replace(/\/$/, "");
const overlap = (a, b) => {
  const [one, two] = [plain(a), plain(b)];
  return one === two || one.startsWith(`${two}/`) || two.startsWith(`${one}/`);
};

// Whether a pattern could match something inside a folder. When unsure, the answer is yes.
const reachesInto = (folder, pattern) => {
  const parts = folder.split("/"), wanted = pattern.split("/").slice(0, -1);
  const anyDepth = pattern.split("/").findIndex(part => part.includes("**"));
  const fixed = anyDepth === -1 ? wanted : wanted.slice(0, anyDepth);
  return (anyDepth !== -1 || fixed.length >= parts.length)
    && parts.every((part, i) => i >= fixed.length || anyMatch([part], [fixed[i]]));
};
const isSensitive = (file, patterns) => patterns.map(p => p.normalize("NFC")).some(pattern =>
  anyMatch([plain(file)], [pattern]) || (maybeFolder(file) && reachesInto(plain(file), pattern)));

const blockersOf = task => task.blockedBy.map(b => b.task);

function checkLinks({ deliverables, tasks }) {
  const parents = deliverables.map(d => d.key), keys = tasks.map(t => t.key);
  const loop = findLoop(tasks.map(t => ({ number: t.key, blockedBy: blockersOf(t) })).filter((t, i) => keys.indexOf(t.number) === i));
  return [
    ...[...repeated(parents), ...repeated(keys)].map(k => `${k} is listed more than once`),
    ...parents.filter(p => !tasks.some(t => t.deliverable === p)).map(p => `${p} has no tasks`),
    ...tasks.filter(t => !parents.includes(t.deliverable)).map(t => `${t.key} belongs to ${t.deliverable}, which does not exist`),
    ...tasks.flatMap(t => blockersOf(t).filter(b => !keys.includes(b)).map(b => `${t.key} is blocked by ${b}, which does not exist`)),
    ...tasks.flatMap(t => repeated(blockersOf(t)).map(b => `${t.key} is blocked by ${b} more than once`)),
    ...(loop ? [`tasks block each other in a loop: ${loop.join(" -> ")}`] : [])
  ];
}

const checkSize = ({ key, files, lines, doneWhen }, { maxFiles, maxChangedLines, maxAcceptance }) => [
  [notTests(files).length, maxFiles, "files, not counting tests"], [lines, maxChangedLines, "changed lines"], [doneWhen.length, maxAcceptance, "checks"]
].filter(([has, most]) => has > most).map(([has, most, what]) => `${key} has ${has} ${what}, and the most is ${most}`);

// Each task with everything it waits for, directly or through others, and its wave. The links must be good.
function followLinks(tasks) {
  const known = new Map();
  const visit = task => {
    if (known.has(task.key)) return known.get(task.key);
    const blockers = tasks.filter(t => blockersOf(task).includes(t.key)).map(visit);
    const found = {
      task,
      waitsFor: new Set(blockers.flatMap(b => [b.task.key, ...b.waitsFor])),
      wave: 1 + Math.max(0, ...blockers.map(b => b.wave)),
      chain: [...blockers.reduce((longest, b) => b.chain.length > longest.length ? b.chain : longest, []), task.key]
    };
    known.set(task.key, found);
    return found;
  };
  return tasks.map(visit);
}

const findClashes = followed => followed.flatMap((a, i) => followed.slice(i + 1).flatMap(b => {
  if (a.waitsFor.has(b.task.key) || b.waitsFor.has(a.task.key)) return [];
  const one = a.task.files.findIndex(file => b.task.files.some(other => overlap(file, other)));
  if (one === -1) return [];
  const two = b.task.files.findIndex(other => overlap(a.task.files[one], other));
  return [`${a.task.key} and ${b.task.key} could run at the same time and touch the same file: ${a.task.key}.files[${one}] and ${b.task.key}.files[${two}]`];
}));

function findWarnings(followed) {
  const longest = followed.reduce((a, b) => b.chain.length > a.chain.length ? b : a).chain;
  return [
    ...followed.flatMap(({ task: { key, title, type, files, lines } }) => [
      ...(/\band\b/i.test(title) ? [`${key} has "and" in its title, so it may be two tasks`] : []),
      ...files.flatMap((file, i) => maybeFolder(file) ? [`${key}.files[${i}] looks like a folder; name the files if they are known`] : []),
      ...(type !== "research" && lines <= TINY_LINES && notTests(files).length <= 1 ? [`${key} is one tiny change, so it may fit in another task`] : [])
    ]),
    ...(longest.length > LONGEST_CHAIN ? [`${longest.length} tasks wait for each other in a row: ${longest.join(" -> ")}`] : [])
  ];
}

// `loaded`: the titles of the milestones that are already loaded. It is needed, so that this is not left unchecked by mistake.
// Gives `{ draft, waves, warnings, raised }`, or `{ problems }` when anything is wrong.
// `draft` is a copy in which the risk of the tasks in `raised` became high. `waves` is a list of lists of task keys.
export function checkDraft(draft, { taskSize, review }, loaded) {
  if (!Array.isArray(loaded)) throw new TypeError("the check needs the list of loaded milestones");
  const misshapen = draftShape(draft, "draft");
  if (misshapen.length) return { problems: misshapen };

  const { milestone, tasks, questions } = draft;
  const badLinks = checkLinks(draft);
  const followed = badLinks.length ? [] : followLinks(tasks);
  const problems = [
    ...(loaded.some(name => plain(name.trim()) === plain(milestone.title)) ? ["this milestone is already loaded, so change its issues on GitHub"] : []),
    ...(questions.length ? [`questions still to be answered: ${questions.length}`] : []),
    ...badLinks,
    ...tasks.flatMap(task => checkSize(task, taskSize)),
    ...findClashes(followed)
  ];
  if (problems.length) return { problems };

  const raised = tasks.filter(t => t.risk !== "high" && t.files.some(file => isSensitive(file, review.alwaysReview.security))).map(t => t.key);
  const copy = structuredClone(draft);
  for (const task of copy.tasks) if (raised.includes(task.key)) task.risk = "high";
  const waves = [];
  for (const { task, wave } of followed) (waves[wave - 1] ??= []).push(task.key);
  return { draft: copy, waves: Array.from(waves), warnings: findWarnings(followed), raised };
}
