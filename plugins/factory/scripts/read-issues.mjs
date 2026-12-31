// Reads a loaded milestone back from its issues, which hold everything needed to go on when the saved data is lost.
// It changes nothing. Problems name the issue and never repeat a text, which could hold personal information.

import { PAGE, inRepo, isActive, listAll } from "./create.mjs";
import { readStatus } from "./labels.mjs";
import { Stop } from "./post.mjs";
import { readComments, readMarker } from "./posts.mjs";
import { RISKS, SIZES, TYPES, findLoop } from "./shapes.mjs";

export const COMMENTS = "totalCount nodes { fullDatabaseId body viewerDidAuthor }";
const MILESTONE = inRepo(", $number: Int!", `milestone(number: $number) { title state
  issues(first: 50, after: $after, orderBy: { field: CREATED_AT, direction: ASC }) { ${PAGE} nodes {
    nodeId: id fullDatabaseId number title body state stateReason viewerDidAuthor parent { number } labels(first: 100) { nodes { id name } }
    blockedBy(first: 50) { totalCount nodes { fullDatabaseId number state } } comments(last: 50) { ${COMMENTS} } } } }`);
const ALL_COMMENTS = inRepo(", $number: Int!", `issue(number: $number) { comments(first: 100, after: $after) { ${PAGE} ${COMMENTS} } }`);

const KINDS = { type: TYPES, size: SIZES, risk: RISKS };
// No comment announces the first attempt, but these have used it.
const HAS_STARTED = ["Building", "Review", "Needs you", "Done"];

const numbers = issues => issues.map(({ number }) => `#${number}`).join(", ");

// Every issue of a milestone as it is now, with `marker`, null when it is not one of ours.
export function readMilestone(repo, number) {
  let milestone;
  const nodes = listAll(repo, MILESTONE, found => {
    if (found.milestone === null) throw new Stop("GitHub has no milestone with this number");
    milestone = found.milestone;
    return milestone?.issues;
  }, { number });
  const issues = nodes.map(({ fullDatabaseId, labels, parent, blockedBy, comments, ...rest }) => ({
    ...rest, id: Number(fullDatabaseId), labels: labels.nodes.map(({ name }) => name),
    labelIds: labels.nodes.map(l => l.id), parent: parent?.number ?? null,
    blockedBy: blockedBy.nodes.map(b => ({ id: Number(b.fullDatabaseId), number: b.number, state: b.state })),
    hasMoreBlockers: blockedBy.totalCount > blockedBy.nodes.length,
    comments: comments.nodes, hasMoreComments: comments.totalCount > comments.nodes.length,
    // On a public repo, anyone can write a marker.
    marker: rest.viewerDidAuthor ? readMarker(rest.body) : null
  }));
  return { title: milestone.title, state: milestone.state, issues };
}

// The issues of the one load that counts. One that was given up can still be there, closed as "not planned".
function pickLoad(issues) {
  const marked = issues.filter(({ marker }) => marker?.load), active = marked.filter(isActive);
  const loads = [...new Set((active.length ? active : marked).map(({ marker }) => marker.load))];
  if (!loads.length) throw new Stop("this milestone has no issues made by /factory:load");
  if (loads.length > 1) throw new Stop(`this milestone has issues from more than one load: ${numbers(active.length ? active : marked)}. Close the wrong ones as "not planned"`);

  const problems = [], byKey = Map.groupBy(marked.filter(({ marker }) => marker.load === loads[0]), ({ marker }) => marker.key);
  const picked = [...byKey.values()].map(same => {
    const inUse = same.filter(isActive);
    if (inUse.length > 1) problems.push(`these are the same task: ${numbers(inUse)}. Close the extra ones as "not planned"`);
    return inUse[0] ?? same.at(-1);
  });
  // Without its marker, a task would be left out and nobody would know.
  const lost = issues.filter(i => !i.marker && isActive(i) && i.labels.some(l => /^status:/i.test(l)));
  if (lost.length) problems.push(`these look like tasks, but the hidden line at the end of their text is gone or damaged: ${numbers(lost)}. Put it back from the edit history, or remove the status label`);
  const ofKind = kind => picked.filter(({ marker }) => marker.kind === kind);
  return { load: loads[0], tasks: ofKind("task"), deliverables: ofKind("deliverable"), problems };
}

