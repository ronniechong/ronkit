// Every scenario runs in a child process of this same file, because readWork is synchronous and waits with sleeps.
// "GitHub" is a bare repo on disk, and a pretend `gh` answers the pull request query from a JSON file.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readWork } from "./read-work.mjs";
import { recover } from "./recover.mjs";
import { newRandom } from "./simulate/random.mjs";

const root = mkdtempSync(join(realpathSync(tmpdir()), "read-work-test-"));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
for (const name of Object.keys(process.env))
  if (/^(GIT_|EMAIL$|GH_|GITHUB_TOKEN$|FAKE_GH$)/.test(name)) delete process.env[name];
writeFileSync(join(root, "gitconfig"), "");
Object.assign(process.env, { GIT_CONFIG_GLOBAL: join(root, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", HOME: join(root, "nohome"), GIT_CEILING_DIRECTORIES: root });

// Answers the pull request query like GitHub: filtered by base branch, in pages, as an HTTP head, a blank line and JSON.
// `actions` run a Git command when the nth call comes, to change "GitHub" in the middle of a look.
const PRETEND_GH = `#!/usr/bin/env node
const fs = require("node:fs"), cp = require("node:child_process");
const file = process.env.FAKE_GH, s = JSON.parse(fs.readFileSync(file, "utf8"));
const v = JSON.parse(fs.readFileSync(0, "utf8") || "{}").variables ?? {};
s.calls++;
s.asked.push({ base: v.base, after: v.after });
for (const a of s.actions) if (a.at === s.calls) cp.spawnSync("git", a.args, { cwd: a.cwd });
fs.writeFileSync(file, JSON.stringify(s));
const reply = (head, body, code = 0) => { process.stdout.write(head + "\\r\\n\\r\\n" + JSON.stringify(body)); process.exitCode = code; };
if (s.fail) reply("HTTP/2.0 502 Bad Gateway", { message: "bad" }, 1);
else {
  const list = s.pulls.filter(p => p.base === v.base && v.owner + "/" + v.name === s.repo), from = Number(v.after ?? 0), to = from + s.pageSize;
  reply("HTTP/2.0 200 OK\\r\\nX-Oauth-Scopes: repo", { data: { repository: { pullRequests: {
    pageInfo: { hasNextPage: to < list.length, endCursor: String(to) },
    nodes: list.slice(from, to).map(({ number, state, body, headRefName, headRefOid, isCrossRepository, viewerDidAuthor, mergeCommit }) =>
      ({ number, state, body, headRefName, headRefOid, isCrossRepository, viewerDidAuthor, mergeCommit })) } } } });
}
`;
mkdirSync(join(root, "bin"));
writeFileSync(join(root, "bin", "gh"), PRETEND_GH);
chmodSync(join(root, "bin", "gh"), 0o755);
process.env.PATH = `${join(root, "bin")}${delimiter}${process.env.PATH}`;

const OWNER = "jo-example", REPO = `${OWNER}/app`, MS = "milestone/5-short-name", T = 41, U = 42;
const WAYS = ["squash", "merge", "rebase"];
const IDENT = { GIT_AUTHOR_NAME: "Jo Example", GIT_AUTHOR_EMAIL: "jo@example.com", GIT_COMMITTER_NAME: "Jo Example", GIT_COMMITTER_EMAIL: "jo@example.com" };
const HUB = { GIT_COMMITTER_NAME: "GitHub", GIT_COMMITTER_EMAIL: "noreply@example.com" };
const lines = text => text.split("\n").filter(Boolean);
const sorted = list => [...new Set(list)].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
const numbered = (prefix, n = 8) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`).join("\n") + "\n";
const BASE = { "a.txt": numbered("a"), "b.txt": numbered("b"), "shared.txt": numbered("s"), "old name.txt": numbered("r", 12), "gone.txt": numbered("g"),
  ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [[`gone${31 + i}.txt`, numbered("g")], [`ren${31 + i}.txt`, numbered("n", 10)]]).flat()) };

class Skip extends Error {}
let tick = 0, count = 0;
function git(cwd, args, env = {}) {
  // Clocks differ between machines, so the dates do not follow the order of the commits.
  const date = `@${1_000_000_000 + ++tick * 60 + (tick * 7919 % 13) * 3600} +0000`;
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "advice.detachedHead=false", ...args],
    { cwd, encoding: "utf8", env: { ...process.env, ...IDENT, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date, ...env } });
  if (r.status !== 0) throw Object.assign(new Error(`git ${args.join(" ")}: ${r.stderr}`), { git: true });
  return r.stdout.trim();
}

// Changes are lists of commits, and a commit is a list of [add, name, text], [edit, name, line, text], [rename, from, to] or [del, name].
function apply(dir, ops) {
  const at = name => join(dir, name), touched = [];
  for (const [op, a, b, c] of ops) {
    const missing = op !== "add" && !existsSync(at(a)), clash = (op === "add" && existsSync(at(a))) || (op === "rename" && existsSync(at(b)));
    if (missing || clash) throw new Skip("not applicable");
    if (op === "add") writeFileSync(at(a), b);
    else if (op === "rename") renameSync(at(a), at(b));
    else if (op === "del") rmSync(at(a));
    else {
      const text = readFileSync(at(a), "utf8").split("\n");
      if (text[b] === c) throw new Skip("no change");
      text[b] = c;
      writeFileSync(at(a), text.join("\n"));
    }
    touched.push(a, ...(op === "rename" ? [b] : []));
  }
  return touched;
}
const ODD = ["a b.txt", 'q"uote.txt', "\u00fcn\u00ef \u65e5\u672c.txt", "line\nbreak.txt"];
const BIG = [[["edit", "a.txt", 1, "A edited"], ...ODD.map(name => ["add", name, "x\n"])], [["rename", "old name.txt", "new name.txt"], ["del", "gone.txt"]]];
const LATER = { same: [[["edit", "a.txt", 1, "later"]]], other: [[["edit", "a.txt", 5, "later"], ["edit", "b.txt", 3, "later"], ["add", "later.txt", "x\n"]]], gone: [[["del", "a.txt"]]] };

function world() {
  const dir = join(root, `w${count++}`), bare = join(dir, "bare.git"), dev = join(dir, "dev"), owner = join(dir, "owner"), gh = join(dir, "gh.json");
  mkdirSync(dir);
  git(dir, ["init", "-q", "--bare", "-b", "main", bare]);
  git(dir, ["clone", "-q", bare, dev]);
  for (const [name, text] of Object.entries(BASE)) writeFileSync(join(dev, name), text);
  git(dev, ["add", "-A"]);
  git(dev, ["commit", "-q", "-m", "Start"]);
  git(dev, ["push", "-q", "origin", `HEAD:refs/heads/main`, `HEAD:refs/heads/${MS}`]);
  git(dir, ["clone", "-q", bare, owner]);
  writeFileSync(join(owner, ".git", "info", "exclude"), ".ronkit/\n");

  const w = { dir, bare, dev, owner, gh, prs: [], noise: [], branches: [], directs: [], actions: [], next: 1, pageSize: 50, fail: false };
  const tip = () => git(bare, ["rev-parse", `refs/heads/${MS}`]), head = () => git(dev, ["rev-parse", "HEAD"]);
  const detach = sha => git(dev, ["checkout", "-q", "--detach", sha]);
  const commit = (message, env) => { git(dev, ["add", "-A"]); git(dev, ["commit", "-q", "-m", message], env); };
  const attempt = fn => {
    try {
      return fn();
    } catch (error) {
      if (!(error instanceof Skip) && !error.git) throw error;
      for (const abort of ["merge", "cherry-pick", "revert"]) try { git(dev, [abort, "--abort"]); } catch {}
      git(dev, ["reset", "-q", "--hard"]);
      git(dev, ["clean", "-fdxq"]);
      throw new Skip(error.message);
    }
  };
  const pushPr = pr => git(dev, ["push", "-q", "--force", "origin", `${pr.headRefOid}:refs/heads/${pr.headRefName}`, `${pr.headRefOid}:refs/pull/${pr.number}/head`]);
  const newPr = fields => {
    const pr = { number: w.next++, state: "OPEN", body: "", isCrossRepository: false, viewerDidAuthor: true, mergeCommit: null, base: MS, task: null, use: 0, files: [], landing: null, ...fields };
    pushPr(pr);
    w.prs.push(pr);
    return pr;
  };

  Object.assign(w, {
    tip,
    open(task, { commits = BIG, use = 1, title = `Task ${task}`, branch = `task/${task}-${use}`, body = `Closes #${task}`, base = tip() } = {}) {
      const files = [];
      const sha = attempt(() => {
        detach(base);
        for (const ops of commits) { files.push(...apply(dev, ops)); commit(`${title}: step`); }
        return head();
      });
      return newPr({ headRefName: branch, headRefOid: sha, task, use, title, body, files: sorted(files), ops: commits });
    },
    update(pr, ops) {
      const [sha, files] = attempt(() => { detach(pr.headRefOid); const touched = apply(dev, ops); commit("fix"); return [head(), touched]; });
      Object.assign(pr, { headRefOid: sha, files: sorted([...pr.files, ...files]) });
      pushPr(pr);
    },
    bringIn(pr) {
      pr.headRefOid = attempt(() => {
        detach(pr.headRefOid);
        git(dev, ["merge", "-q", "--no-edit", tip()]);
        if (head() === pr.headRefOid) throw new Skip("nothing new");
        return head();
      });
      pushPr(pr);
    },
    merge(pr, how, { hold = false } = {}) {
      const start = tip();
      const ids = attempt(() => {
        detach(start);
        if (how === "squash") { git(dev, ["merge", "-q", "--squash", pr.headRefOid]); commit(`${pr.title} (#${pr.number})`, HUB); }
        else if (how === "merge") git(dev, ["merge", "-q", "--no-ff", "-m", `Merge pull request #${pr.number} from ${OWNER}/${pr.headRefName}\n\n${pr.title}`, pr.headRefOid], HUB);
        else for (const id of lines(git(dev, ["rev-list", "--reverse", "--topo-order", "--no-merges", pr.headRefOid, `^${start}`]))) git(dev, ["cherry-pick", id], HUB);
        if (head() === start) throw new Skip("nothing merged");
        return lines(git(dev, ["rev-list", "--reverse", `${start}..HEAD`]));
      });
      const kind = how === "rebase" ? "rebase" : how;
      pr.landing = { kind, ids: kind === "rebase" ? ids : [ids.at(-1)], revertedBy: [] };
      Object.assign(pr, { state: "MERGED", mergeCommit: { oid: ids.at(-1) } });
      pr.reverts?.revertedBy.push(pr.landing);
      if (!hold) git(dev, ["push", "-q", "origin", `${ids.at(-1)}:refs/heads/${MS}`]);
      return pr;
    },
    // GitHub shows the pull request as open for a while after it was merged.
    lag(pr) { Object.assign(pr, { state: "OPEN", mergeCommit: null }); },
    close(pr) { pr.state = "CLOSED"; },
    dropBranch(pr) { git(dev, ["push", "-q", "origin", `:refs/heads/${pr.headRefName}`]); },
    branchOnly(task, use) { git(dev, ["push", "-q", "origin", `${tip()}:refs/heads/task/${task}-${use}`]); w.branches.push({ task, use }); },
    // kind: "program" (a commit straight on the branch) or the way of merging GitHub's undo button.
    undo(target, kind, { later = false } = {}) {
      const { landing } = target, start = tip();
      const steps = landing.kind === "merge" ? [[landing.ids[0], "-m", "1"]] : landing.kind === "squash" ? [[landing.ids[0]]] : [...landing.ids].reverse().map(id => [id]);
      const { ids, sha } = attempt(() => {
        detach(start);
        for (const [id, ...flags] of steps) git(dev, ["revert", "--no-edit", ...flags, id]);
        return { ids: lines(git(dev, ["rev-list", "--reverse", `${start}..HEAD`])), sha: head() };
      });
      if (kind === "program") {
        git(dev, ["push", "-q", "origin", `${sha}:refs/heads/${MS}`]);
        const made = { landing: { kind: "direct", ids, revertedBy: [] } };
        landing.revertedBy.push(made.landing);
        w.directs.push(made);
        return made;
      }
      const pr = newPr({ headRefName: `revert-${target.number}-${target.headRefName}`, headRefOid: sha, title: `Revert "${target.title}"`, body: `Reverts ${REPO}#${target.number}` });
      pr.reverts = landing;
      pr.kind = kind;
      if (!later) w.merge(pr, kind);
      return pr;
    },
    lastUse: task => Math.max(0, ...w.prs.filter(p => p.task === task).map(p => p.use), ...w.branches.filter(b => b.task === task).map(b => b.use)),
    save() {
      writeFileSync(gh, JSON.stringify({ repo: REPO, pageSize: w.pageSize, fail: w.fail, actions: w.actions, calls: 0, asked: [],
        pulls: [...w.prs, ...w.noise].sort((a, b) => a.number - b.number) }));
    },
    asked: () => JSON.parse(readFileSync(gh, "utf8")),
    read(tasks, over = {}) {
      w.save();
      process.env.FAKE_GH = gh;
      return readWork({ folder: owner, repo: REPO, milestone: 5, tasks, ...over });
    },
    // `map` gives for each task [its pull request, whether it is in the branch, the last use if not the highest known].
    check(map, label) {
      const got = w.read(Object.keys(map).map(Number)), work = {};
      for (const [task, [pr, isIn, last]] of Object.entries(map))
        work[task] = { inMilestoneBranch: isIn, pullRequest: pr && { number: pr.number, state: isIn ? "merged" : pr.state.toLowerCase(), version: pr.headRefOid, files: pr.files }, lastUse: last ?? w.lastUse(Number(task)) };
      assert.deepEqual(got, { branch: { name: MS, version: tip() }, work }, label);
    }
  });
  return w;
}

