// Creates a milestone's issues on GitHub, exactly once. Every step looks at what is there and adds only what is missing,
// so after a crash or a lost connection the same call finishes the rest. Nothing is Ready until everything is there.
// Problems name the place and never repeat a text, which could hold personal information.

import { createHash } from "node:crypto";
import { checkPlace } from "./identity.mjs";
import { allLabels, readStatus, setStatus, taskLabels } from "./labels.mjs";
import { github, graphql } from "./outside.mjs";
import { issuePosts, readMarker } from "./posts.mjs";
import { scan } from "./scan.mjs";

// GitHub refuses more than this.
const MOST_TASKS = 100;
const MOST_BLOCKERS = 50;

export const PAGE = "pageInfo { hasNextPage endCursor }";
export const inRepo = (variables, fields) => `query($owner: String!, $name: String!, $after: String${variables}) { repository(owner: $owner, name: $name) { ${fields} } }`;
const LABELS = inRepo("", `labels(first: 100, after: $after) { ${PAGE} nodes { name } }`);
const MILESTONES = inRepo("", `milestones(first: 100, after: $after) { ${PAGE} nodes { number title description state } }`);
// GitHub's search and its REST lists show a new issue only after some seconds, which would create it twice.
const ISSUES = inRepo(", $number: Int!", `milestone(number: $number) {
  issues(first: 50, after: $after, orderBy: { field: CREATED_AT, direction: ASC }) { ${PAGE} nodes {
    fullDatabaseId number title body state stateReason viewerDidAuthor parent { fullDatabaseId }
    labels(first: 100) { nodes { name } } blockedBy(first: ${MOST_BLOCKERS}) { totalCount nodes { fullDatabaseId } } } } }`);

// Its message is for the owner, and never holds a text from GitHub.
export class Stop extends Error {}
const AGAIN = "Wait a minute, then run the same again to do the rest";

const lower = text => text.toLowerCase();
const same = (a, b) => lower(a.normalize("NFC")) === lower(b.normalize("NFC"));
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

const textsIn = (where, body) => Object.entries(body).flatMap(([name, value]) =>
  [value].flat().filter(v => typeof v === "string").map(text => ({ where: `${where}, ${name}`, text })));

// `texts` is a list of `{ where, text }`. Gives a list of `{ where, line, kind, shown }`, empty when all are clean.
export const scanTexts = (texts, personal) =>
  texts.flatMap(({ where, text }) => scan(text, personal).map(finding => ({ where, ...finding })));

export const describe = ({ where, line, kind, shown }) => `${where}, line ${line}: ${kind} (${shown})`;

// Everything that would be posted. `draft` is the one given back by the draft check, and `repo` is GitHub's own name for it.
// Gives `{ posts, texts, fingerprint }`, or `{ problems }`. The fingerprint is different when anything at all is.
export function preparePosts(draft, load, repo) {
  const written = issuePosts(draft, load);
  if (written.problems) return written;
  const problems = [
    ...draft.deliverables.filter(d => draft.tasks.filter(t => t.deliverable === d.key).length > MOST_TASKS)
      .map(d => `${d.key} has too many tasks for GitHub, and the most is ${MOST_TASKS}`),
    ...draft.tasks.filter(t => t.blockedBy.length > MOST_BLOCKERS).map(t => `${t.key} waits for too many tasks for GitHub, and the most is ${MOST_BLOCKERS}`)
  ];
  if (problems.length) return { problems };

  const posts = {
    labels: allLabels([...new Set(draft.tasks.flatMap(t => t.areas))]),
    milestone: written.milestone,
    deliverables: written.deliverables,
    tasks: draft.tasks.map((task, i) => ({
      ...written.tasks[i],
      labels: setStatus(taskLabels(task), { status: "Backlog", stopped: false }),
      parent: task.deliverable,
      blockedBy: task.blockedBy.map(b => b.task)
    }))
  };
  const texts = [
    ...textsIn("the milestone", posts.milestone),
    ...[...posts.deliverables, ...posts.tasks].flatMap(({ key, title, body, labels = [] }) => textsIn(key, { title, body, labels })),
    ...posts.labels.flatMap(label => textsIn("a label", label))
  ];
  return { posts, texts, fingerprint: hash({ repo, load, posts }) };
}

// The only way to GitHub from here. It scans every time, also what already passed.
function post(repo, personal, where, method, path, body) {
  const found = scanTexts(textsIn(where, body), personal);
  if (found.length) throw new Stop(`not posted, because it may hold something private: ${found.map(describe).join("; ")}`);
  return github(repo, method, path, body);
}

// Every node of a list, page by page. `pick` gives the list out of the reply's repository. Throws `Stop` when GitHub does not show it.
export function listAll(repo, query, pick, variables = {}) {
  const nodes = [];
  for (let after = null; ;) {
    // Only reading is tried again by itself, because it cannot change anything.
    const read = () => graphql(repo, query, { ...variables, after }), first = read();
    const { ok, data } = first.ok ? first : read(), found = ok ? data?.data?.repository : null;
    const page = found && pick(found);
    if (!page) throw new Stop(`GitHub did not show what is there. ${AGAIN}`);
    nodes.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) return nodes;
    after = page.pageInfo.endCursor;
  }
}