// Capitals do not count, as everywhere on GitHub.
function readKinds({ labels }) {
  const valuesOf = kind => labels.map(l => l.toLowerCase()).filter(l => l.startsWith(`${kind}:`)).map(l => l.slice(kind.length + 1));
  const problems = [], kinds = { areas: valuesOf("area") };
  for (const [kind, known] of Object.entries(KINDS)) {
    const values = valuesOf(kind), value = known.find(name => name.toLowerCase() === values[0]);
    if (values.length === 1 && value) kinds[kind] = value;
    else problems.push(`it needs exactly one of these labels: ${known.map(name => `${kind}:${name}`).join(", ")}`);
  }
  return { kinds, problems };
}

function readTask(issue, tasks) {
  const { status, stopped, problem } = readStatus(issue), { kinds, problems } = readKinds(issue);
  const isTask = ({ id }) => tasks.some(t => t.id === id);
  // GitHub does not wait for a closed issue either, but a cancelled task still holds back what is linked to it.
  const foreign = issue.blockedBy.filter(b => !isTask(b) && b.state === "OPEN");
  const { reason, newComments, lastAttempt } = readComments(issue.comments);
  return {
    task: {
      number: issue.number, ...kinds, blockedBy: issue.blockedBy.filter(isTask).map(b => b.number), status, stopped,
      reason: status === "Needs you" ? reason : null, inMilestoneBranch: false, pullRequest: null,
      lastAttempt: Math.max(lastAttempt, HAS_STARTED.includes(status) ? 1 : 0), newComments
    },
    problems: [
      ...(problem ? [problem] : []), ...problems,
      ...(foreign.length ? [`it waits for issues that are not tasks of this milestone: ${numbers(foreign)}. Remove those links`] : []),
      ...(issue.hasMoreBlockers ? ["it waits for too many issues. Remove some of those links"] : [])
    ].map(text => `#${issue.number}: ${text}`)
  };
}

const addWaves = tasks => {
  const waves = new Map(), byNumber = new Map(tasks.map(t => [t.number, t]));
  const waveOf = number => {
    if (!waves.has(number)) waves.set(number, 1 + Math.max(0, ...byNumber.get(number).blockedBy.map(waveOf)));
    return waves.get(number);
  };
  return tasks.map(task => ({ ...task, wave: waveOf(task.number) }));
};

// Every comment on an issue. Reading a milestone gives only the newest 50 of each.
export const readAllComments = (repo, number) => listAll(repo, ALL_COMMENTS, found => found.issue?.comments, { number });

function readOnce(repo, number) {
  const { title, state, issues } = readMilestone(repo, number);
  const { load, tasks, deliverables, problems } = pickLoad(issues);
  for (const issue of tasks.filter(t => t.hasMoreComments))
    issue.comments = readAllComments(repo, issue.number);

  const read = tasks.map(issue => readTask(issue, tasks)), loop = findLoop(read.map(({ task }) => task));
  const wrong = [
    ...(tasks.length ? [] : ["this milestone has no tasks"]),
    ...problems, ...read.flatMap(r => r.problems),
    ...(loop ? [`tasks wait for each other in a loop: ${loop.map(n => `#${n}`).join(" -> ")}. Remove one of these links`] : [])
  ];
  if (wrong.length) return { problems: wrong };
  const plain = ({ number, id, title, body, state, stateReason, labels, parent, comments, marker }) =>
    ({ number, id, key: marker.key, title, body, state, stateReason, labels, parent, comments });
  return { title, state, load, found: addWaves(read.map(({ task }) => task)), tasks: tasks.map(plain), deliverables: deliverables.map(plain) };
}

// `number` is the milestone's own on GitHub. Gives `{ title, state, load, found, tasks, deliverables }`, or `{ problems }`:
//   state                 "OPEN" or "CLOSED", of the milestone
//   found                 every task as `recover` wants it, but without what only Git knows: `inMilestoneBranch` is false and
//                         `pullRequest` is null, so a merged task would count as cancelled until both are filled in
//   tasks, deliverables   the issues themselves, oldest first: { number, id, key, title, body, state, stateReason, labels, parent, comments }
export function readIssues(repo, number) {
  const attempt = () => {
    try {
      return readOnce(repo, number);
    } catch (error) {
      if (error instanceof Stop) return { problems: [error.message] };
      throw error;
    }
  };
  // A change can be seen half done, so a problem counts only when it is still there.
  const first = attempt();
  return first.problems ? attempt() : first;
}