const applied = landing => !landing.revertedBy.some(applied);
const isIn = pr => Boolean(pr.landing && applied(pr.landing));
const noPath = (w, result) => {
  assert.ok(Array.isArray(result.problems) && result.problems.length > 0, JSON.stringify(result));
  for (const text of [w.dir, w.bare, "jo@example.com"]) assert.ok(!JSON.stringify(result).includes(text), "a problem shows a path or an address");
};

const ROWS = [];
const row = (name, run, slow = false) => ROWS.push({ name, run, slow });

// 1 and 2: every way of merging against every way of undoing, with and without later work.
const grid = (way, undo, redo, later) => w => {
  const p = w.open(T);
  let inNow = true;
  w.merge(p, way);
  if (undo) { const u = w.undo(p, undo); inNow = false; if (redo) { w.undo(u, redo); inNow = true; } }
  if (later) w.merge(w.open(U, { commits: LATER[later] }), "squash");
  return { [T]: [p, inNow] };
};
row("an open pull request is not in the branch", w => ({ [T]: [w.open(T), false] }));
for (const way of WAYS) {
  row(`${way}: merged pull request is in`, grid(way));
  row(`${way}: undone by the program is out`, grid(way, "program"));
  row(`${way}: undone by the program and that undone again is in`, grid(way, "program", "program"));
  for (const how of WAYS) {
    row(`${way}: undone by the button, merged by ${how}, is out`, grid(way, how));
    if (how === "merge") row(`${way}: undone by the button merged by ${how}, then by the program again, is in`, grid(way, how, "program"));
    row(`${way}: undone by the button merged by ${how}, then by the button squashed again, is in`, grid(way, how, "squash"));
  }
  for (const [later, text] of [["same", "the same lines changed"], ["other", "other lines and files changed"], ["gone", "the file deleted"]]) {
    row(`${way}: merged, later ${text}, is in`, grid(way, null, null, later));
    row(`${way}: undone by the program, later ${text}, is out`, grid(way, "program", null, later));
    if (later === "same") row(`${way}: undone by the squashed button, later ${text}, is out`, grid(way, "squash", null, later));
  }
  for (const how of ["merge", "rebase"]) row(`${way}: undone by the button merged by ${how}, later the same lines changed, is out`, grid(way, how, null, "same"));
  row(`${way}: undone and undone again, later the same lines changed, is in`, grid(way, "squash", "squash", "same"));
  row(`${way}: undone by the button then the program, later the same lines changed, is in`, grid(way, "merge", "program", "same"));
}

