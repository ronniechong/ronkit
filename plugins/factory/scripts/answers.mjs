// Refuses answers that contradict themselves or the task's findings.
// Problems never repeat what was sent, not even a number, which could be personal.

import { checkAnswer } from "./shapes.mjs";

const LIMITED = ["code", "ui", "qa"];

const isOpen = finding => finding.level === "must_fix" && finding.state === "open";
const mayRecheck = (role, finding) =>
  finding.role === role || (role === "security" && finding.role === "security_quick");

// `allowed` may be named in the list; `required` must be.
const listProblems = (at, list, allowed, required) => {
  const named = list.map(item => item.finding), ids = allowed.map(f => f.id);
  return [
    ...named.flatMap((id, i) => ids.includes(id) ? [] : [`${at}[${i}].finding is not a finding this agent can answer`]),
    ...named.flatMap((id, i) => named.indexOf(id) === i ? [] : [`${at}[${i}].finding is listed more than once`]),
    ...required.filter(f => !named.includes(f.id)).map(f => `${at} says nothing about finding ${f.id}`)
  ];
};

// Past its limit a reviewer only re-checks, so its new problems no longer block.
const withinLimit = (task, role, answer, { agents, review }) => {
  const isPast = LIMITED.includes(role) && !task.lastTry && task.round > (agents[role].maxRounds ?? review.maxRounds);
  if (!isPast || !answer.findings.some(f => f.level === "must_fix")) return answer;
  const stillOpen = answer.recheck.some(r => r.outcome === "open" && task.findings.some(f => f.id === r.finding && f.level === "must_fix"));
  return {
    ...answer,
    verdict: stillOpen ? answer.verdict : "pass",
    findings: answer.findings.map(f => ({ ...f, level: "suggestion" }))
  };
};

const recheckProblems = (task, role, { recheck }) => listProblems("answer.recheck", recheck,
  task.findings.filter(f => mayRecheck(role, f)), task.findings.filter(f => f.role === role && isOpen(f)));

const rechecked = (findings, recheck) => {
  const outcomes = new Map(recheck.map(r => [r.finding, r.outcome]));
  return findings.map(f => outcomes.has(f.id) ? { ...f, state: outcomes.get(f.id) } : f);
};

const addFindings = (findings, role, added) => {
  const last = Math.max(0, ...findings.map(f => f.id));
  return [...findings, ...added.map((f, i) => ({ id: last + i + 1, role, ...f, state: "open" }))];
};

const readBuilder = (task, answer) => {
  // Only finished work must account for every finding.
  const required = answer.result === "done" ? task.findings.filter(isOpen) : [];
  return { problems: listProblems("answer.reply", answer.reply, task.findings, required), answer, findings: task.findings };
};

const readGatekeeper = (task, answer) => {
  const findings = rechecked(task.findings, answer.recheck);
  const contradicts = answer.verdict === "safe" && findings.some(isOpen);
  return {
    problems: [
      ...recheckProblems(task, "gatekeeper", answer),
      ...(contradicts ? ['answer.verdict cannot be "safe" while a "must fix" is open'] : [])
    ],
    answer, findings
  };
};

const readReviewer = (task, role, sent, settings) => {
  const answer = withinLimit(task, role, sent, settings);
  const findings = addFindings(rechecked(task.findings, answer.recheck), role, answer.findings);
  // Full Security answers for a quick pass finding only when it says that it is still open.
  const answersFor = f => f.role === role || answer.recheck.some(r => r.finding === f.id);
  const blocks = findings.some(f => isOpen(f) && answersFor(f));
  return {
    problems: [
      ...recheckProblems(task, role, answer),
      ...(answer.verdict === "pass" && blocks ? ['answer.verdict cannot be "pass" with an open "must fix"'] : []),
      ...(answer.verdict === "fail" && !blocks ? ['answer.verdict cannot be "fail" without an open "must fix"'] : [])
    ],
    answer, findings
  };
};

// Gives the answer to act on and the task's updated findings, or `{ problems }` when it is refused.
// `role` must come from the saved action, never from what was sent.
export function readAnswer(task, role, sent, settings) {
  const wrongShape = checkAnswer(role, sent);
  if (wrongShape.length) return { problems: wrongShape };
  const { problems, answer, findings } =
    role === "builder" ? readBuilder(task, sent.answer)
    : role === "gatekeeper" ? readGatekeeper(task, sent.answer)
    : readReviewer(task, role, sent.answer, settings);
  return problems.length ? { problems } : { answer, findings };
}
