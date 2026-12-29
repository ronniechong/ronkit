// Refuses a repo on another host or owned by someone else, and commits that would carry the wrong email.
// It asks Git and GitHub what they would really use, and changes nothing. Problems never show an address or email.

import { git, graphql } from "./outside.mjs";

// The only forms accepted. Anything else could be read in one way here and in another by Git.
const NAME = "([A-Za-z0-9-]+\\/[\\w.-]+?)(?:\\.git)?\\/?$";
const ADDRESSES = [
  `^https:\\/\\/(?:[^\\s\\/\\\\@?#]+@)?github\\.com(?::443)?\\/${NAME}`,
  `^ssh:\\/\\/(?:[^\\s\\/\\\\@?#]+@)?github\\.com(?::22)?\\/${NAME}`,
  `^(?:[^\\s\\/\\\\@:?#]+@)?github\\.com:\\/?${NAME}`
].map(form => new RegExp(form, "i"));

const lines = text => text.split("\n").filter(Boolean);
const repoIn = address => ADDRESSES.map(form => address.match(form)?.[1]).find(Boolean) ?? null;

// The top folder of the repo that holds `cwd`, or null when there is none.
export function repoFolder(cwd) {
  const { ok, out } = git(["rev-parse", "--show-toplevel"], cwd);
  return ok ? out.replace(/\n$/, "") : null;
}

function checkAddresses(folder) {
  const { ok, out } = git(["remote", "get-url", "--push", "--all", "origin"], folder);
  if (!ok) return { problem: "there is no remote named origin, so nothing says where this repo is on GitHub" };
  const repos = lines(out).map(repoIn);
  if (!repos.length || repos.includes(null)) return { problem: "origin pushes to an address that is not on github.com. See it with: git remote -v" };
  if (new Set(repos.map(r => r.toLowerCase())).size > 1) return { problem: "origin pushes to more than one repo. See them with: git remote -v" };
  return { repo: repos[0] };
}

// Without a remote to push to, Git uses the one the branch follows. "." is this same repo, so nothing leaves it.
function checkPushRemotes(folder) {
  const setting = name => {
    const { ok, code, out } = git(["config", "--get", name], folder);
    return ok ? out.replace(/\n$/, "") : code === 1 ? null : "";
  };
  const branch = git(["symbolic-ref", "--short", "--quiet", "HEAD"], folder).out.trim();
  const forAll = setting("remote.pushDefault"), forBranch = branch ? setting(`branch.${branch}.pushRemote`) : null;
  const followed = branch && forAll === null && forBranch === null ? setting(`branch.${branch}.remote`) : null;
  return [
    ...(forAll === null || forAll === "origin" ? [] : ["remote.pushDefault names another remote than origin. Fix it with: git config remote.pushDefault origin"]),
    ...(forBranch === null || forBranch === "origin" ? [] : ["this branch pushes to another remote than origin. Change its pushRemote setting to origin"]),
    ...(followed === null || followed === "origin" || followed === "." ? [] : ["this branch follows another remote than origin, and would be pushed there. Fix it with: git config remote.pushDefault origin"])
  ];
}

function checkEmail(folder, email) {
  const used = name => {
    const { ok, out } = git(["var", name], folder);
    return ok ? out.match(/<([^<>]*)> \d+ [+-]\d{4}\s*$/)?.[1] : undefined;
  };
  return [["author", "GIT_AUTHOR_IDENT"], ["committer", "GIT_COMMITTER_IDENT"]].filter(([, name]) => used(name) !== email)
    .map(([who, name]) => `Git would use another ${who} email than identity.email. Check user.email, ${who}.email and the variable ${name.replace("IDENT", "EMAIL")}`);
}

// A folder can be ignored while something in it is not, so files are asked about too.
const isIgnored = folder => [".ronkit/", ".ronkit/config.json", ".ronkit/drafts/draft.json"]
  .every(path => git(["check-ignore", "--quiet", path], folder).ok);

function checkTracked(folder) {
  const { ok, out } = git(["ls-files", "-z"], folder);
  if (!ok) return ["Git could not list its files"];
  // On a Mac, ".Ronkit" is the same folder.
  return out.split("\0").some(file => /^\.ronkit(\/|$)/i.test(file))
    ? ["Git tracks files in .ronkit/, which must stay private. Fix it with: git rm -r --cached .ronkit"] : [];
}

const WHO = "query($owner: String!, $name: String!) { viewer { login } repository(owner: $owner, name: $name) { nameWithOwner owner { login } } }";

function checkLogin(repo) {
  const { status, scopes, data } = graphql(repo, WHO);
  const login = data?.data?.viewer?.login, found = data?.data?.repository;
  if (!login) return {
    problems: [status === 0 ? "GitHub could not be reached with gh. Check the connection, and run: gh auth status --hostname github.com"
      : "GitHub did not say who is signed in. Run: gh auth status --hostname github.com"]
  };
  const problems = [
    ...(scopes.includes("repo") ? [] : ["the GitHub login lacks the \"repo\" permission. Fix it with: gh auth refresh --hostname github.com --scopes repo"]),
    ...(!found ? ["the GitHub login cannot see this repo. It may be signed in as someone else: gh auth status --hostname github.com"]
      : found.owner?.login !== login ? ["the GitHub login does not own this repo"] : [])
  ];
  return { problems, repo: problems.length ? null : found.nameWithOwner };
}

// `email` is the setting identity.email. Gives `{ folder, repo, problems }`, with each problem as `{ kind, text }`.
// Refuse when there is any problem. Only setup may go on with the kinds "email not set" and "not ignored", which it fixes.
// `repo` is GitHub's own name for it, and null unless the login owns it.
export function checkPlace(cwd, email) {
  const wrong = texts => texts.map(text => ({ kind: "wrong", text }));
  const folder = repoFolder(cwd);
  if (!folder) return { folder, repo: null, problems: wrong(["this folder is not in a Git repo, or Git is not installed"]) };

  const addresses = checkAddresses(folder);
  const login = addresses.repo ? checkLogin(addresses.repo) : { problems: [addresses.problem], repo: null };
  const tracked = checkTracked(folder);
  return {
    folder,
    repo: login.repo ?? null,
    problems: [
      ...wrong([...login.problems, ...checkPushRemotes(folder), ...(email ? checkEmail(folder, email) : []), ...tracked]),
      ...(email ? [] : [{ kind: "email not set", text: "identity.email is not set in ~/.ronkit/config.json" }]),
      ...(tracked.length || isIgnored(folder) ? [] : [{ kind: "not ignored", text: "Git does not ignore .ronkit/, so private files could be committed. /factory:setup fixes this" }])
    ]
  };
}
