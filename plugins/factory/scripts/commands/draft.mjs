// Takes a drafted milestone to approved issues: check the draft, record what the reader found, show the plan, and create
// the issues after the owner's yes. Every approval counts only for the exact texts it was given for.
// A draft is a folder in .ronkit/drafts/ with draft.json (written by hand or by Claude), load.json (what is known about it)
// and texts.txt (what would be posted, for the reader).

import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { createIssues, findLoads, preparePosts } from "../create.mjs";
import { checkDraft } from "../draft.mjs";
import { checkPlace } from "../identity.mjs";
import { describe, scanTexts } from "../post.mjs";
import { readSettings, writeFile } from "./config.mjs";

const USAGE = [
  "Usage: draft                              lists the drafts in this repo",
  "       draft new <name>                   starts a draft, and says where to write it",
  "       draft check <name>                 checks the rules, and scans every text",
  "       draft reader <name> CLEAN <code>   records that the reader found nothing",
  "       draft reader <name> FOUND          records that the reader found something",
  "       draft create <name> <code>         creates the issues, after the owner's yes to the plan with this code",
  "A name has small letters, digits and dashes, and at most 40 characters."
];
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
// Longer lines may be cut off when an agent reads a file.
const LONGEST_LINE = 1000;

const hash = text => createHash("sha256").update(text).digest("hex");
// The reader's code stands only at the end of its file, so an answer with it shows that the end was reached.
const codeFor = (who, fingerprint) => hash(`${who} ${fingerprint}`).slice(0, 12);
const readerCode = fingerprint => codeFor("reader", fingerprint);
// The owner also sees what is not posted, such as the reasons, so this code is for all of it.
const ownerCode = ({ draft, notes, approval }) => codeFor("owner", JSON.stringify([approval.script, draft, notes]));

const pathsOf = (folder, name) => {
  const top = join(folder, ".ronkit", "drafts", name);
  return { top, draft: join(top, "draft.json"), state: join(top, "load.json"), texts: join(top, "texts.txt"), lock: join(top, "creating") };
};

// Gives `{ value, text }`, or `{ problem }`. What the file holds is never repeated.
function readJson(path, name) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return { problem: error.code === "ENOENT" ? `there is no ${name} yet` : `${name} cannot be read` };
  }
  try {
    return { value: JSON.parse(text), text };
  } catch (error) {
    const line = error.message.match(/\(line (\d+) column \d+\)$/)?.[1];
    return { problem: `${name} is not valid JSON${line ? `, near line ${line}` : ""}` };
  }
}

// `load` is the id of this load. After a good check there are also `source`, the hash of draft.json, `draft`, the checked
// copy, `notes` for the owner, and `approval`. `found` has the fingerprints that the reader stopped. `made` has the numbers on GitHub.
function readState(paths) {
  const { value, problem } = readJson(paths.state, "load.json");
  if (problem) return { problem: existsSync(paths.top) ? `${problem}. Start again with another name` : "there is no draft with this name" };
  return typeof value?.load === "string" && /^[0-9a-f]{32}$/.test(value.load) ? { state: { found: [], ...value } }
    : { problem: "load.json was changed by hand. Start again with another name" };
}
const saveState = (paths, state) => writeFile(paths.state, `${JSON.stringify(state, null, 2)}\n`);

const wrap = line => line.length <= LONGEST_LINE ? [line] : line.match(new RegExp(`.{1,${LONGEST_LINE}}(?:\\s|$)|.{1,${LONGEST_LINE}}`, "gsu"));

// Every line of a text starts with "| ", so no text can look like a new place or the end. A text that comes back,
// such as a label, is given once.
function textsFile(texts, code) {
  const once = [...new Map(texts.toReversed().map(({ where, text }) => [text, where]))].toReversed();
  return [
    ...once.flatMap(([text, where]) => [`== ${where}`, ...text.split(/\r\n|\r|\n/).flatMap(wrap).map(line => `| ${line}`), ""]),
    `== END, code ${code}`, ""
  ].join("\n");
}

