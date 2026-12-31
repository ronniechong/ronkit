// Builds the texts of issues and comments from fixed fields, and reads back what they hold.
//
// Every text ends with a hidden marker. A given text may use `code` between backticks; everything else is shown as it was written.

import { REASONS } from "./shapes.mjs";

export const LONGEST_BODY = 65536; // GitHub refuses more.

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
export const harmless = text => text.toWellFormed().replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(/\t/g, " ")
  .replace(/(?!\n)\p{Cc}|[\u202A-\u202E\u2066-\u2069]/gu, "")
  .split("\n").map(line => harmlessLine(line.trim())).join("\n").trim().replace(/\n{3,}/g, "\n\n");

export const item = text => `- ${text.replace(/\n(?=.)/g, "\n  ")}`;
const listed = texts => texts.map(text => item(harmless(text))).join("\n");
const section = (name, text) => text ? [`### ${name}`, text] : [];

const markerOf = data => `<!-- factory ${JSON.stringify(data)} -->`;
export const joined = (parts, data) => [...parts, markerOf(data)].join("\n\n");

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

// Shown in place of a text that the scan or the reader stopped. The owner can read the text on this computer.
export const HIDDEN = "_hidden, may hold private details_";
export const placeOfHidden = task => `\`.ronkit/runs/${task}/\``;

const NAMES = {
  builder: "Builder", security_quick: "Security quick pass", security: "Security", code: "Code reviewer", ui: "UI reviewer", qa: "QA", gatekeeper: "Gatekeeper"
};
export const nameOfRole = role => NAMES[role];

export const HOW_TO_ACCEPT = "**To accept it,** only merge the pull request. **To change something,** comment on the issue, not on the pull request. Any comment on the issue starts a new attempt, even \"looks good\".";
const ANSWER_HERE = "Answer in a new comment. The task then starts again with your answer.";
const count = value => Number.isSafeInteger(value) && value >= 1;
const isText = value => typeof value === "string" && value.trim() !== "";

// Each gives the paragraphs that say what the owner can do, and which fields it needs.
const ASKS = {
  question: { needs: ({ ask }) => isText(ask), says: ({ task, ask, isHidden }) => [...shownText(task, ask, isHidden), ANSWER_HERE] },
  tooBig: {
    needs: ({ split }) => isText(split),
    says: ({ task, split, isHidden }) => [
      "This task is bigger than planned. The Builder proposes to split it:", ...shownText(task, split, isHidden),
      `You have two choices:\n\n${[
        `**Split it:** cancel this task with \`/factory:task ${task} cancel\`, and load the smaller ones as a new milestone with another title.`,
        "**Keep it whole:** answer \"build it as it is\" in a new comment. The task then starts again."
      ].map(item).join("\n")}`
    ]
  },
  stuck: { needs: () => true, says: () => ["The agents could not finish this task. Look at the latest work and say how to go on.", ANSWER_HERE] },
  toMerge: {
    needs: ({ pullRequest, notChecked }) => count(pullRequest) && Array.isArray(notChecked) && notChecked.every(role => Object.hasOwn(NAMES, role)),
    says: ({ pullRequest, notChecked }) => [
      `Pull request #${pullRequest} passed the checks and every review that was done. Its report card shows what each agent said.`,
      ...(notChecked.length ? [`**Not checked,** because these agents do not exist yet: ${notChecked.map(nameOfRole).join(", ")}.`] : []),
      HOW_TO_ACCEPT
    ]
  }
};
const shownText = (task, text, isHidden) => isHidden ? [HIDDEN, `You can read it on your computer, in ${placeOfHidden(task)}.`] : [harmless(text)];

// `about`: { task, attempt, round, reason }, and what belongs to the reason:
//   ask                       what the owner should do, from an agent
//   split                     instead of `ask`, when the task is too big: the split that the Builder proposes
//   isHidden                  true when `ask` or `split` may not be shown
//   pullRequest, notChecked   when it is ready to merge: its number, and the roles that nobody did
//   times                     optional: 2 when it is the second time for the same reason in this round, and so on
export function needsYouComment(about) {
  const { task, attempt, round, reason, times = 1 } = about;
  if (!REASONS.includes(reason)) throw new TypeError("a known reason is needed");
  if (![task, attempt, round, times].every(count)) throw new TypeError("the task, attempt and round are needed");
  const kind = reason === "Agents are stuck" ? "stuck" : reason === "Ready for you to merge" ? "toMerge" : about.split === undefined ? "question" : "tooBig";
  const isAgents = kind === "question" || kind === "tooBig";
  if (!ASKS[kind].needs(about) || (!isAgents && (about.ask !== undefined || about.split !== undefined)) || (kind === "tooBig" && about.ask !== undefined))
    throw new TypeError("this reason needs other fields");
  return joined([`**Factory** · Needs you: ${reason}`, ...ASKS[kind].says(about)], { kind: "needs_you", reason, attempt, round, ...(times > 1 && { times }) });
}

export function attemptComment(attempt) {
  if (!Number.isSafeInteger(attempt) || attempt < 2) throw new TypeError("only a second or later attempt is announced");
  return joined([`**Factory** · Attempt ${attempt} has started`], { kind: "attempt", attempt });
}

// `issue`: { number, title, body } of the task, as the owner approved it. `use` is the number in the name of its branch.
export function pullRequestPost({ number, title, body }, use) {
  if (![number, use].every(count)) throw new TypeError("the issue and the number of the branch are needed");
  const post = approved => ({
    title,
    body: joined([
      `**Factory** · The work for #${number}`,
      `It is still being reviewed. When it is ready to merge, #${number} says so, and the report card is added here.`,
      HOW_TO_ACCEPT, "---", approved
    ], { kind: "pull_request", task: number, use })
  });
  const full = post(body.replace(MARKER, "").trim());
  return full.body.length > LONGEST_BODY ? post(`The approved text is in #${number}.`) : full;
}

// The one into the main branch, when every task of the milestone is done. `tasks`: { number, title, isMerged } of each.
export function finalPullRequestPost({ number, title, tasks }) {
  const list = wanted => tasks.filter(t => t.isMerged === wanted).map(t => item(`#${t.number} ${harmless(t.title)}`)).join("\n");
  return {
    title,
    body: joined([
      "**Factory** · Every task of this milestone is done", "Merge this pull request to finish the milestone.",
      ...section("Merged", list(true)), ...section("Cancelled", list(false))
    ], { kind: "final", milestone: number })
  };
}

const MARKER = /^<!-- factory (\{.*\}) -->$/gm;
const MARKERS = {
  task: ({ key, load }) => /^T[1-9]\d{0,2}$/.test(key) && isLoad(load),
  deliverable: ({ key, load }) => /^D[1-9]\d{0,2}$/.test(key) && isLoad(load),
  needs_you: ({ reason, attempt, round, times = 1 }) => REASONS.includes(reason) && [attempt, round, times].every(count),
  attempt: ({ attempt }) => Number.isSafeInteger(attempt) && attempt >= 2,
  pull_request: ({ task, use }) => count(task) && count(use),
  final: ({ milestone }) => count(milestone),
  card: ({ task, part, parts, since }) => [task, part, parts].every(count) && part <= parts && Number.isSafeInteger(since)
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
  const found = [...body.matchAll(MARKER)];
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
    lastAttempt: Math.max(0, ...own.map(({ marker }) => ["attempt", "needs_you"].includes(marker?.kind) ? marker.attempt : 0))
  };
}
