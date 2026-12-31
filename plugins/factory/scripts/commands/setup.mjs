// Prepares a repo in three steps: look, show a plan, and do that plan. Only `do` changes anything, and only for the
// exact plan that was shown. Parts that are already right are left alone, so it can be stopped and run again.

import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { checkPlace } from "../identity.mjs";
import { allLabels } from "../labels.mjs";
import { git, graphql, runProject } from "../outside.mjs";
import { postLabel } from "../post.mjs";
import { commandWords, joinSettings } from "../settings.mjs";
import { changeSettings, readSettings, show } from "./config.mjs";

const AREAS = ["ui", "data", "build"];
const COMMANDS = ["install", "test", "lint", "build"];
const ASKED = [...COMMANDS.map(name => `commands.${name}`), "identity.email", "personalInfo.extraTerms"];
const MINUTES = 15;
const USAGE = [
  "Usage: setup                      looks, and changes nothing",
  "       setup plan [answers]       shows what would change",
  "       setup do <code> [answers]  does the plan that was shown with this code",
  "       setup try                  runs each of the project's commands once",
  "Answers: --email <email>  --block <words>  --install|--test|--lint|--build <command>",
  "         --block can be repeated. What is left out stays as it is."
];

const STATE = `query($owner: String!, $name: String!, $after: String) { repository(owner: $owner, name: $name) {
  hasIssuesEnabled isArchived labels(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { name } } } }`;

// Gives `{ missing }`, the labels to create, or `{ problem }`.
function checkIssues(repo) {
  const names = new Set();
  for (let after = null; ;) {
    const { ok, data } = graphql(repo, STATE, { after }), found = data?.data?.repository;
    if (!ok || !found) return { problem: "GitHub did not list the repo's labels. Try again" };
    if (found.isArchived) return { problem: "this repo is archived on GitHub, so nothing can be added to it" };
    if (!found.hasIssuesEnabled) return { problem: "issues are turned off for this repo. Turn them on in its settings on GitHub" };
    // GitHub sees "Risk:Low" and "risk:low" as the same label.
    found.labels.nodes.forEach(({ name }) => names.add(name.toLowerCase()));
    if (!found.labels.pageInfo.hasNextPage) return { missing: allLabels(AREAS).filter(({ name }) => !names.has(name.toLowerCase())) };
    after = found.labels.pageInfo.endCursor;
  }
}

// Gives the answers by name, or null when something is not understood.
function readAnswers(args) {
  const answers = { block: [] };
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i].match(/^--(email|block|install|test|lint|build)$/)?.[1], value = args[i + 1];
    if (!name || value === undefined || (name !== "block" && name in answers)) return null;
    if (name === "block") answers.block.push(value);
    else answers[name] = value;
  }
  return answers;
}

// The version is always written, so that the project has a file.
const editsFor = answers => [
  ...("email" in answers ? [{ place: "home", action: "set", name: "identity.email", value: answers.email }] : []),
  ...answers.block.map(value => ({ place: "home", action: "add", name: "personalInfo.extraTerms", value })),
  { place: "project", action: "set", name: "schema", value: 1 },
  ...COMMANDS.filter(name => name in answers).map(name => ({ place: "project", action: "set", name: `commands.${name}`, value: answers[name] }))
];

// Everything that is not right yet, without changing it. Gives `{ problems }`, or what `carryOut` needs.
function makePlan(answers, { cwd, home }) {
  const own = readSettings({ home });
  if (own.problems) return own;
  const { folder, repo, problems } = checkPlace(cwd, answers.email ?? own.settings.identity.email);
  const wrong = problems.filter(({ kind }) => kind !== "not ignored").map(({ text }) => text);
  if (Number(process.versions.node.split(".")[0]) < 22) wrong.push("Node 22 or newer is needed");
  if (wrong.length) return { problems: wrong };

  const tried = editsFor(answers).map(edit => ({ edit, ...changeSettings({ home, folder }, edit.place, [edit], { save: false }) }));
  const refused = tried.flatMap(({ problems }) => problems ?? []);
  if (refused.length) return { problems: [...new Set(refused)] };
  const { problem, missing } = checkIssues(repo);
  if (problem) return { problems: [problem] };
  return { folder, repo, ignore: problems.length > 0, edits: tried.filter(({ isChanged }) => isChanged).map(({ edit }) => edit), missing };
}

const codeOf = plan => createHash("sha256").update(JSON.stringify(plan)).digest("hex").slice(0, 12);
const isDone = ({ ignore, edits, missing }) => !ignore && !edits.length && !missing.length;

function describe({ folder, repo, ignore, edits, missing }, { home }) {
  const files = { home: "~/.ronkit/config.json", project: ".ronkit/config.json" };
  const settings = Object.keys(files).flatMap(place => {
    const names = [...new Set(edits.filter(edit => edit.place === place).map(({ name }) => name))];
    if (!names.length) return [];
    const after = changeSettings({ home, folder }, place, edits.filter(edit => edit.place === place), { save: false });
    return [`Write to ${files[place]}:`, ...names.map(name => `  ${show(name, after)}`)];
  });
  return [
    `Repo: ${repo}`,
    ...(ignore ? ["Tell Git to ignore .ronkit/ on this computer, in .git/info/exclude"] : []),
    ...settings,
    ...(missing.length ? [`Create ${missing.length} labels on GitHub: ${missing.map(({ name }) => name).join(", ")}`] : [])
  ];
}

