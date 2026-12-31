// A pretend `gh` that acts like GitHub as measured: replies with a head and JSON, exit code 1 on errors, no duplicate check
// for issues, unknown labels on an issue are made silently. Its memory is the JSON file named by FAKE_GH.
// `faults` maps a fault to the number of the change request it hits. Every change is checked for a Ready task while
// something is missing, and the numbers where that happened are kept in `violations`. Those after which an issue had two
// statuses, or was closed with one, are in `unclear`.
export const PRETEND_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const file = process.env.FAKE_GH;
let stdin = "";
try { stdin = fs.readFileSync(0, "utf8"); } catch {}
const argv = process.argv.slice(2), at = argv.indexOf("--method");
const method = argv[at + 1], path = argv[at + 2];
const s = JSON.parse(fs.readFileSync(file, "utf8"));
const save = () => fs.writeFileSync(file, JSON.stringify(s));
const send = (status, body, code = 0) => {
  process.stdout.write("HTTP/2.0 " + status + "\\r\\nX-Oauth-Scopes: gist, repo\\r\\n\\r\\n" + JSON.stringify(body));
  process.exitCode = code;
};
const low = text => text.toLowerCase();
const page = (list, map, after) => {
  const from = Number(after ?? 0), to = from + s.pageSize;
  return { pageInfo: { hasNextPage: to < list.length, endCursor: String(to) }, nodes: list.slice(from, to).map(map) };
};
const node = i => ({
  nodeId: "I_" + i.id,
  fullDatabaseId: String(i.id), number: i.number, title: i.title, body: i.body, state: i.state, stateReason: i.stateReason, viewerDidAuthor: i.author,
  parent: i.parent ? { fullDatabaseId: String(i.parent), number: s.issues.find(o => o.id === i.parent)?.number } : null, labels: { nodes: i.labels.map(name => ({ id: "L_" + name, name })) },
  blockedBy: { totalCount: i.blockedBy.length, nodes: i.blockedBy.slice(0, 50).map(id => {
    const other = s.issues.find(o => o.id === id);
    return { fullDatabaseId: String(id), number: other?.number, state: other?.state };
  }) },
  comments: { totalCount: (i.comments ?? []).length, nodes: (i.comments ?? []).slice(-50) }
});
const asked = path === "graphql" ? JSON.parse(stdin) : null;
if (asked && !asked.query.startsWith("mutation")) {
  const { query, variables } = asked;
  if (query.includes("viewer {")) send("200 OK", { data: { viewer: { login: s.login }, repository: { nameWithOwner: s.owner + "/" + s.name, owner: { login: s.owner } } } });
  else if (s.queryFails && (s.queryFails === true || s.queryFails--)) { save(); send("502 Bad Gateway", { message: "Bad gateway" }, 1); }
  else {
    const found = s.milestones.find(m => m.number === variables.number);
    const pull = s.pulls?.find(p => p.number === variables.number);
    const repository = query.includes("pullRequest(number")
      ? { pullRequest: pull ? { comments: page(pull.comments, c => c, variables.after) } : null }
      : query.includes("issue(number")
      ? { issue: { comments: page(s.issues.find(i => i.number === variables.number).comments ?? [], c => c, variables.after) } }
      : query.includes("milestone(number")
      ? { milestone: found ? { title: found.title, state: found.state, issues: page(s.issues.filter(i => i.milestone === found.number).sort((a, b) => a.number - b.number), node, variables.after) } : null }
      : query.includes("milestones(") ? { milestones: page(s.milestones, m => m, variables.after) } : { labels: page(s.labels, name => ({ name }), variables.after) };
    send("200 OK", { data: { repository } });
  }
  // An exit would cut off a reply that is longer than a pipe holds.
  return;
}
const n = ++s.changes, prefix = "repos/" + s.owner + "/" + s.name + "/", rest = path.startsWith(prefix) ? path.slice(prefix.length) : path;
const body = stdin ? JSON.parse(stdin) : undefined;
s.log.push({ n, method, path: rest, body });
const fault = name => s.faults[name] === n;
const crash = kill => { save(); if (kill) process.kill(process.ppid, "SIGKILL"); process.exit(1); };
if (fault("failBefore") || fault("killBefore")) crash(fault("killBefore"));
const named = name => s.labels.find(l => low(l) === low(name)) ?? (s.strayLabels.push(name), s.labels.push(name), name);
const byNumber = number => s.issues.find(i => i.number === Number(number));
const invalid = code => ["422 Unprocessable Entity", { errors: [{ code }] }];
const route = () => {
  let m;
  if (method === "POST" && rest === "labels") {
    if (s.labels.some(l => low(l) === low(body.name))) return invalid("already_exists");
    s.labels.push(body.name);
    return ["201 Created", body];
  }
  if (method === "POST" && rest === "milestones") {
    if (s.milestones.some(x => x.title === body.title)) return invalid("already_exists");
    const made = { number: s.milestones.length + 1, title: body.title, description: body.description, state: "OPEN" };
    s.milestones.push(made);
    return ["201 Created", made];
  }
  if (method === "POST" && rest === "issues") {
    if (!s.milestones.some(x => x.number === body.milestone) || (body.parent_issue_id && !s.issues.some(i => i.id === body.parent_issue_id))) return invalid("invalid");
    const number = s.next++;
    const made = { id: 3000000000 + number * 97, number, title: body.title, body: body.body, state: "OPEN", stateReason: null, author: true,
      labels: (body.labels ?? []).map(named), parent: body.parent_issue_id ?? null, blockedBy: [], milestone: body.milestone };
    s.issues.push(made);
    return ["201 Created", { id: made.id, number }];
  }
  if (method === "POST" && (m = rest.match(/^issues\\/(\\d+)\\/dependencies\\/blocked_by$/))) {
    const issue = byNumber(m[1]);
    if (!issue || !s.issues.some(i => i.id === body.issue_id)) return invalid("invalid");
    if (issue.blockedBy.includes(body.issue_id)) return invalid("already_exists");
    issue.blockedBy.push(body.issue_id);
    return ["201 Created", {}];
  }
  if (method === "PUT" && (m = rest.match(/^issues\\/(\\d+)\\/labels$/)) && byNumber(m[1])) {
    byNumber(m[1]).labels = body.labels.map(named);
    return ["200 OK", body.labels.map(name => ({ name }))];
  }
  if (method === "DELETE" && (m = rest.match(/^issues\\/(\\d+)\\/dependencies\\/blocked_by\\/(\\d+)$/)) && byNumber(m[1])) {
    byNumber(m[1]).blockedBy = byNumber(m[1]).blockedBy.filter(id => id !== Number(m[2]));
    return ["200 OK", {}];
  }
  const places = [...s.issues, ...(s.pulls ?? [])];
  if (method === "POST" && (m = rest.match(/^issues\\/(\\d+)\\/comments$/)) && places.some(p => p.number === Number(m[1]))) {
    const made = { fullDatabaseId: String(9000 + n), body: body.body, viewerDidAuthor: true };
    (places.find(p => p.number === Number(m[1])).comments ??= []).push(made);
    return ["201 Created", { id: 9000 + n }];
  }
  if (["PATCH", "DELETE"].includes(method) && (m = rest.match(/^issues\\/comments\\/(\\d+)$/))) {
    const place = places.find(p => p.comments?.some(c => c.fullDatabaseId === m[1]));
    if (!place) return ["404 Not Found", { message: "Not Found" }];
    if (method === "PATCH") place.comments.find(c => c.fullDatabaseId === m[1]).body = body.body;
    else place.comments = place.comments.filter(c => c.fullDatabaseId !== m[1]);
    return method === "PATCH" ? ["200 OK", {}] : ["204 No Content", null];
  }
  if (asked) {
    const { id, labelIds, reason } = asked.variables, issue = s.issues.find(i => "I_" + i.id === id);
    if (!issue) return ["200 OK", { data: { updateIssue: null }, errors: [{ type: "NOT_FOUND" }] }];
    Object.assign(issue, { state: "CLOSED", stateReason: reason, labels: issue.labels.filter(l => labelIds.includes("L_" + l)) });
    return ["200 OK", { data: { updateIssue: { issue: { state: "CLOSED" } } } }];
  }
  s.stray.push(method + " " + path);
  return ["404 Not Found", { message: "Not Found" }];
};
const [status, reply] = route();
// Somebody else changes GitHub in the meantime.
if (fault("vanishAt")) s.issues.pop();
if (fault("doubleAt")) s.issues.push({ ...s.issues.at(-1), id: 1, number: s.next++ });
const open = s.issues.filter(i => i.state === "OPEN" && i.author);
const links = open.reduce((sum, i) => sum + i.blockedBy.length, 0);
if (open.some(i => i.labels.some(l => low(l) === "status:ready")) && (open.length !== s.expect.issues || links !== s.expect.links)) s.violations.push(n);
const statuses = i => i.labels.filter(l => /^status:/i.test(l)).length;
if (s.issues.some(i => statuses(i) > (i.state === "OPEN" ? 1 : 0))) (s.unclear ??= []).push(n);
if (fault("failAfter") || fault("killAfter")) crash(fault("killAfter"));
save();
send(status, reply, status.startsWith("2") && !reply?.errors ? 0 : 1);
`;