// 3: GitHub and Git disagree for a while.
for (const way of WAYS) {
  row(`${way}: GitHub still says open but the branch has it`, w => { const p = w.open(T); w.merge(p, way); w.lag(p); return { [T]: [p, true] }; });
  row(`${way}: GitHub says merged and the branch has it a moment later`, w => {
    const p = w.open(T);
    w.merge(p, way, { hold: true });
    w.actions.push({ at: 2, cwd: w.dev, args: ["push", "-q", "origin", `${p.landing.ids.at(-1)}:refs/heads/${MS}`] });
    const before = Date.now();
    w.check({ [T]: [p, true] });
    assert.ok(Date.now() - before >= 2500, "it looked again without a pause");
    assert.equal(w.asked().calls, 2);
  }, true);
  row(`${way}: GitHub says merged but the branch was reset to before the merge`, w => {
    const before = w.tip(), p = w.open(T);
    w.merge(p, way);
    git(w.dev, ["push", "-q", "--force", "origin", `${before}:refs/heads/${MS}`]);
    w.check({ [T]: [p, false] });
    assert.equal(w.asked().calls, 2);
  }, true);
}

row("merge: GitHub still says open, later work on top, files are still the pull request's own", w => {
  const p = w.open(T);
  w.merge(p, "merge");
  w.lag(p);
  w.merge(w.open(U, { commits: LATER.other }), "merge");
  return { [T]: [p, true] };
});
row("merge: GitHub still says open, undone by the squashed button, later the same lines changed, is out", w => {
  const p = w.open(T);
  w.merge(p, "merge");
  w.lag(p);
  w.undo(p, "squash");
  w.merge(w.open(U, { commits: LATER.same }), "squash");
  return { [T]: [p, false] };
});

