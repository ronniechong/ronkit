// Brings the issues on GitHub in line with what is saved: status labels, comments, report cards, closing, and links to cancelled
// tasks. It looks at what is there and changes only what differs, so it can be stopped anywhere and run again.
//
// Besides `state`, these fields of `run.json` are used:
//   milestone      its number on GitHub
//   logs           the log of each task by its number, made of what `logEntries` gives
//   pullRequests   the number of each task's newest pull request
//   read           what was said about each passage by its id: "clean" by the reader, "hidden" by the reader or the scan
//   cards          filled in here: a fingerprint of the card that each task's pull request shows
//
// The order matters when everything saved is lost halfway: a comment comes before the label that sends the owner to it, and a
// link to a cancelled task goes before that task is closed, because nobody could remove it afterwards.

import { createHash } from "node:crypto";
import { makeCard, passageId } from "./card.mjs";
import { PAGE, inRepo, labelsIn, listAll } from "./create.mjs";
import { allLabels, readStatus, setStatus } from "./labels.mjs";
import { Stop, closeIssue, post, scanTexts } from "./post.mjs";
import { attemptComment, harmless, needsYouComment, readMarker } from "./posts.mjs";
import { readAllComments, readMilestone } from "./read-issues.mjs";
import { oneAtATime, read, update } from "./store.mjs";

const CARD_COMMENTS = inRepo(", $number: Int!",
  `pullRequest(number: $number) { comments(first: 100, after: $after) { ${PAGE} nodes { fullDatabaseId body viewerDidAuthor } } }`);
const AT_WORK = ["Building", "Review"], AFTER_REVIEW = ["merge", "verify"];
const STATUS_LABELS = allLabels([]).filter(({ name }) => /^(status:|stopped$)/.test(name));
const LONGEST_WAIT = 120;
// Somebody can keep changing the state meanwhile. The next call does what is left then.
const MOST_LOOKS = 3;

const PUSH_STOPPED = "The change touches `.github/`, which GitHub can run by itself, so it was not pushed. If you want that part, make it yourself. The task goes on without it.";
const QUESTION_LOST = "What the agent asked was lost with the data saved on this computer. Look at the latest work and say how to go on.";
const LOST = {
  missing: "there is no saved data about a run", damaged: "the saved data about the run is damaged",
  busy: "another part of the factory is still changing GitHub. Run the same again in a minute"
};

// Nothing else will work either: no connection, no permission, or too many requests.
class NoReply extends Stop {}

const lower = labels => labels.map(l => l.toLowerCase()).sort().join("\n");
const own = comments => comments.filter(c => c.viewerDidAuthor).map(c => ({ id: Number(c.fullDatabaseId), body: c.body, marker: readMarker(c.body) }));

// What the newest question of a task was: { ask } or { split }, and whether an agent wrote it.
function questionOf(log) {
  const cause = log.slice(0, log.findLastIndex(e => e.kind === "needs_you")).findLast(e => ["answer", "push_stopped"].includes(e.kind));
  if (cause?.kind === "push_stopped") return { ask: PUSH_STOPPED };
  if (cause?.answer.result === "too_big") return { split: cause.answer.summary, isAgents: true };
  return cause?.answer.ask ? { ask: cause.answer.ask, isAgents: true } : { ask: QUESTION_LOST };
}

// The roles that nobody did in this attempt.
function notChecked(log, { attempt }) {
  const latest = new Map(log.filter(e => e.kind === "answer" && e.attempt === attempt).map(e => [e.action.role, e.isStandIn === true]));
  return [...latest].filter(([, isStandIn]) => isStandIn).map(([role]) => role);
}

