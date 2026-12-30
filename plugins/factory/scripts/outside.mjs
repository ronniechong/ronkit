// The only file that starts other programs: Git, GitHub's `gh`, the project's own commands and a few that come with macOS.
// Each one gets a list of arguments and never a shell, so a title or text cannot become a command.
// What they write as an error is dropped, because it can hold an address, an email or a token.

import { spawn, spawnSync } from "node:child_process";
import { closeSync, fchmodSync, openSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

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

// A repo's own hooks and file watcher are programs that whoever changed the repo may have planted.
const NOTHING_PLANTED = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];

// Gives `{ ok, code, out }`. A copy or a push can need more than the usual half minute.
export function git(args, cwd, { minutes = 0.5 } = {}) {
  const { code, out } = start("git", [...NOTHING_PLANTED, ...args], { cwd, seconds: minutes * 60 });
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

// What a command written by somebody else gets instead of the owner's login. `gh` finds an empty folder that nobody can write
// to. Git asks nobody for a password, has no SSH, and runs no hooks.
const GIT_SETTINGS = { "credential.helper": "", "core.hooksPath": "/dev/null", "core.sshCommand": "/usr/bin/false" };
const NO_LOGIN = {
  GH_CONFIG_DIR: "/var/empty", GH_PROMPT_DISABLED: "1",
  GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "/usr/bin/false", GIT_SSH_COMMAND: "/usr/bin/false",
  GIT_CONFIG_COUNT: String(Object.keys(GIT_SETTINGS).length),
  ...Object.fromEntries(Object.entries(GIT_SETTINGS).flatMap(([name, value], i) => [[`GIT_CONFIG_KEY_${i}`, name], [`GIT_CONFIG_VALUE_${i}`, value]]))
};
const LOGIN = [
  "GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "SSH_AUTH_SOCK", "SSH_ASKPASS", "GIT_SSH", "GIT_CONFIG_PARAMETERS"
];

// The rules of macOS's own `sandbox-exec`. Later rules win. Folders are passed as parameters, so a name cannot add a rule.
const HOME_SECRETS = [".config/gh", ".config/git/credentials", ".git-credentials", ".netrc", ".ssh", "Library/Keychains"];
const rulesFor = (writable, internet) => `(version 1)
(allow default)
(deny file-write*)
(allow file-write* ${writable.map((_, i) => `(subpath (param "FOLDER_${i}"))`).join(" ")}
  (subpath "/private/tmp") (subpath "/private/var/folders") (literal "/dev/null") (literal "/dev/tty") (subpath "/dev/fd"))
(deny file-read* ${HOME_SECRETS.map(path => `(subpath (string-append (param "HOME") "/${path}"))`).join(" ")})
(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc"))
(deny process-exec (literal "/bin/launchctl") (literal "/usr/bin/open") (literal "/usr/bin/osascript") (literal "/usr/bin/security"))
(deny network-outbound (remote unix-socket (path-regex #"^/private/(tmp|var/run)/com\\.apple\\.launchd\\."))
  (remote unix-socket (subpath (string-append (param "HOME") "/.ssh"))))
${internet ? "" : '(deny network-outbound (remote ip))\n(allow network-outbound (remote ip "localhost:*"))'}`;

// Puts the wrapper around a command, given as a list of words. It then has no login, writes only in `folder`, the temporary
// folders and `writable`, and reaches only this computer unless `internet` is true. Check `wrapperWorks` first.
export function wrap(words, folder, { writable = [], internet = false } = {}) {
  // The rules are about where a path really leads.
  const folders = [folder, ...writable].map(path => realpathSync(path));
  return [
    "/usr/bin/env", ...LOGIN.flatMap(name => ["-u", name]), ...Object.entries(NO_LOGIN).map(([name, value]) => `${name}=${value}`),
    "/usr/bin/sandbox-exec", ...folders.flatMap((path, i) => ["-D", `FOLDER_${i}=${path}`]), "-D", `HOME=${realpathSync(homedir())}`,
    "-p", rulesFor(folders, internet), ...words
  ];
}

// Tries the wrapper: a command must run in it, and must not be able to open this file for writing. Nothing is written.
export function wrapperWorks(folder, options) {
  const attempt = 'if /usr/bin/true >> "$1"; then exit 1; fi; exit 42';
  try {
    const [program, ...args] = wrap(["/bin/sh", "-c", attempt, "sh", fileURLToPath(import.meta.url)], folder, options);
    return spawnSync(program, args, { cwd: folder, stdio: "ignore", timeout: 10_000 }).status === 42;
  } catch {
    return false;
  }
}

// Runs one of the project's own commands, as a list of words and without the owner's login.
// `wrapper` holds the options of `wrap`. With it the command runs in the wrapper, or not at all when that does not work.
// `keepIn` is a file for the output, only for the owner to read. Without it the output is dropped, because it can hold anything.
// Gives the exit code, or null when it could not start, was stopped or took longer than `minutes`.
export function runProject(words, cwd, minutes, { wrapper = null, keepIn = null } = {}) {
  if (wrapper && !wrapperWorks(cwd, wrapper)) return null;
  const [program, ...args] = wrapper ? wrap(words, cwd, wrapper) : words;
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !LOGIN.includes(name)));
  const output = keepIn === null ? "ignore" : openSync(keepIn, "w", 0o600);
  try {
    // A file that was already there keeps its mode otherwise.
    if (output !== "ignore") fchmodSync(output, 0o600);
    // In a group of its own, so that whatever the command started can be stopped with it.
    const { status, error, pid } = spawnSync(program, args, {
      cwd, stdio: ["ignore", output, output], shell: false, detached: true, timeout: minutes * 60_000, killSignal: "SIGKILL", env: { ...env, ...NO_LOGIN }
    });
    if (error?.code === "ETIMEDOUT") stopGroup(pid);
    // The wrapper's own code for a program that it could not start.
    return error || (wrapper && status === 71) ? null : status;
  } finally {
    if (output !== "ignore") closeSync(output);
  }
}
const stopGroup = pid => {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Nothing of it is left.
  }
};

// Shows a notification on a Mac, and says whether that worked. Use only fixed text and issue numbers.
export function notify(title, text) {
  const script = ["on run argv", "display notification (item 2 of argv) with title (item 1 of argv)", "end run"];
  return start("/usr/bin/osascript", [...script.flatMap(line => ["-e", line]), "--", title, text], { seconds: 10 }).code === 0;
}

// Keeps a Mac awake until the process `pid` ends. Gives the number of the process that does it, to stop it earlier, or null.
export function keepAwake(pid) {
  const child = spawn("/usr/bin/caffeinate", ["-i", "-w", String(pid)], { detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
  return child.pid ?? null;
}