// 4: second pull requests and the highest use.
const retry = (w, p, use = 2) => w.open(T, { use, commits: [p.ops.flat(), [["add", "fix.txt", "fix\n"]]] });
row("after an undo, the newest pull request is given while open", w => {
  const p = w.open(T);
  w.merge(p, "squash");
  w.undo(p, "program");
  return { [T]: [retry(w, p), false, 2] };
});
for (const way of WAYS) row(`${way}: the second pull request is in once merged`, w => {
  const p = w.open(T);
  w.merge(p, "squash");
  w.undo(p, "squash");
  const q = retry(w, p);
  w.merge(q, way);
  return { [T]: [q, true] };
});
row("a closed pull request after a retry gives the newest one", w => {
  const p = w.open(T);
  w.close(p);
  const q = retry(w, p);
  w.close(q);
  return { [T]: [q, false, 2] };
});
row("an older merged pull request stays over a newer closed one", w => {
  const p = w.open(T);
  w.merge(p, "merge");
  const q = w.open(T, { use: 2, commits: [[["add", "x.txt", "x\n"]]] });
  w.close(q);
  w.check({ [T]: [p, true, 2] });
});
row("a branch without a pull request counts for the highest use", w => {
  const p = w.open(T);
  w.branchOnly(T, 3);
  return { [T]: [p, false, 3] };
});
row("a task with only a branch has no pull request", w => { w.branchOnly(T, 4); return { [T]: [null, false, 4] }; });
row("a deleted branch with its pull request still counts, and 10 is above 9", w => {
  w.open(T, { use: 9, commits: [[["add", "x.txt", "x\n"]]] });
  const ten = w.open(T, { use: 10, commits: [[["add", "y.txt", "y\n"]]] });
  w.dropBranch(ten);
  w.branchOnly(U, 9);
  w.check({ [T]: [ten, false, 10], [U]: [null, false, 9] });
});