function bringInLine(saved, repo, personal) {
  const { state: { tasks }, milestone, logs = {}, pullRequests = {} } = saved;
  const said = { ...saved.read }, cards = { ...saved.cards }, unread = new Map(), problems = [];
  const result = () => ({ said, cards, unread: [...unread.values()], problems });

  const change = (where, { ok, status }) => {
    if (ok) return;
    const Kind = [404, 410, 422].includes(status) ? Stop : NoReply;
    throw new Kind(`GitHub did not confirm this step: ${where}. Run the same again to do the rest`);
  };
  const send = (where, ...request) => change(where, post(repo, personal, where, ...request));
  // One task that cannot be put right does not hold up the others.
  const each = (list, work) => list.forEach(one => {
    try {
      work(one);
    } catch (error) {
      if (!(error instanceof Stop) || error instanceof NoReply) throw error;
      problems.push(error.message);
    }
  });

  // What may be shown of a passage: "clean", "hidden", or nothing when the reader must see it first. The scan looks each time,
  // because the owner may have blocked more words since.
  const judge = text => {
    const id = passageId(text);
    if (scanTexts([{ where: "", text }, { where: "", text: harmless(text) }], personal).length) said[id] = "hidden";
    return Object.hasOwn(said, id) ? said[id] : null;
  };
  const wait = passages => passages.forEach(passage => unread.set(passage.id, passage));

  // Gives the text of each part, or `{ waitsFor }` with the passages that nobody has read.
  const cardOf = (task, issue) => {
    const about = { task, title: issue.title, pullRequest: pullRequests[task.number], log: logs[task.number] };
    // Without anything read, every passage is named.
    for (const { text } of makeCard({ ...about, read: {} }).unread) judge(text);
    const { parts, unread: left } = makeCard({ ...about, read: said });
    return left.length ? { waitsFor: left.map(passage => ({ task: task.number, ...passage })) } : { parts };
  };
  // A card from an older log stays, because it may be all that is left of it.
  const postCard = (task, { parts }) => {
    const number = pullRequests[task.number], where = `the report card of #${task.number}`;
    const print = createHash("sha256").update(JSON.stringify([number, parts])).digest("hex");
    if (cards[task.number] === print) return;
    const { since } = readMarker(parts[0]);
    const left = own(listAll(repo, CARD_COMMENTS, r => r.pullRequest?.comments, { number }))
      .filter(({ marker }) => marker?.kind === "card" && marker.task === task.number && marker.since === since);
    parts.forEach((body, i) => {
      const at = left.findIndex(({ marker }) => marker.part === i + 1), [there] = at === -1 ? [] : left.splice(at, 1);
      if (!there) send(where, "POST", `issues/${number}/comments`, { body });
      else if (there.body !== body) send(where, "PATCH", `issues/comments/${there.id}`, { body });
    });
    for (const { id } of left) send(where, "DELETE", `issues/comments/${id}`);
    cards[task.number] = print;
  };
  // Only a task that agents or scripts worked on has something to show.
  const hasCard = ({ number }) => pullRequests[number] && logs[number]?.some(e => e.action);

  const comment = ({ number, comments, hasMoreComments }, body, isThere) => {
    if (own(comments).some(({ marker }) => marker && isThere(marker))) return;
    if (hasMoreComments && own(readAllComments(repo, number)).some(({ marker }) => marker && isThere(marker))) return;
    send(`a comment on #${number}`, "POST", `issues/${number}/comments`, { body });
  };

  // Gives false when a text must be read first.
  const askOwner = (task, issue) => {
    const { number, attempt, round, reason } = task, log = logs[number] ?? [];
    const times = log.filter(e => e.kind === "needs_you" && e.reason === reason && e.attempt === attempt && e.round === round).length;
    // The log is lost, so attempt and round are new too. The comment is still there.
    if (!times) {
      const last = own(issue.hasMoreComments ? readAllComments(repo, number) : issue.comments).findLast(({ marker }) => marker?.kind === "needs_you");
      if (last?.marker.reason === reason) return true;
    }
    const about = { task: number, attempt, round, reason, times: Math.max(1, times) };
    if (reason === "Ready for you to merge") {
      if (!pullRequests[number]) throw new Stop(`#${number} is ready to merge, but its pull request is not known`);
      Object.assign(about, { pullRequest: pullRequests[number], notChecked: notChecked(log, task) });
      if (hasCard(task)) {
        const card = cardOf(task, issue);
        if (card.waitsFor) {
          wait(card.waitsFor);
          return false;
        }
        postCard(task, card);
      }
    } else if (reason !== "Agents are stuck") {
      const { isAgents, ...question } = questionOf(times ? log : []), [text] = Object.values(question);
      const verdict = isAgents ? judge(text) : "clean";
      if (!verdict) {
        wait([{ task: number, id: passageId(text), where: "the question to the owner", text }]);
        return false;
      }
      Object.assign(about, question, { isHidden: verdict === "hidden" });
    }
    comment(issue, needsYouComment(about), m => m.kind === "needs_you" && m.reason === reason && m.attempt === attempt && m.round === round && (m.times ?? 1) === about.times);
    return true;
  };

  let hasLabels = false;
  const setLabels = ({ number, labels }, task) => {
    const wanted = setStatus(labels, task);
    if (lower(wanted) === lower(labels)) return;
    // GitHub would make a missing one without a word, and without its color and description.
    if (!hasLabels) {
      const there = labelsIn(repo);
      for (const label of STATUS_LABELS.filter(({ name }) => !there.has(name))) send("a label", "POST", "labels", label);
      hasLabels = true;
    }
    send(`the status of #${number}`, "PUT", `issues/${number}/labels`, { labels: wanted }, { known: labels });
  };

  const close = (issue, reason) => {
    const kept = setStatus(issue.labels, { status: "Done", stopped: false });
    if (issue.state === "CLOSED" && issue.stateReason === reason && kept.length === issue.labels.length) return;
    if (issue.state === "OPEN" && issue.stateReason === "REOPENED" && !readStatus(issue).status)
      throw new Stop(`#${issue.number} was reopened, but its work is done. Close it again, and open a new issue for anything else`);
    const labelIds = issue.labelIds.filter((_, i) => kept.includes(issue.labels[i]));
    change(`closing #${issue.number}`, closeIssue(repo, { id: issue.nodeId, labelIds, reason }));
  };

  try {
    const { issues } = readMilestone(repo, milestone);
    const ours = kind => new Map(issues.filter(({ marker }) => marker?.kind === kind).map(i => [i.number, i]));
    const byNumber = ours("task"), found = tasks.filter(({ number }) => byNumber.has(number));
    const lost = tasks.filter(t => !found.includes(t)).map(({ number }) => `#${number}`);
    if (lost.length) problems.push(`these tasks are not in the milestone on GitHub, or the hidden line at the end of their text is gone: ${lost.join(", ")}`);
    const cancelled = found.filter(t => t.step === "cancelled").sort((a, b) => b.wave - a.wave);

    each(found.filter(t => t.status !== "Done"), ({ number, blockedBy }) => {
      const gone = byNumber.get(number).blockedBy.filter(b => !blockedBy.includes(b.number) && cancelled.some(c => c.number === b.number));
      for (const { id } of gone) send(`a link of #${number}`, "DELETE", `issues/${number}/dependencies/blocked_by/${id}`);
    });

    // Those that wait for others go first. A stop in between then leaves no task waiting for one that is closed.
    each(cancelled, task => close(byNumber.get(task.number), "NOT_PLANNED"));
    each(found.filter(t => t.step !== "cancelled"), task => {
      const issue = byNumber.get(task.number);
      if (task.status === "Done") return close(issue, "COMPLETED");
      if (issue.state === "CLOSED") {
        // The owner may close it together with the merge, before the check after it is over.
        if (task.step === "verify") return;
        throw new Stop(`#${task.number} was closed on GitHub, but its work is not done. Reopen it, or cancel the task with /factory:task ${task.number} cancel`);
      }
      if (task.status === "Needs you" && !askOwner(task, issue)) return;
      if (AT_WORK.includes(task.status) && !AFTER_REVIEW.includes(task.step) && !task.stopped && task.attempt > 1)
        comment(issue, attemptComment(task.attempt), m => m.kind === "attempt" && m.attempt === task.attempt);
      setLabels(issue, task);
    });

    each([...ours("deliverable").values()], issue => {
      const parts = tasks.filter(({ number }) => byNumber.get(number)?.parent === issue.number);
      if (issue.state !== "OPEN" || !parts.length || parts.some(t => t.status !== "Done")) return;
      close(issue, parts.some(t => t.step === "merged") ? "COMPLETED" : "NOT_PLANNED");
    });

    each(found.filter(t => t.status === "Done" && hasCard(t)), task => {
      const isMerged = task.step === "merged";
      // Nobody reads anything more for a cancelled task. Only a card that is there already says how it ended.
      if (!isMerged && !cards[task.number]) return;
      const card = cardOf(task, byNumber.get(task.number));
      if (!card.waitsFor) postCard(task, card);
      else if (isMerged) wait(card.waitsFor);
    });
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    problems.push(error.message);
  }
  return result();
}