// Issues that were closed as "not planned" were given up, so they do not count as a load.
export const isActive = ({ state, stateReason }) => state === "OPEN" || stateReason === "COMPLETED";

// The ids of the loads with issues in a milestone that has one of these titles. Gives `{ loads }`, or `{ problems }`.
export function findLoads(repo, titles) {
  try {
    const numbers = listAll(repo, MILESTONES, r => r.milestones).filter(m => titles.some(title => same(m.title, title))).map(m => m.number);
    const issues = numbers.flatMap(number => listAll(repo, ISSUES, r => r.milestone?.issues, { number }));
    const loads = issues.filter(i => i.viewerDidAuthor && isActive(i)).map(i => readMarker(i.body)?.load).filter(Boolean);
    return { loads: [...new Set(loads)] };
  } catch (error) {
    if (error instanceof Stop) return { problems: error.message.split("\n") };
    throw error;
  }
}

const labelsIn = repo => new Set(listAll(repo, LABELS, r => r.labels).map(({ name }) => lower(name)));

// The issue of each deliverable and task, by key, with everything about them that is not as it was approved.
function matchIssues({ deliverables, tasks }, nodes, load) {
  const problems = [], issues = new Map();
  const all = nodes.map(({ fullDatabaseId, labels, parent, blockedBy, body, viewerDidAuthor, ...rest }) => ({
    ...rest, body, id: Number(fullDatabaseId), labels: labels.nodes.map(l => l.name), parent: parent && Number(parent.fullDatabaseId),
    blockedBy: blockedBy.nodes.map(b => Number(b.fullDatabaseId)), hasMoreBlockers: blockedBy.totalCount > blockedBy.nodes.length,
    // On a public repo, anyone can write a marker.
    marker: viewerDidAuthor ? readMarker(body) : null
  }));
  const numbers = list => list.map(({ number }) => `#${number}`).join(", ");

  const others = all.filter(i => i.marker?.load && i.marker.load !== load && isActive(i));
  if (others.length) problems.push(`this milestone already has issues from another load: ${numbers(others)}. Change those on GitHub, or close them as "not planned" to start over`);

  for (const { key, title } of [...deliverables, ...tasks]) {
    const found = all.filter(i => i.marker?.load === load && i.marker.key === key), open = found.filter(i => i.state === "OPEN");
    // Its marker may have been lost when somebody changed the text, and then it would be created again.
    const alike = found.length ? [] : all.filter(i => i.state === "OPEN" && !i.marker?.load && same(i.title, title));
    if (open.length > 1) problems.push(`${key} is there more than once: ${numbers(open)}. Close the extra ones`);
    else if (open.length) issues.set(key, open[0]);
    else if (found.length) problems.push(`${key} was closed: ${numbers(found)}. Reopen it`);
    else if (alike.length) problems.push(`${numbers(alike)} has the title of ${key}, but was not created by this load. Rename it, or take it out of the milestone`);
  }

  for (const wanted of [...deliverables, ...tasks]) {
    const issue = issues.get(wanted.key);
    if (!issue) continue;
    const differs = what => problems.push(`${wanted.key} (#${issue.number}) has ${what} than was approved`);
    if (issue.title !== wanted.title) differs("another title");
    if (issue.body !== wanted.body) differs("another text");
    if (!wanted.labels) continue;
    const { status, problem } = readStatus(issue);
    if (problem) problems.push(`${wanted.key} (#${issue.number}): ${problem}`);
    issue.status = status;
    const has = issue.labels.map(lower), wantedNow = setStatus(wanted.labels, { status: status ?? "Backlog", stopped: false });
    if (!problem && !wantedNow.every(label => has.includes(lower(label)))) differs("other labels");
    if (!issue.parent || issue.parent !== issues.get(wanted.parent)?.id) differs("another parent");
    const blockers = wanted.blockedBy.map(key => issues.get(key)?.id);
    if (issue.hasMoreBlockers || !issue.blockedBy.every(id => blockers.includes(id))) differs('other "blocked by" links');
  }
  return { issues, problems };
}

function look(repo, posts, load) {
  const { title, description } = posts.milestone;
  const all = listAll(repo, MILESTONES, r => r.milestones);
  const milestone = all.find(m => m.title === title) ?? all.find(m => same(m.title, title));
  if (!milestone) return { number: null, issues: new Map(), problems: [] };
  const { number, state } = milestone;
  const { issues, problems } = matchIssues(posts, listAll(repo, ISSUES, r => r.milestone?.issues, { number }), load);
  if (state !== "OPEN") problems.unshift("the milestone is closed on GitHub");
  if (milestone.title !== title || (milestone.description ?? "") !== description)
    problems.unshift("GitHub already has a milestone with this title, but another text. Change or delete that one first");
  return { number, issues, problems };
}