// 5: what is ignored.
row("pull requests of others, forks, other names, other tasks and other bases are ignored", w => {
  const mine = w.open(T);
  const other = w.open(T, { use: 2, commits: [[["add", "o.txt", "o\n"]]] }), fork = w.open(T, { use: 3, commits: [[["add", "f.txt", "f\n"]]] });
  other.viewerDidAuthor = false;
  fork.isCrossRepository = true;
  const noted = w.open(U, { commits: [[["add", "u.txt", "u\n"]]] });
  const elsewhere = w.open(43, { commits: [[["add", "e.txt", "e\n"]]] });
  elsewhere.base = "milestone/6-other";
  const names = ["task/7", "task/7-0", "task/07-1", "feature/x", "task/7-1x", "task/7-"].map((branch, i) => w.open(7, { branch, commits: [[["add", `n${i}.txt`, "n\n"]]] }));
  for (const pr of names) w.merge(pr, "squash");
  w.merge(elsewhere, "squash");
  assert.deepEqual(w.read([T, U, 7, 43]).work[7], { inMilestoneBranch: false, pullRequest: null, lastUse: 0 });
  assert.equal(w.asked().asked[0].base, MS);
  return { [T]: [mine, false, 3], [U]: [noted, false], 43: [null, false, 1] };
});
row("a merged one from someone else or a fork does not count as in", w => {
  const p = w.open(T);
  w.merge(p, "squash");
  p.viewerDidAuthor = false;
  const q = w.open(U, { commits: [[["add", "u.txt", "u\n"]]] });
  q.isCrossRepository = true;
  w.merge(q, "squash");
  return { [T]: [null, false, 1], [U]: [null, false, 1] };
});
const claims = [["Reverts other/repo#N", false], ["Reverts jo-example/app#N", true], ["Reverts Jo-Example/App#N", true], ["Reverts #N", true], ["Reverts jo-example/app#999", false], ["Reverts other/jo-example/app#N", false]];
for (const [text, undone] of claims) row(`"${text}" ${undone ? "undoes" : "does not undo"} ours, when only the body can tell`, w => {
  const p = w.open(T);
  w.merge(p, "squash");
  w.merge(w.open(U, { commits: LATER.same }), "squash");
  w.merge(w.open(null, { branch: "revert-fake", title: `Revert "Task ${T}"`, body: text.replace("N", p.number), commits: [[["add", "z.txt", "z\n"]]] }), "squash");
  return { [T]: [p, !undone] };
});

// 6: the task branch got newer milestone work.
const stale = (way, undo) => w => {
  const p = w.open(T);
  w.merge(w.open(U, { commits: LATER.other }), "squash");
  w.bringIn(p);
  if (!way) return { [T]: [p, false] };
  w.merge(p, way);
  if (undo) w.undo(p, undo);
  return { [T]: [p, !undo] };
};
row("an open pull request with newer milestone work merged in lists only its own files", stale());
for (const way of WAYS) for (const undo of [null, "squash"])
  row(`${way}: pull request with newer milestone work merged in, ${undo ? `undone by ${undo}` : "merged"}`, stale(way, undo));