function showPlan(state, { repo, paths, say }) {
  const { draft, notes: { waves, warnings, raised }, approval } = state;
  const { milestone, deliverables, tasks } = draft;
  say(`Repo: ${repo}`);
  say(`Milestone: ${milestone.title}`);
  say(`  ${milestone.goal}`);
  deliverables.forEach(({ key, title }) => say(`${key}  ${title}`));
  waves.forEach((keys, i) => {
    say(`Wave ${i + 1}:`);
    for (const { key, deliverable, title, type, size, risk, lines, files, doneWhen, blockedBy } of tasks.filter(t => keys.includes(t.key))) {
      say(`  ${key}  ${title}  (${deliverable}, ${type}, ${size}, ${risk} risk${raised.includes(key) ? ", raised by the security setting" : ""}, about ${lines} lines)`);
      doneWhen.forEach(check => say(`      done when: ${check}`));
      if (files.length) say(`      may change: ${files.join(", ")}`);
      blockedBy.forEach(({ task, reason }) => say(`      waits for ${task}: ${reason}`));
    }
  });
  warnings.forEach(warning => say(`WARNING  ${warning}`));
  say(`The full texts: ${paths.texts}`);
  if (approval.reader !== approval.script) say("Both the rules and the scan passed. The reader has to read the full texts before this can be approved.");
  else say(`Both posting checks passed. Nothing was posted yet. The code for a yes to exactly this plan: ${ownerCode(state)}`);
}

function list({ folder, say }) {
  const top = join(folder, ".ronkit", "drafts");
  const names = existsSync(top) ? readdirSync(top).filter(name => NAME.test(name)).sort() : [];
  if (!names.length) say("There are no drafts in this repo.");
  for (const name of names) {
    const { state, problem } = readState(pathsOf(folder, name));
    say(`${name}: ${problem ?? (state.made ? `loaded as milestone ${state.made.milestone} on GitHub`
      : state.approval?.owner ? "approved, but creating the issues did not finish"
      : state.approval?.reader ? "both posting checks passed, waiting for a yes"
      : state.approval ? "waiting for the reader" : "being written")}`);
  }
  return 0;
}

function start({ paths, settings, say, refuse }) {
  if (existsSync(paths.top)) return refuse(["there is already a draft with this name"]);
  mkdirSync(paths.top, { recursive: true, mode: 0o700 });
  saveState(paths, { load: randomBytes(16).toString("hex") });
  const { maxFiles, maxChangedLines, maxAcceptance } = settings.taskSize;
  say(`Write the draft to: ${paths.draft}`);
  say(`The most for one task: ${maxFiles} files, not counting tests, ${maxChangedLines} changed lines, and ${maxAcceptance} checks.`);
  return 0;
}

function check({ name, paths, state, settings, personal, repo, say, refuse }) {
  if (state.made) return refuse(["this draft is already loaded, so change its issues on GitHub"]);
  const { value: written, text, problem } = readJson(paths.draft, "draft.json");
  if (problem) return refuse([problem]);
  chmodSync(paths.draft, 0o600);

  // Also the title that was approved before, because creating may have started with it.
  const titles = [written?.milestone?.title, state.draft?.milestone.title].filter(title => typeof title === "string");
  const { loads, problems: unread } = findLoads(repo, titles);
  if (unread) return refuse(unread);
  if (loads.includes(state.load)) return refuse([
    "some issues of this draft are already on GitHub, so it cannot change any more",
    ...(state.approval?.owner ? [`create the rest of what was approved with: draft create ${name} ${ownerCode(state)}`] : [])
  ]);

  // An earlier approval must not outlive a check that fails.
  const { load, found } = state, stop = problems => {
    saveState(paths, { load, found });
    rmSync(paths.texts, { force: true });
    return refuse([...problems, "Nothing was posted."]);
  };
  const { draft, problems, ...notes } = checkDraft(written, settings, loads.length ? titles : []);
  if (problems) return stop(problems);
  const { texts, fingerprint, problems: tooMuch } = preparePosts(draft, load, repo);
  if (tooMuch) return stop(tooMuch);
  // The reasons are not posted, but they are shown and saved.
  const reasons = draft.tasks.flatMap(({ key, blockedBy }) => blockedBy.map(({ task, reason }) => ({ where: `${key}, blocked by ${task}`, text: reason })));
  const findings = scanTexts([...texts, ...reasons], personal);
  if (findings.length) return stop(findings.map(finding => `may hold something private: ${describe(finding)}`));
  if (found.includes(fingerprint)) return stop(["the reader found something in exactly these texts, so change them first"]);

  // The reader's answer stays good for the same texts. A yes is for the whole plan, so it is asked again.
  const isRead = state.approval?.script === fingerprint && state.approval.reader === fingerprint;
  const approval = { script: fingerprint, ...(isRead ? { reader: fingerprint } : {}) };
  const next = { load, found, source: hash(text), draft, notes, approval };
  writeFile(paths.texts, textsFile(texts, readerCode(fingerprint)));
  saveState(paths, next);
  showPlan(next, { repo, paths, say });
  return 0;
}