// `personal` is what the scan needs. Call it after each change that was saved. The caller has checked the place.
// Gives `{ unread, problems }`:
//   unread     `{ task, id, where, text }` for each passage that the reader must see. What it belongs to is not posted yet, and a
//              task that needs the owner keeps its old label until then. Save what the reader says in `read`, and call this again.
//   problems   what is not in line, for the owner. Everything else is.
export function publish({ folder, repo, personal }) {
  const failed = problem => ({ unread: [], problems: [LOST[problem]] });
  if (read(folder).problem) return failed(read(folder).problem);
  const done = oneAtATime(folder, LONGEST_WAIT, () => {
    for (let looks = 1; ; looks++) {
      const { saved, problem } = read(folder);
      if (problem) return failed(problem);
      const { said, cards, unread, problems } = bringInLine(saved, repo, personal);
      const isHidden = Object.fromEntries(Object.entries(said).filter(([, verdict]) => verdict === "hidden"));
      const now = update(folder, later => ({ ...later, read: { ...later.read, ...isHidden }, cards }));
      if (now.problem) return failed(now.problem);
      // Whoever changed the state in the meantime may have given up waiting.
      const isSame = ["state", "logs", "pullRequests"].every(name => JSON.stringify(now.saved[name]) === JSON.stringify(saved[name]));
      if (isSame || problems.length || looks === MOST_LOOKS) return { unread, problems };
    }
  });
  return done.problem ? failed(done.problem) : done;
}