// 7: the branch itself, and many pull requests.
row("with no milestone branch nothing is found, and GitHub is not asked", w => {
  w.open(T);
  w.branchOnly(T, 3);
  git(w.dev, ["push", "-q", "origin", `:refs/heads/${MS}`]);
  assert.deepEqual(w.read([T]), { branch: null, work: { [T]: { inMilestoneBranch: false, pullRequest: null, lastUse: 3 } } });
  assert.equal(w.asked().calls, 0);
});
row("two branches for the milestone number are a problem", w => {
  git(w.dev, ["push", "-q", "origin", `${w.tip()}:refs/heads/milestone/5-other`]);
  noPath(w, w.read([T]));
});
row("milestone 5 does not take milestone/50-x or milestone/55-y", w => {
  for (const name of ["milestone/50-x", "milestone/55-y", "milestone/4-5-z"]) git(w.dev, ["push", "-q", "origin", `${w.tip()}:refs/heads/${name}`]);
  const p = w.open(T);
  w.merge(p, "squash");
  return { [T]: [p, true] };
});
row("milestone 5 does not take milestone/50-x that was read into the same clone before", w => {
  git(w.dev, ["push", "-q", "origin", `${w.tip()}:refs/heads/milestone/50-x`]);
  const p = w.open(T);
  w.merge(p, "squash");
  assert.equal(w.read([T], { milestone: 50 }).branch.name, "milestone/50-x");
  return { [T]: [p, true] };
});
row("with only milestone/50-x and milestone/55-y there is no branch", w => {
  for (const name of ["milestone/50-x", "milestone/55-y"]) git(w.dev, ["push", "-q", "origin", `${w.tip()}:refs/heads/${name}`]);
  git(w.dev, ["push", "-q", "origin", `:refs/heads/${MS}`]);
  assert.equal(w.read([T]).branch, null);
});
for (const [total, size] of [[52, 50], [9, 3]]) row(`${total} pull requests over pages of ${size}`, w => {
  w.pageSize = size;
  const all = Array.from({ length: total }, (_, i) => w.open(100 + i, { commits: [[["add", `f${i}.txt`, `${i}\n`]]] }));
  w.merge(all[total - 1], "rebase");
  w.merge(all[1], "merge");
  w.check({ 100: [all[0], false], 101: [all[1], true], [100 + total - 1]: [all[total - 1], true] });
  assert.equal(w.asked().asked.length, Math.ceil(total / size));
}, total > 50);

// 8: nothing of the owner's is touched, and failures give problems.
const tree = (dir, skip) => Object.fromEntries(readdirSync(dir, { recursive: true }).filter(p => !skip(p)).sort().map(p => [p, statSync(join(dir, p)).isFile() ? readFileSync(join(dir, p), "utf8") : null]));
const owned = w => ({
  files: tree(w.owner, p => p.startsWith(".ronkit") || p === ".git/index"), refs: git(w.owner, ["for-each-ref"]), head: git(w.owner, ["rev-parse", "HEAD"]),
  status: git(w.owner, ["status", "--porcelain"]), theirs: git(w.bare, ["for-each-ref"])
});
const busy = w => {
  const p = w.open(T), q = w.open(U, { commits: LATER.other });
  w.merge(q, "merge");
  const r = w.open(43, { commits: [[["add", "r.txt", "r\n"]]] });
  w.merge(r, "rebase");
  w.undo(r, "squash");
  return { [T]: [p, false], [U]: [q, true], 43: [r, false] };
};
row("the owner's repo and GitHub's copy are the same after", w => {
  const map = busy(w), before = owned(w);
  w.check(map);
  assert.deepEqual(owned(w), before);
  w.check(map);
  assert.deepEqual(owned(w), before);
  assert.ok(existsSync(join(w.owner, ".ronkit", "own")));
});
row("planted hooks in the own clone and the owner's repo do not run", w => {
  const map = busy(w);
  w.check(map);
  const own = join(w.owner, ".ronkit", "own", ".git"), mine = join(w.owner, ".git");
  for (const dir of [own, mine]) {
    const marker = join(w.dir, `ran-${dir === own ? "own" : "owner"}`);
    mkdirSync(join(dir, "hooks"), { recursive: true });
    for (const name of ["reference-transaction", "post-checkout", "post-merge", "pre-auto-gc", "post-commit", "pre-commit", "post-rewrite", "fsmonitor-watchman"]) {
      writeFileSync(join(dir, "hooks", name), `#!/bin/sh\necho ${name} >> '${marker}'\nexit 0\n`);
      chmodSync(join(dir, "hooks", name), 0o755);
    }
    git(w.owner, ["--git-dir", dir, "config", "core.hooksPath", join(dir, "hooks")]);
    git(w.owner, ["--git-dir", dir, "config", "core.fsmonitor", join(dir, "hooks", "fsmonitor-watchman")]);
    // A plain Git does run them, so the test would notice if the hooks could not run at all.
    git(w.owner, ["--git-dir", dir, "update-ref", "refs/control", git(w.bare, ["rev-parse", "main"])], {});
    assert.ok(existsSync(marker), "the planted hook cannot run at all");
    git(w.owner, ["--git-dir", dir, "update-ref", "-d", "refs/control"], { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "/dev/null" });
    rmSync(marker);
  }
  w.check(map);
  assert.deepEqual([existsSync(join(w.dir, "ran-own")), existsSync(join(w.dir, "ran-owner"))], [false, false]);
});
for (const [name, damage] of [
  ["an emptied .git folder", own => { rmSync(join(own, ".git"), { recursive: true }); mkdirSync(join(own, ".git")); }],
  ["a missing .git folder", own => rmSync(join(own, ".git"), { recursive: true })],
  ["a missing own folder", own => rmSync(own, { recursive: true })]
]) row(`damaged own clone: ${name} is repaired and the owner's repo is not used`, w => {
  const map = busy(w);
  w.check(map);
  const before = owned(w);
  damage(join(w.owner, ".ronkit", "own"));
  w.check(map);
  assert.deepEqual(owned(w), before);
});
row("a garbled .git/HEAD in the own clone gives the right answer or a problem, and never touches the owner's repo", w => {
  const map = busy(w);
  w.check(map);
  const before = owned(w);
  writeFileSync(join(w.owner, ".ronkit", "own", ".git", "HEAD"), "garbage\n");
  const got = w.read(Object.keys(map).map(Number));
  if (got.problems) noPath(w, got);
  assert.deepEqual(owned(w), before);
});
row("origin gone is a problem without a path or an address", w => {
  renameSync(w.bare, `${w.bare}-moved`);
  noPath(w, w.read([T]));
});
row("a failing gh is a problem without a path or an address", w => { w.fail = true; noPath(w, w.read([T])); });
row("no origin is a problem without a path or an address", w => { git(w.owner, ["remote", "remove", "origin"]); noPath(w, w.read([T])); });
row("a push address of the owner's repo does not leak into problems", w => {
  git(w.owner, ["remote", "set-url", "--push", "origin", join(w.dir, "secret", "place.git")]);
  const got = w.read([T]);
  noPath(w, got);
  assert.ok(!JSON.stringify(got).includes("secret"));
});

