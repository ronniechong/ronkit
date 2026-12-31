// Finds the work on tasks that is on GitHub: each task's pull request, and whether its code is in the milestone branch now.
//
// It looks with Git in `.ronkit/own`, the program's own clone, and changes nothing on GitHub. A merged pull request is no proof,
// because the merge may be undone. One that GitHub still shows as open may be merged already, because the two can disagree for
// a while. So the content of the branch decides, whichever way it was merged and undone.
// Problems never repeat an address or a text, which could be private.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { PAGE, inRepo, listAll } from "./create.mjs";
import { git } from "./outside.mjs";
import { Stop } from "./post.mjs";

const PULLS = inRepo(", $base: String!", `pullRequests(first: 50, after: $after, baseRefName: $base, orderBy: { field: CREATED_AT, direction: ASC }) { ${PAGE}
  nodes { number state body headRefName headRefOid isCrossRepository viewerDidAuthor mergeCommit { oid } } }`);

const LONG = { minutes: 10 };
const lines = text => text.split("\n").filter(Boolean);
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Git in the own clone. Named outright, because Git would otherwise look for a repo in the folders above, and find the owner's.
function openOwn(folder) {
  const own = join(folder, ".ronkit", "own");
  mkdirSync(own, { recursive: true, mode: 0o700 });
  const ask = (args, options) => git(["--git-dir=.git", ...args], own, options);
  const must = (args, options) => {
    const { ok, out } = ask(args, options);
    if (!ok) throw new Stop("Git could not read the program's own clone. If this goes on, delete the folder .ronkit/own, and it is made again");
    return out.trim();
  };
  const address = git(["remote", "get-url", "--push", "origin"], folder);
  if (!address.ok) throw new Stop("there is no remote named origin, so nothing says where this repo is on GitHub");
  must(["init", "--quiet"]);
  must(["config", "remote.origin.url", address.out.trim()]);
  const fetch = refs => {
    if (!ask(["fetch", "--quiet", "--no-tags", "--prune", "origin", ...refs], LONG).ok)
      throw new Stop("Git could not fetch from GitHub. Check the connection, and that git fetch works in this repo");
  };
  return { ask, must, fetch };
}

// Its number says which it is. The rest of the name is for people.
function findBranch({ must, fetch }, number) {
  const name = `milestone/${number}-*`;
  fetch([`+refs/heads/${name}:refs/remotes/origin/${name}`, "+refs/heads/task/*:refs/remotes/origin/task/*"]);
  const found = lines(must(["for-each-ref", "--format=%(refname:lstrip=3) %(objectname)", `refs/remotes/origin/milestone/`]))
    .map(line => line.split(" ")).filter(([ref]) => ref.startsWith(`milestone/${number}-`));
  if (found.length > 1) throw new Stop(`GitHub has more than one branch that starts with milestone/${number}-. Delete the wrong ones`);
  return found.length ? { name: found[0][0], version: found[0][1] } : null;
}

const taskOf = name => {
  const [, task, use] = name.match(/^task\/([1-9]\d*)-([1-9]\d*)$/) ?? [];
  return task ? { task: Number(task), use: Number(use) } : null;
};