const missingLinks = ({ tasks }, issues) => tasks.flatMap(({ key, blockedBy }) =>
  blockedBy.filter(b => !issues.has(key) || !issues.has(b) || !issues.get(key).blockedBy.includes(issues.get(b).id)).map(blocker => ({ key, blocker })));

function carryOut(repo, posts, load, personal) {
  const { labels, milestone, deliverables, tasks } = posts;
  const lookNow = () => look(repo, posts, load);
  const isWhole = ({ number, issues }) => number !== null && issues.size === deliverables.length + tasks.length && !missingLinks(posts, issues).length;
  // A change can be made although no reply came. `find` then looks for it, and nothing is sent a second time.
  const send = (where, [method, path, body], find) => {
    const { ok, data } = post(repo, personal, where, method, path, body);
    const made = ok ? data : find();
    if (!made) throw new Stop(`GitHub did not confirm this step: ${where}. ${AGAIN}`);
    return made;
  };
  const refuse = problems => {
    if (problems.length) throw new Stop(problems.join("\n"));
  };

  // A change can be seen half done, so a problem is looked at twice.
  let now = lookNow();
  if (now.problems.length) now = lookNow();
  refuse(now.problems);
  const started = tasks.filter(({ key }) => now.issues.has(key) && now.issues.get(key).status !== "Backlog");
  if (started.length && !isWhole(now))
    refuse([`something is missing on GitHub, but these have already left the backlog: ${started.map(t => t.key).join(", ")}. Set them back to status:backlog first`]);

  const known = labelsIn(repo);
  for (const label of labels.filter(({ name }) => !known.has(lower(name))))
    send("a label", ["POST", "labels", label], () => labelsIn(repo).has(lower(label.name)));

  const number = now.number ?? send("the milestone", ["POST", "milestones", milestone], () => {
    const found = lookNow();
    refuse(found.problems);
    return found.number === null ? null : found;
  }).number;

  const { issues } = now;
  const create = ({ key, title, body, labels, parent }) => {
    if (issues.has(key)) return;
    const fields = { title, body, milestone: number, ...(parent ? { labels, parent_issue_id: issues.get(parent).id } : {}) };
    const made = send(key, ["POST", "issues", fields], () => lookNow().issues.get(key));
    issues.set(key, { id: made.id, number: made.number, blockedBy: [] });
  };
  deliverables.forEach(create);
  tasks.forEach(create);

  for (const { key, blocker } of missingLinks(posts, issues))
    send(`${key}, blocked by ${blocker}`, ["POST", `issues/${issues.get(key).number}/dependencies/blocked_by`, { issue_id: issues.get(blocker).id }],
      () => !missingLinks(posts, lookNow().issues).some(l => l.key === key && l.blocker === blocker));

  now = lookNow();
  if (now.problems.length || !isWhole(now)) now = lookNow();
  refuse(now.problems);
  if (!isWhole(now)) throw new Stop(`GitHub does not show everything yet, so nothing is Ready. ${AGAIN}`);

  // A task that was already started keeps its status.
  for (const { key } of tasks) {
    const issue = now.issues.get(key);
    if (issue.status !== "Backlog") continue;
    const next = setStatus(issue.labels, { status: "Ready", stopped: readStatus(issue).stopped });
    send(`${key}, to Ready`, ["PUT", `issues/${issue.number}/labels`, { labels: next }], () => lookNow().issues.get(key)?.status === "Ready");
  }
  return { milestone: number, issues: Object.fromEntries([...now.issues].map(([key, issue]) => [key, issue.number])) };
}

const APPROVALS = { script: "the scan has not passed", reader: "the reader has not passed", owner: "the owner has not approved" };

// `approval`: `{ script, reader, owner }`, each the fingerprint that it was given for. `personal`: what the scan needs.
// Use the same `load` when running again. Gives `{ milestone, issues }` with GitHub's numbers, the issues by key, or
// `{ problems }`. What was created before a problem stays, and is used the next time.
export function createIssues({ cwd, draft, load, approval, personal }) {
  const place = checkPlace(cwd, personal.email);
  if (place.problems.length) return { problems: place.problems.map(({ text }) => text) };
  const { posts, texts, fingerprint, problems } = preparePosts(draft, load, place.repo);
  if (problems) return { problems };
  const lacking = Object.keys(APPROVALS).filter(name => approval?.[name] !== fingerprint);
  if (lacking.length) return { problems: lacking.map(name => `${APPROVALS[name]} exactly these texts`) };
  const found = scanTexts(texts, personal);
  if (found.length) return { problems: found.map(describe) };
  try {
    return carryOut(place.repo, posts, load, personal);
  } catch (error) {
    if (error instanceof Stop) return { problems: error.message.split("\n") };
    throw error;
  }
}