// 9: what recover makes of it.
row("the result fits into recover", w => {
  const map = { 41: [w.open(41), true], 42: [w.open(42, { commits: [[["add", "u.txt", "u\n"]]] }), false], 43: [w.open(43, { commits: [[["add", "v.txt", "v\n"]]] }), false], 44: [null, false] };
  w.merge(map[41][0], "squash");
  w.merge(map[43][0], "merge");
  w.undo(map[43][0], "program");
  w.check(map);
  const got = w.read([41, 42, 43, 44]).work;
  const made = (task, status) => recover({ saved: null, found: [{ number: task, type: "feature", areas: ["core"], size: "S", risk: "low", wave: 1, blockedBy: [], status, stopped: false, reason: null,
    inMilestoneBranch: got[task].inMilestoneBranch, pullRequest: got[task].pullRequest, lastAttempt: got[task].lastUse, newComments: [] }] }).tasks[0];
  const head = task => got[task].pullRequest?.version ?? null, files = task => got[task].pullRequest?.files ?? [];
  for (const [task, status, want] of [
    [41, "Building", ["Review", "verify", head(41), files(41)]], [41, "Done", ["Done", "merged", head(41), files(41)]],
    [42, "Building", ["Building", "check", head(42), files(42)]], [42, "Ready", ["Ready", "waiting", head(42), files(42)]],
    [43, "Building", ["Ready", "waiting", null, []]], [43, "Done", ["Done", "cancelled", null, []]], [44, "Building", ["Ready", "waiting", null, []]]
  ]) {
    const t = made(task, status);
    assert.deepEqual([t.status, t.step, t.version, t.files], want, `${task} ${status}`);
    assert.equal(t.attempt, got[task].lastUse + 1);
  }
});

