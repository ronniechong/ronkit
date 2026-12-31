// The only way for anything to be written to GitHub's issues, comments and labels. Every text is scanned first, also one that
// already passed, and is not sent when it may hold something private.

import { github, graphql } from "./outside.mjs";
import { scan } from "./scan.mjs";

// Its message is for the owner, and never holds a text from GitHub.
export class Stop extends Error {}

export const textsIn = (where, body) => Object.entries(body).flatMap(([name, value]) =>
  [value].flat().filter(v => typeof v === "string").map(text => ({ where: `${where}, ${name}`, text })));

// `texts` is a list of `{ where, text }`. Gives a list of `{ where, line, kind, shown }`, empty when all are clean.
export const scanTexts = (texts, personal) =>
  texts.flatMap(({ where, text }) => scan(text, personal).map(finding => ({ where, ...finding })));

export const describe = ({ where, line, kind, shown }) => `${where}, line ${line}: ${kind} (${shown})`;

// `personal` is what the scan needs. `known` holds texts that are on GitHub already and are only sent back, such as the owner's
// own labels. Gives what `github` gives, and throws `Stop` when something may be private.
export function post(repo, personal, where, method, path, body, { known = [] } = {}) {
  const texts = textsIn(where, body ?? {}).filter(({ text }) => !known.includes(text));
  const found = scanTexts(texts, personal);
  if (found.length) throw new Stop(`not posted, because it may hold something private: ${found.map(describe).join("; ")}`);
  return github(repo, method, path, body);
}

// For setup, which runs before anybody said what is private. Use it only for labels with fixed texts.
export const postLabel = (repo, label) => github(repo, "POST", "labels", label);

const CLOSE = `mutation($id: ID!, $labelIds: [ID!], $reason: IssueClosedStateReason!) {
  updateIssue(input: { id: $id, labelIds: $labelIds, stateInput: { value: CLOSED, stateReason: $reason } }) { issue { state } } }`;

// Closes an issue and leaves it only these labels, in one request, so that nobody sees one without the other. It holds no texts.
// `reason` is "COMPLETED" or "NOT_PLANNED", and also replaces the reason of an issue that is closed already.
export function closeIssue(repo, { id, labelIds, reason }) {
  const reply = graphql(repo, CLOSE, { id, labelIds, reason });
  return { ...reply, ok: reply.ok && reply.data?.data?.updateIssue?.issue?.state === "CLOSED" };
}
