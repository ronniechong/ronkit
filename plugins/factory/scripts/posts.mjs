// Builds the texts of issues and comments from fixed fields, and reads back what they hold.
//
// Every text ends with a hidden marker. A given text may use `code` between backticks; everything else is shown as it was written.

import { REASONS } from "./shapes.mjs";

const LONGEST_BODY = 65536; // GitHub refuses more.

const fence = code => {
  const longest = Math.max(0, ...[...code.matchAll(/`+/g)].map(m => m[0].length));
  const pad = /^`|`$|^ .* $/.test(code) ? " " : "";
  return `${"`".repeat(longest + 1)}${pad}${code}${pad}${"`".repeat(longest + 1)}`;
};

const CODE = /(?<!`)(`+)(?!`)(.*?[^`])\1(?!`)/;
const LINK = /https?:\/\/(?:\([^\s<>`()]*\)|[^\s<>`()])+/i;
// GitHub acts on "@name", "#12", "GH-12", "owner/repo#12" and its own addresses, and reads "$x$" as a formula even when
// escaped, but never inside code. A name with "_" would need escapes. The word ends where a link starts.
const WORD = /(?<![\w./+-])[\w./+-]*?(?:@(?=\w)|#(?=\d)|_|\$|GH-(?=\d)|github\.com|\bwww\.)(?:(?!https?:\/\/)[\w./+@#${}-])*/i;
const TOKEN = new RegExp(`${CODE.source}|(${LINK.source})|(${WORD.source})`, "gi");
const END_OF_SENTENCE = /[.,;:!?'"*\]]+$/;

// A link to GitHub would leave a mention on the issue it points to. A code such as "&#104;" could hide one.
const isElsewhere = link => URL.canParse(link) && !/&#?\w+;/.test(link) && !/github\.com/i.test(new URL(link).href);

const escape = plain => plain.replace(/[\\`*<[~|]|&(?=#?\w+;)/g, "\\$&");
// These would start a heading, quote, list or line.
const escapeStart = line => line.replace(/^(?:[#>=+-]|\d+(?=[.)](?:\s|$)))/, start => /\d/.test(start) ? `${start}\\` : `\\${start}`);

function harmlessLine(line) {
  const parts = [];
  const add = (kind, value) => {
    if (!value) return;
    // Two pieces of code side by side would be read as one broken piece.
    if (kind === "code" && parts.at(-1)?.kind === "code") parts.at(-1).value += value;
    else parts.push({ kind, value });
  };
  let from = 0;
  for (const match of line.matchAll(TOKEN)) {
    const [whole, , code, link] = match;
    const end = code === undefined ? whole.match(END_OF_SENTENCE)?.[0] ?? "" : "";
    const value = whole.slice(0, whole.length - end.length);
    add("plain", line.slice(from, match.index));
    if (code !== undefined) add(code.trim() ? "code" : "plain", code.trim() || whole);
    else add(link && isElsewhere(value) ? "link" : "code", value);
    add("plain", end);
    from = match.index + whole.length;
  }
  add("plain", line.slice(from));
  const SHOW = { plain: escape, code: fence, link: value => `<${value}>` };
  return escapeStart(parts.map(({ kind, value }) => SHOW[kind](value)).join(""));
}

// Line by line, so that nothing opened on one line can reach the next. Characters that hide or reorder text are dropped.
const harmless = text => text.toWellFormed().replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(/\t/g, " ")
  .replace(/(?!\n)\p{Cc}|[\u202A-\u202E\u2066-\u2069]/gu, "")
  .split("\n").map(line => harmlessLine(line.trim())).join("\n").trim().replace(/\n{3,}/g, "\n\n");

const item = text => `- ${text.replace(/\n(?=.)/g, "\n  ")}`;
const listed = texts => texts.map(text => item(harmless(text))).join("\n");
const section = (name, text) => text ? [`### ${name}`, text] : [];

const markerOf = data => `<!-- factory ${JSON.stringify(data)} -->`;
const joined = (parts, data) => [...parts, markerOf(data)].join("\n\n");

const taskBody = ({ key, about, doneWhen, proveIt, files, follow, decisions, notIncluded }, load) => joined([
  ...section("What", harmless(about)),
  ...section("Done when", listed(doneWhen)),
  ...section("How to prove it", harmless(proveIt)),
  ...section("May change", files.length ? files.map(file => item(fence(file))).join("\n") : "No files. The result is an answer."),
  ...section("Follow the style of", listed(follow)),
  ...section("Decisions", listed(decisions)),
  ...section("Not included", listed(notIncluded))
], { kind: "task", key, load });

const isLoad = value => typeof value === "string" && /^[0-9a-f]{8,64}$/.test(value);

// `draft` is the one given back by the draft check. `load` is a random id for this load, in hexadecimal.
// Gives `{ milestone, deliverables, tasks }` with a title and text for each, or `{ problems }` when GitHub would refuse one.
export function issuePosts(draft, load) {
  if (!isLoad(load)) throw new TypeError("the load needs an id of 8 to 64 hexadecimal characters");
  const posts = {
    milestone: { title: draft.milestone.title, description: harmless(draft.milestone.goal) },
    deliverables: draft.deliverables.map(({ key, title, about }) =>
      ({ key, title, body: joined(section("What", harmless(about)), { kind: "deliverable", key, load }) })),
    tasks: draft.tasks.map(task => ({ key: task.key, title: task.title, body: taskBody(task, load) }))
  };
  const problems = [...posts.deliverables, ...posts.tasks].filter(p => p.body.length > LONGEST_BODY)
    .map(p => `the text of ${p.key} is too long for GitHub: ${p.body.length} characters, and the most is ${LONGEST_BODY}`);
  return problems.length ? { problems } : posts;
}

const FIXED_ASKS = {
  "Agents are stuck": "The agents could not finish this task. Look at the latest work and say how to go on.",
  "Ready for you to merge": "The work passed every check and review. Merge its pull request."
};

// `ask` says what the owner should do. The reasons that the program itself gives have a fixed text instead.
export function needsYouComment({ reason, ask }) {
  if (!REASONS.includes(reason)) throw new TypeError("a known reason is needed");
  const fixed = FIXED_ASKS[reason];
  if (fixed ? ask !== undefined : typeof ask !== "string" || !ask.trim()) throw new TypeError("ask is needed, but only for a reason from an agent");
  return joined([
    `**Factory** · Needs you: ${reason}`,
    fixed ?? harmless(ask),
    ...(reason === "Ready for you to merge" ? [] : ["Answer in a new comment. The task then starts again with your answer."])
  ], { kind: "needs_you", reason });
}

export function attemptComment(attempt) {
  if (!Number.isSafeInteger(attempt) || attempt < 2) throw new TypeError("only a second or later attempt is announced");
  return joined([`**Factory** · Attempt ${attempt} has started`], { kind: "attempt", attempt });
}

const MARKERS = {
  task: ({ key, load }) => /^T[1-9]\d{0,2}$/.test(key) && isLoad(load),
  deliverable: ({ key, load }) => /^D[1-9]\d{0,2}$/.test(key) && isLoad(load),
  needs_you: ({ reason }) => REASONS.includes(reason),
  attempt: ({ attempt }) => Number.isSafeInteger(attempt) && attempt >= 2
};

const parse = json => {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
};

// The marker's data, or null when there is no good one, or more than one. It may stand on any line of its own,
// because a person can add text below it on GitHub, which also changes the line ends.
export function readMarker(body) {
  const found = [...body.matchAll(/^<!-- factory (\{.*\}) -->$/gm)];
  const data = found.length === 1 ? parse(found[0][1]) : null;
  return data && Object.hasOwn(MARKERS, data.kind) && MARKERS[data.kind](data) ? data : null;
}

// Also in a quote, and when copied from the page, where the bold is gone.
const LOOKS_LIKE_OURS = /^[\s>*_-]*Factory[*_]*\s*(?:·|$)|<!--\s*factory\b/m;

// `comments`: those of one issue, oldest first, each with GitHub's `body` and `viewerDidAuthor`. The owner and the
// factory share one login, so only the text can tell them apart. Comments from anyone else are left out.
// Gives `newComments`, with "owner", "factory" or "unsure" for each comment since the task last needed the owner,
// the `reason` it gave then or null, and `lastAttempt`, 0 when no comment shows one.
export function readComments(comments) {
  const own = comments.filter(c => c.viewerDidAuthor === true).map(({ body }) => ({ body, marker: readMarker(body) }));
  const asked = own.findLastIndex(({ marker }) => marker?.kind === "needs_you");
  const sender = ({ body, marker }) => asked === -1 ? "unsure" : marker ? "factory" : LOOKS_LIKE_OURS.test(body) ? "unsure" : "owner";
  return {
    newComments: own.slice(asked + 1).map(sender),
    reason: own[asked]?.marker.reason ?? null,
    lastAttempt: Math.max(0, ...own.map(({ marker }) => marker?.kind === "attempt" ? marker.attempt : 0))
  };
}
