// The only file that starts other programs, which are Git, GitHub's `gh` and the project's own commands.
// Each one gets a list of arguments and never a shell, so a title or text cannot become a command.
// What they write as an error is dropped, because it can hold an address, an email or a token.

import { spawnSync } from "node:child_process";

// The name ".." would lead to another part of GitHub.
const REPO = /^[A-Za-z0-9-]+\/(?!\.{1,2}$)[\w.-]+$/;

// `gh` could otherwise pick another host or repo, or add colors to a reply.
const ENVIRONMENT = ["GH_HOST", "GH_REPO", "GH_FORCE_TTY", "CLICOLOR_FORCE"];
const environment = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !ENVIRONMENT.includes(name)));

// `code` is null when the program is missing, was stopped or took too long.
function start(program, args, { cwd, input = "", seconds }) {
  const { status, stdout, error } = spawnSync(program, args, {
    cwd, input, encoding: "utf8", shell: false, timeout: seconds * 1000, maxBuffer: 100 * 1024 * 1024,
    env: { ...environment(), GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" }
  });
  return { code: error ? null : status, out: stdout ?? "" };
}

const parsed = text => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

// Gives `{ ok, code, out }`.
export function git(args, cwd) {
  const { code, out } = start("git", args, { cwd, seconds: 30 });
  return { ok: code === 0, code, out };
}

// Gives `{ ok, status, scopes, data }`. `status` is 0 when there was no reply. A change may still have been made then, so look
// before trying again. `scopes` is what the login may do, and `data` holds GitHub's own error when `ok` is false.
function gh(method, path, body) {
  const { code, out } = start("gh", [
    "api", "--hostname", "github.com", "--include", "--method", method, path, ...(body === undefined ? [] : ["--input", "-"])
  ], { input: body === undefined ? "" : JSON.stringify(body), seconds: 60 });
  const [, head = "", text = ""] = out.match(/^(HTTP\/[^]*?)\r?\n\r?\n([^]*)$/) ?? [];
  const status = Number(head.match(/^HTTP\/\S+ (\d{3})/)?.[1] ?? 0);
  const scopes = (head.match(/^x-oauth-scopes:(.*)$/im)?.[1] ?? "").split(",").map(s => s.trim()).filter(Boolean);
  return { ok: code === 0 && status >= 200 && status < 300, status, scopes, data: parsed(text) };
}

// `repo` is "owner/name", and `path` is what follows it, such as "issues/12/labels".
export function github(repo, method, path, body) {
  if (!REPO.test(repo)) throw new TypeError("a repo is needed, as owner/name");
  return gh(method, `repos/${repo}/${path}`, body);
}

// The query gets the repo as $owner and $name, next to its own variables.
export function graphql(repo, query, variables = {}) {
  if (!REPO.test(repo)) throw new TypeError("a repo is needed, as owner/name");
  const [owner, name] = repo.split("/");
  return gh("POST", "graphql", { query, variables: { ...variables, owner, name } });
}

// Runs one of the project's own commands, as a list of words. Its output is not kept, because it can hold anything.
// Gives the exit code, or null when it could not start, was stopped or took longer than `minutes`.
export function runProject([program, ...args], cwd, minutes) {
  const { status, error } = spawnSync(program, args, { cwd, stdio: "ignore", shell: false, timeout: minutes * 60_000 });
  return error ? null : status;
}