// Whether draft.json is still what was checked. When it is gone, it is not.
const isUnchanged = (paths, { source }) => {
  const { text } = readJson(paths.draft, "draft.json");
  return text !== undefined && hash(text) === source;
};
const CHECK_FIRST = "the draft was not checked, or was changed after the check. Check it first";

function record({ paths, state, repo, say, refuse }, [answer, code]) {
  if (state.made || state.approval?.owner) return refuse(["this draft was already approved"]);
  if (!state.approval || !isUnchanged(paths, state)) return refuse([CHECK_FIRST]);
  const { script } = state.approval;
  if (answer === "FOUND") {
    saveState(paths, { load: state.load, found: [...new Set([...state.found, script])] });
    say("Recorded. Change those texts in draft.json, then check it again. Nothing was posted.");
    return 0;
  }
  if (code !== readerCode(script)) return refuse(["that code is not at the end of these texts, so the reader has to read them again"]);
  const next = { ...state, approval: { script, reader: script } };
  saveState(paths, next);
  showPlan(next, { repo, paths, say });
  return 0;
}

const isRunning = pid => {
  if (!(pid > 0)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

// Two at the same time could both find an issue missing, and create it twice.
function alone(lock, work) {
  if (existsSync(lock) && !isRunning(Number(readFileSync(lock, "utf8")))) rmSync(lock, { force: true });
  try {
    writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    return { problems: ["the issues are being created right now. Wait until that is done"] };
  }
  try {
    return work();
  } finally {
    rmSync(lock, { force: true });
  }
}

function create({ cwd, paths, state, personal, repo, say, refuse }, [code]) {
  const { load, draft, approval } = state;
  if (state.made) {
    say(`Already loaded as milestone ${state.made.milestone}. Nothing was changed.`);
    return 0;
  }
  // After the yes, the approved copy counts, so that what was started can be finished.
  if (!approval || (!approval.owner && !isUnchanged(paths, state))) return refuse([CHECK_FIRST]);
  if (approval.reader !== approval.script) return refuse(["the reader has not passed these texts"]);
  if (code !== ownerCode(state)) return refuse(["that code is not for this plan. Check the draft, show the plan, and ask again"]);

  const result = alone(paths.lock, () => {
    const approved = { ...state, approval: { ...approval, owner: approval.script } };
    saveState(paths, approved);
    const made = createIssues({ cwd, draft, load, approval: approved.approval, personal });
    if (!made.problems) saveState(paths, { ...approved, made });
    return made;
  });
  if (result.problems) return refuse([...result.problems, "Not everything was created. Nothing is lost: the same command does the rest."]);
  say(`Created milestone ${result.milestone}: https://github.com/${repo}/milestone/${result.milestone}`);
  Object.entries(result.issues).forEach(([key, number]) => say(`  ${key}  #${number}`));
  say("Every task is Ready.");
  return 0;
}

const STEPS = { new: start, check, reader: record, create };
const isRight = {
  new: rest => rest.length === 0,
  check: rest => rest.length === 0,
  reader: ([answer, code, ...more]) => !more.length && (answer === "FOUND" ? code === undefined : answer === "CLEAN" && code !== undefined),
  create: rest => rest.length === 1
};

export function run(args, { cwd, home, say }) {
  const refuse = problems => {
    problems.forEach(problem => say(`PROBLEM  ${problem}`));
    return 1;
  };
  const [step, name, ...rest] = args;
  if (args.length && !(Object.hasOwn(STEPS, step) && NAME.test(name ?? "") && isRight[step](rest))) {
    USAGE.forEach(line => say(line));
    return 2;
  }

  const own = readSettings({ home });
  if (own.problems) return refuse(own.problems);
  const { folder, repo, problems } = checkPlace(cwd, own.settings.identity.email);
  if (problems.length) return refuse(problems.map(({ text }) => text));
  const { settings, problems: wrong } = readSettings({ home, folder });
  if (wrong) return refuse(wrong);
  if (!step) return list({ folder, say });

  const paths = pathsOf(folder, name), known = step === "new" ? {} : readState(paths);
  if (known.problem) return refuse([known.problem]);
  const { email } = settings.identity, { extraTerms, allowed } = settings.personalInfo;
  const personal = { email, blocked: extraTerms, allowed, computerName: hostname() };
  return STEPS[step]({ cwd, name, repo, paths, settings, personal, state: known.state, say, refuse }, rest);
}
