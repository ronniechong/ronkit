// Shows every setting with its source, and changes one. The other commands read and write settings through here too.
// Nothing here repeats what a file holds when it is wrong, because that could be personal information.

import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { checkPlace, repoFolder } from "../identity.mjs";
import { scan } from "../scan.mjs";
import { joinSettings } from "../settings.mjs";

const PLACES = { home: "~/.ronkit/config.json", project: ".ronkit/config.json" };
const PRIVATE = ["identity.email", "personalInfo.extraTerms", "personalInfo.allowed"];
const USAGE = [
  "Usage: config",
  "       config set <setting> <value> --home|--project",
  "       config add|remove <setting> <text> --home|--project   (for lists)",
  "       config reset <setting> --home|--project"
];

const { settings: DEFAULTS, sources: NAMES } = joinSettings();
const isSetting = name => Object.hasOwn(NAMES, name);
const get = (object, name) => name.split(".").reduce((at, key) => at?.[key], object);
const nest = (name, value) => name.split(".").reduceRight((inner, key) => ({ [key]: inner }), value);

function readFile(path, place) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return error.code === "ENOENT" ? {} : { problem: `${place}: ${PLACES[place]} cannot be read` };
  }
  try {
    return { written: JSON.parse(text) };
  } catch (error) {
    // Only the line is taken from the message, because the rest quotes the file.
    const line = error.message.match(/\(line (\d+) column \d+\)$/)?.[1];
    return { problem: `${place}: ${PLACES[place]} is not valid JSON${line ? `, near line ${line}` : ""}` };
  }
}

// `folder` is the top of the repo, or null outside one.
const pathsOf = ({ home, folder }) => Object.fromEntries(Object.entries({ home, project: folder })
  .filter(([, top]) => top).map(([place, top]) => [place, join(top, ".ronkit", "config.json")]));

function readFiles(where) {
  const read = Object.entries(pathsOf(where)).map(([place, path]) => [place, readFile(path, place)]);
  return {
    problems: read.flatMap(([, { problem }]) => problem ?? []),
    written: Object.fromEntries(read.filter(([, file]) => "written" in file).map(([place, file]) => [place, file.written]))
  };
}

// Gives `{ settings, sources }`, or `{ problems }`.
export function readSettings(where) {
  const { problems, written } = readFiles(where);
  return problems.length ? { problems } : joinSettings(written);
}

const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const isLink = path => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;

// Where the file has something of the wrong kind it is left alone, and the check afterwards reports it.
function edit(written, { action, name, value }) {
  const path = name.split("."), last = path.pop();
  let group = written;
  for (const key of path) {
    if (!isObject(group)) return;
    if (action !== "reset") group[key] ??= {};
    group = group[key];
  }
  if (!isObject(group)) return;
  if (action === "set") group[last] = value;
  if (action === "reset") delete group[last];
  if (action !== "add" && action !== "remove") return;
  const before = group[last] ?? [];
  if (Array.isArray(before)) group[last] = action === "add" ? [...new Set([...before, value])] : before.filter(v => v !== value);
}

// The new file is complete before it takes the old one's place, so stopping halfway loses nothing.
export function writeFile(path, text) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const unfinished = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(unfinished, text, { mode: 0o600, flag: "wx" });
    renameSync(unfinished, path);
  } finally {
    rmSync(unfinished, { force: true });
  }
}

// `place` is "home" or "project". `edits` is a list of `{ action, name, value }`, with the action "set", "add", "remove" or
// "reset". They are saved together or not at all, and only checked when `save` is false. Gives what `readSettings` gives, and `isChanged`.
// With `problems`, the file is as it was.
// It does not check the repo, so do that first for "project".
export function changeSettings(where, place, edits, { save = true } = {}) {
  for (const { action, name, value } of edits) {
    if (!isSetting(name)) return {
      problems: joinSettings({ [place]: nest(name, value ?? null) }).problems ?? [`${place}: "${name}" is a group, so change one setting in it at a time`]
    };
    if (["add", "remove"].includes(action) && !Array.isArray(get(DEFAULTS, name))) return { problems: [`${place}: ${name} is not a list`] };
  }
  const { problems, written } = readFiles(where);
  if (problems.length) return { problems };
  const path = pathsOf(where)[place];
  if (isLink(path) || isLink(dirname(path))) return { problems: [`${place}: ${PLACES[place]} is a link to another place, so change it by hand`] };

  const changed = place in written ? written[place] : {}, before = JSON.stringify(changed);
  edits.forEach(change => edit(changed, change));
  const joined = joinSettings({ ...written, [place]: changed });
  if (joined.problems) return joined;
  const isChanged = JSON.stringify(changed) !== before;
  if (save && isChanged) writeFile(path, `${JSON.stringify(changed, null, 2)}\n`);
  return { ...joined, isChanged };
}

export function show(name, { settings, sources }) {
  const value = get(settings, name), from = sources[name].map(place => PLACES[place] ?? place).join(" and ");
  const personal = { email: settings.identity.email, blocked: settings.personalInfo.extraTerms, allowed: [], computerName: hostname() };
  const isSet = Array.isArray(value) ? value.length > 0 : value !== "";
  const text = PRIVATE.includes(name) ? !isSet ? "not set" : Array.isArray(value) ? `set (${value.length})` : "set"
    // A command or path can hold a key or a private word too.
    : scan([value].flat().join("\n"), personal).length ? "set, but not shown because it holds something private"
    : JSON.stringify(value);
  return `${name}  ${text}  (${from})`;
}

// A value is what JSON says, such as 3, true or ["a"]. Anything else is text, such as opus.
function valueOf(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function run(args, { cwd, home, say }) {
  const refuse = problems => {
    problems.forEach(problem => say(`PROBLEM  ${problem}`));
    return 1;
  };
  const folder = repoFolder(cwd);
  if (!args.length) {
    const read = readSettings({ home, folder });
    if (read.problems) return refuse(read.problems);
    Object.keys(NAMES).forEach(name => say(show(name, read)));
    if (!folder) say("This folder is not in a Git repo, so only your own settings are shown.");
    return 0;
  }

  const [action, name, ...rest] = args, place = rest.pop()?.match(/^--(home|project)$/)?.[1];
  if (!place || !["set", "add", "remove", "reset"].includes(action) || rest.length !== (action === "reset" ? 0 : 1)) {
    USAGE.forEach(line => say(line));
    return 2;
  }
  if (place === "project") {
    const own = readSettings({ home });
    if (own.problems) return refuse(own.problems);
    const { problems } = checkPlace(cwd, own.settings.identity.email);
    if (problems.length) return refuse(problems.map(({ text }) => text));
  }
  const changed = changeSettings({ home, folder }, place, [{ action, name, value: action === "set" ? valueOf(rest[0]) : rest[0] }]);
  if (changed.problems) return refuse([...changed.problems, "Nothing was changed."]);
  say(show(name, changed));
  return 0;
}
