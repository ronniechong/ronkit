// What the map means: which questions are ready, what is wrong, what is next.

export const settled = q => q.status === "answered" || q.status === "left-out";

// "ready" and "waiting" are worked out here and never stored in a file.
export function stateOf(q, byId) {
  if (q.status !== "open") return q.status;
  return q.after.every(id => byId.get(id) && settled(byId.get(id))) ? "ready" : "waiting";
}

export const index = questions => new Map(questions.map(q => [q.id, q]));

// One example loop as a list of names, or null.
export function findLoop(questions) {
  const byId = index(questions), done = new Set(), path = [];
  const visit = id => {
    if (path.includes(id)) return [...path.slice(path.indexOf(id)), id];
    if (done.has(id) || !byId.has(id)) return null;
    path.push(id);
    for (const next of byId.get(id).after) {
      const loop = visit(next);
      if (loop) return loop;
    }
    path.pop();
    done.add(id);
    return null;
  };
  for (const q of questions) {
    const loop = visit(q.id);
    if (loop) return loop;
  }
  return null;
}

const SECRETS = [
  ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["an AWS key", /\b(AKIA|ASIA)[A-Z0-9]{16}\b/],
  ["a GitHub token", /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/],
  ["an API key", /\bsk-[A-Za-z0-9_-]{20,}/],
  ["a Google key", /\bAIza[A-Za-z0-9_-]{35}/],
  ["a Slack token", /\bxox[abeprs]-[A-Za-z0-9-]{10,}/],
  ["a sign-in token", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\./],
  ["a password in a web address", /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i],
  ["a password or key", /\b(password|passwd|secret|token|api[_-]?key)["']?\s*[:=]\s*["']?(?=[^\s"']*\d)[^\s"'<>{}$]{8,}/i]
];

// Names the line and the type of secret, never the secret.
export function findSecrets(raw) {
  return Object.entries(raw).flatMap(([file, text]) => text.split("\n").flatMap((line, i) => {
    const hit = SECRETS.find(([, re]) => re.test(line));
    return hit ? [{ file, message: `line ${i + 1} looks like it holds ${hit[0]}` }] : [];
  }));
}

// `problems` must be fixed. `warnings` need a look, and do not fail the check.
export function check({ map, questions, research, raw, problems: unreadable }) {
  const problems = [...unreadable], warnings = [], byId = index(questions);
  for (const q of questions) {
    const bad = message => problems.push({ file: q.file, message });
    for (const id of q.after) if (!byId.has(id)) bad(`comes after "${id}", which does not exist`);
    if (!q.question) bad("has no question");
    if (q.status === "answered" && !q.answer) bad("is answered but has no answer");
    if (settled(q) && !q.why) bad(`is ${q.status === "answered" ? "answered" : "left out"} with no reason. Add a "**Why:**" line under Answer`);
    if (!settled(q) && q.answer) bad(`has an answer but its status is "${q.status}". Mark it answered, or move the old answer to "Earlier answers"`);
    if (q.options.filter(o => o.chosen).length > 1) bad("has more than one chosen option");
    if (q.notes && !research.includes(q.notes)) bad(`links to research/${q.notes}, which does not exist`);
    if (q.status === "answered" || q.status === "working")
      for (const id of q.after)
        if (byId.has(id) && !settled(byId.get(id)))
          warnings.push({ file: q.file, message: `is ${q.status}, but "${id}" before it is not answered. Check it still holds` });
  }
  for (const f of map?.fog ?? [])
    for (const id of f.after) if (!byId.has(id)) problems.push({ file: "map.md", message: `"${f.title}" comes after "${id}", which does not exist` });
  const loop = findLoop(questions);
  if (loop) problems.push({ file: `questions/${loop[0]}.md`, message: `is part of a loop: ${loop.join(" -> ")}` });
  problems.push(...findSecrets(raw));
  return { problems, warnings };
}

// Ready questions, those that hold up the most others first, then by name.
export function next({ map, questions }) {
  const byId = index(questions), leads = new Map(questions.map(q => [q.id, []]));
  for (const q of questions) for (const id of q.after) leads.get(id)?.push(q.id);
  const unlocks = id => {
    const seen = new Set(), todo = [...leads.get(id)];
    while (todo.length) {
      const at = todo.pop();
      if (seen.has(at)) continue;
      seen.add(at);
      todo.push(...leads.get(at));
    }
    return [...seen].filter(x => !settled(byId.get(x))).length;
  };
  const ready = questions.filter(q => stateOf(q, byId) === "ready")
    .map(q => ({ id: q.id, title: q.title, kind: q.kind, for: q.kind === "research" ? "agent" : "you", unlocks: unlocks(q.id) }))
    .sort((a, b) => b.unlocks - a.unlocks || (a.id < b.id ? -1 : 1));
  const count = state => questions.filter(q => stateOf(q, byId) === state).length;
  return {
    ready, working: questions.filter(q => q.status === "working").map(q => ({ id: q.id, title: q.title })),
    waiting: count("waiting"), answered: count("answered"), notClear: map.fog.length,
    finished: questions.length > 0 && questions.every(settled) && map.fog.length === 0
  };
}