// 10: random histories. The truth is kept next to the repo, and compared after each step.
const FIX = n => [["add", `fix-${n}.txt`, "fix\n"]];
function history(seed) {
  const rnd = newRandom(seed), w = world(), tasks = Array.from({ length: rnd.whole(2, 4) }, (_, i) => 31 + i), everyone = [...tasks, 39];
  let n = 0;
  for (const [i, over] of [{ viewerDidAuthor: false }, { isCrossRepository: true }, { base: "milestone/6-x" }, { headRefName: "feature/x" }].entries())
    w.noise.push({ number: w.next++, state: "OPEN", body: "", headRefName: `task/${tasks[0]}-${8 + i}`, headRefOid: w.tip(), isCrossRepository: false, viewerDidAuthor: true, mergeCommit: null, base: MS, ...over });
  const stats = { checks: 0, skips: 0, kinds: {} };
  const byTask = t => w.prs.filter(p => p.task === t).sort((a, b) => b.use - a.use || b.number - a.number);
  const randomCommits = t => Array.from({ length: rnd.whole(1, 2) }, () => Array.from({ length: rnd.whole(1, 2) }, () => {
    const id = ++n;
    return rnd.pick([["add", `t${t}-${id}.txt`, `${id}\n`], ["add", `\u00fc ${id}.txt`, `${id}\n`], ["edit", "shared.txt", rnd.whole(0, 3), `s ${id}`], ["edit", "a.txt", rnd.whole(0, 2), `a ${id}`],
      ["del", `gone${t}.txt`], ["rename", `ren${t}.txt`, `ren${t}-${id}.txt`]]);
  }));
  const targets = () => [...w.prs.filter(p => p.landing), ...w.directs].filter(p => applied(p.landing));
  const open = () => w.prs.filter(p => (p.task || p.reverts) && p.state === "OPEN");
  const pickOrNone = list => list.length ? rnd.pick(list) : null;
  const ACTIONS = {
    open: () => { const t = pickOrNone(tasks.filter(x => !byTask(x).length)); if (t) w.open(t, { commits: randomCommits(t) }); return t !== null; },
    retry: () => {
      const t = pickOrNone(tasks.filter(x => byTask(x).length && !byTask(x).some(p => p.state === "OPEN" || isIn(p))));
      if (t) w.open(t, { use: w.lastUse(t) + 1, commits: [byTask(t)[0].ops.flat(), FIX(++n)] });
      return t !== null;
    },
    fix: () => { const p = pickOrNone(open().filter(x => x.task)); if (p) w.update(p, FIX(++n)); return p !== null; },
    bring: () => { const p = pickOrNone(open().filter(x => x.task)); if (p) w.bringIn(p); return p !== null; },
    merge: () => { const p = pickOrNone(open()); if (p) w.merge(p, p.kind ?? rnd.pick(WAYS)); return p !== null; },
    close: () => { const p = pickOrNone(open()); if (p) w.close(p); return p !== null; },
    undo: () => {
      const target = pickOrNone(targets());
      if (target) {
        const kind = rnd.pick(target.number ? ["program", ...WAYS] : ["program"]);
        w.undo(target, kind, { later: kind !== "program" && rnd.chance(0.4) });
      }
      if (target && !target.task) stats.kinds.undoOfUndo = (stats.kinds.undoOfUndo ?? 0) + 1;
      return target !== null;
    },
    drop: () => { const p = pickOrNone(w.prs.filter(x => x.task && x.state !== "OPEN" && !x.dropped)); if (p) { w.dropBranch(p); p.dropped = true; } return p !== null; },
    branch: () => { const t = rnd.pick(tasks); w.branchOnly(t, w.lastUse(t) + 1); return true; }
  };
  const WEIGHTED = ["open", "open", "retry", "retry", "fix", "bring", "bring", "merge", "merge", "merge", "merge", "close", "undo", "undo", "undo", "undo", "drop", "branch"];
  for (let step = 0; stats.checks < 6 && step < 40; step++) {
    const kind = rnd.pick(WEIGHTED);
    try {
      if (!ACTIONS[kind]()) continue;
    } catch (error) {
      if (!(error instanceof Skip)) throw error;
      stats.skips++;
      continue;
    }
    stats.kinds[kind] = (stats.kinds[kind] ?? 0) + 1;
    const want = {};
    for (const t of everyone) {
      const mine = byTask(t), pick = mine.find(isIn) ?? mine[0] ?? null;
      want[t] = [pick, Boolean(pick && isIn(pick))];
    }
    w.check(want, `seed ${seed} step ${step} after ${kind}`);
    stats.checks++;
  }
  return stats;
}
// The same histories in one process each, so that a failure names its seed.
const HISTORIES = { groups: 3, each: 2 };

const JOBS = {
  row: ({ i }) => { const w = world(), expected = ROWS[i].run(w); if (expected) w.check(expected); },
  histories: ({ from, to }) => {
    const total = { histories: 0, checks: 0, skips: 0, kinds: {} };
    for (let seed = from; seed < to; seed++) {
      const { checks, skips, kinds } = history(seed);
      total.histories++; total.checks += checks; total.skips += skips;
      for (const [k, v] of Object.entries(kinds)) total.kinds[k] = (total.kinds[k] ?? 0) + v;
    }
    return total;
  }
};

if (process.env.RW_JOB) {
  process.stdout.write(JSON.stringify(JOBS[JSON.parse(process.env.RW_JOB).kind](JSON.parse(process.env.RW_JOB)) ?? null));
} else {
  let busyNow = 0;
  const waiting = [], LIMIT = availableParallelism();
  const slot = async () => busyNow >= LIMIT ? await new Promise(resolve => waiting.push(resolve)) : busyNow++;
  const free = () => { const next = waiting.shift(); if (next) next(); else busyNow--; };
  const child = async job => {
    await slot();
    try {
      const { status, stderr } = await new Promise(resolve => {
        const c = spawn(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, NODE_TEST_CONTEXT: undefined, RW_JOB: JSON.stringify(job) } });
        let text = "";
        c.stderr.on("data", chunk => text += chunk);
        c.stdout.on("data", () => {});
        c.on("close", code => resolve({ status: code, stderr: text }));
      });
      assert.equal(status, 0, stderr.slice(-3000));
    } finally {
      free();
    }
  };
  describe("reading the work on tasks", { concurrency: true }, () => {
    // The slow ones start first.
    ROWS.map((r, i) => ({ ...r, i })).sort((a, b) => b.slow - a.slow).forEach(({ name, i }) => test(name, () => child({ kind: "row", i })));
    for (let g = 0; g < HISTORIES.groups; g++)
      test(`random histories ${g * HISTORIES.each} to ${(g + 1) * HISTORIES.each - 1} agree with the truth after every step`, () =>
        child({ kind: "histories", from: g * HISTORIES.each, to: (g + 1) * HISTORIES.each }));
  });
}
