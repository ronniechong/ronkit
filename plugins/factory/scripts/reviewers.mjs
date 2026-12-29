// Which reviewers a task needs in its current round.

import { REVIEWERS } from "./shapes.mjs";

const WILDCARDS = { "**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]" };

// Node's own matcher skips hidden files, so "src/auth/**" would miss "src/auth/.env".
const toPattern = glob => new RegExp(
  `^${glob.replace(/\*\*\/|\*\*|\*|\?|[\\^$.+()[\]{}|]/g, part => WILDCARDS[part] ?? `\\${part}`)}$`, "is");
export const anyMatch = (files, globs) => globs.map(toPattern).some(pattern => files.some(file => pattern.test(file)));

// `quickFound`: the Security quick pass found something in this round.
// `fixFiles`: the files changed by the latest fix. Without it, every file counts.
export function chooseReviewers(task, { agents, review }, { quickFound = false, fixFiles = task.files } = {}) {
  const { security, ui } = review.alwaysReview;
  const highRisk = task.risk === "high";
  const everyone = {
    security: highRisk || quickFound || anyMatch(task.files, security),
    code: task.type !== "docs",
    ui: task.areas.includes("ui") || anyMatch(task.files, ui),
    qa: ["feature", "bug"].includes(task.type)
  };
  const laterRound = {
    security: highRisk || anyMatch(fixFiles, security),
    code: task.type !== "docs"
  };
  const isLater = task.round > 1 && !task.lastTry;
  const called = isLater ? laterRound : everyone;
  const runs = role => {
    const { run } = agents[role];
    return run !== "never" && (called[role] || (run === "always" && !isLater));
  };
  // Only the reviewer that raised a finding can close it, so it returns even when turned off.
  const hasOpen = role => task.findings.some(f => f.role === role && f.level === "must_fix" && f.state === "open");
  return REVIEWERS.filter(role => role === "security_quick" || hasOpen(role) || runs(role));
}