// Git's own list on this computer needs no commit, and counts for every worktree of the repo.
function ignore(folder) {
  const { ok, out } = git(["rev-parse", "--git-path", "info/exclude"], folder);
  if (!ok) return false;
  const path = resolve(folder, out.replace(/\n$/, ""));
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, "");
  const now = readFileSync(path, "utf8");
  if (!now.split(/\r?\n/).includes(".ronkit/")) appendFileSync(path, `${now && !now.endsWith("\n") ? "\n" : ""}.ronkit/\n`);
  return true;
}

// Gives the problems. What was done before a problem stays, and the next plan holds only the rest.
function carryOut(plan, answers, { cwd, home }) {
  const { folder, repo, edits, missing } = plan;
  if (plan.ignore) {
    const isWritten = ignore(folder), email = answers.email ?? readSettings({ home }).settings.identity.email;
    const { problems } = checkPlace(cwd, email);
    if (!isWritten || problems.length) return problems.some(({ kind }) => kind === "wrong") ? problems.map(({ text }) => text)
      : ["Git still does not ignore .ronkit/. Look for a line that starts with !.ronkit in .gitignore, or for a link named .ronkit"];
  }
  for (const place of ["home", "project"]) {
    const { problems } = changeSettings({ home, folder }, place, edits.filter(edit => edit.place === place));
    if (problems) return problems;
  }
  for (const label of missing) {
    const { ok, data } = postLabel(repo, label);
    // Someone else, or a request that seemed lost, may have made it in the meantime.
    if (!ok && !data?.errors?.some(({ code }) => code === "already_exists")) return [`GitHub did not create the label ${label.name}`];
  }
  return [];
}

function tryCommands({ cwd, home, say, refuse }) {
  const own = readSettings({ home });
  if (own.problems) return refuse(own.problems);
  const { folder, problems } = checkPlace(cwd, own.settings.identity.email);
  if (problems.length) return refuse(problems.map(({ text }) => text));
  const { settings, problems: wrong } = readSettings({ home, folder });
  if (wrong) return refuse(wrong);
  for (const name of COMMANDS) {
    const command = settings.commands[name];
    if (!command) {
      say(name === "test" ? "WARNING  test: not set, so nothing would be merged automatically" : `${name}: not set`);
      continue;
    }
    const code = runProject(commandWords(command), folder, MINUTES);
    say(code === 0 ? `${name}: works`
      : `WARNING  ${name}: ${code === null ? `could not start, or took longer than ${MINUTES} minutes` : `failed with exit code ${code}`}. The setting is kept`);
  }
  return 0;
}

export function run(args, { cwd, home, say }) {
  const refuse = problems => {
    problems.forEach(problem => say(`PROBLEM  ${problem}`));
    return 1;
  };
  const where = { cwd, home }, [step, ...rest] = args;
  if (step === "try" && !rest.length) return tryCommands({ ...where, say, refuse });
  const code = step === "do" ? rest.shift() : null;
  const answers = step === undefined ? { block: [] } : ["plan", "do"].includes(step) && code !== undefined ? readAnswers(rest) : null;
  if (!answers) {
    USAGE.forEach(line => say(line));
    return 2;
  }

  if (step === undefined) {
    // Without an email the rest can still be looked at, because it is one of the answers.
    const { folder, repo, problems } = checkPlace(cwd, readSettings({ home }).settings?.identity.email);
    const read = readSettings({ home, folder }), issues = repo ? checkIssues(repo) : {};
    const wrong = [...problems.filter(({ kind }) => kind === "wrong").map(({ text }) => text), ...(issues.problem ? [issues.problem] : [])];
    if (wrong.length || read.problems) return refuse([...wrong, ...(read.problems ?? [])]);
    say("This repo can be set up. The settings to ask about are now:");
    ASKED.forEach(name => say(`  ${show(name, read)}`));
    return 0;
  }

  const plan = makePlan(answers, where);
  if (plan.problems) return refuse([...plan.problems, "Nothing was changed."]);
  if (isDone(plan)) {
    say("Everything is already set up. Nothing was changed.");
    return 0;
  }
  if (step === "plan") {
    describe(plan, where).forEach(line => say(line));
    say(`Nothing was changed yet. The code for exactly this plan: ${codeOf(plan)}`);
    return 0;
  }
  if (code !== codeOf(plan)) return refuse(["that code is not for this plan. Show the plan again, and ask again", "Nothing was changed."]);
  const problems = carryOut(plan, answers, where);
  if (problems.length) return refuse([...problems, "Setup is not complete. Make a new plan with the same answers to do the rest."]);
  say("Everything is set up.");
  return 0;
}