// Says for each pull request whether what it changed is in the version `tip` now.
function newLook({ ask, must }, tip, pulls, repo) {
  const isIn = (older, newer) => ask(["merge-base", "--is-ancestor", older, newer]).code === 0;
  const treeOf = version => must(["rev-parse", "--verify", `${version}^{tree}`]);
  const forkOf = (a, b) => {
    const { ok, out } = ask(["merge-base", a, b]);
    if (!ok) throw new Stop("a pull request shares no history with the milestone branch");
    return out.trim();
  };
  const tipTree = treeOf(tip);
  // Whether going from one version to the other, on top of the branch, would change nothing there.
  const changesNothing = (from, to) => {
    const { code, out } = ask(["-c", "merge.renames=false", "merge-tree", "--write-tree", "--no-messages", `--merge-base=${from}`, tip, to]);
    if (code !== 0 && code !== 1) throw new Stop("Git could not compare a pull request with the milestone branch. It needs Git 2.40 or newer");
    return code === 0 && out.trim() === tipTree;
  };

  // The commit that brought it into the branch, or null.
  const landingOf = ({ state, headRefOid, mergeCommit }) => {
    if (state === "MERGED" && mergeCommit && ask(["cat-file", "-e", `${mergeCommit.oid}^{commit}`]).ok && isIn(mergeCommit.oid, tip)) return mergeCommit.oid;
    if (!isIn(headRefOid, tip)) return null;
    // GitHub may not know of the merge yet. The oldest version of the branch that holds it is the merge.
    const versions = lines(must(["rev-list", "--first-parent", "--reverse", tip, `^${headRefOid}`]));
    return versions.find(version => isIn(headRefOid, version)) ?? null;
  };

  const undoes = new Map();
  for (const { state, mergeCommit, body } of pulls) {
    const [, where, number] = body.match(/^Reverts (\S+\/\S+)?#(\d+)\s*$/m) ?? [];
    if (state === "MERGED" && mergeCommit && number && (!where || where.toLowerCase() === repo.toLowerCase())) undoes.set(mergeCommit.oid, Number(number));
  }
  // What the messages say. An undo can be undone as well. A squashed undo names no commit, but its pull request does.
  const isUndone = (number, landing) => {
    const brings = new Map([[landing, true]]);
    let isThere = true;
    for (const entry of must(["log", "--reverse", "--topo-order", "--format=%H%x00%B%x00%x00", `${landing}..${tip}`]).split("\0\0")) {
      const [version, message = ""] = entry.trim().split("\0");
      const undone = [...message.matchAll(/^This reverts commit ([0-9a-f]{40,64})\b/gm)].map(m => m[1]);
      if (undoes.get(version) === number) undone.push(landing);
      const other = pulls.find(p => p.mergeCommit && p.number === undoes.get(version))?.mergeCommit.oid;
      if (other) undone.push(other);
      const known = undone.find(v => brings.has(v));
      if (known === undefined) continue;
      isThere = !brings.get(known);
      brings.set(version, isThere);
    }
    return !isThere;
  };

  return pull => {
    const { number, headRefOid: head } = pull, landing = landingOf(pull);
    const fork = forkOf(head, landing ? `${landing}^1` : tip);
    const isThere = changesNothing(fork, head), isGone = changesNothing(head, fork);
    return {
      files: must(["diff", "--name-only", "--no-renames", "-z", fork, head]).split("\0").filter(Boolean),
      // Both are true for a change without content, and neither when later work changed the same lines.
      isInBranch: isThere !== isGone ? isThere : landing !== null && !isUndone(number, landing)
    };
  };
}

function look({ folder, repo, milestone, tasks }) {
  const own = openOwn(folder);
  let branch = findBranch(own, milestone);
  // What GitHub says is asked before the branch is fetched, so that the branch is never the older of the two.
  const pulls = branch ? listAll(repo, PULLS, r => r.pullRequests, { base: branch.name }) : [];
  const mine = pulls.filter(p => p.viewerDidAuthor && !p.isCrossRepository && taskOf(p.headRefName));
  if (branch) {
    own.fetch(mine.map(({ number }) => `+refs/pull/${number}/head:refs/factory/pull/${number}`).concat(`+refs/heads/${branch.name}:refs/remotes/origin/${branch.name}`));
    branch = { ...branch, version: own.must(["rev-parse", "--verify", `refs/remotes/origin/${branch.name}`]) };
  }

  const uses = lines(own.must(["for-each-ref", "--format=%(refname:lstrip=3)", "refs/remotes/origin/task/"])).map(taskOf).filter(Boolean);
  const inspect = branch && newLook(own, branch.version, pulls, repo);
  const work = Object.fromEntries(tasks.map(task => {
    const found = mine.map(pull => ({ ...pull, ...taskOf(pull.headRefName) })).filter(p => p.task === task)
      .sort((a, b) => b.use - a.use || b.number - a.number).map(pull => ({ ...pull, ...inspect(pull) }));
    const pull = found.find(p => p.isInBranch) ?? found[0];
    return [task, {
      inMilestoneBranch: pull?.isInBranch ?? false,
      pullRequest: pull ? { number: pull.number, state: pull.isInBranch ? "merged" : pull.state.toLowerCase(), version: pull.headRefOid, files: pull.files } : null,
      lastUse: Math.max(0, ...found.map(p => p.use), ...uses.filter(u => u.task === task).map(u => u.use))
    }];
  }));
  // GitHub can say that something is merged a moment before Git gives the new branch.
  const isEarly = pulls.some(p => p.state === "MERGED" && p.mergeCommit && own.ask(["merge-base", "--is-ancestor", p.mergeCommit.oid, branch.version]).code !== 0);
  return { result: { branch, work }, isEarly };
}

// `folder`: the owner's repo. `repo`: GitHub's name for it. `milestone`: its number. `tasks`: the numbers of their issues.
// Gives `{ branch, work }`, or `{ problems }`:
//   branch   the milestone branch as { name, version }, or null when there is none yet
//   work     for each task: { inMilestoneBranch, pullRequest, lastUse }. The first two are what `recover` wants.
//            pullRequest is null, or { number, state, version, files }: the one that is in the branch, or else the newest.
//            lastUse is the highest number used in the name of a branch for this task, 0 when there is none.
export function readWork(wanted) {
  try {
    const first = look(wanted);
    if (!first.isEarly) return first.result;
    sleep(3000);
    return look(wanted).result;
  } catch (error) {
    if (error instanceof Stop) return { problems: [error.message] };
    throw error;
  }
}
